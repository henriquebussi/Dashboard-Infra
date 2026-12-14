import { useState } from 'react';
import { fetchGcpObservability, type CalendarRange, type Environment, type Period, type ServiceObservation } from '@/lib/api';
import { useAsyncPoll } from '@/lib/useMetrics';
import { formatSampleTime } from './metricPresentation';

const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const states = {
  observed: 'Observado',
  no_data: 'Sem amostras',
  not_monitored: 'Sem monitoramento vinculado',
  unavailable: 'Coleta indisponível',
};

function display(value: number | null, suffix = '') {
  return value == null ? '—' : number.format(value) + suffix;
}

function ObservationRow({ row }: { row: ServiceObservation }) {
  const { traffic, availability } = row;
  return <tr className={`border-t border-border align-top hover:bg-muted ${row.service ? 'bg-card' : 'bg-accent font-medium'}`}>
    <th scope="row" className="sticky left-0 z-10 max-w-40 break-words bg-inherit p-3 text-left font-medium">
      {row.service ?? 'Consolidado'}
      {row.region && <span className="block text-xs text-muted-foreground">{row.region}</span>}
    </th>
    <td className="p-3">{traffic.state === 'observed' ? display(traffic.requests) : states[traffic.state]}</td>
    <td className="p-3">{display(traffic.errors_4xx)} · {display(traffic.rate_4xx, '%')}</td>
    <td className="p-3">{display(traffic.errors_5xx)} · {display(traffic.rate_5xx, '%')}</td>
    <td className="p-3">{display(traffic.mean_per_minute)}</td>
    <td className="p-3">{display(traffic.peak_per_minute)}</td>
    <td className="p-3">
      {availability.state === 'observed'
        ? <>{display(availability.percent, '%')} <span className="text-xs text-muted-foreground">
          ({display(availability.passed)}/{display(availability.probes)} sondagens)
        </span></>
        : states[availability.state]}
    </td>
    {row.growth.map(trend => <td key={trend.days} className="p-3">
      {trend.state !== 'observed' ? states[trend.state]
        : <>{trend.percent === null ? 'Base zero' : display(trend.percent, '%')}
          <span className="block text-xs text-muted-foreground">
            {display(trend.current)} no período · {display(trend.previous)} no anterior
          </span></>}
    </td>)}
  </tr>;
}

export function GcpObservability({env, period, range}: {env: Environment; period: Period; range?: CalendarRange}) {
  const [open, setOpen] = useState(false);
  const { data, loading, error, stale, refetch } = useAsyncPoll(
    signal => fetchGcpObservability(env, period, range, signal),
    60_000, [env, period, range?.startTime, range?.endTime], open,
  );
  return <details className="mx-4 my-4 rounded-lg border p-4 md:mx-7" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold">Tráfego e disponibilidade do Cloud Run</summary>
    {open && <div className="mt-3 space-y-3 text-sm">
      {loading && <p role="status">Consultando o Cloud Monitoring…</p>}
      {error && <p role="alert">{error.message} <button className="underline" onClick={refetch}>Tentar novamente</button></p>}
      {error && stale && <p role="status">A última atualização falhou. Os dados exibidos são anteriores à falha.</p>}
      {data && <>
        <p className="text-muted-foreground">
          {data.source === 'cache' ? 'Cloud Monitoring · Cache' : 'Cloud Monitoring'} ·{' '}
          {formatSampleTime(data.start)} a {formatSampleTime(data.end)} UTC. Crescimento comparado até{' '}
          {formatSampleTime(data.history_end)} UTC.
        </p>
        {data.warning && <p role="status" className="rounded-md bg-muted px-3 py-2">
          Projeto único. Os ambientes compartilham as mesmas métricas do Cloud Run.
        </p>}
        {!!data.unlinked_checks && <p>{data.unlinked_checks} Uptime Checks sem vínculo com um serviço Cloud Run.</p>}
        {data.services.length === 0 && data.total.traffic.state !== 'observed' ? (
          <dl className="grid gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-2">
            <div className="bg-card p-4">
              <dt className="text-xs text-muted-foreground">Requisições</dt>
              <dd className="mt-1 font-medium">{states[data.total.traffic.state]}</dd>
            </div>
            <div className="bg-card p-4">
              <dt className="text-xs text-muted-foreground">Disponibilidade (SLI)</dt>
              <dd className="mt-1 font-medium">{states[data.total.availability.state]}</dd>
            </div>
            <div className="bg-card p-4 sm:col-span-2">
              <dt className="text-xs text-muted-foreground">Crescimento em 7, 30 e 90 dias</dt>
              <dd className="mt-1 font-medium">{data.total.growth.some(item => item.state === 'unavailable')
                ? states.unavailable : 'Histórico insuficiente para comparação'}</dd>
            </div>
          </dl>
        ) : <div className="overflow-x-auto rounded-lg border" role="region" aria-label="Métricas por serviço Cloud Run" tabIndex={0}>
          <table className="w-full min-w-[65rem] text-left tabular-nums">
            <thead className="bg-muted/60">
              <tr>{['Serviço', 'Requisições', '4xx · taxa', '5xx · taxa', 'Média/min', 'Pico/min',
                'Disponibilidade (SLI)', 'Crescimento 7d', 'Crescimento 30d', 'Crescimento 90d'].map(label =>
                <th scope="col" key={label} className="bg-muted p-3 font-medium first:sticky first:left-0 first:z-10">{label}</th>)}</tr>
            </thead>
            <tbody>
              <ObservationRow row={data.total} />
              {data.services.map(row => <ObservationRow key={`${row.region}/${row.service}`} row={row} />)}
            </tbody>
          </table>
        </div>}
      </>}
    </div>}
  </details>;
}
