import { lazy, Suspense } from 'react';
import { useTheme } from '@/components/theme-provider';
const Chart = lazy(() => import('react-apexcharts'));
import type { ApexOptions } from 'apexcharts';

type Props = {
  labels: string[];
  series: { name: string; values: (number | null)[]; color?: string }[];
  compact?: boolean;
  type?: 'line' | 'area' | 'bar';
  stacked?: boolean;
};

export function ApexChart({ labels, series, compact = false, type = 'area', stacked = false }: Props) {
  const { theme } = useTheme();
  const effectiveTheme = theme === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : theme;

  const chartColors = series.map((entry, index) => entry.color ?? (index === 0 ? '#216b4e' : index === 1 ? '#72a897' : '#4b9467'));
  const options: ApexOptions = {
    chart: {
      type, stacked, toolbar: { show: false }, zoom: { enabled: false }, animations: { enabled: false },
      sparkline: { enabled: compact }, parentHeightOffset: 0,
      accessibility: { enabled: !compact, keyboard: { enabled: !compact } },
      fontFamily: 'system-ui, sans-serif', foreColor: effectiveTheme === 'dark' ? '#aabbb0' : '#56665d',
    },
    colors: chartColors,
    dataLabels: { enabled: false },
    stroke: { curve: 'straight', width: type === 'bar' ? 0 : compact ? 2 : 2.5, lineCap: 'round' },
    fill: { type: 'solid', opacity: type === 'bar' ? 0.85 : type === 'area' ? 0.1 : 1 },
    ...(type === 'bar' ? { plotOptions: { bar: { columnWidth: '54%', borderRadius: 2 } } } : {}),
    grid: { borderColor: effectiveTheme === 'dark' ? '#334b3b' : '#e9eeeb', strokeDashArray: 0, padding: { left: 8, right: 10, top: 0, bottom: 0 } },
    xaxis: { categories: labels, axisBorder: { show: false }, axisTicks: { show: false }, labels: { show: !compact, style: { fontSize: '10px', fontFamily: 'system-ui, sans-serif' }, trim: true, hideOverlappingLabels: true } },
    yaxis: { show: !compact, labels: { style: { fontSize: '10px', fontFamily: 'system-ui, sans-serif' }, formatter: (value) => Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) } },
    tooltip: {
      theme: effectiveTheme, x: { show: true },
      y: { formatter: (value) => value == null || !Number.isFinite(value)
        ? 'Sem amostra' : value.toLocaleString('pt-BR', { maximumFractionDigits: 2 }) },
    },
    legend: { show: false },
    markers: { size: 0, hover: { size: 4 } },
    ...(compact ? { grid: { show: false, padding: { left: 0, right: 0, top: 2, bottom: 0 } }, fill: { type: 'solid', opacity: 0.12 } } : {}),
  };
  return (
    <div aria-hidden={compact || undefined} data-testid="chart-infrastructure-trend" className={compact ? 'h-14 w-full' : 'h-[270px] w-full'}>
      <Suspense fallback={<span>Carregando gráfico…</span>}>
      <Chart
        options={options}
        series={series.map((entry, index) => ({
          name: entry.name,
          data: entry.values,
          color: entry.color ?? (index === 0 ? '#216b4e' : index === 1 ? '#72a897' : '#4b9467'),
        }))}
        type={type}
        height="100%"
        width="100%"
      />
      </Suspense>
    </div>
  );
}
