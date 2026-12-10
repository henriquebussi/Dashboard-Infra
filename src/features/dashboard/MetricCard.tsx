import { ArrowDownRight, ArrowRight, ArrowUpRight, Minus } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ApexChart } from './ApexChart';
import { generateHourlySeries, type Metric, type Period } from './mock-data';
import { SourceBadge, type DataSource } from './SourceDot';
import { formatSampleTime } from './metricPresentation';

type Props = {
  metric: Metric;
  period: Period;
  multiplier: number;
  onSelect: (metric: Metric) => void;
  dataSource?: DataSource;
  refreshFailed?: boolean;
};

export function MetricCard({ metric, period, multiplier, onSelect, dataSource, refreshFailed }: Props) {
  const isAvailable = metric.available !== false;
  const resolvedSource: DataSource = metric.source ?? dataSource ?? (metric.isLive ? 'gcp' : 'mock');

  const latest = (metric.timestamps ?? []).reduce((previous, timestamp) => {
    const time = Date.parse(timestamp);
    return Number.isFinite(time) ? Math.max(previous, time) : previous;
  }, -Infinity);
  const lastSample = Number.isFinite(latest) ? new Date(latest).toISOString() : null;
  const hasHistory = isAvailable && metric.series.length > 0;
  const chart = !hasHistory ? null : metric.isLive
    ? {
        values: metric.series,
        labels: metric.timestamps?.length === metric.series.length
          ? metric.timestamps.map(timestamp => {
              const date = new Date(timestamp);
              return Number.isNaN(date.getTime()) ? timestamp : date.toISOString().slice(11, 16);
            })
          : metric.series.map((_, index) => String(index + 1)),
      }
    : generateHourlySeries(period, metric.series.map(value => value * multiplier));

  const TrendIcon = metric.trend === 'up' ? ArrowUpRight : metric.trend === 'down' ? ArrowDownRight : Minus;
  const severityLabel = metric.severity === 'critical' ? 'crítico' : 'atenção';

  return (
    <Card className="group overflow-hidden rounded-lg border-border bg-card shadow-[0_1px_2px_rgba(24,48,35,.025)] transition-[border-color,box-shadow] motion-reduce:transition-none hover:border-border hover:shadow-[0_8px_22px_rgba(34,78,53,.065)]">
      <CardContent className="p-0">
        <button
          type="button"
          onClick={() => onSelect(metric)}
          data-testid={`button-metric-${metric.id}`}
          className="w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
        >
          <div className="flex min-h-[142px] flex-col justify-between p-4 pb-2">
            <div className="flex items-start justify-between gap-2">
              <span className="min-w-0 break-words text-xs font-semibold text-muted-foreground">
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
                            ? 'h-5 gap-1 rounded-sm border border-danger/30 bg-danger/10 px-1.5 text-[9px] font-bold uppercase tracking-wide text-danger hover:bg-danger/10'
                            : 'h-5 gap-1 rounded-sm border border-warning/30 bg-warning/10 px-1.5 text-[9px] font-bold uppercase tracking-wide text-warning hover:bg-warning/15'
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

                {isAvailable && <SourceBadge provider={metric.provider} source={resolvedSource} />}
              </div>
            </div>

            <div className="mt-4 flex items-end justify-between gap-2">
              <div>
                <div
                  className={`font-display text-[27px] font-bold tabular-nums leading-none tracking-[-.045em] ${
                    isAvailable ? 'text-foreground' : 'text-muted-foreground'
                  }`}
                  data-testid={`value-metric-${metric.id}`}
                >
                  {isAvailable ? metric.value : 'Indisponível'}
                </div>

                {isAvailable ? (
                  <div
                    className={`mt-2 inline-flex items-center gap-1 font-mono text-[10px] font-medium ${
                      metric.trend === 'down'
                        ? 'text-primary'
                        : metric.severity
                        ? 'text-warning'
                        : 'text-muted-foreground'
                    }`}
                  >
                    <TrendIcon className="h-3 w-3" />
                    {metric.change}
                    <span className="font-sans font-normal text-muted-foreground">vs. período anterior</span>
                  </div>
                ) : null}
              </div>
              <ArrowRight aria-hidden="true" className="mb-1 h-4 w-4 shrink-0 text-muted-foreground motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5" />
            </div>
          </div>
          {chart ? <ApexChart
            labels={chart.labels}
            series={[{ name: metric.label, values: chart.values }]}
            compact
          /> : isAvailable && <p className="px-4 pb-3 text-xs text-muted-foreground">Sem histórico disponível.</p>}
        </button>
        <div className="space-y-1 border-t border-border px-4 py-2 text-xs text-muted-foreground">
          <p>
            Período {period}
            {isAvailable && lastSample && <> · Última amostra{' '}
              <time dateTime={lastSample}>{formatSampleTime(lastSample)}</time> UTC
            </>}
            {isAvailable && refreshFailed && <span className="font-medium text-warning"> · Dados desatualizados</span>}
          </p>
          <p>{metric.reason && (!isAvailable || resolvedSource === 'estimated' || metric.id === 'slow-queries') ? metric.reason : metric.description}</p>
        </div>
      </CardContent>
    </Card>
  );
}
