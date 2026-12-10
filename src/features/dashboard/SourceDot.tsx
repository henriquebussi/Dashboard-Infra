import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * Where the value rendered by a statistic comes from.
 *
 * - `gcp` / `live`      fresh GCP Monitoring call (green)
 * - `cache`             Redis cache hit (amber)
 * - `estimated`         Estimated calculation or bounded log stream (indigo)
 * - `unavailable`       Data missing, degraded, or unauthorized (gray)
 * - `demo` / `mock`     Local mock / demo dataset (red)
 */
export type DataSource =
  | 'gcp'
  | 'live'
  | 'api'
  | 'cache'
  | 'estimated'
  | 'unavailable'
  | 'offline'
  | 'demo'
  | 'mock';

interface SourceMetadata {
  dot: string;
  dotBg: string;
  badgeBg: string;
  badgeText: string;
  badgeLabel: string;
  label: string;
  detail: string;
}

const SOURCE_META: Record<DataSource, SourceMetadata> = {
  gcp: {
    dot: 'bg-primary shadow-[0_0_0_3px_rgba(74,152,103,.14)]',
    dotBg: 'bg-primary',
    badgeBg: 'bg-accent',
    badgeText: 'text-primary',
    badgeLabel: 'GCP Live',
    label: 'GCP Live',
    detail: 'Telemetria obtida em tempo real via GCP Cloud Monitoring.',
  },
  live: {
    dot: 'bg-primary shadow-[0_0_0_3px_rgba(74,152,103,.14)]',
    dotBg: 'bg-primary',
    badgeBg: 'bg-accent',
    badgeText: 'text-primary',
    badgeLabel: 'GCP Live',
    label: 'GCP Live',
    detail: 'Telemetria obtida em tempo real via GCP Cloud Monitoring.',
  },
  api: {
    dot: 'bg-primary shadow-[0_0_0_3px_rgba(74,152,103,.14)]',
    dotBg: 'bg-primary',
    badgeBg: 'bg-accent',
    badgeText: 'text-primary',
    badgeLabel: 'GCP Live',
    label: 'GCP Live',
    detail: 'Valores reais do backend GCP.',
  },
  cache: {
    dot: 'bg-warning shadow-[0_0_0_3px_rgba(194,131,43,.16)]',
    dotBg: 'bg-warning',
    badgeBg: 'bg-warning/10',
    badgeText: 'text-warning',
    badgeLabel: 'Cache Redis',
    label: 'Cache Redis',
    detail: 'Servido pelo cache Redis acelerado (<2s SLA).',
  },
  estimated: {
    dot: 'bg-chart-5 shadow-[0_0_0_3px_rgba(99,102,241,.16)]',
    dotBg: 'bg-chart-5',
    badgeBg: 'bg-chart-5/15',
    badgeText: 'text-chart-5',
    badgeLabel: 'Estimated',
    label: 'Estimated',
    detail: 'Métrica estimada por amostragem limitada ou cálculo local.',
  },
  unavailable: {
    dot: 'bg-muted-foreground shadow-[0_0_0_3px_rgba(156,163,175,.14)]',
    dotBg: 'bg-muted-foreground',
    badgeBg: 'bg-muted dark:bg-muted',
    badgeText: 'text-muted-foreground dark:text-muted-foreground',
    badgeLabel: 'Indisponível',
    label: 'Indisponível',
    detail: 'Métrica indisponível na infraestrutura GCP ou permissão ausente.',
  },
  offline: {
    dot: 'bg-muted-foreground shadow-[0_0_0_3px_rgba(156,163,175,.14)]',
    dotBg: 'bg-muted-foreground',
    badgeBg: 'bg-muted dark:bg-muted',
    badgeText: 'text-muted-foreground dark:text-muted-foreground',
    badgeLabel: 'Indisponível',
    label: 'Indisponível',
    detail: 'Nenhuma fonte real disponível para esta estatística.',
  },
  demo: {
    dot: 'bg-danger shadow-[0_0_0_3px_rgba(189,73,60,.14)]',
    dotBg: 'bg-danger',
    badgeBg: 'bg-danger/10',
    badgeText: 'text-danger',
    badgeLabel: 'Demo',
    label: 'Demo',
    detail: 'Dados sintéticos de demonstração.',
  },
  mock: {
    dot: 'bg-danger shadow-[0_0_0_3px_rgba(189,73,60,.14)]',
    dotBg: 'bg-danger',
    badgeBg: 'bg-danger/10',
    badgeText: 'text-danger',
    badgeLabel: 'Demo',
    label: 'Demo',
    detail: 'Dados sintéticos de demonstração.',
  },
};

type Props = {
  source: DataSource;
  className?: string;
  provider?: string;
};

/** Small coloured dot + tooltip describing the origin of a statistic. */
export function SourceDot({ source, className }: Props) {
  const meta = SOURCE_META[source] ?? SOURCE_META.offline;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          tabIndex={0}
          aria-label={`${meta.label}: ${meta.detail}`}
          data-testid={`source-dot-${source}`}
          data-source={source}
          className={`inline-flex h-2 w-2 shrink-0 cursor-help rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/40 ${meta.dot} ${className ?? ''}`}
        />
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-56 text-xs">
        <span className="block font-semibold">{meta.label}</span>
        <span className="mt-0.5 block text-[11px] opacity-80">{meta.detail}</span>
      </TooltipContent>
    </Tooltip>
  );
}

/** Explicit badge displaying provenance: GCP Live, Cache Redis, Estimated, Unavailable, Demo. */
export function SourceBadge({ source, className, provider }: Props) {
  const meta = SOURCE_META[source] ?? SOURCE_META.offline;
  const label = provider && source === 'gcp' ? provider : meta.badgeLabel;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid={`source-badge-${source}`}
          className={`inline-flex cursor-help items-center gap-1 rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider ${meta.badgeBg} ${meta.badgeText} ${className ?? ''}`}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${meta.dotBg}`} />
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-56 text-xs">
        <span className="block font-semibold">{label}</span>
        <span className="mt-0.5 block text-[11px] opacity-80">{provider ? `Fonte · ${provider}` : meta.detail}</span>
      </TooltipContent>
    </Tooltip>
  );
}
