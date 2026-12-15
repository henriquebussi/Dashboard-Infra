import type { TechnicalSource } from './api';
import { METRIC_KEYS } from './overview';

/** Technical origin, separate from provenance (gcp/cache/demo/estimated). */
export const metricSources = [
  {
    id: 'internal-server', name: 'Servidor Interno · Fatec Pompeia',
    status: 'Telemetria do host não implementada',
    description: 'Health da API e diagnóstico do cache existem; não medem CPU, RAM ou disco do servidor interno.',
    metrics: [] as string[],
  },
  {
    id: 'qdrant', name: 'Qdrant',
    status: 'Integração de leitura disponível',
    description: 'Estado e contagens por coleção. O endpoint de métricas fornece volume e latência acumulados de buscas e consultas REST.',
    metrics: ['collections', 'status', 'optimizer_status', 'points_count', 'indexed_vectors_count', 'segments_count']
      .map(field => `database.qdrant.${field}`).concat(['qdrant.rest_query.responses', 'qdrant.rest_query.average_latency_ms']),
  },
  {
    id: 'gcp', name: 'Google Cloud Platform (GCP)',
    status: 'Integração implementada; acesso real não confirmado',
    description: 'Cloud SQL, Compute Engine, Storage, BigQuery, Vertex AI e SLA. Custos dependem de billing ainda não integrado.',
    metrics: Object.entries(METRIC_KEYS).flatMap(([section, fields]) =>
      Object.values(fields).map(field => `${section}.${field}`)),
  },
  {
    id: 'local-tokens', name: 'Tokens Locais',
    status: 'Coletor não implementado',
    description: 'Tokens de Vertex AI pertencem ao GCP. Não há coleta de consumo de modelos ou agentes locais.',
    metrics: [] as string[],
  },
  {
    id: 'aws', name: 'AWS',
    status: 'Sem integração',
    description: 'Fonte prevista para integração futura, sem coleta de métricas ou custos.',
    metrics: [] as string[],
  },
] as const satisfies readonly {
  id: TechnicalSource; name: string; status: string; description: string; metrics: readonly string[];
}[];
