import React from 'react';
import ReactDOM from 'react-dom/client';
import { setWorkerUrl } from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { ViewerApp } from './ViewerApp';
import '@/index.css';
import '@/styles/mobile.css';
import '@/styles/theme.css';
import '@/i18n';

// MapLibre 6 requires a bundled worker URL before either map is rendered.
setWorkerUrl(maplibreWorkerUrl);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ViewerApp />
  </React.StrictMode>
);
