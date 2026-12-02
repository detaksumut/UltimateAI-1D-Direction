import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import type {
  Candle,
  ExternalFactorItem,
  FeedAuditItem,
  LargeTradeActivity,
  MarketPayload,
  MtfDeltaBucket,
  OrderBookSnapshot,
  TickStreamUpdate,
  Timeframe,
} from './src/types/market';
import {
  markCandlesClosedStatus,
  resampleCandlesByUtcBucket,
  TIMEFRAME_PERIOD_SEC,
} from './src/lib/utils/candleResampler';
import {
  appendMonitoringUpdate,
  backupDatabase,
  exportDatabase,
  finalizeEodEvaluation,
  getDbStatus,
  importDatabase,
  deletePaperPosition,
  listDeletedPaperKeys,
  listForecasts,
  listPaperPositions,
  loadBridgeConfig,
  lockForecast,
  restoreDatabase,
  saveBridgeConfig,
  syncPaperPositions,
} from './localDb';
import {
  buildFeedAudit,
  getDecisionFeed,
  getIntermarketFeed,
  getNineRouterBaseUrl,
  getNineRouterHealth,
  getOhlcFeed,
  getOrderFlowFeed,
  type NineRouterInstrument,
  type NineRouterTimeframe,
} from './src/lib/nineRouter';
import {
  getBridgeToken,
  getMt5StatusSummary,
  getStaleThresholdSec,
  recordMt5Heartbeat,
  setMt5Validation,
  upsertMt5Candles,
  validatePushPayload,
  type Mt5Instrument,
} from './server/mt5Bridge';
import {
  checkXmFeed,
  fetchXmMarketPayload,
  xmFeedToCandles,
} from './server/xmMarket';
import {
  buildAccountRead,
  buildAccountSnapshotRead,
  buildPositionsRead,
  buildUnavailableSnapshotRead,
  fetchLocalRouterSnapshot,
  getAccountSnapshot,
  getExpectedAccount,
  getExpectedServer,
  getLatestAccountSnapshot,
  saveAccountSnapshot,
  validateAccountPush,
} from './server/mt5Account';
import {
  activateEmergencyStop,
  clearEmergencyStop,
  executeManual,
  executeSignal,
  getEmergencyStopState,
  getExecutionConfigView,
  getExecutionGuardStatus,
  getExecutionOrderById,
  getRecentExecutionOrders,
  initializeExecutionSession,
  startExecutionSession,
} from './server/execution';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;

interface Mt5RelayDepth {
  available: boolean;
  totalBidQty: number;
  totalAskQty: number;
  topBidPrice: number | null;
  topAskPrice: number | null;
}

interface Mt5RelaySnapshot {
  instrument: Mt5Instrument;
  receivedAtIso: string;
  serverTimeIso: string | null;
  symbol: string;
  sourceName: string;
  bid: number;
  ask: number;
  spread: number;
  tickVolume: number | null;
  depth: Mt5RelayDepth | null;
}

const mt5RelayCache = new Map<Mt5Instrument, Mt5RelaySnapshot>();

/**
 * A relay snapshot is only "connected" when it exists AND is younger than the
 * single shared stale threshold (JINI_MT5_STALE_SEC, default 30s). This is the
 * same threshold used by the native bridge and the XM market adapter.
 */
function isRelayFresh(instrument: Mt5Instrument): boolean {
  const relay = mt5RelayCache.get(instrument);
  if (!relay) return false;
  const ageSec = (Date.now() - new Date(relay.receivedAtIso).getTime()) / 1000;
  return Number.isFinite(ageSec) && ageSec >= 0 && ageSec < getStaleThresholdSec();
}

function bridgeTokenOk(provided: unknown): boolean {
  const expected = getBridgeToken();
  if (!expected) return true;
  return String(provided ?? '') === expected;
}

function resolveBridgeInstrument(raw: unknown): Mt5Instrument {
  return String(raw ?? '').toUpperCase() === 'BTCUSDT' ? 'BTCUSDT' : 'XAUUSD';
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 6000): Promise<any> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'UltimateAI-JINI-Terminal/1.0',
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(id);
  }
}

function classifyPriceResponse(
  deltaRatioPct: number,
  priceChangePct: number
): MtfDeltaBucket['priceResponse'] {
  if (deltaRatioPct >= 8 && priceChangePct >= 0.03) return 'BUY_PRESSURE_SUCCEEDED';
  if (deltaRatioPct >= 10 && priceChangePct <= 0.01) return 'BUY_ABSORPTION';
  if (deltaRatioPct <= -8 && priceChangePct <= -0.03) return 'SELL_PRESSURE_SUCCEEDED';
  if (deltaRatioPct <= -10 && priceChangePct >= -0.01) return 'SELL_ABSORPTION';
  return 'BALANCED';
}

function aggregateMtfFromNonOverlappingBars(m5: Candle[], m15: Candle[], h1: Candle[], h4: Candle[]): MtfDeltaBucket[] {
  // Strictly non-overlapping disjoint windows so trades are never double-counted:
  // M5 = latest M5 bar (-1)
  // M15 = prior 3 M5 bars (-4..-2) -> disjoint from M5!
  // M30 = prior 6 M5 bars (-10..-5) -> disjoint from M5 & M15!
  // M45 = 3 disjoint M15 bars before the M30 window
  // H1 = disjoint H1 bar (-2)
  // H2 = 2 disjoint H1 bars (-4..-3)
  // H4 = disjoint H4 bar (-2)
  const buildBucket = (
    tf: MtfDeltaBucket['timeframe'],
    intervalNote: string,
    slice: Candle[]
  ): MtfDeltaBucket => {
    if (slice.length === 0 || slice.some((c) => typeof c.takerBuyVolume !== 'number')) {
      return {
        timeframe: tf,
        intervalNote,
        buyVolume: 0,
        sellVolume: 0,
        netDelta: 0,
        deltaRatioPct: 0,
        priceChangePct: 0,
        priceResponse: 'UNAVAILABLE',
        available: false,
      };
    }
    const buyVolume = slice.reduce((acc, c) => acc + (c.takerBuyVolume ?? 0), 0);
    const sellVolume = slice.reduce((acc, c) => acc + (c.takerSellVolume ?? 0), 0);
    const total = buyVolume + sellVolume;
    const netDelta = buyVolume - sellVolume;
    const deltaRatioPct = total > 0 ? Number(((netDelta / total) * 100).toFixed(2)) : 0;
    const firstOpen = slice[0].open;
    const lastClose = slice[slice.length - 1].close;
    const priceChangePct =
      firstOpen > 0 ? Number((((lastClose - firstOpen) / firstOpen) * 100).toFixed(3)) : 0;

    return {
      timeframe: tf,
      intervalNote,
      buyVolume: Number(buyVolume.toFixed(3)),
      sellVolume: Number(sellVolume.toFixed(3)),
      netDelta: Number(netDelta.toFixed(3)),
      deltaRatioPct,
      priceChangePct,
      priceResponse: classifyPriceResponse(deltaRatioPct, priceChangePct),
      available: true,
    };
  };

  return [
    buildBucket('M5', 'Bar M5 aktif [t0]', m5.slice(-1)),
    buildBucket('M15', '3x M5 disjoin [t-15..t-5]', m5.slice(-4, -1)),
    buildBucket('M30', '6x M5 disjoin [t-45..t-15]', m5.slice(-10, -4)),
    buildBucket('M45', '3x M15 disjoin [t-90..t-45]', m15.slice(-6, -3)),
    buildBucket('H1', 'Bar H1 disjoin [H-2]', h1.slice(-2, -1)),
    buildBucket('H2', '2x H1 disjoin [H-4..H-3]', h1.slice(-4, -2)),
    buildBucket('H4', 'Bar H4 disjoin [H4-2]', h4.slice(-2, -1)),
  ];
}

function mapBinanceKlines(raw: any[]): Candle[] {
  return raw.map((k) => {
    const volume = Number(k[5]);
    const takerBuyVolume = Number(k[9]);
    const takerSellVolume = Math.max(0, volume - takerBuyVolume);
    return {
      time: Math.floor(Number(k[0]) / 1000),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume,
      takerBuyVolume,
      takerSellVolume,
      delta: takerBuyVolume - takerSellVolume,
    };
  });
}

