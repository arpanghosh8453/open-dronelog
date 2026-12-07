import type { TFunction } from 'i18next';
import type { FlightMessage } from '@/types';

const batteryWarnings = new Set(['lowBattery', 'criticalBattery', 'returnBattery', 'landBattery']);
const rcButtons = new Set(['returnButton', 'shutterButton', 'recordButton', 'playbackButton', 'c1Button', 'c2Button']);
const gimbalModes = new Set(['Free', 'FPV', 'YawFollow', 'Unknown']);
const gimbalAxes = new Set(['pitch', 'roll', 'yaw']);

export function flightEventText(message: FlightMessage, t: TFunction): string | undefined {
  if (message.messageType !== 'info' || !message.code) return;
  const [event, detail] = message.code.split(':', 2);
  if (message.source === 'SmartBattery' && batteryWarnings.has(event) && (detail === 'active' || detail === 'cleared')) {
    return t(`flightEvents.${detail}`, { warning: t(`flightEvents.${event}`) });
  }
  if (message.source === 'RC' && rcButtons.has(event)) {
    return t('flightEvents.buttonPressed', { button: t(`flightEvents.${event}`) });
  }
  if (message.source === 'OSD' && event === 'flightMode' && detail) {
    return t('flightEvents.flightMode', { mode: detail });
  }
  if (message.source === 'Gimbal' && detail) {
    if (event === 'mode' && gimbalModes.has(detail)) {
      return t('flightEvents.gimbalModeChanged', { mode: t(`flightEvents.gimbalModes.${detail}`) });
    }
    if (event === 'axisLimit' && gimbalAxes.has(detail)) {
      return t('flightEvents.gimbalAxisLimit', { axis: t(`telemetry.${detail}`) });
    }
  }
}
