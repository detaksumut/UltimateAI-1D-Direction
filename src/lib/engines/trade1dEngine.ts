import type {
  BacktestSummary,
  BacktestTradeRow,
  Candle,
  CurrentMarketConditionInfo,
  DailyCycleStage,
  DailyDirectionRevision,
  DailyDirectionSessionState,
  DailyForecastRecord,
  DataCoverageStatus,
  EvidenceFactorRow,
  HistoricalFlowContext,
  Instrument,
  MarketPayload,
  Trade1DDirectionClassification,
  Trade1DPillarRow,
  Trade1DSignalResult,
} from '../../types/market';

export const REQUIRED_CALIBRATION_DAYS = 30;
const REVISION_COOLDOWN_MS = 30 * 60 * 1000;
const NEUTRAL_BREAKOUT_COOLDOWN_MS = 15 * 60 * 1000;

export interface Trade1DWeightSpec {
  id: Trade1DPillarRow['id'];
  name: string;
  weightPct: number;
  rationale: string;
}

export const XAUUSD_PILLAR_SPECS: Trade1DWeightSpec[] = [
  {
    id: 'P1',
    name: 'Struktur & Tren HTF (D1, H4, H2, H1)',
    weightPct: 25,
    rationale:
      'Bobot awal XAUUSD 25%: tren harian hingga penutupan NY ditentukan rezim struktur HTF tertutup (D1 40%, H4 30%, H2 20%, H1 10%); M5–M45 hanya konteks.',
  },
  {
    id: 'P2',
    name: 'Historical Flow (D-1, D-3, D-5)',
    weightPct: 15,
    rationale:
      'Bobot awal XAUUSD 15%: bobot internal D-1 50%, D-3 30%, D-5 20% membaca posisi rentang & CVD historis sebelum sesi London.',
  },
  {
    id: 'P3',
    name: 'Executed BUY/SELL Flow & CVD',
    weightPct: 15,
    rationale:
      'Bobot awal XAUUSD 15%: hanya aggressor flow aktual non-overlapping (COMEX/MT5 L2); tick volume XM/Yahoo tidak pernah dihitung.',
  },
  {
    id: 'P4',
    name: 'Price Response & Absorption',
    weightPct: 12,
    rationale:
      'Bobot awal XAUUSD 12%: menguji apakah delta agresor berhasil menggerakkan harga atau mengalami absorption.',
  },
  {
    id: 'P5',
    name: 'Large Trade Activity',
    weightPct: 8,
    rationale:
      'Bobot awal XAUUSD 8%: nilai, frekuensi, arah & konsistensi transaksi besar tanpa mengklaim identitas pelaku bila tidak diketahui.',
  },
  {
    id: 'P6',
    name: 'Order Book & Liquidity',
    weightPct: 8,
    rationale:
      'Bobot awal XAUUSD 8%: OBI antrean L2 adalah likuiditas pasif (bukan transaksi eksekusi) sehingga kualitas dibatasi <= 0.85.',
  },
  {
    id: 'P7',
    name: 'COMEX Derivatives',
    weightPct: 7,
    rationale:
      'Bobot awal XAUUSD 7%: Open Interest & posisi COMEX GC bila tersedia; ditandai UNAVAILABLE jika feed belum aktif.',
  },
  {
    id: 'P8',
    name: 'Faktor Makro (DXY, US10Y, TIPS, WTI)',
    weightPct: 10,
    rationale:
      'Bobot awal XAUUSD 10%: penggerak makro emas (DXY, US10Y, Real Yield/TIPS, WTI) tanpa penghitungan ganda.',
  },
];

export const BTCUSDT_PILLAR_SPECS: Trade1DWeightSpec[] = [
  {
    id: 'P1',
    name: 'Struktur & Tren HTF (D1, H4, H2, H1)',
    weightPct: 18,
    rationale:
      'Bobot awal BTCUSDT 18%: struktur tertutup D1 40%, H4 30%, H2 20%, H1 10%; M5–M45 hanya konteks intraday.',
  },
  {
    id: 'P2',
    name: 'Historical Flow (D-1, D-3, D-5)',
    weightPct: 12,
    rationale:
      'Bobot awal BTCUSDT 12%: D-1 50%, D-3 30%, D-5 20% dengan CVD Spot historis & posisi rentang.',
  },
  {
    id: 'P3',
    name: 'Executed BUY/SELL Flow & CVD',
    weightPct: 18,
    rationale:
      'Bobot awal BTCUSDT 18%: taker BUY vs SELL non-overlapping Binance Spot (normalisasi saturasi terhadap rentang historis).',
  },
  {
    id: 'P4',
    name: 'Price Response & Absorption',
    weightPct: 12,
    rationale:
      'Bobot awal BTCUSDT 12%: verifikasi respons harga terhadap tekanan agresor vs indikasi absorption.',
  },
  {
    id: 'P5',
    name: 'Large Trade Activity',
    weightPct: 10,
    rationale:
      'Bobot awal BTCUSDT 10%: aktivitas transaksi besar Spot aggTrades (identitas pelaku tidak diklaim sebagai institusi).',
  },
  {
    id: 'P6',
    name: 'Order Book & Liquidity',
    weightPct: 10,
    rationale:
      'Bobot awal BTCUSDT 10%: Order Book Imbalance (OBI) Top-50 Spot dengan penyesuaian kualitas likuiditas pasif.',
  },
  {
    id: 'P7',
    name: 'Derivatives (OI, Funding, L/S, Liq)',
    weightPct: 12,
    rationale:
      'Bobot awal BTCUSDT 12%: data Perpetual Futures terpisah dari Spot; kenaikan OI tidak otomatis dianggap posisi short.',
  },
  {
    id: 'P8',
    name: 'Faktor Makro & Eksternal Kripto',
    weightPct: 8,
    rationale:
      'Bobot awal BTCUSDT 8%: faktor makro/risiko eksternal non-overlapping (UNAVAILABLE bila belum terpasang; bebas double-counting P5–P7).',
  },
];

export function getWeightSpecsForInstrument(instrument: Instrument): Trade1DWeightSpec[] {
  return instrument === 'XAUUSD' ? XAUUSD_PILLAR_SPECS : BTCUSDT_PILLAR_SPECS;
}

// Backwards-compatible default export alias
export const TRADE_1D_PILLAR_SPECS = BTCUSDT_PILLAR_SPECS;

function tanhNorm(x: number, scale: number): number {
  return 100 * Math.tanh(x / Math.max(0.0001, scale));
}

function clampScore(v: number): number {
  return Number(Math.max(-100, Math.min(100, v)).toFixed(1));
}

function getClosedCandles(candles: Candle[]): Candle[] {
  if (!candles || candles.length === 0) return [];
  const explicitlyClosed = candles.filter((c) => c.isClosed === true);
  if (explicitlyClosed.length >= 15) return explicitlyClosed;
  const last = candles[candles.length - 1];
  if (last?.isClosed === false && candles.length > 16) return candles.slice(0, -1);
  return candles;
}

