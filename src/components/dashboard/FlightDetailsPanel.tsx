import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ReactECharts from 'echarts-for-react';
import { FiChevronDown, FiRadio } from 'react-icons/fi';
import { getFlightDetailPage } from '@/lib/api';
import { flightDetailUnit } from '@/lib/flightDetailUnits';
import { EquipmentDetails } from './EquipmentDetails';
import { chartFontFamily, chartSeriesColors, getChartTheme } from '@/lib/chartTheme';
import { useFlightStore } from '@/stores/flightStore';
import type { DetailPage, FlightDataResponse } from '@/types';
import { AdsbDialog, detailNumber, flightOffset } from './AdsbDialog';
import './flightDetails.css';

const fields: Record<string, [string, string, number][]> = {
  battery: [['voltage', 'voltage', 1], ['chargeLevel', 'charge', 1], ['current', 'current', 1], ['temperature', 'temperature', 1], ['fullCapacity', 'fullCapacity', 1], ['currentCapacity', 'remainingCapacity', 1], ['remainingEnergy', 'energy', 1], ['cellVoltages', 'cells', 1]],
  rtk: [['stdLatitude', 'latitudePrecision', 1000], ['stdLongitude', 'longitudePrecision', 1000], ['stdAltitude', 'altitudePrecision', 1000], ['satellites', 'satellites', 1], ['altitude', 'rtkAltitude', 1], ['solution', 'solution', 1]],
  environment: [['windSpeed', 'windSpeed', 1], ['windDirection', 'windDirection', 1], ['lowWarning', 'lowThreshold', 1], ['seriousLowWarning', 'criticalThreshold', 1], ['usefulTime', 'flightTimeLeft', 1], ['goHomeTime', 'rthTime', 1], ['landTime', 'landingTime', 1], ['goHomeBattery', 'rthCharge', 1], ['landBattery', 'landingCharge', 1]],
  vision: [['frontDistance', 'frontDistance', 1], ['backDistance', 'backDistance', 1], ['leftDistance', 'leftDistance', 1], ['rightDistance', 'rightDistance', 1], ['topDistance', 'topDistance', 1], ['bottomDistance', 'bottomDistance', 1]],
  control: [['appAileron', 'appAileron', 1], ['appElevator', 'appElevator', 1], ...['appThrottle','appRudder','rcAileron','rcElevator','rcThrottle','rcRudder'].map(key => [key,key,1] as [string,string,number])],
};

