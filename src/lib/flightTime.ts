import lookupTimeZone from '@photostructure/tz-lookup';
import type { Flight } from '@/types';
import { formatDateTime } from './utils';

export function formatFlightDateTime(
  { startTime, homeLat, homeLon }: Pick<Flight, 'startTime' | 'homeLat' | 'homeLon'>,
  dateFormat: string,
  language: string,
  hour12: boolean,
): string {
  const hasLocation = homeLat != null && homeLon != null
    && Math.abs(homeLat) <= 90 && Math.abs(homeLon) <= 180
    && (homeLat !== 0 || homeLon !== 0);
  const timeZone = hasLocation ? lookupTimeZone(homeLat, homeLon) : undefined;
  return formatDateTime(startTime, dateFormat, language, hour12, timeZone);
}
