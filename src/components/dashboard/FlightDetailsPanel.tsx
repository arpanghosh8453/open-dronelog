import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { FiRadio } from 'react-icons/fi';
import { getFlightData } from '@/lib/api';
import { getDetailSamples, latestSampleAt, windDirectionText } from '@/lib/flightDetailSamples';
import { flightDetailUnit } from '@/lib/flightDetailUnits';
import { getFieldData, getFieldDef, getFieldUnit, resolveUnitForField, TELEMETRY_FIELDS } from '@/lib/telemetryFields';
import type { UnitPreferences } from '@/lib/utils';
import { useFlightStore } from '@/stores/flightStore';
import { MapSyncToggle } from '@/components/charts/MapSyncToggle';
import { Select } from '@/components/ui/Select';
import type { BatteryInfo, DetailSample, FlightDataResponse, TelemetryData } from '@/types';
import { AdsbDialog, detailNumber } from './AdsbDialog';
import { EquipmentDetails } from './EquipmentDetails';
import { FlightTimelineChart, getReplayTime, type TimelinePoint, type TimelineSeries } from './FlightTimelineChart';
import './flightDetails.css';

type DetailCategory = 'battery' | 'rtk' | 'environment' | 'vision';
type DetailField = [key: string, label: string, primaryTelemetry?: string];
const detailFields: Record<DetailCategory, DetailField[]> = {
  battery: [
    ['voltage', 'voltage', 'batteryVoltage'],
    ['chargeLevel', 'charge', 'battery'],
    ['current', 'current', 'batteryCurrent'],
    ['temperature', 'temperature', 'batteryTemp'],
    ['fullCapacity', 'fullCapacity', 'batteryFullCapacity'],
    ['currentCapacity', 'remainingCapacity', 'batteryRemainedCapacity'],
    ['remainingEnergy', 'energy'],
    ['cellVoltages', 'cells', 'allCellVoltages'],
  ],
  rtk: [['stdLatitude', 'latitudePrecision'], ['stdLongitude', 'longitudePrecision'], ['stdAltitude', 'altitudePrecision'], ['satellites', 'satellites'], ['altitude', 'rtkAltitude']],
  environment: [['windSpeed', 'windSpeed'], ['usefulTime', 'flightTimeLeft'], ['goHomeTime', 'rthTime'], ['landTime', 'landingTime'], ['goHomeBattery', 'rthCharge'], ['landBattery', 'landingCharge']],
  vision: [['frontDistance', 'frontDistance'], ['backDistance', 'backDistance'], ['leftDistance', 'leftDistance'], ['rightDistance', 'rightDistance'], ['topDistance', 'topDistance'], ['bottomDistance', 'bottomDistance']],
};
const generalFields = {
  aircraft: TELEMETRY_FIELDS.filter(field => field.group !== 'battery' && field.group !== 'gimbal' && field.group !== 'rc'),
  rc: TELEMETRY_FIELDS.filter(field => field.group === 'rc'),
  gimbal: TELEMETRY_FIELDS.filter(field => field.group === 'gimbal'),
};
type GeneralCategory = keyof typeof generalFields;
type Category = DetailCategory | GeneralCategory | 'equipment';
const generalCategories = ['aircraft', 'rc', 'gimbal'] as const;
const categoryNames: Record<GeneralCategory, string> = {
  aircraft: 'flightDetails.component_aircraft',
  rc: 'flightDetails.component_remoteController',
  gimbal: 'flightDetails.gimbal',
};
function lineSeries(id: string, name: string, points: TimelinePoint[], step: boolean): TimelineSeries | null {
  const values = points.reduce((count, [, value]) => count + Number(value !== null), 0);
  if (values === 0) return null;
  return {
    id, name, type: 'line', data: points,
    lineStyle: { width: 1.75 },
    showSymbol: values === 1,
    connectNulls: false,
    step: step ? 'end' : false,
  };
}

