import { ArrowUpRight } from 'lucide-react';
import type { OverviewResponse } from '@/lib/api';
import type { Metric, SectionData } from './mock-data';
import { SourceBadge } from './SourceDot';

type Summary = NonNullable<OverviewResponse['monitoring_summary']>;
type Alert = Metric & { section: string; sectionId: string };
type Props = {
  demo: boolean;
  loading: boolean;
  stale: boolean;
  summary?: Summary;
  healthLabel: string;
  availability: string | null;
  availabilityTarget: string;
  sections: SectionData[];
  alerts: Alert[];
  onMetric: (sectionId: string, metricId: string) => void;
};

const tile = 'min-w-0 bg-card px-3 py-1.5 sm:px-4 sm:py-3';
const label = 'text-xs font-medium text-muted-foreground';
const value = 'text-base font-semibold leading-tight tabular-nums sm:text-lg';
const action = 'group inline-flex min-h-8 max-w-full items-center gap-1.5 rounded text-left font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2';

export function DashboardOverview({ demo, loading, stale, summary, healthLabel, availability, availabilityTarget, sections, alerts, onMetric }: Props) {
  const cloud = sections.find(section => section.id === 'cloud');
  const cost = cloud?.metrics.find(metric => metric.id === 'cost');
  const usage = cloud?.metrics.filter(metric => metric.id === 'cpu' || metric.id === 'ram') ?? [];
  const availabilitySource = sections.find(section => section.id === 'sla')?.metrics.find(metric => metric.id === 'availability')?.source;
  const critical = alerts.filter(alert => alert.severity === 'critical').length;
  const health = demo ? (critical ? 'Crítica' : alerts.length ? 'Atenção' : 'Sem alertas nas leituras') : healthLabel;
  const alertText = loading ? 'Aguardando leituras…' : summary?.observed || demo
    ? 'Nenhum alerta ativo nas leituras.' : 'Sem cobertura para avaliar alertas.';

  function alertList(items: Alert[]) {
    return <ul className="divide-y divide-border">
      {items.map(alert => <li key={`${alert.sectionId}.${alert.id}`}>
        <button type="button" onClick={() => onMetric(alert.sectionId, alert.id)}
          className="flex w-full min-w-0 items-center justify-between gap-3 rounded px-1 py-1 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2">
          <span className="min-w-0">
            <span className="block break-words text-sm font-medium">{alert.label}</span>
            <span className="block text-xs text-muted-foreground">{alert.section} · <span className={alert.severity === 'critical' ? 'font-medium text-danger' : 'font-medium text-warning'}>
              {alert.severity === 'critical' ? 'Crítico' : 'Atenção'}
            </span></span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5 text-sm font-semibold tabular-nums">
            {alert.value}<ArrowUpRight aria-hidden="true" className="size-3.5 text-muted-foreground" />
          </span>
        </button>
      </li>)}
    </ul>;
  }

  return <div className="grid min-w-0 items-start gap-2 sm:gap-3 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
    <section aria-labelledby="overview-operations-heading" className="min-w-0 overflow-hidden rounded-lg border border-border bg-card">
      <h2 id="overview-operations-heading" className="sr-only">Resumo operacional</h2>
      <dl className="grid grid-cols-2 gap-px bg-border">
        <div className={tile}>
          <dt className={label}>Saúde operacional</dt>
          <dd data-testid="value-operational-health" className={`mt-1 ${value} ${health === 'Crítica' ? 'text-danger' : health === 'Atenção' ? 'text-warning' : ''}`}>{health}</dd>
          {stale && <dd><p role="status" className="mt-0.5 text-xs font-medium text-warning">Dados desatualizados</p></dd>}
        </div>
        <div className={tile}>
          <dt className={label}>Cobertura operacional</dt>
          <dd data-testid="value-operational-coverage" className={`mt-1 ${value}`}>
            {summary ? `${summary.observed} de ${summary.total}` : demo ? 'Simulada' : loading ? 'Em avaliação' : 'Sem avaliação'}
          </dd>
          {summary && <dd className="mt-0.5 text-xs text-muted-foreground">{demo ? 'Indicadores simulados' : 'Indicadores GCP medidos'}</dd>}
        </div>
        <div className={tile}>
          <dt className={label}>Disponibilidade</dt>
          <dd className={`mt-1 ${value}`} data-testid="value-fleet-availability">
            {availability ?? (loading ? 'Consultando…' : 'Sem medição')}
          </dd>
          <dd className="text-xs text-muted-foreground">
            {demo ? 'Simulada' : availability ? availabilityTarget : 'Alvos monitorados'}
            {!demo && availability && availabilitySource === 'cache' && ' · Cache'}
          </dd>
          <dd><button type="button" onClick={() => onMetric('sla', 'availability')} className={`${action} text-xs`}>
            Detalhes do SLA <ArrowUpRight aria-hidden="true" className="size-3" />
          </button></dd>
        </div>
        <div className={tile}>
          <dt className={label}>Utilização · Compute Engine</dt>
          <dd className="mt-0.5">
            <ul>{usage.map(metric => <li key={metric.id}>
              <button type="button" onClick={() => onMetric('cloud', metric.id)} className={`${action} min-h-8 text-xs`}>
                <span>{metric.id === 'cpu' ? 'CPU' : 'Memória'}</span>
                <span className="font-semibold text-foreground tabular-nums">
                  {metric.available !== false ? metric.value : loading ? 'Consultando…' : 'Sem leitura'}
                </span>
                <ArrowUpRight aria-hidden="true" className="size-3 shrink-0" />
              </button>
            </li>)}</ul>
          </dd>
        </div>
      </dl>
    </section>

    <section aria-labelledby="overview-alerts-heading" className="min-w-0 rounded-lg border border-border bg-card px-3 py-1.5 sm:px-4 sm:py-2.5 lg:col-start-2 lg:row-span-2 lg:row-start-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h2 id="overview-alerts-heading" className="text-sm font-semibold">Alertas do ambiente</h2>
        {alerts.length > 0 && <p className="text-xs text-muted-foreground tabular-nums" data-testid="overview-alert-count">
          {alerts.length} {alerts.length === 1 ? 'ativo' : 'ativos'}{critical > 0 && <span className="font-semibold text-danger">
            {' · '}{critical} {critical === 1 ? 'crítico' : 'críticos'}
          </span>}
        </p>}
      </div>
      {alerts.length ? <>
        {alertList(alerts.slice(0, 2))}
        {alerts.length > 2 && <details className="border-t border-border">
          <summary className="flex min-h-8 w-fit cursor-pointer items-center rounded text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2">
            Mais {alerts.length - 2} {alerts.length === 3 ? 'alerta' : 'alertas'}
          </summary>
          {alertList(alerts.slice(2))}
        </details>}
      </> : <p className="mt-1 text-xs text-muted-foreground">{alertText}</p>}
    </section>

    <section aria-labelledby="overview-cost-heading" className={`${tile} flex flex-wrap items-center justify-between gap-x-4 rounded-lg border border-border`}>
      <div className="min-w-0">
        <h2 id="overview-cost-heading" className={label}>Custos de infraestrutura</h2>
        <p data-testid="value-overview-cost" className={`mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 ${value}`}>
          {cost && cost.available !== false ? cost.value : loading ? 'Consultando…' : 'Indisponíveis'}
          {cost && cost.available !== false && <SourceBadge source={demo ? 'demo' : cost.source ?? 'unavailable'} provider={cost.provider} />}
        </p>
        {(!cost || cost.available === false) && !loading && <p className="mt-0.5 text-xs text-muted-foreground">
          {cost?.reason ?? 'Sem dados de faturamento'}
        </p>}
      </div>
      <button type="button" onClick={() => onMetric('cloud', 'cost')} className={`${action} text-xs`}>
        Detalhes de custos <ArrowUpRight aria-hidden="true" className="size-3" />
      </button>
    </section>
  </div>;
}