function calcAtr14(dailyCandles: Candle[]): number {
  if (dailyCandles.length < 3) return 0;
  const trs: number[] = [];
  for (let i = 1; i < dailyCandles.length; i++) {
    const cur = dailyCandles[i];
    const prevClose = dailyCandles[i - 1].close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    trs.push(tr);
  }
  const slice = trs.slice(-14);
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

function calcEmaLast(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const k = 2 / (period + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

function calcRsiLast(values: number[], period = 14): number {
  if (values.length < period + 1) return 50;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const gain = diff >= 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  return avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
}

function measureTimeframeStructure(
  candles: Candle[],
  useClosedOnly = true
): {
  available: boolean;
  score: number; // -100 to +100
  direction: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  bosState: 'BULL_BOS' | 'BEAR_BOS' | 'RANGE';
  volRatio: number;
} {
  const series = useClosedOnly ? getClosedCandles(candles) : candles;
  if (!series || series.length < 15) {
    return { available: false, score: 0, direction: 'SIDEWAYS', bosState: 'RANGE', volRatio: 1 };
  }
  const closes = series.map((c) => c.close);
  const last = closes.length - 1;
  const price = closes[last];
  const ema20 = calcEmaLast(closes, 20);
  const ema50 = calcEmaLast(closes, Math.min(50, closes.length));
  const rsi = calcRsiLast(closes, 14);

  const prev5 = closes[Math.max(0, last - 5)];
  const slopePct = prev5 > 0 ? ((price - prev5) / prev5) * 100 : 0;

  // Swing structure HH/HL vs LH/LL & BOS detection on closed bars
  const lookback = series.slice(-24);
  const half = Math.floor(lookback.length / 2);
  const firstHalf = lookback.slice(0, half);
  const secondHalf = lookback.slice(half);
  const prevSwingHigh = Math.max(...firstHalf.map((c) => c.high));
  const prevSwingLow = Math.min(...firstHalf.map((c) => c.low));
  const curSwingHigh = Math.max(...secondHalf.map((c) => c.high));
  const curSwingLow = Math.min(...secondHalf.map((c) => c.low));

  let swingScore = 0;
  let bosState: 'BULL_BOS' | 'BEAR_BOS' | 'RANGE' = 'RANGE';
  if (curSwingHigh > prevSwingHigh && curSwingLow >= prevSwingLow) {
    swingScore += 45; // HH + HL
  } else if (curSwingHigh <= prevSwingHigh && curSwingLow < prevSwingLow) {
    swingScore -= 45; // LH + LL
  }
  if (price > prevSwingHigh) {
    swingScore += 45;
    bosState = 'BULL_BOS';
  } else if (price < prevSwingLow) {
    swingScore -= 45;
    bosState = 'BEAR_BOS';
  }

  let emaAlign = 0;
  if (price > ema20 && ema20 > ema50) emaAlign = 85;
  else if (price < ema20 && ema20 < ema50) emaAlign = -85;
  else if (price > ema20) emaAlign = 40;
  else if (price < ema20) emaAlign = -40;

  const rsiNorm = Math.max(-100, Math.min(100, ((rsi - 50) / 22) * 100));
  const slopeNorm = tanhNorm(slopePct, 0.9);

  const score = clampScore(
    swingScore * 0.35 + emaAlign * 0.35 + rsiNorm * 0.15 + slopeNorm * 0.15
  );
  const direction = score >= 16 ? 'BULLISH' : score <= -16 ? 'BEARISH' : 'SIDEWAYS';

  const slice20 = series.slice(-20);
  const avgVol = slice20.reduce((acc, c) => acc + c.volume, 0) / Math.max(1, slice20.length);
  const recentVol =
    series.slice(-3).reduce((acc, c) => acc + c.volume, 0) / Math.max(1, Math.min(3, series.length));
  const volRatio = avgVol > 0 ? recentVol / avgVol : 1;

  return { available: true, score, direction, bosState, volRatio };
}

export function getDailyCycleStage(instrument: Instrument): {
  stage: DailyCycleStage;
  sessionBoundary: 'COMEX_NY' | 'UTC_00';
} {
  const nowUtc = new Date();
  const utcHour = nowUtc.getUTCHours();
  const sessionBoundary = instrument === 'XAUUSD' ? 'COMEX_NY' : 'UTC_00';

  let stage: DailyCycleStage = 'LONDON_NY_MONITOR';
  if (utcHour >= 0 && utcHour < 7) stage = 'ASIA_ACCUMULATION';
  else if (utcHour === 7) stage = 'PRE_LONDON_CALC';
  else if (utcHour >= 8 && utcHour < 21) stage = 'LONDON_NY_MONITOR';
  else stage = 'EOD_EVALUATION';

  return { stage, sessionBoundary };
}

function buildHistoricalFlow(dailyCandles: Candle[]): HistoricalFlowContext & {
  hasRealDelta: boolean;
  d1Score: number;
  d3Score: number;
  d5Score: number;
} {
  if (dailyCandles.length < 6) {
    return {
      available: false,
      prevDayHigh: 0,
      prevDayLow: 0,
      prevDayClose: 0,
      prevDayReturnPct: 0,
      threeDayHigh: 0,
      threeDayLow: 0,
      fiveDayHigh: 0,
      fiveDayLow: 0,
      historicalBias: 'UNAVAILABLE',
      cvd3dTrend: 'UNAVAILABLE',
      atr14Daily: 0,
      hasRealDelta: false,
      d1Score: 0,
      d3Score: 0,
      d5Score: 0,
    };
  }

  const completed = dailyCandles.slice(0, -1);
  const d1 = completed[completed.length - 1];
  const d2 = completed[completed.length - 2];
  const d4 = completed[completed.length - 4] ?? completed[0];
  const d6 = completed[completed.length - 6] ?? completed[0];
  const last3 = completed.slice(-3);
  const last5 = completed.slice(-5);

  const prevDayReturnPct = d2 && d2.close > 0 ? ((d1.close - d2.close) / d2.close) * 100 : 0;
  const threeDayRetPct = d4 && d4.close > 0 ? ((d1.close - d4.close) / d4.close) * 100 : 0;
  const fiveDayRetPct = d6 && d6.close > 0 ? ((d1.close - d6.close) / d6.close) * 100 : 0;

  const threeDayHigh = Math.max(...last3.map((c) => c.high));
  const threeDayLow = Math.min(...last3.map((c) => c.low));
  const fiveDayHigh = Math.max(...last5.map((c) => c.high));
  const fiveDayLow = Math.min(...last5.map((c) => c.low));
  const atr14Daily = calcAtr14(completed);

  const hasRealDelta = last5.every((c) => typeof c.delta === 'number' && c.volume > 0);
  let cvd3dTrend: HistoricalFlowContext['cvd3dTrend'] = 'UNAVAILABLE';
  let historicalBias: HistoricalFlowContext['historicalBias'] = 'NEUTRAL';

  let d1Score = 0;
  let d3Score = 0;
  let d5Score = 0;

  if (hasRealDelta) {
    const d1DeltaRatio = ((d1.delta ?? 0) / (d1.volume || 1)) * 100;
    const sumDelta3d = last3.reduce((acc, c) => acc + (c.delta ?? 0), 0);
    const sumVol3d = last3.reduce((acc, c) => acc + c.volume, 0) || 1;
    const ratio3d = (sumDelta3d / sumVol3d) * 100;
    const sumDelta5d = last5.reduce((acc, c) => acc + (c.delta ?? 0), 0);
    const sumVol5d = last5.reduce((acc, c) => acc + c.volume, 0) || 1;
    const ratio5d = (sumDelta5d / sumVol5d) * 100;

    d1Score = clampScore(tanhNorm(d1DeltaRatio, 12) * 0.65 + tanhNorm(prevDayReturnPct, 2.2) * 0.35);
    d3Score = clampScore(tanhNorm(ratio3d, 10) * 0.65 + tanhNorm(threeDayRetPct, 3.8) * 0.35);
    d5Score = clampScore(tanhNorm(ratio5d, 10) * 0.65 + tanhNorm(fiveDayRetPct, 5.2) * 0.35);

    cvd3dTrend = ratio3d > 2.5 ? 'RISING' : ratio3d < -2.5 ? 'FALLING' : 'FLAT';
    historicalBias = ratio3d > 2.5 ? 'BUY_DOMINANT' : ratio3d < -2.5 ? 'SELL_DOMINANT' : 'NEUTRAL';
  } else {
    // Price-response & range-position historical flow (honestly lower quality factor q_2)
    const span5 = Math.max(0.0001, fiveDayHigh - fiveDayLow);
    const mid5 = (fiveDayHigh + fiveDayLow) / 2;
    const pos5 = ((d1.close - mid5) / (span5 / 2)) * 100;
    const span3 = Math.max(0.0001, threeDayHigh - threeDayLow);
    const mid3 = (threeDayHigh + threeDayLow) / 2;
    const pos3 = ((d1.close - mid3) / (span3 / 2)) * 100;

    d1Score = clampScore(tanhNorm(prevDayReturnPct, 1.4) * 0.7 + pos3 * 0.3);
    d3Score = clampScore(tanhNorm(threeDayRetPct, 2.4) * 0.65 + pos3 * 0.35);
    d5Score = clampScore(tanhNorm(fiveDayRetPct, 3.5) * 0.65 + pos5 * 0.35);

    if (d1.close > mid5 && prevDayReturnPct > 0.15) historicalBias = 'BUY_DOMINANT';
    else if (d1.close < mid5 && prevDayReturnPct < -0.15) historicalBias = 'SELL_DOMINANT';
  }

  return {
    available: true,
    prevDayHigh: d1.high,
    prevDayLow: d1.low,
    prevDayClose: d1.close,
    prevDayReturnPct,
    threeDayHigh,
    threeDayLow,
    fiveDayHigh,
    fiveDayLow,
    historicalBias,
    cvd3dTrend,
    atr14Daily,
    hasRealDelta,
    d1Score,
    d3Score,
    d5Score,
  };
}

function getStorageKey(instrument: Instrument, tradingDate: string): string {
  return `jini_daily_direction_v2_${instrument}_${tradingDate}`;
}

export function loadDailyDirectionSession(
  instrument: Instrument,
  tradingDate: string
): DailyDirectionSessionState | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(getStorageKey(instrument, tradingDate));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DailyDirectionSessionState;
    if (
      parsed &&
      parsed.instrument === instrument &&
      parsed.tradingDate === tradingDate &&
      parsed.initialDirection
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveDailyDirectionSession(state: DailyDirectionSessionState): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      getStorageKey(state.instrument, state.tradingDate),
      JSON.stringify(state)
    );
  } catch {
    // Ignore storage quota errors cleanly
  }
}

function classificationToDirection(
  cls: Trade1DDirectionClassification
): Trade1DSignalResult['direction'] {
  if (cls === 'BULLISH') return 'BULLISH';
  if (cls === 'BEARISH') return 'BEARISH';
  if (cls === 'INSUFFICIENT_DATA') return 'INSUFFICIENT_DATA';
  return 'NEUTRAL'; // BULLISH_BIAS, BEARISH_BIAS, NEUTRAL
}

function directionLabelId(cls: Trade1DDirectionClassification): string {
  if (cls === 'BULLISH') return 'TREND NAIK (BULLISH)';
  if (cls === 'BULLISH_BIAS') return 'BULLISH BIAS — LEMAH (BELUM DOMINAN)';
  if (cls === 'BEARISH') return 'TREND TURUN (BEARISH)';
  if (cls === 'BEARISH_BIAS') return 'BEARISH BIAS — LEMAH (BELUM DOMINAN)';
  if (cls === 'NEUTRAL') return 'NETRAL (BUKTI SEIMBANG / KONFLIK)';
  return 'DATA TIDAK MENCUKUPI';
}

interface RawLiveEvaluation {
  liveDirection: Trade1DSignalResult['direction'];
  liveClassification: Trade1DDirectionClassification;
  compositeScore: number; // S_D1 in [-100, +100]
  directionStrength: number; // ABS(S_D1) in [0, 100]
  dataCoveragePct: number;
  dataCoverageStatus: DataCoverageStatus;
  conflictRatio: number;
  mtfAlignmentLabel: string;
  pillars: Trade1DPillarRow[];
  factors: EvidenceFactorRow[];
  dominantEvidence: string[];
  contradictingEvidence: string[];
  historicalFlow: HistoricalFlowContext;
  priceResponseSummary: Trade1DSignalResult['priceResponseSummary'];
  dataCompletenessPct: number;
  missingFeeds: string[];
  d1Struct: ReturnType<typeof measureTimeframeStructure>;
  h4Struct: ReturnType<typeof measureTimeframeStructure>;
  h2Struct: ReturnType<typeof measureTimeframeStructure>;
  h1Struct: ReturnType<typeof measureTimeframeStructure>;
  shortTermTrend: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  atr: number;
  formulaExplanation: string;
}

function evaluateEightPillarsLive(payload: MarketPayload, nowMs: number): RawLiveEvaluation {
  const {
    instrument,
    spotPrice,
    dailyCandles,
    h4Candles,
    h2Candles,
    h1Candles,
    m15Candles,
    m5Candles,
    mtfDeltaBuckets,
    orderBook,
    largeTrades,
    openInterest,
    fundingRate,
    longShortRatio,
    liquidations,
    externalFactors,
    marketStatus,
    fetchedAtIso,
    lastMarketTimeIso,
  } = payload;

  const specs = getWeightSpecsForInstrument(instrument);
  const nowIso = new Date(nowMs).toISOString();

  // Check feed freshness penalty (stale or disconnected feed degrades q_i honestly)
  const fetchedMs = Date.parse(fetchedAtIso || '');
  const marketMs = Date.parse(lastMarketTimeIso || '');
  const fetchAgeSec = Number.isFinite(fetchedMs) ? (nowMs - fetchedMs) / 1000 : 0;
  const marketAgeSec = Number.isFinite(marketMs) ? (nowMs - marketMs) / 1000 : 0;
  const isFeedStale =
    marketStatus === 'OPEN' && (fetchAgeSec > 300 || marketAgeSec > 1800);
  const freshnessQuality = isFeedStale ? 0.6 : 1.0;

  const historicalFlow = buildHistoricalFlow(dailyCandles);

  // HTF Structure uses CLOSED candles strictly
  const d1Struct = measureTimeframeStructure(dailyCandles, true);
  const h4Struct = measureTimeframeStructure(h4Candles, true);
  const h2Struct = measureTimeframeStructure(h2Candles, true);
  const h1Struct = measureTimeframeStructure(h1Candles, true);

  // M5 & M15 ONLY for short-term context (NEVER determines P1 or Daily Direction)
  const m15Struct = measureTimeframeStructure(m15Candles, false);
  const m5Struct = measureTimeframeStructure(m5Candles, false);
  const shortScore =
    m5Struct.available && m15Struct.available
      ? (m5Struct.score + m15Struct.score) / 2
      : m5Struct.available
      ? m5Struct.score
      : m15Struct.score;
  const shortTermTrend: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' =
    shortScore >= 16 ? 'BULLISH' : shortScore <= -16 ? 'BEARISH' : 'SIDEWAYS';

  const availableBuckets = mtfDeltaBuckets.filter((b) => b.available);

  // Missing core feeds tracking (strict honesty)
  const missingFeeds: string[] = [];
  if (!historicalFlow.available) missingFeeds.push('Historical Market Data (D-1/3D/5D)');
  if (availableBuckets.length === 0) missingFeeds.push('Executed BUY/SELL Aggressor Volume');
  if (!orderBook.available) missingFeeds.push('Order Book / Market Depth L2');
  if (!largeTrades.available) missingFeeds.push('Large Trade Activity');
  if (!openInterest.available) {
    missingFeeds.push(instrument === 'XAUUSD' ? 'COMEX / MT5 Open Interest' : 'Open Interest');
  }
  if (isFeedStale) missingFeeds.push('Feed Data Stale (>5m)');

  const coreFeedsTotal = 5;
  const coreFeedsPresent =
    (historicalFlow.available ? 1 : 0) +
    (availableBuckets.length > 0 ? 1 : 0) +
    (orderBook.available ? 1 : 0) +
    (largeTrades.available ? 1 : 0) +
    (openInterest.available ? 1 : 0);
  const dataCompletenessPct = Math.round((coreFeedsPresent / coreFeedsTotal) * 100);

  // =========================================================================
  // P1: Struktur & Tren HTF — Internal weights: D1 40%, H4 30%, H2 20%, H1 10%
  // =========================================================================
  const htfItems = [
    { item: d1Struct, w: 0.4, label: 'D1' },
    { item: h4Struct, w: 0.3, label: 'H4' },
    { item: h2Struct, w: 0.2, label: 'H2' },
    { item: h1Struct, w: 0.1, label: 'H1' },
  ];
  const availHtf = htfItems.filter((x) => x.item.available);
  let p1Score: number | null = null;
  let p1Quality = 0;
  let p1Available = false;
  let p1Status: Trade1DPillarRow['status'] = 'UNAVAILABLE';
  let p1Summary = 'Data struktur D1/H4 belum mencukupi.';
  let p1Audit = 'Memerlukan minimal 2 timeframe HTF tertutup (termasuk D1/H4).';

  if (availHtf.length >= 2 && (d1Struct.available || h4Struct.available)) {
    p1Available = true;
    const wSum = availHtf.reduce((a, b) => a + b.w, 0) || 1;
    p1Score = clampScore(availHtf.reduce((a, b) => a + (b.w / wSum) * b.item.score, 0));
    p1Quality = Number((wSum * freshnessQuality).toFixed(2));
    p1Status = p1Score >= 15 ? 'BULLISH' : p1Score <= -15 ? 'BEARISH' : 'NEUTRAL';
    p1Summary = `D1 ${d1Struct.direction} (${d1Struct.score}) · H4 ${h4Struct.direction} (${h4Struct.score}) · H2 ${h2Struct.direction} · H1 ${h1Struct.direction}`;
    p1Audit = `Closed bars · D1(40%)+H4(30%)+H2(20%)+H1(10%) · BOS: D1=${d1Struct.bosState}, H4=${h4Struct.bosState}`;
  }

  // =========================================================================
  // P2: Historical Flow — D-1 50%, D-3 30%, D-5 20%
  // =========================================================================
  let p2Score: number | null = null;
  let p2Quality = 0;
  let p2Available = false;
  let p2Status: Trade1DPillarRow['status'] = 'UNAVAILABLE';
  let p2Summary = 'Data historis D-1/D-3/D-5 belum tersedia.';
  let p2Audit = 'UNAVAILABLE';

  if (historicalFlow.available) {
    p2Available = true;
    p2Score = clampScore(
      historicalFlow.d1Score * 0.5 +
        historicalFlow.d3Score * 0.3 +
        historicalFlow.d5Score * 0.2
    );
    p2Quality = Number(((historicalFlow.hasRealDelta ? 1.0 : 0.72) * freshnessQuality).toFixed(2));
    p2Status = p2Score >= 15 ? 'BULLISH' : p2Score <= -15 ? 'BEARISH' : 'NEUTRAL';
    p2Summary = `D-1(50%)=${historicalFlow.d1Score} · D-3(30%)=${historicalFlow.d3Score} · D-5(20%)=${historicalFlow.d5Score} · CVD3D ${historicalFlow.cvd3dTrend}`;
    p2Audit = historicalFlow.hasRealDelta
      ? `Executed daily delta + return D-1 (${historicalFlow.prevDayReturnPct.toFixed(2)}%)`
      : `Price return & 5D range proxy (tanpa aggressor delta D1; q=${p2Quality})`;
  }

  // =========================================================================
  // P3: Executed BUY/SELL Flow & CVD (Non-overlapping intervals ONLY; never tick volume)
  // =========================================================================
  let p3Score: number | null = null;
  let p3Quality = 0;
  let p3Available = false;
  let p3Status: Trade1DPillarRow['status'] = 'UNAVAILABLE';
  let p3Summary = 'Executed aggressor volume belum tersedia (tick volume ditolak).';
  let p3Audit = 'Menunggu feed eksekusi aktual BUY/SELL non-overlapping.';

  const bucketWeightMap: Record<string, number> = {
    M5: 0.05,
    M15: 0.08,
    M30: 0.12,
    M45: 0.15,
    H1: 0.2,
    H2: 0.18,
    H4: 0.22,
  };
  let avgDeltaRatio = 0;
  let avgPriceChg = 0;
  if (availableBuckets.length > 0) {
    p3Available = true;
    const wTot =
      availableBuckets.reduce((acc, b) => acc + (bucketWeightMap[b.timeframe] ?? 0.14), 0) || 1;
    avgDeltaRatio = availableBuckets.reduce(
      (acc, b) => acc + ((bucketWeightMap[b.timeframe] ?? 0.14) / wTot) * b.deltaRatioPct,
      0
    );
    avgPriceChg = availableBuckets.reduce(
      (acc, b) => acc + ((bucketWeightMap[b.timeframe] ?? 0.14) / wTot) * b.priceChangePct,
      0
    );
    // Saturating historical-range normalization (-100..+100), NOT raw deltaRatio copy!
    const normalizedSat = availableBuckets.reduce(
      (acc, b) =>
        acc + ((bucketWeightMap[b.timeframe] ?? 0.14) / wTot) * tanhNorm(b.deltaRatioPct, 22),
      0
    );
    p3Score = clampScore(normalizedSat);
    p3Quality = Number(
      (Math.min(1, 0.55 + (availableBuckets.length / 7) * 0.45) * freshnessQuality).toFixed(2)
    );
    p3Status = p3Score >= 15 ? 'BULLISH' : p3Score <= -15 ? 'BEARISH' : 'NEUTRAL';
    p3Summary = `DeltaRatio=${avgDeltaRatio >= 0 ? '+' : ''}${avgDeltaRatio.toFixed(1)}% · Skor Saturasi=${p3Score} (${availableBuckets.length}/7 bucket disjoin)`;
    p3Audit = `Non-overlapping taker BUY/SELL · tanh(ΔRatio/22) · ${payload.sourceLabel}`;
  }

  // =========================================================================
  // P4: Price Response & Absorption (requires real transactions + price response + liquidity)
  // =========================================================================
  let p4Score: number | null = null;
  let p4Quality = 0;
  let p4Available = false;
  let p4Status: Trade1DPillarRow['status'] = 'UNAVAILABLE';
  let p4Summary = 'Respons harga belum terverifikasi (aggressor flow unavailable).';
  let p4Audit = 'Membutuhkan transaksi eksekusi & perubahan harga.';
  let priceResponseSummary: Trade1DSignalResult['priceResponseSummary'] = {
    state: 'UNAVAILABLE',
    explanation: 'Volume agresor aktual belum tersedia untuk memverifikasi respons harga.',
  };

  if (availableBuckets.length > 0) {
    p4Available = true;
    const liqConfirm = orderBook.available ? 1 : 0.85;
    if (avgDeltaRatio >= 6 && avgPriceChg >= 0.03) {
      priceResponseSummary = {
        state: 'BUY_PRESSURE_SUCCEEDED',
        explanation: `BUY agresif (+${avgDeltaRatio.toFixed(1)}% delta) berhasil mendorong harga naik (+${avgPriceChg.toFixed(2)}%).`,
      };
      p4Score = clampScore(tanhNorm(avgDeltaRatio, 18) * 0.65 + tanhNorm(avgPriceChg, 0.45) * 0.35);
      p4Status = 'BULLISH';
    } else if (avgDeltaRatio >= 8 && avgPriceChg <= 0.01) {
      const obWallConfirm =
        orderBook.available && orderBook.imbalancePct <= -6 ? 1.15 : 0.9;
      priceResponseSummary = {
        state: 'BUY_ABSORPTION',
        explanation: `BUY agresif (+${avgDeltaRatio.toFixed(1)}% delta) tertahan & gagal mengangkat harga (${avgPriceChg.toFixed(2)}%) — indikasi supply absorption.`,
      };
      p4Score = clampScore(-48 * obWallConfirm);
      p4Status = 'BEARISH';
    } else if (avgDeltaRatio <= -6 && avgPriceChg <= -0.03) {
      priceResponseSummary = {
        state: 'SELL_PRESSURE_SUCCEEDED',
        explanation: `SELL agresif (${avgDeltaRatio.toFixed(1)}% delta) berhasil menekan harga turun (${avgPriceChg.toFixed(2)}%).`,
      };
      p4Score = clampScore(tanhNorm(avgDeltaRatio, 18) * 0.65 + tanhNorm(avgPriceChg, 0.45) * 0.35);
      p4Status = 'BEARISH';
    } else if (avgDeltaRatio <= -8 && avgPriceChg >= -0.01) {
      const obWallConfirm =
        orderBook.available && orderBook.imbalancePct >= 6 ? 1.15 : 0.9;
      priceResponseSummary = {
        state: 'SELL_ABSORPTION',
        explanation: `SELL agresif (${avgDeltaRatio.toFixed(1)}% delta) gagal menjatuhkan harga (${avgPriceChg.toFixed(2)}%) — indikasi demand absorption.`,
      };
      p4Score = clampScore(48 * obWallConfirm);
      p4Status = 'BULLISH';
    } else {
      priceResponseSummary = {
        state: 'BALANCED',
        explanation: `Delta MTF seimbang (${avgDeltaRatio.toFixed(1)}%) dengan respons harga proporsional (${avgPriceChg.toFixed(2)}%).`,
      };
      p4Score = clampScore(tanhNorm(avgDeltaRatio, 30) * 0.5 + tanhNorm(avgPriceChg, 0.5) * 0.5);
      p4Status = p4Score >= 15 ? 'BULLISH' : p4Score <= -15 ? 'BEARISH' : 'NEUTRAL';
    }
    p4Quality = Number((liqConfirm * freshnessQuality).toFixed(2));
    p4Summary = `${priceResponseSummary.state} (ΔHarga ${avgPriceChg >= 0 ? '+' : ''}${avgPriceChg.toFixed(2)}%)`;
    p4Audit = `Delta vs ΔHarga${orderBook.available ? ' + L2 liquidity context' : ' (tanpa L2)'}`;
  }

  // =========================================================================
  // P5: Large Trade Activity (never claim institution if identity unknown)
  // =========================================================================
  let p5Score: number | null = null;
  let p5Quality = 0;
  let p5Available = false;
  let p5Status: Trade1DPillarRow['status'] = 'UNAVAILABLE';
  let p5Summary = 'Feed transaksi ukuran besar belum tersedia.';
  let p5Audit = 'UNAVAILABLE';

  if (largeTrades.available) {
    p5Available = true;
    const totalNotional = largeTrades.largeBuyNotionalUsd + largeTrades.largeSellNotionalUsd;
    const totalCount = largeTrades.largeBuyCount + largeTrades.largeSellCount;
    const notionalRatio =
      totalNotional > 0 ? largeTrades.netLargeDeltaUsd / totalNotional : 0;
    const consistencyMult = largeTrades.staggeredExecutionDetected ? 1.05 : 0.8;
    p5Score = clampScore(tanhNorm(notionalRatio * 100, 55) * consistencyMult);
    p5Quality = Number(
      ((totalCount >= 5 && largeTrades.staggeredExecutionDetected ? 0.92 : 0.72) * freshnessQuality).toFixed(2)
    );
    p5Status = p5Score >= 15 ? 'BULLISH' : p5Score <= -15 ? 'BEARISH' : 'NEUTRAL';
    p5Summary = `${largeTrades.largeBuyCount} BUY ($${Math.round(largeTrades.largeBuyNotionalUsd / 1000)}k) vs ${largeTrades.largeSellCount} SELL ($${Math.round(largeTrades.largeSellNotionalUsd / 1000)}k)`;
    p5Audit = `Transaksi besar >=$${largeTrades.thresholdUsd.toLocaleString()} · Identitas pelaku tidak diketahui`;
  }

  // =========================================================================
  // P6: Order Book & Liquidity — OBI = (Bid - Ask) / (Bid + Ask) * 100
  // =========================================================================
  let p6Score: number | null = null;
  let p6Quality = 0;
  let p6Available = false;
  let p6Status: Trade1DPillarRow['status'] = 'UNAVAILABLE';
  let p6Summary = 'Order book L2 belum tersedia.';
  let p6Audit = 'UNAVAILABLE';

  if (orderBook.available) {
    p6Available = true;
    p6Score = clampScore(tanhNorm(orderBook.imbalancePct, 24));
    // Resting liquidity is non-executed & cancellable, so q_6 is capped at 0.85
    p6Quality = Number((0.85 * freshnessQuality).toFixed(2));
    p6Status = p6Score >= 15 ? 'BULLISH' : p6Score <= -15 ? 'BEARISH' : 'NEUTRAL';
    p6Summary = `OBI ${orderBook.imbalancePct >= 0 ? '+' : ''}${orderBook.imbalancePct}% (${orderBook.absorptionSignal})`;
    p6Audit = `${orderBook.source} · Likuiditas pasif (bukan transaksi tereksekusi, q=${p6Quality})`;
  }

  // =========================================================================
  // P7: Derivatives (BTC: OI, Funding, L/S, Liq separated from Spot; Gold: COMEX OI)
  // =========================================================================
  let p7Score: number | null = null;
  let p7Quality = 0;
  let p7Available = false;
  let p7Status: Trade1DPillarRow['status'] = 'UNAVAILABLE';
  let p7Summary =
    instrument === 'XAUUSD'
      ? 'COMEX Derivatives / OI belum tersedia.'
      : 'Data derivatif Futures belum tersedia.';
  let p7Audit = 'UNAVAILABLE';

  if (instrument === 'BTCUSDT') {
    const derivParts: number[] = [];
    const derivNotes: string[] = [];
    let subFeedsAvailable = 0;
    const subFeedsTotal = 4; // FR, L/S, OI, Liq

    if (fundingRate.available && fundingRate.ratePct !== null) {
      subFeedsAvailable++;
      const frScore =
        fundingRate.ratePct > 0.03
          ? -55
          : fundingRate.ratePct < -0.01
          ? 55
          : fundingRate.ratePct > 0.005
          ? 12
          : 0;
      derivParts.push(frScore);
      derivNotes.push(`FR ${fundingRate.ratePct >= 0 ? '+' : ''}${fundingRate.ratePct}%`);
    }
    if (longShortRatio.available && longShortRatio.ratio !== null) {
      subFeedsAvailable++;
      const lsScore =
        longShortRatio.ratio > 1.8 ? -50 : longShortRatio.ratio < 0.85 ? 50 : 0;
      derivParts.push(lsScore);
      derivNotes.push(`L/S ${longShortRatio.ratio}x`);
    }
    if (openInterest.available) {
      subFeedsAvailable++;
      // OI alone NEVER proves short or long bias; note positioning context only
      derivNotes.push(`OI ${openInterest.trend}`);
    }
    if (liquidations.available) {
      subFeedsAvailable++;
      derivNotes.push('Liq LIVE');
    }

    if (derivParts.length > 0 || openInterest.available) {
      p7Available = true;
      const baseDeriv =
        derivParts.length > 0
          ? derivParts.reduce((a, b) => a + b, 0) / derivParts.length
          : 0;
      const oiMult = openInterest.available && openInterest.trend === 'INCREASING' ? 1.08 : 0.95;
      p7Score = clampScore(baseDeriv * oiMult);
      p7Quality = Number(
        (Math.min(1, 0.35 + (subFeedsAvailable / subFeedsTotal) * 0.65) * freshnessQuality).toFixed(2)
      );
      p7Status = p7Score >= 15 ? 'BULLISH' : p7Score <= -15 ? 'BEARISH' : 'NEUTRAL';
      p7Summary = derivNotes.join(' · ');
      p7Audit = `Perp Futures terpisah dari Spot (${subFeedsAvailable}/4 metrik) · OI tidak diasumsikan otomatis short/long`;
    }
  } else {
    // XAUUSD COMEX Derivatives
    if (openInterest.available) {
      p7Available = true;
      const chg = openInterest.changePct ?? 0;
      // OI change alone is context, aligned gently with HTF only as participation context
      const p1Sign = p1Score !== null && Math.abs(p1Score) >= 15 ? Math.sign(p1Score) : 0;
      p7Score = clampScore(p1Sign * Math.min(45, Math.abs(chg) * 12));
      p7Quality = Number((0.75 * freshnessQuality).toFixed(2));
      p7Status = p7Score >= 15 ? 'BULLISH' : p7Score <= -15 ? 'BEARISH' : 'NEUTRAL';
      p7Summary = `COMEX/MT5 OI ${openInterest.valueDisplay} (${chg >= 0 ? '+' : ''}${chg}%)`;
      p7Audit = 'COMEX / MT5 OI positioning context';
    }
  }

  // =========================================================================
  // P8: Faktor Makro & Eksternal (Strictly anti-double-counting!)
  // =========================================================================
  let p8Score: number | null = null;
  let p8Quality = 0;
  let p8Available = false;
  let p8Status: Trade1DPillarRow['status'] = 'UNAVAILABLE';
  let p8Summary =
    instrument === 'BTCUSDT'
      ? 'Feed makro eksternal BTC (non-overlapping P5–P7) belum terpasang.'
      : 'Faktor makro eksternal belum tersedia.';
  let p8Audit = 'UNAVAILABLE';

  const alreadyScoredInP5toP7 = new Set([
    'btc_ob_imb',
    'btc_large',
    'btc_funding',
    'btc_oi',
    'btc_ls',
  ]);
  const validMacro = externalFactors.filter(
    (x) =>
      x.status !== 'UNAVAILABLE' &&
      x.impactOnInstrument !== 'TANPA_BOBOT' &&
      !alreadyScoredInP5toP7.has(x.id)
  );

  if (validMacro.length > 0) {
    p8Available = true;
    const scores: number[] = validMacro.map((m) =>
      m.impactOnInstrument === 'BULLISH' ? 75 : m.impactOnInstrument === 'BEARISH' ? -75 : 0
    );
    const avgQuality =
      validMacro.reduce((acc, m) => acc + (m.status === 'LIVE' ? 1.0 : 0.65), 0) /
      validMacro.length;
    p8Score = clampScore(scores.reduce((a, b) => a + b, 0) / scores.length);
    p8Quality = Number((avgQuality * freshnessQuality).toFixed(2));
    p8Status = p8Score >= 15 ? 'BULLISH' : p8Score <= -15 ? 'BEARISH' : 'NEUTRAL';
    p8Summary = validMacro
      .slice(0, 4)
      .map((m) => `${m.name}:${m.impactOnInstrument}`)
      .join(' · ');
    p8Audit = `${validMacro.length} variabel makro aktif (bebas double-counting)`;
  }

  // Assemble 8 Pillars with exact instrument-specific w_i, q_i, s_i
  const rawList: {
    id: Trade1DPillarRow['id'];
    available: boolean;
    score: number | null;
    qualityFactor: number;
    status: Trade1DPillarRow['status'];
    source: string;
    summary: string;
    auditDetail: string;
  }[] = [
    {
      id: 'P1',
      available: p1Available,
      score: p1Score,
      qualityFactor: p1Quality,
      status: p1Status,
      source: 'Closed HTF OHLC (D1–H1)',
      summary: p1Summary,
      auditDetail: p1Audit,
    },
    {
      id: 'P2',
      available: p2Available,
      score: p2Score,
      qualityFactor: p2Quality,
      status: p2Status,
      source: historicalFlow.hasRealDelta ? 'D1 Executed Delta History' : 'D1 Price History',
      summary: p2Summary,
      auditDetail: p2Audit,
    },
    {
      id: 'P3',
      available: p3Available,
      score: p3Score,
      qualityFactor: p3Quality,
      status: p3Status,
      source: instrument === 'BTCUSDT' ? 'Binance Spot Aggressor' : 'COMEX / MT5 L2 Flow',
      summary: p3Summary,
      auditDetail: p3Audit,
    },
    {
      id: 'P4',
      available: p4Available,
      score: p4Score,
      qualityFactor: p4Quality,
      status: p4Status,
      source: 'Aggressor Delta vs ΔHarga',
      summary: p4Summary,
      auditDetail: p4Audit,
    },
    {
      id: 'P5',
      available: p5Available,
      score: p5Score,
      qualityFactor: p5Quality,
      status: p5Status,
      source: largeTrades.available ? 'Large Trade Stream' : 'UNAVAILABLE',
      summary: p5Summary,
      auditDetail: p5Audit,
    },
    {
      id: 'P6',
      available: p6Available,
      score: p6Score,
      qualityFactor: p6Quality,
      status: p6Status,
      source: orderBook.available ? orderBook.source : 'UNAVAILABLE',
      summary: p6Summary,
      auditDetail: p6Audit,
    },
    {
      id: 'P7',
      available: p7Available,
      score: p7Score,
      qualityFactor: p7Quality,
      status: p7Status,
      source: instrument === 'BTCUSDT' ? 'Perp Futures API' : 'COMEX OI / MT5',
      summary: p7Summary,
      auditDetail: p7Audit,
    },
    {
      id: 'P8',
      available: p8Available,
      score: p8Score,
      qualityFactor: p8Quality,
      status: p8Status,
      source: validMacro.length > 0 ? 'Macro Feeds' : 'UNAVAILABLE',
      summary: p8Summary,
      auditDetail: p8Audit,
    },
  ];

  let sumEffectiveWeight = 0;
  let sumWeightedNumerator = 0;

  const preliminary = rawList.map((r, idx) => {
    const spec = specs[idx];
    const effW = r.available && r.score !== null ? spec.weightPct * r.qualityFactor : 0;
    const num = r.available && r.score !== null ? effW * r.score : 0;
    sumEffectiveWeight += effW;
    sumWeightedNumerator += num;
    return { ...r, spec, effW, num };
  });

  // S_D1 = SUM(w_i * q_i * s_i) / SUM(w_i * q_i)
  const compositeScore =
    sumEffectiveWeight > 0
      ? Number(Math.max(-100, Math.min(100, sumWeightedNumerator / sumEffectiveWeight)).toFixed(1))
      : 0;

  const pillars: Trade1DPillarRow[] = preliminary.map((p) => ({
    id: p.id,
    name: p.spec.name,
    weightPct: p.spec.weightPct,
    qualityFactor: p.qualityFactor,
    weightRationale: p.spec.rationale,
    available: p.available,
    score: p.score,
    weightedNumerator: Number(p.num.toFixed(2)),
    effectiveWeight: Number(p.effW.toFixed(2)),
    contribution:
      sumEffectiveWeight > 0 && p.available ? Number((p.num / sumEffectiveWeight).toFixed(2)) : 0,
    status: p.status,
    source: p.source,
    timestampIso: nowIso,
    summary: p.summary,
    auditDetail: p.auditDetail,
  }));

  // Coverage = SUM(w_i * q_i) / 100 * 100%
  const dataCoveragePct = Number(((sumEffectiveWeight / 100) * 100).toFixed(1));
  // Require minimum HTF Structure (P1) AND Executed Flow (P3), plus >= 70% coverage
  const mandatoryPillarsPresent = p1Available && p3Available;
  const dataCoverageStatus: DataCoverageStatus =
    !mandatoryPillarsPresent || dataCoveragePct < 70
      ? 'INSUFFICIENT_DATA'
      : dataCoveragePct >= 85
      ? 'ANALYSIS_ELIGIBLE'
      : 'ANALYSIS_WITH_WARNING';

  // Conflict & Single-Source Concentration Checks
  let bullPower = 0;
  let bearPower = 0;
  let maxSingleAbsPower = 0;
  let totalAbsPower = 0;
  for (const p of pillars) {
    if (!p.available || p.score === null) continue;
    const absPow = p.effectiveWeight * Math.abs(p.score);
    totalAbsPower += absPow;
    if (absPow > maxSingleAbsPower) maxSingleAbsPower = absPow;
    if (p.score >= 12) bullPower += p.effectiveWeight * p.score;
    else if (p.score <= -12) bearPower += p.effectiveWeight * Math.abs(p.score);
  }
  const maxSide = Math.max(bullPower, bearPower);
  const minSide = Math.min(bullPower, bearPower);
  const conflictRatio = maxSide > 5 ? Number((minSide / maxSide).toFixed(2)) : 1;
  const maxSingleShare = totalAbsPower > 0 ? maxSingleAbsPower / totalAbsPower : 1;

  const htfConflict =
    (d1Struct.direction === 'BULLISH' && h4Struct.direction === 'BEARISH') ||
    (d1Struct.direction === 'BEARISH' && h4Struct.direction === 'BULLISH');

  const mtfAlignmentLabel = !p1Available
    ? 'UNAVAILABLE'
    : htfConflict
    ? 'HTF_CONFLICT (D1 ≠ H4)'
    : conflictRatio >= 0.65
    ? 'PILLAR_CONFLICT'
    : compositeScore >= 15
    ? 'ALIGNED_BULLISH'
    : compositeScore <= -15
    ? 'ALIGNED_BEARISH'
    : 'NEUTRAL';

  // Direction Strength = ABS(S_D1) (explicitly NOT profit probability)
  const directionStrength = Math.round(Math.abs(compositeScore));

  // Initial Classification Thresholds (Section 8)
  let liveClassification: Trade1DDirectionClassification = 'NEUTRAL';
  if (dataCoverageStatus === 'INSUFFICIENT_DATA') {
    liveClassification = 'INSUFFICIENT_DATA';
  } else if (conflictRatio >= 0.72) {
    liveClassification = 'NEUTRAL';
  } else if (compositeScore >= 35) {
    // Consistency check: if single pillar dominates > 68% OR HTF conflicts strongly at borderline score, downgrade to BIAS
    liveClassification =
      maxSingleShare > 0.68 || (htfConflict && compositeScore < 44) ? 'BULLISH_BIAS' : 'BULLISH';
  } else if (compositeScore >= 15) {
    liveClassification = 'BULLISH_BIAS';
  } else if (compositeScore <= -35) {
    liveClassification =
      maxSingleShare > 0.68 || (htfConflict && Math.abs(compositeScore) < 44)
        ? 'BEARISH_BIAS'
        : 'BEARISH';
  } else if (compositeScore <= -15) {
    liveClassification = 'BEARISH_BIAS';
  } else {
    liveClassification = 'NEUTRAL';
  }

  const liveDirection = classificationToDirection(liveClassification);

  // Legacy 5-factor rows for compatibility
  const factors: EvidenceFactorRow[] = [
    {
      code: 'H',
      label: 'Historical Flow (D-1/3D/5D)',
      result: p2Available ? `${p2Status} (${p2Score})` : 'DATA UNAVAILABLE',
      status: p2Status,
      score: p2Score ?? 0,
    },
    {
      code: 'F',
      label: 'Executed Flow (MTF)',
      result: p3Available ? `${avgDeltaRatio >= 0 ? '+' : ''}${avgDeltaRatio.toFixed(1)}%` : 'DATA UNAVAILABLE',
      status: p3Status,
      score: p3Score ?? 0,
    },
    {
      code: 'B',
      label: 'Large Trade Activity',
      result: p5Available ? largeTrades.dominantSide : 'DATA UNAVAILABLE',
      status: p5Status,
      score: p5Score ?? 0,
    },
    {
      code: 'O',
      label: 'Order Book & Liquidity',
      result: p6Available ? `${orderBook.imbalancePct}%` : 'DATA UNAVAILABLE',
      status: p6Status,
      score: p6Score ?? 0,
    },
    {
      code: 'E',
      label: instrument === 'XAUUSD' ? 'Makro & COMEX' : 'Derivatif & Makro',
      result: p7Available || p8Available ? (p8Available ? p8Status : p7Status) : 'DATA UNAVAILABLE',
      status: p8Available ? p8Status : p7Status,
      score: (p8Score ?? p7Score ?? 0),
    },
  ];

  // Dominant & Contradicting Evidence relative to liveClassification
  const targetSign =
    liveClassification === 'BULLISH' || liveClassification === 'BULLISH_BIAS'
      ? 1
      : liveClassification === 'BEARISH' || liveClassification === 'BEARISH_BIAS'
      ? -1
      : 0;

  const availableSorted = pillars
    .filter((p) => p.available && p.score !== null)
    .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));

  const dominantEvidence: string[] = [];
  const contradictingEvidence: string[] = [];

  for (const p of availableSorted) {
    const s = p.score!;
    const line = `${p.id} (w=${p.weightPct}%, q=${p.qualityFactor}, s=${s}): ${p.summary}`;
    if (targetSign === 0) {
      if (Math.abs(s) >= 15) {
        (s > 0 ? dominantEvidence : contradictingEvidence).push(`${p.status} · ${line}`);
      }
    } else if (s * targetSign >= 12) {
      dominantEvidence.push(line);
    } else if (s * targetSign <= -12) {
      contradictingEvidence.push(line);
    }
  }

  if (
    targetSign !== 0 &&
    ((targetSign === -1 && shortTermTrend === 'BULLISH') ||
      (targetSign === 1 && shortTermTrend === 'BEARISH'))
  ) {
    contradictingEvidence.unshift(
      `Kondisi jangka pendek M5/M15 (${shortTermTrend}) bergerak berlawanan sementara terhadap arah harian`
    );
  }

  if (dominantEvidence.length === 0) {
    dominantEvidence.push(
      liveDirection === 'INSUFFICIENT_DATA'
        ? `Cakupan data (${dataCoveragePct}%) atau pilar inti HTF/Executed Flow belum mencukupi.`
        : 'Belum ada pilar bukti dominan yang melampaui ambang konsensus.'
    );
  }
  if (contradictingEvidence.length === 0) {
    contradictingEvidence.push(
      liveDirection === 'NEUTRAL'
        ? 'Bukti BULLISH dan BEARISH seimbang atau saling meniadakan.'
        : 'Tidak ada kontradiksi material antar pilar aktif saat ini.'
    );
  }

  const atr = historicalFlow.atr14Daily > 0 ? historicalFlow.atr14Daily : spotPrice * 0.015;
  const formulaExplanation =
    `S_D1 = Σ(w_i·q_i·s_i)/Σ(w_i·q_i) = ${compositeScore >= 0 ? '+' : ''}${compositeScore.toFixed(1)}/100 · ` +
    `Coverage = ${dataCoveragePct}% (${dataCoverageStatus}) · Konflik = ${(conflictRatio * 100).toFixed(0)}%`;

  return {
    liveDirection,
    liveClassification,
    compositeScore,
    directionStrength,
    dataCoveragePct,
    dataCoverageStatus,
    conflictRatio,
    mtfAlignmentLabel,
    pillars,
    factors,
    dominantEvidence: dominantEvidence.slice(0, 4),
    contradictingEvidence: contradictingEvidence.slice(0, 4),
    historicalFlow,
    priceResponseSummary,
    dataCompletenessPct,
    missingFeeds,
    d1Struct,
    h4Struct,
    h2Struct,
    h1Struct,
    shortTermTrend,
    atr,
    formulaExplanation,
  };
}

