import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getEquipmentUsage, setEquipmentName, type EquipmentUsage } from '@/lib/api';
import { useFlightStore } from '@/stores/flightStore';
import type { FlightDataResponse } from '@/types';

export function EquipmentDetails({ data }: { data: FlightDataResponse }) {
  const { t } = useTranslation();
  const details = data.details!;
  const serials = [...new Set(Object.values(details.serials).filter((s): s is string => !!s))];
  const [serial, setSerial] = useState(serials[0] ?? '');
  const [names, setNames] = useState(details.equipmentNames ?? {});
  const [name, setName] = useState('');
  const payload = Object.entries(details.serials).some(([key, value]) => value === serial && !['aircraft', 'battery1', 'battery2'].includes(key));
  const [offset, setOffset] = useState(0);
  const [usage, setUsage] = useState<EquipmentUsage>({ total: 0, durationSecs: 0, rows: [] });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const locale = useFlightStore(s => s.locale);
  const getDisplaySerial = useFlightStore(s => s.getDisplaySerial);
  useEffect(() => { setName(names[serial.trim().toUpperCase()] ?? ''); }, [serial, names]);
  useEffect(() => {
    if (!serial) return;
    let active = true;
    setLoading(true); setError('');
    getEquipmentUsage(serial, offset).then(result => { if (active) setUsage(result); })
      .catch(() => { if (active) setError(t('flightDetails.loadError')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [serial, offset, retry, t]);
  const save = async () => {
    setSaving(true); setError('');
    try { await setEquipmentName(serial, 'payload', name); setNames(previous => ({ ...previous, [serial.trim().toUpperCase()]: name.trim() })); }
    catch { setError(t('flightDetails.saveError')); }
    finally { setSaving(false); }
  };
  return <>
    <div className="detail-table-scroll" tabIndex={0} role="region" aria-label={t('flightDetails.equipment')}><table><caption>{t('flightDetails.equipment')}</caption><thead><tr>{['component', 'serial', 'firmware'].map(key => <th scope="col" key={key}>{t(`flightDetails.${key}`)}</th>)}</tr></thead><tbody>{Array.from(new Set([...Object.keys(details.serials), ...Object.keys(details.firmware)])).filter(key => details.serials[key] || details.firmware[key]).map(key => <tr key={key}><th scope="row">{t(`flightDetails.component_${key}`, { defaultValue: key })}</th><td>{details.serials[key] ? getDisplaySerial(details.serials[key]!) : '—'}</td><td>{details.firmware[key] ?? '—'}</td></tr>)}</tbody></table></div>
    {!!serials.length && <>
      <form className="detail-filters" onSubmit={event => { event.preventDefault(); void save(); }}><label>{t('flightDetails.serial')}<select value={serial} onChange={event => { setSerial(event.target.value); setOffset(0); }}>{serials.map(s => <option key={s} value={s}>{getDisplaySerial(s)}</option>)}</select></label>{payload && <><label>{t('flightDetails.friendlyName')}<input maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label><button disabled={saving} type="submit">{t('flightDetails.saveName')}</button></>}</form>
      {error && <div role="alert" className="detail-error">{error} <button onClick={() => setRetry(n => n + 1)}>{t('flightDetails.retry')}</button></div>}
      <p className="detail-description" role="status">{loading ? t('flightDetails.loading') : t('flightDetails.equipmentUsage', { count: usage.total, minutes: (usage.durationSecs / 60).toLocaleString(locale, { maximumFractionDigits: 1 }) })}</p>
      <div className="detail-table-scroll" tabIndex={0} role="region" aria-label={t('flightDetails.usageHistory')} aria-busy={loading}><table><caption>{t('flightDetails.usageHistory')}</caption><thead><tr><th scope="col">{t('flightDetails.flight')}</th><th scope="col">{t('flightDetails.date')}</th></tr></thead><tbody>{usage.rows.map(f => <tr key={f.id}><td><button onClick={() => { void useFlightStore.getState().selectFlight(f.id); }}>{f.name}</button></td><td>{f.startTime ? new Date(f.startTime).toLocaleString(locale) : '—'}</td></tr>)}</tbody></table></div>
      <div className="detail-pagination"><span>{usage.total ? `${offset + 1}–${Math.min(offset + 50, usage.total)} / ${usage.total.toLocaleString(locale)}` : '0'}</span><div><button disabled={loading || offset === 0} onClick={() => setOffset(n => Math.max(0, n - 50))}>{t('flightDetails.previous')}</button><button disabled={loading || offset + 50 >= usage.total} onClick={() => setOffset(n => n + 50)}>{t('flightDetails.next')}</button></div></div>
    </>}
  </>;
}
