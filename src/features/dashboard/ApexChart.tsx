import { lazy, Suspense } from 'react';
import { useTheme } from '@/components/theme-provider';
import ptBR from 'apexcharts/dist/locales/pt-br.json';
const Chart = lazy(() => import('react-apexcharts'));
import type { ApexOptions } from 'apexcharts';

type Props = {
  labels: string[];
  timestamps?: number[];
  series: { name: string; values: (number | null)[] }[];
  compact?: boolean;
  type?: 'line' | 'area' | 'bar';
  stacked?: boolean;
  zoomable?: boolean;
};

const sampleTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC' });
const axisValue = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
const tooltipValue = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const formatTooltipTime = (time: number) => `${sampleTime.format(time)} UTC`;
const formatTooltipValue = (value: number | null) =>
  value == null || !Number.isFinite(value) ? 'Sem amostra' : tooltipValue.format(value);

export function chartSeriesColor(index: number) {
  const token = `chart-${index % 5 + 1}`;
  return `var(--color-${token}, hsl(var(--${token})))`;
}

export function ApexChart({ labels, timestamps, series, compact = false, type = 'area', stacked = false, zoomable = false }: Props) {
  const { theme } = useTheme();
  const effectiveTheme = theme === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : theme;

  const options: ApexOptions = {
    chart: {
      type, stacked, background: 'transparent',
      locales: [ptBR], defaultLocale: ptBR.name,
      toolbar: {
        show: zoomable,
        tools: { download: false, selection: false, zoom: true, zoomin: true, zoomout: true, pan: true, reset: true },
      },
      zoom: {
        enabled: zoomable, type: 'x', autoScaleYaxis: true, allowMouseWheelZoom: false,
        zoomedArea: {
          fill: { color: chartSeriesColor(0), opacity: 0.1 },
          stroke: { color: chartSeriesColor(0), opacity: 0.65, width: 1 },
        },
      },
      animations: { enabled: false },
      sparkline: { enabled: compact }, parentHeightOffset: 0,
      accessibility: { enabled: !compact, keyboard: { enabled: !compact } },
      fontFamily: 'var(--app-font-sans)', foreColor: 'hsl(var(--muted-foreground))',
    },
    theme: { mode: effectiveTheme },
    colors: series.map((_, index) => chartSeriesColor(index)),
    dataLabels: { enabled: false },
    stroke: { curve: 'straight', width: type === 'bar' ? 0 : compact ? 2 : 2.5, lineCap: 'round' },
    fill: { type: 'solid', opacity: type === 'bar' ? 0.85 : type === 'area' ? 0.1 : 1 },
    ...(type === 'bar' ? { plotOptions: { bar: { columnWidth: '54%', borderRadius: 2 } } } : {}),
    grid: { borderColor: 'hsl(var(--border) / 0.65)', padding: { left: 8, right: 10, top: 0, bottom: 0 } },
    xaxis: {
      ...(timestamps ? {
        type: 'datetime' as const,
        labels: { datetimeUTC: true, show: !compact, hideOverlappingLabels: true, style: { fontSize: '11px' } },
      } : {
        categories: labels, tickPlacement: zoomable ? 'on' : undefined,
        labels: { show: !compact, trim: true, hideOverlappingLabels: true, style: { fontSize: '11px' } },
      }),
      axisBorder: { show: false }, axisTicks: { show: false },
      crosshairs: { stroke: { color: 'hsl(var(--muted-foreground) / 0.55)', width: 1, dashArray: 4 } },
    },
    yaxis: { show: !compact, labels: { style: { fontSize: '11px', fontFamily: 'var(--app-font-sans)' }, formatter: axisValue.format } },
    tooltip: {
      theme: effectiveTheme, x: {
        show: true,
        ...(timestamps ? { formatter: formatTooltipTime } : {}),
      },
      y: { formatter: formatTooltipValue },
    },
    legend: { show: zoomable && series.length > 1 },
    markers: { size: series.some(line => line.values.filter(value => value !== null).length === 1) ? 3 : 0, hover: { size: 4 } },
    ...(compact ? { grid: { show: false, padding: { left: 0, right: 0, top: 2, bottom: 0 } }, fill: { type: 'solid', opacity: 0.12 } } : {}),
  };
  return (
    <div aria-hidden={compact || undefined} data-testid="chart-infrastructure-trend"
      className={`dashboard-chart w-full ${compact ? 'h-14' : zoomable ? 'h-[290px] sm:h-[340px]' : 'h-[270px]'}`}>
      <Suspense fallback={<span className="text-xs text-muted-foreground">Carregando gráfico…</span>}>
      <Chart
        options={options}
        series={series.map(entry => ({
          name: entry.name,
          data: timestamps ? timestamps.map((x, point) => ({ x, y: entry.values[point] })) : entry.values,
        }))}
        type={type}
        height="100%"
        width="100%"
      />
      </Suspense>
    </div>
  );
}
