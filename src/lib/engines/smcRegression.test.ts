import assert from 'node:assert/strict';
import type { Candle, Instrument, LargeTradeActivity, OrderBookSnapshot } from '../../types/market';
import { computeSmcSignal } from './smcEngine';
import { analyzeSessionConflict } from './sessionConflictEngine';
import { reconcileTrade1DWithSession } from './trade1dEngine';

const EMPTY_BOOK: OrderBookSnapshot = {
  available: false,
  source: 'UNAVAILABLE',
  totalBidQty: 0,
  totalAskQty: 0,
  imbalancePct: 0,
  topBidPrice: 0,
  topAskPrice: 0,
  bidWallPrice: null,
  askWallPrice: null,
  absorptionSignal: 'UNAVAILABLE',
};

const EMPTY_LARGE: LargeTradeActivity = {
  available: false,
  label: 'Large Trade Activity / Institutional Proxy',
  thresholdUsd: 100000,
  largeBuyCount: 0,
  largeSellCount: 0,
  largeBuyNotionalUsd: 0,
  largeSellNotionalUsd: 0,
  netLargeDeltaUsd: 0,
  staggeredExecutionDetected: false,
  dominantSide: 'UNAVAILABLE',
};

const EMPTY_OI = {
  available: false,
  valueDisplay: 'N/A',
  changePct: null,
  trend: 'UNAVAILABLE' as const,
};

const EMPTY_FUNDING = {
  available: false,
  ratePct: null,
  sentiment: 'UNAVAILABLE' as const,
};

function makeD1History(dayStartSec: number, basePrice: number, count = 20): Candle[] {
  const out: Candle[] = [];
  const halfRange = basePrice > 10000 ? 600 : 25;
  for (let i = count; i >= 1; i--) {
    const t = dayStartSec - i * 86400;
    const p = basePrice - (count - i) * 2;
    out.push({
      time: t,
      open: p,
      high: p + halfRange,
      low: p - halfRange,
      close: p + 1,
      volume: 15000,
      isClosed: true,
    });
  }
  return out;
}

function makeBar(
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 100,
  takerBuyVolume?: number,
  isClosed = true
): Candle {
  const bv = takerBuyVolume;
  const sv = typeof bv === 'number' ? Math.max(0, volume - bv) : undefined;
  return {
    time,
    open,
    high,
    low,
    close,
    volume,
    takerBuyVolume: bv,
    takerSellVolume: sv,
    delta: typeof bv === 'number' && typeof sv === 'number' ? bv - sv : undefined,
    isClosed,
  };
}

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

// Reference day: 2026-05-12 (Summer: London BST UTC+1, NY EDT UTC-4)
// London Open 08:00 BST = 07:00 UTC
// NY Open 08:00 EDT = 12:00 UTC
const DAY_UTC = Math.floor(Date.UTC(2026, 4, 12, 0, 0, 0) / 1000);
const D1_BTC = makeD1History(DAY_UTC, 60000, 20);
const D1_XAU = makeD1History(DAY_UTC, 3200, 20);

function buildAsiaRangeBars(dayStart: number, base: number, stepRange: number): Candle[] {
  const bars: Candle[] = [];
  // Asia 00:00..06:45 UTC (28 x M15 bars) oscillating smoothly inside [base - stepRange, base + stepRange]
  for (let i = 0; i < 28; i++) {
    const t = dayStart + i * 900;
    const wave = Math.sin(i * 0.55) * stepRange * 0.7;
    const open = base + wave;
    const close = base + Math.sin((i + 1) * 0.55) * stepRange * 0.7;
    const high = Math.min(base + stepRange, Math.max(open, close) + stepRange * 0.2);
    const low = Math.max(base - stepRange, Math.min(open, close) - stepRange * 0.2);
    bars.push(makeBar(t, open, high, low, close, 120, 62));
  }
  return bars;
}