function classifyMarketCondition(params: {
  activeDirection: Trade1DSignalResult['direction'];
  shortTermTrend: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  priceResponse: Trade1DSignalResult['priceResponseSummary'];
  spotPrice: number;
  invalidationLevel: number | null;
}): CurrentMarketConditionInfo {
  const { activeDirection, shortTermTrend, priceResponse, spotPrice, invalidationLevel } = params;

  const isInvalidationBreached =
    invalidationLevel !== null &&
    spotPrice > 0 &&
    ((activeDirection === 'BULLISH' && spotPrice <= invalidationLevel) ||
      (activeDirection === 'BEARISH' && spotPrice >= invalidationLevel));

  if (isInvalidationBreached) {
    return {
      state: 'INVALIDATION_BREACHED',
      label: 'Menguji / Menembus Level Invalidasi',
      shortTermTrend,
      explanation: `Harga (${spotPrice}) melewati batas invalidasi sambil menunggu konfirmasi penutupan H1 & konsensus multi-pilar.`,
    };
  }

  if (
    priceResponse.state === 'BUY_ABSORPTION' ||
    priceResponse.state === 'SELL_ABSORPTION'
  ) {
    return {
      state: 'ABSORPTION',
      label:
        priceResponse.state === 'BUY_ABSORPTION'
          ? 'Supply Absorption (Buyer Tertahan)'
          : 'Demand Absorption (Seller Tertahan)',
      shortTermTrend,
      explanation: priceResponse.explanation,
    };
  }

  if (activeDirection === 'BEARISH' && shortTermTrend === 'BULLISH') {
    return {
      state: 'COUNTER_TREND_REBOUND',
      label: 'Rebound Jangka Pendek Melawan Tren Harian',
      shortTermTrend,
      explanation:
        'Candle M5/M15 sedang mengalami rebound, namun arah utama Trade 1D tetap BEARISH selama struktur HTF dan bukti harian belum berubah.',
    };
  }

  if (activeDirection === 'BULLISH' && shortTermTrend === 'BEARISH') {
    return {
      state: 'PULLBACK',
      label: 'Pullback Jangka Pendek Dalam Tren Harian',
      shortTermTrend,
      explanation:
        'Candle M5/M15 mengalami pullback korektif, namun arah utama Trade 1D tetap BULLISH selama level invalidasi dan pilar HTF terjaga.',
    };
  }

  if (
    (activeDirection === 'BULLISH' && shortTermTrend === 'BULLISH') ||
    (activeDirection === 'BEARISH' && shortTermTrend === 'BEARISH')
  ) {
    return {
      state: 'TREND_ALIGNED',
      label: `Selaras Tren Harian (${activeDirection})`,
      shortTermTrend,
      explanation: `Pergerakan M5/M15 saat ini bergerak searah dengan kecenderungan harian ${activeDirection}.`,
    };
  }

  return {
    state: 'CONSOLIDATION',
    label: 'Konsolidasi Intraday / Sideways',
    shortTermTrend,
    explanation: 'Pergerakan jangka pendek M5/M15 bergerak datar dalam rentang intraday.',
  };
}

