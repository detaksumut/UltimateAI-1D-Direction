import type {
  Candle,
  ExternalFactorItem,
  FeedAuditItem,
  Instrument,
  MarketFeedValidity,
  MarketPayload,
  MtfDeltaBucket,
  Timeframe,
} from '../src/types/market';
import {
  resampleCandlesByUtcBucket,
  TIMEFRAME_PERIOD_SEC,
} from '../src/lib/utils/candleResampler';
import {
  getOhlcFeed,
  type NineRouterInstrument,
  type NineRouterTimeframe,
  type OhlcFeed,
} from '../src/lib/nineRouter';
import { getStaleThresholdSec } from './mt5Bridge/validate';

export const XM_SOURCE_LABEL = 'XM_MT5_LIVE';
export const XM_DATA_MODE = 'MT5_LIVE';

export const XM_NATIVE_TIMEFRAMES: NineRouterTimeframe[] = [
  'M1',
  'M5',
  'M15',
  'H1',
  'H4',
  'D1',
];

const REQUIRED_BASE_TIMEFRAMES: NineRouterTimeframe[] = ['M5', 'M15', 'H1', 'H4', 'D1'];

const STATUS_RANK: Record<MarketFeedValidity['status'], number> = {
  LIVE: 0,
  MARKET_CLOSED: 1,
  STALE: 2,
  UNAVAILABLE: 3,
  INVALID_TIMESTAMP: 4,
  PROXY_REJECTED: 5,
};

export interface XmFeedCheck {
  ok: boolean;
  status: MarketFeedValidity['status'];
  reason: string;
  ageSec: number | null;
  isProxy: boolean;
}

function reject(
  status: MarketFeedValidity['status'],
  reason: string,
  isProxy = false
): XmFeedCheck {
  return { ok: false, status, reason, ageSec: null, isProxy };
}

function worstStatus(
  current: MarketFeedValidity['status'],
  next: MarketFeedValidity['status']
): MarketFeedValidity['status'] {
  return STATUS_RANK[next] > STATUS_RANK[current] ? next : current;
}

/**
 * Validate a single 9Router OHLC feed before it can be used as an XM broker
 * quote. Any proxy, non-MT5 source, stale tick or future timestamp is rejected
 * so the UI/engine can fall back to WAIT instead of a fabricated price.
 */