function buildLondonSweepAsiaHighReversalBars(dayStart: number): {
  m15: Candle[];
  m5: Candle[];
  nowMs: number;
} {
  const asia = buildAsiaRangeBars(dayStart, 60000, 120);
  const asiaHigh = Math.max(...asia.map((b) => b.high));
  // London Open 07:00 UTC (28 * 900 = +7h)
  const ldnStart = dayStart + 7 * 3600;
  const ldn: Candle[] = [
    // Build a swing high & swing low structure inside London before sweep
    makeBar(ldnStart + 0 * 900, 60040, 60095, 60015, 60080, 180, 105),
    makeBar(ldnStart + 1 * 900, 60080, 60105, 60020, 60030, 170, 75),
    makeBar(ldnStart + 2 * 900, 60030, 60085, 60005, 60070, 160, 95),
    // Sweep bar: pokes above Asia High (asiaHigh + 45) with upper rejection wick & closes back below Asia High
    makeBar(ldnStart + 3 * 900, 60070, asiaHigh + 45, 60045, asiaHigh - 25, 420, 290),
    // Bearish displacement + Bearish CHoCH breaking below 60005 and creating Bearish FVG (prev.low=60045, next.high=59920)
    makeBar(ldnStart + 4 * 900, asiaHigh - 25, asiaHigh - 10, 59870, 59880, 480, 110),
    makeBar(ldnStart + 5 * 900, 59880, 59920, 59830, 59850, 310, 90),
    // Retracement back into Bearish FVG / OB zone [59920 .. 60045]
    makeBar(ldnStart + 6 * 900, 59850, 59970, 59845, 59955, 190, 85),
  ];
  const m15 = [...asia, ...ldn];
  return {
    m15,
    m5: m15,
    nowMs: (ldnStart + 7 * 900) * 1000,
  };
}

// TEST 1: London sweep Asian High kemudian bearish reversal
runTest('1. London sweep Asian High -> bearish reversal', () => {
  const { m15, m5, nowMs } = buildLondonSweepAsiaHighReversalBars(DAY_UTC);
  const res = computeSmcSignal({
    instrument: 'BTCUSDT',
    timeframe: 'M15',
    candles: m15,
    dailyCandles: D1_BTC,
    h4Candles: D1_BTC,
    h1Candles: m15,
    m15Candles: m15,
    m5Candles: m5,
    liveBid: 59955,
    liveAsk: 59960,
    spread: 5,
    sourceLabel: 'TEST',
    feedHealth: 'LIVE',
    nowMs,
  });
  assert.equal(res.liquidityEvent?.confirmed, true);
  assert.equal(res.liquidityEvent?.levelType, 'ASIA_HIGH');
  assert.equal(res.setupType, 'LONDON_SWEEP_ASIA_HIGH_REVERSAL');
  assert.equal(res.signal, 'SELL');
  assert.equal(res.setupStage, 'ENTRY_TRIGGERED');
  assert.ok(res.stopLoss !== null && res.stopLoss > res.entry!);
  assert.ok(res.takeProfit1 !== null && res.takeProfit1 < res.entry!);
});

