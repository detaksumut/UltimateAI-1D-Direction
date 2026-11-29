import React, { useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import type {
  Candle,
  FeedHealthStatus,
  Instrument,
  SmcSignalResult,
  Timeframe,
} from '../types/market';

interface Props {
  instrument: Instrument;
  timeframe: Timeframe;
  timeframeUsed?: Timeframe;
  onTimeframeChange: (tf: Timeframe) => void;
  candles: Candle[];
  smc: SmcSignalResult;
  sourceLabel: string;
  changeAbs: number;
  changePct: number;
  feedHealth: FeedHealthStatus;
  lastMarketTimeIso: string;
}

const CHART_TIMEFRAMES: Timeframe[] = ['M1', 'M5', 'M15', 'M30', 'M45', 'H1', 'H2', 'H4', 'D1'];

export const CandlestickChart: React.FC<Props> = ({
  instrument,
  timeframe,
  timeframeUsed,
  onTimeframeChange,
  candles,
  smc,
  sourceLabel,
  changeAbs,
  changePct,
  feedHealth,
  lastMarketTimeIso,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{ active: boolean; startX: number; startPan: number }>({
    active: false,
    startX: 0,
    startPan: 0,
  });

  const [chartMode, setChartMode] = useState<'candles' | 'line'>('candles');
  const [showEma, setShowEma] = useState(true);
  const [showVol, setShowVol] = useState(true);
  const [showZones, setShowZones] = useState(true);
  const [showRsi, setShowRsi] = useState(false);
  const [showMacd, setShowMacd] = useState(false);
  const [visibleCount, setVisibleCount] = useState(95);
  const [panOffset, setPanOffset] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [containerWidth, setContainerWidth] = useState(900);

  // Reset panOffset only when switching instrument or timeframe (NEVER on live ticks!)
  useEffect(() => {
    setPanOffset(0);
    setHoverIdx(null);
  }, [instrument, timeframe]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    setContainerWidth(el.clientWidth || 900);
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setContainerWidth(Math.round(entry.contentRect.width));
        }
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const dec = instrument === 'XAUUSD' ? 2 : 1;
  const maxPan = Math.max(0, candles.length - Math.min(visibleCount, candles.length));
  const clampedPan = Math.min(panOffset, maxPan);
  const activeSliceEnd = Math.max(0, candles.length - clampedPan);
  const activeSliceStart = Math.max(0, activeSliceEnd - visibleCount);
  const visibleCandles = candles.slice(activeSliceStart, activeSliceEnd);

  const activeCandle =
    hoverIdx !== null && visibleCandles[hoverIdx]
      ? visibleCandles[hoverIdx]
      : visibleCandles[visibleCandles.length - 1];

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || visibleCandles.length === 0) return;

    const dpr = window.devicePixelRatio || 1;
    const width = containerWidth;
    const height = expanded ? 540 : 410;
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);

    // Only mutate canvas dimensions when layout actually changes to prevent tick-update flicker
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Clear background
    ctx.fillStyle = '#090E17';
    ctx.fillRect(0, 0, width, height);

    const rightAxisW = 74;
    const bottomAxisH = 24;
    const indicatorH = (showRsi ? 58 : 0) + (showMacd ? 58 : 0);
    const volH = showVol ? 56 : 0;
    const plotW = Math.max(200, width - rightAxisW);
    const mainH = Math.max(160, height - bottomAxisH - indicatorH - volH - 16);
    const topPad = 14;

    // Price scale
    let minP = Math.min(...visibleCandles.map((c) => c.low));
    let maxP = Math.max(...visibleCandles.map((c) => c.high));

    if (showZones) {
      for (const z of smc.zones) {
        if (z.top > minP - (maxP - minP) * 0.4 && z.bottom < maxP + (maxP - minP) * 0.4) {
          minP = Math.min(minP, z.bottom);
          maxP = Math.max(maxP, z.top);
        }
      }
    }
    const padP = (maxP - minP) * 0.08 || 1;
    minP -= padP;
    maxP += padP;

    const yForPrice = (p: number) =>
      topPad + ((maxP - p) / Math.max(0.0001, maxP - minP)) * mainH;

    const stepX = plotW / Math.max(1, visibleCandles.length);
    const candleW = Math.max(2, Math.min(11, stepX * 0.66));
    const xForIdx = (i: number) => i * stepX + stepX / 2;

    // Subtle gridlines
    ctx.strokeStyle = '#131D2E';
    ctx.lineWidth = 1;
    const gridRows = 6;
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    for (let g = 0; g <= gridRows; g++) {
      const p = minP + ((maxP - minP) * g) / gridRows;
      const y = Math.round(yForPrice(p)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();

      ctx.fillStyle = '#64748B';
      ctx.fillText(p.toFixed(dec), plotW + 8, y + 3);
    }

    // Vertical time gridlines
    const timeStep = Math.max(8, Math.floor(visibleCandles.length / 6));
    for (let i = 0; i < visibleCandles.length; i += timeStep) {
      const x = Math.round(xForIdx(i)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, topPad);
      ctx.lineTo(x, height - bottomAxisH);
      ctx.stroke();

      const dt = new Date(visibleCandles[i].time * 1000);
      const lbl = `${String(dt.getUTCHours()).padStart(2, '0')}:${String(dt.getUTCMinutes()).padStart(2, '0')}`;
      ctx.fillStyle = '#64748B';
      ctx.textAlign = 'center';
      ctx.fillText(lbl, x, height - 7);
    }

    // S&D Zones (1 concise label per zone, faded transparency on older tested zones)
    if (showZones) {
      let lastLabelY = -999;
      for (const z of smc.zones) {
        const yTop = yForPrice(z.top);
        const yBot = yForPrice(z.bottom);
        const boxH = Math.max(4, yBot - yTop);
        const startVisibleIdx = Math.max(0, z.startIndex - activeSliceStart);
        if (startVisibleIdx >= visibleCandles.length) continue;
        const startX = xForIdx(startVisibleIdx);

        const isFresh = z.status === 'FRESH';
        const fillAlpha = isFresh ? 0.12 : z.isRelevant ? 0.05 : 0.025;
        const strokeAlpha = isFresh ? 0.48 : z.isRelevant ? 0.22 : 0.12;

        ctx.fillStyle =
          z.kind === 'SUPPLY'
            ? `rgba(239, 68, 68, ${fillAlpha})`
            : `rgba(16, 185, 129, ${fillAlpha})`;
        ctx.fillRect(startX, yTop, plotW - startX, boxH);

        ctx.strokeStyle =
          z.kind === 'SUPPLY'
            ? `rgba(248, 113, 113, ${strokeAlpha})`
            : `rgba(52, 211, 153, ${strokeAlpha})`;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(startX, yTop);
        ctx.lineTo(plotW, yTop);
        ctx.moveTo(startX, yBot);
        ctx.lineTo(plotW, yBot);
        ctx.stroke();
        ctx.setLineDash([]);

        if (Math.abs(yTop - lastLabelY) > 15 && (isFresh || z.isRelevant)) {
          ctx.fillStyle =
            z.kind === 'SUPPLY'
              ? isFresh
                ? 'rgba(252, 165, 165, 0.9)'
                : 'rgba(252, 165, 165, 0.45)'
              : isFresh
              ? 'rgba(110, 231, 183, 0.9)'
              : 'rgba(110, 231, 183, 0.45)';
          ctx.font = '10px "JetBrains Mono", monospace';
          ctx.textAlign = 'right';
          ctx.fillText(z.shortLabel, plotW - 8, yTop + 11);
          lastLabelY = yTop;
        }
      }
    }

    // Candles or Line
    if (chartMode === 'candles') {
      visibleCandles.forEach((c, i) => {
        const x = xForIdx(i);
        const isUp = c.close >= c.open;
        const color = isUp ? '#10B981' : '#EF4444';

        ctx.strokeStyle = color;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(x, yForPrice(c.high));
        ctx.lineTo(x, yForPrice(c.low));
        ctx.stroke();

        const yO = yForPrice(c.open);
        const yC = yForPrice(c.close);
        const bodyTop = Math.min(yO, yC);
        const bodyH = Math.max(1.5, Math.abs(yC - yO));
        ctx.fillStyle = color;
        ctx.fillRect(x - candleW / 2, bodyTop, candleW, bodyH);
      });
    } else {
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      visibleCandles.forEach((c, i) => {
        const x = xForIdx(i);
        const y = yForPrice(c.close);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    // EMAs 20 / 50 / 200
    if (showEma) {
      const drawEmaLine = (series: number[], color: string) => {
        const slice = series.slice(activeSliceStart, activeSliceEnd);
        if (slice.length === 0) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        slice.forEach((val, i) => {
          const x = xForIdx(i);
          const y = yForPrice(val);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      };
      drawEmaLine(smc.ema20, '#38BDF8');
      drawEmaLine(smc.ema50, '#F59E0B');
      drawEmaLine(smc.ema200, '#818CF8');
    }

    // Confirmed Chart Structure Markers
    for (const m of smc.chartMarkers) {
      const localIdx = m.index - activeSliceStart;
      if (localIdx < 0 || localIdx >= visibleCandles.length) continue;
      const x = xForIdx(localIdx);
      const y = yForPrice(m.price);
      const isBull = m.type === 'BULL_BOS' || m.type === 'CHOCH_BULL';
      const badgeY = isBull ? Math.min(mainH + topPad - 16, y + 18) : Math.max(topPad + 18, y - 18);

      ctx.font = '600 10px "JetBrains Mono", monospace';
      const tw = ctx.measureText(m.label).width + 12;
      const bx = Math.min(plotW - tw - 4, Math.max(4, x - tw / 2));

      ctx.fillStyle = isBull ? 'rgba(16, 185, 129, 0.18)' : 'rgba(239, 68, 68, 0.18)';
      ctx.fillRect(bx, badgeY - 9, tw, 17);
      ctx.strokeStyle = isBull ? 'rgba(52, 211, 153, 0.65)' : 'rgba(248, 113, 113, 0.65)';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, badgeY - 9, tw, 17);

      ctx.fillStyle = isBull ? '#6EE7B7' : '#FCA5A5';
      ctx.textAlign = 'center';
      ctx.fillText(m.label, bx + tw / 2, badgeY + 3);
    }

    // LIVE BID line & right axis tag
    const bidY = Math.max(topPad + 6, Math.min(topPad + mainH - 6, yForPrice(smc.liveBid)));
    ctx.strokeStyle = feedHealth === 'LIVE' ? '#0EA5E9' : '#64748B';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(0, bidY);
    ctx.lineTo(plotW, bidY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = feedHealth === 'LIVE' ? '#0284C7' : '#475569';
    ctx.fillRect(plotW + 2, bidY - 10, rightAxisW - 4, 20);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(smc.liveBid.toFixed(dec), plotW + 6, bidY + 4);

    // Volume histogram
    let curSubTop = topPad + mainH + 8;
    if (showVol) {
      const maxVol = Math.max(...visibleCandles.map((c) => c.volume)) || 1;
      visibleCandles.forEach((c, i) => {
        const x = xForIdx(i);
        const h = (c.volume / maxVol) * (volH - 8);
        ctx.fillStyle =
          c.close >= c.open ? 'rgba(16, 185, 129, 0.55)' : 'rgba(239, 68, 68, 0.55)';
        ctx.fillRect(x - candleW / 2, curSubTop + volH - h - 4, candleW, h);
      });
      curSubTop += volH;
    }

    // Optional RSI 14 sub-pane
    if (showRsi) {
      ctx.strokeStyle = '#1E293B';
      ctx.beginPath();
      ctx.moveTo(0, curSubTop);
      ctx.lineTo(plotW, curSubTop);
      ctx.stroke();

      const rsiSlice = smc.rsi14.slice(activeSliceStart, activeSliceEnd);
      ctx.strokeStyle = '#A78BFA';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      rsiSlice.forEach((val, i) => {
        const x = xForIdx(i);
        const y = curSubTop + 48 - (val / 100) * 42;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.fillStyle = '#94A3B8';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText(`RSI 14: ${(rsiSlice[rsiSlice.length - 1] ?? 50).toFixed(1)}`, 6, curSubTop + 12);
      curSubTop += 58;
    }

    // Optional MACD sub-pane
    if (showMacd) {
      ctx.strokeStyle = '#1E293B';
      ctx.beginPath();
      ctx.moveTo(0, curSubTop);
      ctx.lineTo(plotW, curSubTop);
      ctx.stroke();

      const histSlice = smc.macdHist.slice(activeSliceStart, activeSliceEnd);
      const maxAbs = Math.max(0.0001, ...histSlice.map((v) => Math.abs(v)));
      const midY = curSubTop + 30;
      histSlice.forEach((v, i) => {
        const x = xForIdx(i);
        const h = (v / maxAbs) * 20;
        ctx.fillStyle = v >= 0 ? 'rgba(16, 185, 129, 0.7)' : 'rgba(239, 68, 68, 0.7)';
        if (h >= 0) ctx.fillRect(x - candleW / 2, midY - h, candleW, h);
        else ctx.fillRect(x - candleW / 2, midY, candleW, -h);
      });
      ctx.fillStyle = '#94A3B8';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText('MACD (12,26,9)', 6, curSubTop + 12);
    }

    // Crosshair hover guide
    if (hoverIdx !== null && visibleCandles[hoverIdx]) {
      const hx = Math.round(xForIdx(hoverIdx)) + 0.5;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.4)';
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(hx, topPad);
      ctx.lineTo(hx, height - bottomAxisH);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Separator for right price axis
    ctx.strokeStyle = '#1E293B';
    ctx.beginPath();
    ctx.moveTo(plotW + 0.5, 0);
    ctx.lineTo(plotW + 0.5, height);
    ctx.stroke();
  }, [
    visibleCandles,
    smc,
    chartMode,
    showEma,
    showVol,
    showZones,
    showRsi,
    showMacd,
    expanded,
    hoverIdx,
    activeSliceStart,
    activeSliceEnd,
    containerWidth,
    feedHealth,
    dec,
  ]);

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    dragStateRef.current = {
      active: true,
      startX: e.clientX,
      startPan: clampedPan,
    };
  };

  const handleMouseUp = () => {
    dragStateRef.current.active = false;
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const plotW = Math.max(200, rect.width - 74);

    if (dragStateRef.current.active && visibleCandles.length > 0) {
      const dx = e.clientX - dragStateRef.current.startX;
      const stepX = plotW / visibleCandles.length;
      const barShift = Math.round(dx / Math.max(4, stepX));
      const nextPan = Math.min(maxPan, Math.max(0, dragStateRef.current.startPan + barShift));
      setPanOffset(nextPan);
    }

    const x = e.clientX - rect.left;
    if (x < 0 || x > plotW || visibleCandles.length === 0) {
      setHoverIdx(null);
      return;
    }
    const idx = Math.min(
      visibleCandles.length - 1,
      Math.max(0, Math.floor((x / plotW) * visibleCandles.length))
    );
    setHoverIdx(idx);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
      const step = e.deltaY > 0 ? 10 : -10;
      setVisibleCount((n) => Math.min(candles.length || 180, Math.max(25, n + step)));
    } else if (Math.abs(e.deltaX) > 2) {
      const shift = e.deltaX > 0 ? -4 : 4;
      setPanOffset((p) => Math.min(maxPan, Math.max(0, p + shift)));
    }
  };

  const healthMeta: Record<
    FeedHealthStatus,
    { label: string; badgeClass: string; dotClass: string }
  > = {
    LIVE: {
      label: 'LIVE',
      badgeClass: 'border-emerald-500/40 bg-emerald-950/40 text-emerald-300',
      dotClass: 'bg-emerald-400 animate-pulse',
    },
    STALE: {
      label: 'STALE',
      badgeClass: 'border-amber-500/40 bg-amber-950/35 text-amber-300',
      dotClass: 'bg-amber-400',
    },
    DISCONNECTED: {
      label: 'DISCONNECTED',
      badgeClass: 'border-rose-500/40 bg-rose-950/40 text-rose-300',
      dotClass: 'bg-rose-400',
    },
    MARKET_CLOSED: {
      label: 'MARKET CLOSED',
      badgeClass: 'border-slate-600/60 bg-slate-900/70 text-amber-300',
      dotClass: 'bg-amber-400',
    },
  };

  const hm = healthMeta[feedHealth];
  const lastMktShort = lastMarketTimeIso
    ? `${lastMarketTimeIso.slice(0, 10)} ${lastMarketTimeIso.slice(11, 16)} UTC`
    : '—';

  return (
    <div className="bg-[#0B111C] border border-[#1B2538] rounded-md overflow-hidden">
      {/* Chart Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[#1B2538] bg-[#0E1523]">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-semibold text-slate-200 whitespace-nowrap">
            {instrument}
          </span>
          <span className="text-[11px] font-mono text-sky-400 whitespace-nowrap">
            {sourceLabel}
          </span>
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[10px] font-mono font-semibold rounded border whitespace-nowrap ${hm.badgeClass}`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${hm.dotClass}`} />
            {hm.label}
          </span>

          <div className="flex items-center gap-0.5 bg-[#080C14] p-0.5 rounded border border-[#1B2538] ml-1">
            {CHART_TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onTimeframeChange(tf)}
                className={`px-2 py-1 text-[11px] font-mono rounded transition-colors whitespace-nowrap shrink-0 ${
                  timeframe === tf
                    ? 'bg-sky-600 text-white font-semibold'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-0.5 bg-[#080C14] p-0.5 rounded border border-[#1B2538]">
            <button
              type="button"
              onClick={() => setChartMode('candles')}
              className={`px-2 py-1 text-[11px] rounded transition-colors whitespace-nowrap shrink-0 ${
                chartMode === 'candles'
                  ? 'bg-slate-700 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Candles
            </button>
            <button
              type="button"
              onClick={() => setChartMode('line')}
              className={`px-2 py-1 text-[11px] rounded transition-colors whitespace-nowrap shrink-0 ${
                chartMode === 'line'
                  ? 'bg-slate-700 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Line
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => setShowEma((v) => !v)}
            className={`px-2 py-1 text-[11px] font-mono rounded border whitespace-nowrap shrink-0 transition-colors ${
              showEma
                ? 'bg-sky-950/70 border-sky-500/50 text-sky-300'
                : 'bg-[#080C14] border-[#1B2538] text-slate-400'
            }`}
          >
            EMA 20/50/200
          </button>
          <button
            type="button"
            onClick={() => setShowVol((v) => !v)}
            className={`px-2 py-1 text-[11px] font-mono rounded border whitespace-nowrap shrink-0 transition-colors ${
              showVol
                ? 'bg-sky-950/70 border-sky-500/50 text-sky-300'
                : 'bg-[#080C14] border-[#1B2538] text-slate-400'
            }`}
          >
            Vol
          </button>
          <button
            type="button"
            onClick={() => setShowZones((v) => !v)}
            className={`px-2 py-1 text-[11px] font-mono rounded border whitespace-nowrap shrink-0 transition-colors ${
              showZones
                ? 'bg-emerald-950/70 border-emerald-500/50 text-emerald-300'
                : 'bg-[#080C14] border-[#1B2538] text-slate-400'
            }`}
          >
            S&D Zones
          </button>
          <button
            type="button"
            onClick={() => setShowRsi((v) => !v)}
            className={`px-2 py-1 text-[11px] font-mono rounded border whitespace-nowrap shrink-0 transition-colors ${
              showRsi
                ? 'bg-violet-950/70 border-violet-500/50 text-violet-300'
                : 'bg-[#080C14] border-[#1B2538] text-slate-400'
            }`}
          >
            RSI 14
          </button>
          <button
            type="button"
            onClick={() => setShowMacd((v) => !v)}
            className={`px-2 py-1 text-[11px] font-mono rounded border whitespace-nowrap shrink-0 transition-colors ${
              showMacd
                ? 'bg-amber-950/70 border-amber-500/50 text-amber-300'
                : 'bg-[#080C14] border-[#1B2538] text-slate-400'
            }`}
          >
            MACD
          </button>

          <div className="flex items-center gap-1 ml-1">
            <button
              type="button"
              title="Zoom In"
              onClick={() => setVisibleCount((n) => Math.max(25, n - 20))}
              className="p-1.5 rounded bg-[#080C14] border border-[#1B2538] text-slate-300 hover:text-white"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="Zoom Out"
              onClick={() => setVisibleCount((n) => Math.min(candles.length || 180, n + 20))}
              className="p-1.5 rounded bg-[#080C14] border border-[#1B2538] text-slate-300 hover:text-white"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="Auto Reset Pan & Zoom"
              onClick={() => {
                setVisibleCount(95);
                setPanOffset(0);
              }}
              className="p-1.5 rounded bg-[#080C14] border border-[#1B2538] text-slate-300 hover:text-white"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="Toggle Height"
              onClick={() => setExpanded((v) => !v)}
              className="p-1.5 rounded bg-[#080C14] border border-[#1B2538] text-slate-300 hover:text-white"
            >
              {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </div>

      {/* OHLCV + Bid/Ask Overlay Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-[#090E17] border-b border-[#131D2E] text-[11px] font-mono tabular-nums">
        <div className="flex items-center gap-3 flex-wrap">
          <span className="text-slate-400">
            {instrument} · {timeframe}
            {timeframeUsed && timeframeUsed !== timeframe ? ` (fallback ${timeframeUsed})` : ''}
          </span>
          {activeCandle ? (
            <>
              <span className="text-slate-300">
                O <span className="text-white">{activeCandle.open.toFixed(dec)}</span>
              </span>
              <span className="text-slate-300">
                H <span className="text-white">{activeCandle.high.toFixed(dec)}</span>
              </span>
              <span className="text-slate-300">
                L <span className="text-white">{activeCandle.low.toFixed(dec)}</span>
              </span>
              <span className="text-slate-300">
                C <span className="text-white">{activeCandle.close.toFixed(dec)}</span>
              </span>
              <span className={changeAbs >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {changeAbs >= 0 ? '+' : ''}
                {changeAbs.toFixed(dec)} ({changePct >= 0 ? '+' : ''}
                {changePct.toFixed(2)}%)
              </span>
              <span className="text-slate-400">Vol {activeCandle.volume.toFixed(1)}</span>
              <span className="text-[10px] text-slate-500">
                {activeCandle.isClosed === false ? '[FORMING]' : '[CLOSED]'}
              </span>
            </>
          ) : (
            <span className="text-slate-500">Memuat data candle...</span>
          )}
        </div>

        <div className="flex items-center gap-3">
          {feedHealth !== 'LIVE' && (
            <span className="text-[10px] text-amber-300">Last: {lastMktShort}</span>
          )}
          <span className="text-rose-400">BID {smc.liveBid.toFixed(dec)}</span>
          <span className="text-slate-500">Spread {smc.spread.toFixed(2)}</span>
          <span className="text-emerald-400">ASK {smc.liveAsk.toFixed(dec)}</span>
        </div>
      </div>

      {/* Canvas Viewport */}
      <div ref={containerRef} className="relative w-full">
        <canvas
          ref={canvasRef}
          onMouseDown={handleMouseDown}
          onMouseUp={handleMouseUp}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => {
            dragStateRef.current.active = false;
            setHoverIdx(null);
          }}
          onWheel={handleWheel}
          className="block w-full cursor-crosshair select-none"
        />
      </div>
    </div>
  );
};
