import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { FlightDataResponse } from '@/types';
import { useFlightStore } from '@/stores/flightStore';
import { FlightStats } from '@/components/dashboard/FlightStats';
import { FlightDetailsPanel } from '@/components/dashboard/FlightDetailsPanel';
import { FlightMessagesModal } from '@/components/dashboard/FlightMessagesModal';
import { TelemetryCharts } from '@/components/charts/TelemetryCharts';
import { FlightMap } from '@/components/map/FlightMap';
import { parseLog } from './api';

/** Upload one log, then show the same flight view as the app's Flights tab. */
export function ViewerApp() {
  const { t } = useTranslation();
  const { unitPrefs, themeMode } = useFlightStore();
  const [flight, setFlight] = useState<FlightDataResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    useFlightStore.getState().setThemeMode(themeMode);
  }, [themeMode]);

  const loadFile = async (file: File) => {
    setIsLoading(true);
    setError(null);
    try {
      setFlight(await parseLog(file));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="h-full flex flex-col bg-drone-dark">
      <header className="flex items-center justify-between px-4 py-2 border-b border-gray-700 bg-drone-secondary">
        <h1 className="font-semibold text-white">{t('app.title')}</h1>
        {flight && (
          <button type="button" className="btn-secondary text-sm" onClick={() => setFlight(null)}>
            {t('importer.importFlightLog')}
          </button>
        )}
      </header>
      <main className="flex-1 min-h-0">
        {isLoading ? (
          <Centered>{t('dashboard.loadingFlightData')}</Centered>
        ) : flight ? (
          <FlightView data={flight} unitPrefs={unitPrefs} themeMode={themeMode} />
        ) : (
          <DropZone onFile={loadFile} error={error} />
        )}
      </main>
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="h-full flex items-center justify-center p-4 text-gray-400">{children}</div>;
}

function DropZone({ onFile, error }: { onFile: (file: File) => void; error: string | null }) {
  const { t } = useTranslation();
  const [isDragging, setIsDragging] = useState(false);

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) onFile(file);
  };

  return (
    <Centered>
      <label
        className={`card w-full max-w-lg p-10 flex flex-col items-center gap-4 text-center cursor-pointer border-2 border-dashed ${isDragging ? 'border-drone-primary' : 'border-gray-600'}`}
        onDragOver={event => { event.preventDefault(); setIsDragging(true); }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={onDrop}
      >
        <span className="text-lg font-semibold text-white">{t('importer.importFlightLog')}</span>
        <span className="text-gray-400">{isDragging ? t('importer.dropFileHere') : 'DJI .txt, Litchi / Airdata / DroneDeploy .csv'}</span>
        <span className="btn-primary">{t('importer.browse')}</span>
        {error && <span className="text-red-400 text-sm break-words">{error}</span>}
        <input
          type="file"
          className="hidden"
          onChange={event => {
            const file = event.target.files?.[0];
            if (file) onFile(file);
          }}
        />
      </label>
    </Centered>
  );
}

interface FlightViewProps {
  data: FlightDataResponse;
  unitPrefs: ReturnType<typeof useFlightStore.getState>['unitPrefs'];
  themeMode: ReturnType<typeof useFlightStore.getState>['themeMode'];
}

/** Same components and order as the Flights tab in Dashboard.tsx, without its resizable panels. */
function FlightView({ data, unitPrefs, themeMode }: FlightViewProps) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showMessages, setShowMessages] = useState(false);
  const environmentSamples = data.details?.samples.filter(sample => sample.kind === 'environment');
  const messages = data.messages ?? [];

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto overflow-x-hidden">
      <FlightStats data={data} />
      <div className="flex flex-col lg:flex-row gap-4 p-4">
        <section className="card flex flex-col lg:w-1/2 h-[720px] overflow-hidden">
          <h2 className="p-3 border-b border-gray-700 font-semibold text-white">{t('dashboard.telemetryData')}</h2>
          <div className="flex-1 min-h-0 overflow-y-auto p-2">
            <TelemetryCharts data={data.telemetry} unitPrefs={unitPrefs} startTime={data.flight.startTime} />
          </div>
        </section>
        <section className="card flex flex-col lg:w-1/2 h-[720px] overflow-hidden">
          <div className="px-3 py-2.5 border-b border-gray-700 flex items-center justify-between">
            <h2 className="font-semibold text-white">{t('dashboard.flightPath')}</h2>
            {messages.length > 0 && (
              <button type="button" className="text-sm text-gray-400 hover:text-white" onClick={() => setShowMessages(true)}>
                {t('dashboard.viewFlightMessages')} ({messages.length})
              </button>
            )}
          </div>
          <div className="flex-1 min-h-0 relative">
            <FlightMap
              flightId={data.flight.id}
              track={data.track}
              homeLat={data.flight.homeLat}
              homeLon={data.flight.homeLon}
              durationSecs={data.flight.durationSecs}
              telemetry={data.telemetry}
              environmentSamples={environmentSamples}
              themeMode={themeMode}
              messages={data.messages}
            />
          </div>
        </section>
      </div>
      <FlightDetailsPanel
        data={data}
        environmentSamples={environmentSamples}
        onRetryEnvironment={() => {}}
        onOpenFlight={() => {}}
        flightScrollRef={scrollRef}
      />
      {showMessages && (
        <FlightMessagesModal
          isOpen
          onClose={() => setShowMessages(false)}
          messages={messages}
          flightStartTime={data.flight.startTime ?? null}
        />
      )}
    </div>
  );
}
