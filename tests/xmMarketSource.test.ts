import assert from 'node:assert/strict';
import {
  buildXmMarketPayload,
  checkXmFeed,
} from '../server/xmMarket';
import { normalizeOhlc } from '../src/lib/nineRouter';
import type {
  NineRouterTimeframe,
  OhlcFeed,
} from '../src/lib/nineRouter';
import type { Instrument, Timeframe } from '../src/types/market';

let failures = 0;
function test(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`FAIL ${name}`);
    console.error(err);
  }
}

const NOW_MS = Date.parse('2026-12-02T07:27:00Z');
const NOW_SEC = Math.floor(NOW_MS / 1000);
const TF_SEC: Record<NineRouterTimeframe, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  H1: 3600,
  H4: 14400,
  D1: 86400,
};

interface FeedOptions {
  bid?: number;
  ask?: number;
  ageSec?: number;
  tickFutureSec?: number;
  candleCount?: number;
  isProxy?: boolean;
  source?: string;
  dataMode?: string;
  futureCandleSec?: number;
}

function iso(sec: number): string {
  return new Date(sec * 1000).toISOString();
}

function mkFeed(tf: NineRouterTimeframe, opts: FeedOptions = {}): OhlcFeed {
  const period = TF_SEC[tf];
  const bid = opts.bid ?? 3608.75;
  const ask = opts.ask ?? bid + 0.55;
  const ageSec = opts.ageSec ?? 5;
  const count = opts.candleCount ?? 60;
  const lastBucket = Math.floor(NOW_SEC / period) * period;
  const candles = Array.from({ length: count }, (_, i) => {
    const time = lastBucket - (count - 1 - i) * period;
    return {
      time,
      timestampIso: iso(time),
      open: bid - 0.5,
      high: bid + 0.5,
      low: bid - 1,
      close: bid,
      volume: 100,
      isClosed: i < count - 1,
    };
  });
  if (opts.futureCandleSec) {
    candles[candles.length - 1].time = NOW_SEC + opts.futureCandleSec;
    candles[candles.length - 1].timestampIso = iso(
      candles[candles.length - 1].time
    );
  }

  const tickMs = NOW_MS - ageSec * 1000 + (opts.tickFutureSec ?? 0) * 1000;
  return {
    feedId: `OHLC_${tf}`,
    category: 'OHLC',
    instrument: 'XAUUSD',
    source: opts.source ?? 'MT5_LOCAL_BRIDGE',
    venue: 'XM/MT5 Broker',
    endpoint: '/api/trading/ohlc',
    timestampIso: candles[candles.length - 1].timestampIso,
    fetchedAtIso: new Date(NOW_MS).toISOString(),
    freshness: 'LIVE',
    availabilityStatus: 'LIVE',
    dataQuality: 'HIGH',
    provenance: opts.isProxy ? 'PROXY' : 'REAL',
    limitations: [],
    detail: `${count} candle ${tf}; dataMode=${opts.dataMode ?? 'MT5_LIVE'}.`,
    timeframe: tf,
    candles,
    tick: {
      bid,
      ask,
      spread: ask - bid,
      timestampIso: new Date(tickMs).toISOString(),
      source: 'MT5_BROKER',
    },
    isProxy: opts.isProxy ?? false,
    dataMode: opts.dataMode ?? 'MT5_LIVE',
    requestedTimeframe: tf,
  };
}

function feedSet(
  bid = 3608.75,
  overrides: Partial<Record<NineRouterTimeframe, FeedOptions>> = {}
): Partial<Record<NineRouterTimeframe, OhlcFeed>> {
  const tfs: NineRouterTimeframe[] = ['M1', 'M5', 'M15', 'H1', 'H4', 'D1'];
  const feeds: Partial<Record<NineRouterTimeframe, OhlcFeed>> = {};
  for (const tf of tfs) {
    feeds[tf] = mkFeed(tf, { bid, ...(overrides[tf] ?? {}) });
  }
  return feeds;
}

