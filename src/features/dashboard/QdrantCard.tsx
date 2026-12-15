import { fetchQdrantCollectionMetrics, fetchQdrantPerformance, type QdrantCollections, type QdrantCollectionMetrics, type Environment } from '@/lib/api';
import { useAsyncPoll } from '@/lib/useMetrics';
import { CollectionStatus } from './CollectionStatus';
import { useId } from 'react';

const POLL_MS = 60_000;
const number = new Intl.NumberFormat('pt-BR');
const collectionStatuses = new Map([
  ['green', 'Pronta'],
  ['yellow', 'Otimizando'],
  ['grey', 'Aguardando otimização'],
  ['red', 'Erro'],
]);
const optimizerStatuses = new Map([['ok', 'Operacional'], ['error', 'Erro']]);

const demoCollections = {
  'imagens-agricolas-demo': { points_count: 24100, indexed_vectors_count: 24000, segments_count: 4 },
  'documentos-demo': { points_count: 4800, indexed_vectors_count: 4600, segments_count: 2 },
};
export const qdrantDemoNames = Object.keys(demoCollections);

function CollectionDetails({ env, name, demo }: { env: Environment; name: string; demo: boolean }) {
  const stateLabel = useId();
  const { data: liveData, ...result } = useAsyncPoll(
    signal => fetchQdrantCollectionMetrics(env, name, signal), POLL_MS, [env, name], !demo,
  );
  const fixture = demoCollections[name as keyof typeof demoCollections];
  const data: Partial<QdrantCollectionMetrics> | null = demo ? {
    ...fixture, status: 'green', optimizer_status: 'ok', shard_number: 1, replication_factor: 1,
    indexed_payload_fields: 2, sparse_vector_count: 0,
    dense_vectors: [{ name: null, size: 384, distance: 'Cosine' }],
  } : liveData;
  const rows = data ? [
    ['Estado da coleção', data.status && (collectionStatuses.get(data.status) ?? data.status)],
    ['Otimizador', data.optimizer_status && (optimizerStatuses.get(data.optimizer_status) ?? data.optimizer_status)],
    ['Pontos (aprox.)', data.points_count],
    ['Vetores indexados (aprox.)', data.indexed_vectors_count],
    ['Segmentos', data.segments_count],
  ] as const : [];

  const configuration = data ? [
    ['Fragmentos (shards)', data.shard_number],
    ['Fator de replicação', data.replication_factor],
    ['Campos de payload indexados', data.indexed_payload_fields],
    ['Perfis de vetores esparsos', data.sparse_vector_count],
  ] as const : [];

  return (
    <div className="mt-3 space-y-2">
      {!demo && <CollectionStatus {...result} context="Detalhes da coleção" hasData={Boolean(data)} observedAt={liveData?.observed_at}
        detail={result.error?.message.replace(/^API \d+: /, '')} />}
      {data && (data.optimizer_status === 'error' || data.status === 'red') && (
        <p role="status" className="text-sm text-warning">
          Revise os logs do Qdrant e as operações de otimização da coleção antes de ajustar a indexação.
        </p>
      )}
      {data && (
        <dl className="grid grid-cols-2 gap-3 rounded-lg border bg-muted p-4 sm:grid-cols-3 xl:grid-cols-5">
          {rows.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt id={label === 'Estado da coleção' ? stateLabel : undefined} className="text-xs text-muted-foreground">{label}</dt>
              <dd className="break-words text-sm font-medium tabular-nums">
                {label === 'Estado da coleção' && !demo
                  ? <span role="status" aria-labelledby={stateLabel}>{value || 'Indisponível'}</span>
                  : typeof value === 'number' ? number.format(value) : value || 'Indisponível'}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {data && <details className="rounded-lg border px-4 py-3 text-sm">
        <summary className="cursor-pointer rounded font-medium focus-visible:outline-2 focus-visible:outline-offset-2">Configuração da coleção</summary>
        <dl className="mt-3 grid grid-cols-2 gap-3 xl:grid-cols-4">
          {configuration.map(([label, value]) => <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-medium tabular-nums">{value == null ? 'Indisponível' : number.format(value)}</dd>
          </div>)}
        </dl>
        <p className="mt-4 text-xs text-muted-foreground">Perfis de vetores densos</p>
        {data.dense_vectors?.length ? <ul className="mt-1 space-y-1">
          {data.dense_vectors.map(vector => <li key={vector.name ?? ''} className="break-words">
            {vector.name ?? 'Padrão'} · {number.format(vector.size)} dimensões · {vector.distance}
          </li>)}
        </ul> : <p>{data.dense_vectors ? 'Nenhum perfil configurado' : 'Indisponível'}</p>}
      </details>}
    </div>
  );
}

export function QdrantCard({ env, name, data, demo = false, ...result }: {
  env: Environment;
  name?: string;
  demo?: boolean;
  data: QdrantCollections | null;
  error: Error | null;
  loading: boolean;
  stale: boolean;
  refetch: () => void;
}) {
  return (
    <section className="mb-4 rounded-lg border bg-card p-4">
      <h2 className="font-display text-lg font-bold">Qdrant</h2>
      <p className="text-xs text-muted-foreground">{demo ? 'Dados simulados de demonstração' : 'Fonte · API REST do Qdrant · Atualização a cada 60 s'}</p>
      <p className="mt-2 text-sm font-medium">
        Coleções visíveis · {demo ? qdrantDemoNames.length : data ? number.format(data.collections) : '—'}
      </p>
      {!demo && <CollectionStatus {...result} context="Listagem de coleções" hasData={Boolean(data)} resultLabel="Listagem de coleções concluída" observedAt={data?.observed_at}
        detail={result.error?.message.replace(/^API \d+: /, '')} />}
      {data?.collections === 0 && !demo && <p className="mt-3 text-sm text-muted-foreground">Nenhuma coleção visível neste ambiente.</p>}
      {name && <CollectionDetails key={name} env={env} name={name} demo={demo} />}
      <Performance env={env} demo={demo} />
    </section>
  );
}

function Performance({ env, demo }: { env: Environment; demo: boolean }) {
  const { data: liveData, ...result } = useAsyncPoll(
    signal => fetchQdrantPerformance(env, signal), POLL_MS, [env], !demo,
  );
  const data = demo ? { responses: 12580, average_latency_ms: 12.4 } : liveData;
  return <section className="mt-5 space-y-2 border-t pt-4">
    <h3 className="font-semibold">Performance de buscas e consultas REST</h3>
    <p className="text-xs text-muted-foreground">
      {demo ? 'Valores simulados de um processo Qdrant' : 'Fonte · Qdrant /metrics · Acumulado desde o início do processo no endpoint configurado'}
    </p>
    {!demo && <CollectionStatus {...result} context="Desempenho do Qdrant" hasData={Boolean(data)} observedAt={liveData?.observed_at}
      detail={result.error?.message.replace(/^API \d+: /, '')} />}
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
