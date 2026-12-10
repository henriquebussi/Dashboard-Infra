import { HeaderActions } from '@/features/dashboard/HeaderActions';
import { CollectionStatus } from '@/features/dashboard/CollectionStatus';
import { DataSourceBadge } from '@/features/dashboard/DataSourceBadge';
import { ReadingsTable } from '@/features/dashboard/ReadingsTable';
import {
  ALL_SERVICES,
  UNAVAILABLE,
  getRealScopedSection,
  getScopedResources,
  getScopedSection,
  sanitizeRealSections,
  serviceSection,
} from '@/features/dashboard/dashboardScope';
import { QdrantCard } from '@/features/dashboard/QdrantCard';
import { RecommendationsPanel } from '@/features/dashboard/RecommendationsPanel';
import { assessRecommendations } from '@/features/dashboard/recommendations';
import { ProjectTelemetry } from '@/features/dashboard/ProjectTelemetry';
import { MetricSourceOverview } from '@/features/dashboard/MetricSourceOverview';
import { MetricExplorer } from '@/features/dashboard/MetricExplorer';
import { useCallback, useMemo, useState } from 'react';
import { useLocation } from 'wouter';
import {
  Activity,
  AlertTriangle,
  BrainCircuit,
  CheckCircle2,
  Cloud,
  Cpu,
  Database,
  HardDrive,
  LogOut,
  Search,
  ShieldCheck,
  Sparkles,
  Workflow,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useAuth } from '@/lib/auth';
import { ApexChart } from '@/features/dashboard/ApexChart';
import { DrilldownDialog } from '@/features/dashboard/DrilldownDialog';
import { FiltersBar } from '@/features/dashboard/FiltersBar';
import { MetricCard } from '@/features/dashboard/MetricCard';
import { MetricThresholdEditor } from '@/features/dashboard/MetricThresholdEditor';
import { SectionExport } from '@/features/dashboard/SectionExport';
import { SourceDot, type DataSource } from '@/features/dashboard/SourceDot';
import {
  generateHourlySeries,
  sections,
  type Environment,
  type Metric,
  type Period,
  type SectionData,
} from '@/features/dashboard/mock-data';
import {
  useGcpHealth,
  useOverview,
  useAsyncPoll,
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
  getOverviewAvailabilityChange,
  getOverviewTelemetryStatus,
} from '@/lib/overview';
import { fetchQdrantMetrics, type Bucket } from '@/lib/api';

const logoUrl = `${import.meta.env.BASE_URL}CCDSB100.jpg`;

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
  qdrant: Database,
  database: Database,
  cloud: Cloud,
  storage: HardDrive,
  processing: Workflow,
  tokens: BrainCircuit,
  sla: ShieldCheck,
};

const STATUS_STYLES = {
  critical: { dot: 'bg-danger', text: 'text-danger' },
  warning: { dot: 'bg-warning', text: 'text-warning' },
  normal: { dot: 'bg-primary', text: 'text-muted-foreground' },
};