export function checkXmFeed(
  feed: OhlcFeed | undefined,
  nowMs: number = Date.now(),
  staleThresholdSec: number = getStaleThresholdSec()
): XmFeedCheck {
  if (!feed) return reject('UNAVAILABLE', 'Feed XM tidak tersedia.');

  const source = String(feed.source || '');
  const dataMode = String(feed.dataMode || '');

  if (feed.isProxy) {
    return reject('PROXY_REJECTED', `Proxy ditolak: ${source || 'UNKNOWN'}.`, true);
  }
  if (!/MT5/i.test(source)) {
    return reject('UNAVAILABLE', `Sumber bukan MT5: ${source || 'UNKNOWN'}.`);
  }
  if (dataMode !== XM_DATA_MODE) {
    return reject(
      'UNAVAILABLE',
      `dataMode=${dataMode || 'UNKNOWN'}; wajib ${XM_DATA_MODE}.`
    );
  }
  if (feed.provenance !== 'REAL') {
    return reject('UNAVAILABLE', `Provenance=${feed.provenance}; wajib REAL.`);
  }
  if (feed.availabilityStatus !== 'LIVE') {
    return reject(
      feed.availabilityStatus === 'STALE' ? 'STALE' : 'UNAVAILABLE',
      `Status ${feed.availabilityStatus}: ${feed.detail || 'tidak live'}.`
    );
  }
  if (!feed.candles.length) {
    return reject('UNAVAILABLE', 'Tidak ada candle.');
  }

  const nowSec = Math.floor(nowMs / 1000);
  const periodSec = TIMEFRAME_PERIOD_SEC[feed.timeframe];
  const maxFutureSec = nowSec + periodSec * 2;
  const futureCandle = feed.candles.find((c) => c.time > maxFutureSec);
  if (futureCandle) {
    return reject(
      'INVALID_TIMESTAMP',
      `Candle ${feed.timeframe} di masa depan: ${futureCandle.timestampIso}.`
    );
  }

  let ageSec: number;
  if (feed.tick) {
    if (!feed.tick.timestampIso) {
      return reject('INVALID_TIMESTAMP', 'Tick tanpa timestamp UTC.');
    }
    const tickMs = Date.parse(feed.tick.timestampIso);
    if (!Number.isFinite(tickMs)) {
      return reject(
        'INVALID_TIMESTAMP',
        `Timestamp tick tidak valid: ${feed.tick.timestampIso}.`
      );
    }
    if (tickMs > nowMs + 60_000) {
      return reject(
        'INVALID_TIMESTAMP',
        `Tick di masa depan: ${feed.tick.timestampIso}.`
      );
    }
    ageSec = Math.max(0, (nowMs - tickMs) / 1000);
  } else {
    const last = feed.candles[feed.candles.length - 1];
    ageSec = Math.max(0, nowSec - last.time);
  }

  if (ageSec > staleThresholdSec) {
    return reject(
      'STALE',
      `Tick ${Math.round(ageSec)}s lebih lama dari batas ${staleThresholdSec}s.`
    );
  }

  return {
    ok: true,
    status: 'LIVE',
    reason: `XM MT5 LIVE; tick age ${Math.round(ageSec)}s.`,
    ageSec,
    isProxy: false,
  };
}

export function xmFeedToCandles(
  feed: OhlcFeed | undefined,
  periodSec: number,
  nowSec: number
): Candle[] {
  if (!feed) return [];
  return feed.candles.map((c) => ({
    time: c.time,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
    isClosed:
      typeof c.isClosed === 'boolean' ? c.isClosed : nowSec >= c.time + periodSec,
  }));
}

function pickTickFeed(
  feeds: Partial<Record<NineRouterTimeframe, OhlcFeed>>,
  timeframe: Timeframe
): OhlcFeed | undefined {
  if (timeframe === 'H2') return feeds.H1 ?? feeds.M15 ?? feeds.M5;
  if (timeframe === 'M30' || timeframe === 'M45') return feeds.M15 ?? feeds.M5;
  if (timeframe === 'M1') return feeds.M1 ?? feeds.M5;
  return feeds[timeframe as NineRouterTimeframe] ?? feeds.M5 ?? feeds.M15;
}

function unavailableExternalFactors(): ExternalFactorItem[] {
  return [
    {
      id: 'dxy',
      name: 'DXY',
      subtitle: 'US Dollar Index',
      valueDisplay: 'UNAVAILABLE',
      changeDisplay: 'Bukan feed XM',
      impactOnInstrument: 'TANPA_BOBOT',
      trendLabel: 'TIDAK DIPAKAI',
      status: 'UNAVAILABLE',
    },
    {
      id: 'us10y',
      name: 'US10Y',
      subtitle: 'US 10Y Yield',
      valueDisplay: 'UNAVAILABLE',
      changeDisplay: 'Bukan feed XM',
      impactOnInstrument: 'TANPA_BOBOT',
      trendLabel: 'TIDAK DIPAKAI',
      status: 'UNAVAILABLE',
    },
    {
      id: 'tips',
      name: 'US10Y REAL',
      subtitle: '10Y Real Yield (TIPS)',
      valueDisplay: 'UNAVAILABLE',
      changeDisplay: 'Bukan feed XM',
      impactOnInstrument: 'TANPA_BOBOT',
      trendLabel: 'TIDAK DIPAKAI',
      status: 'UNAVAILABLE',
    },
    {
      id: 'wti',
      name: 'WTI',
      subtitle: 'WTI Crude Oil',
      valueDisplay: 'UNAVAILABLE',
      changeDisplay: 'Bukan feed XM',
      impactOnInstrument: 'TANPA_BOBOT',
      trendLabel: 'TIDAK DIPAKAI',
      status: 'UNAVAILABLE',
    },
    {
      id: 'cot',
      name: 'CFTC COT GOLD',
      subtitle: 'Weekly Lagged Context',
      valueDisplay: 'UNAVAILABLE',
      changeDisplay: 'Bukan feed XM',
      impactOnInstrument: 'TANPA_BOBOT',
      trendLabel: 'TIDAK DIPAKAI',
      status: 'UNAVAILABLE',
    },
  ];
}

