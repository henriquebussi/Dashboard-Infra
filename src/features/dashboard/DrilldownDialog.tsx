import { useRef, useState } from 'react';
import {
  BrainCircuit,
  CircleAlert,
  Cloud,
  Database,
  FileText,
  HardDrive,
  Layers,
  Lightbulb,
  ShieldCheck,
  Workflow,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CollectionStatus } from './CollectionStatus';
import { ApexChart } from './ApexChart';
import { getMetricHistory } from './metricHistory';
import { SourceBadge } from './SourceDot';
import type { Environment, Metric, Period } from './mock-data';
import type { CalendarRange } from '@/lib/calendarRange';
import type { Bucket } from '@/lib/api';
import {
  envToBackend,
  useGcpErrors,
  useGcpResources,
  useSlowQueries,
  useTokenUsage,
} from '@/lib/useMetrics';

type Props = {
  metric: Metric | null;
  category?: string;
  environment?: Environment;
  period?: Period;
  periodLabel?: string;
  customPeriod?: boolean;
  range?: CalendarRange;
  bucket?: Bucket;
  multiplier?: number;
  realMode?: boolean;
  thresholdAction?: React.ReactNode;
  exportAction?: React.ReactNode;
  onClose: () => void;
};

const categoryIcons: Record<string, typeof Database> = {
  database: Database,
  cloud: Cloud,
  storage: HardDrive,
  processing: Workflow,
  tokens: BrainCircuit,
  sla: ShieldCheck,
};

function periodToHours(period?: Period): number {
  switch (period) {
    case '1h':
      return 1;
    case '24h':
      return 24;
    case '7d':
      return 168;
    case '30d':
      return 720;
    default:
      return 24;
  }
}

function formatLogTimestamp(ts: string | null): string {
  if (!ts) return '—';
  try {
    const dt = new Date(ts);
    if (Number.isNaN(dt.getTime())) return ts;
    return dt.toLocaleString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: '2-digit',
      month: '2-digit',
    });
  } catch {
    return ts;
  }
}

