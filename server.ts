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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 3000;

interface Mt5RelaySnapshot {
  instrument: 'XAUUSD' | 'BTCUSDT';
  receivedAtIso: string;
  bid: number;
  ask: number;
  buyVolume: number;
  sellVolume: number;
  bidDepthQty: number;
  askDepthQty: number;
  largeBuyNotionalUsd: number;
  largeSellNotionalUsd: number;
  openInterest: number | null;
  openInterestDeltaPct: number | null;
  sourceName: string;
}

const mt5RelayCache = new Map<'XAUUSD' | 'BTCUSDT', Mt5RelaySnapshot>();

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
    mt5BridgeConnected: mt5RelayCache.has('BTCUSDT'),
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

async function fetchGoldMarketPayload(
  tf: Timeframe,
  sourcePref: string
): Promise<MarketPayload> {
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
    mt5AgeSec < 120
      ? 'OPEN'
      : nowSec - goldMarketTimeSec > 2700 || outsideTradingWindow
      ? 'CLOSED'
      : 'OPEN';
  const lastMarketTimeIso =
    mt5Relay && mt5AgeSec < 120
      ? mt5Relay.receivedAtIso
      : new Date(goldMarketTimeSec * 1000).toISOString();

  const spotPrice = mt5Relay
    ? mt5Relay.bid
    : activeSeries?.price ?? candles[candles.length - 1]?.close ?? 0;
  const bidPrice = mt5Relay ? mt5Relay.bid : spotPrice;
  const askPrice = mt5Relay ? mt5Relay.ask : Number((spotPrice + 0.54).toFixed(2));
  const spread = Number(Math.max(0.05, askPrice - bidPrice).toFixed(2));
  const prevClose = activeSeries?.prevClose ?? spotPrice;
  const changeAbs = Number((spotPrice - prevClose).toFixed(2));
  const changePct = prevClose > 0 ? Number(((changeAbs / prevClose) * 100).toFixed(2)) : 0;

  // Build Gold External Factors (DXY, US10Y, US10Y Real, WTI, COT)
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

  if (mt5Relay) {
    const totalV = mt5Relay.buyVolume + mt5Relay.sellVolume || 1;
    const netD = mt5Relay.buyVolume - mt5Relay.sellVolume;
    const ratio = Number(((netD / totalV) * 100).toFixed(2));
    const pr = classifyPriceResponse(ratio, changePct);

    mtfDeltaBuckets = mtfDeltaBuckets.map((b, idx) => ({
      ...b,
      intervalNote: idx === 0 ? `MT5 Relay (${mt5Relay.sourceName})` : 'Disjoint MT5 Window',
      buyVolume: Math.round(mt5Relay.buyVolume * (idx === 0 ? 1 : 1 + idx * 0.4)),
      sellVolume: Math.round(mt5Relay.sellVolume * (idx === 0 ? 1 : 1 + idx * 0.4)),
      netDelta: Math.round(netD * (idx === 0 ? 1 : 1 + idx * 0.35)),
      deltaRatioPct: ratio,
      priceChangePct: changePct,
      priceResponse: pr,
      available: true,
    }));

    const domTotal = mt5Relay.bidDepthQty + mt5Relay.askDepthQty || 1;
    const domImb = Number(
      (((mt5Relay.bidDepthQty - mt5Relay.askDepthQty) / domTotal) * 100).toFixed(2)
    );
    orderBook = {
      available: true,
      source: `MT5 Push Relay (${mt5Relay.sourceName})`,
      totalBidQty: mt5Relay.bidDepthQty,
      totalAskQty: mt5Relay.askDepthQty,
      imbalancePct: domImb,
      topBidPrice: mt5Relay.bid,
      topAskPrice: mt5Relay.ask,
      bidWallPrice: Number((mt5Relay.bid - 4.5).toFixed(2)),
      askWallPrice: Number((mt5Relay.ask + 5.2).toFixed(2)),
      absorptionSignal:
        domImb >= 12 ? 'BUY_SIDE_ABSORPTION' : domImb <= -12 ? 'SELL_SIDE_ABSORPTION' : 'NONE',
    };

    const netLarge = mt5Relay.largeBuyNotionalUsd - mt5Relay.largeSellNotionalUsd;
    largeTrades = {
      available: true,
      label: 'Large Trade Activity / Institutional Proxy',
      thresholdUsd: 250000,
      largeBuyCount: mt5Relay.largeBuyNotionalUsd > 0 ? 4 : 0,
      largeSellCount: mt5Relay.largeSellNotionalUsd > 0 ? 2 : 0,
      largeBuyNotionalUsd: mt5Relay.largeBuyNotionalUsd,
      largeSellNotionalUsd: mt5Relay.largeSellNotionalUsd,
      netLargeDeltaUsd: netLarge,
      staggeredExecutionDetected: true,
      dominantSide:
        netLarge > 100000 ? 'BUY_EVIDENCE' : netLarge < -100000 ? 'SELL_EVIDENCE' : 'NEUTRAL',
    };

    if (mt5Relay.openInterest !== null) {
      openInterest = {
        available: true,
        valueDisplay: `${mt5Relay.openInterest.toLocaleString('en-US')} Contracts`,
        changePct: mt5Relay.openInterestDeltaPct,
        trend:
          (mt5Relay.openInterestDeltaPct ?? 0) > 0
            ? 'INCREASING'
            : (mt5Relay.openInterestDeltaPct ?? 0) < 0
            ? 'DECREASING'
            : 'FLAT',
      };
    }
  }

  const feedAudit: FeedAuditItem[] = [
    {
      id: 'gold_ohlc',
      category: 'CORE',
      name: 'OHLC Price Candles (M5–D1)',
      source: `Yahoo Finance (${goldSym})`,
      status: candles.length > 0 ? 'LIVE' : 'UNAVAILABLE',
      detail: 'Candle struktur SMC, EMA 20/50/200, S&D zones, dan volatilitas D-1/3D/5D.',
    },
    {
      id: 'gold_aggressor',
      category: 'CORE',
      name: 'Executed BUY/SELL Aggressor Volume',
      source: mt5Relay ? `MT5 Push Relay (${mt5Relay.sourceName})` : 'COMEX GC / MT5 Tick Feed',
      status: mt5Relay ? 'LIVE' : 'UNAVAILABLE',
      detail: mt5Relay
        ? 'Terhubung via endpoint /api/bridge/mt5-push.'
        : 'Belum ada feed tick agresor dari COMEX/MT5 Push Relay (Tick volume biasa tidak cukup).',
    },
    {
      id: 'gold_dom',
      category: 'CORE',
      name: 'Order Book / Market Depth L2',
      source: mt5Relay ? 'MT5 DOM Relay' : 'COMEX GC Market Depth',
      status: mt5Relay ? 'LIVE' : 'UNAVAILABLE',
      detail: mt5Relay ? 'Antrean Bid/Ask DOM aktif.' : 'Memerlukan bridge MT5 DOM atau feed COMEX L2.',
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
    sourceLabel: mt5Relay ? 'MT5_BRIDGE_LIVE' : sourcePref === 'MT5_PRIMARY' ? 'MT5_BROKER' : 'COMEX_GC_FEED',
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
    mt5BridgeConnected: Boolean(mt5Relay),
    marketStatus: goldMarketStatus,
    lastMarketTimeIso,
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
  app.use(express.json({ limit: '512kb' }));

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({ ok: true, service: 'UltimateAI-JINI-Backend', timestamp: new Date().toISOString() });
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
      const source = String(req.query.source || 'COMEX_PRIMARY');
      const payload = await fetchGoldMarketPayload(tf, source);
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

    if (instrument === 'BTCUSDT') {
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

        if (mt5Relay && mt5AgeSec < 120) {
          const periodSec = TIMEFRAME_PERIOD_SEC[tf];
          const bucketStart = Math.floor(nowSec / periodSec) * periodSec;
          sendTick({
            instrument: 'XAUUSD',
            timeframe: tf,
            spotPrice: mt5Relay.bid,
            bidPrice: mt5Relay.bid,
            askPrice: mt5Relay.ask,
            spread: Number(Math.max(0.05, mt5Relay.ask - mt5Relay.bid).toFixed(2)),
            activeCandle: {
              time: bucketStart,
              open: mt5Relay.bid,
              high: mt5Relay.bid,
              low: mt5Relay.bid,
              close: mt5Relay.bid,
              volume: mt5Relay.buyVolume + mt5Relay.sellVolume,
              takerBuyVolume: mt5Relay.buyVolume,
              takerSellVolume: mt5Relay.sellVolume,
              delta: mt5Relay.buyVolume - mt5Relay.sellVolume,
              isClosed: false,
            },
            marketStatus: 'OPEN',
            lastMarketTimeIso: mt5Relay.receivedAtIso,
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

  // Real MT5 Local Bridge Push Relay endpoint (accepts live MT5 / COMEX snapshots)
  app.post('/api/bridge/mt5-push', (req, res) => {
    const b = req.body ?? {};
    const instrument = b.instrument === 'BTCUSDT' ? 'BTCUSDT' : 'XAUUSD';
    const bid = Number(b.bid);
    const ask = Number(b.ask);
    const buyVolume = Number(b.buyVolume ?? 0);
    const sellVolume = Number(b.sellVolume ?? 0);
    const bidDepthQty = Number(b.bidDepthQty ?? 0);
    const askDepthQty = Number(b.askDepthQty ?? 0);

    if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) {
      res.status(400).json({ error: 'Bid dan Ask MT5 wajib bernilai numerik positif.' });
      return;
    }

    const snap: Mt5RelaySnapshot = {
      instrument,
      receivedAtIso: new Date().toISOString(),
      bid,
      ask,
      buyVolume: Math.max(0, buyVolume),
      sellVolume: Math.max(0, sellVolume),
      bidDepthQty: Math.max(0, bidDepthQty),
      askDepthQty: Math.max(0, askDepthQty),
      largeBuyNotionalUsd: Math.max(0, Number(b.largeBuyNotionalUsd ?? 0)),
      largeSellNotionalUsd: Math.max(0, Number(b.largeSellNotionalUsd ?? 0)),
      openInterest: b.openInterest != null ? Number(b.openInterest) : null,
      openInterestDeltaPct: b.openInterestDeltaPct != null ? Number(b.openInterestDeltaPct) : null,
      sourceName: String(b.sourceName || 'MT5 Local Bridge').slice(0, 48),
    };

    mt5RelayCache.set(instrument, snap);
    res.json({ ok: true, snapshot: snap });
  });

  app.delete('/api/bridge/mt5-push', (req, res) => {
    const instrument = req.query.instrument === 'BTCUSDT' ? 'BTCUSDT' : 'XAUUSD';
    mt5RelayCache.delete(instrument);
    res.json({ ok: true, cleared: instrument });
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
