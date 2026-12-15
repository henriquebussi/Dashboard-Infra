import { useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { calendarDate, calendarRange, calendarRangeLabel, type CalendarRange } from '@/lib/calendarRange';

type Props = {
  compact?: boolean;
  range?: CalendarRange;
  onApply: (range: CalendarRange) => void;
};

export function PeriodCalendar({ compact, range, onApply }: Props) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState('');
  const today = calendarDate(new Date());

  function changeOpen(next: boolean) {
    setError('');
    if (next) {
      setFrom(range?.from ?? '');
      setTo(range?.to ?? '');
    }
    setOpen(next);
  }

  function apply() {
    const selection = calendarRange(from, to);
    if (!selection) {
      setError('Escolha datas válidas, em ordem e até hoje.');
      return;
    }
    onApply(selection);
    changeOpen(false);
  }

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild>
      <Button type="button" variant="outline" className={compact ? 'h-10 w-10 shrink-0 bg-card px-0 max-[359px]:w-9 sm:w-auto sm:px-3' : 'h-10 bg-card'} data-testid="button-period-custom"
        aria-label={range ? `Período personalizado, ${calendarRangeLabel(range)}` : 'Período personalizado'}>
        <CalendarDays aria-hidden="true" />
        <span className={compact ? 'hidden sm:inline' : undefined}>{range ? calendarRangeLabel(range) : 'Personalizado'}</span>
      </Button>
    </DialogTrigger>
    <DialogContent className="max-w-md">
      <DialogTitle className="pr-9">Período personalizado</DialogTitle>
      <DialogDescription>
        Escolha as datas no fuso horário do seu dispositivo. Se não houver amostras, o painel indica a ausência de dados para o intervalo.
      </DialogDescription>
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); apply(); }}>
        <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2">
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
          <Button type="submit" disabled={!from || !to}>Aplicar intervalo</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