export function DrilldownDialog({
  metric,
  category = 'database',
  environment = 'Produção',
  period = '24h',
  periodLabel = period,
  customPeriod = false,
  range,
  bucket,
  multiplier = 1,
  realMode = true,
  thresholdAction,
  exportAction,
  onClose,
}: Props) {
  const returnFocus = useRef<HTMLElement | null>(null);
  const [activeTab, setActiveTab] = useState<string>('resources');

  const backendEnv = envToBackend(environment);
  const hours = periodToHours(period);

  const showLiveDetails = Boolean(metric) && realMode;
  const isDatabase = realMode && !customPeriod && category === 'database';
  const isTokens = realMode && !customPeriod && category === 'tokens';
  const isSla = realMode && !customPeriod && category === 'sla';

  const gcpResourcesResult = useGcpResources({ env: backendEnv }, showLiveDetails && activeTab === 'resources');
  const slowQueriesResult = useSlowQueries(backendEnv, { hours, thresholdMs: 500 },
    showLiveDetails && isDatabase && activeTab === 'slow_queries');
  const tokenUsageResult = useTokenUsage(backendEnv, hours, 120,
    showLiveDetails && isTokens && activeTab === 'token_usage');
  const gcpErrorsResult = useGcpErrors(backendEnv, { hours, maxEntries: 50 },
    showLiveDetails && isSla && activeTab === 'error_logs');

  if (!metric) return null;

  const IconComponent = categoryIcons[category] ?? Database;
  const severityLabel = metric.severity === 'critical' ? 'crítico' : 'atenção';
  const isAvailable = metric.available !== false;
  const history = getMetricHistory(metric, period, multiplier, range, bucket);

  return (
    <Dialog open={Boolean(metric)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="dialog-metric-detail"
        className="max-h-[92dvh] min-w-0 overflow-x-hidden rounded-xl border-border bg-card p-0 text-card-foreground sm:max-w-[760px]"
        onOpenAutoFocus={() => {
          returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        onCloseAutoFocus={event => {
          if (!returnFocus.current?.isConnected) return;
          event.preventDefault();
          returnFocus.current.focus();
        }}>
        {/* Header */}
        <div className="border-b border-border bg-card px-6 pb-5 pt-6">
          <DialogHeader>
            <div className="mb-3 flex flex-wrap items-center gap-2 pr-8">
              <span className="flex h-8 w-8 items-center justify-center rounded-md bg-muted text-muted-foreground">
                <IconComponent className="h-4 w-4" />
              </span>
              <span className="text-[10px] font-bold uppercase tracking-[.16em] text-muted-foreground">
                Detalhes da métrica
              </span>
              <div className="ml-auto flex items-center gap-2">
                <SourceBadge provider={metric.provider} source={metric.source ?? (realMode ? 'gcp' : 'demo')} />
                {metric.severity && (
                  <Badge className={metric.severity === 'critical' ? 'rounded-sm border border-danger/30 bg-danger/10 text-danger' : 'rounded-sm border border-warning/30 bg-warning/10 text-warning'}>
                    {severityLabel}
                  </Badge>
                )}
              </div>
            </div>
            <DialogTitle className="font-display text-[23px] font-bold tracking-[-.035em] text-foreground">
              {metric.label}
            </DialogTitle>
            <DialogDescription className="text-sm leading-relaxed text-muted-foreground">
              {metric.description}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-3 flex flex-wrap items-start gap-2">
            {exportAction}
            {thresholdAction}
          </div>

          <div className="mt-5 space-y-2">
            <div>
              <span className="font-display text-[38px] font-bold leading-none tracking-[-.05em] text-foreground">
                {metric.value}
              </span>
              {metric.resourceHistoryOnly && <p className="mt-1 text-xs text-muted-foreground">Valor agregado do ambiente</p>}
              {isAvailable && <span className="mt-2 block text-xs text-muted-foreground">
                {metric.change} vs. período anterior ({periodLabel})
              </span>}
            </div>
            {!isAvailable && metric.reason && (
              <div className="break-words text-sm text-muted-foreground">
                Motivo: {metric.reason.startsWith('No time-series data returned for ')
                  ? 'Nenhuma série temporal retornada para esta métrica no período selecionado.'
                  : metric.reason}
              </div>
            )}
          </div>
          {metric.action && (
            <div className="mt-4 rounded-lg border border-border bg-accent/60 p-3.5">
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <Lightbulb aria-hidden="true" className="h-4 w-4 text-primary" /> Recomendação
              </h3>
              <p className="mt-1.5 text-sm leading-relaxed">{metric.action}</p>
            </div>
          )}
        </div>

        <section aria-labelledby="metric-history-title" className="min-w-0 border-b border-border px-4 py-4 sm:px-6">
          <h3 id="metric-history-title" className="text-sm font-semibold">Histórico da estatística</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {[environment, periodLabel, metric.unit, history?.timestamps && 'UTC'].filter(Boolean).join(' · ')}
            {metric.resourceHistoryOnly && ` · ${history?.series.length === 1 ? history.series[0].name : 'Recursos da busca'}`}
          </p>
          {history ? <div className="mt-3 min-w-0" data-testid="metric-history">
            <ApexChart {...history} zoomable={history.labels.length > 1} />
          </div> : <p className="mt-3 text-sm text-muted-foreground">Sem amostras para este filtro.</p>}
        </section>

        {/* Navigation Tabs */}
        <div className="px-6 pt-4">
          <Tabs value={activeTab} onValueChange={setActiveTab} activationMode="manual">
            <TabsList aria-label="Detalhes da métrica" className="h-10 w-full justify-start overflow-x-auto rounded-md border border-border bg-muted p-0.5">
              <TabsTrigger value="resources" className="gap-1.5 text-xs font-semibold data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-sm">
                <Layers className="h-3.5 w-3.5" />
                Recursos
              </TabsTrigger>
              {isDatabase && (
                <TabsTrigger value="slow_queries" className="gap-1.5 text-xs font-semibold data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-sm">
                  <Database className="h-3.5 w-3.5" />
                  Consultas Lentas
                </TabsTrigger>
              )}
              {isTokens && (
                <TabsTrigger value="token_usage" className="gap-1.5 text-xs font-semibold data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-sm">
                  <BrainCircuit className="h-3.5 w-3.5" />
                  Uso de Tokens
                </TabsTrigger>
              )}
              {isSla && (
                <TabsTrigger value="error_logs" className="gap-1.5 text-xs font-semibold data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-sm">
                  <FileText className="h-3.5 w-3.5" />
                  Logs de Erro (Cloud Logging)
                </TabsTrigger>
              )}
            </TabsList>
            {realMode && customPeriod && ['database', 'tokens', 'sla'].includes(category) &&
              <p className="mt-2 text-xs text-muted-foreground">Para consultar os logs, selecione um dos períodos predefinidos.</p>}

            {/* TAB: Resources */}
            <TabsContent value="resources" className="mt-4 focus-visible:outline-none">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-[11px] font-bold uppercase tracking-[.12em] text-muted-foreground">
                  Recursos Monitorados
                </h3>
                <span className="font-mono text-[10px] text-muted-foreground">
                  {metric.resources.length} instâncias
                </span>
              </div>

              {metric.resources.length > 0 ? (
                <div className="divide-y divide-border rounded-lg border border-border">
                  {metric.resources.map((resource, index) => (
                    <div
                      key={resource.name}
                      data-testid={`row-resource-${metric.id}-${index}`}
                      className="flex items-center justify-between gap-3 px-3.5 py-3 transition-colors hover:bg-card"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              resource.severity === 'critical'
                                ? 'bg-danger'
                                : resource.severity === 'warning'
                                  ? 'bg-warning'
                                  : 'bg-primary'
                            }`}
                          />
                          <span className="truncate">{resource.name}</span>
                        </div>
                        {resource.detail && (
                          <div className="ml-3.5 mt-0.5 text-[10px] text-muted-foreground">{resource.detail}</div>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {resource.severity && <CircleAlert className="h-3.5 w-3.5 text-warning" />}
                        <span className="font-mono text-xs font-medium text-foreground">{resource.value}</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-border bg-card p-6 text-center text-xs text-muted-foreground">
                  Nenhum detalhamento individual de recurso disponível para esta métrica no escopo atual.
                </div>
              )}

              {/* Discovered GCP Resources inventory */}
              {realMode && gcpResourcesResult.data && gcpResourcesResult.data.length > 0 && (
                <div className="mt-5">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-[.12em] text-muted-foreground">
                      Inventário Descoberto via Labels GCP ({gcpResourcesResult.data.length})
                    </span>
                  </div>
                  <div className="max-h-40 overflow-y-auto rounded-lg border border-border bg-card p-2 text-xs">
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {gcpResourcesResult.data.slice(0, 8).map((res) => (
                        <div key={res.name} className="flex items-center justify-between rounded border border-border bg-card px-2.5 py-1.5">
                          <div className="min-w-0">
                            <div className="truncate font-medium text-foreground">{res.name}</div>
                            <div className="text-[9px] text-muted-foreground">{res.service} · {res.region}</div>
                          </div>
                          <span className="ml-2 font-mono text-[10px] text-muted-foreground">{res.resource_type}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </TabsContent>

            {/* TAB: Slow Queries (Cloud SQL) */}
            {isDatabase && (
              <TabsContent value="slow_queries" className="mt-4 focus-visible:outline-none">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <h3 className="text-[11px] font-bold uppercase tracking-[.12em] text-muted-foreground">
                      Consultas Cloud SQL (≥ 500 ms)
                    </h3>
                    {slowQueriesResult.data?.capped && (
                      <Badge className="border-warning/30 bg-warning/10 text-[9px] font-bold text-warning">
                        Amostra Bounded (50 registros)
                      </Badge>
                    )}
                  </div>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {slowQueriesResult.data?.entries.length ?? 0} consultas
                  </span>
                </div>

                {(slowQueriesResult.loading || slowQueriesResult.stale || slowQueriesResult.error) && (
                  <div className="mb-3">
                    <CollectionStatus {...slowQueriesResult} hasData={Boolean(slowQueriesResult.data)} detail={slowQueriesResult.error?.message} />
                  </div>
                )}
                {slowQueriesResult.data && slowQueriesResult.data.entries.length > 0 ? (
                  <div tabIndex={0} role="region" aria-label="Registros do período"
                    className="max-h-[320px] overflow-auto rounded-lg border border-border focus-visible:outline-2 focus-visible:outline-primary">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 border-b border-border bg-card text-[10px] uppercase tracking-wider text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">Horário</th>
                          <th className="px-3 py-2">Duração</th>
                          <th className="px-3 py-2">Banco</th>
                          <th className="px-3 py-2">Consulta SQL</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border bg-card">
                        {slowQueriesResult.data.entries.map((item, idx) => (
                          <tr key={idx} className="hover:bg-card">
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-muted-foreground">
                              {formatLogTimestamp(item.timestamp)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-danger">
                              {item.duration_ms !== null ? `${item.duration_ms} ms` : '—'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-muted-foreground">
                              {item.database_id ?? 'default'}
                            </td>
                            <td className="max-w-[340px] truncate px-3 py-2 font-mono text-[11px] text-foreground" title={item.query_text}>
                              <code>{item.query_text}</code>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : slowQueriesResult.data && (
                  <div className="rounded-lg border border-dashed border-border bg-card p-6 text-center text-xs text-muted-foreground">
                    Nenhuma consulta lenta identificada nos logs do Cloud SQL na janela selecionada ({period}).
                  </div>
                )}
              </TabsContent>
            )}

            {/* TAB: Token Usage (Vertex AI) */}
            {isTokens && (
              <TabsContent value="token_usage" className="mt-4 focus-visible:outline-none">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <h3 className="text-[11px] font-bold uppercase tracking-[.12em] text-muted-foreground">
                      Consumo de Tokens & Predições
                    </h3>
                    {(tokenUsageResult.data?.capped || tokenUsageResult.data?.estimated) && (
                      <Badge className="border-warning/30 bg-warning/10 text-[9px] font-bold text-warning">
                        Amostra Bounded
                      </Badge>
                    )}
                  </div>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {tokenUsageResult.data?.entries.length ?? 0} eventos
                  </span>
                </div>

                {(tokenUsageResult.loading || tokenUsageResult.stale || tokenUsageResult.error) && (
                  <div className="mb-3">
                    <CollectionStatus {...tokenUsageResult} hasData={Boolean(tokenUsageResult.data)} detail={tokenUsageResult.error?.message} />
                  </div>
                )}
                {tokenUsageResult.data && tokenUsageResult.data.entries.length > 0 ? (
                  <div tabIndex={0} role="region" aria-label="Registros do período"
                    className="max-h-[320px] overflow-auto rounded-lg border border-border focus-visible:outline-2 focus-visible:outline-primary">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 border-b border-border bg-card text-[10px] uppercase tracking-wider text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">Horário</th>
                          <th className="px-3 py-2">Modelo / Endpoint</th>
                          <th className="px-3 py-2">Severidade</th>
                          <th className="px-3 py-2">Detalhes</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border bg-card">
                        {tokenUsageResult.data.entries.map((item, idx) => (
                          <tr key={idx} className="hover:bg-card">
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-muted-foreground">
                              {formatLogTimestamp(item.timestamp)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-semibold text-foreground">
                              {String(item.labels?.model_id ?? item.payload?.model ?? item.resource_type ?? 'Vertex AI')}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <Badge className="border-border bg-muted text-[9px] text-muted-foreground">
                                {item.severity}
                              </Badge>
                            </td>
                            <td className="max-w-[300px] truncate px-3 py-2 font-mono text-[11px] text-muted-foreground">
                              {JSON.stringify(item.payload ?? item.labels)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : tokenUsageResult.data && (
                  <div className="rounded-lg border border-dashed border-border bg-card p-6 text-center text-xs text-muted-foreground">
                    Nenhum evento detalhado de tokens encontrado no Cloud Logging para este período.
                  </div>
                )}
              </TabsContent>
            )}

            {/* TAB: Error Logs (Cloud Logging) */}
            {isSla && (
              <TabsContent value="error_logs" className="mt-4 focus-visible:outline-none">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <h3 className="text-[11px] font-bold uppercase tracking-[.12em] text-muted-foreground">
                      Stream de Logs de Erro (severity &gt;= ERROR)
                    </h3>
                    {(gcpErrorsResult.data?.capped || gcpErrorsResult.data?.estimated) && (
                      <Badge className="border-warning/30 bg-warning/10 text-[9px] font-bold text-warning">
                        Estimated / Limite de Logs Atingido
                      </Badge>
                    )}
                  </div>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {gcpErrorsResult.data?.entries.length ?? 0} erros
                  </span>
                </div>

                {(gcpErrorsResult.loading || gcpErrorsResult.stale || gcpErrorsResult.error) && (
                  <div className="mb-3">
                    <CollectionStatus {...gcpErrorsResult} hasData={Boolean(gcpErrorsResult.data)} detail={gcpErrorsResult.error?.message} />
                  </div>
                )}
                {gcpErrorsResult.data && gcpErrorsResult.data.entries.length > 0 ? (
                  <div className="max-h-[320px] overflow-y-auto rounded-lg border border-border">
                    <div className="divide-y divide-border">
                      {gcpErrorsResult.data.entries.map((entry, idx) => (
                        <div key={idx} className="p-3 text-xs hover:bg-card">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Badge className="border-danger/30 bg-danger/10 text-[9px] font-bold uppercase text-danger">
                                {entry.severity}
                              </Badge>
                              <span className="font-mono text-[10px] text-muted-foreground">
                                {formatLogTimestamp(entry.timestamp)}
                              </span>
                            </div>
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {entry.resource_type ?? 'gcp_resource'}
                            </span>
                          </div>
                          <div className="mt-1.5 font-mono text-[11px] leading-relaxed text-foreground">
                            {entry.message}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : gcpErrorsResult.data && (
                  <div className="rounded-lg border border-dashed border-border bg-card p-6 text-center text-xs text-muted-foreground">
                    Nenhum log com severidade ERROR ou superior registrado nesta janela ({period}).
                  </div>
                )}
              </TabsContent>
            )}
          </Tabs>

          {/* Footer actions */}
          <div className="mt-5 flex justify-end pb-5">
            <Button
              onClick={onClose}
              data-testid="button-close-detail"
              variant="outline"
              className="h-9 border-border text-xs text-foreground"
            >
              Fechar detalhes
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