async function fetchBtcMarketPayload(
  tf: Timeframe,
  sourcePref: string
): Promise<MarketPayload> {
  const binanceSpotBase = 'https://data-api.binance.vision';
  const feedAudit: FeedAuditItem[] = [];
  const nowSec = Math.floor(Date.now() / 1000);

  // 1. Fetch Spot Klines from Binance Vision (global public feed, includes takerBuyVolume!)
  const [m1Raw, m5Raw, m15Raw, h1Raw, h4Raw, d1Raw, depthRaw, tradesRaw] =
    await Promise.allSettled([
      fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=180`),
      fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/klines?symbol=BTCUSDT&interval=5m&limit=200`),
      fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/klines?symbol=BTCUSDT&interval=15m&limit=400`),
      fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=300`),
      fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/klines?symbol=BTCUSDT&interval=4h&limit=150`),
      fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=120`),
      fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/depth?symbol=BTCUSDT&limit=50`),
      fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/aggTrades?symbol=BTCUSDT&limit=1000`),
    ]);

  let m1Candles =
    m1Raw.status === 'fulfilled'
      ? markCandlesClosedStatus(mapBinanceKlines(m1Raw.value), 60, nowSec)
      : [];
  let m5Candles =
    m5Raw.status === 'fulfilled'
      ? markCandlesClosedStatus(mapBinanceKlines(m5Raw.value), 300, nowSec)
      : [];
  let m15Candles =
    m15Raw.status === 'fulfilled'
      ? markCandlesClosedStatus(mapBinanceKlines(m15Raw.value), 900, nowSec)
      : [];
  let h1Candles =
    h1Raw.status === 'fulfilled'
      ? markCandlesClosedStatus(mapBinanceKlines(h1Raw.value), 3600, nowSec)
      : [];
  let h4Candles =
    h4Raw.status === 'fulfilled'
      ? resampleCandlesByUtcBucket(mapBinanceKlines(h4Raw.value), 14400, 14400, nowSec)
      : [];
  let dailyCandles =
    d1Raw.status === 'fulfilled'
      ? markCandlesClosedStatus(mapBinanceKlines(d1Raw.value), 86400, nowSec)
      : [];

  // Fallback to Bybit Spot/Linear if Binance Vision is unreachable
  let primaryFeedName = 'Binance Spot (data-api.binance.vision)';
  if (m5Candles.length === 0) {
    primaryFeedName = 'Bybit Spot/Linear Fallback';
    try {
      const bybit5 = await fetchJsonWithTimeout(
        'https://api.bybit.com/v5/market/kline?category=linear&symbol=BTCUSDT&interval=5&limit=200'
      );
      if (bybit5?.result?.list) {
        m5Candles = markCandlesClosedStatus(
          bybit5.result.list
            .slice()
            .reverse()
            .map((k: any) => ({
              time: Math.floor(Number(k[0]) / 1000),
              open: Number(k[1]),
              high: Number(k[2]),
              low: Number(k[3]),
              close: Number(k[4]),
              volume: Number(k[5]),
            })),
          300,
          nowSec
        );
      }
      const bybitD = await fetchJsonWithTimeout(
        'https://api.bybit.com/v5/market/kline?category=linear&symbol=BTCUSDT&interval=D&limit=120'
      );
      if (bybitD?.result?.list) {
        dailyCandles = markCandlesClosedStatus(
          bybitD.result.list
            .slice()
            .reverse()
            .map((k: any) => ({
              time: Math.floor(Number(k[0]) / 1000),
              open: Number(k[1]),
              high: Number(k[2]),
              low: Number(k[3]),
              close: Number(k[4]),
              volume: Number(k[5]),
            })),
          86400,
          nowSec
        );
      }
      if (m15Candles.length === 0 && m5Candles.length > 0) {
        m15Candles = resampleCandlesByUtcBucket(m5Candles, 900, 1800, nowSec);
      }
      if (h1Candles.length === 0 && m15Candles.length > 0) {
        h1Candles = resampleCandlesByUtcBucket(m15Candles, 3600, 3600, nowSec);
      }
      if (h4Candles.length === 0 && h1Candles.length > 0) {
        h4Candles = resampleCandlesByUtcBucket(h1Candles, 14400, 7200, nowSec);
      }
    } catch {
      // Keep empty if both fail
    }
  }

  // Strictly UTC clock-aligned resampling (Math.floor(timestamp / periodSeconds) * periodSeconds)
  const m30Candles = resampleCandlesByUtcBucket(m15Candles, 1800, 3600, nowSec);
  const m45Candles = resampleCandlesByUtcBucket(m15Candles, 2700, 3600, nowSec);
  const h2Candles = resampleCandlesByUtcBucket(h1Candles, 7200, 7200, nowSec);
  if (h4Candles.length === 0 && h1Candles.length > 0) {
    h4Candles = resampleCandlesByUtcBucket(h1Candles, 14400, 14400, nowSec);
  }

  const tfMap: Record<Timeframe, Candle[]> = {
    M1: m1Candles.length > 0 ? m1Candles : m5Candles,
    M5: m5Candles,
    M15: m15Candles,
    M30: m30Candles,
    M45: m45Candles,
    H1: h1Candles,
    H2: h2Candles,
    H4: h4Candles,
    D1: dailyCandles,
  };

  const timeframeUsed: Timeframe =
    tf === 'M1' && m1Candles.length === 0 && m5Candles.length > 0 ? 'M5' : tf;
  const activeCandles = tfMap[tf] && tfMap[tf].length > 0 ? tfMap[tf] : m5Candles;

  // Order book
  let orderBook: OrderBookSnapshot = {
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

  if (depthRaw.status === 'fulfilled' && depthRaw.value?.bids?.length && depthRaw.value?.asks?.length) {
    const bids: [string, string][] = depthRaw.value.bids;
    const asks: [string, string][] = depthRaw.value.asks;
    const bidQtys = bids.map((b) => ({ p: Number(b[0]), q: Number(b[1]) }));
    const askQtys = asks.map((a) => ({ p: Number(a[0]), q: Number(a[1]) }));
    const totalBidQty = bidQtys.reduce((acc, x) => acc + x.q, 0);
    const totalAskQty = askQtys.reduce((acc, x) => acc + x.q, 0);
    const denom = totalBidQty + totalAskQty || 1;
    const imbalancePct = Number((((totalBidQty - totalAskQty) / denom) * 100).toFixed(2));
    const maxBid = bidQtys.reduce((best, x) => (x.q > best.q ? x : best), bidQtys[0]);
    const maxAsk = askQtys.reduce((best, x) => (x.q > best.q ? x : best), askQtys[0]);

    orderBook = {
      available: true,
      source: 'Binance Spot L2 Depth (Top 50)',
      totalBidQty: Number(totalBidQty.toFixed(3)),
      totalAskQty: Number(totalAskQty.toFixed(3)),
      imbalancePct,
      topBidPrice: bidQtys[0].p,
      topAskPrice: askQtys[0].p,
      bidWallPrice: maxBid.p,
      askWallPrice: maxAsk.p,
      absorptionSignal:
        imbalancePct >= 14
          ? 'BUY_SIDE_ABSORPTION'
          : imbalancePct <= -14
          ? 'SELL_SIDE_ABSORPTION'
          : 'NONE',
    };
  }

  // Large Trade Activity (Institutional Proxy) from aggTrades
  let largeTrades: LargeTradeActivity = {
    available: false,
    label: 'Large Trade Activity / Institutional Proxy',
    thresholdUsd: 50000,
    largeBuyCount: 0,
    largeSellCount: 0,
    largeBuyNotionalUsd: 0,
    largeSellNotionalUsd: 0,
    netLargeDeltaUsd: 0,
    staggeredExecutionDetected: false,
    dominantSide: 'UNAVAILABLE',
  };

  if (tradesRaw.status === 'fulfilled' && Array.isArray(tradesRaw.value) && tradesRaw.value.length > 0) {
    const thresholdUsd = 50000;
    let largeBuyCount = 0;
    let largeSellCount = 0;
    let largeBuyNotionalUsd = 0;
    let largeSellNotionalUsd = 0;

    for (const tr of tradesRaw.value) {
      const price = Number(tr.p);
      const qty = Number(tr.q);
      const notional = price * qty;
      const isBuyerMaker = Boolean(tr.m); // false => Aggressive BUY, true => Aggressive SELL
      if (notional >= thresholdUsd) {
        if (!isBuyerMaker) {
          largeBuyCount++;
          largeBuyNotionalUsd += notional;
        } else {
          largeSellCount++;
          largeSellNotionalUsd += notional;
        }
      }
    }

    // If no prints >= $50k in latest 1000 ticks, step down to $20k block cluster threshold
    const finalThreshold =
      largeBuyCount + largeSellCount === 0 ? 20000 : thresholdUsd;
    if (finalThreshold !== thresholdUsd) {
      for (const tr of tradesRaw.value) {
        const notional = Number(tr.p) * Number(tr.q);
        const isBuyerMaker = Boolean(tr.m);
        if (notional >= finalThreshold) {
          if (!isBuyerMaker) {
            largeBuyCount++;
            largeBuyNotionalUsd += notional;
          } else {
            largeSellCount++;
            largeSellNotionalUsd += notional;
          }
        }
      }
    }

    const netLargeDeltaUsd = largeBuyNotionalUsd - largeSellNotionalUsd;
    const totalNotional = largeBuyNotionalUsd + largeSellNotionalUsd;
    const ratio = totalNotional > 0 ? netLargeDeltaUsd / totalNotional : 0;

    largeTrades = {
      available: true,
      label: 'Large Trade Activity / Institutional Proxy',
      thresholdUsd: finalThreshold,
      largeBuyCount,
      largeSellCount,
      largeBuyNotionalUsd: Math.round(largeBuyNotionalUsd),
      largeSellNotionalUsd: Math.round(largeSellNotionalUsd),
      netLargeDeltaUsd: Math.round(netLargeDeltaUsd),
      staggeredExecutionDetected: largeBuyCount >= 3 || largeSellCount >= 3,
      dominantSide:
        ratio >= 0.15 ? 'BUY_EVIDENCE' : ratio <= -0.15 ? 'SELL_EVIDENCE' : 'NEUTRAL',
    };
  }

  // 2. Perpetual Futures derivatives context (Binance Futures -> Bybit/OKX fallback)
  let openInterest: MarketPayload['openInterest'] = {
    available: false,
    valueDisplay: 'UNAVAILABLE',
    changePct: null,
    trend: 'UNAVAILABLE',
  };
  let fundingRate: MarketPayload['fundingRate'] = {
    available: false,
    ratePct: null,
    sentiment: 'UNAVAILABLE',
  };
  let longShortRatio: MarketPayload['longShortRatio'] = {
    available: false,
    ratio: null,
  };
  let liquidations: MarketPayload['liquidations'] = {
    available: false,
    summary: 'Stream likuidasi real-time memerlukan WebSocket forceOrder aktif.',
  };

  let derivSource = 'UNAVAILABLE';
  try {
    const [oiRes, premRes, lsRes] = await Promise.allSettled([
      fetchJsonWithTimeout('https://fapi.binance.com/fapi/v1/openInterest?symbol=BTCUSDT', 4000),
      fetchJsonWithTimeout('https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT', 4000),
      fetchJsonWithTimeout(
        'https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=BTCUSDT&period=15m&limit=2',
        4000
      ),
    ]);
    if (oiRes.status === 'fulfilled' && oiRes.value?.openInterest) {
      const oiVal = Number(oiRes.value.openInterest);
      openInterest = {
        available: true,
        valueDisplay: `${oiVal.toLocaleString('en-US', { maximumFractionDigits: 0 })} BTC`,
        changePct: null,
        trend: 'INCREASING',
      };
      derivSource = 'Binance Futures API';
    }
    if (premRes.status === 'fulfilled' && premRes.value?.lastFundingRate !== undefined) {
      const ratePct = Number((Number(premRes.value.lastFundingRate) * 100).toFixed(4));
      fundingRate = {
        available: true,
        ratePct,
        sentiment: ratePct > 0.005 ? 'POSITIVE' : ratePct < -0.005 ? 'NEGATIVE' : 'NEUTRAL',
      };
    }
    if (lsRes.status === 'fulfilled' && Array.isArray(lsRes.value) && lsRes.value.length > 0) {
      const latest = lsRes.value[lsRes.value.length - 1];
      longShortRatio = {
        available: true,
        ratio: Number(Number(latest.longShortRatio).toFixed(2)),
      };
    }
  } catch {
    // Fallback below
  }

  // Bybit / OKX public derivatives fallback if Binance fapi was geo-blocked
  if (!openInterest.available || !fundingRate.available) {
    try {
      const bybitTicker = await fetchJsonWithTimeout(
        'https://api.bybit.com/v5/market/tickers?category=linear&symbol=BTCUSDT',
        4500
      );
      const t = bybitTicker?.result?.list?.[0];
      if (t) {
        derivSource = 'Bybit Perp Public API';
        if (!openInterest.available && t.openInterest) {
          openInterest = {
            available: true,
            valueDisplay: `${Number(t.openInterest).toLocaleString('en-US', { maximumFractionDigits: 0 })} BTC`,
            changePct: null,
            trend: 'INCREASING',
          };
        }
        if (!fundingRate.available && t.fundingRate) {
          const ratePct = Number((Number(t.fundingRate) * 100).toFixed(4));
          fundingRate = {
            available: true,
            ratePct,
            sentiment: ratePct > 0.005 ? 'POSITIVE' : ratePct < -0.005 ? 'NEGATIVE' : 'NEUTRAL',
          };
        }
      }
    } catch {
      // Try OKX fallback
      try {
        const [okxOi, okxFr] = await Promise.allSettled([
          fetchJsonWithTimeout('https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP', 4500),
          fetchJsonWithTimeout('https://www.okx.com/api/v5/public/funding-rate?instId=BTC-USDT-SWAP', 4500),
        ]);
        if (okxOi.status === 'fulfilled' && okxOi.value?.data?.[0]?.oiCcy) {
          derivSource = 'OKX Perp Public API';
          openInterest = {
            available: true,
            valueDisplay: `${Number(okxOi.value.data[0].oiCcy).toLocaleString('en-US', { maximumFractionDigits: 0 })} BTC`,
            changePct: null,
            trend: 'INCREASING',
          };
        }
        if (okxFr.status === 'fulfilled' && okxFr.value?.data?.[0]?.fundingRate) {
          const ratePct = Number((Number(okxFr.value.data[0].fundingRate) * 100).toFixed(4));
          fundingRate = {
            available: true,
            ratePct,
            sentiment: ratePct > 0.005 ? 'POSITIVE' : ratePct < -0.005 ? 'NEGATIVE' : 'NEUTRAL',
          };
        }
      } catch {
        // Keep unavailable honestly
      }
    }
  }

  const lastCandle = activeCandles[activeCandles.length - 1];
  const prevCandle = activeCandles[activeCandles.length - 2] ?? lastCandle;
  const spotPrice = lastCandle ? lastCandle.close : 0;
  const bidPrice = orderBook.available && orderBook.topBidPrice > 0 ? orderBook.topBidPrice : spotPrice;
  const askPrice = orderBook.available && orderBook.topAskPrice > 0 ? orderBook.topAskPrice : spotPrice + 1.5;
  const spread = Number(Math.max(0.1, askPrice - bidPrice).toFixed(2));
  const changeAbs = lastCandle && prevCandle ? Number((lastCandle.close - prevCandle.open).toFixed(2)) : 0;
  const changePct = prevCandle && prevCandle.open > 0 ? Number(((changeAbs / prevCandle.open) * 100).toFixed(2)) : 0;

  const mtfDeltaBuckets = aggregateMtfFromNonOverlappingBars(m5Candles, m15Candles, h1Candles, h4Candles);

  const externalFactors: ExternalFactorItem[] = [
    {
      id: 'btc_funding',
      name: 'FUNDING RATE',
      subtitle: 'Perpetual Futures 8h',
      valueDisplay: fundingRate.available ? `${fundingRate.ratePct! >= 0 ? '+' : ''}${fundingRate.ratePct}%` : 'N/A',
      changeDisplay: fundingRate.available ? fundingRate.sentiment : 'Feed Offline',
      impactOnInstrument:
        !fundingRate.available
          ? 'TANPA_BOBOT'
          : fundingRate.ratePct! > 0.03
          ? 'BEARISH'
          : fundingRate.ratePct! < -0.01
          ? 'BULLISH'
          : 'NEUTRAL',
      trendLabel: fundingRate.available ? `PERP: ${derivSource}` : 'UNAVAILABLE',
      status: fundingRate.available ? 'LIVE' : 'UNAVAILABLE',
    },
    {
      id: 'btc_oi',
      name: 'OPEN INTEREST',
      subtitle: 'Perp Contracts Active',
      valueDisplay: openInterest.available ? openInterest.valueDisplay : 'N/A',
      changeDisplay: openInterest.available ? openInterest.trend : 'Unavailable',
      impactOnInstrument: openInterest.available ? 'NEUTRAL' : 'TANPA_BOBOT',
      trendLabel: openInterest.available ? derivSource : 'UNAVAILABLE',
      status: openInterest.available ? 'LIVE' : 'UNAVAILABLE',
    },
    {
      id: 'btc_ob_imb',
      name: 'ORDER BOOK L2',
      subtitle: 'Bid vs Ask Queue (Top 50)',
      valueDisplay: orderBook.available ? `${orderBook.imbalancePct >= 0 ? '+' : ''}${orderBook.imbalancePct}%` : 'N/A',
      changeDisplay: orderBook.available
        ? orderBook.imbalancePct >= 0
          ? 'Bid Dominant'
          : 'Ask Dominant'
        : 'Unavailable',
      impactOnInstrument:
        !orderBook.available
          ? 'TANPA_BOBOT'
          : orderBook.imbalancePct >= 8
          ? 'BULLISH'
          : orderBook.imbalancePct <= -8
          ? 'BEARISH'
          : 'NEUTRAL',
      trendLabel: orderBook.available ? 'SPOT L2 DEPTH' : 'UNAVAILABLE',
      status: orderBook.available ? 'LIVE' : 'UNAVAILABLE',
    },
    {
      id: 'btc_ls',
      name: 'LONG / SHORT RATIO',
      subtitle: 'Global Accounts (15m)',
      valueDisplay: longShortRatio.available ? `${longShortRatio.ratio}x` : 'N/A',
      changeDisplay: longShortRatio.available ? 'Positioning' : 'Geo-Restricted',
      impactOnInstrument:
        !longShortRatio.available
          ? 'TANPA_BOBOT'
          : longShortRatio.ratio! > 1.8
          ? 'BEARISH'
          : longShortRatio.ratio! < 0.85
          ? 'BULLISH'
          : 'NEUTRAL',
      trendLabel: longShortRatio.available ? 'BINANCE FUTURES' : 'TANPA BOBOT',
      status: longShortRatio.available ? 'LIVE' : 'UNAVAILABLE',
    },
    {
      id: 'btc_large',
      name: 'LARGE TRADE PROXY',
      subtitle: `Prints >= $${largeTrades.thresholdUsd.toLocaleString()}`,
      valueDisplay: largeTrades.available
        ? `$${Math.abs(Math.round(largeTrades.netLargeDeltaUsd / 1000))}k`
        : 'N/A',
      changeDisplay: largeTrades.available
        ? `${largeTrades.largeBuyCount}B / ${largeTrades.largeSellCount}S`
        : 'Unavailable',
      impactOnInstrument:
        !largeTrades.available
          ? 'TANPA_BOBOT'
          : largeTrades.dominantSide === 'BUY_EVIDENCE'
          ? 'BULLISH'
          : largeTrades.dominantSide === 'SELL_EVIDENCE'
          ? 'BEARISH'
          : 'NEUTRAL',
      trendLabel: largeTrades.available ? 'AGGTRADES LIVE' : 'UNAVAILABLE',
      status: largeTrades.available ? 'LIVE' : 'UNAVAILABLE',
    },
  ];

  feedAudit.push(
    {
      id: 'btc_kline',
      category: 'CORE',
      name: 'Executed BUY/SELL Aggressor Volume (MTF)',
      source: primaryFeedName,
      status: mtfDeltaBuckets.some((b) => b.available) ? 'LIVE' : 'UNAVAILABLE',
      detail: 'Taker Buy vs Taker Sell non-overlapping M5, M15, M30, M45, H1, H2, H4.',
    },
    {
      id: 'btc_depth',
      category: 'CORE',
      name: 'Order Book / Market Depth L2',
      source: orderBook.source,
      status: orderBook.available ? 'LIVE' : 'UNAVAILABLE',
      detail: 'Top 50 Bid/Ask queue depth and liquidity imbalance.',
    },
    {
      id: 'btc_large_audit',
      category: 'CORE',
      name: 'Large Trade Activity (Institutional Proxy)',
      source: 'Binance Spot AggTrades',
      status: largeTrades.available ? 'LIVE' : 'UNAVAILABLE',
      detail: `Transaksi eksekusi besar >= $${largeTrades.thresholdUsd.toLocaleString()} tanpa mengarang identitas pelaku.`,
    },
    {
      id: 'btc_oi_audit',
      category: 'BTC_SPECIFIC',
      name: 'Perpetual Open Interest & Funding Rate',
      source: derivSource,
      status: openInterest.available ? 'LIVE' : 'UNAVAILABLE',
      detail: 'Open Interest dan Funding Rate BTCUSDT Perpetual.',
    },
    {
      id: 'btc_liq_audit',
      category: 'BTC_SPECIFIC',
      name: 'Liquidation BUY/SELL Stream',
      source: 'Futures WebSocket forceOrder',
      status: 'UNAVAILABLE',
      detail: 'Membutuhkan persistent WebSocket daemon terhubung penuh.',
    }
  );

  const latestTimeSec =
    m1Candles[m1Candles.length - 1]?.time ??
    activeCandles[activeCandles.length - 1]?.time ??
    nowSec;
  const btcMarketStatus: 'OPEN' | 'CLOSED' =
    activeCandles.length > 0 && nowSec - latestTimeSec < 1800 ? 'OPEN' : 'CLOSED';

  return {
    instrument: 'BTCUSDT',
    timeframe: tf,
    timeframeUsed,
    sourceLabel: sourcePref === 'MT5_PRIMARY' ? 'MT5 + BINANCE' : 'BINANCE_SPOT_PERP',
    spotPrice,
    bidPrice,
    askPrice,
    spread,
    changeAbs,
    changePct,
    candles: activeCandles,
    dailyCandles,
    h4Candles,
    h2Candles,
    h1Candles,
    m45Candles,
    m30Candles,
    m15Candles,
    m5Candles,
    mtfDeltaBuckets,
    orderBook,
    largeTrades,
    openInterest,
    fundingRate,
    liquidations,
    longShortRatio,
    externalFactors,
    feedAudit,
    mt5BridgeConnected: isRelayFresh('BTCUSDT'),
    marketStatus: btcMarketStatus,
    lastMarketTimeIso: new Date(latestTimeSec * 1000).toISOString(),
    fetchedAtIso: new Date().toISOString(),
  };
}