function build(
  instrument: Instrument,
  timeframe: Timeframe,
  feeds: Partial<Record<NineRouterTimeframe, OhlcFeed>>
) {
  return buildXmMarketPayload({
    instrument,
    timeframe,
    feeds,
    nowMs: NOW_MS,
    staleThresholdSec: 30,
  });
}

test('checkXmFeed accepts a real MT5_LOCAL_BRIDGE feed', () => {
  const check = checkXmFeed(mkFeed('M5'), NOW_MS, 30);
  assert.equal(check.ok, true);
  assert.equal(check.status, 'LIVE');
  assert.equal(check.isProxy, false);
  assert.equal(check.ageSec, 5);
});

test('checkXmFeed rejects PAXG/proxy feeds (no silent fallback)', () => {
  const check = checkXmFeed(
    mkFeed('M5', {
      isProxy: true,
      source: 'BINANCE_PAXG_PROXY',
      dataMode: 'PROXY',
    }),
    NOW_MS,
    30
  );
  assert.equal(check.ok, false);
  assert.equal(check.status, 'PROXY_REJECTED');
  assert.equal(check.isProxy, true);
});

test('checkXmFeed rejects non-MT5 (Yahoo) sources', () => {
  const check = checkXmFeed(
    mkFeed('M5', { source: 'YAHOO_FINANCE_XAUUSD=X' }),
    NOW_MS,
    30
  );
  assert.equal(check.ok, false);
  assert.equal(check.status, 'UNAVAILABLE');
});

test('checkXmFeed rejects the JINI UI test tick as non-broker data', () => {
  const check = checkXmFeed(
    mkFeed('M5', { source: 'JINI UI Test Tick (not a broker feed)' }),
    NOW_MS,
    30
  );
  assert.equal(check.ok, false);
  assert.equal(check.status, 'UNAVAILABLE');
});

test('checkXmFeed rejects a stale tick', () => {
  const check = checkXmFeed(mkFeed('M5', { ageSec: 120 }), NOW_MS, 30);
  assert.equal(check.ok, false);
  assert.equal(check.status, 'STALE');
});

test('checkXmFeed rejects future timestamps', () => {
  const futureTick = checkXmFeed(
    mkFeed('M5', { tickFutureSec: 120 }),
    NOW_MS,
    30
  );
  assert.equal(futureTick.ok, false);
  assert.equal(futureTick.status, 'INVALID_TIMESTAMP');

  const futureCandle = checkXmFeed(
    mkFeed('M5', { futureCandleSec: 3600 }),
    NOW_MS,
    30
  );
  assert.equal(futureCandle.ok, false);
  assert.equal(futureCandle.status, 'INVALID_TIMESTAMP');
});

test('buildXmMarketPayload uses XM prices for all TFs and derives M30', () => {
  const payload = build('XAUUSD', 'M30', feedSet());
  assert.equal(payload.feedValidity?.valid, true);
  assert.equal(payload.feedValidity?.status, 'LIVE');
  assert.equal(payload.sourceLabel, 'XM_MT5_LIVE');
  assert.equal(payload.mt5BridgeConnected, true);
  assert.equal(payload.marketStatus, 'OPEN');
  assert.equal(payload.spotPrice, 3608.75);
  assert.equal(payload.bidPrice, 3608.75);
  assert.equal(payload.askPrice, 3609.3);
  assert.equal(payload.candles.length > 0, true);
  assert.equal(payload.candles.length, payload.m30Candles.length);
  assert.equal(payload.dailyCandles.length, 60);
  assert.equal(payload.h4Candles.length, 60);
  assert.equal(payload.h1Candles.length, 60);
  assert.equal(payload.m15Candles.length, 60);
  assert.equal(payload.m5Candles.length, 60);
  assert.equal(payload.m45Candles.length > 0, true);
  assert.equal(payload.h2Candles.length > 0, true);
});

