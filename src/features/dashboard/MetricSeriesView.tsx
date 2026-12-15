import { useId, useState } from 'react';
import { ApexChart, chartSeriesColor, chartUnitLabel, type ChartProps, type ChartSeries } from './ApexChart';
import { formatSampleNumber, formatSampleTime } from './metricPresentation';

const pageSize = 25;

function SeriesTable({ labels, timestamps, series, title }: Pick<ChartProps, 'labels' | 'timestamps' | 'series'> & { title: string }) {
  const [page, setPage] = useState(0);
  const count = Math.ceil(labels.length / pageSize);
  const current = Math.min(page, Math.max(0, count - 1));
  const first = current * pageSize;
  return <>
    <div role="region" aria-label={`Tabela de amostras · ${title}`} tabIndex={0}
      className="max-h-80 min-w-0 overflow-auto rounded-md border focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary">
      <table className="w-full text-left text-xs tabular-nums">
        <caption className="sr-only">{title}</caption>
        <thead className="sticky top-0 bg-muted text-foreground">
          <tr>
            <th scope="col" className="px-3 py-2">{timestamps ? 'Horário (UTC)' : 'Amostra'}</th>
            {series.map((line, index) => <th key={index} scope="col" className="min-w-28 break-words px-3 py-2">
              {line.name}{line.unit && ` (${chartUnitLabel(line.unit)})`}
            </th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {labels.slice(first, first + pageSize).map((label, offset) => {
            const index = first + offset;
            const time = timestamps && new Date(timestamps[index]).toISOString();
            return <tr key={index}>
              <th scope="row" className="whitespace-nowrap px-3 py-2 font-medium">
                {time ? <time dateTime={time}>{formatSampleTime(time)}</time> : label}
              </th>
              {series.map((line, column) => {
                const value = line.values[index];
                return <td key={column} className="whitespace-nowrap px-3 py-2">
                  {value == null || !Number.isFinite(value) ? 'Sem amostra' : formatSampleNumber(value)}
                </td>;
              })}
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    {count > 1 && <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 text-xs">
      <button type="button" aria-disabled={current === 0} onClick={() => current > 0 && setPage(current - 1)}
        className="min-h-9 rounded px-2 font-medium text-primary hover:underline aria-disabled:text-muted-foreground focus-visible:outline-2">
        Página anterior
      </button>
      <span role="status">Página {current + 1} de {count}</span>
      <button type="button" aria-disabled={current === count - 1} onClick={() => current < count - 1 && setPage(current + 1)}
        className="min-h-9 rounded px-2 font-medium text-primary hover:underline aria-disabled:text-muted-foreground focus-visible:outline-2">
        Próxima página
      </button>
    </div>}
  </>;
}

function SeriesPanel({ name, ...chart }: ChartProps & { name: string }) {
  const heading = useId();
  const [showTable, setShowTable] = useState(false);
  return <figure data-testid="metric-series-panel" aria-labelledby={heading} className="min-w-0 rounded-md border p-3">
    <figcaption id={heading} className="text-sm font-semibold">{name}</figcaption>
    {!chart.zoomable && <ul aria-label="Séries do gráfico" className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {chart.series.map((line, index) => <li key={index} className="flex min-w-0 items-center gap-1.5">
        <span aria-hidden="true" className="size-2 shrink-0 rounded-sm" style={{ backgroundColor: chartSeriesColor(index) }} />
        <span className="break-words">{line.name}</span>
      </li>)}
    </ul>}
    <ApexChart {...chart} description={`Gráfico · ${name}`} />
    <details className="min-w-0 border-t" onToggle={event => setShowTable(event.currentTarget.open)}>
      <summary className="min-h-10 w-fit cursor-pointer rounded py-2 text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2">
        Ver amostras em tabela<span className="sr-only"> · {name}</span>
      </summary>
      {showTable && <SeriesTable {...chart} title={name} />}
    </details>
  </figure>;
}

export function MetricSeriesView({ series, ...chart }: Omit<ChartProps, 'compact' | 'description'>) {
  const groups = new Map<string, ChartSeries[]>();
  series.forEach((line, index) => {
    // A missing unit does not establish that two series can share a scale.
    const key = line.unit ? `unit:${line.unit}` : `unknown:${index}`;
    const group = groups.get(key);
    if (group) group.push(line);
    else groups.set(key, [line]);
  });
  return <div className="grid min-w-0 gap-3">
    {[...groups].map(([key, lines]) => {
      const unit = lines[0].unit;
      const name = unit ? `${lines.map(line => line.name).join(' · ')} (${chartUnitLabel(unit)})` : `${lines[0].name} · Unidade não informada`;
      return <SeriesPanel key={key} {...chart} name={name} series={lines} stacked={chart.stacked && Boolean(unit)} />;
    })}
  </div>;
}
