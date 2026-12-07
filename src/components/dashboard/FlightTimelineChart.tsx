import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ReactECharts from 'echarts-for-react';
import { format, type ECharts, type EChartsOption, type LineSeriesOption } from 'echarts';
import { chartFontFamily, chartSeriesColors, getChartTheme } from '@/lib/chartTheme';
import { useFlightStore } from '@/stores/flightStore';
import { detailNumber } from './AdsbDialog';

const PIXELS_PER_SECOND = 2.5;
const LEFT_MARGIN = 62;
const RIGHT_MARGIN = 22;
const TOP_MARGIN = 28;
const ZOOM_ID = 'flight-timeline';
const CHART_STYLE = { height: 310 };

export type TimelinePoint = [time: number, value: number | null, tooltipDetail?: string];
export type TimelineSeries = LineSeriesOption & { id: string; name: string; data: TimelinePoint[] };

interface FlightTimelineChartProps {
  series: TimelineSeries[];
  duration: number;
  unit: string;
  markers: { xAxis: number; name?: string }[];
  replayTimes: number[];
}

export function getReplayTime(progress: number, times: number[], duration: number): number {
  const last = times.length - 1;
  if (last < 1) return progress * duration;
  if (progress >= 1) return duration;
  // Interpolate the timestamps at the same fractional sample index used by map replay.
  const index = progress * last;
  const lower = Math.floor(index);
  const start = lower === 0 ? 0 : times[lower];
  const end = lower + 1 === last ? duration : times[lower + 1];
  return start + (end - start) * (index - lower);
}

function nearestPoint(points: TimelinePoint[], time: number): TimelinePoint | undefined {
  let first = 0;
  let end = points.length;
  while (first < end) {
    const mid = Math.floor((first + end) / 2);
    if (points[mid][0] < time) first = mid + 1;
    else end = mid;
  }
  const previous = points[first - 1];
  const next = points[first];
  if (previous && (!next || time - previous[0] <= next[0] - time)) return previous;
  return next;
}

function tooltipValue(value: unknown, detail: unknown, locale: string): string {
  const number = detailNumber(value, 3, locale);
  return typeof detail === 'string' && detail ? `${number} (${format.encodeHTML(detail)})` : number;
}

function elapsedTime(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}

