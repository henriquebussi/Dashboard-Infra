import { ApiError } from '@/lib/api';
import type { UseOverviewResult } from '@/lib/useMetrics';

export function connectivityLabel(result: UseOverviewResult): string {
  if (result.error instanceof ApiError) return `API respondeu · HTTP ${result.error.status}`;
  if (result.error) return 'Sem resposta da API do painel';
  if (result.data) return 'API do painel conectada';
  return result.loading ? 'Conectando à API do painel…' : 'Conectividade por verificar';
}

export function DataSourceBadge({ overviewResult, dataMode }: {
  overviewResult: UseOverviewResult;
  dataMode: 'real' | 'mock';
}) {
  return <p role="status" className="text-sm text-muted-foreground">
    {dataMode === 'mock' ? 'Dados de demonstração' : connectivityLabel(overviewResult)}
  </p>;
}
