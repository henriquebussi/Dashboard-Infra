import { useEffect, useRef, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { calendarDate, calendarRange, calendarRangeLabel, type CalendarRange } from '@/lib/calendarRange';

type Props = {
  range?: CalendarRange;
  validate?: (range: CalendarRange, signal: AbortSignal) => Promise<string | undefined>;
  onApply: (range: CalendarRange) => void;
};

export function PeriodCalendar({ range, validate, onApply }: Props) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const today = calendarDate(new Date());

  useEffect(() => () => request.current?.abort(), []);

  function changeOpen(next: boolean) {
    request.current?.abort();
    request.current = null;
    setChecking(false);
    setError('');
    if (next) {
      setFrom(range?.from ?? '');
      setTo(range?.to ?? '');
    }
    setOpen(next);
  }

  async function apply() {
    if (request.current) return;
    const selection = calendarRange(from, to);
    if (!selection) {
      setError('Escolha datas válidas, em ordem e até hoje.');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setChecking(true);
    try {
      const reason = await validate?.(selection, controller.signal);
      if (controller.signal.aborted) return;
      if (reason) {
        setError(reason);
        return;
      }
      onApply(selection);
      changeOpen(false);
    } catch {
      if (!controller.signal.aborted) setError('Não foi possível verificar as leituras. Tente novamente.');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setChecking(false);
      }
    }
  }

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild>
      <Button type="button" variant="outline" className="h-10 bg-card" data-testid="button-period-custom"
        aria-label={range ? `Período personalizado, ${calendarRangeLabel(range)}` : 'Período personalizado'}>
        <CalendarDays aria-hidden="true" />
        {range ? calendarRangeLabel(range) : 'Personalizado'}
      </Button>
    </DialogTrigger>
    <DialogContent className="max-w-md">
      <DialogTitle className="pr-9">Período personalizado</DialogTitle>
      <DialogDescription>
        Escolha as datas de início e fim no fuso horário do seu dispositivo.
        {validate && ' O intervalo precisa ter leituras no resumo do ambiente.'}
      </DialogDescription>
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); void apply(); }}>
        <fieldset disabled={checking} className="grid min-w-0 gap-3 sm:grid-cols-2">
          <label className="min-w-0 space-y-1.5 text-sm font-medium">Data inicial
            <Input type="date" required max={to || today} value={from}
              onChange={event => { setFrom(event.target.value); setError(''); }} />
          </label>
          <label className="min-w-0 space-y-1.5 text-sm font-medium">Data final
            <Input type="date" required min={from || undefined} max={today} value={to}
              onChange={event => { setTo(event.target.value); setError(''); }} />
          </label>
        </fieldset>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <div className="flex flex-wrap items-center justify-end gap-3">
          {checking && <p role="status" className="text-sm text-muted-foreground">Verificando leituras…</p>}
          <Button type="submit" disabled={checking || !from || !to}>Aplicar intervalo</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
