export type CalendarRange = {
  from: string;
  to: string;
  startTime: string;
  endTime: string;
};

export function calendarDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function calendarRange(from: string, to: string, now = new Date()): CalendarRange | null {
  const start = new Date(`${from}T00:00:00`);
  const lastDay = new Date(`${to}T00:00:00`);
  if (calendarDate(start) !== from || calendarDate(lastDay) !== to || from > to || to > calendarDate(now)) {
    return null;
  }
  lastDay.setDate(lastDay.getDate() + 1);
  const end = new Date(Math.min(lastDay.getTime() - 1, now.getTime()));
  return end > start ? { from, to, startTime: start.toISOString(), endTime: end.toISOString() } : null;
}

export function calendarRangeLabel({ from, to }: CalendarRange): string {
  const format = (day: string) => day.split('-').reverse().join('/');
  return from === to ? format(from) : `${format(from)} a ${format(to)}`;
}
