import { formatSampleTime } from './metricPresentation';

type Props = {
  hasData: boolean;
  loading: boolean;
  stale: boolean;
  error: Error | null;
  observedAt?: string;
  timeLabel?: string;
  detail?: string;
  refetch?: () => void;
};

export function CollectionStatus({
  hasData, loading, stale, error, observedAt, timeLabel = 'Última coleta', detail, refetch,
}: Props) {
  const label = error
    ? hasData ? 'Falha na atualização · Dados desatualizados' : 'Falha na coleta · Dados indisponíveis'
    : loading || stale ? (hasData ? 'Atualizando · Exibindo a última leitura' : 'Consultando…')
    : hasData ? 'Coleta concluída' : 'Dados indisponíveis';

  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
    <p role={error ? 'alert' : 'status'} className={error ? 'text-warning' : 'text-muted-foreground'}>
      <span className="font-medium">{label}</span>
      {observedAt && <> · {timeLabel}{' '}
        <time dateTime={observedAt}>{formatSampleTime(observedAt)}</time> UTC
      </>}
      {error && detail && <> · {detail}</>}
    </p>
    {error && refetch && <button type="button" onClick={refetch} disabled={loading}
      className="font-medium text-primary underline underline-offset-2 disabled:opacity-50">
      Tentar novamente
    </button>}
  </div>;
}
