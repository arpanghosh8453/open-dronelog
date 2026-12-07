/**
 * Shared export utilities for flight data
 * Used by FlightStats.tsx, FlightList.tsx, and any other components that export flight data
 */

import type { DetailSample, FlightDataResponse, TelemetryData } from '@/types';
import type { UnitPreferences } from './utils';
import { normalizeSerial, speedMultiplierFromMs } from './utils';

declare const __APP_VERSION__: string;

/**
 * Escape a string value for CSV output
 */
export function escapeCsv(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export interface BatteryFlightSummary {
  flightId: number;
  batterySerial: string;
  cycleCount: number | null;
  durationSecs: number;
  startTime: string | null;
  maxTemperatureC: number | null;
  maxFullCapacityMah: number | null;
}

const BATTERY_SUMMARY_HEADERS = [
  'battery_id',
  'battery_name',
  'battery_cycles',
  'battery_flights',
  'used_duration',
  'first_used',
  'last_used',
  'days_since_first_use',
  'days_since_last_use',
  'max_temp',
  'highest_full_capacity',
  'latest_full_capacity',
];

function maxFinite(values: Array<number | null> | undefined, positiveOnly = false): number | null {
  let maximum: number | null = null;
  for (const value of values ?? []) {
    if (typeof value !== 'number' || !Number.isFinite(value) || (positiveOnly && value <= 0)) continue;
    maximum = maximum === null ? value : Math.max(maximum, value);
  }
  return maximum;
}

/** Reduce a full flight response to the values needed by the battery summary export. */
export function summarizeBatteryFlight(data: FlightDataResponse): BatteryFlightSummary | null {
  const batterySerial = normalizeSerial(data.flight.batterySerial);
  if (!batterySerial) return null;

  return {
    flightId: data.flight.id,
    batterySerial,
    cycleCount: data.flight.cycleCount,
    durationSecs: data.flight.durationSecs ?? 0,
    startTime: data.flight.startTime,
    maxTemperatureC: maxFinite(data.telemetry.batteryTemp),
    maxFullCapacityMah: maxFinite(data.telemetry.batteryFullCapacity, true),
  };
}

/** Summarize actual participating packs without assigning aggregate values to either pack. */
export function summarizeBatteryFlights(data: FlightDataResponse): BatteryFlightSummary[] {
  const packs = data.details?.batteries ?? [];
  if (!packs.length) { const legacy = summarizeBatteryFlight(data); return legacy ? [legacy] : []; }
  return packs.flatMap(pack => {
    const serial = normalizeSerial(pack.serial);
    if (!serial) return [];
    const samples = data.details?.samples.filter(s => s.kind === 'battery' && s.slot === pack.slot) ?? [];
    return [{flightId:data.flight.id,batterySerial:serial,cycleCount:pack.cycleCount,durationSecs:data.flight.durationSecs??0,startTime:data.flight.startTime,maxTemperatureC:maxFinite(samples.map(s=>s.value.temperature)),maxFullCapacityMah:maxFinite(samples.map(s=>s.value.fullCapacity),true)}];
  });
}

function localDateParts(date: Date): { key: string; dayNumber: number } {
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const pad = (value: number) => String(value).padStart(2, '0');
  return {
    key: `${year}-${pad(month)}-${pad(day)}`,
    dayNumber: Date.UTC(year, month - 1, day) / 86_400_000,
  };
}

function formatExportDuration(seconds: number): string {
  const wholeSeconds = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor((wholeSeconds % 3600) / 60);
  const remainingSeconds = wholeSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(hours)}h-${pad(minutes)}m-${pad(remainingSeconds)}s`;
}

function formatCsvNumber(value: number | null, maximumFractionDigits: number): string {
  if (value === null) return '';
  return Number(value.toFixed(maximumFractionDigits)).toString();
}

/** Build the one-row-per-battery summary CSV from reduced, full-resolution flight data. */
export function buildBatterySummaryCsv(
  flights: BatteryFlightSummary[],
  batteryNameMap: Record<string, string>,
  now = new Date(),
): string {
  interface Aggregate {
    serial: string;
    cycles: number | null;
    flights: number;
    durationSecs: number;
    firstUsed: Date | null;
    lastUsed: Date | null;
    latestFlightId: number;
    maxTemperatureC: number | null;
    highestFullCapacityMah: number | null;
    latestFullCapacityMah: number | null;
  }

  const aggregates = new Map<string, Aggregate>();
  for (const flight of flights) {
    const existing = aggregates.get(flight.batterySerial) ?? {
      serial: flight.batterySerial,
      cycles: null,
      flights: 0,
      durationSecs: 0,
      firstUsed: null,
      lastUsed: null,
      latestFlightId: -Infinity,
      maxTemperatureC: null,
      highestFullCapacityMah: null,
      latestFullCapacityMah: null,
    };

    existing.flights += 1;
    existing.durationSecs += flight.durationSecs;
    if (flight.cycleCount !== null) {
      existing.cycles = existing.cycles === null
        ? flight.cycleCount
        : Math.max(existing.cycles, flight.cycleCount);
    }
    if (flight.maxTemperatureC !== null) {
      existing.maxTemperatureC = existing.maxTemperatureC === null
        ? flight.maxTemperatureC
        : Math.max(existing.maxTemperatureC, flight.maxTemperatureC);
    }
    if (flight.maxFullCapacityMah !== null) {
      existing.highestFullCapacityMah = existing.highestFullCapacityMah === null
        ? flight.maxFullCapacityMah
        : Math.max(existing.highestFullCapacityMah, flight.maxFullCapacityMah);
    }

    const usedAt = flight.startTime ? new Date(flight.startTime) : null;
    if (usedAt && Number.isFinite(usedAt.getTime())) {
      if (!existing.firstUsed || usedAt < existing.firstUsed) existing.firstUsed = usedAt;
      if (
        !existing.lastUsed
        || usedAt > existing.lastUsed
        || (usedAt.getTime() === existing.lastUsed.getTime() && flight.flightId > existing.latestFlightId)
      ) {
        existing.lastUsed = usedAt;
        existing.latestFlightId = flight.flightId;
        existing.latestFullCapacityMah = flight.maxFullCapacityMah;
      }
    } else if (!existing.lastUsed && flight.flightId > existing.latestFlightId) {
      // Keep deterministic behavior for manually entered flights without a date.
      existing.latestFlightId = flight.flightId;
      existing.latestFullCapacityMah = flight.maxFullCapacityMah;
    }

    aggregates.set(flight.batterySerial, existing);
  }

  const today = localDateParts(now);
  const rows = [...aggregates.values()]
    .sort((a, b) => a.serial.localeCompare(b.serial))
    .map((battery) => {
      const firstUsed = battery.firstUsed ? localDateParts(battery.firstUsed) : null;
      const lastUsed = battery.lastUsed ? localDateParts(battery.lastUsed) : null;
      const customName = batteryNameMap[battery.serial]?.trim() ?? '';
      const values = [
        battery.serial,
        customName,
        battery.cycles?.toString() ?? '',
        battery.flights.toString(),
        formatExportDuration(battery.durationSecs),
        firstUsed?.key ?? '',
        lastUsed?.key ?? '',
        firstUsed ? Math.max(0, today.dayNumber - firstUsed.dayNumber).toString() : '',
        lastUsed ? Math.max(0, today.dayNumber - lastUsed.dayNumber).toString() : '',
        battery.maxTemperatureC === null
          ? ''
          : `${formatCsvNumber(battery.maxTemperatureC, 1)}C`,
        formatCsvNumber(battery.highestFullCapacityMah, 0),
        formatCsvNumber(battery.latestFullCapacityMah, 0),
      ];
      return values.map((value) => escapeCsv(value)).join(',');
    });

  return [BATTERY_SUMMARY_HEADERS.join(','), ...rows].join('\n');
}

export function getBatterySummaryFilename(now = new Date()): string {
  const { key } = localDateParts(now);
  return `battery_summary_${key.replace(/-/g, '_')}.csv`;
}

/**
 * Escape a string for XML/GPX/KML output
 */
export function escapeXml(str: string | number | null | undefined): string {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Compute distance to home for each telemetry point
 */
export function computeDistanceToHomeSeries(telemetry: TelemetryData): (number | null)[] {
  const lats = telemetry.latitude ?? [];
  const lngs = telemetry.longitude ?? [];

  // Find first valid coordinate as home
  let homeLat: number | null = null;
  let homeLng: number | null = null;
  for (let i = 0; i < lats.length; i += 1) {
    const lat = lats[i];
    const lng = lngs[i];
    if (typeof lat === 'number' && typeof lng === 'number') {
      homeLat = lat;
      homeLng = lng;
      break;
    }
  }

  if (homeLat === null || homeLng === null) {
    return telemetry.time.map(() => null);
  }

  const toRad = (value: number) => (value * Math.PI) / 180;
  const r = 6371000; // Earth radius in meters

  return telemetry.time.map((_, index) => {
    const lat = lats[index];
    const lng = lngs[index];
    if (typeof lat !== 'number' || typeof lng !== 'number') return null;
    const dLat = toRad(lat - homeLat);
    const dLon = toRad(lng - homeLng);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(homeLat)) * Math.cos(toRad(lat)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return r * c;
  });
}

/** Use plain text for names and JSON for structured or ambiguous values. */
function csvDetailValue(value: unknown): string {
  if (typeof value === 'string' && value === value.trim() && !/[\r\n]/.test(value)
      && value !== '' && !/^(?:null|true|false|[-\d"\[{])/.test(value)) {
    return value;
  }
  return JSON.stringify(value) ?? '';
}

type CsvDetailGroup = { ordinal: number; value: DetailSample['value'] }[];

function roundCellVoltages(voltages: unknown[]) {
  return voltages.map(value => typeof value === 'number' ? Number(value.toFixed(3)) : value);
}

function writeCsvDetailCells(row: string[], indices: ReadonlyMap<string, number>, groups: ReadonlyMap<string, CsvDetailGroup>) {
  const order: Record<string, number[]> = {};
  for (const [group, samples] of groups) {
    order[group] = samples.map(sample => sample.ordinal);
    if (samples.length === 1) {
      for (const [field, value] of Object.entries(samples[0].value)) {
        const column = indices.get(`${group}.${field}`);
        if (column !== undefined) row[column] = csvDetailValue(value);
      }
      continue;
    }

    const cells = new Map<string, Record<number, unknown>>();
    samples.forEach(({ value }, index) => {
      for (const [field, item] of Object.entries(value)) {
        const indexed = cells.get(field) ?? {};
        indexed[index] = item;
        cells.set(field, indexed);
      }
    });
    for (const [field, indexed] of cells) {
      const values = Object.values(indexed);
      // Sparse fields keep their observation index so a missing value stays distinct from null.
      row[indices.get(`${group}.${field}`)!] = JSON.stringify(values.length === samples.length ? values : indexed);
    }
  }
  row[indices.get('detail_order')!] = JSON.stringify(order);
}

/** Build CSV export string from flight data. */
export function buildCsv(data: FlightDataResponse, unitPrefs?: UnitPreferences): string {
  const { telemetry, flight } = data;
  const { samples = [], messages: detailMessages, ...detailSummary } = data.details ?? {};
  const hasMultipleBatteries = data.details?.batteries?.some(pack => pack.slot > 1)
    || flight.batteries?.some(pack => pack.slot > 1)
    || !!data.details?.serials?.battery2?.trim()
    || samples.some(sample => sample.kind === 'battery_total' || (sample.kind === 'battery' && sample.slot > 1));

  const isDistImp = unitPrefs?.distance === 'imperial';
  const isAltImp = unitPrefs?.altitude === 'imperial';
  const speedUnit = unitPrefs?.speed ?? 'kmh';
  const isTempImp = unitPrefs?.temperature === 'imperial';

  const mToFt = 3.28084;
  const msToSpeed = speedMultiplierFromMs(speedUnit);
  const cToF = (c: number) => c * 9/5 + 32;
  const speedHeaderSuffix = speedUnit === 'mph' ? 'mph' : speedUnit === 'kmh' ? 'kmh' : speedUnit === 'fts' ? 'fts' : 'ms';
  const batteryHeaders: ReadonlyMap<string, string> = new Map([
    ['chargeLevel', 'battery_percent'],
    ['voltage', 'battery_voltage_v'],
    ['current', 'battery_current_a'],
    ['temperature', isTempImp ? 'battery_temp_f' : 'battery_temp_c'],
    ['cellVoltages', 'cell_voltages'],
    ['fullCapacity', 'battery_full_capacity_mah'],
    ['currentCapacity', 'battery_remained_capacity_mah'],
  ]);

  // Build metadata JSON for the first row's metadata column
  const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'unknown';
  const metadata: Record<string, string | number | null | Array<{ tag: string; tag_type: string }> | object> = {
    format: 'Open DroneLog CSV Export',
    flight_details: data.details ? detailSummary : null,
    flight_details_units: 'SI units. Temperatures in Celsius. Elapsed time in seconds.',
    app_version: appVersion,
    exported_at: new Date().toISOString(),
    display_name: flight.displayName,
    drone_model: flight.droneModel,
    drone_serial: flight.droneSerial,
    aircraft_name: flight.aircraftName,
    battery_serial: flight.batterySerial,
    cycle_count: flight.cycleCount,
    rc_serial: flight.rcSerial ?? null,
    battery_life: flight.batteryLife ?? null,
    start_time: flight.startTime,
    duration_secs: flight.durationSecs,
    total_distance_m: flight.totalDistance,
    max_altitude_m: flight.maxAltitude,
    max_speed_ms: flight.maxSpeed,
    home_lat: flight.homeLat ?? null,
    home_lon: flight.homeLon ?? null,
    notes: flight.notes ?? null,
    color: flight.color ?? '#7dd3fc',
    tags: flight.tags?.map((t) => ({ tag: t.tag, tag_type: t.tagType })) ?? null,
    units: unitPrefs ? {
      distance: unitPrefs.distance,
      altitude: unitPrefs.altitude,
      speed: unitPrefs.speed,
      temperature: unitPrefs.temperature,
    } : null,
  };
  // Remove null values for cleaner JSON
  const cleanMetadata = Object.fromEntries(Object.entries(metadata).filter(([_, v]) => v != null));
  const metadataJson = JSON.stringify(cleanMetadata);

  // Build messages JSON for the first row's messages column
  const messages = data.messages ?? detailMessages;
  const messagesJson =
    messages && messages.length > 0
      ? JSON.stringify(
          messages.map((m) => ({
            timestamp_ms: m.timestampMs,
            type: m.messageType,
            message: m.message,
            source: m.source ?? null,
            code: m.code ?? null,
          }))
        )
      : '';

  const telemetryHeaders = [
    'time_s',
    'lat',
    'lng',
    isAltImp ? 'alt_ft' : 'alt_m',
    isDistImp ? 'distance_to_home_ft' : 'distance_to_home_m',
    isAltImp ? 'height_ft' : 'height_m',
    isAltImp ? 'vps_height_ft' : 'vps_height_m',
    `speed_${speedHeaderSuffix}`,
    `velocity_x_${speedHeaderSuffix}`,
    `velocity_y_${speedHeaderSuffix}`,
    `velocity_z_${speedHeaderSuffix}`,
    'battery_percent',
    'battery_voltage_v',
    isTempImp ? 'battery_temp_f' : 'battery_temp_c',
    'cell_voltages',
    'satellites',
    'rc_signal',
    'rc_uplink',
    'rc_downlink',
    'pitch_deg',
    'roll_deg',
    'yaw_deg',
    'gimbal_pitch_deg',
    'gimbal_roll_deg',
    'gimbal_yaw_deg',
    'rc_aileron',
    'rc_elevator',
    'rc_throttle',
    'rc_rudder',
    'is_photo',
    'is_video',
    'flight_mode',
    'battery_full_capacity_mah',
    'battery_remained_capacity_mah',
    'battery_current_a',
  ];

  // Merge only identical timestamps and keep the original sampling times.
  const fields = new Set<string>();
  const detailsByTime = new Map<number, Map<string, CsvDetailGroup>>();
  samples.forEach(({ timestampMs, kind, slot, value }, ordinal) => {
    const singleBattery = kind === 'battery' && !hasMultipleBatteries;
    const group = singleBattery || slot === (kind === 'battery' ? 1 : 0) ? kind : `${kind}[${slot}]`;
    let groups = detailsByTime.get(timestampMs);
    if (!groups) {
      groups = new Map();
      detailsByTime.set(timestampMs, groups);
    }
    const groupSamples = groups.get(group);
    const csvValue = Array.isArray(value.cellVoltages)
      ? { ...value, cellVoltages: roundCellVoltages(value.cellVoltages) }
      : value;
    if (singleBattery && groupSamples) {
      const previous = groupSamples[0].value;
      for (const [field, reading] of Object.entries(csvValue)) {
        if (reading != null || previous[field] === undefined) previous[field] = reading;
      }
    } else {
      const sample = { ordinal, value: singleBattery ? { ...csvValue } : csvValue };
      if (groupSamples) groupSamples.push(sample);
      else groups.set(group, [sample]);
    }
    for (const key of Object.keys(value)) {
      if (!singleBattery || !batteryHeaders.has(key)) fields.add(`${group}.${key}`);
    }
  });
  const detailHeaders = samples.length ? ['telemetry_sample', ...[...fields].sort(), 'detail_order'] : [];
  const headers = [...telemetryHeaders, ...detailHeaders, 'messages', 'metadata'];
  const indices = new Map(headers.map((key, index) => [key, index]));
  const headerRow = headers.map(escapeCsv).join(',');

  const telemetryTimes = telemetry.time ?? [];
  const trackAligned = data.track.length === telemetryTimes.length;
  const latSeries = telemetry.latitude ?? [];
  const lngSeries = telemetry.longitude ?? [];
  const distanceToHome = telemetryTimes.length ? computeDistanceToHomeSeries(telemetry) : [];

  /**
   * Format a numeric value with appropriate precision for CSV export.
   * Lat/lng use full precision (DOUBLE in DB), other values use limited precision
   * since they're stored as FLOAT (7 significant digits).
   */
  const formatNum = (val: number | null | undefined, decimals: number): string => {
    if (val === null || val === undefined) return '';
    // Round to specified decimals to avoid FLOAT representation artifacts
    return Number(val.toFixed(decimals)).toString();
  };

  /** Coordinates need full precision (DOUBLE in DB) */
  const formatCoord = (val: number | null | undefined): string => {
    if (val === null || val === undefined) return '';
    return String(val); // Keep full precision for lat/lng
  };

  const getValue = (arr: (number | null)[] | undefined, index: number) => {
    const val = arr?.[index];
    return val === null || val === undefined ? '' : String(val);
  };

  /** Format telemetry value with appropriate precision based on field type */
  const getMetric = (arr: (number | null)[] | undefined, index: number, decimals = 2, multiplier = 1): string => {
    let val = arr?.[index];
    if (val != null) {
      val *= multiplier;
    }
    return formatNum(val, decimals);
  };

  const getBoolValue = (arr: (boolean | null)[] | undefined, index: number) => {
    const val = arr?.[index];
    return val === null || val === undefined ? '' : val ? '1' : '0';
  };

  const getStrValue = (arr: (string | null)[] | undefined, index: number) => {
    const val = arr?.[index];
    return val === null || val === undefined ? '' : val;
  };

  /** Format array of voltages with 3 decimal precision */
  const getArrayValue = (arr: (number[] | null)[] | undefined, index: number) => {
    const val = arr?.[index];
    if (val === null || val === undefined) return '';
    // Round each voltage to 3 decimals to avoid FLOAT artifacts
    return JSON.stringify(roundCellVoltages(val));
  };

  const telemetryValues = (index: number) => {
    const track = trackAligned ? data.track[index] : null;
    const lat = track ? track[1] : latSeries[index];
    const lng = track ? track[0] : lngSeries[index];
    const alt = telemetry.altitude?.[index] ?? null;
    return [
      formatCoord(lat),                              // lat - full precision (DOUBLE)
      formatCoord(lng),                              // lng - full precision (DOUBLE)
      formatNum(!isAltImp ? alt : (alt != null ? alt * mToFt : null), 2),                             // alt_m
      formatNum(!isDistImp ? distanceToHome[index] : (distanceToHome[index] != null ? distanceToHome[index]! * mToFt : null), 2),           // distance_to_home_m
      // Compute unit versions on demand
      getMetric(telemetry.height, index, 2, isAltImp ? mToFt : 1),         // height_m
      getMetric(telemetry.vpsHeight, index, 2, isAltImp ? mToFt : 1),      // vps_height_m
      getMetric(telemetry.speed, index, 2, msToSpeed),          // speed_<unit>
      getMetric(telemetry.velocityX, index, 2, msToSpeed),      // velocity_x_<unit>
      getMetric(telemetry.velocityY, index, 2, msToSpeed),      // velocity_y_<unit>
      getMetric(telemetry.velocityZ, index, 2, msToSpeed),      // velocity_z_<unit>
      getValue(telemetry.battery, index),            // battery_percent (integer)
      getMetric(telemetry.batteryVoltage, index, 3, 1), // battery_voltage_v
      formatNum(!isTempImp ? telemetry.batteryTemp?.[index] : (telemetry.batteryTemp?.[index] != null ? cToF(telemetry.batteryTemp[index]!) : null), 1),    // battery_temp_c
      getArrayValue(telemetry.cellVoltages, index),  // cell_voltages (JSON)
      getValue(telemetry.satellites, index),         // satellites (integer)
      getValue(telemetry.rcSignal, index),           // rc_signal (integer)
      getValue(telemetry.rcUplink, index),           // rc_uplink (integer)
      getValue(telemetry.rcDownlink, index),         // rc_downlink (integer)
      getMetric(telemetry.pitch, index, 2),          // pitch_deg
      getMetric(telemetry.roll, index, 2),           // roll_deg
      getMetric(telemetry.yaw, index, 2),            // yaw_deg
      getMetric(telemetry.gimbalPitch, index, 2),    // gimbal_pitch_deg
      getMetric(telemetry.gimbalRoll, index, 2),     // gimbal_roll_deg
      getMetric(telemetry.gimbalYaw, index, 2),      // gimbal_yaw_deg
      getMetric(telemetry.rcAileron, index, 1),      // rc_aileron
      getMetric(telemetry.rcElevator, index, 1),     // rc_elevator
      getMetric(telemetry.rcThrottle, index, 1),     // rc_throttle
      getMetric(telemetry.rcRudder, index, 1),       // rc_rudder
      getBoolValue(telemetry.isPhoto, index),
      getBoolValue(telemetry.isVideo, index),
      getStrValue(telemetry.flightMode, index),
      getMetric(telemetry.batteryFullCapacity, index, 0), // battery_full_capacity_mah
      getMetric(telemetry.batteryRemainedCapacity, index, 0), // battery_remained_capacity_mah
      getMetric(telemetry.batteryCurrent, index, 3), // battery_current_a
    ];
  };
  const telemetryByTime = new Map<number, number[]>();
  const timeOffsetMs = telemetry.timeOffsetMs ?? 0;
  telemetryTimes.forEach((seconds, index) => {
    const milliseconds = Math.round(seconds * 1000) + timeOffsetMs;
    const points = telemetryByTime.get(milliseconds);
    if (points) points.push(index);
    else telemetryByTime.set(milliseconds, [index]);
  });
  const times = new Set([...telemetryByTime.keys(), ...detailsByTime.keys()]);
  const isManual = telemetryByTime.size === 0;
  if (isManual) times.add(0);
  const manualAltitude = flight.maxAltitude == null ? '' : String(flight.maxAltitude * (isAltImp ? mToFt : 1));
  const manualValues = [
    String(flight.homeLat ?? ''),
    String(flight.homeLon ?? ''),
    manualAltitude,
    '0', // distance to home
    '', '', // height and VPS height
  ];
  const rows = [...times].sort((a, b) => a - b).map((milliseconds, rowIndex) => {
    const manualRow = isManual && milliseconds === 0;
    const pointIndices = telemetryByTime.get(milliseconds) ?? [];
    const row = new Array<string>(headers.length).fill('');
    row[0] = String(milliseconds / 1000);
    if (manualRow) manualValues.forEach((value, column) => { row[column + 1] = value; });
    for (const index of pointIndices) {
      telemetryValues(index).forEach((value, column) => {
        if (value !== '') row[column + 1] = value;
      });
    }
    if (samples.length) row[indices.get('telemetry_sample')!] = manualRow || pointIndices.length ? '1' : '0';
    const groups = detailsByTime.get(milliseconds);
    if (groups) {
      // A single pack uses the standard columns, including at battery-only timestamps.
      const battery = !hasMultipleBatteries ? groups.get('battery')?.[0].value : undefined;
      if (battery) {
        for (const [field, header] of batteryHeaders) {
          const index = indices.get(header)!;
          const value = battery[field];
          if (row[index] === '' && value != null) {
            row[index] = csvDetailValue(field === 'temperature' && isTempImp && typeof value === 'number' ? cToF(value) : value);
          }
        }
      }
      writeCsvDetailCells(row, indices, groups);
    }
    if (rowIndex === 0) {
      row[indices.get('messages')!] = messagesJson;
      row[indices.get('metadata')!] = metadataJson;
    }
    return row.map(escapeCsv).join(',');
  });

  return [headerRow, ...rows].join('\n');
}

/**
 * Build JSON export string from flight data
 */
export function buildJson(data: FlightDataResponse, unitPrefs?: UnitPreferences): string {
  const isDistImp = unitPrefs?.distance === 'imperial';
  const isAltImp = unitPrefs?.altitude === 'imperial';
  const speedUnit = unitPrefs?.speed ?? 'kmh';
  const isTempImp = unitPrefs?.temperature === 'imperial';

  const mToFt = 3.28084;
  const msToSpeed = speedMultiplierFromMs(speedUnit);
  const cToF = (c: number) => c * 9/5 + 32;

  const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'unknown';
  
  // Clone the data to avoid mutating the original
  const flight = { ...data.flight };
  const { timeOffsetMs: _timeOffsetMs, ...telemetry } = data.telemetry;
  const track = data.track ? data.track.map(p => [...p] as [number, number, number | null]) : [];
  
  // Convert flight metadata if needed
  if (isDistImp && flight.totalDistance != null) flight.totalDistance *= mToFt;
  if (isAltImp && flight.maxAltitude != null) flight.maxAltitude *= mToFt;
  if (flight.maxSpeed != null) flight.maxSpeed *= msToSpeed;

  // Convert telemetry arrays if needed
  if (isAltImp) {
    if (telemetry.altitude) telemetry.altitude = telemetry.altitude.map(v => v != null ? v * mToFt : null);
    if (telemetry.height) telemetry.height = telemetry.height.map(v => v != null ? v * mToFt : null);
    if (telemetry.vpsHeight) telemetry.vpsHeight = telemetry.vpsHeight.map(v => v != null ? v * mToFt : null);
    for (const point of track) {
      if (point[2] != null) point[2] *= mToFt;
    }
  }
  
  if (telemetry.speed) telemetry.speed = telemetry.speed.map(v => v != null ? v * msToSpeed : null);
  if (telemetry.velocityX) telemetry.velocityX = telemetry.velocityX.map(v => v != null ? v * msToSpeed : null);
  if (telemetry.velocityY) telemetry.velocityY = telemetry.velocityY.map(v => v != null ? v * msToSpeed : null);
  if (telemetry.velocityZ) telemetry.velocityZ = telemetry.velocityZ.map(v => v != null ? v * msToSpeed : null);
  
  if (isTempImp) {
    if (telemetry.batteryTemp) telemetry.batteryTemp = telemetry.batteryTemp.map(v => v != null ? cToF(v) : null);
  }

  let distanceToHome = computeDistanceToHomeSeries(data.telemetry);
  if (isDistImp) {
    distanceToHome = distanceToHome.map(v => v != null ? v * mToFt : null);
  }

  const exportData = {
    _exportInfo: {
      format: 'Open DroneLog JSON Export',
      appVersion,
      exportedAt: new Date().toISOString(),
      units: unitPrefs ? {
        distance: unitPrefs.distance,
        altitude: unitPrefs.altitude,
        speed: unitPrefs.speed,
        temperature: unitPrefs.temperature,
      } : undefined,
    },
    flight,
    telemetry,
    track,
    messages: data.messages,
    flightDetails: data.details,
    flightDetailsUnits: 'SI; temperatures Celsius; time milliseconds from flight start',
    derived: {
      distanceToHome,
    },
  };
  return JSON.stringify(exportData, null, 2);
}

/**
 * Build GPX export string from flight data
 */
export function buildGpx(data: FlightDataResponse): string {
  const { flight, telemetry, track } = data;
  const flightName = escapeXml(flight.displayName || flight.fileName || 'Flight');

  // Handle manual entries with no telemetry - create waypoint at home location
  if (!telemetry.time || telemetry.time.length === 0) {
    if (flight.homeLat != null && flight.homeLon != null) {
      const timeStr = flight.startTime ? `<time>${new Date(flight.startTime).toISOString()}</time>` : '';
      const eleStr = flight.maxAltitude != null ? `<ele>${flight.maxAltitude}</ele>` : '';
      return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Open DroneLog" xmlns="http://www.topografix.com/GPX/1/1">
  <wpt lat="${flight.homeLat}" lon="${flight.homeLon}">
    <name>${flightName}</name>
    ${eleStr}
    ${timeStr}
  </wpt>
${data.details ? `<extensions><flightDetails xmlns="urn:open-dronelog:flight-details:1">${escapeXml(JSON.stringify({details:data.details,messages:data.messages}))}</flightDetails></extensions>` : ''}
</gpx>`;
    }
    // No location data at all
    return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Open DroneLog" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${flightName}</name>
  </metadata>