function unavailableMtfBuckets(): MtfDeltaBucket[] {
  const rows: MtfDeltaBucket['timeframe'][] = [
    'M5',
    'M15',
    'M30',
    'M45',
    'H1',
    'H2',
    'H4',
  ];
  return rows.map((timeframe) => ({
    timeframe,
    intervalNote: 'Executed aggressor flow tidak diekspos oleh 20200',
    buyVolume: 0,
    sellVolume: 0,
    netDelta: 0,
    deltaRatioPct: 0,
    priceChangePct: 0,
    priceResponse: 'UNAVAILABLE',
    available: false,
  }));
}

export interface XmMarketBuildInput {
  instrument: Instrument;
  timeframe: Timeframe;
  feeds: Partial<Record<NineRouterTimeframe, OhlcFeed>>;
  nowMs?: number;
  staleThresholdSec?: number;
}

export function buildXmMarketPayload(input: XmMarketBuildInput): MarketPayload {
  const nowMs = input.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const threshold = input.staleThresholdSec ?? getStaleThresholdSec();

  const required: NineRouterTimeframe[] =
    input.timeframe === 'M1'
      ? [...REQUIRED_BASE_TIMEFRAMES, 'M1']
      : REQUIRED_BASE_TIMEFRAMES;

  const failures: string[] = [];
  let status: MarketFeedValidity['status'] = 'LIVE';
  let maxAgeSec: number | null = null;
  let source = 'MT5_LOCAL_BRIDGE';
  let dataMode = XM_DATA_MODE;
  let isProxy = false;

  for (const tf of required) {
    const feed = input.feeds[tf];
    const check = checkXmFeed(feed, nowMs, threshold);
    if (feed) {
      source = feed.source || source;
      dataMode = feed.dataMode || dataMode;
    }
    if (!check.ok) {
      failures.push(`${tf}: ${check.reason}`);
      status = worstStatus(status, check.status);
      if (check.isProxy) isProxy = true;
    } else {
      maxAgeSec =
        maxAgeSec === null ? check.ageSec : Math.max(maxAgeSec, check.ageSec ?? 0);
    }
  }

  const valid = failures.length === 0;
  if (valid) status = 'LIVE';

  const feedValidity: MarketFeedValidity = {
    valid,
    status,
    source,
    dataMode,
    reason: valid
      ? `XM MT5 LIVE; ${required.length} timeframe broker fresh; max tick age ${Math.round(
          maxAgeSec ?? 0
        )}s.`
      : failures.join(' | '),
    ageSec: maxAgeSec,
    isProxy,
    checkedAtIso: new Date(nowMs).toISOString(),
  };

  let m1: Candle[] = [];
  let m5: Candle[] = [];
  let m15: Candle[] = [];
  let h1: Candle[] = [];
  let h4: Candle[] = [];
  let daily: Candle[] = [];

  if (valid) {
    m1 = xmFeedToCandles(input.feeds.M1, 60, nowSec);
    m5 = xmFeedToCandles(input.feeds.M5, 300, nowSec);
    m15 = xmFeedToCandles(input.feeds.M15, 900, nowSec);
    h1 = xmFeedToCandles(input.feeds.H1, 3600, nowSec);
    h4 = xmFeedToCandles(input.feeds.H4, 14400, nowSec);
    if (h4.length === 0 && h1.length > 0) {
      h4 = resampleCandlesByUtcBucket(h1, 14400, 7200, nowSec);
    }
    daily = xmFeedToCandles(input.feeds.D1, 86400, nowSec);
  }

  const m30 = valid ? resampleCandlesByUtcBucket(m15, 1800, 7200, nowSec) : [];
  const m45 = valid ? resampleCandlesByUtcBucket(m15, 2700, 7200, nowSec) : [];
  const h2 = valid ? resampleCandlesByUtcBucket(h1, 7200, 14400, nowSec) : [];

  const tfMap: Record<Timeframe, Candle[]> = {
    M1: m1,
    M5: m5,
    M15: m15,
    M30: m30,
    M45: m45,
    H1: h1,
    H2: h2,
    H4: h4,
    D1: daily,
  };

  let candles = tfMap[input.timeframe];
  let timeframeUsed: Timeframe = input.timeframe;
  if (valid && candles.length === 0) {
    const fallbackOrder: Timeframe[] = ['M5', 'M15', 'H1', 'H4', 'D1'];
    for (const candidate of fallbackOrder) {
      if (tfMap[candidate].length > 0) {
        candles = tfMap[candidate];
        timeframeUsed = candidate;
        break;
      }
    }
  }

  const tickFeed = valid ? pickTickFeed(input.feeds, input.timeframe) : undefined;
  const tick = tickFeed?.tick ?? null;
  const dec = input.instrument === 'XAUUSD' ? 2 : 1;
  const last = candles[candles.length - 1];
  const spotPrice = valid ? tick?.bid ?? last?.close ?? 0 : 0;
  const bidPrice = valid ? tick?.bid ?? spotPrice : 0;
  const askPrice = valid
    ? tick?.ask ??
      (spotPrice > 0
        ? Number((spotPrice + (input.instrument === 'XAUUSD' ? 0.54 : 10)).toFixed(dec))
        : 0)
    : 0;
  const spread =
    valid && bidPrice > 0 && askPrice > 0
      ? Number(Math.max(0.01, tick?.spread ?? askPrice - bidPrice).toFixed(2))
      : 0;

  const prevBar = candles.length >= 2 ? candles[candles.length - 2] : last;
  const changeAbs = valid && prevBar ? Number((spotPrice - prevBar.open).toFixed(dec)) : 0;
  const changePct =
    valid && prevBar && prevBar.open > 0
      ? Number(((changeAbs / prevBar.open) * 100).toFixed(2))
      : 0;

  const lastMarketTimeIso =
    tick?.timestampIso ??
    (last ? new Date(last.time * 1000).toISOString() : new Date(nowMs).toISOString());

  const sourceLabel = valid
    ? XM_SOURCE_LABEL
    : status === 'STALE'
    ? 'XM_MT5_STALE'
    : status === 'INVALID_TIMESTAMP'
    ? 'XM_MT5_INVALID_TIMESTAMP'
    : status === 'PROXY_REJECTED'
    ? 'XM_MT5_PROXY_REJECTED'
    : 'XM_MT5_UNAVAILABLE';

  const auditCategory: FeedAuditItem['category'] =
    input.instrument === 'XAUUSD' ? 'GOLD_SPECIFIC' : 'BTC_SPECIFIC';

  const feedAudit: FeedAuditItem[] = [
    {
      id: 'xm_ohlc',
      category: 'CORE',
      name: 'XM MT5 OHLC (M1-D1)',
      source: `XM MT5 via LocalRouter 20200 (${input.instrument})`,
      status: valid ? 'LIVE' : 'UNAVAILABLE',
      detail: valid
        ? 'Candle SMC, EMA, S&D, dan struktur TF memakai data broker XM.'
        : feedValidity.reason,
    },
    {
      id: 'xm_tick',
      category: 'CORE',
      name: 'XM MT5 Tick / Bid-Ask',
      source,
      status: valid ? 'LIVE' : 'UNAVAILABLE',
      detail: valid
        ? `Tick broker fresh (${Math.round(maxAgeSec ?? 0)}s).`
        : feedValidity.reason,
    },
    {
      id: 'xm_aggressor',
      category: 'CORE',
      name: 'Executed Aggressor Volume',
      source: 'Tidak diekspos oleh LocalRouter 20200',
      status: 'UNAVAILABLE',
      detail: 'Tick volume bukan executed aggressor; tidak disintesis.',
    },
    {
      id: 'xm_macro',
      category: auditCategory,
      name: 'Intermarket Macro (DXY/US10Y/TIPS/WTI/COT)',
      source: 'Tidak dipakai',
      status: 'UNAVAILABLE',
      detail:
        'Sumber non-broker tidak dipakai untuk keputusan trading XM; tetap UNAVAILABLE.',
    },
  ];

  return {
    instrument: input.instrument,
    timeframe: input.timeframe,
    timeframeUsed,
    sourceLabel,
    spotPrice,
    bidPrice,
    askPrice,
    spread,
    changeAbs,
    changePct,
    candles,
    dailyCandles: daily,
    h4Candles: h4,
    h2Candles: h2,
    h1Candles: h1,
    m45Candles: m45,
    m30Candles: m30,
    m15Candles: m15,
    m5Candles: m5,
    mtfDeltaBuckets: unavailableMtfBuckets(),
    orderBook: {
      available: false,
      source: 'LocalRouter 20200 tidak menyediakan DOM',
      totalBidQty: 0,
      totalAskQty: 0,
      imbalancePct: 0,
      topBidPrice: bidPrice,
      topAskPrice: askPrice,
      bidWallPrice: null,
      askWallPrice: null,
      absorptionSignal: 'UNAVAILABLE',
    },
    largeTrades: {
      available: false,
      label: 'Large Trade Activity / Institutional Proxy',
      thresholdUsd: input.instrument === 'XAUUSD' ? 250000 : 100000,
      largeBuyCount: 0,
      largeSellCount: 0,
      largeBuyNotionalUsd: 0,
      largeSellNotionalUsd: 0,
      netLargeDeltaUsd: 0,
      staggeredExecutionDetected: false,
      dominantSide: 'UNAVAILABLE',
    },
    openInterest: {
      available: false,
      valueDisplay: 'Tidak diekspos 20200',
      changePct: null,
      trend: 'UNAVAILABLE',
    },
    fundingRate: { available: false, ratePct: null, sentiment: 'UNAVAILABLE' },
    liquidations: {
      available: false,
      summary: 'Tidak diekspos oleh LocalRouter 20200.',
    },
    longShortRatio: { available: false, ratio: null },
    externalFactors: unavailableExternalFactors(),
    feedAudit,
    mt5BridgeConnected: valid,
    feedValidity,
    marketStatus: valid ? 'OPEN' : 'CLOSED',
    lastMarketTimeIso,
    fetchedAtIso: new Date(nowMs).toISOString(),
  };
}

export async function fetchXmMarketPayload(
  instrument: Instrument,
  timeframe: Timeframe
): Promise<MarketPayload> {
  const needed = new Set<NineRouterTimeframe>(REQUIRED_BASE_TIMEFRAMES);
  if (timeframe === 'M1') needed.add('M1');

  const results = await Promise.allSettled(
    Array.from(needed).map(async (tf) => ({
      tf,
      feed: await getOhlcFeed(instrument as NineRouterInstrument, tf, 300),
    }))
  );

  const feeds: Partial<Record<NineRouterTimeframe, OhlcFeed>> = {};
  for (const result of results) {
    if (result.status === 'fulfilled') {
      feeds[result.value.tf] = result.value.feed;
    }
  }

  return buildXmMarketPayload({
    instrument,
    timeframe,
    feeds,
    nowMs: Date.now(),
  });
}
