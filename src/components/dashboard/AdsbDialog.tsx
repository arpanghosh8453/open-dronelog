import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FiX, FiChevronLeft, FiChevronRight, FiRefreshCw } from 'react-icons/fi';
import { getFlightDetailPage } from '@/lib/api';
import { useFlightStore } from '@/stores/flightStore';
import { flightDetailUnit } from '@/lib/flightDetailUnits';
import type { DetailPage } from '@/types';
import './flightDetails.css';

export const flightOffset = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}${ms % 1000 ? `.${String(ms % 1000).padStart(3, '0').replace(/0+$/, '')}` : ''}`;
export const detailNumber = (value: unknown, digits = 1, locale?: string) => typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString(locale, { maximumFractionDigits: digits }) : '—';

export function AdsbDialog({ flightId, onClose }: { flightId: number; onClose: () => void }) {
  const { t } = useTranslation();
  const prefs = useFlightStore(s => s.unitPrefs);
  const locale = useFlightStore(s => s.locale);
  const number = (value: unknown, digits = 1) => detailNumber(value, digits, locale);
  const display = (value: unknown, field: string) => { const u = flightDetailUnit(field, prefs); return typeof value === 'number' ? `${number(value * u.factor + u.offset)} ${u.unit}` : '—'; };
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [sort, setSort] = useState('time');
  const [offset, setOffset] = useState(0);
  const [draft, setDraft] = useState({ aircraft: '', start: '', end: '' });
  const [filter, setFilter] = useState(draft);
  const [page, setPage] = useState<DetailPage>({ total: 0, rows: [] });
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
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]',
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
    getFlightDetailPage(flightId, 'adsb', { offset, limit: size, sort, aircraft: filter.aircraft.trim().toUpperCase() || undefined, startMs: filter.start === '' ? undefined : Number(filter.start) * 1000, endMs: filter.end === '' ? undefined : Number(filter.end) * 1000 })
      .then(result => { if (active) setPage(result); })
      .catch(e => { if (active) setError(String(e)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [flightId, offset, filter, retry, sort]);
  return <dialog ref={dialog} className="flight-detail-dialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} onKeyDown={trapFocus} onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="flight-detail-heading"><h2 id={`${id}-title`}>{t('flightDetails.adsb')}</h2><button type="button" className="detail-icon-button" onClick={onClose} aria-label={t('flightDetails.close')}><FiX aria-hidden="true" /></button></header>
    <p id={`${id}-description`} className="detail-description">{t('flightDetails.adsbDescription')}</p>
    <form className="detail-filters" onSubmit={event => { event.preventDefault(); setOffset(0); setFilter({ ...draft }); }}>
      <label>{t('flightDetails.icao')}<input value={draft.aircraft} onChange={e => setDraft({ ...draft, aircraft: e.target.value })} maxLength={6} pattern="[0-9a-fA-F]{6}|" placeholder="A1B2C3" /></label>
      <label>{t('flightDetails.fromSeconds')}<input type="number" min="0" step="0.1" value={draft.start} onChange={e => setDraft({ ...draft, start: e.target.value })} /></label>
      <label>{t('flightDetails.toSeconds')}<input type="number" min={draft.start || '0'} step="0.1" value={draft.end} onChange={e => setDraft({ ...draft, end: e.target.value })} /></label>
      <label>{t('flightDetails.sort')}<select value={sort} onChange={e => { setSort(e.target.value); setOffset(0); }}>{['time','-time','distance','-distance'].map(value => <option value={value} key={value}>{t(`flightDetails.sort_${value}`)}</option>)}</select></label>
      <button type="submit" disabled={loading}>{t('flightDetails.apply')}</button>
    </form>
    <div className="detail-status" aria-live="polite">{loading ? t('flightDetails.loading') : `${t('flightDetails.observationCount', { count: page.total })} · ${t('flightDetails.aircraftCount', { count: page.distinctAircraft ?? 0 })}`}</div>
    {error ? <div role="alert" className="detail-error"><p>{t('flightDetails.loadError')}</p><p>{error}</p><button onClick={() => setRetry(n => n + 1)}><FiRefreshCw aria-hidden="true" /> {t('flightDetails.retry')}</button></div> : <div className="detail-table-scroll" tabIndex={0} role="region" aria-label={t('flightDetails.adsb')} aria-busy={loading}>
      <table><caption className="sr-only">{t('flightDetails.adsbDescription')}</caption><thead><tr>{['time', 'icao', 'latitude', 'longitude', 'relativeAltitude', 'absoluteAltitude', 'distance', 'heading', 'speed', 'warning'].map(key => <th key={key} scope="col">{t(`flightDetails.${key}`, {unit:flightDetailUnit(key,prefs).unit})}</th>)}</tr></thead>
        <tbody>{page.rows.map((row, i) => <tr key={`${row.timestampMs}-${row.value.icao}-${offset + i}`}>
          <td>{flightOffset(row.timestampMs)}</td><td>{row.value.icao}</td><td>{number(row.value.latitude, 6)}</td><td>{number(row.value.longitude, 6)}</td><td>{display(row.value.relativeAltitude, 'relativeAltitude')}</td><td>{row.value.altitude == null ? '—' : `${display(row.value.altitude, 'altitude')} (${['Ellipsoid','SeaLevel'].includes(row.value.altitudeType) ? t(`flightDetails.reference${row.value.altitudeType}`) : t('flightDetails.unknown')})`}</td><td>{display(row.value.distance, 'distance')}</td><td>{number(row.value.heading)}°</td><td>{row.value.speed == null ? '—' : display(row.value.speed, 'speed')}</td><td>{row.value.warningLevel ?? '—'}</td>
        </tr>)}</tbody></table>
      {!loading && !page.rows.length && <p className="detail-empty">{t('flightDetails.noObservations')}</p>}
    </div>}
    <footer className="detail-pagination"><span>{page.total ? `${offset + 1}–${Math.min(offset + size, page.total)} / ${page.total.toLocaleString(locale)}` : '0'}</span><div><button disabled={loading || offset === 0} onClick={() => setOffset(n => Math.max(0, n - size))} aria-label={t('flightDetails.previous')}><FiChevronLeft aria-hidden="true" /> {t('flightDetails.previous')}</button><button disabled={loading || offset + size >= page.total} onClick={() => setOffset(n => n + size)} aria-label={t('flightDetails.next')}>{t('flightDetails.next')} <FiChevronRight aria-hidden="true" /></button></div></footer>
  </dialog>;
}