${data.details ? `<extensions><flightDetails xmlns="urn:open-dronelog:flight-details:1">${escapeXml(JSON.stringify({details:data.details,messages:data.messages}))}</flightDetails></extensions>` : ''}
</gpx>`;
  }

  // Build trackpoints from track array
  const startTimeMs = flight.startTime ? new Date(flight.startTime).getTime() : null;

  const trackpoints = track
    .map((point, index) => {
      const [lng, lat, ele] = point;
      if (lat == null || lng == null) return '';
      const timeMs = telemetry.time[index];
      const timeStr =
        startTimeMs != null && timeMs != null
          ? `<time>${new Date(startTimeMs + timeMs * 1000).toISOString()}</time>`
          : '';
      const eleStr = ele != null ? `<ele>${ele}</ele>` : '';
      return `      <trkpt lat="${lat}" lon="${lng}">
        ${eleStr}
        ${timeStr}
      </trkpt>`;
    })
    .filter(Boolean)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Open DroneLog" xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>${flightName}</name>
    <trkseg>
${trackpoints}
    </trkseg>
  </trk>
${data.details ? `<extensions><flightDetails xmlns="urn:open-dronelog:flight-details:1">${escapeXml(JSON.stringify({details:data.details,messages:data.messages}))}</flightDetails></extensions>` : ''}
</gpx>`;
}

