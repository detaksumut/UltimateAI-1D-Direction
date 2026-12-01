import type {
  Candle,
  Instrument,
  SmcLiquidityEvent,
  SmcLiquidityLevelType,
} from '../../types/market';
import type { SessionConflictAnalysis } from './sessionConflictEngine';

export interface LiquidityPoolLevel {
  levelType: SmcLiquidityLevelType;
  side: 'BUY_SIDE_LIQUIDITY' | 'SELL_SIDE_LIQUIDITY';
  price: number;
  label: string;
  priority: number; // higher = more significant inter-session pool
}

export interface SessionLiquidityAnalysis {
  levels: {
    pdh: number | null;
    pdl: number | null;
    asiaHigh: number | null;
    asiaLow: number | null;
    londonHigh: number | null;
    londonLow: number | null;
    eqh: number | null;
    eql: number | null;
    nearestBsl: number | null;
    nearestSsl: number | null;
  };
  primaryEvent: SmcLiquidityEvent;
  allEvents: SmcLiquidityEvent[];
}

function findEqualSwings(
  closedBars: Candle[],
  tolerancePct: number
): { eqh: number | null; eql: number | null } {
  if (closedBars.length < 15) return { eqh: null, eql: null };
  const lookback = closedBars.slice(-80);
  const swingHighs: { idx: number; price: number }[] = [];
  const swingLows: { idx: number; price: number }[] = [];

  for (let i = 2; i < lookback.length - 2; i++) {
    const h = lookback[i].high;
    const l = lookback[i].low;
    if (
      h >= lookback[i - 1].high &&
      h >= lookback[i - 2].high &&
      h > lookback[i + 1].high &&
      h >= lookback[i + 2].high
    ) {
      swingHighs.push({ idx: i, price: h });
    }
    if (
      l <= lookback[i - 1].low &&
      l <= lookback[i - 2].low &&
      l < lookback[i + 1].low &&
      l <= lookback[i + 2].low
    ) {
      swingLows.push({ idx: i, price: l });
    }
  }

  let eqh: number | null = null;
  for (let a = swingHighs.length - 1; a >= 1; a--) {
    for (let b = a - 1; b >= 0; b--) {
      if (swingHighs[a].idx - swingHighs[b].idx < 3) continue;
      const diffPct =
        (Math.abs(swingHighs[a].price - swingHighs[b].price) /
          Math.max(0.0001, swingHighs[a].price)) *
        100;
      if (diffPct <= tolerancePct) {
        eqh = Math.max(swingHighs[a].price, swingHighs[b].price);
        break;
      }
    }
    if (eqh !== null) break;
  }

  let eql: number | null = null;
  for (let a = swingLows.length - 1; a >= 1; a--) {
    for (let b = a - 1; b >= 0; b--) {
      if (swingLows[a].idx - swingLows[b].idx < 3) continue;
      const diffPct =
        (Math.abs(swingLows[a].price - swingLows[b].price) /
          Math.max(0.0001, swingLows[a].price)) *
        100;
      if (diffPct <= tolerancePct) {
        eql = Math.min(swingLows[a].price, swingLows[b].price);
        break;
      }
    }
    if (eql !== null) break;
  }

  return { eqh, eql };
}