function computeLevelsForDirection(
  direction: Trade1DSignalResult['direction'],
  spotPrice: number,
  atr: number,
  historicalFlow: HistoricalFlowContext,
  dec: number
): {
  rangeLow: number | null;
  rangeHigh: number | null;
  invalidationLevel: number | null;
  invalidationCondition: string;
} {
  if (direction === 'INSUFFICIENT_DATA' || spotPrice <= 0) {
    return {
      rangeLow: historicalFlow.available ? Number((spotPrice - atr * 0.65).toFixed(dec)) : null,
      rangeHigh: historicalFlow.available ? Number((spotPrice + atr * 0.65).toFixed(dec)) : null,
      invalidationLevel: null,
      invalidationCondition:
        'Menunggu kelengkapan data inti (>=70% coverage + HTF + Executed Flow) sebelum menetapkan batas invalidasi.',
    };
  }

  if (direction === 'BULLISH') {
    const inv = Number(
      Math.max(
        historicalFlow.available ? historicalFlow.prevDayLow : spotPrice - atr * 0.8,
        spotPrice - atr * 0.6
      ).toFixed(dec)
    );
    return {
      rangeLow: Number((spotPrice - atr * 0.35).toFixed(dec)),
      rangeHigh: Number((spotPrice + atr * 0.95).toFixed(dec)),
      invalidationLevel: inv,
      invalidationCondition: `Batal jika harga menembus & close H1 di bawah ${inv.toFixed(dec)} disertai pembalikan struktur HTF & minimal 2 pilar flow.`,
    };
  }

  if (direction === 'BEARISH') {
    const inv = Number(
      Math.min(
        historicalFlow.available ? historicalFlow.prevDayHigh : spotPrice + atr * 0.8,
        spotPrice + atr * 0.6
      ).toFixed(dec)
    );
    return {
      rangeLow: Number((spotPrice - atr * 0.95).toFixed(dec)),
      rangeHigh: Number((spotPrice + atr * 0.35).toFixed(dec)),
      invalidationLevel: inv,
      invalidationCondition: `Batal jika harga menembus & close H1 di atas ${inv.toFixed(dec)} disertai pembalikan struktur HTF & minimal 2 pilar flow.`,
    };
  }

  return {
    rangeLow: Number((spotPrice - atr * 0.5).toFixed(dec)),
    rangeHigh: Number((spotPrice + atr * 0.5).toFixed(dec)),
    invalidationLevel: Number((spotPrice - atr * 0.75).toFixed(dec)),
    invalidationCondition:
      'Keluar dari status NETRAL/BIAS hanya jika S_D1 menembus ±35 dengan konfirmasi HTF & >= 3 pilar mayor searah.',
  };
}