// TEST 2: London sweep Asian Low kemudian bullish reversal
runTest('2. London sweep Asian Low -> bullish reversal', () => {
  const asia = buildAsiaRangeBars(DAY_UTC, 60080, 140);
  const asiaLow = Math.min(...asia.map((b) => b.low));
  const ldnStart = DAY_UTC + 7 * 3600;
  const ldn: Candle[] = [
    makeBar(ldnStart + 0 * 900, 59990, 60020, 59945, 59955, 170, 65),
    makeBar(ldnStart + 1 * 900, 59955, 60030, 59940, 60010, 160, 95),
    makeBar(ldnStart + 2 * 900, 60010, 60020, 59955, 59970, 150, 65),
    // Sweep below Asian Low with lower rejection wick & close back inside
    makeBar(ldnStart + 3 * 900, 59970, 59985, asiaLow - 45, asiaLow + 28, 430, 140),
    // Bullish displacement + CHoCH breaking above 60030 with Bullish FVG (prev.high=59985, next.low=60095)
    makeBar(ldnStart + 4 * 900, asiaLow + 28, 60145, asiaLow + 15, 60135, 510, 390),
    makeBar(ldnStart + 5 * 900, 60135, 60170, 60095, 60150, 290, 200),
    // Retracement into Bullish FVG / OB zone [59985..60095] without breaking Asia High (~60220)
    makeBar(ldnStart + 6 * 900, 60150, 60155, 60035, 60050, 180, 105),
  ];
  const m15 = [...asia, ...ldn];
  const res = computeSmcSignal({
    instrument: 'BTCUSDT',
    timeframe: 'M15',
    candles: m15,
    dailyCandles: D1_BTC,
    h4Candles: D1_BTC,
    h1Candles: m15,
    m15Candles: m15,
    m5Candles: m15,
    liveBid: 60035,
    liveAsk: 60040,
    spread: 5,
    sourceLabel: 'TEST',
    feedHealth: 'LIVE',
    nowMs: (ldnStart + 7 * 900) * 1000,
  });
  assert.equal(res.liquidityEvent?.confirmed, true);
  assert.equal(res.liquidityEvent?.levelType, 'ASIA_LOW');
  assert.equal(res.setupType, 'LONDON_SWEEP_ASIA_LOW_REVERSAL');
  assert.equal(res.signal, 'BUY');
  assert.equal(res.setupStage, 'ENTRY_TRIGGERED');
});

// TEST 3: London melanjutkan arah Asia
runTest('3. London continues Asia direction', () => {
  const asia: Candle[] = [];
  for (let i = 0; i < 22; i++) {
    const t = DAY_UTC + i * 900;
    const o = 60000 + i * 10;
    asia.push(makeBar(t, o, o + 18, o - 6, o + 10, 120, 80));
  }
  // Asia swing high peak at i=22, then 5-bar consolidation pullback inside Asia before London Open
  const peak = 60240;
  asia.push(makeBar(DAY_UTC + 22 * 900, 60220, peak, 60210, 60230, 140, 90));
  asia.push(makeBar(DAY_UTC + 23 * 900, 60230, 60232, 60190, 60195, 110, 50));
  asia.push(makeBar(DAY_UTC + 24 * 900, 60195, 60210, 60175, 60185, 105, 50));
  asia.push(makeBar(DAY_UTC + 25 * 900, 60185, 60205, 60178, 60200, 110, 60));
  asia.push(makeBar(DAY_UTC + 26 * 900, 60200, 60220, 60190, 60215, 120, 75));
  asia.push(makeBar(DAY_UTC + 27 * 900, 60215, 60230, 60205, 60225, 130, 85));

  const asiaHigh = Math.max(...asia.map((b) => b.high)); // 60240
  const ldnStart = DAY_UTC + 7 * 3600;
  const ldn: Candle[] = [
    // London breaks & accepts above Asia High (60240) with Bullish BOS + displacement + Bullish FVG [60320..60385]
    makeBar(ldnStart + 0 * 900, 60225, 60320, 60220, 60315, 420, 320),
    makeBar(ldnStart + 1 * 900, 60315, 60430, 60310, 60420, 460, 350),
    makeBar(ldnStart + 2 * 900, 60420, 60450, 60385, 60435, 240, 170),
    // Controlled pullback into Bullish FVG [60320..60385] without closing below 60320
    makeBar(ldnStart + 3 * 900, 60435, 60440, 60375, 60385, 130, 55),
    makeBar(ldnStart + 4 * 900, 60385, 60395, 60335, 60350, 120, 65),
  ];
  const m15 = [...asia, ...ldn];
  const res = computeSmcSignal({
    instrument: 'BTCUSDT',
    timeframe: 'M15',
    candles: m15,
    dailyCandles: D1_BTC,
    h4Candles: D1_BTC,
    h1Candles: m15,
    m15Candles: m15,
    m5Candles: m15,
    liveBid: 60350,
    liveAsk: 60355,
    spread: 5,
    sourceLabel: 'TEST',
    feedHealth: 'LIVE',
    nowMs: (ldnStart + 5 * 900) * 1000,
  });
  assert.equal(res.sessionContext?.londonVsAsiaBehaviour, 'CONTINUED_ASIA');
  assert.equal(res.setupType, 'LONDON_CONTINUATION_OF_ASIA');
  assert.equal(res.plannedDirection, 'BUY');
  assert.equal(res.setupStage, 'SETUP_CONFIRMED'); // Waiting at 60350 for FVG [60230..60310]

  // Once price retraces into the FVG [60230..60310], entry triggers BUY
  const ldnTriggered = [
    ...ldn,
    makeBar(ldnStart + 5 * 900, 60350, 60355, 60275, 60295, 135, 85),
  ];
  const m15Triggered = [...asia, ...ldnTriggered];
  const resTriggered = computeSmcSignal({
    instrument: 'BTCUSDT',
    timeframe: 'M15',
    candles: m15Triggered,
    dailyCandles: D1_BTC,
    h4Candles: D1_BTC,
    h1Candles: m15Triggered,
    m15Candles: m15Triggered,
    m5Candles: m15Triggered,
    liveBid: 60295,
    liveAsk: 60300,
    spread: 5,
    sourceLabel: 'TEST',
    feedHealth: 'LIVE',
    nowMs: (ldnStart + 6 * 900) * 1000,
  });
  assert.equal(resTriggered.setupStage, 'ENTRY_TRIGGERED');
  assert.equal(resTriggered.signal, 'BUY');
});

