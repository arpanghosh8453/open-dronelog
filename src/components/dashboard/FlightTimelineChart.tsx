import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ReactECharts from 'echarts-for-react';
import { format, type EChartsOption, type LineSeriesOption } from 'echarts';
import { chartFontFamily, chartSeriesColors, getChartTheme } from '@/lib/chartTheme';
import { useFlightStore } from '@/stores/flightStore';
import { detailNumber } from './AdsbDialog';

const PIXELS_PER_SECOND = 2.5;
const LEFT_MARGIN = 62;
const RIGHT_MARGIN = 22;
const ZOOM_ID = 'flight-timeline';

interface FlightTimelineChartProps {
  series: LineSeriesOption[];
  duration: number;
  unit: string;
  markers: { xAxis: number; name?: string }[];
}

function elapsedTime(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}

export function FlightTimelineChart({ series, duration, unit, markers }: FlightTimelineChartProps) {
  const { t } = useTranslation();
  const locale = useFlightStore(state => state.locale);
  const themeMode = useFlightStore(state => state.themeMode);
  const viewport = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ReactECharts>(null);
  const drag = useRef<{ x: number; scrollLeft: number } | null>(null);
  const [width, setWidth] = useState(0);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const light = themeMode === 'light' || (themeMode === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches);
  const visibleDuration = Math.min(duration, Math.max(60, (width - LEFT_MARGIN - RIGHT_MARGIN) / PIXELS_PER_SECOND));
  const scrollDuration = duration - visibleDuration;
  const scrollWidth = Math.ceil(width + scrollDuration * PIXELS_PER_SECOND);
  const canScroll = width > 0 && scrollDuration > 0;

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const pan = useCallback(() => {
    const element = viewport.current;
    const chart = chartRef.current?.getEchartsInstance();
    if (!element || !chart || chart.isDisposed()) return;
    const range = element.scrollWidth - element.clientWidth;
    const progress = range > 0 ? Math.max(0, Math.min(1, element.scrollLeft / range)) : 0;
    const start = scrollDuration * progress;
    chart.dispatchAction({
      type: 'dataZoom',
      dataZoomId: ZOOM_ID,
      startValue: start,
      endValue: Math.min(duration, start + visibleDuration),
    });
    chart.dispatchAction({ type: 'updateAxisPointer', currTrigger: 'leave' });
  }, [duration, scrollDuration, visibleDuration]);

  useEffect(pan, [pan]);

  const option = useMemo<EChartsOption>(() => {
    const theme = getChartTheme(light);
    return {
      animation: false,
      color: chartSeriesColors,
      textStyle: { fontFamily: chartFontFamily, color: theme.text },
      aria: { enabled: true },
      tooltip: {
        trigger: 'axis',
        confine: true,
        backgroundColor: theme.background,
        borderColor: theme.border,
        textStyle: { color: theme.text },
        formatter: params => {
          const points = Array.isArray(params) ? params : [params];
          if (!points.length) return '';
          const time = 'axisValue' in points[0] ? Number(points[0].axisValue) : 0;
          const lines = [`<strong>${elapsedTime(time)}</strong>`];
          const seen = new Set<number | undefined>();
          for (const point of points) {
            if (seen.has(point.seriesIndex)) continue;
            seen.add(point.seriesIndex);
            const marker = typeof point.marker === 'string' ? point.marker : '';
            const value = Array.isArray(point.value) ? point.value[1] : undefined;
            lines.push(`${marker}${format.encodeHTML(point.seriesName ?? '')} <strong>${detailNumber(value, 3, locale)}</strong>`);
          }
          return lines.join('<br>');
        },
      },
      grid: { left: LEFT_MARGIN, right: RIGHT_MARGIN, top: 28, bottom: 54 },
      legend: { show: false, selected: Object.fromEntries(series.map(line => [String(line.name), !hidden.has(String(line.name))])) },
      xAxis: {
        type: 'value',
        min: 0,
        max: duration,
        name: t('flightDetails.time'),
        nameLocation: 'middle',
        nameGap: 30,
        nameTextStyle: { color: theme.label },
        minInterval: 1,
        axisLabel: { color: theme.label, formatter: elapsedTime, hideOverlap: true },
        splitLine: { lineStyle: { color: theme.grid } },
      },
      yAxis: {
        type: 'value',
        scale: true,
        name: unit,
        nameTextStyle: { color: theme.label },
        axisLabel: { color: theme.label, formatter: value => detailNumber(value, 3, locale) },
        splitLine: { lineStyle: { color: theme.grid } },
      },
      dataZoom: [{
        id: ZOOM_ID,
        type: 'inside',
        xAxisIndex: 0,
        filterMode: 'none',
        disabled: true,
      }],
      series: series.map((line, index) => index === 0 ? {
        ...line,
        markLine: { silent: true, symbol: 'none', label: { show: false }, tooltip: { show: false }, data: markers },
      } : line),
    };
  }, [duration, hidden, light, locale, markers, series, t, unit]);

  return (
    <>
      <div
        ref={viewport}
        className="detail-chart-scroll"
        role="region"
        tabIndex={canScroll ? 0 : undefined}
        aria-label={t('flightDetails.scrollTimeline')}
        onScroll={pan}
      >
        <div
          className="detail-chart-track"
          style={{ width: canScroll ? scrollWidth : '100%' }}
        >
          <div
            className="detail-chart-viewport"
            data-scrollable={canScroll}
            style={{ width: width || '100%' }}
            onPointerDown={event => {
              if (event.pointerType !== 'mouse' || event.button !== 0 || !canScroll || !viewport.current) return;
              drag.current = { x: event.clientX, scrollLeft: viewport.current.scrollLeft };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={event => {
              if (drag.current && viewport.current) {
                viewport.current.scrollLeft = drag.current.scrollLeft + drag.current.x - event.clientX;
              }
            }}
            onLostPointerCapture={() => { drag.current = null; }}
          >
            <ReactECharts option={option} ref={chartRef} onChartReady={pan} className="detail-chart" style={{ height: 310 }} />
          </div>
        </div>
      </div>
      {series.length > 1 && (
        <div className="detail-chart-legend" role="group" aria-label={t('flightDetails.measurement')}>
          {series.map((line, index) => {
            const name = String(line.name);
            return (
              <button key={line.id} type="button" aria-pressed={!hidden.has(name)} onClick={() => {
                setHidden(current => {
                  const next = new Set(current);
                  if (next.has(name)) next.delete(name);
                  else next.add(name);
                  return next;
                });
              }}>
                <span aria-hidden="true" style={{ backgroundColor: chartSeriesColors[index % chartSeriesColors.length] }} />
                {name}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