async function fetchYahooSeries(symbol: string, interval: string, range: string): Promise<{
  candles: Candle[];
  price: number;
  prevClose: number;
  regularPeriod?: { start: number; end: number };
  marketTimeSec?: number;
}> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    symbol
  )}?interval=${interval}&range=${range}`;
  const json = await fetchJsonWithTimeout(url, 6000);
  const res = json?.chart?.result?.[0];
  if (!res) throw new Error(`No Yahoo data for ${symbol}`);

  const meta = res.meta ?? {};
  const timestamps: number[] = res.timestamp ?? [];
  const q = res.indicators?.quote?.[0] ?? {};
  const candles: Candle[] = [];

  for (let i = 0; i < timestamps.length; i++) {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    const v = q.volume?.[i] ?? 0;
    if (o != null && h != null && l != null && c != null) {
      candles.push({
        time: timestamps[i],
        open: Number(o),
        high: Number(h),
        low: Number(l),
        close: Number(c),
        volume: Number(v),
      });
    }
  }

  const price = Number(meta.regularMarketPrice ?? candles[candles.length - 1]?.close ?? 0);
  const prevClose = Number(meta.chartPreviousClose ?? candles[candles.length - 2]?.close ?? price);
  const regularPeriod =
    meta.currentTradingPeriod?.regular?.start && meta.currentTradingPeriod?.regular?.end
      ? {
          start: Number(meta.currentTradingPeriod.regular.start),
          end: Number(meta.currentTradingPeriod.regular.end),
        }
      : undefined;
  const marketTimeSec = meta.regularMarketTime
    ? Number(meta.regularMarketTime)
    : candles[candles.length - 1]?.time;
  return { candles, price, prevClose, regularPeriod, marketTimeSec };
}

type YahooSeriesResult = PromiseSettledResult<{
  candles: Candle[];
  price: number;
  prevClose: number;
  regularPeriod?: { start: number; end: number };
  marketTimeSec?: number;
}>;

function buildGoldExternalFactors(
  dxyRes: YahooSeriesResult,
  us10yRes: YahooSeriesResult,
  tipRes: YahooSeriesResult,
  wtiRes: YahooSeriesResult
): ExternalFactorItem[] {
  // Macro context only — complementary analysis, not the primary price feed.
  const externalFactors: ExternalFactorItem[] = [];

  if (dxyRes.status === 'fulfilled') {
    const c = dxyRes.value.candles;
    const cur = dxyRes.value.price;
    const prev = c[c.length - 2]?.close ?? dxyRes.value.prevClose;
    const diff = cur - prev;
    const pct = prev > 0 ? (diff / prev) * 100 : 0;
    externalFactors.push({
      id: 'dxy',
      name: 'DXY',
      subtitle: 'US Dollar Index',
      valueDisplay: cur.toFixed(2),
      changeDisplay: `${diff >= 0 ? '+' : ''}${diff.toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`,
      impactOnInstrument: diff > 0.05 ? 'BEARISH' : diff < -0.05 ? 'BULLISH' : 'NEUTRAL',
      trendLabel: diff >= 0 ? 'GOLD DOWN · D1 BULLISH' : 'GOLD UP · D1 BEARISH',
      status: 'LIVE',
    });
  } else {
    externalFactors.push({
      id: 'dxy',
      name: 'DXY',
      subtitle: 'US Dollar Index',
      valueDisplay: 'UNAVAILABLE',
      changeDisplay: 'Feed Offline',
      impactOnInstrument: 'TANPA_BOBOT',
      trendLabel: 'UNAVAILABLE',
      status: 'UNAVAILABLE',
    });
  }

  if (us10yRes.status === 'fulfilled') {
    const c = us10yRes.value.candles;
    const cur = us10yRes.value.price;
    const prev = c[c.length - 2]?.close ?? us10yRes.value.prevClose;
    const diff = cur - prev;
    externalFactors.push({
      id: 'us10y',
      name: 'US10Y',
      subtitle: 'US 10Y Yield',
      valueDisplay: `${cur.toFixed(3)}%`,
      changeDisplay: `${diff >= 0 ? '+' : ''}${diff.toFixed(3)} pp`,
      impactOnInstrument: diff > 0.01 ? 'BEARISH' : diff < -0.01 ? 'BULLISH' : 'NEUTRAL',
      trendLabel: diff <= 0 ? 'GOLD UP · YIELD TURUN' : 'GOLD DOWN · YIELD NAIK',
      status: 'LIVE',
    });
  } else {
    externalFactors.push({
      id: 'us10y',
      name: 'US10Y',
      subtitle: 'US 10Y Yield',
      valueDisplay: 'UNAVAILABLE',
      changeDisplay: 'Feed Offline',
      impactOnInstrument: 'TANPA_BOBOT',
      trendLabel: 'UNAVAILABLE',
      status: 'UNAVAILABLE',
    });
  }

  if (tipRes.status === 'fulfilled') {
    const c = tipRes.value.candles;
    const cur = tipRes.value.price;
    const prev = c[c.length - 2]?.close ?? tipRes.value.prevClose;
    const diff = cur - prev;
    externalFactors.push({
      id: 'tips',
      name: 'US10Y REAL (TIPS)',
      subtitle: 'TIPS ETF Bond Proxy',
      valueDisplay: `$${cur.toFixed(2)}`,
      changeDisplay: `${diff >= 0 ? '+' : ''}${diff.toFixed(2)}`,
      impactOnInstrument: diff > 0.1 ? 'BULLISH' : diff < -0.1 ? 'BEARISH' : 'NEUTRAL',
      trendLabel: diff >= 0 ? 'TIPS NAIK · REAL YIELD TURUN' : 'REAL YIELD NAIK',
      status: 'DELAYED',
    });
  } else {
    externalFactors.push({
      id: 'tips',
      name: 'US10Y REAL',
      subtitle: '10Y Real Yield (TIPS)',
      valueDisplay: 'UNAVAILABLE',
      changeDisplay: 'FRED Feed Offline',
      impactOnInstrument: 'TANPA_BOBOT',
      trendLabel: 'TANPA BOBOT',
      status: 'UNAVAILABLE',
    });
  }

  if (wtiRes.status === 'fulfilled') {
    const c = wtiRes.value.candles;
    const cur = wtiRes.value.price;
    const prev = c[c.length - 2]?.close ?? wtiRes.value.prevClose;
    const diff = cur - prev;
    const pct = prev > 0 ? (diff / prev) * 100 : 0;
    externalFactors.push({
      id: 'wti',
      name: 'WTI',
      subtitle: 'WTI Crude Oil',
      valueDisplay: `$${cur.toFixed(2)}`,
      changeDisplay: `${diff >= 0 ? '+' : ''}${diff.toFixed(2)} (${pct.toFixed(2)}%)`,
      impactOnInstrument: diff > 0.25 ? 'BULLISH' : diff < -0.25 ? 'BEARISH' : 'NEUTRAL',
      trendLabel: 'INFLATION PROXY',
      status: 'LIVE',
    });
  }

  externalFactors.push({
    id: 'cot',
    name: 'CFTC COT GOLD',
    subtitle: 'Weekly Lagged Context',
    valueDisplay: 'DELAYED',
    changeDisplay: 'Rilis Mingguan Jumat',
    impactOnInstrument: 'TANPA_BOBOT',
    trendLabel: 'KONTEKS INSTITUSI',
    status: 'DELAYED',
  });

  return externalFactors;
}

async function fetchGoldMarketPayload(
  tf: Timeframe,
  sourcePref: string,
  priceOffset = 0
): Promise<MarketPayload> {
  if (sourcePref === 'PAXG_PRIMARY') {
    return fetchGoldPaxgPayload(tf, priceOffset);
  }
  const goldSym = sourcePref === 'MT5_PRIMARY' ? 'XAUUSD=X' : 'GC=F';
  const nowSec = Math.floor(Date.now() / 1000);
  const yahooIntervalMap: Record<Timeframe, { interval: string; range: string }> = {
    M1: { interval: '1m', range: '1d' },
    M5: { interval: '5m', range: '5d' },
    M15: { interval: '15m', range: '5d' },
    M30: { interval: '30m', range: '1mo' },
    M45: { interval: '15m', range: '1mo' },
    H1: { interval: '60m', range: '1mo' },
    H2: { interval: '60m', range: '3mo' },
    H4: { interval: '60m', range: '3mo' },
    D1: { interval: '1d', range: '6mo' },
  };
  const activeCfg = yahooIntervalMap[tf];

  const [goldActive, goldM5, goldM15, goldH1, goldD1, dxyRes, us10yRes, tipRes, wtiRes] =
    await Promise.allSettled([
      fetchYahooSeries(goldSym, activeCfg.interval, activeCfg.range),
      fetchYahooSeries(goldSym, '5m', '5d'),
      fetchYahooSeries(goldSym, '15m', '5d'),
      fetchYahooSeries(goldSym, '60m', '1mo'),
      fetchYahooSeries(goldSym, '1d', '6mo'),
      fetchYahooSeries('DX-Y.NYB', '1d', '1mo'),
      fetchYahooSeries('^TNX', '1d', '1mo'),
      fetchYahooSeries('TIP', '1d', '1mo'),
      fetchYahooSeries('CL=F', '1d', '1mo'),
    ]);

  // Fallback to GC=F if XAUUSD=X fails
  let activeSeries = goldActive.status === 'fulfilled' ? goldActive.value : null;
  if (!activeSeries && goldSym !== 'GC=F') {
    try {
      activeSeries = await fetchYahooSeries('GC=F', activeCfg.interval, activeCfg.range);
    } catch {
      activeSeries = null;
    }
  }

  const m5Candles =
    goldM5.status === 'fulfilled'
      ? markCandlesClosedStatus(goldM5.value.candles, 300, nowSec)
      : [];
  const m15Candles =
    goldM15.status === 'fulfilled'
      ? markCandlesClosedStatus(goldM15.value.candles, 900, nowSec)
      : [];
  const h1Candles =
    goldH1.status === 'fulfilled'
      ? markCandlesClosedStatus(goldH1.value.candles, 3600, nowSec)
      : [];
  const dailyCandles =
    goldD1.status === 'fulfilled'
      ? markCandlesClosedStatus(goldD1.value.candles, 86400, nowSec)
      : [];

  // Strictly UTC clock-aligned resampling (Math.floor(timestamp / periodSeconds) * periodSeconds)
  const h4Base =
    tf === 'H4' && activeSeries?.candles?.length ? activeSeries.candles : h1Candles;
  const h2Base =
    tf === 'H2' && activeSeries?.candles?.length ? activeSeries.candles : h1Candles;
  const m30Base =
    tf === 'M30' && activeSeries?.candles?.length ? activeSeries.candles : m15Candles;
  const m45Base =
    tf === 'M45' && activeSeries?.candles?.length ? activeSeries.candles : m15Candles;

  const h4Candles = resampleCandlesByUtcBucket(h4Base, 14400, 7200, nowSec);
  const h2Candles = resampleCandlesByUtcBucket(h2Base, 7200, 7200, nowSec);
  const m30Candles = resampleCandlesByUtcBucket(m30Base, 1800, 7200, nowSec);
  const m45Candles = resampleCandlesByUtcBucket(m45Base, 2700, 7200, nowSec);

  const activeRaw = activeSeries?.candles
    ? markCandlesClosedStatus(activeSeries.candles, TIMEFRAME_PERIOD_SEC[tf], nowSec)
    : [];

  let candles = activeRaw;
  let timeframeUsed: Timeframe = tf;

  if (tf === 'M30' && m30Candles.length > 0) candles = m30Candles;
  else if (tf === 'M45' && m45Candles.length > 0) candles = m45Candles;
  else if (tf === 'H2' && h2Candles.length > 0) candles = h2Candles;
  else if (tf === 'H4' && h4Candles.length > 0) candles = h4Candles;

  // Empty M1/intraday fallback so chart is never blank when Gold market is closed!
  if (!candles || candles.length === 0) {
    if (m5Candles.length > 0) {
      candles = m5Candles;
      timeframeUsed = 'M5';
    } else if (m15Candles.length > 0) {
      candles = m15Candles;
      timeframeUsed = 'M15';
    } else if (h1Candles.length > 0) {
      candles = h1Candles;
      timeframeUsed = 'H1';
    } else if (dailyCandles.length > 0) {
      candles = dailyCandles;
      timeframeUsed = 'D1';
    }
  }

  const mt5Relay = mt5RelayCache.get('XAUUSD');
  const mt5AgeSec = mt5Relay
    ? (Date.now() - new Date(mt5Relay.receivedAtIso).getTime()) / 1000
    : Infinity;
  // A stale relay snapshot must never be treated as a live quote.
  const mt5LiveRelay = isRelayFresh('XAUUSD') ? mt5Relay ?? null : null;

  const latestIntradaySec = Math.max(
    m5Candles[m5Candles.length - 1]?.time ?? 0,
    m15Candles[m15Candles.length - 1]?.time ?? 0,
    h1Candles[h1Candles.length - 1]?.time ?? 0,
    activeSeries?.marketTimeSec ?? 0
  );
  const goldMarketTimeSec = latestIntradaySec || dailyCandles[dailyCandles.length - 1]?.time || nowSec;
  const rp =
    (goldM5.status === 'fulfilled' ? goldM5.value.regularPeriod : undefined) ??
    activeSeries?.regularPeriod;
  const outsideTradingWindow = rp ? nowSec < rp.start || nowSec > rp.end : false;
  const goldMarketStatus: 'OPEN' | 'CLOSED' =
    mt5LiveRelay
      ? 'OPEN'
      : nowSec - goldMarketTimeSec > 2700 || outsideTradingWindow
      ? 'CLOSED'
      : 'OPEN';
  const lastMarketTimeIso =
    mt5LiveRelay
      ? mt5LiveRelay.serverTimeIso ?? mt5LiveRelay.receivedAtIso
      : new Date(goldMarketTimeSec * 1000).toISOString();

  const spotPrice = mt5LiveRelay
    ? mt5LiveRelay.bid
    : activeSeries?.price ?? candles[candles.length - 1]?.close ?? 0;
  const bidPrice = mt5LiveRelay ? mt5LiveRelay.bid : spotPrice;
  const askPrice = mt5LiveRelay ? mt5LiveRelay.ask : Number((spotPrice + 0.54).toFixed(2));
  const spread = Number(Math.max(0.05, askPrice - bidPrice).toFixed(2));
  const prevClose = activeSeries?.prevClose ?? spotPrice;
  const changeAbs = Number((spotPrice - prevClose).toFixed(2));
  const changePct = prevClose > 0 ? Number(((changeAbs / prevClose) * 100).toFixed(2)) : 0;

  // Build Gold External Factors (DXY, US10Y, US10Y Real, WTI, COT)
  // Macro is complementary analysis only; the primary price feed is selected above.
  const externalFactors = buildGoldExternalFactors(dxyRes, us10yRes, tipRes, wtiRes);

  // Unless MT5 Push Relay or COMEX L2 bridge has pushed live aggressor data,
  // strictly report UNAVAILABLE for aggressor flow, L2 DOM, and Large Trades!
  let mtfDeltaBuckets: MtfDeltaBucket[] = [
    { timeframe: 'M5', intervalNote: 'MT5/COMEX L2 diperlukan', buyVolume: 0, sellVolume: 0, netDelta: 0, deltaRatioPct: 0, priceChangePct: 0, priceResponse: 'UNAVAILABLE', available: false },
    { timeframe: 'M15', intervalNote: 'MT5/COMEX L2 diperlukan', buyVolume: 0, sellVolume: 0, netDelta: 0, deltaRatioPct: 0, priceChangePct: 0, priceResponse: 'UNAVAILABLE', available: false },
    { timeframe: 'M30', intervalNote: 'MT5/COMEX L2 diperlukan', buyVolume: 0, sellVolume: 0, netDelta: 0, deltaRatioPct: 0, priceChangePct: 0, priceResponse: 'UNAVAILABLE', available: false },
    { timeframe: 'M45', intervalNote: 'MT5/COMEX L2 diperlukan', buyVolume: 0, sellVolume: 0, netDelta: 0, deltaRatioPct: 0, priceChangePct: 0, priceResponse: 'UNAVAILABLE', available: false },
    { timeframe: 'H1', intervalNote: 'MT5/COMEX L2 diperlukan', buyVolume: 0, sellVolume: 0, netDelta: 0, deltaRatioPct: 0, priceChangePct: 0, priceResponse: 'UNAVAILABLE', available: false },
    { timeframe: 'H2', intervalNote: 'MT5/COMEX L2 diperlukan', buyVolume: 0, sellVolume: 0, netDelta: 0, deltaRatioPct: 0, priceChangePct: 0, priceResponse: 'UNAVAILABLE', available: false },
    { timeframe: 'H4', intervalNote: 'MT5/COMEX L2 diperlukan', buyVolume: 0, sellVolume: 0, netDelta: 0, deltaRatioPct: 0, priceChangePct: 0, priceResponse: 'UNAVAILABLE', available: false },
  ];

  let orderBook: OrderBookSnapshot = {
    available: false,
    source: 'COMEX GC L2 / MT5 DOM Offline',
    totalBidQty: 0,
    totalAskQty: 0,
    imbalancePct: 0,
    topBidPrice: bidPrice,
    topAskPrice: askPrice,
    bidWallPrice: null,
    askWallPrice: null,
    absorptionSignal: 'UNAVAILABLE',
  };

  let largeTrades: LargeTradeActivity = {
    available: false,
    label: 'Large Trade Activity / Institutional Proxy',
    thresholdUsd: 250000,
    largeBuyCount: 0,
    largeSellCount: 0,
    largeBuyNotionalUsd: 0,
    largeSellNotionalUsd: 0,
    netLargeDeltaUsd: 0,
    staggeredExecutionDetected: false,
    dominantSide: 'UNAVAILABLE',
  };

  let openInterest: MarketPayload['openInterest'] = {
    available: false,
    valueDisplay: 'COMEX OI Offline',
    changePct: null,
    trend: 'UNAVAILABLE',
  };

  // DATA INTEGRITY: only surface DOM when the EA explicitly reports it as
  // available. Aggressor flow, large trades and open interest are NEVER
  // synthesized from tick volume; they stay UNAVAILABLE until a real feed exists.
  if (mt5LiveRelay?.depth?.available) {
    const totalBidQty = mt5LiveRelay.depth.totalBidQty;
    const totalAskQty = mt5LiveRelay.depth.totalAskQty;
    const domTotal = totalBidQty + totalAskQty;
    if (domTotal > 0) {
      const domImb = Number((((totalBidQty - totalAskQty) / domTotal) * 100).toFixed(2));
      orderBook = {
        available: true,
        source: `MT5 DOM Relay (${mt5LiveRelay.sourceName})`,
        totalBidQty,
        totalAskQty,
        imbalancePct: domImb,
        topBidPrice: mt5LiveRelay.depth.topBidPrice ?? mt5LiveRelay.bid,
        topAskPrice: mt5LiveRelay.depth.topAskPrice ?? mt5LiveRelay.ask,
        bidWallPrice: null,
        askWallPrice: null,
        absorptionSignal:
          domImb >= 12 ? 'BUY_SIDE_ABSORPTION' : domImb <= -12 ? 'SELL_SIDE_ABSORPTION' : 'NONE',
      };
    }
  }

  const feedAudit: FeedAuditItem[] = [
    {
      id: 'gold_ohlc',
      category: 'CORE',
      name: 'OHLC Price Candles (M5–D1)',
      source:
        sourcePref === 'MT5_PRIMARY'
          ? `Yahoo Finance (${goldSym}) — fallback; XM OHLC belum LIVE_VALIDATED`
          : `Yahoo Finance (${goldSym})`,
      status: candles.length > 0 ? 'LIVE' : 'UNAVAILABLE',
      detail: 'Candle struktur SMC, EMA 20/50/200, S&D zones, dan volatilitas D-1/3D/5D.',
    },
    {
      id: 'gold_aggressor',
      category: 'CORE',
      name: 'Executed BUY/SELL Aggressor Volume',
      source: mt5Relay ? `MT5 Bridge (${mt5Relay.sourceName}) — tick volume only` : 'COMEX GC / MT5 Tick Feed',
      status: 'UNAVAILABLE',
      detail:
        'EA bridge MT5 tidak mengirim executed aggressor volume. Tick volume bukan aggressor dan tidak dipakai sebagai BUY/SELL flow.',
    },
    {
      id: 'gold_dom',
      category: 'CORE',
      name: 'Order Book / Market Depth L2',
      source: mt5LiveRelay?.depth?.available ? 'MT5 DOM Relay' : 'COMEX GC Market Depth',
      status: mt5LiveRelay?.depth?.available ? 'LIVE' : 'UNAVAILABLE',
      detail: mt5LiveRelay?.depth?.available
        ? 'Antrean Bid/Ask DOM dari feed XM.'
        : 'Feed XM tidak menyediakan DOM; tidak diisi data simulasi.',
    },
    {
      id: 'gold_macro',
      category: 'GOLD_SPECIFIC',
      name: 'DXY, US10Y, TIPS Real Yield, WTI',
      source: 'Yahoo Finance Macro Feeds',
      status: externalFactors.some((f) => f.status === 'LIVE') ? 'LIVE' : 'UNAVAILABLE',
      detail: 'Faktor eksternal makro Gold real-time.',
    },
    {
      id: 'gold_cot',
      category: 'GOLD_SPECIFIC',
      name: 'CFTC Commitments of Traders (COT)',
      source: 'CFTC Weekly Report',
      status: 'DELAYED',
      detail: 'Data mingguan untuk konteks posisi institusi (bukan sinyal eksekusi intraday).',
    },
  ];

  return {
    instrument: 'XAUUSD',
    timeframe: tf,
    timeframeUsed,
    // Only claim MT5_BRIDGE_LIVE when candles truly come from XM MT5 (Phase 3).
    // Until then MT5_PRIMARY still uses Yahoo OHLC as a labeled fallback.
    sourceLabel: sourcePref === 'MT5_PRIMARY' ? 'MT5_BROKER' : 'COMEX_GC_FEED',
    spotPrice,
    bidPrice,
    askPrice,
    spread,
    changeAbs,
    changePct,
    candles,
    dailyCandles,
    h4Candles,
    h2Candles,
    h1Candles,
    m45Candles,
    m30Candles,
    m15Candles,
    m5Candles,
    mtfDeltaBuckets,
    orderBook,
    largeTrades,
    openInterest,
    fundingRate: { available: false, ratePct: null, sentiment: 'UNAVAILABLE' },
    liquidations: { available: false, summary: 'Tidak berlaku untuk instrumen Spot/Futures Gold.' },
    longShortRatio: { available: false, ratio: null },
    externalFactors,
    feedAudit,
    mt5BridgeConnected: isRelayFresh('XAUUSD'),
    marketStatus: goldMarketStatus,
    lastMarketTimeIso,
    fetchedAtIso: new Date().toISOString(),
  };
}

/**
 * Gold primary feed via Binance PAXG/USDT spot.
 *
 * PAXG is a tokenised gold product on Binance, so it is a *proxy* for XAUUSD —
 * not the broker/COMEX spot quote. It gives gold the same real-time pipeline as
 * BTC (taker buy/sell flow, L2 depth, aggTrades, live WebSocket) while the
 * DXY/US10Y/TIPS/WTI/COT macro panel stays strictly complementary analysis.
 */
function shiftPriceValue(value: number, offset: number): number {
  if (!offset) return value;
  return Number((value + offset).toFixed(2));
}

function shiftCandleByOffset(candle: Candle, offset: number): Candle {
  if (!offset) return candle;
  return {
    ...candle,
    open: shiftPriceValue(candle.open, offset),
    high: shiftPriceValue(candle.high, offset),
    low: shiftPriceValue(candle.low, offset),
    close: shiftPriceValue(candle.close, offset),
  };
}

function shiftCandlesByOffset(candles: Candle[], offset: number): Candle[] {
  if (!offset) return candles;
  return candles.map((candle) => shiftCandleByOffset(candle, offset));
}

async function fetchGoldPaxgPayload(tf: Timeframe, priceOffset = 0): Promise<MarketPayload> {
  const binanceSpotBase = 'https://data-api.binance.vision';
  const symbol = 'PAXGUSDT';
  const nowSec = Math.floor(Date.now() / 1000);
  const intervalMap: Record<Timeframe, string> = {
    M1: '1m',
    M5: '5m',
    M15: '15m',
    M30: '30m',
    M45: '15m',
    H1: '1h',
    H2: '2h',
    H4: '4h',
    D1: '1d',
  };
  const bnInterval = intervalMap[tf] || '5m';

  const [
    activeRes,
    m5Res,
    m15Res,
    h1Res,
    h4Res,
    d1Res,
    depthRes,
    tradesRes,
    tickerRes,
    dxyRes,
    us10yRes,
    tipRes,
    wtiRes,
  ] = await Promise.allSettled([
    fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/klines?symbol=${symbol}&interval=${bnInterval}&limit=200`),
    fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/klines?symbol=${symbol}&interval=5m&limit=200`),
    fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/klines?symbol=${symbol}&interval=15m&limit=400`),
    fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/klines?symbol=${symbol}&interval=1h&limit=300`),
    fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/klines?symbol=${symbol}&interval=4h&limit=150`),
    fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/klines?symbol=${symbol}&interval=1d&limit=120`),
    fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/depth?symbol=${symbol}&limit=50`),
    fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/aggTrades?symbol=${symbol}&limit=1000`),
    fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/ticker/bookTicker?symbol=${symbol}`),
    fetchYahooSeries('DX-Y.NYB', '1d', '1mo'),
    fetchYahooSeries('^TNX', '1d', '1mo'),
    fetchYahooSeries('TIP', '1d', '1mo'),
    fetchYahooSeries('CL=F', '1d', '1mo'),
  ]);

  const series = (res: PromiseSettledResult<any>, periodSec: number): Candle[] =>
    res.status === 'fulfilled'
      ? markCandlesClosedStatus(mapBinanceKlines(res.value), periodSec, nowSec)
      : [];

  const m5Candles = series(m5Res, 300);
  const m15Candles = series(m15Res, 900);
  const h1Candles = series(h1Res, 3600);
  const dailyCandles = series(d1Res, 86400);
  let h4Candles = series(h4Res, 14400);
  if (h4Candles.length === 0 && h1Candles.length > 0) {
    h4Candles = resampleCandlesByUtcBucket(h1Candles, 14400, 7200, nowSec);
  }
  const m30Candles = resampleCandlesByUtcBucket(m15Candles, 1800, 3600, nowSec);
  const m45Candles = resampleCandlesByUtcBucket(m15Candles, 2700, 3600, nowSec);
  const h2Candles = resampleCandlesByUtcBucket(h1Candles, 7200, 7200, nowSec);

  const activeRaw = series(activeRes, TIMEFRAME_PERIOD_SEC[tf]);
  let activeCandles: Candle[] =
    tf === 'M45' ? resampleCandlesByUtcBucket(activeRaw, 2700, 3600, nowSec) : activeRaw;
  let timeframeUsed: Timeframe = tf;
  if (activeCandles.length === 0) {
    const direct: Candle[] =
      tf === 'M30'
        ? m30Candles
        : tf === 'H2'
        ? h2Candles
        : tf === 'H4'
        ? h4Candles
        : tf === 'D1'
        ? dailyCandles
        : tf === 'H1'
        ? h1Candles
        : tf === 'M15'
        ? m15Candles
        : m5Candles;
    if (direct.length > 0) {
      activeCandles = direct;
    } else {
      activeCandles = m5Candles;
      timeframeUsed = 'M5';
    }
  }

  const ticker = tickerRes.status === 'fulfilled' ? tickerRes.value : null;
  const lastBar =
    activeCandles[activeCandles.length - 1] ?? m5Candles[m5Candles.length - 1] ?? null;
  const prevBar = activeCandles[activeCandles.length - 2] ?? lastBar;

  // Order book from Binance PAXG/USDT L2 depth (top 50).
  let orderBook: OrderBookSnapshot = {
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

  if (
    depthRes.status === 'fulfilled' &&
    depthRes.value?.bids?.length &&
    depthRes.value?.asks?.length
  ) {
    const bids: [string, string][] = depthRes.value.bids;
    const asks: [string, string][] = depthRes.value.asks;
    const bidQtys = bids.map((b) => ({ p: Number(b[0]), q: Number(b[1]) }));
    const askQtys = asks.map((a) => ({ p: Number(a[0]), q: Number(a[1]) }));
    const totalBidQty = bidQtys.reduce((acc, x) => acc + x.q, 0);
    const totalAskQty = askQtys.reduce((acc, x) => acc + x.q, 0);
    const denom = totalBidQty + totalAskQty || 1;
    const imbalancePct = Number((((totalBidQty - totalAskQty) / denom) * 100).toFixed(2));
    const maxBid = bidQtys.reduce((best, x) => (x.q > best.q ? x : best), bidQtys[0]);
    const maxAsk = askQtys.reduce((best, x) => (x.q > best.q ? x : best), askQtys[0]);
    orderBook = {
      available: true,
      source: 'Binance PAXG/USDT L2 Depth (Proxy)',
      totalBidQty: Number(totalBidQty.toFixed(3)),
      totalAskQty: Number(totalAskQty.toFixed(3)),
      imbalancePct,
      topBidPrice: bidQtys[0].p,
      topAskPrice: askQtys[0].p,
      bidWallPrice: maxBid.p,
      askWallPrice: maxAsk.p,
      absorptionSignal:
        imbalancePct >= 14
          ? 'BUY_SIDE_ABSORPTION'
          : imbalancePct <= -14
          ? 'SELL_SIDE_ABSORPTION'
          : 'NONE',
    };
  }

  // Large trade activity from Binance PAXG/USDT aggTrades (proxy, not COMEX prints).
  let largeTrades: LargeTradeActivity = {
    available: false,
    label: 'Large Trade Activity / Institutional Proxy',
    thresholdUsd: 50000,
    largeBuyCount: 0,
    largeSellCount: 0,
    largeBuyNotionalUsd: 0,
    largeSellNotionalUsd: 0,
    netLargeDeltaUsd: 0,
    staggeredExecutionDetected: false,
    dominantSide: 'UNAVAILABLE',
  };

  if (
    tradesRes.status === 'fulfilled' &&
    Array.isArray(tradesRes.value) &&
    tradesRes.value.length > 0
  ) {
    const thresholdUsd = 50000;
    let largeBuyCount = 0;
    let largeSellCount = 0;
    let largeBuyNotionalUsd = 0;
    let largeSellNotionalUsd = 0;
    for (const tr of tradesRes.value) {
      const notional = Number(tr.p) * Number(tr.q);
      const isBuyerMaker = Boolean(tr.m);
      if (notional >= thresholdUsd) {
        if (!isBuyerMaker) {
          largeBuyCount++;
          largeBuyNotionalUsd += notional;
        } else {
          largeSellCount++;
          largeSellNotionalUsd += notional;
        }
      }
    }
    const finalThreshold = largeBuyCount + largeSellCount === 0 ? 20000 : thresholdUsd;
    if (finalThreshold !== thresholdUsd) {
      for (const tr of tradesRes.value) {
        const notional = Number(tr.p) * Number(tr.q);
        const isBuyerMaker = Boolean(tr.m);
        if (notional >= finalThreshold) {
          if (!isBuyerMaker) {
            largeBuyCount++;
            largeBuyNotionalUsd += notional;
          } else {
            largeSellCount++;
            largeSellNotionalUsd += notional;
          }
        }
      }
    }
    const netLargeDeltaUsd = largeBuyNotionalUsd - largeSellNotionalUsd;
    const totalNotional = largeBuyNotionalUsd + largeSellNotionalUsd;
    const ratio = totalNotional > 0 ? netLargeDeltaUsd / totalNotional : 0;
    largeTrades = {
      available: true,
      label: 'Large Trade Activity / Institutional Proxy',
      thresholdUsd: finalThreshold,
      largeBuyCount,
      largeSellCount,
      largeBuyNotionalUsd: Math.round(largeBuyNotionalUsd),
      largeSellNotionalUsd: Math.round(largeSellNotionalUsd),
      netLargeDeltaUsd: Math.round(netLargeDeltaUsd),
      staggeredExecutionDetected: largeBuyCount >= 3 || largeSellCount >= 3,
      dominantSide:
        ratio >= 0.15 ? 'BUY_EVIDENCE' : ratio <= -0.15 ? 'SELL_EVIDENCE' : 'NEUTRAL',
    };
  }

  const mtfDeltaBuckets = aggregateMtfFromNonOverlappingBars(
    m5Candles,
    m15Candles,
    h1Candles,
    h4Candles
  );

  const bidPrice =
    orderBook.available && orderBook.topBidPrice > 0
      ? orderBook.topBidPrice
      : Number(ticker?.bidPrice) || lastBar?.close || 0;
  const askPrice =
    orderBook.available && orderBook.topAskPrice > 0
      ? orderBook.topAskPrice
      : Number(ticker?.askPrice) || Number((bidPrice + 0.2).toFixed(2));
  const spotPrice = bidPrice || lastBar?.close || 0;
  const spread = Number(Math.max(0.01, askPrice - bidPrice).toFixed(2));
  const prevClose = prevBar?.close ?? lastBar?.open ?? spotPrice;
  const changeAbs = Number((spotPrice - prevClose).toFixed(2));
  const changePct = prevClose > 0 ? Number(((changeAbs / prevClose) * 100).toFixed(2)) : 0;

  const externalFactors = buildGoldExternalFactors(dxyRes, us10yRes, tipRes, wtiRes);

  const mtfAvailable = mtfDeltaBuckets.some((b) => b.available);
  const feedAudit: FeedAuditItem[] = [
    {
      id: 'gold_ohlc',
      category: 'CORE',
      name: 'OHLC Price Candles (M1–D1)',
      source: 'Binance PAXG/USDT Spot (Proxy)',
      status: activeCandles.length > 0 ? 'LIVE' : 'UNAVAILABLE',
      detail:
        'Proxy token emas Binance (PAXG), bukan COMEX GC / XAUUSD broker. Struktur SMC, EMA, S&D, volatilitas.',
    },
    {
      id: 'gold_aggressor',
      category: 'CORE',
      name: 'Executed BUY/SELL Aggressor Volume (MTF)',
      source: 'Binance PAXG/USDT Taker Flow (Proxy)',
      status: mtfAvailable ? 'LIVE' : 'UNAVAILABLE',
      detail: 'Taker Buy vs Taker Sell non-overlapping M5–H4 dari PAXG/USDT.',
    },
    {
      id: 'gold_dom',
      category: 'CORE',
      name: 'Order Book / Market Depth L2',
      source: orderBook.source,
      status: orderBook.available ? 'LIVE' : 'UNAVAILABLE',
      detail: 'Top 50 Bid/Ask PAXG/USDT (proxy) dan liquidity imbalance.',
    },
    {
      id: 'gold_macro',
      category: 'GOLD_SPECIFIC',
      name: 'DXY, US10Y, TIPS Real Yield, WTI',
      source: 'Yahoo Finance Macro Feeds',
      status: externalFactors.some((f) => f.status === 'LIVE') ? 'LIVE' : 'UNAVAILABLE',
      detail: 'Faktor eksternal makro Gold — analisa pelengkap, bukan feed harga utama.',
    },
    {
      id: 'gold_cot',
      category: 'GOLD_SPECIFIC',
      name: 'CFTC Commitments of Traders (COT)',
      source: 'CFTC Weekly Report',
      status: 'DELAYED',
      detail: 'Data mingguan untuk konteks posisi institusi (bukan sinyal eksekusi intraday).',
    },
  ];

  const lastTimeSec = lastBar?.time ?? nowSec;
  const shift = Number.isFinite(priceOffset) ? priceOffset : 0;
  const shiftedOrderBook: OrderBookSnapshot =
    shift === 0
      ? orderBook
      : {
          ...orderBook,
          topBidPrice: shiftPriceValue(orderBook.topBidPrice, shift),
          topAskPrice: shiftPriceValue(orderBook.topAskPrice, shift),
          bidWallPrice:
            orderBook.bidWallPrice === null
              ? null
              : shiftPriceValue(orderBook.bidWallPrice, shift),
          askWallPrice:
            orderBook.askWallPrice === null
              ? null
              : shiftPriceValue(orderBook.askWallPrice, shift),
        };

  return {
    instrument: 'XAUUSD',
    timeframe: tf,
    timeframeUsed,
    sourceLabel: 'BINANCE_PAXG_PROXY',
    spotPrice: shiftPriceValue(spotPrice, shift),
    bidPrice: shiftPriceValue(bidPrice, shift),
    askPrice: shiftPriceValue(askPrice, shift),
    spread,
    changeAbs,
    changePct,
    candles: shiftCandlesByOffset(activeCandles, shift),
    dailyCandles: shiftCandlesByOffset(dailyCandles, shift),
    h4Candles: shiftCandlesByOffset(h4Candles, shift),
    h2Candles: shiftCandlesByOffset(h2Candles, shift),
    h1Candles: shiftCandlesByOffset(h1Candles, shift),
    m45Candles: shiftCandlesByOffset(m45Candles, shift),
    m30Candles: shiftCandlesByOffset(m30Candles, shift),
    m15Candles: shiftCandlesByOffset(m15Candles, shift),
    m5Candles: shiftCandlesByOffset(m5Candles, shift),
    mtfDeltaBuckets,
    orderBook: shiftedOrderBook,
    largeTrades,
    openInterest: {
      available: false,
      valueDisplay: 'PAXG Spot (no perp OI)',
      changePct: null,
      trend: 'UNAVAILABLE',
    },
    fundingRate: { available: false, ratePct: null, sentiment: 'UNAVAILABLE' },
    liquidations: {
      available: false,
      summary: 'Tidak berlaku untuk PAXG spot (proxy token emas).',
    },
    longShortRatio: { available: false, ratio: null },
    externalFactors,
    feedAudit,
    mt5BridgeConnected: isRelayFresh('XAUUSD'),
    marketStatus: 'OPEN',
    lastMarketTimeIso: new Date(lastTimeSec * 1000).toISOString(),
    fetchedAtIso: new Date().toISOString(),
  };
}