function detailSeries(
  rows: DetailSample[], kind: DetailCategory, slot: number, field: string, label: string,
  unit: ReturnType<typeof flightDetailUnit>, packName: (slot: number) => string, cellName: (cell: number) => string,
  tooltipDetail?: (row: DetailSample) => string | undefined,
): TimelineSeries[] {
  const groups = new Map<number, DetailSample[]>();
  for (const row of rows) {
    if (kind === 'battery' && slot !== 0 && row.slot !== slot) continue;
    const group = groups.get(row.slot);
    if (group) group.push(row);
    else groups.set(row.slot, [row]);
  }

  const series: TimelineSeries[] = [];
  for (const [pack, samples] of groups) {
    const cells = field === 'cellVoltages';
    const count = cells ? samples.reduce((max, row) => Math.max(max, row.value.cellVoltages?.length ?? 0), 0) : 1;
    for (let index = 0; index < count; index++) {
      const values = new Map<number, TimelinePoint>();
      for (const row of samples) {
        const raw = kind === 'rtk' && field.startsWith('std') && row.value.solution === 'None'
          ? null
          : cells ? row.value.cellVoltages?.[index] : row.value[field];
        const time = row.timestampMs / 1000;
        const value = typeof raw === 'number' && Number.isFinite(raw) ? raw * unit.factor + unit.offset : null;
        const detail = value !== null ? tooltipDetail?.(row) : undefined;
        // Keep the last measurement when multiple records update a pack at one instant.
        values.set(time, detail ? [time, value, detail] : [time, value]);
      }
      const points: TimelinePoint[] = [];
      let previous: number | undefined;
      for (const point of values.values()) {
        const [time] = point;
        if (kind === 'rtk' && previous !== undefined && time - previous > 2.5) {
          points.push([time - 0.001, null]);
        }
        points.push(point);
        previous = time;
      }
      const name = cells ? cellName(index + 1) : label;
      const line = lineSeries(`${kind}-${pack}-${index}`, kind === 'battery' ? `${packName(pack)} · ${name}` : name, points, false);
      if (line) series.push(line);
    }
  }
  return series;
}

function telemetrySeries(
  telemetry: TelemetryData, fieldId: string, prefs: UnitPreferences, label: string,
  packName: string | undefined, cellName: (cell: number) => string,
): TimelineSeries[] {
  const field = getFieldDef(fieldId);
  if (!field) return [];
  const toPoints = (values: (number | null)[]): TimelinePoint[] => telemetry.time.map((time, index) => {
    const value = values[index];
    return [time, value != null && Number.isFinite(value) ? value : null];
  });
  const name = (value: string) => packName ? `${packName} · ${value}` : value;
  if (fieldId === 'allCellVoltages') {
    const cells = telemetry.cellVoltages ?? [];
    const count = cells.reduce((max, row) => Math.max(max, row?.length ?? 0), 0);
    return Array.from({ length: count }, (_, index) => lineSeries(
      `battery-1-${index}`, name(cellName(index + 1)), toPoints(cells.map(row => row?.[index] ?? null)), false,
    )).filter((line): line is TimelineSeries => line !== null);
  }
  const values = getFieldData(fieldId, telemetry, resolveUnitForField(field, prefs));
  const line = lineSeries(fieldId, name(label), toPoints(values), fieldId === 'battery');
  return line ? [line] : [];
}

interface FlightDetailsPanelProps {
  data: FlightDataResponse;
  environmentSamples?: DetailSample[] | null;
  onRetryEnvironment: () => void;
  onOpenFlight: (id: number) => void;
  flightScrollRef: RefObject<HTMLDivElement>;
}

