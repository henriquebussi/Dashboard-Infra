import { formatSampleTime } from './metricPresentation';

type Props = {
  hasData: boolean;
  loading: boolean;
  stale: boolean;
  error: Error | null;
  observedAt?: string;
  context?: string;
  timeLabel?: string;
  detail?: string;
  resultLabel?: string;
  refetch?: () => void;
};

export function CollectionStatus({
  hasData, loading, stale, error, observedAt, context, timeLabel = 'Última coleta', detail, refetch, resultLabel,
}: Props) {
  const label = error
    ? hasData ? 'Falha na atualização · Dados desatualizados' : 'Falha na coleta · Dados indisponíveis'
    : loading || stale ? (hasData ? 'Atualizando · Exibindo a última leitura' : 'Consultando…')
    : resultLabel ?? (hasData ? 'Coleta concluída' : 'Dados indisponíveis');

  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
    <p role={error ? 'alert' : 'status'} aria-label={context} className={error ? 'text-warning' : 'text-muted-foreground'}>
      <span className="font-medium">{label}</span>
      {observedAt && <> · {timeLabel}{' '}
        <time dateTime={observedAt}>{formatSampleTime(observedAt)}</time> UTC
      </>}
      {error && detail && <> · {detail}</>}
    </p>
    {error && refetch && <button type="button" onClick={refetch} disabled={loading}
      aria-label={context ? `Tentar novamente · ${context}` : undefined}
      className="font-medium text-primary underline underline-offset-2 disabled:opacity-50">
      Tentar novamente
    </button>}
  </div>;
}
