import { fetchQdrantCollectionMetrics, fetchQdrantPerformance, type QdrantCollections, type Environment } from '@/lib/api';
import { useAsyncPoll } from '@/lib/useMetrics';
import { CollectionStatus } from './CollectionStatus';

const POLL_MS = 60_000;
const number = new Intl.NumberFormat('pt-BR');
const collectionStatuses = new Map([
  ['green', 'Pronta'],
  ['yellow', 'Otimizando'],
  ['grey', 'Aguardando otimização'],
  ['red', 'Erro'],
]);
const optimizerStatuses = new Map([['ok', 'Operacional'], ['error', 'Erro']]);

function CollectionDetails({ env, name }: { env: Environment; name: string }) {
  const { data, ...result } = useAsyncPoll(
    signal => fetchQdrantCollectionMetrics(env, name, signal), POLL_MS, [env, name],
  );
  const rows = data ? [
    ['Estado da coleção', data.status && (collectionStatuses.get(data.status) ?? data.status)],
    ['Otimizador', data.optimizer_status && (optimizerStatuses.get(data.optimizer_status) ?? data.optimizer_status)],
    ['Pontos (aprox.)', data.points_count],
    ['Vetores indexados (aprox.)', data.indexed_vectors_count],
    ['Segmentos', data.segments_count],
  ] as const : [];

  return (
    <div className="mt-3 space-y-2">
      <CollectionStatus {...result} hasData={Boolean(data)} observedAt={data?.observed_at}
        detail={result.error?.message.replace(/^API \d+: /, '')} />
      {data && (data.optimizer_status === 'error' || data.status === 'red') && (
        <p role="status" className="text-sm text-warning">
          Revise os logs do Qdrant e as operações de otimização da coleção antes de ajustar a indexação.
        </p>
      )}
      {data && (
        <dl className="grid grid-cols-2 gap-3 rounded-lg border bg-muted p-4 sm:grid-cols-3 xl:grid-cols-5">
          {rows.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="break-words text-sm font-medium tabular-nums">
                {typeof value === 'number' ? number.format(value) : value || 'Indisponível'}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

export function QdrantCard({ env, name, data, ...result }: {
  env: Environment;
  name?: string;
  data: QdrantCollections | null;
  error: Error | null;
  loading: boolean;
  stale: boolean;
  refetch: () => void;
}) {
  return (
    <section className="mb-4 rounded-lg border bg-card p-4">
      <h2 className="font-display text-lg font-bold">Qdrant</h2>
      <p className="text-xs text-muted-foreground">Fonte · API REST do Qdrant · Atualização a cada 60 s</p>
      <p className="mt-2 text-sm font-medium">
        Coleções visíveis · {data ? number.format(data.collections) : '—'}
      </p>
      <CollectionStatus {...result} hasData={Boolean(data)} observedAt={data?.observed_at}
        detail={result.error?.message.replace(/^API \d+: /, '')} />
      {name && <CollectionDetails key={name} env={env} name={name} />}
      <Performance env={env} />
    </section>
  );
}

function Performance({ env }: { env: Environment }) {
  const { data, ...result } = useAsyncPoll(
    signal => fetchQdrantPerformance(env, signal), POLL_MS, [env],
  );
  return <section className="mt-5 space-y-2 border-t pt-4">
    <h3 className="font-semibold">Performance de buscas e consultas REST</h3>
    <p className="text-xs text-muted-foreground">
      Fonte · Qdrant /metrics · Acumulado desde o início do processo no endpoint configurado
    </p>
    <CollectionStatus {...result} hasData={Boolean(data)} observedAt={data?.observed_at}
      detail={result.error?.message.replace(/^API \d+: /, '')} />
    {data && <dl className="grid gap-3 rounded-lg border bg-muted p-4 sm:grid-cols-2">
      <div>
        <dt className="text-xs text-muted-foreground">Respostas REST</dt>
        <dd className="font-medium tabular-nums">{number.format(data.responses)}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">Latência média de resposta</dt>
        <dd className="font-medium tabular-nums">
          {data.average_latency_ms === null ? 'Sem respostas medidas' : `${number.format(data.average_latency_ms)} ms`}
        </dd>
      </div>
    </dl>}
  </section>;
}