// TEST 4: New York membalikkan arah London
runTest('4. New York reverses London direction', () => {
  const asia = buildAsiaRangeBars(DAY_UTC, 60000, 60);
  const ldnStart = DAY_UTC + 7 * 3600;
  const ldn: Candle[] = [];
  for (let i = 0; i < 20; i++) {
    const o = 60040 + i * 20;
    ldn.push(makeBar(ldnStart + i * 900, o, o + 25, o - 8, o + 20, 150, 105));
  }
  const londonHigh = Math.max(...ldn.map((b) => b.high));
  const nyStart = DAY_UTC + 12 * 3600;
  const ny: Candle[] = [
    // NY sweeps London High & rejects back below it
    makeBar(nyStart + 0 * 900, londonHigh - 15, londonHigh + 45, londonHigh - 30, londonHigh - 22, 480, 310),
    // NY bearish displacement & CHoCH down
    makeBar(nyStart + 1 * 900, londonHigh - 22, londonHigh - 10, londonHigh - 210, londonHigh - 195, 520, 110),
    makeBar(nyStart + 2 * 900, londonHigh - 195, londonHigh - 140, londonHigh - 250, londonHigh - 230, 320, 95),
    makeBar(nyStart + 3 * 900, londonHigh - 230, londonHigh - 95, londonHigh - 235, londonHigh - 105, 200, 80),
  ];
  const m15 = [...asia, ...ldn, ...ny];
  const res = computeSmcSignal({
    instrument: 'BTCUSDT',
    timeframe: 'M15',
    candles: m15,
    dailyCandles: D1_BTC,
    h4Candles: D1_BTC,
    h1Candles: m15,
    m15Candles: m15,
    m5Candles: m15,
    liveBid: londonHigh - 105,
    liveAsk: londonHigh - 100,
    spread: 5,
    sourceLabel: 'TEST',
    feedHealth: 'LIVE',
    nowMs: (nyStart + 4 * 900) * 1000,
  });
  assert.equal(res.sessionContext?.nyVsLondonBehaviour, 'REVERSED_LONDON');
  assert.equal(res.setupType, 'NY_REVERSAL_OF_LONDON');
  assert.equal(res.plannedDirection, 'SELL');
});