function evaluateLevelEvent(params: {
  pool: LiquidityPoolLevel;
  closedBars: Candle[];
  unclosedBar: Candle | null;
  minTimeSec: number;
  absorptionBias: 'BULLISH' | 'BEARISH' | 'NONE';
  absorptionDetected: boolean;
  decimals: number;
}): SmcLiquidityEvent | null {
  const {
    pool,
    closedBars,
    unclosedBar,
    minTimeSec,
    absorptionBias,
    absorptionDetected,
    decimals,
  } = params;

  const recentClosed = closedBars.filter((c) => c.time >= minTimeSec).slice(-14);
  if (recentClosed.length === 0) return null;

  const isBsl = pool.side === 'BUY_SIDE_LIQUIDITY';
  const tol = pool.price * 0.00015;

  // Check if ONLY an unclosed candle is currently piercing the level (must NOT confirm sweep!)
  if (unclosedBar) {
    const closedBreached = recentClosed.some((c) =>
      isBsl ? c.high > pool.price + tol : c.low < pool.price - tol
    );
    const liveBreached = isBsl
      ? unclosedBar.high > pool.price + tol
      : unclosedBar.low < pool.price - tol;
    if (!closedBreached && liveBreached) {
      return {
        detected: true,
        eventType: 'UNCONFIRMED_PENETRATION',
        side: pool.side,
        levelType: pool.levelType,
        levelPrice: pool.price,
        sweepExtremePrice: isBsl ? unclosedBar.high : unclosedBar.low,
        confirmed: false,
        confirmationEvidence: [
          `Candle aktif belum close di atas/bawah ${pool.label} (${pool.price.toFixed(decimals)}) — menunggu penutupan candle.`,
        ],
        summary: `Penetrasi sementara ${pool.label} ($${pool.price.toFixed(decimals)}) pada candle belum closed (belum terkonfirmasi).`,
        detectedAtIso: new Date(unclosedBar.time * 1000).toISOString(),
      };
    }
  }

  // Find latest closed candle that pierced the liquidity pool
  let breachIdx = -1;
  let extremePrice = isBsl ? -Infinity : Infinity;
  for (let i = 0; i < recentClosed.length; i++) {
    const c = recentClosed[i];
    if (isBsl && c.high > pool.price + tol) {
      breachIdx = i;
      if (c.high > extremePrice) extremePrice = c.high;
    } else if (!isBsl && c.low < pool.price - tol) {
      breachIdx = i;
      if (c.low < extremePrice) extremePrice = c.low;
    }
  }

  if (breachIdx === -1) return null;

  const breachBar = recentClosed[breachIdx];
  const lastClosed = recentClosed[recentClosed.length - 1];
  const afterBars = recentClosed.slice(breachIdx);

  // Measure rejection & reclaim strictly on closed bars
  const breachRange = Math.max(breachBar.high - breachBar.low, 0.0001);
  const breachWickRatio = isBsl
    ? (breachBar.high - Math.max(breachBar.open, breachBar.close)) / breachRange
    : (Math.min(breachBar.open, breachBar.close) - breachBar.low) / breachRange;

  const singleBarWickRejection = isBsl
    ? breachBar.close <= pool.price && breachWickRatio >= 0.32
    : breachBar.close >= pool.price && breachWickRatio >= 0.32;

  const reclaimedAfterClose = isBsl
    ? lastClosed.close < pool.price &&
      afterBars.some((b) => b.close < pool.price)
    : lastClosed.close > pool.price &&
      afterBars.some((b) => b.close > pool.price);

  // Displacement / bearish or bullish follow-through candle after breach
  const avgBody =
    recentClosed.reduce((a, b) => a + Math.abs(b.close - b.open), 0) /
    Math.max(1, recentClosed.length);

  const hasFollowThroughDisplacement = afterBars.some((b) => {
    const body = Math.abs(b.close - b.open);
    const rng = Math.max(b.high - b.low, 0.0001);
    const dirOk = isBsl ? b.close < b.open : b.close > b.open;
    const reclaimOk = isBsl ? b.close < pool.price : b.close > pool.price;
    return dirOk && reclaimOk && body >= avgBody * 1.15 && body / rng >= 0.45;
  });

  const absorptionMatch =
    absorptionDetected &&
    ((isBsl && absorptionBias === 'BEARISH') || (!isBsl && absorptionBias === 'BULLISH'));

  const evidence: string[] = [];
  if (singleBarWickRejection) {
    evidence.push(
      `Rejection wick (${(breachWickRatio * 100).toFixed(0)}% range) menutup kembali ${isBsl ? 'di bawah' : 'di atas'} ${pool.label}`
    );
  } else if (reclaimedAfterClose) {
    evidence.push(
      `Reclaim candle closed kembali ${isBsl ? 'ke bawah' : 'ke atas'} ${pool.label} (${pool.price.toFixed(decimals)})`
    );
  }
  if (hasFollowThroughDisplacement) {
    evidence.push(`Displacement ${isBsl ? 'bearish' : 'bullish'} mengonfirmasi kegagalan breakout`);
  }
  if (absorptionMatch) {
    evidence.push('Effort-vs-Result absorption terdeteksi di area sweep');
  }

  // Critical Rule: Penetration alone WITHOUT rejection/reclaim + (displacement OR absorption OR strong single-bar wick rejection) is NOT a valid sweep!
  if (!reclaimedAfterClose && !singleBarWickRejection) {
    return {
      detected: true,
      eventType: 'UNCONFIRMED_PENETRATION',
      side: pool.side,
      levelType: pool.levelType,
      levelPrice: pool.price,
      sweepExtremePrice: extremePrice,
      confirmed: false,
      confirmationEvidence: [
        `Harga menembus ${pool.label} (${pool.price.toFixed(decimals)}) namun belum ada reclaim/rejection yang valid.`,
      ],
      summary: `Penembusan ${pool.label} tanpa rejection/reclaim — bukan liquidity sweep valid.`,
      detectedAtIso: new Date(breachBar.time * 1000).toISOString(),
    };
  }

  const confirmed =
    (reclaimedAfterClose && (hasFollowThroughDisplacement || singleBarWickRejection || absorptionMatch)) ||
    (singleBarWickRejection && (hasFollowThroughDisplacement || absorptionMatch || (isBsl ? lastClosed.close < breachBar.open : lastClosed.close > breachBar.open)));

  let eventType: SmcLiquidityEvent['eventType'] = 'RECLAIM';
  if (absorptionMatch && !hasFollowThroughDisplacement) {
    eventType = 'LIQUIDITY_ABSORPTION';
  } else if (singleBarWickRejection) {
    eventType = 'LIQUIDITY_SWEEP';
  } else if (reclaimedAfterClose) {
    eventType = afterBars.length >= 2 && afterBars[0].close > pool.price === isBsl ? 'FAILED_BREAKOUT' : 'RECLAIM';
  }

  if (!confirmed) {
    return {
      detected: true,
      eventType,
      side: pool.side,
      levelType: pool.levelType,
      levelPrice: pool.price,
      sweepExtremePrice: extremePrice,
      confirmed: false,
      confirmationEvidence: [
        ...evidence,
        'Belum disertai displacement atau konfirmasi lanjutan pada candle tertutup.',
      ],
      summary: `${eventType.replace(/_/g, ' ')} pada ${pool.label} ($${pool.price.toFixed(decimals)}) terdeteksi, menunggu displacement/struktur lanjutan.`,
      detectedAtIso: new Date(lastClosed.time * 1000).toISOString(),
    };
  }

  return {
    detected: true,
    eventType,
    side: pool.side,
    levelType: pool.levelType,
    levelPrice: pool.price,
    sweepExtremePrice: extremePrice,
    confirmed: true,
    confirmationEvidence: evidence,
    summary: `${pool.label} ($${pool.price.toFixed(decimals)}) tersapu hingga $${extremePrice.toFixed(decimals)} dan terkonfirmasi ${eventType.replace(/_/g, ' ').toLowerCase()}.`,
    detectedAtIso: new Date(lastClosed.time * 1000).toISOString(),
  };
}