function buildAiConclusion(params: {
  instrument: Instrument;
  classification: Trade1DDirectionClassification;
  initialDirection: Trade1DSignalResult['direction'];
  isRevised: boolean;
  live: RawLiveEvaluation;
  marketCondition: CurrentMarketConditionInfo;
}): string {
  const { instrument, classification, initialDirection, isRevised, live, marketCondition } = params;
  if (classification === 'INSUFFICIENT_DATA') {
    return `Data pasar aktual untuk ${instrument} belum memadai (Coverage ${live.dataCoveragePct}%; hilang: ${live.missingFeeds.join(', ')}). JINI menolak memaksakan arah harian.`;
  }
  if (classification === 'NEUTRAL') {
    return `Kesimpulan harian ${instrument} adalah NETRAL (S_D1=${live.compositeScore}): bukti bullish dan bearish seimbang/konflik (${(live.conflictRatio * 100).toFixed(0)}%) sehingga belum ada dominasi arah menuju penutupan New York.`;
  }
  if (classification === 'BULLISH_BIAS' || classification === 'BEARISH_BIAS') {
    return `Skor komposit S_D1=${live.compositeScore} menunjukkan ${classification.replace('_', ' ')} yang masih lemah (<35 ambang dominan). Menahan panggilan tren penuh hingga dukungan multi-pilar lebih kuat.`;
  }
  const verb = classification === 'BULLISH' ? 'kenaikan' : 'penurunan';
  const revNote = isRevised
    ? ` (direvisi resmi dari ${initialDirection} setelah syarat pembalikan multi-pilar terpenuhi)`
    : '';
  const counterNote =
    marketCondition.state === 'COUNTER_TREND_REBOUND' || marketCondition.state === 'PULLBACK'
      ? ` Kondisi jangka pendek berstatus ${marketCondition.label}, tidak mengubah keputusan harian.`
      : '';
  return `Sintesis 8 pilar ${instrument} (S_D1=${live.compositeScore >= 0 ? '+' : ''}${live.compositeScore}/100, Coverage ${live.dataCoveragePct}%) mendukung kecenderungan ${verb} (${classification}) hingga penutupan New York${revNote}. Pilar utama: ${live.dominantEvidence[0]}.${counterNote}`;
}