// TEST 5: Volume besar tetapi harga tidak bergerak (Effort vs Result)
runTest('5. High volume without price progress triggers effort-vs-result absorption', () => {
  const asia = buildAsiaRangeBars(DAY_UTC, 60000, 90);
  const lastT = asia[asia.length - 1].time;
  const stalledBars: Candle[] = [
    ...asia,
    makeBar(lastT + 900, 60050, 60110, 60040, 60055, 650, 510),
    makeBar(lastT + 1800, 60055, 60115, 60045, 60052, 720, 560),
    makeBar(lastT + 2700, 60052, 60112, 60042, 60050, 680, 530),
  ];
  const conflict = analyzeSessionConflict({
    instrument: 'BTCUSDT',
    dailyCandles: D1_BTC,
    h1Candles: stalledBars,
    m15Candles: stalledBars,
    m5Candles: stalledBars,
    spotPrice: 60050,
    nowMs: (lastT + 3600) * 1000,
  });
  assert.equal(conflict.orderFlowEvidence.derivedMetrics.absorptionDetected, true);
  assert.ok((conflict.orderFlowEvidence.derivedMetrics.volumeSpikeMultiple ?? 0) >= 1.6);
  assert.ok(conflict.orderFlowEvidence.modelInterpretation.nonClaimDisclaimer.includes('BUKAN bukti'));
});

// TEST 6: Breakout tanpa acceptance (penetration alone is NOT a valid sweep)
runTest('6. Breakout penetration without rejection/reclaim is NOT confirmed sweep', () => {
  const asia = buildAsiaRangeBars(DAY_UTC, 60000, 100);
  const asiaHigh = Math.max(...asia.map((b) => b.high));
  const ldnStart = DAY_UTC + 7 * 3600;
  // Candle breaks above Asia High and stays above it (no reclaim/rejection)
  const ldn: Candle[] = [
    makeBar(ldnStart + 0 * 900, asiaHigh - 10, asiaHigh + 65, asiaHigh - 15, asiaHigh + 55, 210, 150),
  ];
  const m15 = [...asia, ...ldn];
  const res = computeSmcSignal({
    instrument: 'BTCUSDT',
    timeframe: 'M15',
    candles: m15,
    dailyCandles: D1_BTC,
    h4Candles: D1_BTC,
    h1Candles: m15,
    m15Candles: m15,
    m5Candles: m15,
    liveBid: asiaHigh + 55,
    liveAsk: asiaHigh + 60,
    spread: 5,
    sourceLabel: 'TEST',
    feedHealth: 'LIVE',
    nowMs: (ldnStart + 900) * 1000,
  });
  assert.equal(res.liquidityEvent?.confirmed, false);
  assert.notEqual(res.signal, 'SELL');
});

// TEST 7: Absorption dengan konfirmasi struktur
runTest('7. Absorption with structural CHoCH/BOS confirmation', () => {
  const { m15, m5, nowMs } = buildLondonSweepAsiaHighReversalBars(DAY_UTC);
  const res = computeSmcSignal({
    instrument: 'BTCUSDT',
    timeframe: 'M15',
    candles: m15,
    dailyCandles: D1_BTC,
    h4Candles: D1_BTC,
    h1Candles: m15,
    m15Candles: m15,
    m5Candles: m5,
    liveBid: 59955,
    liveAsk: 59960,
    spread: 5,
    sourceLabel: 'TEST',
    feedHealth: 'LIVE',
    mtfDeltaBuckets: [
      {
        timeframe: 'M5',
        intervalNote: '5m',
        buyVolume: 900,
        sellVolume: 500,
        netDelta: 400,
        deltaRatioPct: 28,
        priceChangePct: -0.25,
        priceResponse: 'BUY_ABSORPTION',
        available: true,
      },
    ],
    nowMs,
  });
  assert.equal(res.orderFlowEvidence?.derivedMetrics.absorptionDetected, true);
  assert.equal(res.signal, 'SELL');
  assert.equal(res.setupStage, 'ENTRY_TRIGGERED');
});

