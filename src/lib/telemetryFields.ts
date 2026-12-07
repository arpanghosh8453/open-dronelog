import type { TelemetryData } from '@/types';
import { speedMultiplierFromMs, speedUnitLabel, type SpeedUnit, type UnitPreferences, type UnitSystem } from './utils';
import { computeDistanceToHomeSeries } from './exportUtils';

// ============================================================================
// TELEMETRY FIELD DEFINITIONS
// ============================================================================

/** Definition of a telemetry field that can be plotted */
export interface TelemetryFieldDef {
  id: string;
  label: string;
  color: string;
  /** The key in TelemetryData to get raw values */
  dataKey: keyof TelemetryData | 'distanceToHome';
  /** Unit string (may be overridden by unitSystem) */
  unit: string;
  /** Unit string for imperial system */
  unitImperial?: string;
  /** Conversion factor for metric (applied to raw m/s values) */
  metricFactor?: number;
  /** Conversion factor for imperial (applied to raw m/s values) */
  imperialFactor?: number;
  /** Group this field belongs to for organization */
  group: 'altitude' | 'speed' | 'battery' | 'attitude' | 'gimbal' | 'rc' | 'gps' | 'velocity';
}
/** All available telemetry fields that can be plotted */
export const TELEMETRY_FIELDS: TelemetryFieldDef[] = [
  // Altitude group
  { id: 'height', label: 'telemetry.height', color: '#537bab', dataKey: 'height', unit: 'm', unitImperial: 'ft', metricFactor: 1, imperialFactor: 3.28084, group: 'altitude' },
  { id: 'vpsHeight', label: 'telemetry.vpsHeight', color: '#b17c57', dataKey: 'vpsHeight', unit: 'm', unitImperial: 'ft', metricFactor: 1, imperialFactor: 3.28084, group: 'altitude' },
  { id: 'altitude', label: 'telemetry.altitudeGps', color: '#6a9daa', dataKey: 'altitude', unit: 'm', unitImperial: 'ft', metricFactor: 1, imperialFactor: 3.28084, group: 'altitude' },

  // Speed group
  { id: 'speed', label: 'telemetry.speed', color: '#739b91', dataKey: 'speed', unit: 'km/h', unitImperial: 'mph', metricFactor: 3.6, imperialFactor: 2.236936, group: 'speed' },
  { id: 'velocityX', label: 'telemetry.xSpeed', color: '#ef4444', dataKey: 'velocityX', unit: 'km/h', unitImperial: 'mph', metricFactor: 3.6, imperialFactor: 2.236936, group: 'velocity' },
  { id: 'velocityY', label: 'telemetry.ySpeed', color: '#9b7caf', dataKey: 'velocityY', unit: 'km/h', unitImperial: 'mph', metricFactor: 3.6, imperialFactor: 2.236936, group: 'velocity' },
  { id: 'velocityZ', label: 'telemetry.zSpeed', color: '#79699a', dataKey: 'velocityZ', unit: 'km/h', unitImperial: 'mph', metricFactor: 3.6, imperialFactor: 2.236936, group: 'velocity' },

  // Battery group
  { id: 'battery', label: 'telemetry.batteryPercent', color: '#b18c50', dataKey: 'battery', unit: '%', group: 'battery' },
  { id: 'batteryVoltage', label: 'telemetry.voltage', color: '#668dc0', dataKey: 'batteryVoltage', unit: 'V', group: 'battery' },
  { id: 'batteryTemp', label: 'telemetry.temperature', color: '#e11d48', dataKey: 'batteryTemp', unit: '°C', unitImperial: '°F', group: 'battery' },

  { id: 'batteryCurrent', label: 'telemetry.batteryCurrent', color: '#b17c57', dataKey: 'batteryCurrent', unit: 'A', group: 'battery' },

  // Attitude group
  { id: 'pitch', label: 'telemetry.pitch', color: '#8c84a6', dataKey: 'pitch', unit: '°', group: 'attitude' },
  { id: 'roll', label: 'telemetry.roll', color: '#a87482', dataKey: 'roll', unit: '°', group: 'attitude' },
  { id: 'yaw', label: 'telemetry.yaw', color: '#5e958b', dataKey: 'yaw', unit: '°', group: 'attitude' },

  // Gimbal group
  { id: 'gimbalPitch', label: 'telemetry.gimbalPitch', color: '#b17c57', dataKey: 'gimbalPitch', unit: '°', group: 'gimbal' },
  { id: 'gimbalRoll', label: 'telemetry.gimbalRoll', color: '#10b981', dataKey: 'gimbalRoll', unit: '°', group: 'gimbal' },
  { id: 'gimbalYaw', label: 'telemetry.gimbalYaw', color: '#6a9daa', dataKey: 'gimbalYaw', unit: '°', group: 'gimbal' },

  // RC group
  { id: 'rcSignal', label: 'telemetry.rcSignal', color: '#22c55e', dataKey: 'rcSignal', unit: '%', group: 'rc' },
  { id: 'rcUplink', label: 'telemetry.rcUplink', color: '#9caa63', dataKey: 'rcUplink', unit: '%', group: 'rc' },
  { id: 'rcDownlink', label: 'telemetry.rcDownlink', color: '#0369a1', dataKey: 'rcDownlink', unit: '%', group: 'rc' },

  { id: 'rcAileron', label: 'flightDetails.stickAileron', color: '#537bab', dataKey: 'rcAileron', unit: '%', group: 'rc' },
  { id: 'rcElevator', label: 'flightDetails.stickElevator', color: '#739b91', dataKey: 'rcElevator', unit: '%', group: 'rc' },
  { id: 'rcThrottle', label: 'flightDetails.stickThrottle', color: '#b18c50', dataKey: 'rcThrottle', unit: '%', group: 'rc' },
  { id: 'rcRudder', label: 'flightDetails.stickRudder', color: '#8c84a6', dataKey: 'rcRudder', unit: '%', group: 'rc' },

  // GPS group
  { id: 'satellites', label: 'telemetry.gpsSatellites', color: '#6a91bb', dataKey: 'satellites', unit: '', group: 'gps' },
  { id: 'distanceToHome', label: 'telemetry.distToHome', color: '#10b981', dataKey: 'distanceToHome', unit: 'm', unitImperial: 'ft', metricFactor: 1, imperialFactor: 3.28084, group: 'gps' },

  // Cell Voltages (virtual field that expands to all available cells)
  { id: 'allCellVoltages', label: 'telemetry.cellVoltages', color: '#c3a365', dataKey: 'cellVoltages', unit: 'V', group: 'battery' },

  // Battery capacity group
  { id: 'batteryFullCapacity', label: 'telemetry.fullCapacity', color: '#6a9daa', dataKey: 'batteryFullCapacity', unit: 'mAh', group: 'battery' },
  { id: 'batteryRemainedCapacity', label: 'telemetry.remainedCapacity', color: '#f43f5e', dataKey: 'batteryRemainedCapacity', unit: 'mAh', group: 'battery' },
];