/**
 * Strict Revision Rule Evaluator:
 * - Ticks, M5, M15, M30, M45, and Order Book changes NEVER trigger a revision alone.
 * - Requires closed H1 invalidation breach + HTF flip + >=2 major opposing pillars,
 *   OR overwhelming multi-pillar consensus shift (>=3 major pillars + HTF + cooldown).
 */
function evaluateStrictRevision(params: {
  session: DailyDirectionSessionState;
  live: RawLiveEvaluation;
  payload: MarketPayload;
  nowMs: number;
}): DailyDirectionRevision | null {
  const { session, live, payload, nowMs } = params;
  if (live.liveDirection === 'INSUFFICIENT_DATA') return null;

  const active = session.activeDirection;
  const lastChangeMs = Date.parse(
    session.revisions[session.revisions.length - 1]?.timestampIso ?? session.initialTimestampIso
  );
  const elapsedMs = Number.isFinite(lastChangeMs) ? nowMs - lastChangeMs : REVISION_COOLDOWN_MS;

  const p1 = live.pillars.find((p) => p.id === 'P1')!;
  const majorOtherPillars = live.pillars.filter(
    (p) =>
      p.available &&
      p.score !== null &&
      (p.id === 'P2' || p.id === 'P3' || p.id === 'P4' || p.id === 'P7' || p.id === 'P8')
  );

  const closedH1 = getClosedCandles(payload.h1Candles);
  const lastH1Close =
    closedH1[closedH1.length - 1]?.close ?? payload.spotPrice;

  const inv = session.activeInvalidationLevel;

  // Rule R3: Neutral breakout requires |S_D1| >= 35 + >= 3 major pillars + HTF alignment + cooldown
  if (active === 'NEUTRAL') {
    if (elapsedMs < NEUTRAL_BREAKOUT_COOLDOWN_MS) return null;
    if (
      (live.liveDirection === 'BULLISH' || live.liveDirection === 'BEARISH') &&
      Math.abs(live.compositeScore) >= 35 &&
      live.conflictRatio < 0.55
    ) {
      const sign = live.liveDirection === 'BULLISH' ? 1 : -1;
      const alignedMajorCount = [p1, ...majorOtherPillars].filter(
        (p) => p.available && p.score !== null && p.score * sign >= 15
      ).length;
      if (p1.available && p1.score !== null && p1.score * sign >= 25 && alignedMajorCount >= 3) {
        return {
          id: `rev_${nowMs}`,
          previousDirection: active,
          newDirection: live.liveDirection,
          timestampIso: new Date(nowMs).toISOString(),
          triggerRule: 'NEUTRAL_BREAKOUT',
          triggerEvidence: live.dominantEvidence.slice(0, 3),
          aiReason: `Breakout konsensus dari NEUTRAL ke ${live.liveDirection} (S_D1=${live.compositeScore}) dengan ${alignedMajorCount} pilar mayor & HTF searah.`,
          observedPrice: payload.spotPrice,
        };
      }
    }
    return null;
  }

  if (active !== 'BULLISH' && active !== 'BEARISH') return null;

  const oppSign = active === 'BULLISH' ? -1 : 1;
  const targetOppDir: 'BULLISH' | 'BEARISH' = active === 'BULLISH' ? 'BEARISH' : 'BULLISH';

  // Rule R1: Structural Invalidation Breach (requires spot AND closed H1 beyond invalidation + HTF flip)
  const invBreached =
    inv !== null &&
    ((active === 'BULLISH' && payload.spotPrice <= inv && lastH1Close <= inv) ||
      (active === 'BEARISH' && payload.spotPrice >= inv && lastH1Close >= inv));

  const htfFlippedOpposite = p1.available && p1.score !== null && p1.score * oppSign >= 25;
  const supportingOppMajor = majorOtherPillars.filter(
    (p) => p.score !== null && p.score * oppSign >= 15
  ).length;

  if (invBreached && htfFlippedOpposite) {
    if (
      supportingOppMajor >= 2 &&
      live.compositeScore * oppSign >= 35 &&
      live.conflictRatio < 0.65
    ) {
      return {
        id: `rev_${nowMs}`,
        previousDirection: active,
        newDirection: targetOppDir,
        timestampIso: new Date(nowMs).toISOString(),
        triggerRule: 'STRUCTURAL_INVALIDATION_REVERSAL',
        triggerEvidence: [
          `Harga & close H1 menembus invalidasi (${inv})`,
          `P1 HTF berbalik ke ${targetOppDir}`,
          ...live.dominantEvidence.slice(0, 2),
        ],
        aiReason: `Level invalidasi ${inv} ditembus pada penutupan H1 dan dikonfirmasi pembalikan HTF + ${supportingOppMajor} pilar mayor (S_D1=${live.compositeScore}).`,
        observedPrice: payload.spotPrice,
      };
    }

    return {
      id: `rev_${nowMs}`,
      previousDirection: active,
      newDirection: 'NEUTRAL',
      timestampIso: new Date(nowMs).toISOString(),
      triggerRule: 'STRUCTURAL_INVALIDATION_REVERSAL',
      triggerEvidence: [
        `Harga & close H1 menembus invalidasi (${inv})`,
        `P1 HTF tidak lagi mendukung ${active}`,
      ],
      aiReason: `Batas invalidasi ${inv} tertembus sehingga bias ${active} dibatalkan ke NEUTRAL sambil menunggu konsensus penuh.`,
      observedPrice: payload.spotPrice,
    };
  }

  // Rule R2: Overwhelming Multi-Pillar Consensus Shift (with strict 30-min cooldown)
  if (elapsedMs >= REVISION_COOLDOWN_MS) {
    const allMajorAligned = [p1, ...majorOtherPillars].filter(
      (p) => p.available && p.score !== null && p.score * oppSign >= 20
    ).length;
    if (
      live.liveDirection === targetOppDir &&
      live.compositeScore * oppSign >= 40 &&
      p1.available &&
      p1.score !== null &&
      p1.score * oppSign >= 30 &&
      allMajorAligned >= 3 &&
      live.conflictRatio < 0.58
    ) {
      return {
        id: `rev_${nowMs}`,
        previousDirection: active,
        newDirection: targetOppDir,
        timestampIso: new Date(nowMs).toISOString(),
        triggerRule: 'MULTI_PILLAR_CONSENSUS_SHIFT',
        triggerEvidence: live.dominantEvidence.slice(0, 3),
        aiReason: `Pergeseran konsensus besar: S_D1 berbalik ke ${live.compositeScore} dengan dukungan ${allMajorAligned} pilar mayor termasuk HTF.`,
        observedPrice: payload.spotPrice,
      };
    }
  }

  return null;
}