// TEST 8: Countertrend setup (Daily Bullish MUST NOT block SMC SELL; labels COUNTERTREND)
runTest('8. Countertrend setup allowed & labeled COUNTERTREND when Daily Direction is BULLISH', () => {
  const { m15, m5, nowMs } = buildLondonSweepAsiaHighReversalBars(DAY_UTC);
  const res = computeSmcSignal({
    instrument: 'BTCUSDT',
    timeframe: 'M15',
    candles: m15,
    dailyCandles: D1_BTC,
    h4Candles: D1_BTC,
    h1Candles: m15,
    m15Candles: m15,
    m5Candles: m5,
    liveBid: 59955,
    liveAsk: 59960,
    spread: 5,
    sourceLabel: 'TEST',
    feedHealth: 'LIVE',
    dailyDirection: 'BULLISH',
    nowMs,
  });
  assert.equal(res.signal, 'SELL');
  assert.equal(res.trendAlignment, 'COUNTERTREND');

  const withTrendRes = computeSmcSignal({
    instrument: 'BTCUSDT',
    timeframe: 'M15',
    candles: m15,
    dailyCandles: D1_BTC,
    h4Candles: D1_BTC,
    h1Candles: m15,
    m15Candles: m15,
    m5Candles: m5,
    liveBid: 59955,
    liveAsk: 59960,
    spread: 5,
    sourceLabel: 'TEST',
    feedHealth: 'LIVE',
    dailyDirection: 'BEARISH',
    nowMs,
  });
  assert.equal(withTrendRes.signal, 'SELL');
  assert.equal(withTrendRes.trendAlignment, 'WITH-TREND');
});

// TEST 9: DST dan pergantian sesi (Winter GMT/EST vs Summer BST/EDT & XM Athens EET/EEST)
runTest('9. DST-aware session boundaries for Winter and Summer', () => {
  const winterDayStart = Math.floor(Date.UTC(2026, 0, 15, 0, 0, 0) / 1000);
  const summerDayStart = Math.floor(Date.UTC(2026, 6, 15, 0, 0, 0) / 1000);
  const winterBars = buildAsiaRangeBars(winterDayStart, 3200, 10);
  const summerBars = buildAsiaRangeBars(summerDayStart, 3200, 10);

  const winterConflict = analyzeSessionConflict({
    instrument: 'XAUUSD',
    dailyCandles: makeD1History(winterDayStart, 3200, 20),
    h1Candles: winterBars,
    m15Candles: winterBars,
    spotPrice: 3200,
    nowMs: Date.UTC(2026, 0, 15, 14, 0, 0),
  });
  const summerConflict = analyzeSessionConflict({
    instrument: 'XAUUSD',
    dailyCandles: makeD1History(summerDayStart, 3200, 20),
    h1Candles: summerBars,
    m15Candles: summerBars,
    spotPrice: 3200,
    nowMs: Date.UTC(2026, 6, 15, 14, 0, 0),
  });
  assert.ok(winterConflict.sessionContext.dstActiveNote.includes('GMT (UTC+0)'));
  assert.ok(winterConflict.sessionContext.dstActiveNote.includes('EST (UTC-5)'));
  assert.ok(summerConflict.sessionContext.dstActiveNote.includes('BST (UTC+1)'));
  assert.ok(summerConflict.sessionContext.dstActiveNote.includes('EDT (UTC-4)'));
});

