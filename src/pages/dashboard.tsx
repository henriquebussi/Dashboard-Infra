import { ProjectIdentity } from '@/components/project-identity';
import { HeaderActions } from '@/features/dashboard/HeaderActions';
import { CollectionStatus } from '@/features/dashboard/CollectionStatus';
import { DataSourceBadge, connectivityLabel } from '@/features/dashboard/DataSourceBadge';
import { DashboardOverview } from '@/features/dashboard/DashboardOverview';
import { ReadingsTable } from '@/features/dashboard/ReadingsTable';
import {
  ALL_SERVICES,
  getRealScopedSection,
  getScopedResources,
  getScopedSection,
  sanitizeRealSections,
  serviceSection,
  searchText,
} from '@/features/dashboard/dashboardScope';
import { QdrantCard, qdrantDemoNames } from '@/features/dashboard/QdrantCard';
import { RecommendationsPanel } from '@/features/dashboard/RecommendationsPanel';
import { assessRecommendations } from '@/features/dashboard/recommendations';
import { ProjectTelemetry } from '@/features/dashboard/ProjectTelemetry';
import { MetricSourceOverview } from '@/features/dashboard/MetricSourceOverview';
import { MetricExplorer } from '@/features/dashboard/MetricExplorer';
import { GcpObservability } from '@/features/dashboard/GcpObservability';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'wouter';
import { readDashboardUrl, setDashboardPeriod } from '@/lib/dashboardUrl';
import {
  AlertTriangle,
  BrainCircuit,
  Cloud,
  Database,
  LayoutDashboard,
  HardDrive,
  LogOut,
  Search,
  ShieldCheck,
  Workflow,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useAuth } from '@/lib/auth';
import { MetricSeriesView } from '@/features/dashboard/MetricSeriesView';
import { DrilldownDialog } from '@/features/dashboard/DrilldownDialog';
import { FiltersBar } from '@/features/dashboard/FiltersBar';
import { MetricCard } from '@/features/dashboard/MetricCard';
import { PeriodCalendar } from '@/features/dashboard/PeriodCalendar';
import { MetricThresholdEditor } from '@/features/dashboard/MetricThresholdEditor';
import { SectionExport } from '@/features/dashboard/SectionExport';
import type { DataSource } from '@/features/dashboard/SourceDot';
import {
  generateHourlySeries,
  sections,
  type Metric,
  type SectionData,
} from '@/features/dashboard/mock-data';
import {
  useOverview,
  useAsyncPoll,
  useActiveCatalog,
  envToBackend,
} from '@/lib/useMetrics';
import {
  METRIC_KEYS,
  applyOverviewToSections,
  buildOverviewChart,
  countOverviewCollectionFailures,
  getCategoryReading,
  getOverviewAvailability,
  getOverviewApiSuccess,
  availabilityScope,
  formatAvailabilityPercent,
} from '@/lib/overview';
import { fetchQdrantMetrics, type Bucket } from '@/lib/api';
import { periodNames, bucketNames } from '@/features/dashboard/metricPresentation';
import { calendarRangeLabel } from '@/lib/calendarRange';

// ---------------------------------------------------------------------------
// Data mode — real backend/GCP calls vs. local demo dataset
// ---------------------------------------------------------------------------
type DataMode = 'real' | 'mock';
const DATA_MODE_KEY = 'ccd-sb100.data-mode';

function readInitialDataMode(): DataMode {
  if (typeof window === 'undefined') return 'real';
  try {
    const stored = window.localStorage.getItem(DATA_MODE_KEY);
    if (stored === 'real' || stored === 'mock') return stored;
  } catch {
    // localStorage can be unavailable in private/embedded contexts.
  }
  return import.meta.env.VITE_USE_MOCK_DATA === 'true' ? 'mock' : 'real';
}

const sectionIcons: Record<string, typeof Database> = {
  overview: LayoutDashboard,
  qdrant: Database,
  database: Database,
  cloud: Cloud,
  storage: HardDrive,
  processing: Workflow,
  tokens: BrainCircuit,
  sla: ShieldCheck,
};

const dashboardTabs = [{ id: 'overview', title: 'Visão geral' }, { id: 'qdrant', title: 'Qdrant' }, ...sections];