export function analyzeSessionLiquidity(params: {
  instrument: Instrument;
  candles: Candle[];
  dailyCandles: Candle[];
  conflictAnalysis: SessionConflictAnalysis;
}): SessionLiquidityAnalysis {
  const { instrument, candles, dailyCandles, conflictAnalysis } = params;
  const decimals = instrument === 'XAUUSD' ? 2 : 1;
  const { collection, sessionContext, orderFlowEvidence, absorptionBias } = conflictAnalysis;
  const { dayContext } = collection;

  const closedBars = candles.filter((c) => c.isClosed !== false);
  const effectiveClosed = closedBars.length >= 5 ? closedBars : candles;
  const lastRaw = candles.length > 0 ? candles[candles.length - 1] : null;
  const unclosedBar = lastRaw && lastRaw.isClosed === false ? lastRaw : null;

  // Previous Day High / Low strictly prior to current tradingDate
  let pdh: number | null = null;
  let pdl: number | null = null;
  if (dailyCandles.length >= 2) {
    const priorDaily = dailyCandles.filter((d) => d.time < dayContext.dayStartSec);
    const refBar = priorDaily.length > 0 ? priorDaily[priorDaily.length - 1] : dailyCandles[dailyCandles.length - 2];
    if (refBar) {
      pdh = refBar.high;
      pdl = refBar.low;
    }
  }

  const asiaHigh = sessionContext.asiaHigh;
  const asiaLow = sessionContext.asiaLow;
  const londonHigh = sessionContext.londonHigh;
  const londonLow = sessionContext.londonLow;

  const { eqh, eql } = findEqualSwings(
    effectiveClosed,
    instrument === 'XAUUSD' ? 0.08 : 0.12
  );

  // Assemble candidate liquidity pools with session-based priority
  const pools: { pool: LiquidityPoolLevel; minTimeSec: number }[] = [];
  if (asiaHigh !== null) {
    pools.push({
      pool: {
        levelType: 'ASIA_HIGH',
        side: 'BUY_SIDE_LIQUIDITY',
        price: asiaHigh,
        label: 'Asian High',
        priority: 100,
      },
      minTimeSec: dayContext.londonOpenSec,
    });
  }
  if (asiaLow !== null) {
    pools.push({
      pool: {
        levelType: 'ASIA_LOW',
        side: 'SELL_SIDE_LIQUIDITY',
        price: asiaLow,
        label: 'Asian Low',
        priority: 100,
      },
      minTimeSec: dayContext.londonOpenSec,
    });
  }
  if (londonHigh !== null && collection.newYork.available) {
    pools.push({
      pool: {
        levelType: 'LONDON_HIGH',
        side: 'BUY_SIDE_LIQUIDITY',
        price: londonHigh,
        label: 'London High',
        priority: 95,
      },
      minTimeSec: dayContext.nyOpenSec,
    });
  }
  if (londonLow !== null && collection.newYork.available) {
    pools.push({
      pool: {
        levelType: 'LONDON_LOW',
        side: 'SELL_SIDE_LIQUIDITY',
        price: londonLow,
        label: 'London Low',
        priority: 95,
      },
      minTimeSec: dayContext.nyOpenSec,
    });
  }
  if (pdh !== null) {
    pools.push({
      pool: {
        levelType: 'PDH',
        side: 'BUY_SIDE_LIQUIDITY',
        price: pdh,
        label: 'Previous Day High (PDH)',
        priority: 90,
      },
      minTimeSec: dayContext.dayStartSec,
    });
  }
  if (pdl !== null) {
    pools.push({
      pool: {
        levelType: 'PDL',
        side: 'SELL_SIDE_LIQUIDITY',
        price: pdl,
        label: 'Previous Day Low (PDL)',
        priority: 90,
      },
      minTimeSec: dayContext.dayStartSec,
    });
  }
  if (eqh !== null) {
    pools.push({
      pool: {
        levelType: 'EQH',
        side: 'BUY_SIDE_LIQUIDITY',
        price: eqh,
        label: 'Equal Highs (EQH)',
        priority: 75,
      },
      minTimeSec: effectiveClosed[Math.max(0, effectiveClosed.length - 12)]?.time ?? dayContext.dayStartSec,
    });
  }
  if (eql !== null) {
    pools.push({
      pool: {
        levelType: 'EQL',
        side: 'SELL_SIDE_LIQUIDITY',
        price: eql,
        label: 'Equal Lows (EQL)',
        priority: 75,
      },
      minTimeSec: effectiveClosed[Math.max(0, effectiveClosed.length - 12)]?.time ?? dayContext.dayStartSec,
    });
  }

  const allEvents: SmcLiquidityEvent[] = [];
  for (const item of pools) {
    const ev = evaluateLevelEvent({
      pool: item.pool,
      closedBars: effectiveClosed,
      unclosedBar,
      minTimeSec: item.minTimeSec,
      absorptionBias,
      absorptionDetected: orderFlowEvidence.derivedMetrics.absorptionDetected,
      decimals,
    });
    if (ev) allEvents.push(ev);
  }

  // Prioritize confirmed events over unconfirmed penetrations, then by recency/priority
  allEvents.sort((a, b) => {
    if (a.confirmed !== b.confirmed) return a.confirmed ? -1 : 1;
    const prioA = pools.find((p) => p.pool.levelType === a.levelType)?.pool.priority ?? 0;
    const prioB = pools.find((p) => p.pool.levelType === b.levelType)?.pool.priority ?? 0;
    if (prioA !== prioB) return prioB - prioA;
    return (b.detectedAtIso ?? '').localeCompare(a.detectedAtIso ?? '');
  });

  const currentPrice =
    effectiveClosed.length > 0 ? effectiveClosed[effectiveClosed.length - 1].close : 0;

  const bslCandidates = pools
    .filter((p) => p.pool.side === 'BUY_SIDE_LIQUIDITY' && p.pool.price > currentPrice)
    .sort((a, b) => a.pool.price - b.pool.price);
  const sslCandidates = pools
    .filter((p) => p.pool.side === 'SELL_SIDE_LIQUIDITY' && p.pool.price < currentPrice)
    .sort((a, b) => b.pool.price - a.pool.price);

  const primaryEvent: SmcLiquidityEvent =
    allEvents[0] ?? {
      detected: false,
      eventType: 'NONE',
      side: 'NONE',
      levelType: 'NONE',
      levelPrice: null,
      sweepExtremePrice: null,
      confirmed: false,
      confirmationEvidence: [],
      summary: 'Belum ada liquidity sweep / failed breakout / reclaim yang terkonfirmasi.',
      detectedAtIso: null,
    };

  return {
    levels: {
      pdh,
      pdl,
      asiaHigh,
      asiaLow,
      londonHigh,
      londonLow,
      eqh,
      eql,
      nearestBsl: bslCandidates[0]?.pool.price ?? pdh ?? asiaHigh ?? null,
      nearestSsl: sslCandidates[0]?.pool.price ?? pdl ?? asiaLow ?? null,
    },
    primaryEvent,
    allEvents,
  };
}
