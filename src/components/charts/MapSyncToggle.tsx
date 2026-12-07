import { useTranslation } from 'react-i18next';
import { useFlightStore } from '@/stores/flightStore';

export function MapSyncToggle() {
  const { t } = useTranslation();
  const enabled = useFlightStore(state => state.mapSyncEnabled);
  const setEnabled = useFlightStore(state => state.setMapSyncEnabled);

  return (
    <button
      type="button"
      aria-pressed={enabled}
      onClick={() => setEnabled(!enabled)}
      className={`map-sync-toggle text-xs border rounded px-2 py-1 transition-colors ${enabled
        ? 'text-drone-accent border-drone-accent/50 bg-drone-accent/10'
        : 'text-gray-400 hover:text-white border-gray-700'
        }`}
    >
      <svg aria-hidden="true" className="w-3.5 h-3.5 inline-block mr-1 -mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path strokeLinecap="round" strokeLinejoin="round" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
      </svg>
      {t('telemetry.mapSync')}
    </button>
  );
}