// TEST 10: Tidak ada double counting pada overlap London-New York
runTest('10. Zero double counting in London-NY overlap', () => {
  const asia = buildAsiaRangeBars(DAY_UTC, 60000, 80);
  const ldnStart = DAY_UTC + 7 * 3600;
  const overlapBars: Candle[] = [];
  // Generate 36 bars covering 07:00..16:00 UTC (spanning London-only and London+NY overlap 12:00..15:30 UTC)
  for (let i = 0; i < 36; i++) {
    overlapBars.push(makeBar(ldnStart + i * 900, 60020, 60050, 59990, 60030, 100, 55));
  }
  const all = [...asia, ...overlapBars];
  const conflict = analyzeSessionConflict({
    instrument: 'BTCUSDT',
    dailyCandles: D1_BTC,
    h1Candles: all,
    m15Candles: all,
    spotPrice: 60030,
    nowMs: Date.UTC(2026, 4, 12, 14, 30, 0), // Inside London-NY Overlap!
  });
  assert.equal(conflict.sessionContext.activeSession, 'LONDON_NY_OVERLAP');
  assert.equal(conflict.sessionContext.overlapVolumeAudit.zeroDoubleCountVerified, true);
  assert.equal(
    conflict.collection.volumeAudit.asiaBarCount +
      conflict.collection.volumeAudit.londonBarCount +
      conflict.collection.volumeAudit.nyBarCount,
    conflict.collection.volumeAudit.totalUniqueBars
  );
  assert.equal(conflict.collection.volumeAudit.duplicateBarsBlocked, 0);
});

// TEST 11: Data order flow tidak tersedia (no fake/simulated data)
runTest('11. Missing order flow / L2 / T&S is explicitly marked unavailable (never simulated)', () => {
  const asia = buildAsiaRangeBars(DAY_UTC, 3200, 8).map((b) => ({
    ...b,
    takerBuyVolume: undefined,
    takerSellVolume: undefined,
    delta: undefined,
  }));
  const res = computeSmcSignal({
    instrument: 'XAUUSD',
    timeframe: 'M15',
    candles: asia,
    dailyCandles: D1_XAU,
    h4Candles: D1_XAU,
    h1Candles: asia,
    m15Candles: asia,
    m5Candles: asia,
    liveBid: 3200,
    liveAsk: 3200.5,
    spread: 0.5,
    sourceLabel: 'YAHOO_OHLCV_ONLY',
    feedHealth: 'LIVE',
    orderBook: EMPTY_BOOK,
    largeTrades: EMPTY_LARGE,
    openInterest: EMPTY_OI,
    fundingRate: EMPTY_FUNDING,
    nowMs: (DAY_UTC + 7 * 3600) * 1000,
  });
  assert.equal(res.orderFlowEvidence?.observedData.executedFlowAvailable, false);
  assert.equal(res.orderFlowEvidence?.observedData.orderBookAvailable, false);
  assert.equal(res.orderFlowEvidence?.observedData.largeTradesAvailable, false);
  assert.equal(res.orderFlowEvidence?.observedData.buyVolume, null);
  assert.equal(res.orderFlowEvidence?.observedData.orderBookImbalancePct, null);
  assert.equal(res.dataQuality?.status, 'PARTIAL_OHLCV_ONLY');
});

// TEST 12: Candle belum closed dan sinyal belum terkonfirmasi
runTest('12. Unclosed live forming candle MUST NOT confirm sweep or trigger entry', () => {
  const asia = buildAsiaRangeBars(DAY_UTC, 60000, 100);
  const asiaHigh = Math.max(...asia.map((b) => b.high));
  const ldnStart = DAY_UTC + 7 * 3600;
  const withUnclosedSweep: Candle[] = [
    ...asia,
    // Forming unclosed candle spiking above Asia High and dipping back — MUST NOT confirm!
    makeBar(ldnStart, 60040, asiaHigh + 60, 59950, asiaHigh - 30, 500, 200, false),
  ];
  const res = computeSmcSignal({
    instrument: 'BTCUSDT',
    timeframe: 'M15',
    candles: withUnclosedSweep,
    dailyCandles: D1_BTC,
    h4Candles: D1_BTC,
    h1Candles: withUnclosedSweep,
    m15Candles: withUnclosedSweep,
    m5Candles: withUnclosedSweep,
    liveBid: asiaHigh - 30,
    liveAsk: asiaHigh - 25,
    spread: 5,
    sourceLabel: 'TEST',
    feedHealth: 'LIVE',
    nowMs: (ldnStart + 300) * 1000,
  });
  assert.equal(res.liquidityEvent?.confirmed, false);
  assert.equal(res.liquidityEvent?.eventType, 'UNCONFIRMED_PENETRATION');
  assert.equal(res.signal, 'WAIT');
});

