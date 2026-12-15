import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * Where the value rendered by a statistic comes from.
 *
 * - `gcp` / `live`      fresh GCP Monitoring call (green)
 * - `cache`             Redis cache hit (amber)
 * - `estimated`         Estimated calculation or bounded log stream (indigo)
 * - `unavailable`       Data missing, degraded, or unauthorized (gray)
 * - `demo` / `mock`     Local demonstration dataset (gray)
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
    dot: 'bg-primary',
    dotBg: 'bg-primary',
    badgeBg: 'bg-accent',
    badgeText: 'text-primary',
    badgeLabel: 'GCP real',
    label: 'GCP real',
    detail: 'Leitura do GCP. Confira a janela e o horário da última amostra.',
  },
  live: {
    dot: 'bg-primary',
    dotBg: 'bg-primary',
    badgeBg: 'bg-accent',
    badgeText: 'text-primary',
    badgeLabel: 'GCP real',
    label: 'GCP real',
    detail: 'Leitura do GCP. Confira a janela e o horário da última amostra.',
  },
  api: {
    dot: 'bg-primary',
    dotBg: 'bg-primary',
    badgeBg: 'bg-accent',
    badgeText: 'text-primary',
    badgeLabel: 'GCP real',
    label: 'GCP real',
    detail: 'Leituras do GCP recebidas pela API do painel.',
  },
  cache: {
    dot: 'bg-warning',
    dotBg: 'bg-warning',
    badgeBg: 'bg-warning/10',
    badgeText: 'text-warning',
    badgeLabel: 'Cache',
    label: 'Cache',
    detail: 'Leitura real armazenada em cache. Confira o horário da coleta.',
  },
  estimated: {
    dot: 'bg-chart-5',
    dotBg: 'bg-chart-5',
    badgeBg: 'bg-chart-5/15',
    badgeText: 'text-estimated',
    badgeLabel: 'Estimado',
    label: 'Estimado',
    detail: 'Métrica estimada por amostragem limitada ou cálculo local.',
  },
  unavailable: {
    dot: 'bg-muted-foreground',
    dotBg: 'bg-muted-foreground',
    badgeBg: 'bg-muted dark:bg-muted',
    badgeText: 'text-muted-foreground dark:text-muted-foreground',
    badgeLabel: 'Indisponível',
    label: 'Indisponível',
    detail: 'Métrica indisponível na infraestrutura GCP ou permissão ausente.',
  },
  offline: {
    dot: 'bg-muted-foreground',
    dotBg: 'bg-muted-foreground',
    badgeBg: 'bg-muted dark:bg-muted',
    badgeText: 'text-muted-foreground dark:text-muted-foreground',
    badgeLabel: 'Indisponível',
    label: 'Indisponível',
    detail: 'Nenhuma fonte real disponível para este indicador.',
  },
  demo: {
    dot: 'bg-muted-foreground',
    dotBg: 'bg-muted-foreground',
    badgeBg: 'bg-muted',
    badgeText: 'text-muted-foreground',
    badgeLabel: 'Simulado',
    label: 'Simulado',
    detail: 'Dados sintéticos de demonstração.',
  },
  mock: {
    dot: 'bg-muted-foreground',
    dotBg: 'bg-muted-foreground',
    badgeBg: 'bg-muted',
    badgeText: 'text-muted-foreground',
    badgeLabel: 'Simulado',
    label: 'Simulado',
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

export function SourceBadge({ source, className, provider }: Props) {
  const meta = SOURCE_META[source] ?? SOURCE_META.offline;
  const label = provider && source === 'gcp' ? provider : meta.badgeLabel;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid={`source-badge-${source}`}
          className={`inline-flex cursor-help items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium ${meta.badgeBg} ${meta.badgeText} ${className ?? ''}`}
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
