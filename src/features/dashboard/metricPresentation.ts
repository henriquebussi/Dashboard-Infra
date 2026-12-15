import type { Environment, Bucket, Period } from '@/lib/api';

export const environmentNames: Record<Environment, string> = {
  PROD: 'Produção',
  STAGING: 'Homologação',
  DEV: 'Desenvolvimento',
};

export const periodNames: Record<Period, string> = {
  '1h': '1 hora', '24h': '24 horas', '7d': '7 dias', '30d': '30 dias',
};
export const bucketNames: Record<Bucket, string> = {
  auto: 'Automático', '1m': '1 min', '5m': '5 min', '15m': '15 min', '1h': '1 h', '6h': '6 h',
};
const units: Record<string, string> = {
  'queries/sec': 'consultas/s', count: 'contagem', 'jobs/h': 'tarefas/h', requests: 'requisições',
};
export const unitLabel = (unit: string) => units[unit] ?? unit;

export function monitoringError(error: unknown): string {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  if (status === 403) return 'Acesso negado à leitura solicitada no Cloud Monitoring.';
  if (status === 429) return 'Cota de leitura esgotada. Aguarde antes de tentar novamente.';
  if (status === 503) return 'Falha de conexão ou indisponibilidade do Cloud Monitoring. Tente novamente.';
  if (status) return `Não foi possível consultar o Cloud Monitoring (HTTP ${status}). Verifique os filtros e tente novamente.`;
  return 'Falha de conexão ao consultar o Cloud Monitoring. Tente novamente.';
}

const metricNames: Record<string, string> = {
  'compute.googleapis.com/quota/disks_per_snapshot_schedule/limit': 'Limite de discos por agendamento de snapshots',
  'serviceruntime.googleapis.com/api/request_count': 'Requisições à API',
};

const labelNames: Record<string, string> = {
  project_id: 'Projeto',
  resource_policy_id: 'ID da política',
  location: 'Localização',
  region: 'Região',
  zone: 'Zona',
  limit_name: 'Nome da cota',
};

const number = new Intl.NumberFormat('pt-BR', { maximumSignificantDigits: 21 });
export const formatSampleNumber = number.format;
const utcDate = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC',
});

export function readableLabel(label: string) {
  const words = label.replace(/[_-]+/g, ' ');
  return labelNames[label] ?? words.charAt(0).toUpperCase() + words.slice(1);
}

export function metricTitle(type: string, name?: string) {
  const path = type.split('/').slice(1);
  return metricNames[type] ?? (name && name !== type ? name : path.map(readableLabel).join(' · ') || type);
}

export function formatSampleTime(timestamp: string) {
  const time = Date.parse(timestamp);
  return Number.isFinite(time) ? utcDate.format(time) : timestamp;
}

// Only snapshot labels with an explicit time zone represent instants.
export function sampleLabel(label: string) {
  if (!/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/.test(label) || !Number.isFinite(Date.parse(label))) return label;
  return `${formatSampleTime(label)} UTC`;
}

export function sampleValue(value: Record<string, unknown>): { label: string; numeric?: number; raw?: string } {
  const [kind, raw] = Object.entries(value)[0] ?? [];
  if (kind === 'int64_value' && typeof raw === 'string' && /^-?\d+$/.test(raw)) {
    const integer = BigInt(raw);
    const numeric = Number(integer);
    return { label: number.format(integer), numeric: Number.isSafeInteger(numeric) ? numeric : undefined, raw };
  }
  if (typeof raw === 'number') return { label: number.format(raw), numeric: Number.isFinite(raw) ? raw : undefined };
  if (typeof raw === 'boolean') return { label: raw ? 'Sim' : 'Não', raw: String(raw) };
  if (typeof raw === 'string') return { label: raw };
  if (raw && typeof raw === 'object') {
    const count = 'count' in raw ? sampleValue({ int64_value: raw.count }).label : null;
    return { label: count ? `Distribuição · ${count} observações` : 'Valor estruturado', raw: JSON.stringify(raw) };
  }
  return { label: 'Valor não informado' };
}
