import { resources, type Environment, type Metric, type SectionData } from './mock-data';

export const ALL_SERVICES = 'Todos os serviços';

export function searchText(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
}

export const serviceSection: Record<string, string> = {
  'Cloud SQL': 'database',
  BigQuery: 'processing',
  'Cloud Storage': 'storage',
  'Compute Engine': 'cloud',
  'Vertex AI': 'tokens',
  'Pub/Sub': 'processing',
  Memorystore: 'database',
};

export function getScopedResources(environment: Environment, service: string, search: string) {
  const term = searchText(search);
  return resources.filter(
    (resource) =>
      resource.env === environment &&
      (service === ALL_SERVICES || resource.service === service) &&
      (!term || searchText(`${resource.name} ${resource.service} ${resource.region} ${resource.type}`).includes(term)),
  );
}

export function getScopedSection(section: SectionData, service: string, scoped: (typeof resources)[number][], search = '') {
  if (service !== ALL_SERVICES && serviceSection[service] !== section.id) return null;
  const term = searchText(search);
  const matchedResources = term && section.id !== 'sla'
    ? scoped.filter(resource => serviceSection[resource.service] === section.id)
    : scoped;
  const candidates = term && !matchedResources.length
    ? section.metrics.filter(metric => searchText(`${metric.label} ${metric.description}`).includes(term))
    : section.metrics;
  if (!matchedResources.length && (!term || !candidates.length)) return null;
  const scopeNames = new Set<string>(matchedResources.map((resource) => resource.name));
  const metrics = candidates.map((item) => {
    const matches = item.resources.filter((resource) => scopeNames.has(resource.name));
    const relevant =
      matches.length > 0 ? matches : item.resources.slice(0, Math.min(matchedResources.length, item.resources.length));
    if (item.isLive || (!term && service === ALL_SERVICES) || item.value.includes(' min ')) {
      return { ...item, resources: relevant };
    }
    const ratio = relevant.length / Math.max(item.resources.length, 1);
    const numeric = Number(item.value.replace(/[^0-9,]/g, '').replace(',', '.'));
    const dynamicValue =
      Number.isFinite(numeric) && numeric > 0 && relevant.length > 0
        ? item.value.replace(/[\d,.]+/, (raw) => {
            const computed = numeric * (0.56 + ratio * 0.44);
            const decimals = raw.includes(',') ? (raw.split(',')[1]?.length ?? 0) : 0;
            return computed.toLocaleString('pt-BR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
          })
        : item.value;
    return { ...item, value: dynamicValue, resources: relevant };
  });
  return { ...section, metrics };
}

// ---------------------------------------------------------------------------
// Real-mode sanitisation — never render demo numbers as if they were real
// ---------------------------------------------------------------------------

export const UNAVAILABLE = 'Indisponível';

function unavailableMetric(metric: Metric): Metric {
  return {
    ...metric,
    value: UNAVAILABLE,
    change: '—',
    trend: 'flat',
    severity: undefined,
    action: undefined,
    resources: [],
    series: [],
    isLive: false,
    available: false,
    source: 'unavailable',
  };
}

export function sanitizeRealSections(input: SectionData[]): SectionData[] {
  return input.map((section) => ({
    ...section,
    metrics: section.metrics.map((metric) => (metric.isLive && metric.source !== 'demo' ? metric : unavailableMetric(metric))),
  }));
}

export function getRealScopedSection(section: SectionData, service: string, search: string): SectionData | null {
  if (service !== ALL_SERVICES && serviceSection[service] !== section.id) return null;
  const term = searchText(search);
  if (!term) return section;

  const metrics = section.metrics.flatMap(metric => {
    if (searchText(`${metric.label} ${metric.description}`).includes(term)) return [metric];
    const resources = metric.resources.filter(resource => searchText(`${resource.name} ${resource.detail}`).includes(term));
    return resources.length ? [{ ...metric, resources, resourceHistoryOnly: true }] : [];
  });
  return metrics.length > 0 ? { ...section, metrics } : null;
}
