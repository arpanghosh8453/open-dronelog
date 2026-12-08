// Replaces src/lib/api.ts in the viewer build (see vite.config.ts).
import type { DetailPage, FlightDataResponse } from '@/types';
import type * as upstream from '../src/lib/api';

export * from '../src/lib/api';

let parsedFlight: FlightDataResponse | null = null;

export async function parseLog(file: File): Promise<FlightDataResponse> {
  const body = new FormData();
  body.append('file', file);
  const response = await fetch('/api/parse', { method: 'POST', body });
  if (!response.ok) {
    throw new Error((await response.text()) || `Upload failed (HTTP ${response.status})`);
  }
  parsedFlight = await response.json();
  return parsedFlight!;
}

export async function getFlightData(_flightId: number, _maxPoints?: number, _signal?: AbortSignal): Promise<FlightDataResponse> {
  if (!parsedFlight) throw new Error('No flight loaded');
  return parsedFlight;
}

export async function getBatteryPairs(): Promise<string[]> {
  return [];
}

export async function getFlightDetailPage(
  _flightId: number,
  kind: string,
  options: { slot?: number; offset?: number; limit?: number } = {},
): Promise<DetailPage> {
  const samples = parsedFlight?.details?.samples ?? [];
  const rows = samples.filter(sample => sample.kind === kind && (options.slot === undefined || sample.slot === options.slot));
  const offset = options.offset ?? 0;
  return { total: rows.length, rows: rows.slice(offset, offset + (options.limit ?? 500)) };
}

// Fails tsc if upstream renames or changes these.
({ getFlightData, getFlightDetailPage, getBatteryPairs }) satisfies Partial<typeof upstream>;
