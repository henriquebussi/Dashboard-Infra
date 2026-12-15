import { useEffect, useState } from 'react';
import { getCatalogSeries, type CalendarRange, type Environment, type Period } from '@/lib/api';
import { unitLabel, monitoringError, periodNames, environmentNames, formatSampleTime, metricTitle, readableLabel, sampleValue } from './metricPresentation';
import { MetricSeriesView } from './MetricSeriesView';
import { CollectionStatus } from './CollectionStatus';
import { useAsyncPoll, type useActiveCatalog } from '@/lib/useMetrics';

type Props = { env: Environment; period: Period; range?: CalendarRange; periodLabel?: string; onSamples?: () => void };

export function ProjectTelemetry({env, period, range, periodLabel, onSamples, firstPage}: Props & { firstPage: ReturnType<typeof useActiveCatalog> }) {
  const { data: catalog, error } = firstPage;
  const [selected, setSelected] = useState('');
  useEffect(() => {
    if (!catalog) return;
    const preferred = catalog.metrics.find(m => m.type === 'serviceruntime.googleapis.com/api/request_count')
      ?? catalog.metrics[0];
    let saved = null;
    try {
      saved = localStorage.getItem('gcp.pin.' + catalog.project + '.' + env);
    } catch { /* Storage can be disabled. */ }
    setSelected(saved || preferred?.type || '');
  }, [catalog, env]);
  useEffect(() => {
    function pin(event: Event) {
      const detail = (event as CustomEvent).detail;
      if (!catalog || detail.project !== catalog.project || detail.env !== env) return;
      localStorage.setItem('gcp.pin.' + catalog.project + '.' + env, detail.metric);
      setSelected(detail.metric);
    }
    window.addEventListener('gcp-pin', pin);
    return () => window.removeEventListener('gcp-pin', pin);
  }, [catalog, env]);
  return <section className="mx-4 my-4 rounded-lg border p-4 md:mx-7">
    <p className="text-xs text-muted-foreground">Fonte · GCP Cloud Monitoring</p>
    <h2 className="font-semibold">Métricas do projeto</h2>
    {error && <p role="alert">{monitoringError(error)} <button type="button" className="min-h-9 font-medium text-primary underline underline-offset-2" onClick={firstPage.refetch}>Tentar novamente</button></p>}
    {!catalog && !error && <p>Consultando projeto…</p>}
    {catalog && (catalog.metrics.length ? <label>Métrica em destaque
      <select className="my-2 block w-full truncate rounded-md border border-input bg-card p-2 text-sm" value={selected} onChange={e => {
        setSelected(e.target.value);
        localStorage.setItem('gcp.pin.' + catalog.project + '.' + env, e.target.value);
      }}>{selected && !catalog.metrics.some(m => m.type === selected) && <option value={selected}>{metricTitle(selected)}</option>}{catalog.metrics.map(m => <option key={m.type} value={m.type}>{metricTitle(m.type, m.name)}</option>)}</select>
    </label> : <p>Nenhum descritor ativo nesta página do catálogo.</p>)}
    {selected && <Reading key={JSON.stringify([env, selected, period, range?.startTime, range?.endTime])}
      env={env} period={period} range={range} periodLabel={periodLabel} metric={selected}
      onSamples={onSamples} name={catalog?.metrics.find(m => m.type === selected)?.name} project={catalog?.project} />}
  </section>;
}

function Reading({env, period, range, periodLabel, metric, name, project, onSamples}: Props & {metric: string; name?: string; project?: string}) {
  const { data: page, ...result } = useAsyncPoll(
    signal => getCatalogSeries(env, period, metric, null, signal, range), 60_000,
    [env, period, metric, range?.startTime, range?.endTime],
  );
  useEffect(() => {
    if (page?.series.some(series => series.points.length)) onSamples?.();
  }, [page, onSamples]);
  if (!page) return <CollectionStatus {...result} hasData={false}
    detail={result.error ? monitoringError(result.error) : undefined} />;
  const series = page.series.find(s => s.points.length);
  const points = [...(series?.points ?? [])].sort((a, b) => a.interval.end_time.localeCompare(b.interval.end_time));
  const last = points.at(-1);
  const reading = last ? sampleValue(last.value) : null;
  const values = points.map(point => sampleValue(point.value).numeric);
  const resources = series?.resource.labels;
  const location = resources?.location ?? resources?.region ?? resources?.zone;
  const title = metricTitle(metric, name);

  return <div className="mt-4 space-y-4 border-t pt-4 text-sm">
    <div>
      <h3 className="text-base font-semibold">{title}</h3>
      <p className="mt-1 text-muted-foreground">{environmentNames[env]} · {periodLabel ?? periodNames[period]}{location && ` · ${location}`}</p>
    </div>
    <CollectionStatus {...result} hasData={Boolean(last)} observedAt={page.end} timeLabel="Fim da janela consultada"
      detail={result.error ? monitoringError(result.error) : undefined} />
    {page.warning && <p role="status" className="text-warning">{page.warning}</p>}
    {page.warnings.map((warning, index) => <p key={index} role="alert" className="text-warning">{warning}</p>)}
    {last && reading ? <>
      <div className="rounded-md bg-muted px-4 py-3">
        <p className="text-xs text-muted-foreground">Última amostra da série exibida</p>
        <p className="mt-1 break-words text-xl font-semibold tabular-nums">
          {reading.label}{series?.unit && series.unit !== '1' ? ` ${unitLabel(series.unit)}` : ''}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          <time dateTime={last.interval.end_time}>{formatSampleTime(last.interval.end_time)}</time> UTC
        </p>
      </div>
      {values.length > 1 && values.every((value): value is number => value !== undefined) && (
        <MetricSeriesView labels={points.map(point => formatSampleTime(point.interval.end_time))}
          timestamps={points.map(point => Date.parse(point.interval.end_time))}
          series={[{name: title, unit: series?.unit, values}]} />
      )}
    </> : <p className="text-muted-foreground">Sem amostras nesta página para o período selecionado.</p>}
    <details className="border-t pt-3">
      <summary className="cursor-pointer font-medium text-primary">Detalhes técnicos</summary>
      <dl className="mt-3 grid gap-3 sm:grid-cols-2">
        {[
          ['Tipo de métrica', metric],
          ...(!resources?.project_id ? [['Projeto', project ?? page.project]] : []),
          ...Object.entries(resources ?? {}).map(([key, value]) => [readableLabel(key), value]),
          ...Object.entries(series?.metric.labels ?? {}).map(([key, value]) => [`Métrica · ${readableLabel(key)}`, value]),
          ...(reading?.raw === undefined ? [] : [['Valor original', reading.raw]]),
        ].map(([label, value], index) => <div key={index} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="break-all">{value}</dd>
        </div>)}
      </dl>
    </details>
  </div>;
}
