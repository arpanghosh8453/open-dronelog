import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FiX, FiChevronLeft, FiChevronRight, FiRefreshCw } from 'react-icons/fi';
import { openUrl } from '@tauri-apps/plugin-opener';
import { getAdsbSummaryPage, isWebMode } from '@/lib/api';
import { useFlightStore } from '@/stores/flightStore';
import { flightDetailUnit } from '@/lib/flightDetailUnits';
import { formatDistance } from '@/lib/utils';
import type { AdsbSummaryPage } from '@/types';
import './flightDetails.css';

const flightOffset = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}${ms % 1000 ? `.${String(ms % 1000).padStart(3, '0').replace(/0+$/, '')}` : ''}`;
export const detailNumber = (value: unknown, digits = 1, locale?: string) => typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString(locale, { maximumFractionDigits: digits }) : '—';

function formatRange(min: number | null, max: number | null, format: (value: number) => string, unit = '') {
  if (min === null || max === null) return '—';
  const start = format(min);
  const end = format(max);
  return `${start === end ? start : `${start}–${end}`}${unit}`;
}

function aircraftUrl(icao: string, flightStartMs: number | null, firstSeenMs: number) {
  const url = new URL('https://globe.adsbexchange.com/');
  url.searchParams.set('icao', icao.toLowerCase());
  if (flightStartMs !== null) {
    const seen = new Date(flightStartMs + firstSeenMs);
    url.searchParams.set('showTrace', seen.toISOString().slice(0, 10));
    url.searchParams.set('timestamp', String(Math.floor(seen.getTime() / 1000)));
  }
  return url.href;
}

export function AdsbDialog({ flightId, onClose }: { flightId: number; onClose: () => void }) {
  const { t } = useTranslation();
  const prefs = useFlightStore(s => s.unitPrefs);
  const locale = useFlightStore(s => s.locale);
  const number = (value: unknown, digits = 1) => detailNumber(value, digits, locale);
  const altitude = flightDetailUnit('altitude', prefs);
  const altitudeNumber = (value: number) => number(value * altitude.factor);
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [sort, setSort] = useState('time');
  const [offset, setOffset] = useState(0);
  const [draft, setDraft] = useState({ aircraft: '', start: '', end: '' });
  const [filter, setFilter] = useState(draft);
  const [page, setPage] = useState<AdsbSummaryPage>({ total: 0, flightStartMs: null, rows: [] });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const size = 100;
  useEffect(() => {
    const active = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const element = dialog.current;
    return () => { element?.close(); document.body.style.overflow = overflow; active?.focus(); };
  }, []);
  // Keep keyboard traversal inside the dialog, including the scrollable table.
  const trapFocus = (event: React.KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Tab') return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]',
    )).filter(element => element.getClientRects().length > 0);
    const first = controls[0], last = controls[controls.length - 1];
    if (first && last && ((!event.shiftKey && document.activeElement === last)
      || (event.shiftKey && document.activeElement === first))) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };
  useEffect(() => {
    let active = true;
    setLoading(true); setError('');
    getAdsbSummaryPage(flightId, {
      offset,
      limit: size,
      sort,
      aircraft: filter.aircraft.trim().toUpperCase() || undefined,
      startMs: filter.start === '' ? undefined : Math.round(Number(filter.start) * 1000),
      endMs: filter.end === '' ? undefined : Math.round(Number(filter.end) * 1000),
    })
      .then(result => { if (active) setPage(result); })
      .catch(e => { if (active) setError(String(e)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [flightId, offset, filter, retry, sort]);
  return <dialog ref={dialog} className="flight-detail-dialog" aria-labelledby={`${id}-title`} onKeyDown={trapFocus} onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="flight-detail-heading"><h2 id={`${id}-title`}>{t('flightDetails.adsb')}</h2><button type="button" className="detail-icon-button" onClick={onClose} aria-label={t('flightDetails.close')}><FiX aria-hidden="true" /></button></header>
    <form className="detail-filters" onSubmit={event => { event.preventDefault(); setOffset(0); setFilter({ ...draft }); }}>
      <label>{t('flightDetails.icao')}<input value={draft.aircraft} onChange={e => setDraft({ ...draft, aircraft: e.target.value })} maxLength={6} pattern="[0-9a-fA-F]{6}|" placeholder="A1B2C3" /></label>
      <label>{t('flightDetails.fromSeconds')}<input type="number" min="0" step="0.1" value={draft.start} onChange={e => setDraft({ ...draft, start: e.target.value })} /></label>
      <label>{t('flightDetails.toSeconds')}<input type="number" min={draft.start || '0'} step="0.1" value={draft.end} onChange={e => setDraft({ ...draft, end: e.target.value })} /></label>
      <label>{t('flightDetails.adsbSort')}<select value={sort} onChange={e => { setSort(e.target.value); setOffset(0); }}>{['time','-time','distance','-distance'].map(value => <option value={value} key={value}>{t(`flightDetails.sort_${value}`)}</option>)}</select></label>
      <button type="submit" disabled={loading}>{t('flightDetails.apply')}</button>
    </form>
    <div className={loading ? 'detail-status' : 'sr-only'} role="status">{loading ? t('flightDetails.loading') : ''}</div>
    {error ? <div role="alert" className="detail-error"><p>{t('flightDetails.loadError')}</p><p>{error}</p><button onClick={() => setRetry(n => n + 1)}><FiRefreshCw aria-hidden="true" /> {t('flightDetails.retry')}</button></div> : <div className="detail-table-scroll" tabIndex={0} role="region" aria-label={t('flightDetails.adsb')} aria-busy={loading}>
      <table>
        <caption className="sr-only">{t('flightDetails.adsb')}</caption>
        <thead><tr>{['adsbIcao', 'adsbSeen', 'adsbClosest', 'adsbAltitudeAtClosest', 'adsbAltitudeRange', 'adsbHeading', 'warning'].map(key =>
          <th key={key} scope="col">{t(`flightDetails.${key}`)}</th>
        )}</tr></thead>
        <tbody>{page.rows.map(row => {
          const href = aircraftUrl(row.icao, page.flightStartMs, row.firstSeenMs);
          return <tr key={row.icao}>
            <th scope="row"><a href={href} target="_blank" rel="noopener noreferrer" onClick={event => {
              if (isWebMode()) return;
              event.preventDefault();
              void openUrl(href).catch(() => window.open(href, '_blank', 'noopener,noreferrer'));
            }}>{row.icao}</a></th>
            <td>{formatRange(row.firstSeenMs, row.lastSeenMs, flightOffset)}</td>
            <td>{row.closest === null ? '—' : formatDistance(row.closest, prefs.distance, locale)}</td>
            <td>{row.altitudeAtClosest === null ? '—' : `${altitudeNumber(row.altitudeAtClosest)} ${altitude.unit}`}</td>
            <td>{formatRange(row.minAltitude, row.maxAltitude, altitudeNumber, ` ${altitude.unit}`)}</td>
            <td>{formatRange(row.minHeading, row.maxHeading, number, '°')}</td>
            <td>{formatRange(row.minWarning, row.maxWarning, number)}</td>
          </tr>;
        })}</tbody>
      </table>
      {!loading && !page.rows.length && <p className="detail-empty">{t('flightDetails.noObservations')}</p>}
    </div>}
    <footer className="detail-pagination"><span>{page.total ? `${offset + 1}–${Math.min(offset + size, page.total)} / ${page.total.toLocaleString(locale)}` : '0'}</span><div><button disabled={loading || offset === 0} onClick={() => setOffset(n => Math.max(0, n - size))} aria-label={t('flightDetails.previous')}><FiChevronLeft aria-hidden="true" /> {t('flightDetails.previous')}</button><button disabled={loading || offset + size >= page.total} onClick={() => setOffset(n => n + size)} aria-label={t('flightDetails.next')}>{t('flightDetails.next')} <FiChevronRight aria-hidden="true" /></button></div></footer>
  </dialog>;
}