/** Get field definition by id */
export function getFieldDef(id: string): TelemetryFieldDef | undefined {
  return TELEMETRY_FIELDS.find(f => f.id === id);
}

/** Resolve which UnitSystem ('metric'|'imperial') applies to a given field based on granular prefs */
export function resolveUnitForField(field: TelemetryFieldDef, unitPrefs: UnitPreferences): UnitSystem | SpeedUnit {
  switch (field.group) {
    case 'altitude': return unitPrefs.altitude;
    case 'speed':
    case 'velocity': return unitPrefs.speed;
    case 'battery':
      // batteryTemp uses temperature pref; other battery fields are unit-agnostic
      if (field.id === 'batteryTemp') return unitPrefs.temperature;
      return 'metric'; // %, V, mAh — no conversion
    case 'gps':
      // distanceToHome uses distance pref; satellites is unit-agnostic
      if (field.id === 'distanceToHome') return unitPrefs.distance;
      return 'metric';
    default: return 'metric'; // attitude, rc — degrees/percent, no conversion
  }
}

/** Get data series for a field with unit conversion applied */
export function getFieldData(
  fieldId: string,
  data: TelemetryData,
  unitSystem: UnitSystem | SpeedUnit
): (number | null)[] {
  const field = getFieldDef(fieldId);
  if (!field) return [];

  // allCellVoltages is handled specially in createDynamicChart, not here
  if (fieldId === 'allCellVoltages') {
    return [];
  }

  // Special handling for distanceToHome (computed field)
  if (field.dataKey === 'distanceToHome') {
    const distances = computeDistanceToHomeSeries(data);
    const factor = unitSystem === 'imperial' ? (field.imperialFactor ?? 1) : (field.metricFactor ?? 1);
    return distances.map(v => v === null ? null : v * factor);
  }

  // Special handling for height - use altitude as fallback
  if (fieldId === 'height') {
    const hasHeight = data.height.some((val) => val !== null);
    const heightSource = hasHeight ? data.height : (data.altitude ?? []);
    const factor = unitSystem === 'imperial' ? (field.imperialFactor ?? 1) : (field.metricFactor ?? 1);
    return heightSource.map(v => v === null ? null : v * factor);
  }

  // Special handling for batteryTemp — °C→°F is affine, not a simple factor
  if (fieldId === 'batteryTemp') {
    const rawData = data.batteryTemp;
    if (!rawData || !Array.isArray(rawData)) return [];
    if (unitSystem === 'imperial') {
      return rawData.map(v => {
        if (v === null || v === undefined || Math.abs(v) < 1e-6) return null;
        return v * 9 / 5 + 32;
      });
    }
    return rawData.map(v => (v === null || v === undefined || Math.abs(v) < 1e-6) ? null : v);
  }

  // Special handling for battery percentage and voltage: ignore 0 values
  if (fieldId === 'battery' || fieldId === 'batteryVoltage') {
    const rawData = data[fieldId as ('battery' | 'batteryVoltage')];
    if (!rawData || !Array.isArray(rawData)) return [];
    return rawData.map(v => (v === null || v === undefined || v === 0) ? null : v);
  }

  // RC signal quality: treat 0 as unavailable/no sample for display.
  if (fieldId === 'rcSignal' || fieldId === 'rcUplink' || fieldId === 'rcDownlink') {
    const rawData = data[fieldId as ('rcSignal' | 'rcUplink' | 'rcDownlink')];
    if (!rawData || !Array.isArray(rawData)) return [];
    return rawData.map(v => (v === null || v === undefined || v === 0) ? null : v);
  }

  const rawData = data[field.dataKey as keyof TelemetryData];
  if (!rawData || !Array.isArray(rawData)) return [];

  // Apply unit conversion
  const factor = field.group === 'speed' || field.group === 'velocity'
    ? speedMultiplierFromMs(unitSystem as SpeedUnit)
    : (unitSystem === 'imperial' ? (field.imperialFactor ?? 1) : (field.metricFactor ?? 1));

  return (rawData as (number | null)[]).map(v =>
    v === null || v === undefined ? null : v * factor
  );
}

/** Get the unit string for a field based on unit system */
export function getFieldUnit(fieldId: string, unitSystem: UnitSystem | SpeedUnit): string {
  const field = getFieldDef(fieldId);
  if (!field) return '';
  if (field.group === 'speed' || field.group === 'velocity') {
    return speedUnitLabel(unitSystem as SpeedUnit);
  }
  return unitSystem === 'imperial' && field.unitImperial ? field.unitImperial : field.unit;
}