export function FlightDetailsPanel({ data, environmentSamples, onRetryEnvironment, onOpenFlight, flightScrollRef }: FlightDetailsPanelProps) {
  const { t } = useTranslation();
  const id = useId();
  const panelRef = useRef<HTMLElement>(null);
  const [minimumHeight, setMinimumHeight] = useState<number>();
  const { details, flight, telemetry } = data;
  const packs = details?.batteries.length ? details.batteries : flight.batteries ?? [];
  const legacyPack: BatteryInfo | null = flight.batterySerial || flight.cycleCount != null || flight.batteryLife != null
    ? { slot: 1, serial: flight.batterySerial, cycleCount: flight.cycleCount, batteryLife: flight.batteryLife ?? null, metadata: {} }
    : null;
  const batteryOptions = packs.length ? packs : legacyPack ? [legacyPack] : [];
  const extendedCategories = (['rtk', 'environment', 'vision'] as const).filter(key => details?.capabilities.includes(key));
  const showEquipment = details && (details.parserVersion || Object.keys(details.serials).length || Object.keys(details.firmware).length);
  const categories: Category[] = ['battery', ...generalCategories, ...extendedCategories];
  if (showEquipment) categories.push('equipment');
  const [kind, setKind] = useState<Category>('battery');
  const [field, setField] = useState(detailFields.battery[0][0]);
  const [slot, setSlot] = useState(batteryOptions[0]?.slot ?? 1);
  const [adsb, setAdsb] = useState(false);
  const [detailRequests, setDetailRequests] = useState<Partial<Record<DetailCategory, DetailSample[] | null>>>({});
  const [rawTelemetry, setRawTelemetry] = useState<TelemetryData | null>();
  const prefs = useFlightStore(s => s.unitPrefs);
  const locale = useFlightStore(s => s.locale);
  const getDisplaySerial = useFlightStore(s => s.getDisplaySerial);
  const detailMeasurements = detailFields[kind as DetailCategory];
  const generalMeasurements = generalFields[kind as GeneralCategory];
  const detailKind = detailMeasurements && details?.capabilities.includes(kind) ? kind as DetailCategory : undefined;
  const detailRows = detailKind === 'environment' ? environmentSamples : detailKind ? detailRequests[detailKind] : undefined;

  useEffect(() => {
    if (!detailKind || detailKind === 'environment' || detailRows !== undefined) return;
    const controller = new AbortController();
    getDetailSamples(flight.id, detailKind, controller.signal)
      .then(rows => {
        if (!controller.signal.aborted) setDetailRequests(previous => ({ ...previous, [detailKind]: rows }));
      })
      .catch(() => {
        if (!controller.signal.aborted) setDetailRequests(previous => ({ ...previous, [detailKind]: null }));
      });
    return () => controller.abort();
  }, [detailKind, detailRows, flight.id]);

  const detailField = detailMeasurements?.find(([key]) => key === field);
  const generalField = generalMeasurements?.find(definition => definition.id === field);
  const detailUnit = useMemo(() => flightDetailUnit(field, prefs), [field, prefs]);
  const generalUnit = generalField ? getFieldUnit(generalField.id, resolveUnitForField(generalField, prefs)) : '';
  const isWindSpeed = kind === 'environment' && field === 'windSpeed';
  const label = isWindSpeed ? `${t('report.wind')} (${detailUnit.unit})`
    : detailField ? t(`flightDetails.${detailField[1]}`, { unit: detailUnit.unit })
    : generalField ? `${t(generalField.label)}${generalUnit ? ` (${generalUnit})` : ''}` : '';
  const selectedDetails = useMemo(() => detailRows && detailKind ? detailSeries(
    detailRows, detailKind, slot, field, label, detailUnit,
    pack => t('flightDetails.pack', { slot: pack }), cell => t('telemetry.cell', { n: cell }),
    isWindSpeed ? row => windDirectionText(row.value.windDirection, t) : undefined,
  ) : [], [detailRows, detailKind, slot, field, label, detailUnit, isWindSpeed, t]);

  const missingPrimaryBattery = kind === 'battery' && (slot === 0 || slot === 1)
    && (!detailKind || Array.isArray(detailRows)) && !selectedDetails.some(line => String(line.id).startsWith('battery-1-'));
  const telemetryField = generalField?.id ?? (missingPrimaryBattery ? detailField?.[2] : undefined);
  const needsRawTelemetry = !!telemetryField && telemetry.time.length !== flight.pointCount && telemetry.time.length > 0;
  useEffect(() => {
    if (!needsRawTelemetry || rawTelemetry !== undefined) return;
    const controller = new AbortController();
    getFlightData(flight.id, 0, controller.signal)
      .then(result => {
        if (!controller.signal.aborted) setRawTelemetry(result.telemetry);
      })
      .catch(() => {
        if (!controller.signal.aborted) setRawTelemetry(null);
      });
    return () => controller.abort();
  }, [flight.id, needsRawTelemetry, rawTelemetry]);

  const generalTelemetry = needsRawTelemetry ? rawTelemetry : telemetry;
  const series = useMemo(() => {
    if (!telemetryField || !generalTelemetry) return selectedDetails;
    return [
      ...telemetrySeries(
        generalTelemetry, telemetryField, prefs, label,
        kind === 'battery' ? t('flightDetails.pack', { slot: 1 }) : undefined,
        cell => t('telemetry.cell', { n: cell }),
      ),
      ...selectedDetails,
    ];
  }, [generalTelemetry, kind, label, prefs, selectedDetails, t, telemetryField]);
  const markers = useMemo(() => kind === 'rtk'
    ? (data.messages ?? []).filter(message => message.source === 'RTKDifference').map(message => ({ xAxis: message.timestampMs / 1000, name: message.message }))
    : [], [data.messages, kind]);

  const loading = (!!detailKind && detailRows === undefined) || (needsRawTelemetry && rawTelemetry === undefined);
  const error = detailRows === null || (needsRawTelemetry && rawTelemetry === null);
  const duration = Math.max(
    1, flight.durationSecs ?? 0, telemetry.time[telemetry.time.length - 1] ?? 0,
    rawTelemetry?.time[rawTelemetry.time.length - 1] ?? 0,
    detailRows ? (detailRows[detailRows.length - 1]?.timestampMs ?? 0) / 1000 : 0,
  );
  const batteries = batteryOptions.filter(battery => slot === 0 || battery.slot === slot);
  const rtkReplayTime = useFlightStore(state => kind === 'rtk' && state.mapSyncEnabled
    ? getReplayTime(state.mapReplayProgress, telemetry.time, duration) : null);
  const rtkSample = rtkReplayTime != null && detailRows ? latestSampleAt(detailRows, rtkReplayTime * 1000) : undefined;
  const preserveScrollPosition = () => {
    const scroller = flightScrollRef.current;
    const panel = panelRef.current;
    if (!panel || !scroller) return;
    // Keep the current scroll offset reachable when the next category is shorter.
    const remaining = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    setMinimumHeight(Math.max(0, Math.ceil(panel.getBoundingClientRect().height - remaining)));
  };

  if (!telemetry.time.length && !details?.parserVersion && !details?.capabilities.length) return null;

  return (
    <section ref={panelRef} className="flight-detail-panel" aria-labelledby={id} style={{ minHeight: minimumHeight }}>
      <header className="flight-detail-toolbar">
        <h2 id={id}>{t('flightDetails.title')}</h2>
        <div className="flight-detail-actions">
          <MapSyncToggle />
          {details?.capabilities.includes('adsb') && (
            <button type="button" onClick={() => setAdsb(true)}>
              <FiRadio aria-hidden="true" />{t('flightDetails.adsb')}
            </button>
          )}
        </div>
      </header>
      <div className="flight-detail-body">
        <div className="detail-filters">
          <div className="detail-field">
            <label htmlFor={`${id}-category`}>{t('flightDetails.category')}</label>
            <Select
              id={`${id}-category`}
              value={kind}
              options={categories.map(key => ({ value: key, label: t(categoryNames[key as GeneralCategory] ?? `flightDetails.${key}`) }))}
              onChange={value => {
                if (value === kind) return;
                preserveScrollPosition();
                const next = value as Category;
                setKind(next);
                setField(detailFields[next as DetailCategory]?.[0][0] ?? generalFields[next as GeneralCategory]?.[0].id ?? '');
              }}
            />
          </div>
          {kind === 'battery' && batteryOptions.length > 0 && (
            <div className="detail-field">
              <label htmlFor={`${id}-battery`}>{t('flightDetails.battery')}</label>
              <Select
                id={`${id}-battery`}
                value={String(slot)}
                options={[
                  ...(batteryOptions.length > 1 ? [{ value: '0', label: t('flightDetails.allPacks') }] : []),
                  ...batteryOptions.map(battery => ({
                    value: String(battery.slot),
                    label: t('flightDetails.pack', { slot: battery.slot }) + (battery.serial ? ` · ${getDisplaySerial(battery.serial)}` : ''),
                  })),
                ]}
                onChange={value => { preserveScrollPosition(); setSlot(Number(value)); }}
              />
            </div>
          )}
          {kind !== 'equipment' && (
            <div className="detail-field">
              <label htmlFor={`${id}-measurement`}>{t('flightDetails.measurement')}</label>
              <Select
                id={`${id}-measurement`}
                value={field}
                options={detailMeasurements?.map(([key, translation]) => ({
                  value: key, label: t(`flightDetails.${translation}`, { unit: flightDetailUnit(key, prefs).unit }),
                })) ?? generalMeasurements?.map(definition => {
                  const unit = getFieldUnit(definition.id, resolveUnitForField(definition, prefs));
                  return { value: definition.id, label: t(definition.label) + (unit ? ` (${unit})` : '') };
                }) ?? []}
                onChange={value => { preserveScrollPosition(); setField(value); }}
              />
            </div>
          )}
        </div>
        {kind === 'equipment' ? <EquipmentDetails data={data} onOpenFlight={onOpenFlight} /> : (
          <>
            {kind === 'battery' && batteries.map(battery => {
              const model = [battery.metadata?.manufacturer, battery.metadata?.model]
                .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
                .join(' ');
              return (
                <div className="detail-battery-meta" key={battery.slot}>
                  {batteries.length > 1 && <strong>{t('flightDetails.pack', { slot: battery.slot })}</strong>}
                  <dl className="detail-capsules">
                    <div className="detail-capsule"><dt>{t('flightDetails.cycles')}</dt><dd>{battery.cycleCount ?? '—'}</dd></div>
                    <div className="detail-capsule"><dt>{t('flightDetails.reportedLife')}</dt><dd>{battery.batteryLife == null ? '—' : `${battery.batteryLife}%`}</dd></div>
                    <div className="detail-capsule"><dt>{t('flightDetails.productionDate')}</dt><dd>{String(battery.metadata?.productionDate ?? '—')}</dd></div>
                  </dl>
                  {model && <span className="detail-capsule">{model}</span>}
                </div>
              );
            })}
            {kind === 'rtk' && (
              <>
                <p className="detail-description">{t('flightDetails.rtkDescription')}</p>
                {rtkReplayTime != null && <p className="detail-description">
                  {t('flightDetails.sampleAge', { seconds: rtkSample ? detailNumber(rtkReplayTime - rtkSample.timestampMs / 1000, 1, locale) : '—' })}
                  {rtkSample?.value.solution ? ` · ${t(`flightDetails.solution${rtkSample.value.solution}`, { defaultValue: t('flightDetails.solutionOther') })}` : ''}
                </p>}
              </>
            )}
            <div className="detail-chart-content">
              {loading ? <p className="detail-status" role="status">{t('flightDetails.loading')}</p> : error ? (
                <div role="alert" className="detail-error">
                  {t('flightDetails.loadError')}{' '}
                  <button type="button" onClick={() => {
                    if (detailKind === 'environment' && detailRows === null) onRetryEnvironment();
                    else if (detailKind && detailRows === null) setDetailRequests(previous => ({ ...previous, [detailKind]: undefined }));
                    if (rawTelemetry === null) setRawTelemetry(undefined);
                  }}>{t('flightDetails.retry')}</button>
                </div>
              ) : !series.length ? <p className="detail-empty">{t('flightDetails.noSamples')}</p> : (
                <FlightTimelineChart
                  key={`${kind}/${slot}/${field}`}
                  series={series}
                  duration={duration}
                  unit={detailField ? detailUnit.unit : generalUnit}
                  markers={markers}
                  replayTimes={telemetry.time}
                />
              )}
            </div>
          </>
        )}
      </div>
      {adsb && <AdsbDialog flightId={flight.id} onClose={() => setAdsb(false)} />}
    </section>
  );
}