const BINANCE_INTERVAL_MAP: Record<Timeframe, string> = {
  M1: '1m',
  M5: '5m',
  M15: '15m',
  M30: '30m',
  M45: '15m',
  H1: '1h',
  H2: '2h',
  H4: '4h',
  D1: '1d',
};

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  // Startup Execution Guard: every backend start creates a NEW execution
  // session watermark. Signals from any earlier session can never be replayed.
  try {
    const session = initializeExecutionSession();
    console.log(
      `JINI Startup Execution Guard active: session=${session.sessionId} watermark=${session.startupWatermarkUtcIso}`
    );
  } catch (err) {
    console.error(
      'JINI Startup Execution Guard failed to initialise:',
      err instanceof Error ? err.message : String(err)
    );
  }

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    let dbStatus: ReturnType<typeof getDbStatus> | null = null;
    try {
      dbStatus = getDbStatus();
    } catch {
      dbStatus = null;
    }
    res.json({
      ok: true,
      service: 'UltimateAI-JINI-Backend',
      storage: 'local-sqlite',
      db: dbStatus,
      timestamp: new Date().toISOString(),
    });
  });

  // ---------------------------------------------------------------------------
  // Local SQLite storage API (replaces Cloud Firestore forecast persistence)
  // ---------------------------------------------------------------------------
  const normalizeInstrument = (value: unknown): 'XAUUSD' | 'BTCUSDT' =>
    String(value || '').toUpperCase() === 'XAUUSD' ? 'XAUUSD' : 'BTCUSDT';

  const readOwnerId = (value: unknown): string =>
    String(value || 'local-user').slice(0, 128);

  app.get('/api/db/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      res.json(getDbStatus());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'DB status error' });
    }
  });

  app.get('/api/forecasts', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const ownerId = readOwnerId(req.query.ownerId);
      const instrument = normalizeInstrument(req.query.instrument);
      res.json(listForecasts(ownerId, instrument));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal memuat forecast.' });
    }
  });

  // ---------------------------------------------------------------------------
  // Centralised paper trade persistence. Every client (localhost Chrome/Edge and
  // the OBS CEF browser source) reads/writes the same store so the on-screen
  // history is identical everywhere. Sync merges by signalKey without deleting.
  // Individual positions can be removed via the tombstone route below; a tombstone
  // prevents the removed signalKey from being re-added by any client's union sync.
  // ---------------------------------------------------------------------------
  app.get('/api/paper-positions', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const instrument = normalizeInstrument(req.query.instrument);
      res.json(listPaperPositions(instrument));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal memuat paper positions.' });
    }
  });

  app.get('/api/paper-positions/deletions', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const instrument = normalizeInstrument(req.query.instrument);
      res.json({ instrument, keys: listDeletedPaperKeys(instrument) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal memuat paper deletions.' });
    }
  });

  app.post('/api/paper-positions/delete', (req, res) => {
    try {
      const body = req.body ?? {};
      const instrument = normalizeInstrument(body.instrument);
      const signalKey = typeof body.signalKey === 'string' ? body.signalKey : '';
      const result = deletePaperPosition(instrument, signalKey);
      res.json({ instrument, ...result });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal menghapus paper position.' });
    }
  });

  app.post('/api/paper-positions/sync', (req, res) => {
    try {
      const body = req.body ?? {};
      const instrument = normalizeInstrument(body.instrument);
      const positions = Array.isArray(body.positions) ? body.positions : [];
      const merged = syncPaperPositions(instrument, positions);
      res.json({ instrument, positions: merged });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal sinkronisasi paper positions.' });
    }
  });

  app.post('/api/forecasts/lock', (req, res) => {
    try {
      const body = req.body ?? {};
      const ownerId = readOwnerId(body.ownerId);
      const instrument = normalizeInstrument(body.instrument);
      const tradingDate = String(body.tradingDate || '').slice(0, 20);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(tradingDate)) {
        res.status(400).json({ error: 'tradingDate wajib berformat YYYY-MM-DD.' });
        return;
      }
      if (!body.preLondonSnapshot || typeof body.preLondonSnapshot !== 'object') {
        res.status(400).json({ error: 'preLondonSnapshot wajib diisi.' });
        return;
      }
      const id = lockForecast({
        ownerId,
        instrument,
        tradingDate,
        sessionBoundary:
          body.sessionBoundary === 'UTC_00' ? 'UTC_00' : 'COMEX_NY',
        preLondonSnapshot: body.preLondonSnapshot,
      });
      res.status(201).json({ ok: true, id });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Gagal mengunci forecast.' });
    }
  });

  app.post('/api/forecasts/:id/monitoring', (req, res) => {
    try {
      const body = req.body ?? {};
      if (!body.update || typeof body.update !== 'object') {
        res.status(400).json({ error: 'update monitoring wajib diisi.' });
        return;
      }
      const record = appendMonitoringUpdate(String(req.params.id), body.update);
      res.json(record);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menambah monitoring.' });
    }
  });

  app.post('/api/forecasts/:id/eod', (req, res) => {
    try {
      const body = req.body ?? {};
      if (!body.evaluation || typeof body.evaluation !== 'object') {
        res.status(400).json({ error: 'evaluation EOD wajib diisi.' });
        return;
      }
      const record = finalizeEodEvaluation(String(req.params.id), body.evaluation);
      res.json(record);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan evaluasi EOD.' });
    }
  });

  app.get('/api/bridge-config/:uid', (req, res) => {
    try {
      res.json(loadBridgeConfig(readOwnerId(req.params.uid)));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal memuat konfigurasi.' });
    }
  });

  app.put('/api/bridge-config/:uid', (req, res) => {
    try {
      const body = req.body ?? {};
      saveBridgeConfig(readOwnerId(req.params.uid), {
        goldPrimarySource:
          body.goldPrimarySource === 'MT5_PRIMARY'
            ? 'MT5_PRIMARY'
            : body.goldPrimarySource === 'COMEX_PRIMARY'
            ? 'COMEX_PRIMARY'
            : 'PAXG_PRIMARY',
        btcPrimarySource:
          body.btcPrimarySource === 'MT5_PRIMARY'
            ? 'MT5_PRIMARY'
            : body.btcPrimarySource === 'MULTI_EXCHANGE_MT5'
            ? 'MULTI_EXCHANGE_MT5'
            : 'BINANCE_SPOT_PERP',
        spreadCostBps: Number.isFinite(Number(body.spreadCostBps))
          ? Number(body.spreadCostBps)
          : 4,
        slippageCostBps: Number.isFinite(Number(body.slippageCostBps))
          ? Number(body.slippageCostBps)
          : 3,
        goldPriceOffset: Number.isFinite(Number(body.goldPriceOffset))
          ? Number(body.goldPriceOffset)
          : 0,
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi.' });
    }
  });

  app.get('/api/db/export', (_req, res) => {
    try {
      res.setHeader('Content-Disposition', 'attachment; filename="jini-market-export.json"');
      res.json(exportDatabase());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal export database.' });
    }
  });

  app.post('/api/db/import', (req, res) => {
    try {
      const body = req.body ?? {};
      const inserted = importDatabase(body);
      res.json({ ok: true, inserted });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal import database.' });
    }
  });

  app.post('/api/db/backup', async (_req, res) => {
    try {
      const dest = await backupDatabase();
      res.json({ ok: true, path: dest });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gagal backup database.' });
    }
  });

  app.post('/api/db/restore', (req, res) => {
    try {
      const sourcePath = String(req.body?.path || '');
      if (!sourcePath) {
        res.status(400).json({ error: 'path backup wajib diisi.' });
        return;
      }
      restoreDatabase(sourcePath);
      res.json({ ok: true, restoredFrom: sourcePath });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal restore database.' });
    }
  });

  // ---------------------------------------------------------------------------
  // 9Router integration (local data routing layer at LOCAL_ROUTER_PORT / 20200)
  // All values are normalized with explicit provenance; unavailable feeds stay
  // UNAVAILABLE. Nothing here invents order book / OI / funding / COT data.
  // ---------------------------------------------------------------------------
  const NINE_ROUTER_TIMEFRAMES: NineRouterTimeframe[] = ['M1', 'M5', 'M15', 'H1', 'H4', 'D1'];

  app.get('/api/ninerouter/status', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const health = await getNineRouterHealth();
    res.status(health.ok ? 200 : 503).json({
      ...health,
      configuredBaseUrl: getNineRouterBaseUrl(),
      note:
        'Trading/data router default: http://127.0.0.1:20200. NINEROUTER_URL di proyek JIN utama menunjuk image gateway 20128 (butuh auth) dan tidak dipakai untuk data trading.',
    });
  });

  app.get('/api/ninerouter/feed-audit', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const instrument = normalizeInstrument(req.query.instrument) as NineRouterInstrument;
      const audit = await buildFeedAudit(instrument);
      res.json(audit);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : '9Router feed audit gagal.',
      });
    }
  });

  app.get('/api/ninerouter/ohlc', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const instrument = normalizeInstrument(req.query.instrument) as NineRouterInstrument;
      const rawTf = String(req.query.timeframe || 'M15').toUpperCase() as NineRouterTimeframe;
      const timeframe = NINE_ROUTER_TIMEFRAMES.includes(rawTf) ? rawTf : 'M15';
      const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 300));
      const feed = await getOhlcFeed(instrument, timeframe, limit);
      res.json(feed);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : '9Router OHLC gagal.',
      });
    }
  });

  app.get('/api/ninerouter/decision', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const instrument = normalizeInstrument(req.query.instrument) as NineRouterInstrument;
      const feed = await getDecisionFeed(instrument);
      res.json(feed);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : '9Router decision gagal.',
      });
    }
  });

  app.get('/api/ninerouter/order-flow', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const instrument = normalizeInstrument(req.query.instrument) as NineRouterInstrument;
      const feed = await getOrderFlowFeed(instrument);
      res.json(feed);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : '9Router order flow gagal.',
      });
    }
  });

  app.get('/api/ninerouter/intermarket', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const feed = await getIntermarketFeed();
      res.json(feed);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : '9Router intermarket gagal.',
      });
    }
  });

  // Single market source for the JINI UI/engine: XM MT5 via LocalRouter 20200.
  // Returns 200 with feedValidity.valid=false (never a proxy price) when the
  // broker feed is stale/unavailable, so the client can render WAIT.
  app.get('/api/market/xm', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const instrument =
        String(req.query.instrument || 'XAUUSD').toUpperCase() === 'BTCUSDT'
          ? 'BTCUSDT'
          : 'XAUUSD';
      const rawTf = String(req.query.tf || 'M5').toUpperCase() as Timeframe;
      const tf: Timeframe = TIMEFRAME_PERIOD_SEC[rawTf] ? rawTf : 'M5';
      const payload = await fetchXmMarketPayload(instrument, tf);
      res.json(payload);
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'XM market feed error',
      });
    }
  });

  app.get('/api/market/btc', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const tf = (String(req.query.tf || 'M5').toUpperCase() as Timeframe) || 'M5';
      const source = String(req.query.source || 'BINANCE_SPOT_PERP');
      const payload = await fetchBtcMarketPayload(tf, source);
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'BTC market feed error' });
    }
  });

  app.get('/api/market/gold', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const tf = (String(req.query.tf || 'M5').toUpperCase() as Timeframe) || 'M5';
      const source = String(req.query.source || 'PAXG_PRIMARY');
      const rawOffset = Number(req.query.offset);
      const priceOffset = Number.isFinite(rawOffset) ? rawOffset : 0;
      const payload = await fetchGoldMarketPayload(tf, source, priceOffset);
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Gold market feed error' });
    }
  });

  // Live SSE Tick Stream for smooth incremental chart & price updates
  app.get('/api/stream/tick', (req, res) => {
    const instrument = String(req.query.instrument || 'BTCUSDT').toUpperCase() === 'XAUUSD'
      ? 'XAUUSD'
      : 'BTCUSDT';
    const rawTf = String(req.query.tf || 'M5').toUpperCase() as Timeframe;
    const tf: Timeframe = TIMEFRAME_PERIOD_SEC[rawTf] ? rawTf : 'M5';
    const source = String(req.query.source || '');
    const rawStreamOffset = Number(req.query.offset);
    const goldPriceOffset = Number.isFinite(rawStreamOffset) ? rawStreamOffset : 0;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let closed = false;
    let lastEmitMs = 0;
    let latestBid = 0;
    let latestAsk = 0;
    let latestCandle: Candle | null = null;
    let ws: WebSocket | null = null;

    const sendTick = (update: TickStreamUpdate) => {
      if (closed) return;
      res.write(`event: tick\ndata: ${JSON.stringify(update)}\n\n`);
      lastEmitMs = Date.now();
    };

    if (String(req.query.feed || '').toUpperCase() === 'XM') {
      // XM MT5 tick stream via LocalRouter 20200. No Yahoo/Binance/PAXG branch
      // is used here; when the feed is stale we simply stop emitting ticks so
      // the client feed health degrades to WAIT.
      const feedTf: NineRouterTimeframe =
        tf === 'M1' || tf === 'M5' || tf === 'M15' || tf === 'H1' || tf === 'H4' || tf === 'D1'
          ? tf
          : tf === 'H2'
          ? 'H1'
          : 'M15';

      const pollXmTick = async () => {
        if (closed) return;
        if (Date.now() - lastEmitMs < 900) return;
        try {
          const feed = await getOhlcFeed(instrument, feedTf, 3);
          const check = checkXmFeed(feed);
          if (!check.ok) return;

          const nowSec = Math.floor(Date.now() / 1000);
          const baseCandles = xmFeedToCandles(
            feed,
            TIMEFRAME_PERIOD_SEC[feedTf],
            nowSec
          );
          let activeCandle = baseCandles[baseCandles.length - 1] ?? null;
          if (tf === 'M30' || tf === 'M45' || tf === 'H2') {
            const resampled = resampleCandlesByUtcBucket(
              baseCandles,
              TIMEFRAME_PERIOD_SEC[tf],
              TIMEFRAME_PERIOD_SEC[tf] * 2,
              nowSec
            );
            activeCandle = resampled[resampled.length - 1] ?? activeCandle;
          }

          const tick = feed.tick;
          if (!tick) return;
          sendTick({
            instrument,
            timeframe: tf,
            spotPrice: tick.bid,
            bidPrice: tick.bid,
            askPrice: tick.ask,
            spread: Number(Math.max(0.01, tick.spread ?? tick.ask - tick.bid).toFixed(2)),
            activeCandle,
            marketStatus: 'OPEN',
            lastMarketTimeIso: tick.timestampIso ?? new Date().toISOString(),
            fetchedAtIso: new Date().toISOString(),
          });
        } catch {
          // Keep the stream alive; the client shows WAIT if ticks stop.
        }
      };

      void pollXmTick();
      const xmTimer = setInterval(pollXmTick, 1500);
      req.on('close', () => {
        closed = true;
        clearInterval(xmTimer);
      });
    } else if (instrument === 'BTCUSDT') {
      const bnInterval = BINANCE_INTERVAL_MAP[tf] || '5m';
      const periodSec = TIMEFRAME_PERIOD_SEC[tf];
      const binanceSpotBase = 'https://data-api.binance.vision';
      const subBars15m = new Map<number, Candle>();

      const recomputeM45FromSubBars = (nowSec: number): Candle | null => {
        if (subBars15m.size > 12) {
          const keys = Array.from(subBars15m.keys()).sort((a, b) => a - b);
          for (const oldKey of keys.slice(0, keys.length - 12)) {
            subBars15m.delete(oldKey);
          }
        }
        const resampled = resampleCandlesByUtcBucket(
          Array.from(subBars15m.values()),
          2700,
          3600,
          nowSec
        );
        return resampled[resampled.length - 1] ?? null;
      };

      // Connect real Binance Spot WebSocket for low-latency bookTicker & kline ticks
      try {
        if (typeof globalThis.WebSocket === 'function') {
          const wsUrl = `wss://data-stream.binance.vision/stream?streams=btcusdt@bookTicker/btcusdt@kline_${bnInterval}`;
          ws = new globalThis.WebSocket(wsUrl);
          ws.onmessage = (evt) => {
            if (closed) return;
            try {
              const msg = JSON.parse(String(evt.data));
              const stream = String(msg.stream || '');
              const d = msg.data;
              if (!d) return;

              if (stream.includes('bookTicker')) {
                latestBid = Number(d.b);
                latestAsk = Number(d.a);
                if (latestCandle && latestBid > 0) {
                  latestCandle = {
                    ...latestCandle,
                    close: latestBid,
                    high: Math.max(latestCandle.high, latestBid),
                    low: Math.min(latestCandle.low, latestBid),
                  };
                }
              } else if (stream.includes('kline') && d.k) {
                const k = d.k;
                const kTimeSec = Math.floor(Number(k.t) / 1000);
                const nowSec = Math.floor(Date.now() / 1000);
                const bucketTime = Math.floor(kTimeSec / periodSec) * periodSec;
                const vol = Number(k.v);
                const buyVol = Number(k.V);
                const sellVol = Math.max(0, vol - buyVol);
                const rawBar: Candle = {
                  time: kTimeSec,
                  open: Number(k.o),
                  high: Number(k.h),
                  low: Number(k.l),
                  close: Number(k.c),
                  volume: vol,
                  takerBuyVolume: buyVol,
                  takerSellVolume: sellVol,
                  delta: buyVol - sellVol,
                  isClosed: Boolean(k.x),
                };

                if (tf === 'M45') {
                  subBars15m.set(kTimeSec, rawBar);
                  latestCandle = recomputeM45FromSubBars(nowSec) ?? {
                    ...rawBar,
                    time: bucketTime,
                    isClosed: nowSec >= bucketTime + periodSec,
                  };
                } else {
                  latestCandle = {
                    ...rawBar,
                    time: bucketTime,
                    isClosed: Boolean(k.x) || nowSec >= bucketTime + periodSec,
                  };
                }
              }

              const nowMs = Date.now();
              if (nowMs - lastEmitMs >= 550 && (latestBid > 0 || latestCandle)) {
                const spot = latestBid || latestCandle?.close || 0;
                const bid = latestBid || spot;
                const ask = latestAsk || Number((spot + 0.1).toFixed(2));
                sendTick({
                  instrument: 'BTCUSDT',
                  timeframe: tf,
                  spotPrice: spot,
                  bidPrice: bid,
                  askPrice: ask,
                  spread: Number(Math.max(0.01, ask - bid).toFixed(2)),
                  activeCandle: latestCandle,
                  marketStatus: 'OPEN',
                  lastMarketTimeIso: new Date().toISOString(),
                  fetchedAtIso: new Date().toISOString(),
                });
              }
            } catch {
              // Ignore malformed frames
            }
          };
          ws.onerror = () => {
            // Polling fallback below stays active
          };
        }
      } catch {
        // Fallback REST ticker below handles stream
      }

      // Fast 1.5s REST tick & forming-bar poll (guarantees immediate initial tick + seamless WS backup)
      const pollBtcTick = async () => {
        if (closed) return;
        if (Date.now() - lastEmitMs < 1100) return;
        try {
          const klineLimit = tf === 'M45' ? 6 : 4;
          const [ticker, klines] = await Promise.all([
            fetchJsonWithTimeout(`${binanceSpotBase}/api/v3/ticker/bookTicker?symbol=BTCUSDT`, 3500),
            fetchJsonWithTimeout(
              `${binanceSpotBase}/api/v3/klines?symbol=BTCUSDT&interval=${bnInterval}&limit=${klineLimit}`,
              3500
            ),
          ]);
          const nowSec = Math.floor(Date.now() / 1000);
          const bid = Number(ticker?.bidPrice || 0);
          const ask = Number(ticker?.askPrice || 0);
          const rawMapped = Array.isArray(klines) ? mapBinanceKlines(klines) : [];
          let bar: Candle | null = null;
          if (tf === 'M45' && rawMapped.length > 0) {
            for (const c of rawMapped) {
              subBars15m.set(c.time, c);
            }
            bar = recomputeM45FromSubBars(nowSec);
          } else if (rawMapped.length > 0) {
            const aligned = resampleCandlesByUtcBucket(rawMapped, periodSec, periodSec, nowSec);
            bar = aligned[aligned.length - 1] ?? null;
          }
          const spot = bid || bar?.close || 0;
          if (spot > 0) {
            latestBid = bid || spot;
            latestAsk = ask || Number((spot + 0.1).toFixed(2));
            latestCandle = bar;
            sendTick({
              instrument: 'BTCUSDT',
              timeframe: tf,
              spotPrice: spot,
              bidPrice: latestBid,
              askPrice: latestAsk,
              spread: Number(Math.max(0.01, latestAsk - latestBid).toFixed(2)),
              activeCandle: bar,
              marketStatus: 'OPEN',
              lastMarketTimeIso: new Date((bar?.time ?? nowSec) * 1000).toISOString(),
              fetchedAtIso: new Date().toISOString(),
            });
          }
        } catch {
          // Keep stream alive; client detects stale if prolonged
        }
      };

      void pollBtcTick();
      const btcTimer = setInterval(pollBtcTick, 1500);
      req.on('close', () => {
        closed = true;
        clearInterval(btcTimer);
        try {
          ws?.close();
        } catch {}
      });
    } else if (source === 'PAXG_PRIMARY') {
      // Gold primary (PAXG proxy): Binance WebSocket + REST poll, same pipeline as BTC.
      const symbol = 'PAXGUSDT';
      const bnInterval = BINANCE_INTERVAL_MAP[tf] || '5m';
      const periodSec = TIMEFRAME_PERIOD_SEC[tf];
      const binanceSpotBase = 'https://data-api.binance.vision';
      const subBars15m = new Map<number, Candle>();

      const recomputeM45FromSubBars = (nowSec: number): Candle | null => {
        if (subBars15m.size > 12) {
          const keys = Array.from(subBars15m.keys()).sort((a, b) => a - b);
          for (const oldKey of keys.slice(0, keys.length - 12)) {
            subBars15m.delete(oldKey);
          }
        }
        const resampled = resampleCandlesByUtcBucket(
          Array.from(subBars15m.values()),
          2700,
          3600,
          nowSec
        );
        return resampled[resampled.length - 1] ?? null;
      };

      try {
        if (typeof globalThis.WebSocket === 'function') {
          const wsUrl = `wss://data-stream.binance.vision/stream?streams=paxgusdt@bookTicker/paxgusdt@kline_${bnInterval}`;
          ws = new globalThis.WebSocket(wsUrl);
          ws.onmessage = (evt) => {
            if (closed) return;
            try {
              const msg = JSON.parse(String(evt.data));
              const stream = String(msg.stream || '');
              const d = msg.data;
              if (!d) return;

              if (stream.includes('bookTicker')) {
                latestBid = Number(d.b);
                latestAsk = Number(d.a);
                if (latestCandle && latestBid > 0) {
                  latestCandle = {
                    ...latestCandle,
                    close: latestBid,
                    high: Math.max(latestCandle.high, latestBid),
                    low: Math.min(latestCandle.low, latestBid),
                  };
                }
              } else if (stream.includes('kline') && d.k) {
                const k = d.k;
                const kTimeSec = Math.floor(Number(k.t) / 1000);
                const nowSec = Math.floor(Date.now() / 1000);
                const bucketTime = Math.floor(kTimeSec / periodSec) * periodSec;
                const vol = Number(k.v);
                const buyVol = Number(k.V);
                const sellVol = Math.max(0, vol - buyVol);
                const rawBar: Candle = {
                  time: kTimeSec,
                  open: Number(k.o),
                  high: Number(k.h),
                  low: Number(k.l),
                  close: Number(k.c),
                  volume: vol,
                  takerBuyVolume: buyVol,
                  takerSellVolume: sellVol,
                  delta: buyVol - sellVol,
                  isClosed: Boolean(k.x),
                };

                if (tf === 'M45') {
                  subBars15m.set(kTimeSec, rawBar);
                  latestCandle = recomputeM45FromSubBars(nowSec) ?? {
                    ...rawBar,
                    time: bucketTime,
                    isClosed: nowSec >= bucketTime + periodSec,
                  };
                } else {
                  latestCandle = {
                    ...rawBar,
                    time: bucketTime,
                    isClosed: Boolean(k.x) || nowSec >= bucketTime + periodSec,
                  };
                }
              }

              const nowMs = Date.now();
              if (nowMs - lastEmitMs >= 550 && (latestBid > 0 || latestCandle)) {
                const spot = latestBid || latestCandle?.close || 0;
                const bid = latestBid || spot;
                const ask = latestAsk || Number((spot + 0.2).toFixed(2));
                sendTick({
                  instrument: 'XAUUSD',
                  timeframe: tf,
                  spotPrice: shiftPriceValue(spot, goldPriceOffset),
                  bidPrice: shiftPriceValue(bid, goldPriceOffset),
                  askPrice: shiftPriceValue(ask, goldPriceOffset),
                  spread: Number(Math.max(0.01, ask - bid).toFixed(2)),
                  activeCandle: latestCandle
                    ? shiftCandleByOffset(latestCandle, goldPriceOffset)
                    : null,
                  marketStatus: 'OPEN',
                  lastMarketTimeIso: new Date().toISOString(),
                  fetchedAtIso: new Date().toISOString(),
                });
              }
            } catch {
              // Ignore malformed frames
            }
          };
        }
      } catch {
        // REST poll below keeps the stream alive
      }

      const pollPaxgTick = async () => {
        if (closed) return;
        if (Date.now() - lastEmitMs < 1100) return;
        try {
          const klineLimit = tf === 'M45' ? 6 : 4;
          const [ticker, klines] = await Promise.all([
            fetchJsonWithTimeout(
              `${binanceSpotBase}/api/v3/ticker/bookTicker?symbol=${symbol}`,
              3500
            ),
            fetchJsonWithTimeout(
              `${binanceSpotBase}/api/v3/klines?symbol=${symbol}&interval=${bnInterval}&limit=${klineLimit}`,
              3500
            ),
          ]);
          const nowSec = Math.floor(Date.now() / 1000);
          const bid = Number(ticker?.bidPrice || 0);
          const ask = Number(ticker?.askPrice || 0);
          const rawMapped = Array.isArray(klines) ? mapBinanceKlines(klines) : [];
          let bar: Candle | null = null;
          if (tf === 'M45' && rawMapped.length > 0) {
            for (const c of rawMapped) {
              subBars15m.set(c.time, c);
            }
            bar = recomputeM45FromSubBars(nowSec);
          } else if (rawMapped.length > 0) {
            const aligned = resampleCandlesByUtcBucket(rawMapped, periodSec, periodSec, nowSec);
            bar = aligned[aligned.length - 1] ?? null;
          }
          const spot = bid || bar?.close || 0;
          if (spot > 0) {
            latestBid = bid || spot;
            latestAsk = ask || Number((spot + 0.2).toFixed(2));
            latestCandle = bar;
            sendTick({
              instrument: 'XAUUSD',
              timeframe: tf,
              spotPrice: shiftPriceValue(spot, goldPriceOffset),
              bidPrice: shiftPriceValue(latestBid, goldPriceOffset),
              askPrice: shiftPriceValue(latestAsk, goldPriceOffset),
              spread: Number(Math.max(0.01, latestAsk - latestBid).toFixed(2)),
              activeCandle: bar ? shiftCandleByOffset(bar, goldPriceOffset) : null,
              marketStatus: 'OPEN',
              lastMarketTimeIso: new Date((bar?.time ?? nowSec) * 1000).toISOString(),
              fetchedAtIso: new Date().toISOString(),
            });
          }
        } catch {
          // Keep stream alive
        }
      };

      void pollPaxgTick();
      const paxgTimer = setInterval(pollPaxgTick, 1500);
      req.on('close', () => {
        closed = true;
        clearInterval(paxgTimer);
        try {
          ws?.close();
        } catch {}
      });
    } else {
      // XAUUSD tick stream: MT5 Push Relay (when active) + Yahoo Finance 1m/5m quote check
      const goldSym = source === 'MT5_PRIMARY' ? 'XAUUSD=X' : 'GC=F';
      const pollGoldTick = async () => {
        if (closed) return;
        const nowSec = Math.floor(Date.now() / 1000);
        const mt5Relay = mt5RelayCache.get('XAUUSD');
        const mt5AgeSec = mt5Relay
          ? (Date.now() - new Date(mt5Relay.receivedAtIso).getTime()) / 1000
          : Infinity;

        if (mt5Relay && mt5AgeSec < getStaleThresholdSec()) {
          // Send the live quote only. Do NOT synthesize an active candle from the
          // tick (that would fabricate volume/aggressor data). The client patches
          // the latest bar price from spotPrice instead.
          sendTick({
            instrument: 'XAUUSD',
            timeframe: tf,
            spotPrice: mt5Relay.bid,
            bidPrice: mt5Relay.bid,
            askPrice: mt5Relay.ask,
            spread: Number(Math.max(0.05, mt5Relay.ask - mt5Relay.bid).toFixed(2)),
            activeCandle: null,
            marketStatus: 'OPEN',
            lastMarketTimeIso: mt5Relay.serverTimeIso ?? mt5Relay.receivedAtIso,
            fetchedAtIso: new Date().toISOString(),
          });
          return;
        }

        try {
          const goldSseCfg: Record<Timeframe, { interval: string; range: string }> = {
            M1: { interval: '1m', range: '1d' },
            M5: { interval: '5m', range: '1d' },
            M15: { interval: '15m', range: '5d' },
            M30: { interval: '30m', range: '5d' },
            M45: { interval: '15m', range: '5d' },
            H1: { interval: '60m', range: '5d' },
            H2: { interval: '60m', range: '5d' },
            H4: { interval: '60m', range: '5d' },
            D1: { interval: '1d', range: '1mo' },
          };
          const cfg = goldSseCfg[tf];
          const ySeries = await fetchYahooSeries(goldSym, cfg.interval, cfg.range);
          const rawLast = ySeries.candles[ySeries.candles.length - 1] ?? null;
          const mktSec = rawLast?.time ?? ySeries.marketTimeSec ?? nowSec;
          const rp = ySeries.regularPeriod;
          const outside = rp ? nowSec < rp.start || nowSec > rp.end : false;
          const mktStatus: 'OPEN' | 'CLOSED' =
            nowSec - mktSec > 2700 || outside ? 'CLOSED' : 'OPEN';
          const spot = ySeries.price || rawLast?.close || 0;
          const periodSec = TIMEFRAME_PERIOD_SEC[tf];
          const bucketed = resampleCandlesByUtcBucket(ySeries.candles, periodSec, 7200, nowSec);
          const activeBar = bucketed[bucketed.length - 1] ?? null;
          if (spot > 0) {
            sendTick({
              instrument: 'XAUUSD',
              timeframe: tf,
              spotPrice: spot,
              bidPrice: spot,
              askPrice: Number((spot + 0.54).toFixed(2)),
              spread: 0.54,
              activeCandle: mktStatus === 'OPEN' ? activeBar : null,
              marketStatus: mktStatus,
              lastMarketTimeIso: new Date(mktSec * 1000).toISOString(),
              fetchedAtIso: new Date().toISOString(),
            });
          }
        } catch {
          // Ignore transient Yahoo failure
        }
      };

      void pollGoldTick();
      const goldTimer = setInterval(pollGoldTick, 3000);
      req.on('close', () => {
        closed = true;
        clearInterval(goldTimer);
      });
    }
  });

  // XM MT5 Bridge — validated relay endpoint.
  // Accepts tick + OHLC (M1..D1) + optional DOM, normalizes broker time to UTC,
  // deduplicates candles, and persists them for historical audit.
  app.post('/api/bridge/mt5-push', (req, res) => {
    if (!bridgeTokenOk(req.header('x-jini-bridge-token'))) {
      res.status(401).json({ ok: false, error: 'Token bridge tidak valid.' });
      return;
    }

    const result = validatePushPayload(req.body ?? {});
    if (!result.ok || !result.value) {
      res.status(400).json({ ok: false, errors: result.errors, warnings: result.warnings });
      return;
    }

    const push = result.value;
    try {
      const upsert = upsertMt5Candles(push);

      if (push.tick) {
        mt5RelayCache.set(push.instrument, {
          instrument: push.instrument,
          receivedAtIso: new Date().toISOString(),
          serverTimeIso: new Date(push.serverTimeUtcSec * 1000).toISOString(),
          symbol: push.sourceSymbol,
          sourceName: push.sourceName,
          bid: push.tick.bid,
          ask: push.tick.ask,
          spread: push.tick.spread,
          tickVolume: null,
          depth: push.depth,
        });
      } else if (push.depth) {
        const existing = mt5RelayCache.get(push.instrument);
        if (existing) mt5RelayCache.set(push.instrument, { ...existing, depth: push.depth });
      }

      recordMt5Heartbeat(push, null);
      res.json({
        ok: true,
        instrument: push.instrument,
        acceptedCandles: upsert.accepted,
        rejectedCandles: upsert.rejected,
        warnings: push.warnings,
      });
    } catch (err) {
      recordMt5Heartbeat(push, err instanceof Error ? err.message : 'persist error');
      res.status(500).json({
        ok: false,
        error: 'Gagal menyimpan payload MT5 ke database.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/bridge/mt5/status', (req, res) => {
    try {
      const instrument = resolveBridgeInstrument(req.query.instrument);
      res.json({ ok: true, ...getMt5StatusSummary(instrument) });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'Gagal membaca status bridge MT5.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // Phase 5 gate: only after the validation suite passes may XM become primary.
  app.post('/api/bridge/mt5/validate', (req, res) => {
    if (!bridgeTokenOk(req.header('x-jini-bridge-token'))) {
      res.status(401).json({ ok: false, error: 'Token bridge tidak valid.' });
      return;
    }
    const instrument = resolveBridgeInstrument(req.body?.instrument);
    const passed = req.body?.passed === true;
    const note = req.body?.note ? String(req.body.note) : null;
    try {
      setMt5Validation(instrument, passed, note);
      res.json({ ok: true, ...getMt5StatusSummary(instrument) });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'Gagal memperbarui status validasi MT5.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.delete('/api/bridge/mt5-push', (req, res) => {
    if (!bridgeTokenOk(req.header('x-jini-bridge-token'))) {
      res.status(401).json({ ok: false, error: 'Token bridge tidak valid.' });
      return;
    }
    const instrument = resolveBridgeInstrument(req.query.instrument);
    mt5RelayCache.delete(instrument);
    res.json({ ok: true, cleared: instrument });
  });

  // ---------------------------------------------------------------------------
  // Stage C1 — XM MT5 Account & Position Reader (READ-ONLY).
  //
  // The EA pushes a full account/position snapshot here. The backend validates
  // it, rejects non-Demo/real or mismatched accounts, persists the latest
  // snapshot, and exposes it to the UI. There is NO OrderSend, NO SL/TP
  // modification and NO partial close in this section.
  // ---------------------------------------------------------------------------
  const readAccountQuery = (query: Record<string, unknown>): {
    account: number | null;
    server: string | null;
  } => {
    const rawAccount = query.account ?? query.login ?? query.accountNumber;
    const n = Number(rawAccount);
    const account = Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
    const rawServer = String(query.server ?? '').trim();
    return { account, server: rawServer || null };
  };

  const resolveSnapshotForQuery = (query: Record<string, unknown>) => {
    const { account, server } = readAccountQuery(query);
    if (account !== null && server) {
      return { snapshot: getAccountSnapshot(account, server), query: { account, server } };
    }
    return { snapshot: getLatestAccountSnapshot(), query: { account, server } };
  };

  // C1 supports two read-only sources. `auto` (default) prefers the live
  // LocalRouter feed and falls back to SQLite when the router is unreachable.
  type AccountSource = 'auto' | 'bridge' | 'localrouter';
  const resolveAccountSource = (): AccountSource => {
    const raw = String(process.env.JINI_ACCOUNT_SOURCE ?? 'auto').trim().toLowerCase();
    if (raw === 'bridge' || raw === 'sqlite') return 'bridge';
    if (raw === 'localrouter' || raw === 'local_router' || raw === 'router') {
      return 'localrouter';
    }
    return 'auto';
  };

  const resolveAnySnapshot = async (query: Record<string, unknown>) => {
    const source = resolveAccountSource();
    const identity = readAccountQuery(query);
    const local = resolveSnapshotForQuery(query);
    if (source === 'bridge') return { ...local, origin: 'BRIDGE' as const };

    try {
      const snapshot = await fetchLocalRouterSnapshot({ timeoutMs: 2500 });
      if (snapshot) {
        const matches =
          (identity.account === null || identity.account === snapshot.account.login) &&
          (identity.server === null ||
            identity.server.toLowerCase() === snapshot.account.server.toLowerCase());
        if (matches) {
          return { snapshot, query: identity, origin: 'LOCAL_ROUTER' as const };
        }
      }
    } catch {
      // Router offline/invalid → fall through to SQLite unless pinned.
    }

    if (source === 'localrouter') {
      return { snapshot: null, query: identity, origin: 'LOCAL_ROUTER' as const };
    }
    return { ...local, origin: 'BRIDGE' as const };
  };

  app.post('/api/bridge/mt5-account', (req, res) => {
    if (!bridgeTokenOk(req.header('x-jini-bridge-token'))) {
      res.status(401).json({ ok: false, error: 'Token bridge tidak valid.' });
      return;
    }
    const result = validateAccountPush(req.body ?? {});
    if (!result.ok || !result.value) {
      const status =
        result.blockedReason === 'REAL_ACCOUNT_BLOCKED'
          ? 422
          : result.blockedReason === 'ACCOUNT_MISMATCH'
          ? 409
          : 400;
      res.status(status).json({
        ok: false,
        accepted: false,
        status: result.blockedReason ?? 'INVALID_PAYLOAD',
        errors: result.errors,
        warnings: result.warnings,
        readOnly: true,
      });
      return;
    }

    try {
      const capturedAtIso = new Date().toISOString();
      saveAccountSnapshot(result.value, capturedAtIso);
      const stored = getAccountSnapshot(
        result.value.account.login,
        result.value.account.server
      );
      res.json({
        ok: true,
        accepted: true,
        readOnly: true,
        capturedAtIso,
        accountLogin: result.value.account.login,
        accountServer: result.value.account.server,
        positionCount: result.value.positions.length,
        warnings: result.value.warnings,
        snapshot: stored ? buildAccountSnapshotRead(stored) : null,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'Gagal menyimpan snapshot account/positions MT5.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/xm/account', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const resolved = await resolveAnySnapshot(req.query as Record<string, unknown>);
      res.setHeader('X-JINI-Account-Source', resolved.origin);
      const expectedAccount =
        resolved.query.account ?? getExpectedAccount();
      const expectedServer = resolved.query.server ?? getExpectedServer();
      if (!resolved.snapshot && (expectedAccount !== null || expectedServer !== null)) {
        res.status(404).json(
          buildUnavailableSnapshotRead(
            'Belum ada snapshot account XM MT5 untuk akun/server yang diminta.'
          )
        );
        return;
      }
      res.json(
        buildAccountRead(resolved.snapshot, { expectedAccount, expectedServer })
      );
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'Gagal membaca account XM MT5.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/xm/positions', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const resolved = await resolveAnySnapshot(req.query as Record<string, unknown>);
      res.setHeader('X-JINI-Account-Source', resolved.origin);
      const expectedAccount = resolved.query.account ?? getExpectedAccount();
      const expectedServer = resolved.query.server ?? getExpectedServer();
      if (!resolved.snapshot && (expectedAccount !== null || expectedServer !== null)) {
        res.status(404).json(
          buildUnavailableSnapshotRead(
            'Belum ada snapshot posisi XM MT5 untuk akun/server yang diminta.'
          )
        );
        return;
      }
      res.json(
        buildPositionsRead(resolved.snapshot, { expectedAccount, expectedServer })
      );
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'Gagal membaca posisi XM MT5.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/xm/account-snapshot', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const resolved = await resolveAnySnapshot(req.query as Record<string, unknown>);
      res.setHeader('X-JINI-Account-Source', resolved.origin);
      const expectedAccount = resolved.query.account ?? getExpectedAccount();
      const expectedServer = resolved.query.server ?? getExpectedServer();
      if (!resolved.snapshot && (expectedAccount !== null || expectedServer !== null)) {
        res.status(404).json(
          buildUnavailableSnapshotRead(
            'Belum ada snapshot account/positions XM MT5 untuk akun/server yang diminta.'
          )
        );
        return;
      }
      res.json(
        buildAccountSnapshotRead(resolved.snapshot, { expectedAccount, expectedServer })
      );
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'Gagal membaca snapshot account/positions XM MT5.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // ---------------------------------------------------------------------------
  // Startup Execution Guard + Stage C2 demo execution (opt-in, demo-only).
  //
  // Execution requires JINI_EXECUTION_ENABLED=true. Signals additionally need
  // JINI_AUTO_EXECUTE=true. There is no close/modify endpoint here.
  // ---------------------------------------------------------------------------
  const executionFlags = () => {
    const config = getExecutionConfigView();
    return {
      config,
      flags: {
        executionEnabled: config.enabled,
        orderSendingEnabled: config.enabled && !config.dryRun,
      },
    };
  };

  app.get('/api/execution/config', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const { config } = executionFlags();
      res.json({ ok: true, ...config, emergencyStop: getEmergencyStopState() });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'Gagal membaca konfigurasi eksekusi.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/execution/session', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const { flags } = executionFlags();
      res.json(getExecutionGuardStatus(new Date(), flags));
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'Gagal membaca execution session.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/execution/session/start', (_req, res) => {
    try {
      const session = startExecutionSession();
      const { flags } = executionFlags();
      res.json({ ...getExecutionGuardStatus(new Date(), flags), session });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'Gagal memulai execution session baru.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // ---------------------------------------------------------------------------
  // EMERGENCY STOP — latched from the JINI UI.
  //
  // Activating it: blocks all new signal/manual orders and cancels signal
  // reservations that have not yet been sent to the bridge. It NEVER closes or
  // modifies positions that are already open.
  // ---------------------------------------------------------------------------
  app.get('/api/execution/emergency-stop', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      res.json({ ok: true, emergencyStop: getEmergencyStopState() });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'Gagal membaca status EMERGENCY STOP.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/execution/emergency-stop', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : null;
      const result = activateEmergencyStop(reason);
      const { flags } = executionFlags();
      res.json({
        ok: true,
        ...result,
        sessionStatus: getExecutionGuardStatus(new Date(), flags),
        note: 'Order baru dihentikan, antrean belum dieksekusi dibatalkan, posisi terbuka TIDAK ditutup.',
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'Gagal mengaktifkan EMERGENCY STOP.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/execution/emergency-stop/clear', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const emergencyStop = clearEmergencyStop();
      const { flags } = executionFlags();
      res.json({
        ok: true,
        emergencyStop,
        sessionStatus: getExecutionGuardStatus(new Date(), flags),
        note: 'EMERGENCY STOP dilepas. Eksekusi otomatis kembali mengikuti flag .env.',
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'Gagal melepas EMERGENCY STOP.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // Manual proof/test order (still demo-only + enabled + live feed).
  app.post('/api/execution/order', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const result = await executeManual((req.body ?? {}) as Record<string, unknown>);
      if (result.outcome === 'DISABLED') {
        res.status(409).json(result);
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        outcome: 'ORDER_ERROR',
        reason: 'Gagal memproses order eksekusi.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // Signal-driven demo entry (frontend posts new SMC signals).
  app.post('/api/execution/signal', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const result = await executeSignal((req.body ?? {}) as Record<string, unknown>);
      if (result.outcome === 'DISABLED') {
        res.status(409).json(result);
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({
        ok: false,
        outcome: 'ORDER_ERROR',
        reason: 'Gagal memproses sinyal eksekusi.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/execution/orders', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const limit = Number(req.query.limit ?? 20);
      res.json({ ok: true, orders: getRecentExecutionOrders(Number.isFinite(limit) ? limit : 20) });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'Gagal membaca daftar execution order.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/execution/order', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const orderId = String(req.query.orderId ?? '').trim();
      if (!orderId) {
        res.status(400).json({ ok: false, error: 'orderId wajib diisi.' });
        return;
      }
      const order = getExecutionOrderById(orderId);
      if (!order) {
        res.status(404).json({ ok: false, error: 'Order tidak ditemukan.' });
        return;
      }
      res.json({ ok: true, order });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: 'Gagal membaca execution order.',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`UltimateAI JINI Terminal running at http://0.0.0.0:${PORT}`);
  });
}

startServer();
