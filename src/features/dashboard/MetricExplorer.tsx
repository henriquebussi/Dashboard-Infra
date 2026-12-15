import type { useActiveCatalog } from '@/lib/useMetrics';
import { useEffect, useState } from 'react';
import { getCatalogSeries, getMetricCatalog, type CalendarRange, type CatalogPage, type Environment, type Period } from '@/lib/api';

import { unitLabel, monitoringError, periodNames, environmentNames, formatSampleTime, metricTitle, readableLabel, sampleValue } from './metricPresentation';

type PeriodProps = { firstPage?: ReturnType<typeof useActiveCatalog>; env: Environment; period: Period; range?: CalendarRange; periodLabel?: string; onSamples?: () => void };

export function Series({ env, period, range, periodLabel, type, unit, name, onSamples }: PeriodProps & { type: string; unit?: string; name?: string }) {
  const [cursor, setCursor] = useState<{ end: string; token: string } | null>(null);
  const [page, setPage] = useState<CatalogPage>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setPage(undefined); setError('');
    getCatalogSeries(env, period, type, cursor, controller.signal, range)
      .then(data => {
        if (!controller.signal.aborted) {
          setPage(data);
          if (data.series.some(series => series.points.length)) onSamples?.();
        }
      })
      .catch(e => { if (!controller.signal.aborted) setError(monitoringError(e)); });
    return () => controller.abort();
  }, [env, period, range, type, cursor, attempt, onSamples]);
  if (error) return <div><p role="alert">{error}</p><button onClick={() => setAttempt(a => a + 1)}>Tentar novamente</button></div>;
  if (!page) return <p role="status">Consultando séries…</p>;
  const hasPoints = page.series.some(series => series.points.length > 0);
  return <div className="space-y-3 rounded-lg border p-4">
    <div>
      <h3 className="text-base font-semibold">{metricTitle(type, name)}</h3>
      <p className="text-muted-foreground">{environmentNames[env]} · {periodLabel ?? periodNames[period]}</p>
      <p className="text-xs text-muted-foreground">{formatSampleTime(page.start)} a {formatSampleTime(page.end)} UTC</p>
    </div>
    <details>
      <summary className="cursor-pointer text-primary">Identificação da métrica</summary>
      <dl className="mt-2 space-y-2 text-xs">
        <div><dt>Tipo de métrica</dt><dd className="break-all font-mono">{type}</dd></div>
        <div><dt>Projeto</dt><dd className="break-all">{page.project}</dd></div>
      </dl>
    </details>
    {page.warning && <p role="status">{page.warning}</p>}
    {page.warnings.map((warning, index) => <p key={index} role="alert">{warning}</p>)}
    {!hasPoints && <p>{page.warnings.length ? 'Leitura parcial: não foi possível confirmar amostras nesta página.' : page.next_page_token ? 'Sem amostras nesta página; há mais páginas disponíveis.' : 'Sem amostras nesta janela e ambiente.'}</p>}
    <div className="space-y-2">
      {page.series.map((series, index) => {
        const location = series.resource.labels?.location ?? series.resource.labels?.region ?? series.resource.labels?.zone;
        const seriesUnit = series.unit || unit;
        return <details key={index} className="rounded-md border bg-muted/50 p-3">
          <summary className="cursor-pointer break-words font-medium">Série {index + 1}
            <span className="font-normal text-muted-foreground">
              {location && ` · ${location}`} · {series.points.length} {series.points.length === 1 ? 'amostra' : 'amostras'}
              {seriesUnit && seriesUnit !== '1' && ` · Unidade: ${unitLabel(seriesUnit)}`}
            </span>
          </summary>
          <div role="region" aria-label={`Amostras da série ${index + 1}`} tabIndex={0}
            className="mt-3 max-h-80 overflow-auto rounded-md border focus-visible:outline-2 focus-visible:outline-primary">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-muted text-foreground"><tr><th scope="col" className="p-2">Horário (UTC)</th><th scope="col" className="p-2">Valor</th></tr></thead>
              <tbody className="divide-y">{series.points.map((point, i) => {
                const value = sampleValue(point.value);
                return <tr key={i}>
                  <th scope="row" className="p-2 font-medium tabular-nums"><time dateTime={point.interval.end_time}>{formatSampleTime(point.interval.end_time)}</time></th>
                  <td className="break-all p-2 tabular-nums">{value.raw === undefined ? value.label : (
                    <details><summary className="cursor-pointer">{value.label}</summary><code>{value.raw}</code></details>
                  )}</td>
                </tr>;
              })}</tbody>
            </table>
          </div>
          <details className="mt-3 border-t pt-2 text-xs">
            <summary className="cursor-pointer text-primary">Detalhes da série</summary>
            <dl className="mt-2 grid gap-2 sm:grid-cols-2">
              {[
                ['Tipo de recurso', series.resource.type],
                ...Object.entries(series.resource.labels ?? {}).map(([key, value]) => [readableLabel(key), value]),
                ...Object.entries(series.metric.labels ?? {}).map(([key, value]) => [`Métrica · ${readableLabel(key)}`, value]),
              ].map(([label, value], labelIndex) => <div key={labelIndex}>
                <dt className="text-muted-foreground">{label}</dt><dd className="break-all">{value}</dd>
              </div>)}
            </dl>
          </details>
        </details>;
      })}
    </div>
    {page.next_page_token && <button className="underline" onClick={() => {
      setPage(undefined);
      setCursor({ end: page.end, token: page.next_page_token });
    }}>Próxima página de amostras</button>}
  </div>;
}

