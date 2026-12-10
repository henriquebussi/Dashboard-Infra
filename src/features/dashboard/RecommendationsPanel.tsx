import { ArrowRight, Lightbulb } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SourceBadge } from './SourceDot';
import type { Recommendation } from './recommendations';

type Props = {
  items: Recommendation[];
  scope: string;
  emptyMessage: string;
  stale?: boolean;
  collectionIssue?: { evidence: string; action: string; href: string };
  onSelect: (recommendation: Recommendation) => void;
  onResetFilters?: () => void;
};

const labels: Record<Recommendation['kind'], string> = {
  critical: 'Alerta crítico',
  warning: 'Alerta de atenção',
  monitoring: 'Acompanhamento',
  collection: 'Falha de coleta',
};

function RecommendationList({ items, onSelect }: Pick<Props, 'items' | 'onSelect'>) {
  return (
    <ul className="divide-y divide-border">
      {items.map(item => (
        <li key={`${item.sectionId}.${item.metric.id}`} className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between md:px-5">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <h3 className="font-semibold">{item.metric.label}</h3>
              <span className="text-muted-foreground">{item.section} · {item.metric.value}</span>
              <SourceBadge source={item.metric.source ?? 'demo'} provider={item.metric.provider} />
            </div>
            <p className="max-w-[75ch] text-sm leading-relaxed">{item.action}</p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              <span className={item.kind === 'critical' ? 'font-semibold text-danger' : 'font-semibold'}>{labels[item.kind]}</span>
              {' · '}{item.evidence}
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" className="min-h-9 shrink-0 self-start sm:self-center"
            aria-label={`Ver indicador ${item.metric.label}`} onClick={() => onSelect(item)}>
            Ver indicador <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Button>
        </li>
      ))}
    </ul>
  );
}

export function RecommendationsPanel({ items, scope, emptyMessage, stale, collectionIssue, onSelect, onResetFilters }: Props) {
  const remaining = items.slice(3);
  return (
    <section aria-labelledby="recommendations-heading" className="mb-5 overflow-hidden rounded-xl border border-border bg-card">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border bg-accent/60 px-4 py-4 md:px-5">
        <div className="flex min-w-0 items-start gap-3">
          <Lightbulb aria-hidden="true" className="mt-1 h-5 w-5 shrink-0 text-primary" />
          <div className="min-w-0">
            <h2 id="recommendations-heading" className="text-lg font-semibold leading-tight">Recomendações</h2>
            <p className="mt-1 text-sm text-muted-foreground">{scope}</p>
            <p className="mt-1 text-sm text-muted-foreground">Avaliação automática com base nas evidências disponíveis. Qualquer mudança depende de ação manual.</p>
          </div>
        </div>
        {onResetFilters && (
          <Button type="button" variant="outline" size="sm" data-testid="button-reset-scope" onClick={onResetFilters}>
            Limpar filtros de serviço e busca
          </Button>
        )}
      </header>
      {stale && <p role="status" className="border-b border-border px-4 py-2 text-sm text-muted-foreground md:px-5">
        A atualização falhou. A avaliação usa as últimas leituras disponíveis.
      </p>}
      {items.length > 0 && <RecommendationList items={items.slice(0, 3)} onSelect={onSelect} />}
      {remaining.length > 0 && (
        <details className="border-t border-border">
          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-primary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring md:px-5">
            Ver mais {remaining.length} {remaining.length === 1 ? 'recomendação' : 'recomendações'}
          </summary>
          <RecommendationList items={remaining} onSelect={onSelect} />
        </details>
      )}
      {collectionIssue && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3.5 md:px-5">
          <div>
            <p className="text-sm font-semibold">{collectionIssue.evidence}</p>
            <p className="mt-1 text-sm text-muted-foreground">{collectionIssue.action}</p>
          </div>
          <Button asChild variant="outline" size="sm" className="min-h-9">
            <a href={collectionIssue.href}>Ver diagnóstico <ArrowRight aria-hidden="true" className="h-4 w-4" /></a>
          </Button>
        </div>
      )}
      {!items.length && !collectionIssue && <p role="status" className="px-4 py-4 text-sm text-muted-foreground md:px-5">{emptyMessage}</p>}
    </section>
  );
}
