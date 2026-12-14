import type { OverviewResponse } from '@/lib/api';
import { getMetricReading } from '@/lib/overview';
import type { Metric, SectionData } from './mock-data';

export type Recommendation = {
  kind: 'critical' | 'warning' | 'monitoring' | 'collection';
  sectionId: string;
  section: string;
  metric: Metric;
  action: string;
  evidence: string;
};

const capacityChecks: Record<string, string> = {
  'database.cpu-io': 'Confira quais consultas concentram o consumo de CPU e se os picos coincidem com aumento da carga.',
  'cloud.cpu': 'Confira quais VMs e processos concentram o consumo de CPU nos horários de maior carga.',
  'cloud.ram': 'Confira quais VMs e processos mais usam memória e acompanhe a folga nos horários de maior carga.',
  'cloud.disk': 'Confira quais volumes estão mais ocupados e acompanhe o ritmo de crescimento do uso.',
};

const eventChecks: Record<string, string> = {
  'database.slow-queries': 'Agrupe as consultas lentas por assinatura e confira o plano de execução das que mais se repetem.',
  'processing.failures': 'Compare as execuções com falha por tarefa e mensagem de erro para identificar se a mesma etapa se repete.',
  'tokens.rate-limits': 'Compare os horários das requisições limitadas com a concorrência e as tentativas repetidas do cliente Vertex AI.',
};

const priority: Record<Recommendation['kind'], number> = { critical: 0, warning: 1, monitoring: 2, collection: 3 };

export function assessRecommendations(
  sections: SectionData[], overview: OverviewResponse | null, realMode: boolean,
): Recommendation[] {
  if (realMode && (!overview || overview.data_source === 'demo')) return [];

  const recommendations: Recommendation[] = [];
  for (const section of sections) {
    for (const metric of section.metrics) {
      const base = { sectionId: section.id, section: section.id === 'database' ? 'Cloud SQL' : section.title, metric };
      const reading = getMetricReading(overview, section.id, metric.id);
      const measured = reading?.available && Number.isFinite(reading.current_value) &&
        (metric.source === 'gcp' || metric.source === 'cache');

      if (metric.severity && (realMode ? measured : metric.available !== false)) {
        recommendations.push({ ...base, kind: metric.severity,
          evidence: metric.severity === 'critical' ? 'A leitura acionou um alerta crítico.' : 'A leitura acionou um alerta de atenção.',
          action: metric.action || 'Confira a série e os recursos do indicador para identificar o que precisa de investigação.',
        });
        continue;
      }

      if (realMode && reading?.metadata.collection_failed === true && !measured) {
        recommendations.push({ ...base, kind: 'collection', evidence: 'A coleta deste indicador falhou.',
          action: 'Abra o indicador para conferir o motivo da falha e investigue a coleta.',
        });
        continue;
      }

      const key = `${section.id}.${metric.id}`;
      const eventCheck = eventChecks[key];
      const action = eventCheck ?? capacityChecks[key];
      if (!realMode || !action || !measured || reading.unit !== (eventCheck ? 'count' : '%')) continue;

      const samples = new Map<number, number>();
      for (const point of reading.time_series) {
        const time = Date.parse(point.timestamp);
        if (Number.isFinite(time) && Number.isFinite(point.value) && point.value >= 0 && (eventCheck || point.value <= 100)) {
          samples.set(time, point.value);
        }
      }
      const recent = [...samples].sort(([a], [b]) => b - a).slice(0, 3);
      const elevated = recent.filter(([, value]) => eventCheck ? value > 0 : value >= 80).length;
      if (recent.length === 3 && elevated >= 2) {
        recommendations.push({ ...base, kind: 'monitoring', action,
          evidence: eventCheck ? `Ocorrências registradas em ${elevated} das 3 últimas amostras do período.`
            : `Uso de pelo menos 80% em ${elevated} das 3 últimas amostras do período.`,
        });
      }
    }
  }
  return recommendations.sort((a, b) => priority[a.kind] - priority[b.kind]);
}
