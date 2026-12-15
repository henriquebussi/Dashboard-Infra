import { ArrowDownRight, ArrowRight, ArrowUpRight, Minus } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ApexChart } from './ApexChart';
import type { Metric, Period } from './mock-data';
import { getMetricHistory } from './metricHistory';
import type { CalendarRange } from '@/lib/calendarRange';
import type { Bucket } from '@/lib/api';
import { SourceBadge, type DataSource } from './SourceDot';
import { formatSampleTime, periodNames } from './metricPresentation';

type Props = {
  metric: Metric;
  period: Period;
  range?: CalendarRange;
  bucket?: Bucket;
  periodLabel?: string;
  multiplier: number;
  onSelect: (metric: Metric) => void;
  dataSource?: DataSource;
  refreshFailed?: boolean;
};

export function MetricCard({ metric, period, range, bucket, periodLabel = periodNames[period], multiplier, onSelect, dataSource, refreshFailed }: Props) {
  const isAvailable = metric.available !== false;
  const resolvedSource: DataSource = metric.source ?? dataSource ?? (metric.isLive ? 'gcp' : 'mock');

  const chart = getMetricHistory(metric, period, multiplier, range, bucket);
  const latest = (metric.resourceHistoryOnly ? chart?.labels ?? [] : metric.timestamps ?? []).reduce((previous, timestamp) => {
    const time = Date.parse(timestamp);
    return Number.isFinite(time) ? Math.max(previous, time) : previous;
  }, -Infinity);
  const lastSample = Number.isFinite(latest) ? new Date(latest).toISOString() : null;

  const TrendIcon = metric.trend === 'up' ? ArrowUpRight : metric.trend === 'down' ? ArrowDownRight : Minus;
  const severityLabel = metric.severity === 'critical' ? 'Crítico' : 'Atenção';

  return (
    <Card className="group overflow-hidden rounded-lg border-border bg-card shadow-none">
      <CardContent className="p-0">
        <button
          type="button"
          onClick={() => onSelect(metric)}
          data-testid={`button-metric-${metric.id}`}
          className="w-full text-left motion-safe:transition-colors motion-safe:duration-100 hover:bg-muted/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
        >
          <div className="flex min-h-29 flex-col justify-between p-4 pb-2">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <span className="min-w-0 break-words text-sm font-semibold text-foreground">
                {metric.label}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {metric.severity && isAvailable && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Badge
                        data-testid={`badge-alert-${metric.id}`}
                        className={
                          metric.severity === 'critical'
                            ? 'min-h-5 gap-1 rounded-sm border border-danger/30 bg-danger/10 px-1.5 text-xs font-medium text-danger hover:bg-danger/10'
                            : 'min-h-5 gap-1 rounded-sm border border-warning/30 bg-warning/10 px-1.5 text-xs font-medium text-warning hover:bg-warning/15'
                        }
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            metric.severity === 'critical' ? 'bg-danger' : 'bg-warning'
                          }`}
                        />
                        {severityLabel}
                      </Badge>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-56 text-xs">
                      {metric.action ?? 'Revise a pressão do recurso e as mudanças recentes.'}
                    </TooltipContent>
                  </Tooltip>
                )}

                <SourceBadge provider={metric.provider} source={isAvailable ? resolvedSource : 'unavailable'} />
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-end justify-between gap-2">
              <div>
                <div
                  className={`text-2xl font-semibold tabular-nums leading-tight tracking-tight ${
                    isAvailable ? 'text-foreground' : 'text-muted-foreground'
                  }`}
                  data-testid={`value-metric-${metric.id}`}
                >
                  {isAvailable ? metric.value : 'Indisponível'}
                </div>

                {isAvailable ? (
                  <div
                    className={`mt-1.5 inline-flex flex-wrap items-center gap-1 text-xs font-medium tabular-nums ${
                      metric.trend === 'down'
                        ? 'text-primary'
                        : metric.severity
                        ? 'text-warning'
                        : 'text-muted-foreground'
                    }`}
                  >
                    <TrendIcon aria-hidden="true" className="h-3 w-3" />
                    {metric.change}
                    {metric.change !== 'Sem base de comparação' && metric.change !== '—' &&
                      <span className="font-sans font-normal text-muted-foreground">em relação ao período anterior</span>}
                  </div>
                ) : null}
              </div>
              <ArrowRight aria-hidden="true" className="mb-1 h-4 w-4 shrink-0 text-muted-foreground" />
            </div>
          </div>
          {chart ? <ApexChart {...chart} compact />
            : isAvailable && <p className="px-4 pb-3 text-xs text-muted-foreground">Sem histórico disponível neste filtro.</p>}
        </button>
        <div className="space-y-1 border-t border-border px-4 py-2.5 text-xs leading-relaxed text-muted-foreground">
          <p>
            {metric.monitoredService && `${metric.monitoredService} · `}
            {metric.windowStart && metric.windowEnd
              ? `${formatSampleTime(metric.windowStart)} a ${formatSampleTime(metric.windowEnd)} UTC`
              : `Período ${periodLabel}`}
            {metric.resourceHistoryOnly && ' · Valor agregado, gráfico por recurso'}
            {isAvailable && lastSample && <> · Última amostra{' '}
              <time dateTime={lastSample}>{formatSampleTime(lastSample)}</time> UTC
            </>}
            {isAvailable && refreshFailed && <span className="font-medium text-warning"> · Dados desatualizados</span>}
          </p>
          {metric.metricType && <p className="break-all">Cloud Monitoring · {metric.metricType}</p>}
          {metric.observedBuckets !== undefined && <p>
            Cobertura · {metric.observedBuckets} intervalos observados
            {metric.sampleCount !== undefined && ` · ${metric.sampleCount.toLocaleString('pt-BR')} consultas`}
          </p>}
          {metric.collectedAt && <p>Coleta do indicador{' '}
            <time dateTime={metric.collectedAt}>{formatSampleTime(metric.collectedAt)}</time> UTC
          </p>}
          <p>{metric.reason && (!isAvailable || resolvedSource === 'estimated' || metric.id === 'slow-queries') ? metric.reason : metric.description}</p>
        </div>
      </CardContent>
    </Card>
  );
}