export function FlightDetailsPanel({ data }: { data: FlightDataResponse }) {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [adsb, setAdsb] = useState(false);
  const [kind, setKind] = useState('battery');
  const [slot, setSlot] = useState(1);
  const [field, setField] = useState('voltage');
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState<DetailPage>({ total: 0, rows: [] });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [table, setTable] = useState(false);
  const prefs = useFlightStore(s => s.unitPrefs);
  const locale = useFlightStore(s => s.locale);
  const themeMode = useFlightStore(s => s.themeMode);
  const getDisplaySerial = useFlightStore(s => s.getDisplaySerial);
  const details = data.details;
  const cache = useRef(new Map<string, DetailPage>());
  const mapSyncEnabled = useFlightStore(s => s.mapSyncEnabled);
  const replayProgress = useFlightStore(s => s.mapReplayProgress);
  const replayTime = (data.telemetry.time[Math.round(replayProgress * Math.max(0, data.telemetry.time.length - 1))] ?? 0) * 1000;
  const [rtkSample, setRtkSample] = useState<{timestampMs:number;value:Record<string,unknown>} | null>(null);
  const replayBucket = Math.floor(replayTime / 1000);
  useEffect(() => {
    if (!open || kind !== 'rtk' || !mapSyncEnabled) { setRtkSample(null); return; }
    let active = true;
    const timer = window.setTimeout(() => {
      getFlightDetailPage(data.flight.id, 'rtk', {endMs: replayTime, limit: 1, sort: '-time'})
        .then(result => { if (active) setRtkSample(result.rows[0] ?? null); })
        .catch(() => { if (active) setRtkSample(null); });
    }, 100);
    return () => { active = false; window.clearTimeout(timer); };
  }, [open, kind, mapSyncEnabled, data.flight.id, replayBucket]);
  const size = 1000;
  useEffect(() => { setOpen(false); setAdsb(false); setOffset(0); setPage({ total: 0, rows: [] }); setKind('battery'); setField('voltage'); setSlot(1); }, [data.flight.id]);
  useEffect(() => {
    if (!open || kind === 'equipment') return;
    const key = `${data.flight.id}/${kind}/${slot}/${offset}`;
    const cached = cache.current.get(key);
    if (cached) { setPage(cached); setLoading(false); setError(''); return; }
    let active = true; setLoading(true); setError('');
    getFlightDetailPage(data.flight.id, kind, { slot: kind === 'battery' && slot > 0 ? slot : undefined, offset, limit: size })
      .then(value => { if (active) { setPage(value); cache.current.set(key, value); if (cache.current.size > 10) cache.current.delete(cache.current.keys().next().value!); } })
      .catch(e => { if (active) setError(String(e)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [open, data.flight.id, kind, slot, offset, retry]);
  const definition = fields[kind]?.find(f => f[0] === field);
  const unit = flightDetailUnit(field, prefs);
  const factor = unit.factor;
  const label = definition ? t(`flightDetails.${definition[1]}`, {unit:unit.unit}) : '';
  const option = useMemo(() => {
    const theme = getChartTheme(themeMode === 'light' || (themeMode === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches));
    const cells = field === 'cellVoltages';
    const packs = kind === 'battery' ? [...new Set(page.rows.map(row => row.slot))] : [null];
    const specs = packs.flatMap(pack => Array.from({length: cells ? Math.max(0, ...page.rows.filter(row=>pack==null||row.slot===pack).map(row=>(row.value.cellVoltages as number[]|undefined)?.length??0)) : 1}, (_,index)=>({pack,index})));
    const markers = kind === 'rtk' ? (data.messages ?? []).filter(m=>m.source === 'RTKDifference').map(m=>({xAxis:m.timestampMs/1000,name:m.message})) : [];
    if (mapSyncEnabled) markers.push({xAxis:replayTime/1000,name:t('flightDetails.time')});
    return { animation: false, textStyle: { fontFamily: chartFontFamily, color: theme.text }, aria: { enabled: true }, tooltip: { trigger: 'axis', confine: true, valueFormatter: (v: unknown) => field === 'solution' && typeof v === 'number' ? t(`flightDetails.solution${['None','Float','Fixed','Single','Other'][v] ?? 'Other'}`) : detailNumber(v, 3, locale) }, grid: { left: 60, right: 24, top: 26, bottom: 45 }, legend: { show: cells || packs.length > 1, textStyle: { color: theme.label } }, xAxis: { type: 'value', name: t('flightDetails.seconds'), axisLabel: { color: theme.label }, splitLine: { lineStyle: { color: theme.grid } } }, yAxis: { type: 'value', name: field === 'solution' ? '' : label.match(/\(([^)]+)\)$/)?.[1] ?? '', minInterval: field === 'solution' ? 1 : undefined, axisLabel: { color: theme.label, formatter: field === 'solution' ? (v: number) => ['None', 'Float', 'Fixed', 'Single', 'Other'].map(s=>t(`flightDetails.solution${s}`))[v] ?? '' : undefined }, splitLine: { lineStyle: { color: theme.grid } } }, series: specs.map(({pack,index}, seriesIndex) => ({ name: `${pack == null ? '' : `${t('flightDetails.pack', {slot:pack})} · `}${cells ? `${t('flightDetails.cell')} ${index + 1}` : label}`, markLine: seriesIndex === 0 ? {silent:true,symbol:'none',label:{show:false},data:markers} : undefined, type: 'line', step: field === 'solution' ? 'end' : false, showSymbol: false, connectNulls: false, lineStyle: { width: 1.5, color: chartSeriesColors[seriesIndex % chartSeriesColors.length] }, data: page.rows.filter(row=>pack == null || row.slot === pack).flatMap((row, i) => {
      const raw = kind === 'rtk' && field.startsWith('std') && row.value.solution === 'None' ? null : cells ? row.value.cellVoltages?.[index] : row.value[field];
      const val = field === 'solution' ? (({ None: 0, Float: 1, Fixed: 2, Single: 3 } as Record<string, number>)[String(raw)] ?? (raw == null ? null : 4)) : typeof raw === 'number' ? raw * factor + unit.offset : null;
      const point = [row.timestampMs / 1000, val];
      return kind === 'rtk' && i > 0 && row.timestampMs - page.rows[i - 1].timestampMs > 2500 ? [[row.timestampMs / 1000 - 0.001, null], point] : [point];
    }) })) };
  }, [page, field, kind, label, factor, unit.offset, t, themeMode, locale, data.messages, mapSyncEnabled, replayTime]);
  if (!details?.parserVersion && !details?.capabilities.length) return null;
  const available = ['battery', 'rtk', 'environment', 'vision', 'control'].filter(k => details.capabilities.includes(k));
  return <section className="flight-detail-panel" aria-label={t('flightDetails.title')}>
    <div className="flight-detail-toolbar"><button type="button" aria-expanded={open} aria-controls={`${id}-body`} onClick={() => setOpen(v => !v)}><FiChevronDown aria-hidden="true" style={{ transform: open ? 'rotate(180deg)' : undefined }} />{t('flightDetails.title')}<span className="detail-description">{available.map(k => t(`flightDetails.${k}`)).join(' · ')}</span></button>{details.capabilities.includes('adsb') && <button type="button" onClick={() => setAdsb(true)}><FiRadio aria-hidden="true" />{t('flightDetails.adsb')}</button>}</div>
    {open && <div id={`${id}-body`} className="flight-detail-body">
      <div className="detail-filters"><label>{t('flightDetails.category')}<select value={kind} onChange={e => { setKind(e.target.value); setField(fields[e.target.value]?.[0][0] ?? ''); setOffset(0); }}>{[...available, 'equipment'].map(k => <option value={k} key={k}>{t(`flightDetails.${k}`)}</option>)}</select></label>
        {kind === 'battery' && <label>{t('flightDetails.battery')}<select value={slot} onChange={e => { setSlot(Number(e.target.value)); setOffset(0); }}>{details.batteries.length > 1 && <option value={0}>{t('flightDetails.allPacks')}</option>}{details.batteries.map(b => <option key={b.slot} value={b.slot}>{t('flightDetails.pack', { slot: b.slot })}{b.serial ? ` · ${getDisplaySerial(b.serial)}` : ''}</option>)}</select></label>}
        {kind !== 'equipment' && <label>{t('flightDetails.measurement')}<select value={field} onChange={e => setField(e.target.value)}>{fields[kind]?.map(f => <option key={f[0]} value={f[0]}>{t(`flightDetails.${f[1]}`, {unit:flightDetailUnit(f[0],prefs).unit})}</option>)}</select></label>}
      </div>
      {kind === 'equipment' ? <EquipmentDetails data={data} /> : <>
        {kind === 'battery' && details.batteries.filter(b => slot === 0 || b.slot === slot).map(b => <p className="detail-description" key={b.slot}>{t('flightDetails.cycles')}: {b.cycleCount ?? '—'} · {t('flightDetails.reportedLife')}: {b.batteryLife == null ? '—' : `${b.batteryLife}%`} · {t('flightDetails.productionDate')}: {String(b.metadata?.productionDate ?? '—')} · {String(b.metadata?.manufacturer ?? '')} {String(b.metadata?.model ?? '')}</p>)}
        {kind === 'rtk' && <><p className="detail-description">{t('flightDetails.rtkDescription')}</p>{mapSyncEnabled && <p className="detail-description">{t('flightDetails.sampleAge', {seconds:rtkSample ? detailNumber(Math.max(0,replayTime-rtkSample.timestampMs)/1000,1,locale) : '—'})}{rtkSample?.value.solution ? ` · ${t(`flightDetails.solution${rtkSample.value.solution}`, {defaultValue:t('flightDetails.solutionOther')})}` : ''}</p>}</>}
        {loading && <p role="status">{t('flightDetails.loading')}</p>}
        {error ? <div role="alert" className="detail-error">{t('flightDetails.loadError')} <button onClick={() => setRetry(n => n + 1)}>{t('flightDetails.retry')}</button></div> : !loading && !page.rows.length ? <p>{t('flightDetails.noSamples')}</p> : <div aria-busy={loading}><ReactECharts option={option} notMerge style={{ height: 260 }} /><button type="button" aria-expanded={table} onClick={() => setTable(v => !v)}>{t('flightDetails.sampleTable')}</button>
          {table && <div className="detail-table-scroll" tabIndex={0} role="region" aria-label={t('flightDetails.sampleTable')}><table><thead><tr><th scope="col">{t('flightDetails.time')}</th>{kind === 'battery' && slot === 0 && <th scope="col">{t('flightDetails.battery')}</th>}<th scope="col">{label}</th><th scope="col">{t('flightDetails.quality')}</th></tr></thead><tbody>{page.rows.map((row, i) => <tr key={i}><td>{flightOffset(row.timestampMs)}</td>{kind === 'battery' && slot === 0 && <td>{t('flightDetails.pack', {slot:row.slot})}</td>}<td>{kind === 'rtk' && field.startsWith('std') && row.value.solution === 'None' ? '—' : Array.isArray(row.value[field]) ? row.value[field].map((v: number) => detailNumber(v, 3, locale)).join(' / ') : typeof row.value[field] === 'number' ? detailNumber(row.value[field] * factor + unit.offset, 3, locale) : field === 'solution' && row.value[field] ? t(`flightDetails.solution${row.value[field]}`) : String(row.value[field] ?? '—')}</td><td>{row.value.isCellVoltageEstimated === true ? t('flightDetails.estimated') : row.value.isCellVoltageEstimated === false ? t('flightDetails.measured') : '—'}</td></tr>)}</tbody></table></div>}
        </div>}
        <div className="detail-pagination"><span aria-live="polite">{page.total ? `${offset + 1}–${Math.min(offset + size, page.total)} / ${page.total.toLocaleString(locale)}` : '0'}</span><div><button disabled={loading || offset === 0} onClick={() => setOffset(n => Math.max(0, n - size))}>{t('flightDetails.previous')}</button><button disabled={loading || offset + size >= page.total} onClick={() => setOffset(n => n + size)}>{t('flightDetails.next')}</button></div></div>
      </>}
    </div>}
    {adsb && <AdsbDialog flightId={data.flight.id} onClose={() => setAdsb(false)} />}
  </section>;
}