export interface ReconcileTrade1DOptions {
  tradingDate?: string;
  nowMs?: number;
  sessionState?: DailyDirectionSessionState | null;
  lockedRecord?: DailyForecastRecord | null;
  validatedForwardDays?: number;
  forwardBrierScore?: number | null;
  forwardDirectionWinRatePct?: number | null;
}

export function reconcileTrade1DWithSession(
  payload: MarketPayload,
  options: ReconcileTrade1DOptions = {}
): {
  result: Trade1DSignalResult;
  nextSessionState: DailyDirectionSessionState | null;
  newRevision: DailyDirectionRevision | null;
} {
  const nowMs = options.nowMs ?? Date.now();
  const tradingDate = options.tradingDate ?? new Date(nowMs).toISOString().slice(0, 10);
  const { stage, sessionBoundary } = getDailyCycleStage(payload.instrument);
  const dec = payload.instrument === 'XAUUSD' ? 2 : 1;

  const live = evaluateEightPillarsLive(payload, nowMs);
  const liveLevels = computeLevelsForDirection(
    live.liveDirection,
    payload.spotPrice,
    live.atr,
    live.historicalFlow,
    dec
  );

  // Statistical Calibration Honesty Gate — NEVER static sigmoid from S_D1!
  const sampleCount = options.validatedForwardDays ?? 0;
  const brier = options.forwardBrierScore ?? null;
  const empiricalWinRate = options.forwardDirectionWinRatePct ?? null;
  const isStatisticallyValidated =
    sampleCount >= REQUIRED_CALIBRATION_DAYS &&
    brier !== null &&
    brier < 0.25 &&
    empiricalWinRate !== null;

  const probabilityStatus: Trade1DSignalResult['probabilityStatus'] = isStatisticallyValidated
    ? 'VALIDATED'
    : sampleCount > 0
    ? 'PRELIMINARY_SAMPLE'
    : 'UNVALIDATED';

  let calibratedProbability: number | null = null;
  let probabilityNote = `BELUM TERVALIDASI STATISTIK (${sampleCount}/${REQUIRED_CALIBRATION_DAYS} hari EOD forward). Menampilkan Direction Strength saja.`;

  if (isStatisticallyValidated && live.liveDirection !== 'INSUFFICIENT_DATA') {
    // Strictly calibrated from empirical out-of-sample EOD accuracy & Brier reliability (no static sigmoid!)
    const reliabilityWeight = Math.max(0.25, Math.min(1, 1 - brier! * 2));
    const shrunkProb = 50 + (empiricalWinRate! - 50) * reliabilityWeight;
    calibratedProbability =
      live.liveDirection === 'NEUTRAL'
        ? 50
        : Number(Math.min(78, Math.max(50, shrunkProb)).toFixed(1));
    probabilityNote = `Tervalidasi forward empiris (${sampleCount} hari EOD · Akurasi ${empiricalWinRate}% · Brier ${brier!.toFixed(3)}).`;
  } else if (sampleCount > 0) {
    probabilityNote = `Sampel awal (${sampleCount}/${REQUIRED_CALIBRATION_DAYS} hari EOD) — BELUM TERVALIDASI STATISTIK.`;
  }

  // Hydrate baseline from Firestore Pre-London record if present & matching today
  const lockedSnap =
    options.lockedRecord &&
    options.lockedRecord.tradingDate === tradingDate &&
    options.lockedRecord.instrument === payload.instrument
      ? options.lockedRecord.preLondonSnapshot
      : null;

  let session = options.sessionState ?? null;
  if (session && (session.instrument !== payload.instrument || session.tradingDate !== tradingDate)) {
    session = null;
  }

  if (
    lockedSnap &&
    (!session || session.lockType !== 'PRE_LONDON' || session.initialDirection !== lockedSnap.direction)
  ) {
    const lockedCls: Trade1DDirectionClassification =
      lockedSnap.direction === 'BULLISH'
        ? 'BULLISH'
        : lockedSnap.direction === 'BEARISH'
        ? 'BEARISH'
        : lockedSnap.direction === 'INSUFFICIENT_DATA'
        ? 'INSUFFICIENT_DATA'
        : 'NEUTRAL';
    session = {
      instrument: payload.instrument,
      tradingDate,
      sessionBoundary,
      initialDirection: lockedSnap.direction,
      initialClassification: session?.initialClassification ?? lockedCls,
      initialCompositeScore: session?.initialCompositeScore ?? live.compositeScore,
      initialConclusion: `Baseline Pre-London terkunci pada ${lockedSnap.lockedAtIso.slice(11, 16)} UTC.`,
      initialStrength: session?.initialStrength ?? live.directionStrength,
      initialDataCoveragePct: session?.initialDataCoveragePct ?? live.dataCoveragePct,
      initialAnchorPrice: lockedSnap.anchorPrice,
      initialInvalidationLevel: lockedSnap.invalidationLevel,
      initialRangeLow: lockedSnap.rangeLow,
      initialRangeHigh: lockedSnap.rangeHigh,
      initialEvidence: session?.initialEvidence ?? live.dominantEvidence,
      initialTimestampIso: lockedSnap.lockedAtIso,
      lockType: 'PRE_LONDON',
      activeDirection: session?.activeDirection ?? lockedSnap.direction,
      activeClassification: session?.activeClassification ?? lockedCls,
      activeInvalidationLevel: session?.activeInvalidationLevel ?? lockedSnap.invalidationLevel,
      activeRangeLow: session?.activeRangeLow ?? lockedSnap.rangeLow,
      activeRangeHigh: session?.activeRangeHigh ?? lockedSnap.rangeHigh,
      revisions: session?.revisions ?? [],
      lastUpdatedIso: new Date(nowMs).toISOString(),
    };
  }

  let newRevision: DailyDirectionRevision | null = null;
  let nextSessionState: DailyDirectionSessionState | null = session;

  if (!session || session.initialDirection === 'INSUFFICIENT_DATA') {
    if (live.liveDirection !== 'INSUFFICIENT_DATA') {
      const utcHour = new Date(nowMs).getUTCHours();
      const lockType: DailyDirectionSessionState['lockType'] =
        utcHour < 8 ? 'PRE_LONDON' : 'SESSION_LOCK';
      const initCondition = classifyMarketCondition({
        activeDirection: live.liveDirection,
        shortTermTrend: live.shortTermTrend,
        priceResponse: live.priceResponseSummary,
        spotPrice: payload.spotPrice,
        invalidationLevel: liveLevels.invalidationLevel,
      });
      const initConclusion = buildAiConclusion({
        instrument: payload.instrument,
        classification: live.liveClassification,
        initialDirection: live.liveDirection,
        isRevised: false,
        live,
        marketCondition: initCondition,
      });

      nextSessionState = {
        instrument: payload.instrument,
        tradingDate,
        sessionBoundary,
        initialDirection: live.liveDirection,
        initialClassification: live.liveClassification,
        initialCompositeScore: live.compositeScore,
        initialConclusion: initConclusion,
        initialStrength: live.directionStrength,
        initialDataCoveragePct: live.dataCoveragePct,
        initialAnchorPrice: payload.spotPrice,
        initialInvalidationLevel: liveLevels.invalidationLevel,
        initialRangeLow: liveLevels.rangeLow,
        initialRangeHigh: liveLevels.rangeHigh,
        initialEvidence: live.dominantEvidence,
        initialTimestampIso: new Date(nowMs).toISOString(),
        lockType,
        activeDirection: live.liveDirection,
        activeClassification: live.liveClassification,
        activeInvalidationLevel: liveLevels.invalidationLevel,
        activeRangeLow: liveLevels.rangeLow,
        activeRangeHigh: liveLevels.rangeHigh,
        revisions: [],
        lastUpdatedIso: new Date(nowMs).toISOString(),
      };
    }
  } else {
    // Session locked: NEVER recalculate initialDirection from live ticks!
    newRevision = evaluateStrictRevision({
      session,
      live,
      payload,
      nowMs,
    });

    if (newRevision) {
      const revLevels = computeLevelsForDirection(
        newRevision.newDirection,
        payload.spotPrice,
        live.atr,
        live.historicalFlow,
        dec
      );
      const revCls: Trade1DDirectionClassification =
        newRevision.newDirection === 'BULLISH'
          ? 'BULLISH'
          : newRevision.newDirection === 'BEARISH'
          ? 'BEARISH'
          : 'NEUTRAL';
      nextSessionState = {
        ...session,
        activeDirection: newRevision.newDirection,
        activeClassification: revCls,
        activeInvalidationLevel: revLevels.invalidationLevel,
        activeRangeLow: revLevels.rangeLow,
        activeRangeHigh: revLevels.rangeHigh,
        revisions: [...session.revisions, newRevision],
        lastUpdatedIso: newRevision.timestampIso,
      };
    } else {
      nextSessionState = {
        ...session,
        lastUpdatedIso: new Date(nowMs).toISOString(),
      };
    }
  }

  const finalDirection = nextSessionState?.activeDirection ?? live.liveDirection;
  const finalClassification: Trade1DDirectionClassification =
    nextSessionState?.activeClassification ?? live.liveClassification;
  const initialDirection = nextSessionState?.initialDirection ?? live.liveDirection;
  const initialClassification =
    nextSessionState?.initialClassification ?? live.liveClassification;
  const isRevised = Boolean(
    nextSessionState && nextSessionState.revisions.length > 0
  );

  const activeLevels = computeLevelsForDirection(
    finalDirection,
    nextSessionState?.initialAnchorPrice ?? payload.spotPrice,
    live.atr,
    live.historicalFlow,
    dec
  );
  const invalidationLevel =
    nextSessionState?.activeInvalidationLevel ?? activeLevels.invalidationLevel;
  const rangeLow = nextSessionState?.activeRangeLow ?? activeLevels.rangeLow;
  const rangeHigh = nextSessionState?.activeRangeHigh ?? activeLevels.rangeHigh;

  const currentMarketCondition = classifyMarketCondition({
    activeDirection: finalDirection,
    shortTermTrend: live.shortTermTrend,
    priceResponse: live.priceResponseSummary,
    spotPrice: payload.spotPrice,
    invalidationLevel,
  });

  const aiFinalConclusion = buildAiConclusion({
    instrument: payload.instrument,
    classification: finalClassification,
    initialDirection,
    isRevised,
    live,
    marketCondition: currentMarketCondition,
  });

  const weightModelLabel =
    payload.instrument === 'XAUUSD'
      ? 'XAUUSD Model (HTF 25% · Makro 10% · COMEX 7%)'
      : 'BTCUSDT Model (HTF 18% · Flow 18% · Deriv 12%)';

  const result: Trade1DSignalResult = {
    instrument: payload.instrument,
    weightModelLabel,
    direction: finalDirection,
    directionClassification: finalClassification,
    initialDirection,
    initialClassification,
    initialCompositeScore: nextSessionState?.initialCompositeScore ?? null,
    isRevised,
    lockType: nextSessionState?.lockType ?? 'UNLOCKED',
    lockedAtIso: nextSessionState?.initialTimestampIso ?? null,
    headline: directionLabelId(finalClassification),
    horizon: 'Pre-London → New York Close',
    sessionBoundary,
    cycleStage: stage,
    rangeLow,
    rangeHigh,
    invalidationLevel,
    invalidationCondition: activeLevels.invalidationCondition,
    compositeScore: live.compositeScore,
    directionStrength: live.directionStrength,
    dataCoveragePct: live.dataCoveragePct,
    dataCoverageStatus: live.dataCoverageStatus,
    conflictRatio: live.conflictRatio,
    mtfAlignmentLabel: live.mtfAlignmentLabel,
    calibratedProbability,
    probabilityStatus,
    probabilitySampleCount: sampleCount,
    probabilityRequiredSamples: REQUIRED_CALIBRATION_DAYS,
    probabilityNote,
    uncalibratedScore: live.compositeScore,
    aiFinalConclusion,
    dominantEvidence: live.dominantEvidence,
    contradictingEvidence: live.contradictingEvidence,
    currentMarketCondition,
    pillars: live.pillars,
    formulaExplanation: live.formulaExplanation,
    revisions: nextSessionState?.revisions ?? [],
    dataCompletenessPct: live.dataCompletenessPct,
    missingFeeds: live.missingFeeds,
    priceResponseSummary: live.priceResponseSummary,
    factors: live.factors,
    historicalFlow: live.historicalFlow,
    mtfDeltaBuckets: payload.mtfDeltaBuckets,
    orderBook: payload.orderBook,
    largeTrades: payload.largeTrades,
    openInterest: payload.openInterest,
    fundingRate: payload.fundingRate,
    liquidations: payload.liquidations,
    longShortRatio: payload.longShortRatio,
    externalFactors: payload.externalFactors,
    feedAudit: payload.feedAudit,
    computedAtIso: new Date(nowMs).toISOString(),
  };

  return { result, nextSessionState, newRevision };
}

