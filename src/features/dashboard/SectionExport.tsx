import { Download } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { ApexChart } from './ApexChart';
import { PerformanceReports } from './PerformanceReports';
import { downloadSnapshot, type Bucket, type ReportScheduleInput } from '@/lib/api';
import type { Metric, Period, SectionData } from './mock-data';
import { getMetricHistory } from './metricHistory';
import { SourceBadge, type DataSource } from './SourceDot';
import { formatSampleNumber, formatSampleTime, sampleLabel, unitLabel } from './metricPresentation';
import type { CalendarRange } from '@/lib/calendarRange';

type Props = {
  section: SectionData; metric?: Metric; scope: string; period: Period; demo: boolean; multiplier: number;
  monitoringNotes?: string[];
  reportEnvironment?: ReportScheduleInput['environment'];
  range?: CalendarRange;
  bucket?: Bucket;
  labels: string[]; series: {name: string; source?: string; unit?: string; values: (number | null)[]}[];
};

type Snapshot = Parameters<typeof downloadSnapshot>[1];
type Preview = {
  format: string;
  filename: string;
  snapshot: Snapshot;
  file: Blob;
  csv: string;
};

export function SectionExport({ section, metric, scope, period, range, bucket, demo, multiplier, labels, series, reportEnvironment, monitoringNotes = [] }: Props) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [fileUrl, setFileUrl] = useState('');
  const [sheet, setSheet] = useState(0);

  useEffect(() => {
    if (!preview) {
      setFileUrl('');
      return;
    }
    const url = URL.createObjectURL(preview.file);
    setFileUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [preview]);

  async function openPreview(format: string) {
    setBusy(true);
    setError('');
    try {
      const metrics = metric ? [metric] : section.metrics;
      const statistics: Snapshot['statistics'] = metrics.flatMap(m => {
        const chart = getMetricHistory(m, period, multiplier, range, bucket);
        const context = [m.monitoredService, m.metricType ?? m.provider,
          m.windowStart && m.windowEnd && `${formatSampleTime(m.windowStart)} a ${formatSampleTime(m.windowEnd)} UTC`,
          m.observedBuckets !== undefined && `${m.observedBuckets} intervalos observados`,
          m.sampleCount !== undefined && `${m.sampleCount} consultas observadas`,
          m.collectedAt && `Coleta ${formatSampleTime(m.collectedAt)} UTC`, m.reason,
        ].filter(Boolean).join(' · ');
        const result: Snapshot['statistics'][number] = { name: m.label, value: m.available === false ? 'Indisponível' : m.value,
          unit: m.unit ?? '', source: demo ? 'demo' : m.source ?? 'unavailable',
          context, points: [] };
        if (!chart) return [result];
        return chart.series.map(line => ({
          ...result,
          name: m.resourceHistoryOnly ? `${m.label} · ${line.name}` : result.name,
          value: m.resourceHistoryOnly ? '' : result.value,
          points: line.values.flatMap((value, i) => value === null ? [] : [{ value, label: chart.labels[i] }]),
        }));
      });
      if (!metric) {
        for (const line of series) {
          statistics.push({name: line.name, value: '', unit: line.unit ?? '', source: demo ? 'demo' : line.source ?? 'unavailable',
            points: line.values.flatMap((value, i) => value === null ? [] : [{value, label: labels[i] ?? String(i + 1)}])});
        }
      }
      const title = metric?.label ?? section.title;
      const snapshot = {title, scope: [scope, ...monitoringNotes].join(' · '), statistics};
      const file = await downloadSnapshot(format, snapshot);
      const csv = format === 'csv' ? await file.text() : '';
      setSheet(0);
      const windowName = range ? `${range.from}_${range.to}` : period;
      setPreview({format, filename: `${title}-${windowName}.${format}`, snapshot, file, csv});
    } catch {
      setError('Falha ao gerar a prévia. Tente novamente.');
    } finally {
      setBusy(false);
    }
  }
  const statistic = preview?.snapshot.statistics[sheet];
  return <div className="text-sm">
    <details ref={disclosure} className="relative w-fit">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-md border border-border bg-card px-3 py-1.5 font-medium text-primary hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
        <Download size={15} aria-hidden="true" />
        {busy ? 'Gerando prévia…' : metric ? 'Exportar indicador' : 'Exportar área'}
      </summary>
      <div className="absolute z-20 mt-2 w-max max-w-[min(16rem,calc(100vw-3rem))] space-y-2 rounded-md border border-border bg-popover p-2 shadow-lg sm:right-0">
        <div className="flex flex-wrap gap-1.5" aria-label="Formatos de exportação" role="group">
          {['csv', 'pdf', 'xlsx'].map(format => (
            <button key={format} type="button" disabled={busy} onClick={() => openPreview(format)}
              className="min-h-9 rounded-md border border-border bg-card px-3 text-xs font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50">
              {format.toUpperCase()}
            </button>
          ))}
        </div>
        {!metric && reportEnvironment && (
          <PerformanceReports environment={reportEnvironment} period={period === '1h' ? '24h' : period} />
        )}
      </div>
    </details>
    <Dialog open={preview !== null} onOpenChange={open => { if (!open) setPreview(null); }}>
      {preview && <DialogContent className="gap-0 overflow-x-hidden border-border bg-background p-0 sm:max-w-3xl" onCloseAutoFocus={event => {
        event.preventDefault();
        disclosure.current?.querySelector('summary')?.focus();
      }}>
        <header className="border-b border-border bg-card px-6 py-4 pr-12">
          <span className="inline-flex rounded bg-accent px-2 py-1 text-xs font-semibold text-primary">
            Prévia {preview.format.toUpperCase()}
          </span>
          <DialogTitle className="mt-2 break-words font-display text-2xl text-foreground">
            {preview.snapshot.title}
          </DialogTitle>
          <DialogDescription className="mt-1 break-words text-muted-foreground">{preview.snapshot.scope}</DialogDescription>
        </header>
        <div className="min-w-0 space-y-3 p-4 sm:px-6">
        {preview.format === 'pdf' && fileUrl &&
          <iframe title="Prévia do PDF" src={fileUrl} className="h-[55dvh] w-full rounded-lg border border-border bg-card" />}
        {preview.format === 'csv' &&
          <div className="overflow-hidden rounded-lg border border-border bg-card">
            <div className="border-b border-border bg-accent px-4 py-2 text-sm font-semibold text-primary">
              Conteúdo do arquivo
            </div>
            <pre className="max-h-[55dvh] overflow-auto p-4 font-mono text-xs leading-relaxed text-foreground"
              aria-label="Conteúdo do CSV" tabIndex={0}>{preview.csv}</pre>
          </div>}
        {preview.format === 'xlsx' && statistic && <>
          <label className="flex flex-wrap items-center gap-2 text-sm font-medium text-primary">
            Aba
            <select value={sheet} onChange={event => setSheet(Number(event.target.value))}
              className="min-w-0 max-w-full rounded-md border border-border bg-card px-2 py-1.5">
              {preview.snapshot.statistics.map((item, index) =>
                <option key={index} value={index}>{index + 1} · {item.name}</option>)}
            </select>
          </label>
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-accent px-3 py-2 text-sm font-medium text-foreground">
            {[statistic.value, unitLabel(statistic.unit)].filter(Boolean).join(' · ')}
            <SourceBadge source={statistic.source as DataSource} />
          </div>
          {statistic.points.length > 0 ? <>
            <div className="rounded-lg border border-border bg-card p-3">
              <ApexChart labels={statistic.points.map(point => sampleLabel(point.label))}
              series={[{name: statistic.name, unit: statistic.unit, values: statistic.points.map(point => point.value)}]} />
            </div>
            <div className="max-h-48 overflow-auto rounded-lg border border-border bg-card focus-visible:outline-2" tabIndex={0} role="region" aria-label="Amostras da prévia">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">{statistic.name}</caption>
                <thead className="sticky top-0 bg-accent text-primary"><tr>
                  <th scope="col" className="px-3 py-1">Amostra</th><th scope="col" className="px-3 py-1">Valor{statistic.unit && ` (${unitLabel(statistic.unit)})`}</th>
                </tr></thead>
                <tbody>{statistic.points.map((point, index) => <tr key={index} className="border-t border-border even:bg-background">
                  <th scope="row" className="px-3 py-1 font-medium">{sampleLabel(point.label)}</th>
                  <td className="px-3 py-1 tabular-nums">{formatSampleNumber(point.value)}</td>
                </tr>)}</tbody>
              </table>
            </div>
          </> : <p>Sem amostras para este indicador.</p>}
        </>}
        </div>
        <footer className="flex justify-end border-t border-border bg-card px-6 py-3">
        {fileUrl && <a href={fileUrl} download={preview.filename}
          className="inline-flex w-fit items-center gap-2 rounded-md bg-primary px-3 py-2 font-medium text-primary-foreground hover:bg-primary/90">
          <Download size={15} aria-hidden="true" /> Baixar {preview.format.toUpperCase()}
        </a>}
        </footer>
      </DialogContent>}
    </Dialog>
    {error && <span role="alert">{error}</span>}
  </div>;
}
