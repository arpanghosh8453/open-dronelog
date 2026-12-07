import { isImperialSpeedUnit, speedMultiplierFromMs, speedUnitLabel, type UnitPreferences } from './utils';

const fixedUnits: Record<string, string> = {
  voltage: 'V',
  cellVoltages: 'V',
  chargeLevel: '%',
  current: 'A',
  currentCapacity: 'mAh',
  fullCapacity: 'mAh',
  remainingEnergy: 'Wh',
  usefulTime: 's',
  goHomeTime: 's',
  landTime: 's',
  goHomeBattery: '%',
  landBattery: '%',
};

/** Display conversion only. Native samples and export metadata stay in SI units. */
export function flightDetailUnit(field: string, prefs: UnitPreferences) {
  if (field === 'temperature') return { factor: prefs.temperature === 'imperial' ? 1.8 : 1, offset: prefs.temperature === 'imperial' ? 32 : 0, unit: prefs.temperature === 'imperial' ? '°F' : '°C' };
  if (field === 'windSpeed' || field === 'speed') {
    const speed = field === 'windSpeed' ? (isImperialSpeedUnit(prefs.speed) ? 'mph' : 'kmh') : prefs.speed;
    return { factor: speedMultiplierFromMs(speed), offset: 0, unit: speedUnitLabel(speed) };
  }
  if (['altitude', 'relativeAltitude'].includes(field)) return { factor: prefs.altitude === 'imperial' ? 3.28084 : 1, offset: 0, unit: prefs.altitude === 'imperial' ? 'ft' : 'm' };
  if (field.startsWith('std')) {
    const imperial = (field === 'stdAltitude' ? prefs.altitude : prefs.distance) === 'imperial';
    return { factor: imperial ? 39.37007874 : 1000, offset: 0, unit: imperial ? 'in' : 'mm' };
  }
  if (field === 'distance' || field.endsWith('Distance')) return { factor: prefs.distance === 'imperial' ? 3.28084 : 1, offset: 0, unit: prefs.distance === 'imperial' ? 'ft' : 'm' };
  return { factor: 1, offset: 0, unit: fixedUnits[field] ?? '' };
}
