import { useAuth } from '@/lib/auth';
import { useId, useState, type FormEvent } from 'react';
import { MetricThresholdHistory } from './MetricThresholdHistory';
import { Settings2 } from 'lucide-react';
import { getMetricThresholds, resetMetricThreshold, saveMetricThreshold } from '@/lib/api';

export function MetricThresholdEditor({metricName, unit, onSaved}: {
  metricName: string;
  unit?: string;
  onSaved: () => void;
}) {
  const panelId = useId();
  const [loading, setLoading] = useState(false);
  const admin = useAuth().user?.role === 'INFRA_ADMIN';
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [warning, setWarning] = useState('');
  const [critical, setCritical] = useState('');
  const [operator, setOperator] = useState('>');
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [feedback, setFeedback] = useState('');

  async function openEditor() {
    setOpen(true);
    if (loaded || loading) return;
    setLoading(true);
    setError('');
    try {
      const config = (await getMetricThresholds()).find(item => item.metric_name === metricName);
      setWarning(config ? String(config.warning_threshold) : '');
      setCritical(config ? String(config.critical_threshold) : '');
      setOperator(config?.operator ?? '>');
      setLoaded(true);
    } catch {
      setError('Não foi possível carregar os limites.');
    } finally {
      setLoading(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const warn = Number(warning);
    const crit = Number(critical);
    setError('');
    setFeedback('');
    if (!warning || !critical || !Number.isFinite(warn) || !Number.isFinite(crit)) return;
    if ((operator.startsWith('>') && crit < warn) || (operator.startsWith('<') && crit > warn)) {
      setError('O limite crítico deve ser tão restritivo quanto o limite de atenção.');
      return;
    }
    setSaving(true);
    try {
      await saveMetricThreshold({metric_name: metricName, operator, warning_threshold: warn, critical_threshold: crit});
      setFeedback('Limites salvos.');
      setRevision(value => value + 1);
      onSaved();
    } catch {
      setError('Não foi possível salvar os limites.');
    } finally {
      setSaving(false);
    }
  }

  async function restoreDefaults() {
    setSaving(true);
    setError('');
    setFeedback('');
    try {
      const config = await resetMetricThreshold(metricName);
      setWarning(config ? String(config.warning_threshold) : '');
      setCritical(config ? String(config.critical_threshold) : '');
      setOperator(config?.operator ?? '>');
      setFeedback(config ? 'Limites padrão restaurados.' : 'Personalização removida. Esta métrica não possui limites padrão.');
      setRevision(value => value + 1);
      onSaved();
    } catch {
      setError('Não foi possível restaurar os limites padrão.');
    } finally {
      setSaving(false);
    }
  }

  if (!admin) return null;
  const field = 'w-full rounded-md border border-border bg-card p-2';
  return <>
    <button type="button" aria-expanded={open} aria-controls={panelId}
      onClick={() => open ? setOpen(false) : void openEditor()}
      className="inline-flex items-center gap-2 rounded-md border text-sm border-border bg-card px-3 py-1.5 font-medium text-primary">
      <Settings2 size={15} aria-hidden="true" /> Configurar limites
    </button>
    <MetricThresholdHistory metricName={metricName} revision={revision} />
    <div id={panelId} hidden={!open} className="order-last w-full space-y-2 rounded-lg border border-border bg-background p-3 text-sm">
      <h3 className="font-semibold text-primary">Limites de alerta</h3>
      <p className="text-xs text-muted-foreground">A regra é aplicada à métrica em todos os ambientes com dados reais.{unit && ` Unidade de avaliação: ${unit}.`}</p>
      {loaded ? <form onSubmit={submit} className="space-y-2" onChange={() => setFeedback('')}>
        <fieldset disabled={saving} className="grid gap-2 sm:grid-cols-3">
          <label>Comparação
            <select className={field} value={operator} onChange={event => setOperator(event.target.value)}>
              {['>', '>=', '<', '<=', '==', '!='].map(op => <option key={op}>{op}</option>)}
            </select>
          </label>
          <label>Atenção
            <input className={field} type="number" step="any" required value={warning} onChange={event => setWarning(event.target.value)} />
          </label>
          <label>Crítico
            <input className={field} type="number" step="any" required value={critical} onChange={event => setCritical(event.target.value)} />
          </label>
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={saving} className="rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground disabled:opacity-60">
            Salvar limites
          </button>
          <button type="button" disabled={saving} onClick={() => void restoreDefaults()}
            className="rounded-md border border-border bg-card px-3 py-1.5 font-medium text-primary disabled:opacity-60">
            Voltar ao padrão
          </button>
        </div>
      </form> : error ? <button type="button" onClick={openEditor} className="underline">Tentar novamente</button> : <p role="status">Carregando limites…</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {feedback && <p role="status" className="text-primary">{feedback}</p>}
    </div>
  </>;
}
