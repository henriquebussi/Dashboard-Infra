import type { CalendarRange } from '@/lib/calendarRange';
import type { Bucket } from '@/lib/api';
import { generateHourlySeries, groupDemoSamples, type Metric, type Period } from './mock-data';

export function getTimedMetricHistory(metric: Metric, range?: CalendarRange, bucket?: Bucket) {
  if (metric.available === false || !metric.isLive) return [];
  const start = range ? Date.parse(range.startTime) : -Infinity;
  const end = range ? Date.parse(range.endTime) : Infinity;
  const histories = metric.resourceHistoryOnly ? metric.resources : [{ ...metric, name: metric.label }];
  return histories.flatMap(({ name, series, timestamps }) => {
    if (!series?.length || timestamps?.length !== series.length) return [];
    const points = new Map<number, number>();
    timestamps.forEach((timestamp, index) => {
      const time = Date.parse(timestamp);
      if (Number.isFinite(time) && time >= start && time <= end && Number.isFinite(series[index])) {
        points.set(time, series[index]);
      }
    });
    if (!points.size) return [];
    if (metric.source !== 'demo' || !bucket || bucket === 'auto') return [{ name, points }];
    const ordered = [...points].sort(([a], [b]) => a - b);
    const samples = groupDemoSamples(ordered.map(([time]) => time), ordered.map(([, value]) => value), bucket);
    return [{ name, points: new Map(samples.map(sample => [sample.time, sample.value])) }];
  });
}

export function getMetricHistory(metric: Metric, period: Period, multiplier: number, range?: CalendarRange, bucket?: Bucket) {
  const timed = getTimedMetricHistory(metric, range, bucket);
  if (timed.length) {
    const timestamps = [...new Set(timed.flatMap(line => [...line.points.keys()]))].sort((a, b) => a - b);
    return {
      timestamps,
      labels: timestamps.map(time => new Date(time).toISOString()),
      series: timed.map(({ name, points }) => ({ name, unit: metric.unit, values: timestamps.map(time => points.get(time) ?? null) })),
    };
  }
  if (metric.available === false || !metric.series.length || metric.resourceHistoryOnly) return null;
  if (!metric.isLive || (metric.source === 'demo' && !metric.timestamps?.length)) {
    const { labels, values } = generateHourlySeries(period, metric.series.map(value => value * multiplier), range, bucket);
    return { labels, series: [{ name: metric.label, unit: metric.unit, values }] };
  }
  if (range || metric.timestamps?.length) return null;
  return {
    labels: metric.series.map((_, index) => String(index + 1)),
    series: [{ name: metric.label, unit: metric.unit, values: metric.series }],
  };
}
