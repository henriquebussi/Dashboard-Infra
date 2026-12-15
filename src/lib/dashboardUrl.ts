import { calendarRange, type CalendarRange } from './calendarRange';
import type { Environment, Period } from '@/features/dashboard/mock-data';

const environments: Record<string, Environment> = { PROD: 'Produção', STAGING: 'Homologação', DEV: 'Desenvolvimento' };
const periods: readonly string[] = ['1h', '24h', '7d', '30d'];

export function readDashboardUrl(params: URLSearchParams, tabs: readonly { id: string }[], now = new Date()) {
  const tab = params.get('aba');
  const period = params.get('periodo');
  const env = params.get('env');
  const from = params.get('de');
  const to = params.get('ate');
  const startTime = params.get('inicio');
  const endTime = params.get('fim');
  let range: CalendarRange | undefined;

  if (period === 'custom' && from && to) {
    const utcDay = /^\d{4}-\d{2}-\d{2}$/;
    if (utcDay.test(from) && utcDay.test(to) && from <= to) {
      if (!startTime && !endTime) {
        range = calendarRange(from, to, now) ?? undefined;
      } else if (startTime && endTime) {
        const start = Date.parse(startTime);
        const end = Date.parse(endTime);
        const day = 86_400_000;
        if (Number.isFinite(start) && Number.isFinite(end) && start < end && end <= now.getTime()
          && new Date(start).toISOString() === startTime && new Date(end).toISOString() === endTime
          && Math.abs(start - Date.parse(from)) < day && end >= Date.parse(to) - day
          && end < Date.parse(to) + 2 * day
          && new Date(Date.parse(from)).toISOString().startsWith(from)
          && new Date(Date.parse(to)).toISOString().startsWith(to)) {
          range = { from, to, startTime, endTime };
        }
      }
    }
  }

  return {
    activeSection: tab && tabs.some(section => section.id === tab) ? tab : 'overview',
    environment: env && Object.hasOwn(environments, env) ? environments[env] : 'Produção' as const,
    period: period && periods.includes(period) ? period as Period : '24h' as const,
    range,
  };
}

export function setDashboardPeriod(params: URLSearchParams, period: Period | CalendarRange) {
  for (const key of ['de', 'ate', 'inicio', 'fim']) params.delete(key);
  params.set('periodo', typeof period === 'string' ? period : 'custom');
  if (typeof period !== 'string') {
    params.set('de', period.from);
    params.set('ate', period.to);
    params.set('inicio', period.startTime);
    params.set('fim', period.endTime);
  }
}