export function Catalog({ firstPage, env, period, range, periodLabel, onSamples }: PeriodProps) {
  const [activeOnly, setActiveOnly] = useState(true);
  const [page, setCatalog] = useState<Awaited<ReturnType<typeof getMetricCatalog>>>();
  const [pageToken, setPageToken] = useState('');
  const [pageError, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [input, setInput] = useState('');
  const [selection, setSelection] = useState<{ type: string; unit?: string; name?: string }>();
  const shared = activeOnly && !pageToken ? firstPage : undefined;
  const catalog = shared ? shared.data : page;
  const error = shared ? shared.error && monitoringError(shared.error) : pageError;
  useEffect(() => {
    if (shared) return;
    const controller = new AbortController();
    setCatalog(undefined); setError('');
    getMetricCatalog(env, activeOnly, controller.signal, pageToken)
      .then(data => { if (!controller.signal.aborted) setCatalog(data); })
      .catch(e => { if (!controller.signal.aborted) setError(monitoringError(e)); });
    return () => controller.abort();
  }, [env, activeOnly, pageToken, attempt, shared]);
  return <div className="mt-3 space-y-3">
    <label><input type="checkbox" checked={activeOnly} onChange={e => {
      setActiveOnly(e.target.checked); setPageToken(''); setCatalog(undefined); setError('');
    }} /> Apenas métricas com atividade recente no projeto (cerca de 25 horas)</label>
    {error ? <div><p role="alert">{error}</p><button onClick={shared ? shared.refetch : () => setAttempt(a => a + 1)}>Tentar novamente</button></div> :
      <p aria-live="polite">{catalog ? `${catalog.metrics.length} tipos nesta página · ${environmentNames[env]}` : 'Carregando catálogo…'}</p>}
    {shared && catalog && !error && <button className="underline" disabled={shared.loading}
      onClick={shared.refetch}>Atualizar catálogo</button>}
    {catalog?.warning && <p role="status">{catalog.warning}</p>}
    {catalog && !catalog.metrics.length && <p>Nenhum descritor nesta página. Isso não confirma ausência de recursos.</p>}
    {catalog?.next_page_token && <button className="underline" onClick={() => {
      setPageToken(catalog.next_page_token); setCatalog(undefined);
    }}>Próxima página de métricas</button>}
    {pageToken && <button className="underline" onClick={() => setPageToken('')}>Voltar ao início do catálogo</button>}
    {catalog && catalog.metrics.length > 0 && <label className="block font-medium">Métrica
      <select className="mt-1 block w-full truncate rounded-md border border-input bg-card p-2" value={selection?.type ?? ''}
        onChange={e => {
          const metric = catalog.metrics.find(item => item.type === e.target.value);
          if (metric) setSelection(metric);
        }}>
        <option value="" disabled>Escolha uma métrica para ver as séries</option>
        {selection && !catalog.metrics.some(metric => metric.type === selection.type) &&
          <option value={selection.type}>{metricTitle(selection.type, selection.name)}</option>}
        {catalog.metrics.map(metric => <option key={metric.type} value={metric.type}>{metricTitle(metric.type, metric.name)}</option>)}
      </select>
    </label>}
    <details>
      <summary className="cursor-pointer text-primary">Buscar pelo identificador técnico</summary>
      <form className="mt-2 flex flex-wrap gap-2" onSubmit={e => {
      e.preventDefault();
      const type = input.trim();
      if (type) setSelection(catalog?.metrics.find(metric => metric.type === type) ?? { type });
    }}>
      <input className="min-w-0 flex-1 rounded border px-2" aria-label="Tipo de métrica GCP" required
        list="gcp-metric-types" placeholder="Selecionar ou digitar o tipo de métrica"
        value={input} onChange={e => setInput(e.target.value)} />
      <datalist id="gcp-metric-types">{catalog?.metrics.map(m =>
        <option key={m.type} value={m.type}>{m.name} {m.unit && unitLabel(m.unit)}</option>)}</datalist>
      <button className="rounded border px-3 py-1" type="submit">Consultar séries</button>
      </form>
    </details>
    {selection && catalog && <button className="underline" onClick={() => {
      window.dispatchEvent(new CustomEvent('gcp-pin', {detail: {project: catalog.project, env, metric: selection.type}}));
    }}>Fixar no painel</button>}
    {selection && <Series key={JSON.stringify([env, selection.type, period, range?.startTime, range?.endTime])}
      env={env} period={period} range={range} periodLabel={periodLabel} onSamples={onSamples} {...selection} />}
  </div>;
}

export function MetricExplorer(props: PeriodProps) {
  const [open, setOpen] = useState(false);
  return <details className="mx-4 my-3 rounded border p-3 text-sm md:mx-7"
    onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">Explorar métricas do Cloud Monitoring</summary>
    {open && <Catalog key={props.env} {...props} />}
  </details>;
}
