import type { UseOverviewResult } from '@/lib/useMetrics';

export function DataSourceBadge({
  overviewResult,
  dataMode,
}: {
  overviewResult: UseOverviewResult;
  dataMode: 'real' | 'mock';
}) {
  if (dataMode === 'mock') {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground sm:justify-end">
        <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground" />
        Dados de demonstração
      </div>
    );
  }
  if (overviewResult.loading && !overviewResult.stale) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground sm:justify-end">
        <span className="h-1.5 w-1.5 rounded-full bg-warning" />
        Conectando à API…
      </div>
    );
  }
  if (overviewResult.error) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground sm:justify-end">
        <span className="h-1.5 w-1.5 rounded-full bg-danger" />
        {overviewResult.data ? 'GCP · Último resumo disponível' : 'GCP · Dados indisponíveis'}
      </div>
    );
  }
  if (overviewResult.data) {
    const liveGcp = overviewResult.data.data_source === 'gcp';
    const liveCached = overviewResult.data.data_source === 'cache';
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground sm:justify-end">
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            liveCached ? 'bg-warning' : 'bg-primary'
          }`}
        />
        {liveCached ? 'API + GCP em cache' : liveGcp ? 'API + GCP ao vivo' : overviewResult.data.data_source === 'unavailable' ? 'API conectada · sem amostras GCP nesta janela' : 'API conectada · dados do backend'}
        {overviewResult.stale && <span className="text-muted-foreground">(atualizando)</span>}
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground sm:justify-end">
      <span className="h-1.5 w-1.5 rounded-full bg-danger" />
      Sem dados reais
    </div>
  );
}
