import { environmentNames, formatSampleTime, periodNames } from './metricPresentation';
import { useAuth } from '@/lib/auth';
import { useEffect, useState, type FormEvent } from 'react';
import { CalendarDays, Download } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import {
  ApiError, createReportSchedule, deleteReportSchedule, downloadPerformanceReport,
  getReportDeliveryStatus, listReportSchedules, type ReportScheduleInput,
} from '@/lib/api';
import { useAsyncPoll } from '@/lib/useMetrics';

const defaults: ReportScheduleInput = {
  recipient: '', frequency: 'weekly', environment: 'PROD', period: '7d', format: 'pdf',
};
const frequencyLabels = {daily: 'Diário', weekly: 'Semanal', monthly: 'Mensal'};
const deliveryLabels = {sent: 'Enviado', failed: 'Falhou, nova tentativa agendada'};

export function PerformanceReports({ environment, period }: Pick<ReportScheduleInput, 'environment' | 'period'>) {
  const admin = useAuth().user?.role === 'INFRA_ADMIN';
  const [open, setOpen] = useState(false);
  const [config, setConfig] = useState({ ...defaults, environment, period });
  const { data: schedules, loading: schedulesLoading, error: schedulesError, refetch } =
    useAsyncPoll(listReportSchedules, 30_000, [], open);
  const [deliveryConfigured, setDeliveryConfigured] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [pendingRemoval, setPendingRemoval] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setDeliveryConfigured(null);
    getReportDeliveryStatus().then(({ configured }) => {
      if (active) setDeliveryConfigured(configured);
    }).catch(() => {
      if (active) setError('Falha ao consultar a configuração de envio.');
    });
    return () => { active = false; };
  }, [open]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      await createReportSchedule(config);
      setFeedback('Agendamento salvo.');
      refetch();
    } catch {
      setError('Falha ao salvar agendamento.');
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const blob = await downloadPerformanceReport(config.environment, config.period, config.format);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `desempenho-${config.environment.toLowerCase()}-${config.period}.${config.format}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError('Falha ao gerar relatório.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      await deleteReportSchedule(id);
      setPendingRemoval(null);
      setFeedback('Agendamento excluído.');
      refetch();
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 409 ? cause.detail : 'Falha ao excluir agendamento.');
    } finally {
      setBusy(false);
    }
  }

  if (!admin) return null;
  const field = 'w-full rounded-md border border-border bg-card px-3 py-2 text-sm';
  return <Dialog open={open} onOpenChange={nextOpen => {
    if (nextOpen) {
      setConfig({ ...defaults, environment, period });
      setError('');
      setFeedback('');
      setPendingRemoval(null);
    }
    setOpen(nextOpen);
  }}>
    <DialogTrigger
      className="mt-1 inline-flex items-center gap-2 rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-primary hover:bg-accent">
      <CalendarDays size={16} aria-hidden="true" /> Relatórios de desempenho
    </DialogTrigger>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-4xl">
      <DialogTitle>Relatórios de desempenho</DialogTitle>
      <DialogDescription>
        Gere ou agende por e-mail um relatório de métricas reais do ambiente selecionado.
      </DialogDescription>
      {deliveryConfigured === false && <p role="status" className="mb-3 text-sm text-warning">
        Envio pausado. Os agendamentos ficam na fila até que o SMTP seja configurado no servidor.
      </p>}
      <form onSubmit={create} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <label className="text-sm">Destinatário
          <input className={field} type="email" name="recipient" autoComplete="email" spellCheck={false} required value={config.recipient}
            onChange={event => setConfig({...config, recipient: event.target.value})} />
        </label>
        <label className="text-sm">Frequência
          <select className={field} value={config.frequency}
            onChange={event => setConfig({...config, frequency: event.target.value as ReportScheduleInput['frequency']})}>
            {Object.entries(frequencyLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="text-sm">Ambiente
          <select className={field} value={config.environment}
            onChange={event => setConfig({...config, environment: event.target.value as ReportScheduleInput['environment']})}>
            <option value="PROD">Produção</option><option value="STAGING">Homologação</option><option value="DEV">Desenvolvimento</option>
          </select>
        </label>
        <label className="text-sm">Período
          <select className={field} value={config.period}
            onChange={event => setConfig({...config, period: event.target.value as ReportScheduleInput['period']})}>
            <option value="24h">24 horas</option><option value="7d">7 dias</option><option value="30d">30 dias</option>
          </select>
        </label>
        <label className="text-sm">Formato
          <select className={field} value={config.format}
            onChange={event => setConfig({...config, format: event.target.value as ReportScheduleInput['format']})}>
            <option value="pdf">PDF</option><option value="xlsx">XLSX</option><option value="csv">CSV</option>
          </select>
        </label>
        <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-5">
          <button type="submit" disabled={busy} className="min-h-10 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50">Agendar e-mail</button>
          <button type="button" disabled={busy} onClick={download}
            className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm font-medium text-primary">
            <Download size={15} aria-hidden="true" /> Gerar agora
          </button>
        </div>
      </form>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      <p role="status" className="text-sm text-muted-foreground" hidden={!busy && !feedback}>
        {busy ? 'Processando…' : feedback}
      </p>
      <h2 className="mt-2 font-semibold text-foreground">Agendamentos</h2>
      {schedulesLoading && !schedules && <p role="status" className="text-sm text-muted-foreground">Carregando agendamentos…</p>}
      {schedulesError && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p role="alert" className="text-danger">Falha ao atualizar a lista de agendamentos.</p>
          <button type="button" onClick={refetch} className="min-h-8 text-primary underline underline-offset-2">Tentar novamente</button>
        </div>
      )}
      {!schedulesError && schedules?.length === 0 && <p className="text-sm text-muted-foreground">Nenhum agendamento cadastrado.</p>}
      <ul className="divide-y divide-border">
        {schedules?.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
          <span className="min-w-0 flex-1 wrap-anywhere">{item.recipient} · {frequencyLabels[item.frequency]} · {environmentNames[item.environment]} · {periodNames[item.period]} · {item.format.toUpperCase()}
            <span className="block text-xs text-muted-foreground">
              {deliveryConfigured === false ? 'Envio pausado' : `Próximo envio ${formatSampleTime(item.next_run)} UTC`}
              {' · '}{item.last_status ? deliveryLabels[item.last_status as keyof typeof deliveryLabels] ?? item.last_status : 'Pendente'}
            </span>
          </span>
          {pendingRemoval === item.id ? (
            <div role="group" aria-label={`Excluir agendamento de ${item.recipient}`} className="flex flex-wrap items-center gap-3">
              <span>Excluir este agendamento?</span>
              <button type="button" disabled={busy} onClick={() => setPendingRemoval(null)} className="min-h-9 text-primary underline underline-offset-2">Cancelar</button>
              <button type="button" disabled={busy} onClick={() => remove(item.id)} className="min-h-9 font-semibold text-danger underline underline-offset-2">Confirmar exclusão</button>
            </div>
          ) : (
            <button type="button" disabled={busy} onClick={() => setPendingRemoval(item.id)}
              aria-label={`Excluir agendamento de ${item.recipient}`} className="min-h-9 text-danger underline underline-offset-2">Excluir</button>
          )}
        </li>)}
      </ul>
    </DialogContent>
  </Dialog>;
}