export function FlightTimelineChart({ series, duration, unit, markers, replayTimes }: FlightTimelineChartProps) {
  const { t } = useTranslation();
  const locale = useFlightStore(state => state.locale);
  const themeMode = useFlightStore(state => state.themeMode);
  const replayTime = useFlightStore(state => state.mapSyncEnabled
    ? getReplayTime(state.mapReplayProgress, replayTimes, duration) : null);
  const syncing = replayTime !== null;
  const viewport = useRef<HTMLDivElement>(null);
  const [chart, setChart] = useState<ECharts>();
  const renderedWindow = useRef<{ chart: ECharts; start: number; end: number } | null>(null);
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

  const updateTimeline = useCallback((time: number | null) => {
    const element = viewport.current;
    if (!element || !width || !chart || chart.isDisposed()) return;
    if (chart.getWidth() !== width) chart.resize({ width });
    const range = element.scrollWidth - element.clientWidth;
    if (time !== null && scrollDuration > 0) {
      const centeredStart = Math.max(0, Math.min(scrollDuration, time - visibleDuration / 2));
      element.scrollLeft = range * centeredStart / scrollDuration;
    }
    const progress = range > 0 ? Math.max(0, Math.min(1, element.scrollLeft / range)) : 0;
    const start = scrollDuration * progress;
    const end = Math.min(duration, start + visibleDuration);
    const previous = renderedWindow.current;
    // Scroll positions are rounded to pixels. Reuse the window until it moves.
    if (previous?.chart !== chart || previous.start !== start || previous.end !== end) {
      chart.dispatchAction({ type: 'dataZoom', dataZoomId: ZOOM_ID, startValue: start, endValue: end });
      renderedWindow.current = { chart, start, end };
    }
    if (time === null) {
      chart.dispatchAction({ type: 'updateAxisPointer', currTrigger: 'leave' });
      return;
    }

    const x = chart.convertToPixel({ xAxisIndex: 0 }, time);
    const y = TOP_MARGIN + 4;
    chart.dispatchAction({
      type: 'updateAxisPointer', x, y,
      axesInfo: [{ axisDim: 'x', axisIndex: 0, value: time }],
    });
    // Find a value for each visible series, including series sampled at different times.
    const lines = [`<strong>${elapsedTime(time)}</strong>`];
    series.forEach((line, index) => {
      if (hidden.has(line.name)) return;
      const marker = format.getTooltipMarker(chartSeriesColors[index % chartSeriesColors.length]);
      const point = nearestPoint(line.data, time);
      const value = tooltipValue(point?.[1], point?.[2], locale);
      lines.push(`${marker}${format.encodeHTML(line.name)} <strong>${value}</strong>`);
    });
    chart.dispatchAction({ type: 'showTip', x, y, tooltip: { formatter: () => lines.join('<br>') } });
  }, [chart, duration, hidden, locale, scrollDuration, series, visibleDuration, width]);

  const option = useMemo<EChartsOption>(() => {
    const theme = getChartTheme(light);
    return {
      animation: false,
      color: chartSeriesColors,
      textStyle: { fontFamily: chartFontFamily, color: theme.text },
      aria: { enabled: true },
      axisPointer: { triggerOn: syncing ? 'none' : 'mousemove|click' },
      tooltip: {
        trigger: syncing ? 'item' : 'axis',
        triggerOn: syncing ? 'none' : 'mousemove|click|mousewheel',
        transitionDuration: syncing ? 0 : 0.4,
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
            const data = Array.isArray(point.value) ? point.value : undefined;
            const value = tooltipValue(data?.[1], data?.[2], locale);
            lines.push(`${marker}${format.encodeHTML(point.seriesName ?? '')} <strong>${value}</strong>`);
          }
          return lines.join('<br>');
        },
      },
      grid: { left: LEFT_MARGIN, right: RIGHT_MARGIN, top: TOP_MARGIN, bottom: 54 },
      legend: { show: false, selected: Object.fromEntries(series.map(line => [line.name, !hidden.has(line.name)])) },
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
        axisPointer: {
          show: syncing ? true : 'auto',
          snap: !syncing,
          triggerTooltip: !syncing,
          animation: false,
          label: { show: false },
        },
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
  }, [duration, hidden, light, locale, markers, series, syncing, t, unit]);

  useEffect(() => updateTimeline(replayTime), [option, replayTime, updateTimeline]);

  return (
    <>
      <div
        ref={viewport}
        className="detail-chart-scroll"
        data-syncing={syncing}
        role="region"
        tabIndex={canScroll ? (syncing ? -1 : 0) : undefined}
        aria-label={t('flightDetails.scrollTimeline')}
        onScroll={() => { if (!syncing) updateTimeline(null); }}
      >
        <div
          className="detail-chart-track"
          style={{ width: canScroll ? scrollWidth : '100%' }}
        >
          <div
            className="detail-chart-viewport"
            data-scrollable={canScroll && !syncing}
            style={{ width: width || '100%' }}
            onPointerDown={event => {
              if (syncing || event.pointerType !== 'mouse' || event.button !== 0 || !canScroll || !viewport.current) return;
              drag.current = { x: event.clientX, scrollLeft: viewport.current.scrollLeft };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={event => {
              if (!syncing && drag.current && viewport.current) {
                viewport.current.scrollLeft = drag.current.scrollLeft + drag.current.x - event.clientX;
              }
            }}
            onLostPointerCapture={() => { drag.current = null; }}
          >
            <ReactECharts option={option} onChartReady={setChart} className="detail-chart" style={CHART_STYLE} />
          </div>
        </div>
      </div>
      {series.length > 1 && (
        <div className="detail-chart-legend" role="group" aria-label={t('flightDetails.measurement')}>
          {series.map(({ id, name }, index) => {
            return (
              <button key={id} type="button" aria-pressed={!hidden.has(name)} onClick={() => {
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
