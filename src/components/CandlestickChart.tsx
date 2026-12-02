import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import type {
  Candle,
  FeedHealthStatus,
  Instrument,
  SmcSignalResult,
  Timeframe,
} from '../types/market';
import type { PaperPosition } from '../lib/paperTrading';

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
  paperPositions?: PaperPosition[];
}

const CHART_TIMEFRAMES: Timeframe[] = ['M1', 'M5', 'M15', 'M30', 'M45', 'H1', 'H2', 'H4', 'D1'];
const MIN_VISIBLE_BARS = 15;
const PRICE_SCALE_MIN = 0.3;
const PRICE_SCALE_MAX = 6;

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
  paperPositions = [],
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    active: boolean;
    mode: 'pan' | 'price-scale' | 'price-pan';
    startX: number;
    startY: number;
    startPan: number;
    startPriceScale: number;
    startPricePan: number;
  }>({
    active: false,
    mode: 'pan',
    startX: 0,
    startY: 0,
    startPan: 0,
    startPriceScale: 1,
    startPricePan: 0,
  });
  // Mirrors the view state synchronously so rapid wheel zoom events stay consistent.
  const viewRef = useRef<{ visibleCount: number; panOffset: number }>({
    visibleCount: 95,
    panOffset: 0,
  });
  const priceViewRef = useRef<{ priceScale: number; pricePanFrac: number }>({
    priceScale: 1,
    pricePanFrac: 0,
  });

  const [chartMode, setChartMode] = useState<'candles' | 'line'>('candles');
  const [showEma, setShowEma] = useState(true);
  const [showVol, setShowVol] = useState(true);
  const [showZones, setShowZones] = useState(true);
  const [showRsi, setShowRsi] = useState(false);
  const [showMacd, setShowMacd] = useState(false);
  const [visibleCount, setVisibleCount] = useState(95);
  const [panOffset, setPanOffset] = useState(0);
  const [priceScale, setPriceScale] = useState(1);
  const [pricePanFrac, setPricePanFrac] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [containerWidth, setContainerWidth] = useState(900);

  // Commit a new zoom/pan view, clamping to the available candles and keeping the ref in sync.
  const commitView = useCallback(
    (nextCount: number, nextPan: number) => {
      const total = candles.length;
      const upper = total || 180;
      const lower = Math.min(MIN_VISIBLE_BARS, upper);
      const vc = Math.min(upper, Math.max(lower, Math.round(nextCount)));
      const maxOlder = Math.max(0, total - vc);
      const minFuture = -(vc - 1);
      const p = Math.min(maxOlder, Math.max(minFuture, Math.round(nextPan)));
      viewRef.current = { visibleCount: vc, panOffset: p };
      setVisibleCount(vc);
      setPanOffset(p);
    },
    [candles.length]
  );

  // Commit a new vertical price scale/pan, clamping and keeping the ref in sync.
  const commitPrice = useCallback((nextScale: number, nextPan: number) => {
    const s = Math.min(PRICE_SCALE_MAX, Math.max(PRICE_SCALE_MIN, nextScale));
    const p = Math.min(2, Math.max(-2, nextPan));
    priceViewRef.current = { priceScale: s, pricePanFrac: p };
    setPriceScale(s);
    setPricePanFrac(p);
  }, []);

  // Keep the synchronous mirror aligned with the React state after every render.
  useEffect(() => {
    viewRef.current = { visibleCount, panOffset };
  }, [visibleCount, panOffset]);

  useEffect(() => {
    priceViewRef.current = { priceScale, pricePanFrac };
  }, [priceScale, pricePanFrac]);

  // Reset pan/price view only when switching instrument or timeframe (NEVER on live ticks!)
  useEffect(() => {
    viewRef.current = { ...viewRef.current, panOffset: 0 };
    priceViewRef.current = { priceScale: 1, pricePanFrac: 0 };
    setPanOffset(0);
    setPriceScale(1);
    setPricePanFrac(0);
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

  // TradingView-style wheel zoom: continuous, cursor-anchored, and it does not scroll the page.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      const total = candles.length;
      if (total === 0) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const plotW = Math.max(200, rect.width - 74);
      const rawX = e.clientX - rect.left;

      // Over the right price axis: vertical zoom (stretch/compress price) instead of time zoom.
      if (rawX > plotW) {
        const cur = priceViewRef.current;
        const nextScale = Math.min(
          PRICE_SCALE_MAX,
          Math.max(PRICE_SCALE_MIN, cur.priceScale * Math.exp(e.deltaY * 0.0015))
        );
        if (nextScale !== cur.priceScale) {
          priceViewRef.current = { priceScale: nextScale, pricePanFrac: cur.pricePanFrac };
          setPriceScale(nextScale);
        }
        return;
      }

      const cursorX = Math.min(plotW, Math.max(0, rawX));
      const frac = plotW > 0 ? cursorX / plotW : 0.5;

      const { visibleCount: curCount, panOffset: curPanRaw } = viewRef.current;
      const maxPanNow = Math.max(0, total - Math.min(curCount, total));
      const curPan = Math.min(curPanRaw, maxPanNow);
      const curEnd = total - curPan;
      const curStart = Math.max(0, curEnd - curCount);
      const cursorBar = curStart + frac * curCount;

      const upper = total || 180;
      const lower = Math.min(MIN_VISIBLE_BARS, upper);
      const zoomFactor = Math.exp(e.deltaY * 0.0015);
      const nextCount = Math.min(upper, Math.max(lower, Math.round(curCount * zoomFactor)));
      if (nextCount === curCount) return;

      let nextStart = cursorBar - frac * nextCount;
      let nextEnd = nextStart + nextCount;
      if (nextStart < 0) {
        nextStart = 0;
        nextEnd = nextCount;
      }
      if (nextEnd > total) {
        nextEnd = total;
        nextStart = total - nextCount;
      }
      const nextPan = Math.max(0, Math.min(total - nextCount, Math.round(total - nextEnd)));

      viewRef.current = { visibleCount: nextCount, panOffset: nextPan };
      setVisibleCount(nextCount);
      setPanOffset(nextPan);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [candles.length]);

  const dec = instrument === 'XAUUSD' ? 2 : 1;
  const total = candles.length;
  const vc = Math.max(1, Math.min(visibleCount, total || visibleCount));
  const maxOlderPan = Math.max(0, total - vc);
  const minFuturePan = -(vc - 1);
  const clampedPan = Math.max(minFuturePan, Math.min(maxOlderPan, panOffset));
  const windowEnd = total - clampedPan;
  const windowStart = windowEnd - vc;

  const slotCandle = (i: number): Candle | null => {
    const idx = windowStart + i;
    return idx >= 0 && idx < total ? candles[idx] : null;
  };

  const hoveredCandle = hoverIdx !== null ? slotCandle(hoverIdx) : null;
  const activeCandle = hoveredCandle ?? candles[total - 1] ?? undefined;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || total === 0) return;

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

    // Price scale (from candles that are actually inside the visible window)
    let minP = Infinity;
    let maxP = -Infinity;
    for (let i = 0; i < vc; i++) {
      const c = slotCandle(i);
      if (!c) continue;
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }
    if (!isFinite(minP) || !isFinite(maxP)) {
      const last = candles[total - 1];
      minP = last ? last.low : 0;
      maxP = last ? last.high : 1;
    }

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

    // Apply user vertical zoom (stretch/compress) around the auto-range center, then vertical pan.
    const autoCenter = (minP + maxP) / 2;
    const autoHalf = Math.max(0.0001, (maxP - minP) / 2);
    const scaledHalf = autoHalf * priceScale;
    const panShift = pricePanFrac * scaledHalf * 2;
    minP = autoCenter + panShift - scaledHalf;
    maxP = autoCenter + panShift + scaledHalf;

    const yForPrice = (p: number) =>
      topPad + ((maxP - p) / Math.max(0.0001, maxP - minP)) * mainH;

    const stepX = plotW / Math.max(1, vc);
    const candleW = Math.max(2, Math.min(22, stepX * 0.7));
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
    const timeStep = Math.max(8, Math.floor(vc / 6));
    for (let i = 0; i < vc; i += timeStep) {
      const c = slotCandle(i);
      if (!c) continue;
      const x = Math.round(xForIdx(i)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, topPad);
      ctx.lineTo(x, height - bottomAxisH);
      ctx.stroke();

      const dt = new Date(c.time * 1000);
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
        const rawStart = z.startIndex - windowStart;
        if (rawStart >= vc) continue;
        const startX = rawStart <= 0 ? 0 : xForIdx(rawStart);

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
      for (let i = 0; i < vc; i++) {
        const c = slotCandle(i);
        if (!c) continue;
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
      }
    } else {
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < vc; i++) {
        const c = slotCandle(i);
        if (!c) {
          started = false;
          continue;
        }
        const x = xForIdx(i);
        const y = yForPrice(c.close);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // EMAs 20 / 50 / 200
    if (showEma) {
      const drawEmaLine = (series: number[], color: string) => {
        if (series.length === 0) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < vc; i++) {
          const idx = windowStart + i;
          const val = idx >= 0 && idx < series.length ? series[idx] : null;
          if (val === null || !Number.isFinite(val)) {
            started = false;
            continue;
          }
          const x = xForIdx(i);
          const y = yForPrice(val);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      };
      drawEmaLine(smc.ema20, '#38BDF8');
      drawEmaLine(smc.ema50, '#F59E0B');
      drawEmaLine(smc.ema200, '#818CF8');
    }

    // Confirmed Chart Structure Markers
    for (const m of smc.chartMarkers) {
      const localIdx = m.index - windowStart;
      if (localIdx < 0 || localIdx >= vc) continue;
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

    // Open paper-trade levels (entry / SL / TP N / TP E) — taken exactly from the SMC signal
    const openPositions = paperPositions.filter((p) => p.status === 'OPEN');
    if (openPositions.length > 0) {
      ctx.font = '600 10px "JetBrains Mono", monospace';
      for (const pos of openPositions) {
        const levels: Array<{ price: number; color: string; label: string }> = [
          { price: pos.entry, color: 'rgba(56, 189, 248, 0.85)', label: `${pos.direction} ENTRY` },
          { price: pos.stopLoss, color: 'rgba(248, 113, 113, 0.85)', label: 'SL' },
          ...(pos.takeProfitConservative !== null
            ? [
                {
                  price: pos.takeProfitConservative,
                  color: 'rgba(251, 191, 36, 0.85)',
                  label: 'TP-K',
                },
              ]
            : []),
          { price: pos.takeProfit1, color: 'rgba(52, 211, 153, 0.7)', label: 'TP N' },
          { price: pos.takeProfit2, color: 'rgba(52, 211, 153, 0.9)', label: 'TP E' },
        ];
        for (const lvl of levels) {
          const y = yForPrice(lvl.price);
          if (y < topPad - 2 || y > topPad + mainH + 2) continue;
          ctx.strokeStyle = lvl.color;
          ctx.lineWidth = 1;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(plotW, y);
          ctx.stroke();
          ctx.setLineDash([]);

          const label = `${lvl.label} ${lvl.price.toFixed(dec)}`;
          const tw = ctx.measureText(label).width + 8;
          ctx.fillStyle = 'rgba(9, 14, 23, 0.78)';
          ctx.fillRect(4, y - 8, tw, 14);
          ctx.fillStyle = lvl.color;
          ctx.textAlign = 'left';
          ctx.fillText(label, 8, y + 2);
        }
      }
    }

    // Volume histogram
    let curSubTop = topPad + mainH + 8;
    if (showVol) {
      let maxVol = 1;
      for (let i = 0; i < vc; i++) {
        const c = slotCandle(i);
        if (c && c.volume > maxVol) maxVol = c.volume;
      }
      for (let i = 0; i < vc; i++) {
        const c = slotCandle(i);
        if (!c) continue;
        const x = xForIdx(i);
        const h = (c.volume / maxVol) * (volH - 8);
        ctx.fillStyle =
          c.close >= c.open ? 'rgba(16, 185, 129, 0.55)' : 'rgba(239, 68, 68, 0.55)';
        ctx.fillRect(x - candleW / 2, curSubTop + volH - h - 4, candleW, h);
      }
      curSubTop += volH;
    }

    // Optional RSI 14 sub-pane
    if (showRsi) {
      ctx.strokeStyle = '#1E293B';
      ctx.beginPath();
      ctx.moveTo(0, curSubTop);
      ctx.lineTo(plotW, curSubTop);
      ctx.stroke();

      ctx.strokeStyle = '#A78BFA';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      let lastRsi = 50;
      let started = false;
      for (let i = 0; i < vc; i++) {
        const idx = windowStart + i;
        const val = idx >= 0 && idx < smc.rsi14.length ? smc.rsi14[idx] : null;
        if (val === null || !Number.isFinite(val)) {
          started = false;
          continue;
        }
        lastRsi = val;
        const x = xForIdx(i);
        const y = curSubTop + 48 - (val / 100) * 42;
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.fillStyle = '#94A3B8';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText(`RSI 14: ${lastRsi.toFixed(1)}`, 6, curSubTop + 12);
      curSubTop += 58;
    }

    // Optional MACD sub-pane
    if (showMacd) {
      ctx.strokeStyle = '#1E293B';
      ctx.beginPath();
      ctx.moveTo(0, curSubTop);
      ctx.lineTo(plotW, curSubTop);
      ctx.stroke();

      let maxAbs = 0.0001;
      for (let i = 0; i < vc; i++) {
        const idx = windowStart + i;
        const v = idx >= 0 && idx < smc.macdHist.length ? smc.macdHist[idx] : null;
        if (v !== null && Number.isFinite(v)) maxAbs = Math.max(maxAbs, Math.abs(v));
      }
      const midY = curSubTop + 30;
      for (let i = 0; i < vc; i++) {
        const idx = windowStart + i;
        const v = idx >= 0 && idx < smc.macdHist.length ? smc.macdHist[idx] : null;
        if (v === null || !Number.isFinite(v)) continue;
        const x = xForIdx(i);
        const h = (v / maxAbs) * 20;
        ctx.fillStyle = v >= 0 ? 'rgba(16, 185, 129, 0.7)' : 'rgba(239, 68, 68, 0.7)';
        if (h >= 0) ctx.fillRect(x - candleW / 2, midY - h, candleW, h);
        else ctx.fillRect(x - candleW / 2, midY, candleW, -h);
      }
      ctx.fillStyle = '#94A3B8';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText('MACD (12,26,9)', 6, curSubTop + 12);
    }

    // Crosshair hover guide
    if (hoverIdx !== null && slotCandle(hoverIdx)) {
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
    candles,
    smc,
    vc,
    total,
    windowStart,
    chartMode,
    showEma,
    showVol,
    showZones,
    showRsi,
    showMacd,
    expanded,
    hoverIdx,
    containerWidth,
    priceScale,
    pricePanFrac,
    paperPositions,
    feedHealth,
    dec,
  ]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const plotW = Math.max(200, rect.width - 74);
    const x = e.clientX - rect.left;
    const onPriceAxis = x > plotW;
    const mode: 'pan' | 'price-scale' | 'price-pan' = onPriceAxis
      ? 'price-scale'
      : e.shiftKey
      ? 'price-pan'
      : 'pan';
    dragStateRef.current = {
      active: true,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      startPan: clampedPan,
      startPriceScale: priceScale,
      startPricePan: pricePanFrac,
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragStateRef.current.active = false;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const plotW = Math.max(200, rect.width - 74);
    const x = e.clientX - rect.left;
    if (x > plotW) commitPrice(1, 0);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const plotW = Math.max(200, rect.width - 74);
    const x = e.clientX - rect.left;
    const drag = dragStateRef.current;

    if (drag.active) {
      if (drag.mode === 'pan') {
        if (total > 0) {
          const dx = e.clientX - drag.startX;
          const stepX = plotW / Math.max(1, vc);
          const barShift = Math.round(dx / Math.max(3, stepX));
          const nextPan = Math.min(maxOlderPan, Math.max(minFuturePan, drag.startPan + barShift));
          commitView(visibleCount, nextPan);
        }
        const dy = e.clientY - drag.startY;
        if (dy !== 0) {
          commitPrice(
            drag.startPriceScale,
            drag.startPricePan + (dy / Math.max(120, rect.height)) * 1.5
          );
        }
      } else if (drag.mode === 'price-scale') {
        const dy = e.clientY - drag.startY;
        commitPrice(drag.startPriceScale * Math.exp(dy * 0.006), drag.startPricePan);
      } else if (drag.mode === 'price-pan') {
        const dy = e.clientY - drag.startY;
        commitPrice(
          drag.startPriceScale,
          drag.startPricePan + (dy / Math.max(120, rect.height)) * 1.5
        );
      }
    }

    e.currentTarget.style.cursor = drag.active
      ? drag.mode === 'price-scale'
        ? 'ns-resize'
        : 'grabbing'
      : x > plotW
      ? 'ns-resize'
      : 'crosshair';

    if (x < 0 || x > plotW || total === 0) {
      setHoverIdx(null);
      return;
    }
    const idx = Math.min(vc - 1, Math.max(0, Math.floor((x / plotW) * vc)));
    setHoverIdx(idx);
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
              onClick={() => commitView(visibleCount / 1.3, panOffset)}
              className="p-1.5 rounded bg-[#080C14] border border-[#1B2538] text-slate-300 hover:text-white"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="Zoom Out"
              onClick={() => commitView(visibleCount * 1.3, panOffset)}
              className="p-1.5 rounded bg-[#080C14] border border-[#1B2538] text-slate-300 hover:text-white"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="Auto Reset Pan & Zoom"
              onClick={() => {
                commitView(95, 0);
                commitPrice(1, 0);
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
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerMove={handlePointerMove}
          onPointerCancel={handlePointerUp}
          onDoubleClick={handleDoubleClick}
          onPointerLeave={(e) => {
            if (!e.currentTarget.hasPointerCapture?.(e.pointerId)) {
              dragStateRef.current.active = false;
            }
            e.currentTarget.style.cursor = '';
            setHoverIdx(null);
          }}
          className="block w-full cursor-crosshair active:cursor-grabbing select-none touch-none"
        />
      </div>
    </div>
  );
};