// TEST 13: Repaint dan perubahan sinyal historis
runTest('13. Confirmed historical structure & markers do not repaint on new unclosed candle', () => {
  const { m15, m5, nowMs } = buildLondonSweepAsiaHighReversalBars(DAY_UTC);
  const beforeLiveTick = computeSmcSignal({
    instrument: 'BTCUSDT',
    timeframe: 'M15',
    candles: m15,
    dailyCandles: D1_BTC,
    h4Candles: D1_BTC,
    h1Candles: m15,
    m15Candles: m15,
    m5Candles: m5,
    liveBid: 59955,
    liveAsk: 59960,
    spread: 5,
    sourceLabel: 'TEST',
    feedHealth: 'LIVE',
    nowMs,
  });

  // Append an aggressive unclosed forming candle trying to spike upward
  const lastClosedTime = m15[m15.length - 1].time;
  const formingBar = makeBar(lastClosedTime + 900, 59955, 60500, 59950, 60480, 900, 800, false);
  const afterLiveTick = computeSmcSignal({
    instrument: 'BTCUSDT',
    timeframe: 'M15',
    candles: [...m15, formingBar],
    dailyCandles: D1_BTC,
    h4Candles: D1_BTC,
    h1Candles: [...m15, formingBar],
    m15Candles: [...m15, formingBar],
    m5Candles: [...m5, formingBar],
    liveBid: 60480,
    liveAsk: 60485,
    spread: 5,
    sourceLabel: 'TEST',
    feedHealth: 'LIVE',
    nowMs: (lastClosedTime + 950) * 1000,
  });

  assert.deepEqual(
    afterLiveTick.chartMarkers,
    beforeLiveTick.chartMarkers,
    'Historical closed-candle chart markers must NOT repaint when unclosed candle forms'
  );
  assert.equal(
    afterLiveTick.marketStructure?.lastClosedCandleTimeIso,
    beforeLiveTick.marketStructure?.lastClosedCandleTimeIso
  );
  assert.equal(afterLiveTick.historicalSignalLocked, true);
});

// TEST 14: Integration sanity check with trade1dEngine (no regression)
runTest('14. Integration sanity check with trade1dEngine', () => {
  const { m15, nowMs } = buildLondonSweepAsiaHighReversalBars(DAY_UTC);
  const t1d = reconcileTrade1DWithSession(
    {
      instrument: 'BTCUSDT',
      timeframe: 'M15',
      sourceLabel: 'TEST',
      spotPrice: 59955,
      bidPrice: 59955,
      askPrice: 59960,
      spread: 5,
      changeAbs: -45,
      changePct: -0.07,
      candles: m15,
      dailyCandles: D1_BTC,
      h4Candles: D1_BTC,
      h2Candles: [],
      h1Candles: m15,
      m45Candles: [],
      m30Candles: [],
      m15Candles: m15,
      m5Candles: m15,
      mtfDeltaBuckets: [],
      orderBook: EMPTY_BOOK,
      largeTrades: EMPTY_LARGE,
      openInterest: EMPTY_OI,
      fundingRate: EMPTY_FUNDING,
      liquidations: { available: false, summary: 'N/A' },
      longShortRatio: { available: false, ratio: null },
      externalFactors: [],
      feedAudit: [],
      mt5BridgeConnected: false,
      marketStatus: 'OPEN',
      lastMarketTimeIso: new Date(nowMs).toISOString(),
      fetchedAtIso: new Date(nowMs).toISOString(),
    },
    { nowMs }
  );
  assert.ok(t1d.result.direction === 'BULLISH' || t1d.result.direction === 'BEARISH' || t1d.result.direction === 'NEUTRAL');
});

console.log('ALL_14_SMC_REGRESSION_TESTS_PASSED');