function Dashboard() {
  const { user, signOut } = useAuth();
  const [, navigate] = useLocation();
  const [period, setPeriod] = useState<Period>('24h');
  const [bucket, setBucket] = useState<Bucket>('auto');
  const [environment, setEnvironment] = useState<Environment>('Produção');
  const [service, setService] = useState(ALL_SERVICES);
  const [search, setSearch] = useState('');
  const [activeSection, setActiveSection] = useState('database');
  const [selection, setSelection] = useState<{ sectionId: string; metricId: string; action?: string } | null>(null);
  const [dataMode, setDataMode] = useState<DataMode>(readInitialDataMode);
  const realMode = dataMode === 'real';

  // Aggregated backend payload — primary data source with dynamic bucket
  const backendEnv = envToBackend(environment);
  const qdrantArea = activeSection === 'qdrant';
  const [collection, setCollection] = useState('');
  const qdrantPoll = useAsyncPoll(async signal => ({
    env: backendEnv,
    summary: await fetchQdrantMetrics(backendEnv, signal),
  }), 60_000, [backendEnv], realMode);
  const qdrant = {
    data: realMode && qdrantPoll.data?.env === backendEnv ? qdrantPoll.data.summary : null,
    loading: qdrantPoll.loading,
    error: qdrantPoll.error,
    stale: qdrantPoll.stale,
    refetch: qdrantPoll.refetch,
  };
  const names = qdrant.data?.collection_names ?? [];
  const selectedCollection = names.includes(collection) ? collection : names[0];
  function changeArea(area: string) {
    setService(ALL_SERVICES);
    setSearch('');
    setSelection(null);
    setActiveSection(area);
  }
  const overviewResult = useOverview(
    backendEnv,
    period,
    { bucket: bucket === 'auto' ? undefined : bucket, source: realMode ? undefined : 'demo' },
    !qdrantArea,
  );

  const collectionFailures = countOverviewCollectionFailures(overviewResult.data);

  // GCP + Redis health
  const { data: healthData } = useGcpHealth(60_000, realMode && !qdrantArea);
  const gcpCircuitOpen = healthData?.gcp.gcp_circuit_state === 'OPEN';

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
        : realSections.map((section) => getScopedSection(section, service, scopedResources))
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

  const [catalogSampleScope, setCatalogSampleScope] = useState<string>();
  const monitoringScope = `${backendEnv}:${period}`;
  const recordMonitoringSamples = useCallback(() => setCatalogSampleScope(monitoringScope), [monitoringScope]);
  const measuredAvailability = realMode && overviewResult.data?.data_source === 'demo'
    ? null : getOverviewAvailability(overviewResult.data);
  const telemetryStatus = realMode
    ? catalogSampleScope === monitoringScope ? 'gcp' : getOverviewTelemetryStatus(overviewResult.data)
    : null;
  const apiSuccess = realMode && !measuredAvailability ? getOverviewApiSuccess(overviewResult.data) : null;
  const apiSuccessLabel = apiSuccess
    ? apiSuccess.current_value.toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + '%'
    : null;
  const platformAvailability = realMode
    ? measuredAvailability ?? apiSuccessLabel ?? (telemetryStatus === 'gcp' ? 'Telemetria recebida' : telemetryStatus === 'cache' ? 'Dados em cache' : UNAVAILABLE)
    : measuredAvailability ?? '99.96%';
  const availabilityReading = getCategoryReading(overviewResult.data, 'sla', 'availability_percent');
  const availabilityMetric = availabilityReading?.gcp_metric_types?.[0];
  const availabilityChange = realMode
    ? getOverviewAvailabilityChange(overviewResult.data)
    : '+0.03%';

  const liveHasSeries = overviewResult.data?.data_source === 'gcp';

  const overviewSource: DataSource = !realMode
    ? 'mock'
    : overviewResult.data
      ? 'api'
      : 'offline';

  function sourceForMetric(metric: Metric): DataSource {
    if (!realMode) return 'mock';
    if (metric.isLive) return metric.source ?? 'api';
    return 'offline';
  }

  // Section chart series driven directly by real backend readings
  const overviewChart = active && !(realMode && overviewResult.data?.data_source === 'demo')
    ? buildOverviewChart(active, overviewResult.data) : null;
  const currentSeries = realMode
    ? overviewChart?.series ?? []
    : (overviewChart?.series ??
      (active?.series.map((entry) => {
        const adjusted = entry.values.map((value) => {
          const envScale = environment === 'Produção' ? 1 : environment === 'Homologação' ? 0.58 : 0.31;
          const resourceScale = Math.max(0.42, Math.min(1.2, scopedResources.length / 5));
          return Number((value * envScale * resourceScale).toFixed(2));
        });
        const view = generateHourlySeries(period, adjusted);
        return { name: entry.name, values: view.values, color: entry.color };
      }) ?? []));

  const chartLabels = realMode
    ? (overviewChart?.labels ?? [])
    : (overviewChart?.labels ??
      (active?.series[0] ? generateHourlySeries(period, active.series[0].values).labels : []));

  const exportProps = {
    scope: [environment, period, service, search, bucket].filter(Boolean).join(' · '),
    period, demo: !realMode, labels: chartLabels, series: currentSeries,
    multiplier: environment === 'Produção' ? 1 : environment === 'Homologação' ? 0.64 : 0.37,
  };

  const flaggedMetrics = areaSections.flatMap(section =>
    section.metrics.filter(metric => metric.severity).map(metric => ({ ...metric, section: section.title, sectionId: section.id })),
  );
  const alertCount = flaggedMetrics.length;
  const criticalMetrics = flaggedMetrics.filter(metric => metric.severity === 'critical');
  const recommendations = useMemo(() => qdrantArea ? [] : assessRecommendations(areaSections, overviewResult.data, realMode),
    [qdrantArea, areaSections, overviewResult.data, realMode]);
  const hasCriticalSignals = criticalMetrics.length > 0;
  const scopedMetrics = areaSections.flatMap(section => section.metrics);
  const readings = scopedMetrics.filter(metric => metric.isLive && metric.available && metric.source !== 'estimated');
  const hasRealData = readings.length > 0;
  const qdrantAssessment = !realMode ? 'Sem dados demonstrativos de Qdrant.'
    : qdrant.data ? 'A consulta de coleções foi concluída. O resumo de disponibilidade não indica necessidade de revisão.'
    : 'Consultando a disponibilidade do Qdrant…';
  const overviewAssessment = realMode && overviewResult.loading && !overviewResult.data
    ? 'Aguardando as primeiras leituras deste escopo…'
    : realMode && !hasRealData ? 'Sem leituras elegíveis para avaliar neste escopo.'
    : 'As leituras disponíveis não indicam necessidade de revisão pelos critérios atuais.';
  const assessmentArea = activeSection === 'database' ? 'Cloud SQL'
    : activeSection === 'sla' ? 'Visão geral GCP' : sections.find(section => section.id === activeSection)?.title;
  const assessmentScope = [environment, qdrantArea ? 'Qdrant · disponibilidade atual' : period,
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
  const systemStatus = !realMode
    ? 'Modo demonstração'
    : overviewResult.error
      ? (overviewResult.data ? 'Dados desatualizados' : 'Falha na coleta')
    : overviewResult.loading && !overviewResult.data
      ? 'Consultando métricas…'
    : !hasRealData
      ? (telemetryStatus ? 'Sem amostras nesta área' : 'Sem amostras no período')
      : !overviewResult.data
        ? 'Dados parciais'
        : gcpCircuitOpen
          ? 'GCP API limitada'
          : hasCriticalSignals
            ? 'Atenção necessária'
            : alertCount > 0
              ? 'Avisos ativos'
              : readings.length < scopedMetrics.length ? 'Dados parciais' : 'Sistemas normais no escopo';
  const statusTone = !realMode ? 'normal'
    : overviewResult.error ? (overviewResult.data ? 'warning' : 'critical')
    : overviewResult.loading && !overviewResult.data ? 'normal'
    : !hasRealData ? (telemetryStatus ? 'warning' : 'critical')
    : !overviewResult.data ? 'warning'
    : gcpCircuitOpen || hasCriticalSignals ? 'critical'
    : alertCount > 0 ? 'warning' : 'normal';
  const { dot: statusColor, text: statusTextColor } = STATUS_STYLES[statusTone];

  const initials = (user?.name ?? 'CC')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0))
    .join('')
    .toUpperCase();

  function handleSignOut() {
    signOut();
    navigate('/login', { replace: true });
  }

  function handleDataModeChange(mode: DataMode) {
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
      <main className="min-h-[100dvh] bg-background text-foreground">
        <a href="#dashboard-content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-card focus:px-4 focus:py-3 focus:text-card-foreground focus:ring-2 focus:ring-ring">
          Ir para o conteúdo do Dashboard
        </a>
        <header className="border-b border-border bg-card">
          <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-3.5 md:px-8">
            <div className="flex min-w-0 items-center gap-3">
              <div className="h-9 w-9 shrink-0 overflow-hidden rounded-lg bg-card ring-1 ring-border">
                <img src={logoUrl} width={36} height={36} alt="Logo do Projeto CCD-SB100" className="h-full w-full object-cover" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-display text-[15px] font-extrabold tracking-[-.045em] text-foreground">
                    CCD-SB100
                  </span>
                  <span className="h-4 w-px bg-muted" />
                  <span className="truncate text-[12px] font-medium text-muted-foreground">Dashboard DevOps</span>
                </div>
              </div>
            </div>
            <div className="relative flex w-full flex-wrap items-center justify-between gap-2 sm:static sm:w-auto sm:justify-end">
              <div
                className="flex shrink-0 items-center rounded-md border border-border bg-background p-0.5"
                data-testid="data-mode-toggle"
                role="group"
                aria-label="Modo dos dados"
              >
                <button
                  type="button"
                  onClick={() => handleDataModeChange('real')}
                  aria-pressed={realMode}
                  data-testid="button-data-mode-real"
                  className={`h-7 rounded px-2.5 text-[10px] font-semibold transition-colors ${
                    realMode ? 'bg-accent text-primary shadow-sm' : 'text-muted-foreground hover:bg-muted'
                  }`}
                >
                  Real
                </button>
                <button
                  type="button"
                  onClick={() => handleDataModeChange('mock')}
                  aria-pressed={!realMode}
                  data-testid="button-data-mode-mock"
                  className={`h-7 rounded px-2.5 text-[10px] font-semibold transition-colors ${
                    !realMode ? 'bg-danger/10 text-danger shadow-sm' : 'text-muted-foreground hover:bg-muted'
                  }`}
                >
                  Demonstração
                </button>
              </div>
              {!qdrantArea && <div className="hidden items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1.5 sm:flex">
                <span className={`h-2 w-2 rounded-full ${statusColor}`} />
                <span className={`text-[10px] font-semibold ${statusTextColor}`}>{systemStatus}</span>
              </div>}
              <HeaderActions user={user} initials={initials} alerts={qdrantArea ? [] : flaggedMetrics}
                scope={(qdrantArea ? [environment, 'Qdrant', selectedCollection] : [environment, period, service]).concat(realMode ? 'Real' : 'Demonstração').filter(Boolean).join(' · ')}
                onSelect={alert => {
                  changeArea(alert.sectionId);
                  setSelection({ sectionId: alert.sectionId, metricId: alert.id });
                }}
                onSignOut={handleSignOut} />
              <Button
                variant="ghost"
                size="icon"
                onClick={handleSignOut}
                data-testid="button-sign-out"
                title="Sair"
                className="h-9 w-9 text-muted-foreground hover:bg-muted"
              >
                <LogOut className="h-[16px] w-[16px]" />
                <span className="sr-only">Sair</span>
              </Button>
            </div>
          </div>
        </header>

        <Tabs id="dashboard-content" tabIndex={-1} value={activeSection} onValueChange={changeArea}
          activationMode="manual" className="mx-auto max-w-[1480px] px-4 pb-10 md:px-8">
          <section className="flex flex-col gap-5 pb-5 pt-7 md:flex-row md:items-end md:justify-between md:pt-8">
            <div>
              <div className="mb-2 flex items-center gap-2" data-testid="text-overview-environment">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-accent px-2.5 py-1 font-mono text-[10px] font-medium uppercase tracking-[.12em] text-primary">
                  <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                  {environment}
                </span>
              </div>
              <h1 className="font-display text-[27px] font-extrabold leading-tight tracking-tight text-foreground md:text-[32px]">
                Visão geral da plataforma
              </h1>
              <p className="mt-1.5 max-w-[560px] text-sm leading-relaxed text-muted-foreground">
                Monitoramento da infraestrutura de IA do Projeto CCD-SB100, uma pesquisa em agricultura apoiada pela
                FAPESP.
              </p>
            </div>
            <div className="flex items-center justify-between gap-4 md:justify-end">
              <div className="text-left md:text-right">
                <div className="font-mono text-[10px] uppercase tracking-[.11em] text-muted-foreground">Fonte de dados</div>
                {qdrantArea ? <Badge variant="secondary">{realMode ? 'API REST do Qdrant' : 'Demonstração'}</Badge> : <DataSourceBadge overviewResult={overviewResult} dataMode={dataMode} />}
              </div>
            </div>
          </section>

          <div className="mb-3">
            <TabsList
              aria-label="Áreas de monitoramento"
              data-testid="tabs-dashboard-sections"
              className="h-auto w-full min-w-0 justify-start gap-1 overflow-x-auto rounded-lg border border-border bg-card p-1"
            >
              {[{ id: 'qdrant', title: 'Qdrant' }, ...sections].map((section) => {
                const Icon = sectionIcons[section.id];
                return (
                  <TabsTrigger
                    key={section.id}
                    value={section.id}
                    data-testid={`tab-${section.id}`}
                    className="min-h-10 min-w-max appearance-none gap-2 rounded-none border-0 border-b-2 border-transparent bg-transparent px-3 py-2 text-sm font-semibold text-muted-foreground focus-visible:ring-inset shadow-none data-[state=active]:border-primary hover:bg-muted data-[state=active]:bg-accent data-[state=active]:text-primary data-[state=active]:shadow-none disabled:opacity-35 md:px-4"
                  >
                    <Icon aria-hidden="true" className="h-3.5 w-3.5" />
                    {section.id === 'database' ? 'Cloud SQL' : section.title}
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </div>

          {realMode && !qdrantArea && (
            <div id="overview-collection" tabIndex={-1} className="mb-4 space-y-2 rounded-lg border bg-card px-4 py-3">
              <p className="text-xs font-semibold">Resumo GCP · Período de referência {period}</p>
              <CollectionStatus {...overviewResult} hasData={Boolean(overviewResult.data)}
                observedAt={overviewResult.data?.generated_at} timeLabel="Resumo gerado em" />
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

          <div className="mb-4 rounded-xl border border-border bg-card">
            <FiltersBar
              period={period}
              setPeriod={value => { setSelection(null); setPeriod(value); }}
              bucket={bucket}
              setBucket={value => { setSelection(null); setBucket(value); }}
              environment={environment}
              realMode={realMode}
              area={activeSection}
              setEnvironment={value => { setSelection(null); setEnvironment(value); setCollection(''); }}
              collectionScope={qdrantArea && realMode && names.length > 0 && (
                <label className="flex min-w-0 items-center gap-2 text-xs font-medium">Coleção
                  <select className="h-9 w-44 max-w-full truncate rounded-md border border-input bg-card px-2.5 focus-visible:outline-2 focus-visible:outline-ring" value={selectedCollection}
                    onChange={event => setCollection(event.target.value)}>
                    {names.map(name => <option key={name}>{name}</option>)}
                  </select>
                </label>
              )}
              service={service}
              setService={setService}
              search={search}
              setSearch={setSearch}
            />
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

          <section aria-label="Resumo operacional" className={qdrantArea
            ? 'mb-5' : 'mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4'}>
            {!qdrantArea && <Card className="gap-0 rounded-lg border-border bg-accent py-0 shadow-none">
              <CardContent className="flex items-center justify-between gap-3 p-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-md bg-card text-primary">
                    <CheckCircle2 className="h-[17px] w-[17px]" />
                  </span>
                  <div>
                    <p className="text-xs text-muted-foreground">Fonte · {realMode ? "GCP" : "Demonstração"}</p>
                    <div className="text-xs font-semibold text-foreground">
                      {apiSuccess ? 'Taxa de sucesso das APIs GCP' : 'Disponibilidade GCP'}
                    </div>
                    <div
                      className="mt-1 font-mono text-[20px] font-medium tracking-[-.04em] text-primary"
                      data-testid="value-fleet-availability"
                    >
                      {platformAvailability}
                    </div>
                    {realMode && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {apiSuccess ? 'Respostas 2xx entre as chamadas do período'
                          : !measuredAvailability ? 'Sem medição de disponibilidade no período'
                          : availabilityMetric?.startsWith('cloudsql.googleapis.com/') ? 'Disponibilidade observada do Cloud SQL'
                          : 'Disponibilidade observada no período'}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {measuredAvailability && availabilityChange && availabilityChange !== 'Sem base de comparação' && (
                    <span className="font-mono text-[10px] text-primary">{availabilityChange}</span>
                  )}
                  <SourceDot source={!realMode ? 'mock' : measuredAvailability
                    ? availabilityReading?.source ?? 'api'
                    : apiSuccess?.source ?? telemetryStatus ?? 'offline'} />
                </div>
              </CardContent>
            </Card>}
            <Card className="gap-0 rounded-lg border-border bg-accent py-0 shadow-none">
              <CardContent className="flex items-center gap-3 p-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-card text-primary">
                  <Database className="h-[17px] w-[17px]" />
                </span>
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">Fonte · API REST do Qdrant</p>
                  <h2 className="text-xs font-semibold text-foreground">Disponibilidade Qdrant</h2>
                  <p role="status" className="mt-1 text-lg font-medium leading-tight">
                    {!realMode ? 'Sem dados demonstrativos' : qdrant.error ? 'Leitura indisponível' : qdrant.data ? 'Acessível' : 'Consultando…'}
                  </p>
                  {realMode && (qdrant.data || qdrant.error) &&
                    <CollectionStatus {...qdrant} hasData={Boolean(qdrant.data)} observedAt={qdrant.data?.observed_at} />
                  }
                </div>
              </CardContent>
            </Card>
            {!qdrantArea && <>
            <Card className="gap-0 rounded-lg border-border bg-card py-0 shadow-none">
              <CardContent className="flex items-center justify-between gap-3 p-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-md bg-muted text-muted-foreground">
                    <Cpu className="h-[17px] w-[17px]" />
                  </span>
                  <div>
                    <p className="text-xs text-muted-foreground">Fonte · {realMode ? "GCP" : "Demonstração"}</p>
                    <div className="text-xs font-semibold text-foreground">
                      Recursos no escopo
                    </div>
                    <div
                      className="mt-1 font-mono text-[20px] font-medium tracking-[-.04em] text-foreground"
                      data-testid="value-resource-count"
                    >
                      {resourceCount}
                      {!realMode ? (
                        <span className="ml-1.5 text-[11px] text-muted-foreground">de 8</span>
                      ) : (
                        <span className="ml-1.5 text-[11px] text-muted-foreground">descobertos</span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-[10px] text-muted-foreground">{environment}</span>
                  <SourceDot source={overviewSource} />
                </div>
              </CardContent>
            </Card>
            <Card className="gap-0 rounded-lg border-border bg-card py-0 shadow-none">
              <CardContent className="flex items-center justify-between gap-3 p-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-md bg-warning/10 text-warning">
                    <Activity className="h-[17px] w-[17px]" />
                  </span>
                  <div>
                    <p className="text-xs text-muted-foreground">Fonte · {realMode ? "API do dashboard · GCP" : "Demonstração"}</p>
                    <div className="text-xs font-semibold text-foreground">Sinais ativos</div>
                    <div
                      className="mt-1 font-mono text-[20px] font-medium tracking-[-.04em] text-foreground"
                      data-testid="value-active-signals"
                    >
                      {realMode && !hasRealData ? '—' : alertCount}
                      <span className="ml-1.5 text-[11px] text-muted-foreground">para revisar</span>
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Badge className="rounded-sm border border-warning/30 bg-warning/10 px-1.5 text-[9px] font-bold uppercase tracking-wide text-warning hover:bg-warning/15">
                    Atenção
                  </Badge>
                  <SourceDot source={overviewSource} />
                </div>
              </CardContent>
            </Card>
            </>}
          </section>

          <div className="overflow-hidden rounded-xl border border-border bg-card shadow-[0_4px_20px_rgba(33,64,45,.035)]">
            <div className="px-4 pt-4 md:px-7">
                {realMode && !qdrantArea && (
                  <ReadingsTable environment={environment} period={period} readings={readings}
                    metricCount={scopedMetrics.length} overviewResult={overviewResult} />
                )}
                <TabsContent value="qdrant" className="pt-4">
                  {realMode ? <div id="qdrant-evidence" tabIndex={-1}>
                    <QdrantCard key={backendEnv} env={backendEnv} name={selectedCollection} {...qdrant} />
                  </div> : <p className="p-4">Sem dados demonstrativos de Qdrant.</p>}
                </TabsContent>
                {visibleSections.map((section) => (
                  <TabsContent key={section.id} value={section.id} className="mt-0 focus-visible:outline-none">
                    <div className="flex flex-col gap-1 pb-4 pt-5 sm:flex-row sm:items-end sm:justify-between">
                      <div>
                        <div className="font-mono text-[9px] font-medium tracking-[.16em] text-muted-foreground">
                          {section.eyebrow}
                        </div>
                        <h2 className="mt-1 font-display text-[19px] font-bold tracking-[-.04em] text-foreground">
                          {section.id === 'database' ? 'Cloud SQL' : section.title}{' '}
                          <span className="font-sans text-[13px] font-normal tracking-normal text-muted-foreground">
                            / {section.summary}
                          </span>
                        </h2>
                      </div>
                      <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                        <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                        Janela de análise: <span className="font-mono font-medium text-muted-foreground">{period}</span>
                        {bucket !== 'auto' && (
                          <span className="ml-1 font-mono text-muted-foreground">· bucket {bucket}</span>
                        )}
                      </div>
                      {section.id === active?.id && section.metrics.length > 0 &&
                        <SectionExport section={section} reportEnvironment={backendEnv} {...exportProps} />}
                    </div>

                    {section.metrics.length > 0 ? (
                      <div className="grid grid-cols-1 gap-3 pb-5 sm:grid-cols-2 xl:grid-cols-3">
                        {section.metrics.map((item) => (
                          <MetricCard
                            key={item.id}
                            metric={item}
                            period={period}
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
                          <div className="mb-2 flex items-start justify-between gap-3">
                            <div>
                              <h3 className="text-[12px] font-bold text-foreground">Atividade dos recursos</h3>
                              {currentSeries.length > 0 && (
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {realMode && overviewChart
                                    ? `${overviewChart.labels.length} pontos · ${period}`
                                    : `Dados de demonstração · ${period}`}
                                </p>
                              )}
                            </div>
                            <div className="flex flex-wrap justify-end gap-x-3 gap-y-1">
                              {currentSeries.map((line) => (
                                <span key={line.name} className="inline-flex items-center gap-1.5 text-[9px] text-muted-foreground">
                                  <i
                                    className="h-1.5 w-1.5 rounded-full"
                                    style={{ backgroundColor: line.color ?? '#216b4e' }}
                                  />
                                  {line.name}
                                </span>
                              ))}
                            </div>
                          </div>
                          <div className="w-full min-w-0 max-w-full overflow-hidden">
                            {active?.id === section.id && currentSeries.length > 0 && (
                              <ApexChart
                                key={`${section.id}-${period}-${bucket}-${realMode ? 'real' : 'mock'}`}
                                labels={chartLabels}
                                series={currentSeries}
                                type={section.id === 'storage' ? 'bar' : 'area'}
                                stacked={section.id === 'storage'}
                              />
                            )}
                            {!currentSeries.length && (
                              <p className="rounded-md bg-muted px-4 py-3 text-sm text-muted-foreground">
                                {overviewResult.loading ? 'Consultando séries…'
                                  : overviewResult.error ? 'Não foi possível carregar as séries.'
                                  : 'Nenhuma série disponível para este período.'}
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
                    <Sparkles className="h-6 w-6 text-muted-foreground" />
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
            </div>
            {realMode && !qdrantArea && (
              <section aria-labelledby="diagnostics-heading" className="mt-5 border-t border-border pt-4">
                <h2 id="diagnostics-heading" className="px-4 text-base font-semibold md:px-7">Fontes e diagnóstico</h2>
                <ProjectTelemetry key={backendEnv} env={backendEnv} period={period} onSamples={recordMonitoringSamples} />
                {activeSection === 'sla' && <MetricSourceOverview />}
                <MetricExplorer env={backendEnv} period={period} onSamples={recordMonitoringSamples} />
              </section>
            )}
            {!qdrantArea && <div className="flex flex-col gap-2 border-t border-border bg-background px-4 py-3 text-[9px] text-muted-foreground sm:flex-row sm:items-center sm:justify-between md:px-7">
              <div className="flex items-center gap-2">
                <span className="font-mono font-medium tracking-wide text-muted-foreground">CCD-SB100</span>
                <span className="h-3 w-px bg-muted" />
                <span>
                  {!realMode
                    ? 'Modo demonstração · dados mock locais'
                    : liveHasSeries
                      ? 'Métricas em tempo real · GCP Cloud Monitoring API v3'
                      : overviewResult.data
                        ? 'Métricas agregadas · API /api/v1/metrics/overview'
                        : 'Aguardando dados reais do GCP'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span>{resourceCount} recursos no escopo</span>
                <span className="h-1 w-1 rounded-full bg-border" />
                <span className="font-mono">
                  Janela {period} {bucket !== 'auto' ? `· bucket ${bucket}` : ''}
                </span>
              </div>
            </div>}
          </div>
        </Tabs>
        <DrilldownDialog
          key={selectedMetric ? `${selectedCategory}:${selectedMetric.id}` : 'closed'}
          thresholdAction={thresholdName &&
            <MetricThresholdEditor key={thresholdName} metricName={thresholdName}
              unit={selectedMetric?.unit} onSaved={overviewResult.refetch} />}
          exportAction={selectedSection && selectedMetric &&
            <SectionExport section={selectedSection} metric={selectedMetric} {...exportProps} />}
          metric={selectedMetric}
          category={selectedCategory}
          environment={environment}
          period={period}
          realMode={realMode}
          onClose={() => setSelection(null)}
        />
      </main>
    </TooltipProvider>
  );
}

export default Dashboard;
