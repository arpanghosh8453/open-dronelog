import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FiArrowUpRight } from 'react-icons/fi';
import { getEquipmentUsage, setEquipmentName, type EquipmentUsage } from '@/lib/api';
import { formatDateDisplay, formatDistance, formatDuration, normalizeSerial } from '@/lib/utils';
import { useFlightStore } from '@/stores/flightStore';
import { Select } from '@/components/ui/Select';
import type { FlightDataResponse } from '@/types';

const PAGE_SIZE = 10;

interface EquipmentDetailsProps {
  data: FlightDataResponse;
  onOpenFlight: (id: number) => void;
}

export function EquipmentDetails({ data, onOpenFlight }: EquipmentDetailsProps) {
  const { t } = useTranslation();
  const serialId = useId();
  const details = data.details!;
  const serials = [...new Set(Object.values(details.serials).filter((serial): serial is string => !!serial?.trim()))];
  const [serial, setSerial] = useState(serials[0] ?? '');
  const [names, setNames] = useState(details.equipmentNames ?? {});
  const [name, setName] = useState('');
  const payload = Object.entries(details.serials).some(([key, value]) => value === serial && !['aircraft', 'battery1', 'battery2'].includes(key));
  const [offset, setOffset] = useState(0);
  const [request, setRequest] = useState<{ serial: string; offset: number; usage: EquipmentUsage | null }>();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [retry, setRetry] = useState(0);
  const locale = useFlightStore(s => s.locale);
  const dateLocale = useFlightStore(s => s.dateLocale);
  const appLanguage = useFlightStore(s => s.appLanguage);
  const timeFormat = useFlightStore(s => s.timeFormat);
  const distanceUnit = useFlightStore(s => s.unitPrefs.distance);
  const getDisplaySerial = useFlightStore(s => s.getDisplaySerial);
  const clock = new Intl.DateTimeFormat(appLanguage, { hour: '2-digit', minute: '2-digit', hour12: timeFormat !== '24h' });
  const result = request?.serial === serial && request.offset === offset ? request : undefined;
  const usage = result?.usage;
  const loading = !result;
  const equipmentKeys = Array.from(new Set([...Object.keys(details.serials), ...Object.keys(details.firmware)]))
    .filter(key => details.serials[key] || details.firmware[key]);

  useEffect(() => {
    setName(names[normalizeSerial(serial)] ?? '');
    setSaveError(false);
  }, [serial, names]);

  useEffect(() => {
    if (!serial) return;
    let active = true;
    getEquipmentUsage(serial, offset, PAGE_SIZE)
      .then(usage => { if (active) setRequest({ serial, offset, usage }); })
      .catch(() => { if (active) setRequest({ serial, offset, usage: null }); });
    return () => { active = false; };
  }, [serial, offset, retry]);

  const save = async () => {
    setSaving(true);
    setSaveError(false);
    try {
      await setEquipmentName(serial, 'payload', name);
      setNames(previous => ({ ...previous, [normalizeSerial(serial)]: name.trim() }));
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="detail-table-scroll" tabIndex={0} role="region" aria-label={t('flightDetails.equipment')}>
        <table>
          <caption>{t('flightDetails.equipment')}</caption>
          <thead>
            <tr>{['component', 'serial', 'firmware'].map(key => <th scope="col" key={key}>{t(`flightDetails.${key}`)}</th>)}</tr>
          </thead>
          <tbody>
            {equipmentKeys.map(key => (
              <tr key={key}>
                <th scope="row">{t(`flightDetails.component_${key}`, { defaultValue: key })}</th>
                <td>{details.serials[key] ? getDisplaySerial(details.serials[key]!) : '—'}</td>
                <td>{details.firmware[key] ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {serials.length > 0 && (
        <>
          <form className="detail-filters detail-equipment-filters" onSubmit={event => { event.preventDefault(); void save(); }}>
            <div className="detail-field">
              <label htmlFor={serialId}>{t('flightDetails.serial')}</label>
              <Select
                id={serialId}
                value={serial}
                disabled={saving}
                options={serials.map(value => ({ value, label: getDisplaySerial(value) }))}
                onChange={value => { setSerial(value); setOffset(0); }}
              />
            </div>
            {payload && (
              <>
                <label>
                  {t('flightDetails.friendlyName')}
                  <input maxLength={100} value={name} disabled={saving} onChange={event => setName(event.target.value)} />
                </label>
                <button disabled={saving} type="submit">{t('flightDetails.saveName')}</button>
              </>
            )}
          </form>
          {saveError && <p role="alert" className="detail-error">{t('flightDetails.saveError')}</p>}
          {loading ? <p className="detail-status" role="status">{t('flightDetails.loading')}</p> : result.usage === null ? (
            <div role="alert" className="detail-error">
              {t('flightDetails.loadError')}{' '}
              <button type="button" onClick={() => { setRequest(undefined); setRetry(n => n + 1); }}>{t('flightDetails.retry')}</button>
            </div>
          ) : usage && (
            <>
              <p className="detail-description" role="status">
                {t('flightDetails.equipmentUsage', { count: usage.total, minutes: (usage.durationSecs / 60).toLocaleString(locale, { maximumFractionDigits: 1 }) })}
              </p>
              {usage.rows.length === 0 ? <p className="detail-empty">{t('flightDetails.noEquipmentFlights')}</p> : (
                <div className="detail-table-scroll detail-usage" tabIndex={0} role="region" aria-label={t('flightDetails.usageHistory')}>
                  <table>
                    <caption>{t('flightDetails.usageHistory')}</caption>
                    <thead>
                      <tr>
                        <th scope="col">{t('flightList.flightName')}</th>
                        <th scope="col">{t('flightDetails.model')}</th>
                        <th scope="col">{t('flightDetails.date')}</th>
                        <th scope="col">{t('dashboard.messagesColTime')}</th>
                        <th scope="col" className="detail-usage-metric">{t('flightList.duration')}</th>
                        <th scope="col" className="detail-usage-metric">{t('flightList.distance')}</th>
                        <th scope="col">{t('flightList.tags')}</th>
                        <th scope="col" className="detail-usage-action"><span className="sr-only">{t('chat.openFlight')}</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.rows.map(flight => {
                        const date = flight.startTime ? new Date(flight.startTime) : null;
                        const hasDate = date !== null && Number.isFinite(date.getTime());
                        const openFlight = t('flightDetails.openFlight', { name: flight.name });
                        return (
                          <tr key={flight.id} aria-current={flight.id === data.flight.id ? 'true' : undefined}>
                            <th scope="row" className="detail-usage-name">{flight.name}</th>
                            <td>{flight.droneModel ?? '—'}</td>
                            <td>{hasDate ? <time dateTime={date.toISOString()}>{formatDateDisplay(date, dateLocale, appLanguage)}</time> : '—'}</td>
                            <td>{hasDate ? <time dateTime={date.toISOString()}>{clock.format(date)}</time> : '—'}</td>
                            <td className="detail-usage-metric">{flight.durationSecs == null ? '—' : formatDuration(flight.durationSecs)}</td>
                            <td className="detail-usage-metric">{flight.totalDistance == null ? '—' : formatDistance(flight.totalDistance, distanceUnit, locale)}</td>
                            <td>
                              {flight.tags?.length ? (
                                <ul className="detail-capsules">
                                  {flight.tags.map(tag => <li key={tag.tag} className="detail-capsule detail-flight-tag" data-type={tag.tagType}>{tag.tag}</li>)}
                                </ul>
                              ) : '—'}
                            </td>
                            <td className="detail-usage-action">
                              <button type="button" aria-label={openFlight} title={openFlight} onClick={() => onOpenFlight(flight.id)}>
                                <FiArrowUpRight aria-hidden="true" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {usage.total > PAGE_SIZE && (
                <div className="detail-pagination">
                  <span aria-live="polite">{offset + 1}–{Math.min(offset + PAGE_SIZE, usage.total)} / {usage.total.toLocaleString(locale)}</span>
                  <div>
                    <button type="button" disabled={offset === 0} onClick={() => setOffset(n => Math.max(0, n - PAGE_SIZE))}>{t('flightDetails.previous')}</button>
                    <button type="button" disabled={offset + PAGE_SIZE >= usage.total} onClick={() => setOffset(n => n + PAGE_SIZE)}>{t('flightDetails.next')}</button>
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