function Dashboard() {
  const { user, offlineDemo, signOut } = useAuth();
  const [signOutError, setSignOutError] = useState(false);
  const [params, setParams] = useSearchParams();
  const { environment, activeSection, period, range } = useMemo(
    () => readDashboardUrl(params, dashboardTabs), [params],
  );
  const periodLabel = range ? calendarRangeLabel(range) : periodNames[period];
  const [bucket, setBucket] = useState<Bucket>('auto');
  const [service, setService] = useState(ALL_SERVICES);
  const [search, setSearch] = useState('');
  const areaSelect = useRef<HTMLSelectElement>(null);
  const tabElements = useRef(new Map<string, HTMLButtonElement>());
  const [selection, setSelection] = useState<{ sectionId: string; metricId: string; action?: string } | null>(null);
  const [dataMode, setDataMode] = useState<DataMode>(readInitialDataMode);
  const realMode = !offlineDemo && dataMode === 'real';

  // Aggregated backend payload — primary data source with dynamic bucket
  const backendEnv = envToBackend(environment);
  const overviewArea = activeSection === 'overview';
  const qdrantArea = activeSection === 'qdrant';
  const firstPage = useActiveCatalog(backendEnv, realMode && !qdrantArea);
  const [collection, setCollection] = useState('');
  const [collectionSearch, setCollectionSearch] = useState('');
  const qdrantPoll = useAsyncPoll(async signal => ({
    env: backendEnv,
    summary: await fetchQdrantMetrics(backendEnv, signal),
  }), 60_000, [backendEnv], realMode && qdrantArea);
  const qdrant = {
    data: realMode && qdrantPoll.data?.env === backendEnv ? qdrantPoll.data.summary : null,
    loading: qdrantPoll.loading,
    error: qdrantPoll.error,
    stale: qdrantPoll.stale,
    refetch: qdrantPoll.refetch,
  };
  const names = realMode ? qdrant.data?.collection_names ?? [] : qdrantDemoNames;
  const searchTerm = searchText(collectionSearch);
  const visibleCollections = names.filter(name => searchText(name).includes(searchTerm));
  const selectedCollection = visibleCollections.includes(collection) ? collection : visibleCollections[0];
  useEffect(() => {
    function resetLocalFilters() {
      setService(ALL_SERVICES);
      setSearch('');
      setSelection(null);
      setCollection('');
      setCollectionSearch('');
    }
    window.addEventListener('popstate', resetLocalFilters);
    return () => window.removeEventListener('popstate', resetLocalFilters);
  }, []);

  function updateUrl(update: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(params);
    update(next);
    if (next.toString() !== params.toString()) setParams(next);
  }

  function changeArea(area: string) {
    setService(ALL_SERVICES);
    setSearch('');
    setSelection(null);
    updateUrl(next => next.set('aba', area));
  }

  function openMetric(sectionId: string, metricId: string) {
    const tab = tabElements.current.get(sectionId);
    if (tab?.getClientRects().length) tab.focus();
    else areaSelect.current?.focus();
    changeArea(sectionId);
    setSelection({ sectionId, metricId });
  }
  const overviewBucket = bucket === 'auto' ? undefined : bucket;
  const overviewResult = useOverview(
    backendEnv,
    period,
    { bucket: overviewBucket, source: realMode ? undefined : 'demo', range },
    !offlineDemo,
  );

  const collectionFailures = countOverviewCollectionFailures(overviewResult.data);

  // Backend overview data with real-mode sanitisation
  const overviewSections = useMemo(
    () => applyOverviewToSections(sections, overviewResult.data),
    [overviewResult.data],
  );
  const scopedResources = useMemo(
    () => getScopedResources(environment, service, search),
    [environment, service, search],
  );
  const realSections = useMemo(
    () => (realMode ? sanitizeRealSections(overviewSections) : overviewSections),
    [overviewSections, realMode],
  );
  const visibleSections = useMemo(
    () =>
      (realMode
        ? realSections.map((section) => getRealScopedSection(section, service, search))
        : realSections.map((section) => getScopedSection(section, service, scopedResources, search))
      ).filter((section): section is SectionData => section !== null),
    [realMode, realSections, service, search, scopedResources],
  );
  const active = visibleSections.find((section) => section.id === activeSection);
  const areaSections = useMemo(() => activeSection === 'sla' ? visibleSections : active ? [active] : [],
    [activeSection, visibleSections, active]);
  const realResourceCount = useMemo(() => {
    const names = new Set<string>();
    areaSections.forEach((section) => {
      section.metrics.forEach((metric) => {
        if (!metric.isLive) return;
        metric.resources.forEach((resource) => names.add(resource.name));
      });
    });
    return names.size;
  }, [areaSections]);
  const resourceCount = realMode ? realResourceCount : scopedResources.filter(resource =>
    activeSection === 'sla' || serviceSection[resource.service] === activeSection).length;

  const monitoringScope = `${backendEnv}:${period}:${range?.startTime ?? ''}:${range?.endTime ?? ''}`;
  const liveOverview = realMode && overviewResult.data?.data_source !== 'demo' ? overviewResult.data : null;
  const summary = liveOverview?.monitoring_summary;
  const healthLabel = !summary && overviewResult.loading ? 'Aguardando avaliação' : {
    NO_COVERAGE: 'Sem cobertura', HEALTHY: 'Sem alertas nas leituras', WARNING: 'Atenção', CRITICAL: 'Crítica',
  }[summary?.health ?? 'NO_COVERAGE'];
  const collectionLabel = {
    complete: 'Coleta concluída', partial: 'Coleta parcial', no_samples: 'Sem amostras',
    failed: 'Falha na coleta', demo: 'Demonstração',
  }[summary?.collection ?? 'no_samples'];
  const overviewOrigin = liveOverview?.data_source === 'cache' ? 'Cache GCP'
    : liveOverview?.data_source === 'gcp' ? 'Cloud Monitoring e Logging' : null;
  const availabilityReading = getCategoryReading(liveOverview, 'sla', 'availability_percent');
  const availabilityTarget = availabilityScope(availabilityReading?.gcp_metric_types?.[0]);
  const measuredAvailability = getOverviewAvailability(realMode ? liveOverview : overviewResult.data);
  const apiSuccess = getOverviewApiSuccess(liveOverview);

  const liveHasSeries = overviewResult.data?.data_source === 'gcp';

  function sourceForMetric(metric: Metric): DataSource {
    if (!realMode) return 'mock';
    if (metric.isLive) return metric.source ?? 'api';
    return 'offline';
  }

  // Section chart series driven directly by real backend readings
  const overviewChart = active && !(realMode && overviewResult.data?.data_source === 'demo')
    ? buildOverviewChart(active, overviewResult.data, { searching: Boolean(search.trim()), range, bucket }) : null;
  const demoChartLines = search.trim()
    ? active?.metrics.filter(metric => metric.available !== false && metric.series.length)
      .map(metric => ({ name: metric.label, unit: metric.unit, values: metric.series }))
    : active?.series;
  const currentSeries = realMode
    ? overviewChart?.series ?? []
    : (overviewChart?.series ??
      (demoChartLines?.map((entry) => {
        const adjusted = entry.values.map((value) => {
          const envScale = environment === 'Produção' ? 1 : environment === 'Homologação' ? 0.58 : 0.31;
          const resourceScale = Math.max(0.42, Math.min(1.2, scopedResources.length / 5));
          return Number((value * envScale * resourceScale).toFixed(2));
        });
        const view = generateHourlySeries(period, adjusted, range, bucket);
        return { name: entry.name, unit: entry.unit, values: view.values };
      }) ?? []));

  const chartLabels = realMode
    ? (overviewChart?.labels ?? [])
    : (overviewChart?.labels ??
      (demoChartLines?.[0] ? generateHourlySeries(period, demoChartLines[0].values, range, bucket).labels : []));

  const exportProps = {
    scope: [environment, periodLabel, service, search, bucketNames[bucket]].filter(Boolean).join(' · '),
    monitoringNotes: realMode ? [
      `Resumo do ambiente · Saúde operacional: ${healthLabel}`,
      `Cobertura: ${summary?.observed ?? 0}${summary ? ` de ${summary.total}` : ''} indicadores`,
      `Coleta do resumo: ${overviewResult.error ? (liveOverview ? 'Dados desatualizados' : 'Falha na coleta')
        : overviewResult.loading ? 'Atualizando' : collectionLabel}`,
      connectivityLabel(overviewResult),
      ...(overviewOrigin ? [`Origem: ${overviewOrigin}`] : []),
      ...(apiSuccess ? [`Respostas 2xx das APIs GCP: ${formatAvailabilityPercent(apiSuccess.current_value)}`] : []),
      ...(measuredAvailability ? [`Disponibilidade observada · ${availabilityTarget} · ${measuredAvailability}`] : []),
    ] : ['Demonstração'],
    period, range, bucket, demo: !realMode, labels: chartLabels, series: currentSeries,
    multiplier: environment === 'Produção' ? 1 : environment === 'Homologação' ? 0.64 : 0.37,
  };

  const environmentAlerts = realSections.flatMap(section => section.metrics
    .filter(metric => metric.severity && (!realMode || (metric.source === 'gcp' || metric.source === 'cache')))
    .map(metric => ({ ...metric, section: section.title, sectionId: section.id })))
    .sort((a, b) => Number(b.severity === 'critical') - Number(a.severity === 'critical'));
  const recommendations = useMemo(() => qdrantArea ? [] : assessRecommendations(areaSections, overviewResult.data, realMode),
    [qdrantArea, areaSections, overviewResult.data, realMode]);
  const scopedMetrics = areaSections.flatMap(section => section.metrics);
  const readings = scopedMetrics.filter(metric => metric.isLive && metric.available && metric.source !== 'estimated');
  const hasRealData = readings.length > 0;
  const qdrantAssessment = !realMode ? 'Os indicadores do Qdrant nesta área são simulados.'
    : qdrant.data ? 'A consulta de coleções foi concluída. O resumo de disponibilidade não indica necessidade de revisão.'
    : 'Consultando a disponibilidade do Qdrant…';
  const overviewAssessment = realMode && overviewResult.loading && !overviewResult.data
    ? 'Aguardando as primeiras leituras deste escopo…'
    : realMode && !hasRealData ? 'Sem leituras elegíveis para avaliar neste escopo.'
    : 'As leituras disponíveis não indicam necessidade de revisão pelos critérios atuais.';
  const assessmentArea = sections.find(section => section.id === activeSection)?.title;
  const assessmentScope = [environment, qdrantArea ? 'Qdrant · disponibilidade atual' : periodLabel,
    !qdrantArea && assessmentArea,
    !qdrantArea && service !== ALL_SERVICES && service !== assessmentArea && service,
    !qdrantArea && search.trim() && `Busca por “${search.trim()}”`,
    realMode ? 'Real' : 'Demonstração',
  ].filter(Boolean).join(' · ');
  const qdrantCollectionFailed = realMode && qdrantArea && Boolean(qdrant.error);
  const overviewCollectionFailed = realMode && !qdrantArea && Boolean(overviewResult.error);
  const assessmentIssue = qdrantCollectionFailed ? {
    evidence: 'API REST do Qdrant · falha na última consulta de coleções.',
    action: 'Confira o motivo da falha e valide a conexão com o endpoint configurado para este ambiente.',
    href: '#qdrant-evidence',
  } : overviewCollectionFailed && !overviewResult.data ? {
    evidence: 'Resumo GCP · falha ao carregar as leituras deste escopo.',
    action: 'Confira a coleta do resumo antes de avaliar a saúde dos recursos.',
    href: '#overview-collection',
  } : undefined;
  const initials = (user?.name ?? 'CC')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0))
    .join('')
    .toUpperCase();

  function handleSignOut() {
    setSignOutError(false);
    void signOut().catch(() => setSignOutError(true));
  }

  function handleDataModeChange(mode: DataMode) {
    setCollectionSearch('');
    setCollection('');
    setSelection(null);
    setDataMode(mode);
    try {
      window.localStorage.setItem(DATA_MODE_KEY, mode);
    } catch {
      // Persisting the preference is best-effort.
    }
  }

  const selectedCategory = selection?.sectionId;
  const selectedSection = visibleSections.find(section => section.id === selectedCategory);
  const currentMetric = selectedSection?.metrics.find(metric => metric.id === selection?.metricId);
  const selectedMetric = currentMetric && selection?.action
    ? { ...currentMetric, action: selection.action }
    : currentMetric ?? null;
  const thresholdField = selectedCategory && selectedMetric
    ? METRIC_KEYS[selectedCategory]?.[selectedMetric.id] : undefined;
  const thresholdName = thresholdField ? `${selectedCategory}.${thresholdField}` : undefined;

  return (
    <TooltipProvider delayDuration={250}>
      <main className="dashboard-page min-h-[100dvh] bg-background text-foreground">
        <a href="#dashboard-content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-card focus:px-4 focus:py-3 focus:text-card-foreground focus:ring-2 focus:ring-ring">
          Ir para o conteúdo do painel
        </a>
        <header className="border-t-4 border-t-primary border-b border-b-border bg-card">
          <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5 md:px-8 md:py-3.5">
            <ProjectIdentity />
            <div className="relative flex w-full flex-wrap items-center justify-between gap-2 max-[359px]:gap-1 md:static md:w-auto md:justify-end">
              <div
                className="flex shrink-0 items-center rounded-md border border-border bg-muted p-0.5"
                data-testid="data-mode-toggle"
                role="group"
                aria-label="Modo dos dados"
              >
                <button
                  type="button"
                  onClick={() => handleDataModeChange('real')}
                  disabled={offlineDemo}
                  aria-pressed={realMode}
                  data-testid="button-data-mode-real"
                  className={`min-h-8 rounded px-2.5 text-xs font-medium motion-safe:transition-colors disabled:opacity-50 max-[359px]:px-2 ${
                    realMode ? 'bg-card text-primary ring-1 ring-inset ring-border' : 'text-muted-foreground hover:bg-muted'
                  }`}
                >
                  Real
                </button>
                <button
                  type="button"
                  onClick={() => handleDataModeChange('mock')}
                  aria-pressed={!realMode}
                  data-testid="button-data-mode-mock"
                  className={`min-h-8 rounded px-2.5 text-xs font-medium motion-safe:transition-colors max-[359px]:px-2 ${
                    !realMode ? 'bg-card text-primary ring-1 ring-inset ring-border' : 'text-muted-foreground hover:bg-muted'
                  }`}
                >
                  Demonstração
                </button>
              </div>
              <HeaderActions user={user} initials={initials} alerts={environmentAlerts}
                alertsUnavailable={realMode && !summary?.observed}
                alertsStale={realMode && Boolean(liveOverview && overviewResult.error)}
                scope={[environment, periodLabel, realMode ? 'Real' : 'Demonstração'].join(' · ')}
                onSelect={alert => openMetric(alert.sectionId, alert.id)}
                onSignOut={handleSignOut} />
              <Button
                variant="ghost"
                size="icon"
                onClick={handleSignOut}
                data-testid="button-sign-out"
                title="Sair"
                className="hidden h-9 w-9 text-muted-foreground hover:bg-muted sm:inline-flex"
              >
                <LogOut className="h-[16px] w-[16px]" />
                <span className="sr-only">Sair</span>
              </Button>
            </div>
          </div>
        </header>

        <Tabs id="dashboard-content" tabIndex={-1} value={activeSection} onValueChange={changeArea}
          activationMode="manual" className="mx-auto max-w-[1480px] px-4 pb-10 md:px-8">
          {signOutError && <p role="alert" className="mt-4 text-sm text-danger">
            Não foi possível encerrar a sessão. Tente sair novamente.
          </p>}
          {offlineDemo && (
            <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-warning/40 bg-amber-50 px-2.5 py-1.5 text-amber-950 dark:bg-amber-950 dark:text-amber-100">
              <p className="flex min-w-0 items-center gap-2 text-sm font-medium" role="status">
                <AlertTriangle aria-hidden="true" className="size-4 shrink-0" /> Demonstração
              </p>
              <button type="button" onClick={handleSignOut} className="min-h-8 shrink-0 whitespace-nowrap rounded text-sm underline underline-offset-4 focus-visible:outline-2">
                Voltar ao login
              </button>
            </div>
          )}
          <section className="flex flex-wrap items-end justify-between gap-x-3 gap-y-1 pb-2 pt-2 sm:pb-3 sm:pt-5">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
                {overviewArea ? 'Visão geral' : 'Painel de infraestrutura'}
              </h1>
              <p className="mt-1 text-sm text-muted-foreground" data-testid="text-overview-environment">
                {environment}{!qdrantArea && <> · {periodLabel}{overviewArea && bucket !== 'auto' && ` · Agrupamento ${bucketNames[bucket]}`}</>}
              </p>
            </div>
            <div className="sm:text-right">
              <span className="sr-only">Fonte de dados</span>
              {qdrantArea ? <p className="text-sm">{realMode ? 'API REST do Qdrant' : 'Demonstração'}</p>
                : (!overviewArea || (!realMode && !offlineDemo)) && <DataSourceBadge overviewResult={overviewResult} dataMode={realMode ? 'real' : 'mock'} />}
            </div>
          </section>

          <div className="rounded-t-lg border border-b-0 border-border bg-card">
            <label className="flex min-w-0 items-center gap-2 px-2 py-1.5 text-xs font-medium text-muted-foreground md:hidden">
              Área
              <select ref={areaSelect} value={activeSection} onChange={event => changeArea(event.target.value)}
                data-testid="select-dashboard-section"
                className="min-h-9 min-w-0 flex-1 rounded-md border border-input bg-card px-2 text-sm font-medium text-foreground">
                {dashboardTabs.map(section => <option key={section.id} value={section.id}>{section.title}</option>)}
              </select>
            </label>
            <TabsList
              aria-label="Áreas de monitoramento"
              data-testid="tabs-dashboard-sections"
              className="hidden h-auto w-full min-w-0 grid-cols-4 justify-start gap-0 rounded-t-lg bg-card px-1 py-0 md:grid xl:flex xl:px-2"
            >
              {dashboardTabs.map((section) => {
                const Icon = sectionIcons[section.id];
                return (
                  <TabsTrigger
                    key={section.id}
                    value={section.id}
                    ref={element => {
                      if (element) tabElements.current.set(section.id, element);
                      else tabElements.current.delete(section.id);
                    }}
                    data-testid={`tab-${section.id}`}
                    className="min-h-10 min-w-0 gap-1.5 whitespace-normal rounded-none border-b-2 border-transparent bg-transparent px-1 py-2 text-xs text-muted-foreground sm:text-sm shadow-none hover:bg-muted focus-visible:ring-inset data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none xl:min-h-12 xl:px-4"
                  >
                    <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 max-[359px]:hidden" />
                    {section.title}
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </div>

          <div className="mb-3 rounded-b-lg border border-border bg-card">
            <FiltersBar
              period={period}
              setPeriod={value => { setSelection(null); updateUrl(next => setDashboardPeriod(next, value)); }}
              customPeriodActive={Boolean(range)}
              customPeriod={<PeriodCalendar key={`${backendEnv}:${realMode}:${bucket}`} compact={overviewArea}
                range={range}
                onApply={value => { setSelection(null); updateUrl(next => setDashboardPeriod(next, value)); }} />}
              bucket={bucket}
              setBucket={value => { setSelection(null); setBucket(value); }}
              environment={environment}
              realMode={realMode}
              area={activeSection}
              setEnvironment={value => { setSelection(null); updateUrl(next => next.set('env', envToBackend(value))); setCollection(''); setCollectionSearch(''); }}
              collectionScope={qdrantArea && names.length > 0 && (
                <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,13rem)_minmax(0,13rem)]">
                  <label className="grid min-w-0 gap-1 text-xs font-medium">Filtrar coleções
                    <input type="search" value={collectionSearch}
                      className="h-9 min-w-0 rounded-md border border-input bg-card px-2.5"
                      onChange={event => setCollectionSearch(event.target.value)} />
                  </label>
                  <label className="grid min-w-0 gap-1 text-xs font-medium">Coleção
                    <select className="h-9 min-w-0 truncate rounded-md border border-input bg-card px-2.5"
                      value={selectedCollection ?? ''} disabled={!visibleCollections.length}
                      onChange={event => setCollection(event.target.value)}>
                      {!visibleCollections.length && <option value="">Nenhuma coleção encontrada</option>}
                      {visibleCollections.map(name => <option key={name}>{name}</option>)}
                    </select>
                  </label>
                </div>
              )}
              service={service}
              setService={setService}
              search={search}
              setSearch={setSearch}
            />
          </div>

          <TabsContent value="overview" className="mt-0 mb-3">
            <DashboardOverview demo={!realMode} summary={realMode ? summary : overviewResult.data?.monitoring_summary}
              loading={realMode && overviewResult.loading && !liveOverview} stale={realMode && Boolean(liveOverview && overviewResult.error)}
              healthLabel={healthLabel} availability={measuredAvailability ?? (!realMode ? '99,96%' : null)}
              availabilityTarget={availabilityTarget} sections={realSections} alerts={environmentAlerts} onMetric={openMetric} />
          </TabsContent>

          {realMode && !qdrantArea && (
            <div id="overview-collection" tabIndex={-1} className="mb-4 space-y-2 rounded-lg border bg-card px-4 py-3">
              <p className="text-xs font-semibold">Coleta{overviewOrigin && ` · ${overviewOrigin}`}</p>
              <CollectionStatus {...overviewResult} hasData={Boolean(overviewResult.data)}
                observedAt={overviewResult.data?.generated_at} timeLabel="Resumo gerado em" resultLabel={range && collectionLabel === 'Sem amostras' ? 'Sem amostras neste intervalo' : collectionLabel} />
              {overviewArea && <DataSourceBadge overviewResult={overviewResult} dataMode="real" />}
              {apiSuccess && (overviewArea || activeSection === 'sla') && <p className="text-xs text-muted-foreground">
                Respostas 2xx das APIs GCP · {formatAvailabilityPercent(apiSuccess.current_value)}
              </p>}
              {collectionFailures > 0 && (
                <p role="alert" className="text-xs text-warning">
                  {overviewResult.error ? 'No último resumo, houve' : 'Houve'} falha de coleta em {collectionFailures}{' '}
                  {collectionFailures === 1 ? 'indicador' : 'indicadores'}. Abra o indicador para ver o motivo.
                </p>
              )}
            </div>
          )}

          {/* Operational notification banner for single-project fallback or warnings */}
          {realMode && !qdrantArea &&
            overviewResult.data &&
            (overviewResult.data.environment_scope === 'single-project' ||
              (overviewResult.data.warnings && overviewResult.data.warnings.length > 0)) && (
              <div
                className="mb-4 flex items-center gap-2.5 rounded-lg border border-warning/30 bg-warning/10 px-4 py-2.5 text-[12px] text-warning"
                data-testid="banner-environment-warning"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 text-warning" />
                <div className="flex-1">
                  {overviewResult.data.environment_scope === 'single-project' && (
                    <span className="mr-1 font-semibold">Projeto único.</span>
                  )}
                  <span>
                    {overviewResult.data.warnings && overviewResult.data.warnings.length > 0
                      ? overviewResult.data.warnings.map(warning =>
                          warning.startsWith('Environment mapping not configured for ')
                            ? 'O ambiente selecionado usa o projeto GCP padrão porque não tem um projeto próprio configurado.'
                            : warning,
                        ).join(' · ')
                      : 'Métricas de todos os ambientes estão mapeadas para o mesmo projeto GCP (GCP_PROJECT_MAP não configurado).'}
                  </span>
                </div>
              </div>
            )}

          {!overviewArea && <>
          <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_19rem]">
            <div className="min-w-0">
              <TabsContent value="qdrant" className="mt-0">
                <div id="qdrant-evidence" tabIndex={-1}>
                  <QdrantCard key={backendEnv} env={backendEnv} name={selectedCollection} demo={!realMode} {...qdrant} />
                </div>
              </TabsContent>
              {visibleSections.map((section) => (
                <TabsContent key={section.id} value={section.id} className="mt-0">
                  <div className="flex flex-col gap-3 pb-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <h2 className="text-xl font-semibold tracking-tight">
                        {section.title}
                      </h2>
                      <p className="mt-1 text-sm text-muted-foreground">{section.summary}</p>
                    </div>
                    {!offlineDemo && section.id === active?.id && section.metrics.length > 0 &&
                      <SectionExport section={section} reportEnvironment={backendEnv} {...exportProps} />}
                  </div>

                  {section.metrics.length > 0 ? (
                    <div className="grid grid-cols-1 gap-3 pb-5 sm:grid-cols-2 2xl:grid-cols-3">
                      {section.metrics.map((item) => (
                        <MetricCard
                          key={item.id}
                          metric={item}
                          period={period}
                          range={range}
                          bucket={bucket}
                          periodLabel={periodLabel}
                          multiplier={environment === 'Produção' ? 1 : environment === 'Homologação' ? 0.64 : 0.37}
                          onSelect={metric => setSelection({ sectionId: section.id, metricId: metric.id })}
                          dataSource={sourceForMetric(item)}
                          refreshFailed={realMode && overviewResult.stale && Boolean(overviewResult.error)}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="mb-5 rounded-lg border border-dashed border-border bg-background px-6 py-12 text-center">
                      <Search className="mx-auto h-5 w-5 text-muted-foreground" />
                      <p className="mt-3 text-sm font-semibold text-foreground">
                        Nenhum recurso corresponde a esta busca
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">Tente outro nome de recurso, região ou serviço.</p>
                    </div>
                  )}

                  <div className="mb-6">
                    <Card className="min-w-0 max-w-full overflow-hidden rounded-lg border-border shadow-none">
                      <CardContent className="min-w-0 max-w-full overflow-hidden p-4 md:p-5">
                        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <h3 className="text-base font-semibold text-foreground">Atividade dos recursos</h3>
                            {currentSeries.length > 0 && (
                              <p className="mt-1 text-xs text-muted-foreground">
                                {realMode && overviewChart
                                  ? `${periodLabel} · UTC`
                                  : `Dados de demonstração · ${periodLabel}`}
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="w-full min-w-0 max-w-full overflow-hidden">
                          {active?.id === section.id && currentSeries.length > 0 && (
                            <MetricSeriesView
                              key={`${section.id}-${monitoringScope}-${bucket}-${realMode ? 'real' : 'mock'}`}
                              labels={chartLabels}
                              timestamps={overviewChart?.timestamps}
                              series={currentSeries}
                              type={section.id === 'storage' ? 'bar' : 'area'}
                              stacked={!realMode && section.id === 'storage'}
                            />
                          )}
                          {!currentSeries.length && (
                            <p className="rounded-md bg-muted px-4 py-3 text-sm text-muted-foreground">
                              {overviewResult.loading ? 'Consultando séries…'
                                : overviewResult.error ? 'Não foi possível carregar as séries.'
                                : 'Nenhuma série disponível para estes filtros.'}
                            </p>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  </div>
                </TabsContent>
              ))}
              {!qdrantArea && !active && (
                <TabsContent value={activeSection} className="flex min-h-48 flex-col items-center justify-center p-4 text-center">
                  <Search aria-hidden="true" className="h-5 w-5 text-muted-foreground" />
                  <h2 className="mt-4 text-sm font-semibold text-foreground">Nada neste escopo</h2>
                  <p className="mt-1 max-w-xs text-xs leading-relaxed text-muted-foreground">
                    Nenhum recurso corresponde aos filtros de ambiente, serviço e busca.
                  </p>
                  <Button
                    onClick={() => {
                      setSearch('');
                      setService(ALL_SERVICES);
                    }}
                    data-testid="button-clear-filters"
                    variant="outline"
                    className="mt-4 h-8 border-border text-xs"
                  >
                    Limpar serviço e busca
                  </Button>
                </TabsContent>
              )}
              {realMode && !qdrantArea && (
                <ReadingsTable environment={environment} period={periodLabel} readings={readings}
                  metricCount={scopedMetrics.length} overviewResult={overviewResult} />
              )}
            </div>
            <RecommendationsPanel
              key={assessmentScope}
              items={recommendations}
              scope={assessmentScope}
              emptyMessage={qdrantArea ? qdrantAssessment : overviewAssessment}
              stale={overviewCollectionFailed && overviewResult.stale}
              collectionIssue={assessmentIssue}
              onSelect={({ sectionId, metric, action }) => setSelection({ sectionId, metricId: metric.id, action })}
              onResetFilters={!qdrantArea && (service !== ALL_SERVICES || search.trim()) ? () => {
                setService(ALL_SERVICES);
                setSearch('');
              } : undefined}
            />
          </div>

          <div className="mt-5 overflow-hidden rounded-lg border border-border bg-card" hidden={qdrantArea}>
            {realMode && !qdrantArea && (
              <section aria-labelledby="diagnostics-heading" className="pt-4">
                <h2 id="diagnostics-heading" className="px-4 text-base font-semibold md:px-7">Fontes e diagnóstico</h2>
                <ProjectTelemetry firstPage={firstPage} key={backendEnv} env={backendEnv} period={period} range={range} periodLabel={periodLabel} />
                {activeSection === 'sla' && <MetricSourceOverview />}
                {activeSection === "sla" && <GcpObservability env={backendEnv} period={period} range={range} />}
                <MetricExplorer env={backendEnv} firstPage={firstPage} period={period} range={range} periodLabel={periodLabel} />
              </section>
            )}
            {!qdrantArea && <div className="flex flex-col gap-2 border-t border-border bg-background px-4 py-3 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between md:px-7">
              <div className="flex items-center gap-2">
                <span className="font-mono font-medium tracking-wide text-muted-foreground">CCD-SB100</span>
                <span className="h-3 w-px bg-muted" />
                <span>
                  {!realMode
                    ? 'Demonstração · dados simulados'
                    : liveHasSeries
                      ? 'Métricas do Cloud Monitoring'
                      : overviewResult.data
                        ? 'Métricas agregadas do painel'
                        : overviewResult.error ? 'Falha na coleta' : 'Consultando métricas…'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span>{resourceCount} recursos no escopo</span>
                <span className="h-1 w-1 rounded-full bg-border" />
                <span className="font-mono">
                  Janela {periodLabel} {bucket !== 'auto' ? `· Agrupamento ${bucketNames[bucket]}` : ''}
                </span>
              </div>
            </div>}
          </div>
          </>}
        </Tabs>
        <DrilldownDialog
          key={selectedMetric ? `${selectedCategory}:${selectedMetric.id}` : 'closed'}
          thresholdAction={!offlineDemo && thresholdName &&
            <MetricThresholdEditor key={thresholdName} metricName={thresholdName}
              unit={selectedMetric?.unit} onSaved={overviewResult.refetch} />}
          exportAction={!offlineDemo && selectedSection && selectedMetric &&
            <SectionExport section={selectedSection} metric={selectedMetric} {...exportProps} />}
          metric={selectedMetric}
          category={selectedCategory}
          environment={environment}
          period={period}
          periodLabel={periodLabel}
          customPeriod={Boolean(range)}
          range={range}
          bucket={bucket}
          multiplier={exportProps.multiplier}
          realMode={realMode}
          onClose={() => setSelection(null)}
        />
      </main>
    </TooltipProvider>
  );
}

export default Dashboard;