test('buildXmMarketPayload marks all non-broker factors unavailable', () => {
  const payload = build('XAUUSD', 'M5', feedSet());
  assert.equal(
    payload.externalFactors.every((f) => f.status === 'UNAVAILABLE'),
    true
  );
  assert.equal(
    payload.feedAudit.some((f) => f.id === 'xm_ohlc' && f.status === 'LIVE'),
    true
  );
  assert.equal(
    payload.feedAudit.some((f) => f.source.includes('PAXG')),
    false
  );
});

test('buildXmMarketPayload returns WAIT payload (no price) when any feed is stale', () => {
  const payload = build('XAUUSD', 'M15', feedSet(3608.75, { M15: { ageSec: 120 } }));
  assert.equal(payload.feedValidity?.valid, false);
  assert.equal(payload.feedValidity?.status, 'STALE');
  assert.equal(payload.sourceLabel, 'XM_MT5_STALE');
  assert.equal(payload.spotPrice, 0);
  assert.equal(payload.bidPrice, 0);
  assert.equal(payload.askPrice, 0);
  assert.equal(payload.candles.length, 0);
  assert.equal(payload.marketStatus, 'CLOSED');
  assert.equal(payload.mt5BridgeConnected, false);
});

test('buildXmMarketPayload rejects a proxy feed with PROXY_REJECTED', () => {
  const payload = build(
    'XAUUSD',
    'M5',
    feedSet(3608.75, {
      M5: { isProxy: true, source: 'BINANCE_PAXG_PROXY', dataMode: 'PROXY' },
    })
  );
  assert.equal(payload.feedValidity?.valid, false);
  assert.equal(payload.feedValidity?.status, 'PROXY_REJECTED');
  assert.equal(payload.sourceLabel, 'XM_MT5_PROXY_REJECTED');
  assert.equal(payload.spotPrice, 0);
});

test('buildXmMarketPayload keeps BTC and GOLD prices separate', () => {
  const gold = build('XAUUSD', 'M5', feedSet(3608.75));
  const btc = build('BTCUSDT', 'M5', feedSet(59811.95));
  assert.equal(gold.spotPrice, 3608.75);
  assert.equal(btc.spotPrice, 59811.95);
  assert.equal(btc.sourceLabel, 'XM_MT5_LIVE');
});

test('normalizeOhlc preserves candle closed state from 20200 payloads', () => {
  const feed = normalizeOhlc(
    {
      ok: true,
      symbol: 'XAUUSD',
      timeframe: 'M5',
      source: 'MT5_LOCAL_BRIDGE',
      dataMode: 'MT5_LIVE',
      isProxy: false,
      freshness: 'FRESH',
      lastCandleAt: '2026-01-01T00:05:00Z',
      tick: {
        bid: 100,
        ask: 100.2,
        spread: 0.2,
        timestamp: '2026-01-01T00:05:05Z',
        source: 'MT5_BROKER',
      },
      candles: [
        {
          timestamp: '2026-01-01T00:00:00Z',
          candle_state: 'CLOSED',
          open: 100,
          high: 101,
          low: 99,
          close: 100.5,
          volume: 8,
        },
        {
          timestamp: '2026-01-01T00:05:00Z',
          candle_state: 'OPEN',
          open: 100.5,
          high: 101,
          low: 100,
          close: 100.8,
          volume: 3,
        },
      ],
    },
    {
      instrument: 'XAUUSD',
      timeframe: 'M5',
      endpoint: '/api/trading/ohlc',
      fetchedAtIso: '2026-01-01T00:05:06Z',
    }
  );
  assert.equal(feed.candles[0].isClosed, true);
  assert.equal(feed.candles[1].isClosed, false);
});

if (failures > 0) {
  console.error(`\n${failures} test(s) failed.`);
  process.exitCode = 1;
} else {
  console.log('\nAll XM market source tests passed.');
}
