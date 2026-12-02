import type {
  Candle,
  ChartMarker,
  ExternalFactorItem,
  FeedHealthStatus,
  Instrument,
  LargeTradeActivity,
  MtfConditionRow,
  MtfDeltaBucket,
  OrderBookSnapshot,
  SessionScheduleConfig,
  SmcDataQuality,
  SmcFairValueGap,
  SmcMarketStructureInfo,
  SmcConservativeTargetSource,
  SmcOrderBlock,
  SmcSetupStage,
  SmcSetupType,
  SmcSignalResult,
  SmcTrendAlignmentLabel,
  SupplyDemandZone,
  Timeframe,
  Trade1DSignalResult,
} from '../../types/market';
import { analyzeSessionConflict } from './sessionConflictEngine';
import { analyzeSessionLiquidity } from './sessionLiquidityEngine';
import type { ConfigurableSessionSchedule } from './trade1dEngine';

// =========================================================================
// Indicator Helpers (Preserved for Chart Overlay & MTF Table Compatibility)
// =========================================================================
function calcEma(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcRsi(values: number[], period = 14): number[] {
  if (values.length < period + 1) return values.map(() => 50);
  const out: number[] = new Array(values.length).fill(50);
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const gain = diff >= 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function calcMacd(values: number[]) {
  const ema12 = calcEma(values, 12);
  const ema26 = calcEma(values, 26);
  const macdLine = values.map((_, i) => ema12[i] - ema26[i]);
  const macdSignal = calcEma(macdLine, 9);
  const macdHist = macdLine.map((v, i) => v - macdSignal[i]);
  return { macdLine, macdSignal, macdHist };
}

function calcAtr(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  const slice = trs.slice(-period);
  return slice.length > 0 ? slice.reduce((a, b) => a + b, 0) / slice.length : 0;
}

function detectStructuralBiasRow(
  candles: Candle[],
  sourceLabel: string,
  tf: MtfConditionRow['timeframe']
): MtfConditionRow {
  const closed = candles.filter((c) => c.isClosed !== false);
  const series = closed.length >= 25 ? closed : candles;
  if (series.length < 20) {
    return { timeframe: tf, bias: 'SIDEWAYS', rsi14: 50, sourceLabel };
  }
  const closes = series.map((c) => c.close);
  const rsi = calcRsi(closes, 14);
  const lastRsi = Number((rsi[rsi.length - 1] ?? 50).toFixed(1));
  const struct = analyzeSwingStructure(series, 'XAUUSD');
  let bias: MtfConditionRow['bias'] = 'SIDEWAYS';
  if (
    struct.ltfStructure === 'BULLISH_BOS' ||
    struct.ltfStructure === 'BULLISH_CHOCH' ||
    struct.ltfStructure === 'BULLISH_MSS'
  ) {
    bias = 'BULLISH';
  } else if (
    struct.ltfStructure === 'BEARISH_BOS' ||
    struct.ltfStructure === 'BEARISH_CHOCH' ||
    struct.ltfStructure === 'BEARISH_MSS'
  ) {
    bias = 'BEARISH';
  }
  return { timeframe: tf, bias, rsi14: lastRsi, sourceLabel };
}

// =========================================================================
// Closed-Candle Market Structure, Displacement, FVG & Order Block Engine
// =========================================================================
interface PivotPoint {
  index: number;
  time: number;
  price: number;
  kind: 'HIGH' | 'LOW';
}

interface InternalStructureAnalysis {
  htfTrend: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  ltfStructure: SmcMarketStructureInfo['ltfStructure'];
  structureDirection: 'BULLISH' | 'BEARISH' | 'NONE';
  structureEventTimeSec: number | null;
  displacementDetected: boolean;
  displacementDirection: 'BULLISH' | 'BEARISH' | 'NONE';
  displacementMagnitudeAtr: number;
  displacementTimeSec: number | null;
  fvgs: SmcFairValueGap[];
  orderBlocks: SmcOrderBlock[];
  zones: SupplyDemandZone[];
  markers: ChartMarker[];
  chartMarkers: ChartMarker[];
  lastSwingHigh: number | null;
  lastSwingLow: number | null;
  swingHighPrices: number[];
  swingLowPrices: number[];
  atr: number;
}

function analyzeSwingStructure(
  closedCandles: Candle[],
  instrument: Instrument
): InternalStructureAnalysis {
  const zones: SupplyDemandZone[] = [];
  const markers: ChartMarker[] = [];
  const chartMarkers: ChartMarker[] = [];
  const fvgs: SmcFairValueGap[] = [];
  const orderBlocks: SmcOrderBlock[] = [];

  if (closedCandles.length < 15) {
    return {
      htfTrend: 'SIDEWAYS',
      ltfStructure: 'RANGING',
      structureDirection: 'NONE',
      structureEventTimeSec: null,
      displacementDetected: false,
      displacementDirection: 'NONE',
      displacementMagnitudeAtr: 0,
      displacementTimeSec: null,
      fvgs,
      orderBlocks,
      zones,
      markers,
      chartMarkers,
      lastSwingHigh: null,
      lastSwingLow: null,
      swingHighPrices: [],
      swingLowPrices: [],
      atr: 0,
    };
  }

  const decimals = instrument === 'XAUUSD' ? 2 : 1;
  const atr = calcAtr(closedCandles, 14);
  const avgBody =
    closedCandles
      .slice(-30)
      .reduce((a, c) => a + Math.abs(c.close - c.open), 0) /
    Math.min(30, closedCandles.length);

  // 1. Fractal Pivot Highs & Lows (k = 2 closed bars each side -> strictly non-repainting once right 2 bars close)
  const pivots: PivotPoint[] = [];
  const startPivotIdx = Math.max(2, closedCandles.length - 100);
  for (let i = startPivotIdx; i < closedCandles.length - 2; i++) {
    const h = closedCandles[i].high;
    const l = closedCandles[i].low;
    const isSwingHigh =
      h > closedCandles[i - 1].high &&
      h >= closedCandles[i - 2].high &&
      h > closedCandles[i + 1].high &&
      h >= closedCandles[i + 2].high;
    const isSwingLow =
      l < closedCandles[i - 1].low &&
      l <= closedCandles[i - 2].low &&
      l < closedCandles[i + 1].low &&
      l <= closedCandles[i + 2].low;

    if (isSwingHigh) {
      pivots.push({ index: i, time: closedCandles[i].time, price: h, kind: 'HIGH' });
    }
    if (isSwingLow) {
      pivots.push({ index: i, time: closedCandles[i].time, price: l, kind: 'LOW' });
    }
  }

  const swingHighs = pivots.filter((p) => p.kind === 'HIGH');
  const swingLows = pivots.filter((p) => p.kind === 'LOW');
  const lastSwingHigh = swingHighs[swingHighs.length - 1]?.price ?? null;
  const lastSwingLow = swingLows[swingLows.length - 1]?.price ?? null;

  // HTF/Series Swing Trend from last two highs and two lows (pure price structure, NOT EMA!)
  let htfTrend: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' = 'SIDEWAYS';
  if (swingHighs.length >= 2 && swingLows.length >= 2) {
    const h1 = swingHighs[swingHighs.length - 2].price;
    const h2 = swingHighs[swingHighs.length - 1].price;
    const l1 = swingLows[swingLows.length - 2].price;
    const l2 = swingLows[swingLows.length - 1].price;
    if (h2 > h1 && l2 > l1) htfTrend = 'BULLISH';
    else if (h2 < h1 && l2 < l1) htfTrend = 'BEARISH';
  }

  // 2. Real BOS / CHoCH / MSS on Closed Candles breaking confirmed pivot levels
  let priorTrend: 'BULL' | 'BEAR' | null = null;
  let ltfStructure: SmcMarketStructureInfo['ltfStructure'] = 'RANGING';
  let structureDirection: 'BULLISH' | 'BEARISH' | 'NONE' = 'NONE';
  let structureEventTimeSec: number | null = null;
  let lastMarkerIdx = -999;

  // Track pivot breaks sequentially on the most recent 65 closed candles
  const scanStart = Math.max(5, closedCandles.length - 65);
  const brokenPivotIndices = new Set<number>();

  for (let i = scanStart; i < closedCandles.length; i++) {
    const cur = closedCandles[i];
    const body = Math.abs(cur.close - cur.open);
    const range = Math.max(cur.high - cur.low, 0.0001);
    const bodyRatio = body / range;
    const isStrongDisplacement =
      bodyRatio >= 0.48 && (atr > 0 ? body >= atr * 0.85 : body >= avgBody * 1.45);

    // Most recent un-broken swing high/low formed at least 2 bars prior to i
    const activeHighPivot = [...swingHighs]
      .reverse()
      .find((p) => p.index <= i - 2 && !brokenPivotIndices.has(p.index));
    const activeLowPivot = [...swingLows]
      .reverse()
      .find((p) => p.index <= i - 2 && !brokenPivotIndices.has(p.index));

    if (activeHighPivot && cur.close > activeHighPivot.price && cur.close > cur.open) {
      brokenPivotIndices.add(activeHighPivot.index);
      const isChoch = priorTrend === 'BEAR';
      const isMss = isChoch && isStrongDisplacement;
      ltfStructure = isMss ? 'BULLISH_MSS' : isChoch ? 'BULLISH_CHOCH' : 'BULLISH_BOS';
      structureDirection = 'BULLISH';
      structureEventTimeSec = cur.time;

      if (i - lastMarkerIdx >= 4) {
        chartMarkers.push({
          id: `smc_bull_${i}`,
          index: i,
          time: cur.time,
          price: cur.low,
          type: isChoch ? 'CHOCH_BULL' : 'BULL_BOS',
          label: isMss ? 'BULLISH MSS' : isChoch ? 'BULLISH CHoCH' : 'BULLISH BOS',
        });
        markers.push({
          id: `m_bull_${i}`,
          index: i,
          time: cur.time,
          price: cur.low,
          type: isChoch ? 'CHOCH_BULL' : 'BULL_BOS',
          label: isMss ? 'BULLISH MSS' : isChoch ? 'BULLISH CHoCH' : 'BULLISH BOS',
        });
        lastMarkerIdx = i;
      }
      priorTrend = 'BULL';
    } else if (activeLowPivot && cur.close < activeLowPivot.price && cur.close < cur.open) {
      brokenPivotIndices.add(activeLowPivot.index);
      const isChoch = priorTrend === 'BULL';
      const isMss = isChoch && isStrongDisplacement;
      ltfStructure = isMss ? 'BEARISH_MSS' : isChoch ? 'BEARISH_CHOCH' : 'BEARISH_BOS';
      structureDirection = 'BEARISH';
      structureEventTimeSec = cur.time;

      if (i - lastMarkerIdx >= 4) {
        chartMarkers.push({
          id: `smc_bear_${i}`,
          index: i,
          time: cur.time,
          price: cur.high,
          type: isChoch ? 'CHOCH_BEAR' : 'SELL_BOS',
          label: isMss ? 'BEARISH MSS' : isChoch ? 'BEARISH CHoCH' : 'BEARISH BOS',
        });
        markers.push({
          id: `m_bear_${i}`,
          index: i,
          time: cur.time,
          price: cur.high,
          type: isChoch ? 'CHOCH_BEAR' : 'SELL_BOS',
          label: isMss ? 'BEARISH MSS' : isChoch ? 'BEARISH CHoCH' : 'BEARISH BOS',
        });
        lastMarkerIdx = i;
      }
      priorTrend = 'BEAR';
    }
  }

  // 3. Recent Displacement Detection on Closed Candles (last 10 closed bars)
  // Pick strongest impulse displacement (prioritizing displacements aligned with active structural break)
  let displacementDetected = false;
  let displacementDirection: 'BULLISH' | 'BEARISH' | 'NONE' = 'NONE';
  let displacementMagnitudeAtr = 0;
  let displacementTimeSec: number | null = null;
  let bestDispScore = -1;

  const dispWindowStart = Math.max(0, closedCandles.length - 10);
  for (let i = closedCandles.length - 1; i >= dispWindowStart; i--) {
    const c = closedCandles[i];
    const body = Math.abs(c.close - c.open);
    const rng = Math.max(c.high - c.low, 0.0001);
    const bodyRatio = body / rng;
    const atrMult = atr > 0 ? body / atr : body / Math.max(0.0001, avgBody);

    // Single-bar or 2-bar consecutive displacement
    const prev = i > 0 ? closedCandles[i - 1] : null;
    const twoBarSameDir =
      prev !== null &&
      Math.sign(c.close - c.open) === Math.sign(prev.close - prev.open) &&
      c.close !== c.open;
    const twoBarBody = twoBarSameDir ? body + Math.abs(prev!.close - prev!.open) : body;
    const twoBarAtrMult = atr > 0 ? twoBarBody / atr : twoBarBody / Math.max(0.0001, avgBody);

    if (
      (bodyRatio >= 0.5 && atrMult >= 1.05) ||
      (twoBarSameDir && twoBarAtrMult >= 1.65 && bodyRatio >= 0.42)
    ) {
      const dir: 'BULLISH' | 'BEARISH' = c.close > c.open ? 'BULLISH' : 'BEARISH';
      const mag = Number(Math.max(atrMult, twoBarAtrMult * 0.6).toFixed(2));
      const alignBonus = structureDirection !== 'NONE' && dir === structureDirection ? 1.5 : 0;
      const rankScore = mag + alignBonus;
      if (rankScore > bestDispScore) {
        bestDispScore = rankScore;
        displacementDetected = true;
        displacementDirection = dir;
        displacementMagnitudeAtr = mag;
        displacementTimeSec = c.time;
      }
    }
  }

  // 4. Fair Value Gap (FVG) Detection on Closed 3-Candle Sequences (last 45 closed bars)
  const fvgScanStart = Math.max(1, closedCandles.length - 45);
  for (let i = fvgScanStart; i < closedCandles.length - 1; i++) {
    const left = closedCandles[i - 1];
    const mid = closedCandles[i];
    const right = closedCandles[i + 1];
    const minGap = atr > 0 ? atr * 0.08 : 0;

    // Bullish FVG: left.high < right.low with bullish impulse middle bar
    if (right.low > left.high + minGap && mid.close > mid.open) {
      const top = right.low;
      const bottom = left.high;
      let mitigated = false;
      let invalidated = false;
      for (let j = i + 2; j < closedCandles.length; j++) {
        if (closedCandles[j].low <= top) mitigated = true;
        if (closedCandles[j].close < bottom) {
          invalidated = true;
          break;
        }
      }
      if (!invalidated) {
        fvgs.push({
          id: `fvg_bull_${mid.time}`,
          direction: 'BULLISH',
          top,
          bottom,
          midpoint: Number(((top + bottom) / 2).toFixed(decimals)),
          createdAtSec: mid.time,
          mitigated,
          valid: !invalidated,
        });
      }
    }

    // Bearish FVG: right.high < left.low with bearish impulse middle bar
    if (left.low > right.high + minGap && mid.close < mid.open) {
      const top = left.low;
      const bottom = right.high;
      let mitigated = false;
      let invalidated = false;
      for (let j = i + 2; j < closedCandles.length; j++) {
        if (closedCandles[j].high >= bottom) mitigated = true;
        if (closedCandles[j].close > top) {
          invalidated = true;
          break;
        }
      }
      if (!invalidated) {
        fvgs.push({
          id: `fvg_bear_${mid.time}`,
          direction: 'BEARISH',
          top,
          bottom,
          midpoint: Number(((top + bottom) / 2).toFixed(decimals)),
          createdAtSec: mid.time,
          mitigated,
          valid: !invalidated,
        });
      }
    }
  }

  // 5. Institutional Order Block (OB) Detection + Chart Supply/Demand Zone Mapping
  const obScanStart = Math.max(4, closedCandles.length - 80);
  for (let i = obScanStart; i < closedCandles.length - 2; i++) {
    const c = closedCandles[i];
    const next1 = closedCandles[i + 1];
    const next2 = closedCandles[i + 2];
    const impulseBull =
      next1.close > next1.open &&
      (next1.close > c.high || (next2.close > next2.open && next2.close > c.high)) &&
      Math.abs(next1.close - next1.open) + Math.abs(next2.close - next2.open) >
        Math.max(avgBody * 2.1, atr * 1.3);
    const impulseBear =
      next1.close < next1.open &&
      (next1.close < c.low || (next2.close < next2.open && next2.close < c.low)) &&
      Math.abs(next1.close - next1.open) + Math.abs(next2.close - next2.open) >
        Math.max(avgBody * 2.1, atr * 1.3);

    if (impulseBear && c.close >= c.open) {
      const top = c.high;
      const bottom = Math.min(c.open, c.close);
      let tests = 0;
      let invalidated = false;
      for (let j = i + 3; j < closedCandles.length; j++) {
        if (closedCandles[j].high >= bottom && closedCandles[j].low <= top) tests++;
        if (closedCandles[j].close > top) {
          invalidated = true;
          break;
        }
      }
      if (!invalidated) {
        orderBlocks.push({
          id: `ob_bear_${c.time}`,
          direction: 'BEARISH',
          top,
          bottom,
          originTimeSec: c.time,
          status: tests === 0 ? 'FRESH' : 'MITIGATED',
          hasDisplacement: true,
        });
        if (zones.filter((z) => z.kind === 'SUPPLY').length < 3) {
          zones.push({
            id: `sup_${i}`,
            kind: 'SUPPLY',
            status: tests === 0 ? 'FRESH' : 'TESTED',
            testCount: tests,
            top,
            bottom,
            startIndex: i,
            label:
              tests === 0
                ? `FRESH BEAR OB [$${bottom.toFixed(decimals)} - $${top.toFixed(decimals)}]`
                : `MITIGATED BEAR OB (${tests}x) [$${bottom.toFixed(decimals)} - $${top.toFixed(decimals)}]`,
            shortLabel: tests === 0 ? 'FRESH OB' : `OB (${tests}x)`,
            isRelevant: tests <= 2,
          });
        }
      }
    }

    if (impulseBull && c.close <= c.open) {
      const top = Math.max(c.open, c.close);
      const bottom = c.low;
      let tests = 0;
      let invalidated = false;
      for (let j = i + 3; j < closedCandles.length; j++) {
        if (closedCandles[j].low <= top && closedCandles[j].high >= bottom) tests++;
        if (closedCandles[j].close < bottom) {
          invalidated = true;
          break;
        }
      }
      if (!invalidated) {
        orderBlocks.push({
          id: `ob_bull_${c.time}`,
          direction: 'BULLISH',
          top,
          bottom,
          originTimeSec: c.time,
          status: tests === 0 ? 'FRESH' : 'MITIGATED',
          hasDisplacement: true,
        });
        if (zones.filter((z) => z.kind === 'DEMAND').length < 3) {
          zones.push({
            id: `dem_${i}`,
            kind: 'DEMAND',
            status: tests === 0 ? 'FRESH' : 'TESTED',
            testCount: tests,
            top,
            bottom,
            startIndex: i,
            label:
              tests === 0
                ? `FRESH BULL OB [$${bottom.toFixed(decimals)} - $${top.toFixed(decimals)}]`
                : `MITIGATED BULL OB (${tests}x) [$${bottom.toFixed(decimals)} - $${top.toFixed(decimals)}]`,
            shortLabel: tests === 0 ? 'FRESH OB' : `OB (${tests}x)`,
            isRelevant: tests <= 2,
          });
        }
      }
    }
  }

  return {
    htfTrend,
    ltfStructure,
    structureDirection,
    structureEventTimeSec,
    displacementDetected,
    displacementDirection,
    displacementMagnitudeAtr,
    displacementTimeSec,
    fvgs,
    orderBlocks,
    zones,
    markers: markers.slice(-6),
    chartMarkers: chartMarkers.slice(-4),
    lastSwingHigh,
    lastSwingLow,
    swingHighPrices: swingHighs.map((p) => p.price),
    swingLowPrices: swingLows.map((p) => p.price),
    atr,
  };
}

// =========================================================================
// JINI Three-Tier Targets: Conservative (TP-K) / Normative (TP1) / Extreme (TP2)
// =========================================================================
export interface ConservativeTargetResult {
  price: number;
  distance: number;
  source: SmcConservativeTargetSource;
}

/**
 * Conservative target (TP-K). Defaults to 1.0R, prefers the nearest valid internal
 * swing inside [0.8R, TP1], then clamps to [0.8R, TP1 - 0.2R]. Uses the same risk
 * unit (entry -> stop loss) as TP1/TP2 so all R multiples share one basis.
 */
export function computeConservativeTarget(args: {
  direction: 'BUY' | 'SELL';
  entry: number;
  risk: number;
  takeProfit1: number;
  internalSwings?: number[];
  decimals?: number;
}): ConservativeTargetResult {
  const { direction, entry, takeProfit1 } = args;
  const dec = args.decimals ?? 2;
  const dir = direction === 'BUY' ? 1 : -1;
  const risk = Math.abs(args.risk);
  const tp1Distance = (takeProfit1 - entry) * dir;
  const minDistance = risk * 0.8;
  const maxDistance = tp1Distance - risk * 0.2;

  let distance = risk * 1.0;
  let source: SmcConservativeTargetSource = 'DEFAULT_1R';

  const candidates = (args.internalSwings ?? [])
    .map((price) => (price - entry) * dir)
    .filter(
      (d) => Number.isFinite(d) && d >= minDistance && d <= tp1Distance
    )
    .sort((a, b) => a - b);

  if (candidates.length > 0) {
    distance = candidates[0];
    source = 'INTERNAL_SWING';
  }

  if (distance < minDistance) {
    distance = minDistance;
    source = 'CLAMPED_MIN';
  }
  if (distance > maxDistance) {
    distance = maxDistance;
    source = 'CLAMPED_MAX';
  }

  const price = entry + dir * distance;
  return {
    price: Number(price.toFixed(dec)),
    distance: Number(distance.toFixed(dec)),
    source,
  };
}

// =========================================================================
// Main SMC Session-Based Intelligence Engine
// =========================================================================
export function computeSmcSignal(params: {
  instrument: Instrument;
  timeframe: Timeframe;
  candles: Candle[];
  dailyCandles: Candle[];
  h4Candles: Candle[];
  h1Candles: Candle[];
  m15Candles: Candle[];
  m5Candles: Candle[];
  liveBid: number;
  liveAsk: number;
  spread: number;
  sourceLabel: string;
  feedHealth?: FeedHealthStatus;
  // Optional Order Flow, Macro & Daily Context (Daily Direction is NEVER a gatekeeper!)
  mtfDeltaBuckets?: MtfDeltaBucket[];
  orderBook?: OrderBookSnapshot;
  largeTrades?: LargeTradeActivity;
  openInterest?: Trade1DSignalResult['openInterest'];
  fundingRate?: Trade1DSignalResult['fundingRate'];
  externalFactors?: ExternalFactorItem[];
  dailyDirection?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'INSUFFICIENT_DATA' | null;
  nowMs?: number;
  marketStatus?: 'OPEN' | 'CLOSED';
  lastMarketTimeIso?: string;
  scheduleConfig?: SessionScheduleConfig | ConfigurableSessionSchedule;
}): SmcSignalResult {
  const {
    instrument,
    timeframe,
    candles,
    dailyCandles,
    h4Candles,
    h1Candles,
    m15Candles,
    m5Candles,
    liveBid,
    liveAsk,
    spread,
    sourceLabel,
    feedHealth,
    mtfDeltaBuckets = [],
    orderBook,
    largeTrades,
    openInterest,
    fundingRate,
    externalFactors = [],
    dailyDirection = null,
    nowMs,
    marketStatus,
    lastMarketTimeIso,
    scheduleConfig,
  } = params;

  const dec = instrument === 'XAUUSD' ? 2 : 1;
  const spotMid = liveBid > 0 && liveAsk > 0 ? (liveBid + liveAsk) / 2 : liveBid || liveAsk || 0;

  // Strictly enforce closed-candle structure analysis (prevents repainting on live forming bars!)
  const closedActiveCandles = candles.filter((c) => c.isClosed !== false);
  const lastRaw = candles[candles.length - 1] ?? null;
  const hasUnclosedTrailingBar = Boolean(lastRaw && lastRaw.isClosed === false);
  const effectiveClosed =
    closedActiveCandles.length >= 15 ? closedActiveCandles : candles;
  const lastClosedBar = effectiveClosed[effectiveClosed.length - 1] ?? null;
  const effectiveNowMs =
    nowMs ??
    (lastClosedBar ? lastClosedBar.time * 1000 : Date.now());

  // Technical indicator arrays preserved for chart overlay compatibility
  const closes = candles.map((c) => c.close);
  const ema20 = calcEma(closes, 20);
  const ema50 = calcEma(closes, 50);
  const ema200 = calcEma(closes, 200);
  const rsi14 = calcRsi(closes, 14);
  const { macdLine, macdSignal, macdHist } = calcMacd(closes);

  const mtfRows: MtfConditionRow[] = [
    detectStructuralBiasRow(dailyCandles, sourceLabel, 'D1'),
    detectStructuralBiasRow(h4Candles, sourceLabel, 'H4'),
    detectStructuralBiasRow(h1Candles, sourceLabel, 'H1'),
    detectStructuralBiasRow(m15Candles, sourceLabel, 'M15'),
    detectStructuralBiasRow(m5Candles, sourceLabel, 'M5'),
  ];

  // 1. Session Handover & Institutional Conflict Intelligence
  const conflictAnalysis = analyzeSessionConflict({
    instrument,
    dailyCandles,
    h1Candles,
    m15Candles,
    m5Candles,
    spotPrice: spotMid || lastClosedBar?.close || 0,
    nowMs: effectiveNowMs,
    marketStatus,
    lastMarketTimeIso,
    sourceLabel,
    scheduleConfig,
    mtfDeltaBuckets,
    orderBook,
    largeTrades,
    openInterest,
    fundingRate,
    externalFactors,
  });

  // 2. Inter-Session Liquidity Pools & Confirmed Sweep/Reclaim Intelligence
  const liquiditySourceCandles =
    m5Candles.length >= 25
      ? m5Candles
      : m15Candles.length >= 20
      ? m15Candles
      : candles;
  const liquidityAnalysis = analyzeSessionLiquidity({
    instrument,
    candles: liquiditySourceCandles,
    dailyCandles,
    conflictAnalysis,
  });

  // 3. Closed-Candle Market Structure, Displacement, FVG & OB
  const struct = analyzeSwingStructure(effectiveClosed, instrument);
  // Also examine M5/M15 execution timeframe structure if user is viewing a higher TF (e.g., H1)
  const closedM5 = m5Candles.filter((c) => c.isClosed !== false);
  const closedM15 = m15Candles.filter((c) => c.isClosed !== false);
  const execCandles =
    timeframe === 'M1' || timeframe === 'M5' || timeframe === 'M15'
      ? effectiveClosed
      : closedM5.length >= 20
      ? closedM5
      : closedM15.length >= 20
      ? closedM15
      : effectiveClosed;
  const execStruct =
    execCandles === effectiveClosed ? struct : analyzeSwingStructure(execCandles, instrument);

  // HTF structural trend from H4/H1 closed swing pivots
  const h4Closed = h4Candles.filter((c) => c.isClosed !== false);
  const h1Closed = h1Candles.filter((c) => c.isClosed !== false);
  const htfStruct = analyzeSwingStructure(
    h4Closed.length >= 20 ? h4Closed : h1Closed.length >= 20 ? h1Closed : effectiveClosed,
    instrument
  );

  // 4. Add Sweep marker to chartMarkers/markers if confirmed liquidity event occurred
  const primaryLiq = liquidityAnalysis.primaryEvent;
  const combinedMarkers = [...struct.markers];
  if (primaryLiq.detected && primaryLiq.confirmed && primaryLiq.levelPrice !== null) {
    const lastIdx = Math.max(0, effectiveClosed.length - 1);
    combinedMarkers.push({
      id: `liq_${primaryLiq.levelType}_${lastIdx}`,
      index: lastIdx,
      time: lastClosedBar?.time ?? Math.floor(effectiveNowMs / 1000),
      price: primaryLiq.sweepExtremePrice ?? primaryLiq.levelPrice,
      type: 'SWEEP',
      label: `${primaryLiq.levelType} ${primaryLiq.eventType === 'FAILED_BREAKOUT' ? 'FAILED BO' : 'SWEEP'}`,
    });
  }

  const slice20 = effectiveClosed.slice(-20);
  const swingHigh20 =
    slice20.length > 0 ? Math.max(...slice20.map((c) => c.high)) : liveAsk;
  const swingLow20 =
    slice20.length > 0 ? Math.min(...slice20.map((c) => c.low)) : liveBid;

  const nearestSupply = struct.zones
    .filter((z) => z.kind === 'SUPPLY' && z.bottom >= liveBid)
    .sort((a, b) => a.bottom - b.bottom)[0];
  const nearestDemand = struct.zones
    .filter((z) => z.kind === 'DEMAND' && z.top <= liveAsk)
    .sort((a, b) => b.top - a.top)[0];

  const r1Level = nearestSupply
    ? nearestSupply.bottom
    : liquidityAnalysis.levels.nearestBsl ?? swingHigh20;
  const s1Level = nearestDemand
    ? nearestDemand.top
    : liquidityAnalysis.levels.nearestSsl ?? swingLow20;

  // =========================================================================
  // 5. SMC Setup Evaluation & Lifecycle Gate (NO Daily-Direction Locking!)
  // =========================================================================
  const { sessionContext, orderFlowEvidence, absorptionBias, flowDirectionBias, handoverReversalBias } =
    conflictAnalysis;

  // Determine active structure & displacement direction across active & execution TFs
  const activeStructDir: 'BULLISH' | 'BEARISH' | 'NONE' =
    execStruct.structureDirection !== 'NONE'
      ? execStruct.structureDirection
      : struct.structureDirection;
  const activeLtfLabel =
    execStruct.ltfStructure !== 'RANGING' ? execStruct.ltfStructure : struct.ltfStructure;
  const activeDisplacementDir: 'BULLISH' | 'BEARISH' | 'NONE' =
    execStruct.displacementDetected
      ? execStruct.displacementDirection
      : struct.displacementDirection;
  const activeDisplacementDetected =
    execStruct.displacementDetected || struct.displacementDetected;
  const activeDisplacementAtr = Math.max(
    execStruct.displacementMagnitudeAtr,
    struct.displacementMagnitudeAtr
  );

  // Score candidate direction (BUY vs SELL) strictly from SMC + Liquidity + Session Conflict
  let candidateSide: 'BUY' | 'SELL' | 'NONE' = 'NONE';
  let setupType: SmcSetupType = 'NONE';

  // Priority 1: Confirmed Liquidity Sweep / Failed Breakout / Reclaim
  if (primaryLiq.detected && primaryLiq.confirmed) {
    if (primaryLiq.side === 'BUY_SIDE_LIQUIDITY') {
      candidateSide = 'SELL';
      if (primaryLiq.levelType === 'ASIA_HIGH') setupType = 'LONDON_SWEEP_ASIA_HIGH_REVERSAL';
      else if (primaryLiq.levelType === 'LONDON_HIGH') setupType = 'NY_REVERSAL_OF_LONDON';
      else if (primaryLiq.levelType === 'PDH') setupType = 'PDH_PDL_LIQUIDITY_SWEEP';
      else if (primaryLiq.levelType === 'EQH') setupType = 'EQUAL_HIGHS_LOWS_SWEEP';
      else setupType = 'ABSORPTION_REVERSAL';
    } else if (primaryLiq.side === 'SELL_SIDE_LIQUIDITY') {
      candidateSide = 'BUY';
      if (primaryLiq.levelType === 'ASIA_LOW') setupType = 'LONDON_SWEEP_ASIA_LOW_REVERSAL';
      else if (primaryLiq.levelType === 'LONDON_LOW') setupType = 'NY_REVERSAL_OF_LONDON';
      else if (primaryLiq.levelType === 'PDL') setupType = 'PDH_PDL_LIQUIDITY_SWEEP';
      else if (primaryLiq.levelType === 'EQL') setupType = 'EQUAL_HIGHS_LOWS_SWEEP';
      else setupType = 'ABSORPTION_REVERSAL';
    }
  } else if (handoverReversalBias !== 'NONE' && activeStructDir === handoverReversalBias) {
    candidateSide = handoverReversalBias === 'BULLISH' ? 'BUY' : 'SELL';
    setupType =
      sessionContext.activeSession === 'NEW_YORK' || sessionContext.activeSession === 'LONDON_NY_OVERLAP'
        ? 'NY_REVERSAL_OF_LONDON'
        : handoverReversalBias === 'BEARISH'
        ? 'LONDON_SWEEP_ASIA_HIGH_REVERSAL'
        : 'LONDON_SWEEP_ASIA_LOW_REVERSAL';
  } else if (
    sessionContext.londonVsAsiaBehaviour === 'CONTINUED_ASIA' &&
    activeStructDir !== 'NONE' &&
    activeDisplacementDir === activeStructDir
  ) {
    candidateSide = activeStructDir === 'BULLISH' ? 'BUY' : 'SELL';
    setupType =
      sessionContext.nyVsLondonBehaviour === 'CONTINUED_LONDON'
        ? 'NY_CONTINUATION_OF_LONDON'
        : 'LONDON_CONTINUATION_OF_ASIA';
  } else if (
    orderFlowEvidence.derivedMetrics.absorptionDetected &&
    absorptionBias !== 'NONE' &&
    activeStructDir === absorptionBias
  ) {
    candidateSide = absorptionBias === 'BULLISH' ? 'BUY' : 'SELL';
    setupType = 'ABSORPTION_REVERSAL';
  } else if (activeStructDir !== 'NONE' && activeDisplacementDir === activeStructDir) {
    candidateSide = activeStructDir === 'BULLISH' ? 'BUY' : 'SELL';
    setupType = 'STRUCTURAL_OB_FVG_RETRACEMENT';
  }

  // Locate best OB and FVG matching candidate direction
  const candidateDirWord = candidateSide === 'BUY' ? 'BULLISH' : 'BEARISH';
  const mergedFvgs = [...execStruct.fvgs, ...struct.fvgs].filter(
    (f) => candidateSide !== 'NONE' && f.direction === candidateDirWord && f.valid
  );
  const mergedObs = [...execStruct.orderBlocks, ...struct.orderBlocks].filter(
    (ob) => candidateSide !== 'NONE' && ob.direction === candidateDirWord && ob.status !== 'INVALIDATED'
  );

  // Pick freshest valid FVG & OB near current price
  const activeFvg =
    mergedFvgs.sort((a, b) => {
      if (a.mitigated !== b.mitigated) return a.mitigated ? 1 : -1;
      return b.createdAtSec - a.createdAtSec;
    })[0] ?? null;
  const activeOb =
    mergedObs.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'FRESH' ? -1 : 1;
      return b.originTimeSec - a.originTimeSec;
    })[0] ?? null;

  // Build Entry Zone (OB + FVG confluence preferred, otherwise FVG, OB, or Sweep Reclaim)
  let entryZone: SmcSignalResult['entryZone'] = null;
  if (candidateSide !== 'NONE') {
    if (activeOb && activeFvg) {
      const overlapLow = Math.max(activeOb.bottom, activeFvg.bottom);
      const overlapHigh = Math.min(activeOb.top, activeFvg.top);
      if (overlapLow <= overlapHigh) {
        entryZone = {
          low: Number(overlapLow.toFixed(dec)),
          high: Number(overlapHigh.toFixed(dec)),
          midpoint: Number(((overlapLow + overlapHigh) / 2).toFixed(dec)),
          source: 'OB_FVG_CONFLUENCE',
        };
      } else {
        // Prefer closer unmitigated FVG or fresh OB
        const distFvg = Math.abs(spotMid - activeFvg.midpoint);
        const distOb = Math.abs(spotMid - (activeOb.top + activeOb.bottom) / 2);
        if (distFvg <= distOb) {
          entryZone = {
            low: Number(activeFvg.bottom.toFixed(dec)),
            high: Number(activeFvg.top.toFixed(dec)),
            midpoint: activeFvg.midpoint,
            source: 'FVG',
          };
        } else {
          entryZone = {
            low: Number(activeOb.bottom.toFixed(dec)),
            high: Number(activeOb.top.toFixed(dec)),
            midpoint: Number(((activeOb.top + activeOb.bottom) / 2).toFixed(dec)),
            source: 'ORDER_BLOCK',
          };
        }
      }
    } else if (activeFvg) {
      entryZone = {
        low: Number(activeFvg.bottom.toFixed(dec)),
        high: Number(activeFvg.top.toFixed(dec)),
        midpoint: activeFvg.midpoint,
        source: 'FVG',
      };
    } else if (activeOb) {
      entryZone = {
        low: Number(activeOb.bottom.toFixed(dec)),
        high: Number(activeOb.top.toFixed(dec)),
        midpoint: Number(((activeOb.top + activeOb.bottom) / 2).toFixed(dec)),
        source: 'ORDER_BLOCK',
      };
    } else if (primaryLiq.confirmed && primaryLiq.levelPrice !== null && lastClosedBar) {
      const atrPad = Math.max(execStruct.atr || struct.atr || spotMid * 0.001, spotMid * 0.0008);
      const low =
        candidateSide === 'SELL'
          ? Math.min(lastClosedBar.close, primaryLiq.levelPrice - atrPad * 0.1)
          : Math.max(primaryLiq.levelPrice - atrPad * 0.25, lastClosedBar.low);
      const high =
        candidateSide === 'SELL'
          ? Math.min(primaryLiq.levelPrice + atrPad * 0.25, lastClosedBar.high)
          : Math.max(lastClosedBar.close, primaryLiq.levelPrice + atrPad * 0.1);
      entryZone = {
        low: Number(Math.min(low, high).toFixed(dec)),
        high: Number(Math.max(low, high).toFixed(dec)),
        midpoint: Number(((low + high) / 2).toFixed(dec)),
        source: 'SWING_RECLAIM',
      };
    }
  }

  // Evaluate Evidence Chain & Setup Lifecycle Stage
  const dataQualityStatus: SmcDataQuality['status'] =
    candles.length < 15
      ? 'INSUFFICIENT'
      : feedHealth === 'DISCONNECTED' || feedHealth === 'STALE' || feedHealth === 'MARKET_CLOSED'
      ? 'STALE_OR_CLOSED'
      : orderFlowEvidence.observedData.executedFlowAvailable &&
        orderFlowEvidence.observedData.orderBookAvailable
      ? 'COMPLETE'
      : 'PARTIAL_OHLCV_ONLY';

  const dataQualityMissing: string[] = [];
  if (!orderFlowEvidence.observedData.executedFlowAvailable) dataQualityMissing.push('Executed Delta/Volume');
  if (!orderFlowEvidence.observedData.orderBookAvailable) dataQualityMissing.push('Order Book L2');
  if (!orderFlowEvidence.observedData.largeTradesAvailable) dataQualityMissing.push('Large Trades');

  const dataQualityScore = Math.max(
    20,
    Math.min(
      100,
      Math.round(
        (candles.length >= 25 ? 55 : 25) +
          (orderFlowEvidence.observedData.executedFlowAvailable ? 20 : 0) +
          (orderFlowEvidence.observedData.orderBookAvailable ? 15 : 0) +
          (orderFlowEvidence.observedData.largeTradesAvailable ? 10 : 0)
      )
    )
  );

  const dataQuality: SmcDataQuality = {
    status: dataQualityStatus,
    scorePct: dataQualityScore,
    orderFlowAvailable: orderFlowEvidence.observedData.executedFlowAvailable,
    orderBookAvailable: orderFlowEvidence.observedData.orderBookAvailable,
    closedCandleEnforced: true,
    missingFeeds: dataQualityMissing,
  };

  let signal: SmcSignalResult['signal'] = 'WAIT';
  let plannedDirection: 'BUY' | 'SELL' | 'NONE' = candidateSide;
  let setupStage: SmcSetupStage = 'NO_SETUP';
  let entry: number | null = null;
  let actualEntry: number | null = null;
  let stopLoss: number | null = null;
  let takeProfit1: number | null = null;
  let takeProfit2: number | null = null;
  let takeProfitConservative: number | null = null;
  let takeProfitConservativeSource: SmcConservativeTargetSource | null = null;
  let riskReward: string | null = null;
  let confidence: number | null = null;
  const confidenceReasons: string[] = [];

  const activeAtr = Math.max(execStruct.atr || struct.atr, spotMid * 0.0012);
  const structureConfirmed =
    candidateSide !== 'NONE' &&
    activeStructDir === candidateDirWord &&
    (activeLtfLabel === 'BULLISH_CHOCH' ||
      activeLtfLabel === 'BEARISH_CHOCH' ||
      activeLtfLabel === 'BULLISH_MSS' ||
      activeLtfLabel === 'BEARISH_MSS' ||
      activeLtfLabel === 'BULLISH_BOS' ||
      activeLtfLabel === 'BEARISH_BOS');
  const displacementConfirmed =
    candidateSide !== 'NONE' &&
    activeDisplacementDetected &&
    activeDisplacementDir === candidateDirWord;
  const liquidityOrAbsorptionConfirmed =
    (primaryLiq.detected &&
      primaryLiq.confirmed &&
      ((candidateSide === 'SELL' && primaryLiq.side === 'BUY_SIDE_LIQUIDITY') ||
        (candidateSide === 'BUY' && primaryLiq.side === 'SELL_SIDE_LIQUIDITY'))) ||
    (orderFlowEvidence.derivedMetrics.absorptionDetected &&
      absorptionBias === candidateDirWord);

  // Check if confirmed sweep setup invalidated on latest closed candle
  const isInvalidatedByClose =
    candidateSide !== 'NONE' &&
    primaryLiq.confirmed &&
    lastClosedBar !== null &&
    ((candidateSide === 'SELL' &&
      primaryLiq.sweepExtremePrice !== null &&
      lastClosedBar.close > primaryLiq.sweepExtremePrice) ||
      (candidateSide === 'BUY' &&
        primaryLiq.sweepExtremePrice !== null &&
        lastClosedBar.close < primaryLiq.sweepExtremePrice));

  // Unconfirmed penetration on live forming bar must remain SETUP_DETECTED / WAIT (anti-repaint)
  const onlyUnclosedLiveEvent =
    primaryLiq.detected &&
    !primaryLiq.confirmed &&
    primaryLiq.eventType === 'UNCONFIRMED_PENETRATION' &&
    primaryLiq.confirmationEvidence.some((e) => e.includes('belum close'));

  if (dataQualityStatus === 'INSUFFICIENT') {
    setupStage = 'NO_SETUP';
    plannedDirection = 'NONE';
  } else if (isInvalidatedByClose) {
    setupStage = 'SETUP_INVALIDATED';
    plannedDirection = 'NONE';
  } else if (onlyUnclosedLiveEvent && !structureConfirmed) {
    setupStage = 'SETUP_DETECTED';
  } else if (candidateSide !== 'NONE') {
    // Compute risk / invalidation / targets for confirmed or candidate setups
    const isBuy = candidateSide === 'BUY';
    const rawSl = isBuy
      ? Math.min(
          primaryLiq.sweepExtremePrice ?? Infinity,
          activeOb?.bottom ?? Infinity,
          execStruct.lastSwingLow ?? swingLow20
        ) -
        activeAtr * 0.35
      : Math.max(
          primaryLiq.sweepExtremePrice ?? -Infinity,
          activeOb?.top ?? -Infinity,
          execStruct.lastSwingHigh ?? swingHigh20
        ) +
        activeAtr * 0.35;

    const plannedEntry = entryZone ? entryZone.midpoint : isBuy ? liveAsk : liveBid;
    const minRisk = Math.max(activeAtr * 0.85, spotMid * 0.0018);
    const actualRisk = Math.max(minRisk, Math.abs(plannedEntry - rawSl));
    const finalSl = isBuy ? plannedEntry - actualRisk : plannedEntry + actualRisk;

    // Opposing liquidity pool targets (SSL/PDL/Asia Low for SELL; BSL/PDH/Asia High for BUY)
    const naturalTp1 = isBuy
      ? liquidityAnalysis.levels.nearestBsl ?? plannedEntry + actualRisk * 1.8
      : liquidityAnalysis.levels.nearestSsl ?? plannedEntry - actualRisk * 1.8;
    const minTp1 = isBuy ? plannedEntry + actualRisk * 1.5 : plannedEntry - actualRisk * 1.5;
    const finalTp1 = isBuy ? Math.max(naturalTp1, minTp1) : Math.min(naturalTp1, minTp1);
    const finalTp2 = isBuy
      ? Math.max(finalTp1 + actualRisk * 0.9, plannedEntry + actualRisk * 2.5)
      : Math.min(finalTp1 - actualRisk * 0.9, plannedEntry - actualRisk * 2.5);

    const rrRatio = Math.abs(finalTp1 - plannedEntry) / Math.max(0.0001, actualRisk);

    // Conservative (TP-K) target: nearest valid internal swing, else 1.0R, clamped
    // between 0.8R and TP1 - 0.2R. Same risk basis as TP1/TP2.
    const conservativeTarget = computeConservativeTarget({
      direction: isBuy ? 'BUY' : 'SELL',
      entry: plannedEntry,
      risk: actualRisk,
      takeProfit1: finalTp1,
      internalSwings: isBuy
        ? [...execStruct.swingHighPrices, ...struct.swingHighPrices]
        : [...execStruct.swingLowPrices, ...struct.swingLowPrices],
      decimals: dec,
    });

    // Entry validation rules by setup type:
    // Reversal setups require Liquidity/Absorption + (Displacement OR MSS/CHoCH) + OB/FVG/Reclaim
    // Continuation setups require Structure BOS + Displacement + OB/FVG (never touching OB/FVG alone!)
    const hasConfluenceZone = entryZone !== null;
    const isReversalSetup =
      setupType === 'LONDON_SWEEP_ASIA_HIGH_REVERSAL' ||
      setupType === 'LONDON_SWEEP_ASIA_LOW_REVERSAL' ||
      setupType === 'NY_REVERSAL_OF_LONDON' ||
      setupType === 'PDH_PDL_LIQUIDITY_SWEEP' ||
      setupType === 'EQUAL_HIGHS_LOWS_SWEEP' ||
      setupType === 'ABSORPTION_REVERSAL';

    const evidenceValid = isReversalSetup
      ? liquidityOrAbsorptionConfirmed && (structureConfirmed || displacementConfirmed) && hasConfluenceZone
      : structureConfirmed && displacementConfirmed && hasConfluenceZone;

    if (!evidenceValid) {
      setupStage =
        liquidityOrAbsorptionConfirmed || structureConfirmed || displacementConfirmed
          ? 'SETUP_DETECTED'
          : 'NO_SETUP';
    } else if (rrRatio < 1.3) {
      setupStage = 'SETUP_DETECTED';
    } else {
      // Evidence is fully confirmed on closed candles! Check if price is inside/retesting Entry Zone
      entry = Number(plannedEntry.toFixed(dec));
      stopLoss = Number(finalSl.toFixed(dec));
      takeProfit1 = Number(finalTp1.toFixed(dec));
      takeProfit2 = Number(finalTp2.toFixed(dec));
      takeProfitConservative = conservativeTarget.price;
      takeProfitConservativeSource = conservativeTarget.source;
      riskReward = `1 : ${rrRatio.toFixed(1)}`;

      const zoneTolerance = activeAtr * 0.45;
      const inEntryZoneNow =
        entryZone !== null &&
        ((spotMid >= entryZone.low - zoneTolerance && spotMid <= entryZone.high + zoneTolerance) ||
          (lastClosedBar !== null &&
            lastClosedBar.high >= entryZone.low - zoneTolerance * 0.5 &&
            lastClosedBar.low <= entryZone.high + zoneTolerance * 0.5 &&
            (isBuy ? lastClosedBar.close >= entryZone.low : lastClosedBar.close <= entryZone.high)));

      if (inEntryZoneNow && feedHealth !== 'DISCONNECTED' && feedHealth !== 'MARKET_CLOSED') {
        setupStage = 'ENTRY_TRIGGERED';
        signal = candidateSide;
        actualEntry = Number((isBuy ? liveAsk || spotMid : liveBid || spotMid).toFixed(dec));
      } else {
        setupStage = 'SETUP_CONFIRMED';
        signal = 'WAIT';
      }

      // Compute Evidence-Based Confidence (0-100) — strictly NOT profit probability!
      let score = 38;
      if (primaryLiq.confirmed) {
        score += 18;
        confidenceReasons.push(`Liquidity ${primaryLiq.levelType} sweep/reclaim terkonfirmasi (+18)`);
      } else if (liquidityOrAbsorptionConfirmed) {
        score += 13;
        confidenceReasons.push('Absorption effort-vs-result searah setup (+13)');
      }
      if (structureConfirmed) {
        const isMssOrChoch =
          activeLtfLabel.includes('MSS') || activeLtfLabel.includes('CHOCH');
        const pts = isMssOrChoch ? 16 : 12;
        score += pts;
        confidenceReasons.push(`Struktur ${activeLtfLabel.replace(/_/g, ' ')} pada candle closed (+${pts})`);
      }
      if (displacementConfirmed) {
        score += 12;
        confidenceReasons.push(`Displacement ${activeDisplacementAtr}x ATR terdeteksi (+12)`);
      }
      if (entryZone?.source === 'OB_FVG_CONFLUENCE') {
        score += 10;
        confidenceReasons.push('Konfluensi Order Block + Fair Value Gap (+10)');
      } else if (entryZone) {
        score += 6;
        confidenceReasons.push(`Zona entry ${entryZone.source.replace(/_/g, ' ')} valid (+6)`);
      }
      if (
        orderFlowEvidence.observedData.executedFlowAvailable &&
        ((isBuy && flowDirectionBias === 'BULLISH') || (!isBuy && flowDirectionBias === 'BEARISH'))
      ) {
        score += 8;
        confidenceReasons.push('Executed Delta & CVD mendukung arah setup (+8)');
      } else if (!orderFlowEvidence.observedData.executedFlowAvailable) {
        score -= 6;
        confidenceReasons.push('Order flow/L2 tidak tersedia — berbasis OHLCV tertutup (-6)');
      }
      confidence = Math.max(25, Math.min(92, score));
    }
  }

  // 6. Daily Direction Alignment Label (NEVER blocks SMC signal!)
  let trendAlignment: SmcTrendAlignmentLabel = 'INDEPENDENT';
  const compareDir = signal !== 'WAIT' ? signal : plannedDirection !== 'NONE' ? plannedDirection : null;
  if (compareDir && dailyDirection && (dailyDirection === 'BULLISH' || dailyDirection === 'BEARISH')) {
    if (
      (dailyDirection === 'BULLISH' && compareDir === 'BUY') ||
      (dailyDirection === 'BEARISH' && compareDir === 'SELL')
    ) {
      trendAlignment = 'WITH-TREND';
    } else {
      trendAlignment = 'COUNTERTREND';
    }
  }

  // 7. Build Clear Headline, Reason & Gate Status
  let headline = 'WAIT';
  let reason =
    'Belum ada setup SMC yang memenuhi seluruh syarat (liquidity event/struktur + displacement + zona OB/FVG).';
  let gateStatus = `Stage: ${setupStage.replace(/_/g, ' ')} · Sesi: ${sessionContext.activeSession.replace(/_/g, ' ')}`;

  if (setupStage === 'SETUP_INVALIDATED') {
    headline = 'WAIT · INVALIDATED';
    reason =
      'Setup sebelumnya dibatalkan karena harga menutup melewati batas invalidasi sweep/struktur.';
    gateStatus = 'Stage: SETUP INVALIDATED — Reset menunggu struktur baru';
  } else if (setupStage === 'ENTRY_TRIGGERED') {
    headline = `${signal} · ${setupType.replace(/_/g, ' ')}`;
    reason = `${
      primaryLiq.confirmed ? primaryLiq.summary + ' ' : ''
    }Struktur ${activeLtfLabel.replace(/_/g, ' ')} + displacement ${activeDisplacementAtr}x ATR terkonfirmasi pada candle closed dan harga memasuki zona ${
      entryZone?.source.replace(/_/g, ' ') ?? 'entry'
    }${
      trendAlignment === 'COUNTERTREND'
        ? ` [COUNTERTREND terhadap Daily Direction ${dailyDirection}]`
        : trendAlignment === 'WITH-TREND'
        ? ` [WITH-TREND searah Daily Direction ${dailyDirection}]`
        : ''
    }.`;
    gateStatus = `ENTRY TRIGGERED (${trendAlignment}) · RR ${riskReward} · Zona ${entryZone?.low.toFixed(dec)}–${entryZone?.high.toFixed(dec)}`;
  } else if (setupStage === 'SETUP_CONFIRMED') {
    headline = `WAIT · ${plannedDirection} SETUP CONFIRMED`;
    reason = `Setup ${plannedDirection} (${setupType.replace(/_/g, ' ')}) terkonfirmasi pada candle closed (${activeLtfLabel.replace(/_/g, ' ')}). Menunggu retracement ke zona ${
      entryZone?.source.replace(/_/g, ' ')
    } [$${entryZone?.low.toFixed(dec)}–$${entryZone?.high.toFixed(dec)}], tidak mengejar harga.`;
    gateStatus = `SETUP CONFIRMED (${trendAlignment}) — Menunggu Retracement ke Zona Entry`;
  } else if (setupStage === 'SETUP_DETECTED') {
    headline = `WAIT · ${plannedDirection !== 'NONE' ? plannedDirection + ' ' : ''}SETUP DETECTED`;
    reason = primaryLiq.detected
      ? `${primaryLiq.summary} Menunggu konfirmasi struktur (${activeLtfLabel === 'RANGING' ? 'CHoCH/MSS/BOS' : 'displacement & OB/FVG'}) pada candle tertutup.`
      : `Terdeteksi indikasi awal (${onlyUnclosedLiveEvent ? 'candle aktif belum close' : 'displacement/struktur parsial'}), menunggu konfirmasi lengkap sebelum entry.`;
    gateStatus = `SETUP DETECTED — Belum Entry (Menunggu Konfirmasi Closed Candle & OB/FVG)`;
  }

  const evidenceTimestampIso =
    primaryLiq.detectedAtIso ??
    (struct.structureEventTimeSec
      ? new Date(struct.structureEventTimeSec * 1000).toISOString()
      : lastClosedBar
      ? new Date(lastClosedBar.time * 1000).toISOString()
      : new Date(effectiveNowMs).toISOString());

  const marketStructure: SmcMarketStructureInfo = {
    htfTrend: htfStruct.htfTrend,
    ltfStructure: activeLtfLabel,
    displacementDetected: activeDisplacementDetected,
    displacementDirection: activeDisplacementDir,
    displacementMagnitudeAtr: activeDisplacementAtr,
    activeFvg,
    activeOrderBlock: activeOb,
    lastClosedCandleTimeIso: lastClosedBar
      ? new Date(lastClosedBar.time * 1000).toISOString()
      : null,
    swingHigh: execStruct.lastSwingHigh ?? struct.lastSwingHigh,
    swingLow: execStruct.lastSwingLow ?? struct.lastSwingLow,
    summary: `HTF ${htfStruct.htfTrend} · LTF ${activeLtfLabel.replace(/_/g, ' ')} · Displacement ${
      activeDisplacementDetected ? `${activeDisplacementDir} (${activeDisplacementAtr}x ATR)` : 'Belum'
    }${activeFvg ? ` · FVG ${activeFvg.direction} [$${activeFvg.bottom.toFixed(dec)}–$${activeFvg.top.toFixed(dec)}]` : ''}${
      activeOb ? ` · OB ${activeOb.status}` : ''
    }`,
  };

  const lastRsi = rsi14[rsi14.length - 1] ?? 50;
  const lastClose = closes[closes.length - 1] ?? liveBid;
  const lastEma20 = ema20[ema20.length - 1] ?? lastClose;
  const summaryText = `SMC Sesi ${timeframe}: ${sessionContext.summary}. Struktur ${marketStructure.summary}. ${primaryLiq.summary}`;

  const sentimentBullPct = Math.round(
    Math.min(
      88,
      Math.max(
        12,
        50 +
          (activeStructDir === 'BULLISH' ? 18 : activeStructDir === 'BEARISH' ? -18 : 0) +
          (flowDirectionBias === 'BULLISH' ? 10 : flowDirectionBias === 'BEARISH' ? -10 : 0) +
          (lastRsi - 50) * 0.35
      )
    )
  );

  return {
    instrument,
    timeframe,
    signal,
    plannedDirection,
    setupType,
    setupStage,
    trendAlignment,
    dailyDirectionContext: dailyDirection,
    headline,
    reason,
    gateStatus,
    dataFreshness:
      candles.length === 0
        ? 'STALE'
        : feedHealth === 'MARKET_CLOSED'
        ? 'MARKET_CLOSED'
        : feedHealth === 'STALE' || feedHealth === 'DISCONNECTED'
        ? 'STALE'
        : 'FRESH',
    entry,
    plannedEntry: entry,
    actualEntry,
    entryZone,
    stopLoss,
    takeProfit1,
    takeProfit2,
    takeProfitConservative,
    takeProfitConservativeSource,
    riskReward,
    confidence,
    confidenceReasons,
    confidenceDisclaimer:
      'Skor kepercayaan mencerminkan kelengkapan bukti struktur, likuiditas, dan order flow (0–100), BUKAN probabilitas profit yang terkalibrasi secara statistik.',
    sessionContext,
    liquidityEvent: primaryLiq,
    marketStructure,
    orderFlowEvidence,
    dataQuality,
    evidenceTimestampIso,
    historicalSignalLocked: true,
    r1Level,
    s1Level,
    liveBid,
    liveAsk,
    spread,
    zones: struct.zones,
    markers: combinedMarkers.slice(-6),
    chartMarkers: struct.chartMarkers,
    mtfRows,
    summaryText,
    swingHigh20,
    swingLow20,
    sentimentBullPct,
    ema20,
    ema50,
    ema200,
    rsi14,
    macdLine,
    macdSignal,
    macdHist,
  };
}