export function computeTrade1DSignal(
  payload: MarketPayload,
  options: ReconcileTrade1DOptions = {}
): Trade1DSignalResult {
  return reconcileTrade1DWithSession(payload, options).result;
}

/**
 * Walk-Forward Historical Backtest separated cleanly for XAUUSD vs BTCUSDT
 * on real fetched D1 candles, measuring Direction Accuracy, Coverage, False Reversals,
 * Prediction Stability, Range Error, Invalidation Performance, and Brier Score vs Baselines.
 */
export function runWalkForwardBacktest(params: {
  instrument: Instrument;
  dailyCandles: Candle[];
  spreadCostBps: number;
  slippageCostBps: number;
}): BacktestSummary {
  const { instrument, dailyCandles, spreadCostBps, slippageCostBps } = params;
  const totalCostBps = spreadCostBps + slippageCostBps;
  const costPct = totalCostBps / 100;
  const specs = getWeightSpecsForInstrument(instrument);
  const wP1 = specs[0].weightPct; // 25 Gold / 18 BTC
  const wP2 = specs[1].weightPct; // 15 Gold / 12 BTC
  const wP34 = specs[2].weightPct + specs[3].weightPct; // Executed Flow + Price Response (27 Gold / 30 BTC)

  const rows: BacktestTradeRow[] = [];
  if (dailyCandles.length < 25) {
    return {
      instrument,
      totalDays: 0,
      walkForwardSplitNote: 'Data historis D1 tidak mencukupi (< 25 hari).',
      jiniWinRatePct: 0,
      baselineD1WinRatePct: 0,
      baselineH4WinRatePct: 0,
      coveragePct: 0,
      falseReversalCount: 0,
      falseReversalRatePct: 0,
      predictionStabilityPct: 0,
      rangeForecastErrorPct: 0,
      invalidationHitRatePct: 0,
      avgProbabilityError: 0,
      brierScore: 0,
      totalNetReturnPct: 0,
      maxDrawdownPct: 0,
      costAssumptionBps: totalCostBps,
      beatsBaselines: false,
      rows: [],
    };
  }

  const splitIdx = Math.max(15, Math.floor(dailyCandles.length * 0.35));
  let equity = 100;
  let peak = 100;
  let maxDd = 0;
  let brierSum = 0;
  let probErrSum = 0;
  let jiniWins = 0;
  let d1BaseWins = 0;
  let h4BaseWins = 0;
  let rangeErrSum = 0;
  let invalidationTriggered = 0;
  let falseReversals = 0;
  let stablePredictions = 0;
  let coverageSum = 0;

  for (let i = splitIdx; i < dailyCandles.length - 1; i++) {
    const sliceHist = dailyCandles.slice(Math.max(0, i - 25), i);
    const dPrev1 = dailyCandles[i - 1];
    const dPrev2 = dailyCandles[i - 2];
    const dPrev3 = dailyCandles[i - 3];
    const targetDay = dailyCandles[i];

    // P1 proxy on historical D1 closed bars
    const htfStruct = measureTimeframeStructure(sliceHist, false);
    const s1 = htfStruct.score; // -100..+100

    // P2: D-1 (50%), D-3 (30%), D-5 (20%)
    const ret1 = dPrev2.close > 0 ? ((dPrev1.close - dPrev2.close) / dPrev2.close) * 100 : 0;
    const ret3 = dPrev3.close > 0 ? ((dPrev1.close - dPrev3.close) / dPrev3.close) * 100 : 0;
    const d5Ref = dailyCandles[Math.max(0, i - 5)];
    const ret5 = d5Ref.close > 0 ? ((dPrev1.close - d5Ref.close) / d5Ref.close) * 100 : 0;
    const s2 = clampScore(
      tanhNorm(ret1, 1.5) * 0.5 + tanhNorm(ret3, 2.8) * 0.3 + tanhNorm(ret5, 4.0) * 0.2
    );

    // P3+P4 proxy (only real delta if present on historical bars)
    const hasRealDelta = typeof dPrev1.delta === 'number' && dPrev1.volume > 0;
    let s34 = 0;
    let q34 = 0;
    if (hasRealDelta) {
      const dr = ((dPrev1.delta ?? 0) / dPrev1.volume) * 100;
      const aligned = Math.sign(dr) === Math.sign(ret1) ? 1.1 : -0.5;
      s34 = clampScore(tanhNorm(dr, 16) * 0.65 + aligned * 25);
      q34 = 0.9;
    }

    const num = wP1 * 1 * s1 + wP2 * (hasRealDelta ? 1 : 0.72) * s2 + wP34 * q34 * s34;
    const den = wP1 * 1 + wP2 * (hasRealDelta ? 1 : 0.72) + wP34 * q34;
    const sD1 = den > 0 ? num / den : 0;
    coverageSum += (den / 100) * 100;

    // Conservative walk-forward decision threshold scaled to available historical pillars
    const jiniDirection: BacktestTradeRow['jiniDirection'] =
      sD1 >= 18 ? 'BULLISH' : sD1 <= -18 ? 'BEARISH' : 'NEUTRAL';
    const jiniProb = Number(
      Math.min(72, Math.max(50, 50 + Math.abs(sD1) * 0.25)).toFixed(1)
    );

    const atr = calcAtr14(sliceHist) || targetDay.open * 0.015;
    const expRangeHigh =
      jiniDirection === 'BULLISH' ? targetDay.open + atr * 0.95 : targetDay.open + atr * 0.35;
    const expRangeLow =
      jiniDirection === 'BEARISH' ? targetDay.open - atr * 0.95 : targetDay.open - atr * 0.35;
    const expSpan = Math.max(0.0001, expRangeHigh - expRangeLow);
    const actSpan = Math.max(0.0001, targetDay.high - targetDay.low);
    rangeErrSum += (Math.abs(actSpan - expSpan) / Math.max(0.0001, targetDay.open)) * 100;

    const invLevel =
      jiniDirection === 'BULLISH'
        ? Math.max(dPrev1.low, targetDay.open - atr * 0.6)
        : jiniDirection === 'BEARISH'
        ? Math.min(dPrev1.high, targetDay.open + atr * 0.6)
        : null;

    const actualRetPct = ((targetDay.close - targetDay.open) / targetDay.open) * 100;
    const actualUp = targetDay.close >= targetDay.open;

    const jiniCorrect =
      jiniDirection === 'NEUTRAL'
        ? Math.abs(actualRetPct) < 0.45
        : (jiniDirection === 'BULLISH' && actualUp) ||
          (jiniDirection === 'BEARISH' && !actualUp);

    const hitInv =
      invLevel !== null &&
      ((jiniDirection === 'BULLISH' && targetDay.low <= invLevel) ||
        (jiniDirection === 'BEARISH' && targetDay.high >= invLevel));
    if (hitInv) {
      invalidationTriggered++;
      if (jiniCorrect) falseReversals++; // Price wicked past invalidation yet closed in original predicted direction
    } else {
      stablePredictions++;
    }

    const baselineD1Correct = (ret1 >= 0 && actualUp) || (ret1 < 0 && !actualUp);
    const ma3 = (dPrev1.close + dPrev2.close + dPrev3.close) / 3;
    const baselineH4Correct =
      (dPrev1.close >= ma3 && actualUp) || (dPrev1.close < ma3 && !actualUp);

    const grossReturnPct =
      jiniDirection === 'BULLISH'
        ? actualRetPct
        : jiniDirection === 'BEARISH'
        ? -actualRetPct
        : 0;
    const netReturnPct =
      jiniDirection === 'NEUTRAL' ? 0 : Number((grossReturnPct - costPct).toFixed(3));

    equity = equity * (1 + netReturnPct / 100);
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, ((peak - equity) / peak) * 100);

    const p = jiniProb / 100;
    const outcome = jiniCorrect ? 1 : 0;
    brierSum += Math.pow(p - outcome, 2);
    probErrSum += Math.abs(p - outcome);

    if (jiniCorrect) jiniWins++;
    if (baselineD1Correct) d1BaseWins++;
    if (baselineH4Correct) h4BaseWins++;

    rows.push({
      date: new Date(targetDay.time * 1000).toISOString().slice(0, 10),
      anchorOpen: targetDay.open,
      actualClose: targetDay.close,
      actualHigh: targetDay.high,
      actualLow: targetDay.low,
      jiniDirection,
      jiniProb,
      jiniCorrect,
      baselineD1Correct,
      baselineH4Correct,
      grossReturnPct: Number(grossReturnPct.toFixed(3)),
      netReturnPct,
    });
  }

  const totalDays = rows.length || 1;
  const jiniWinRatePct = Number(((jiniWins / totalDays) * 100).toFixed(1));
  const baselineD1WinRatePct = Number(((d1BaseWins / totalDays) * 100).toFixed(1));
  const baselineH4WinRatePct = Number(((h4BaseWins / totalDays) * 100).toFixed(1));

  return {
    instrument,
    totalDays: rows.length,
    walkForwardSplitNote: `Walk-forward terpisah ${instrument} (bobot model ${instrument}) pada ${rows.length} hari out-of-sample setelah ${splitIdx} hari warm-up.`,
    jiniWinRatePct,
    baselineD1WinRatePct,
    baselineH4WinRatePct,
    coveragePct: Number((coverageSum / totalDays).toFixed(1)),
    falseReversalCount: falseReversals,
    falseReversalRatePct: Number(((falseReversals / totalDays) * 100).toFixed(1)),
    predictionStabilityPct: Number(((stablePredictions / totalDays) * 100).toFixed(1)),
    rangeForecastErrorPct: Number((rangeErrSum / totalDays).toFixed(2)),
    invalidationHitRatePct: Number(((invalidationTriggered / totalDays) * 100).toFixed(1)),
    avgProbabilityError: Number(((probErrSum / totalDays) * 100).toFixed(1)),
    brierScore: Number((brierSum / totalDays).toFixed(3)),
    totalNetReturnPct: Number((equity - 100).toFixed(2)),
    maxDrawdownPct: Number(maxDd.toFixed(2)),
    costAssumptionBps: totalCostBps,
    beatsBaselines:
      jiniWinRatePct > baselineD1WinRatePct && jiniWinRatePct > baselineH4WinRatePct,
    rows: rows.slice().reverse(),
  };
}
