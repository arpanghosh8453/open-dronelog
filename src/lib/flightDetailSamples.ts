import type { TFunction } from 'i18next';
import type { DetailSample } from '@/types';
import { getFlightDetailPage } from './api';

const SAMPLE_BATCH_SIZE = 2000;
const WIND_DIRECTIONS = new Set(['North', 'NorthEast', 'East', 'SouthEast', 'South', 'SouthWest', 'West', 'NorthWest']);

export async function getDetailSamples(flightId: number, kind: string, signal: AbortSignal): Promise<DetailSample[]> {
  const samples: DetailSample[] = [];
  let total = Infinity;
  while (!signal.aborted && samples.length < total) {
    const page = await getFlightDetailPage(flightId, kind, { offset: samples.length, limit: SAMPLE_BATCH_SIZE, signal });
    if (!page.rows.length) break;
    samples.push(...page.rows);
    total = page.total;
  }
  return samples;
}

export function latestSampleAt(rows: DetailSample[], timeMs: number): DetailSample | undefined {
  let first = 0;
  let end = rows.length;
  while (first < end) {
    const mid = Math.floor((first + end) / 2);
    if (rows[mid].timestampMs <= timeMs) first = mid + 1;
    else end = mid;
  }
  return rows[first - 1];
}

export function windDirectionText(direction: unknown, t: TFunction): string | undefined {
  if (typeof direction === 'string' && WIND_DIRECTIONS.has(direction)) {
    return t(`map.windDirections.${direction}`);
  }
}