/**
 * Build KML export string from flight data
 */
export function buildKml(data: FlightDataResponse): string {
  const { flight, telemetry } = data;
  const flightName = escapeXml(flight.displayName || flight.fileName || 'Flight');

  // Handle manual entries with no telemetry - create placemark at home location
  if (!telemetry.time || telemetry.time.length === 0) {
    if (flight.homeLat != null && flight.homeLon != null) {
      return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${flightName}</name>
    <Placemark>
      <name>${flightName}</name>
      <Point>
        <coordinates>${flight.homeLon},${flight.homeLat},${flight.maxAltitude ?? 0}</coordinates>
      </Point>
    </Placemark>
  ${data.details ? `<ExtendedData><Data name="openDroneLogFlightDetails"><value>${escapeXml(JSON.stringify({details:data.details,messages:data.messages}))}</value></Data></ExtendedData>` : ''}
</Document>
</kml>`;
    }
    // No location data at all
    return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${flightName}</name>
  ${data.details ? `<ExtendedData><Data name="openDroneLogFlightDetails"><value>${escapeXml(JSON.stringify({details:data.details,messages:data.messages}))}</value></Data></ExtendedData>` : ''}
</Document>
</kml>`;
  }

  // Build coordinates string using absolute altitude from telemetry
  // (track uses relative height for map visualization)
  const lats = telemetry.latitude ?? [];
  const lngs = telemetry.longitude ?? [];
  const alts = telemetry.altitude ?? [];
  const heights = telemetry.height ?? [];
  const vpsHeights = telemetry.vpsHeight ?? [];

  const coordinates = lats
    .map((lat, i) => {
      const lng = lngs[i];
      if (lat == null || lng == null) return '';
      // Skip 0,0 points
      if (Math.abs(lat) < 0.000001 && Math.abs(lng) < 0.000001) return '';
      // Use absolute altitude with fallbacks
      const ele = alts[i] ?? heights[i] ?? vpsHeights[i] ?? 0;
      return `${lng},${lat},${ele}`;
    })
    .filter(Boolean)
    .join(' ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${flightName}</name>
    <Style id="flightPath">
      <LineStyle>
        <color>ff0080ff</color>
        <width>3</width>
      </LineStyle>
    </Style>
    <Placemark>
      <name>${flightName}</name>
      <styleUrl>#flightPath</styleUrl>
      <LineString>
        <altitudeMode>absolute</altitudeMode>
        <coordinates>${coordinates}</coordinates>
      </LineString>
    </Placemark>
  ${data.details ? `<ExtendedData><Data name="openDroneLogFlightDetails"><value>${escapeXml(JSON.stringify({details:data.details,messages:data.messages}))}</value></Data></ExtendedData>` : ''}
</Document>
</kml>`;
}

/**
 * Build KML export string from flight data using relative height telemetry
 */
export function buildKmlRelative(data: FlightDataResponse): string {
  const { flight, telemetry } = data;
  const flightName = escapeXml(flight.displayName || flight.fileName || 'Flight');

  // Handle manual entries with no telemetry - create placemark at home location
  if (!telemetry.time || telemetry.time.length === 0) {
    if (flight.homeLat != null && flight.homeLon != null) {
      return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${flightName}</name>
    <Placemark>
      <name>${flightName}</name>
      <Point>
        <coordinates>${flight.homeLon},${flight.homeLat},${flight.maxAltitude ?? 0}</coordinates>
      </Point>
    </Placemark>
  ${data.details ? `<ExtendedData><Data name="openDroneLogFlightDetails"><value>${escapeXml(JSON.stringify({details:data.details,messages:data.messages}))}</value></Data></ExtendedData>` : ''}
</Document>
</kml>`;
    }
    // No location data at all
    return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${flightName}</name>
  ${data.details ? `<ExtendedData><Data name="openDroneLogFlightDetails"><value>${escapeXml(JSON.stringify({details:data.details,messages:data.messages}))}</value></Data></ExtendedData>` : ''}
</Document>
</kml>`;
  }

  const lats = telemetry.latitude ?? [];
  const lngs = telemetry.longitude ?? [];
  const heights = telemetry.height ?? [];
  const vpsHeights = telemetry.vpsHeight ?? [];

  const coordinates = lats
    .map((lat, i) => {
      const lng = lngs[i];
      if (lat == null || lng == null) return '';
      // Skip 0,0 points
      if (Math.abs(lat) < 0.000001 && Math.abs(lng) < 0.000001) return '';
      // Use relative height telemetry with fallback to VPS height
      const ele = heights[i] ?? vpsHeights[i] ?? 0;
      return `${lng},${lat},${ele}`;
    })
    .filter(Boolean)
    .join(' ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${flightName}</name>
    <Style id="flightPath">
      <LineStyle>
        <color>ff0080ff</color>
        <width>3</width>
      </LineStyle>
    </Style>
    <Placemark>
      <name>${flightName}</name>
      <styleUrl>#flightPath</styleUrl>
      <LineString>
        <altitudeMode>relativeToGround</altitudeMode>
        <coordinates>${coordinates}</coordinates>
      </LineString>
    </Placemark>
  ${data.details ? `<ExtendedData><Data name="openDroneLogFlightDetails"><value>${escapeXml(JSON.stringify({details:data.details,messages:data.messages}))}</value></Data></ExtendedData>` : ''}
</Document>
</kml>`;
}
