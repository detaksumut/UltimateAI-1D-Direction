import assert from 'node:assert/strict';
import {
  createUnavailableFeed,
  mapFreshness,
  normalizeDecision,
  normalizeIntermarket,
  normalizeMacro,
  normalizeOhlc,
  normalizeOrderFlow,
} from '../src/lib/nineRouter';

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

test('mapFreshness maps 9Router statuses without inventing LIVE', () => {
  assert.equal(mapFreshness('FRESH'), 'LIVE');
  assert.equal(mapFreshness('STALE'), 'STALE');
  assert.equal(mapFreshness('DELAYED'), 'STALE');
  assert.equal(mapFreshness('INVALID_TIMESTAMP'), 'ERROR');
  assert.equal(mapFreshness('NO_DATA'), 'UNAVAILABLE');
  assert.equal(mapFreshness(undefined), 'UNAVAILABLE');
});

test('normalizeOhlc sorts candles and keeps FRESH as LIVE', () => {
  const feed = normalizeOhlc(
    {
      ok: true,
      symbol: 'XAUUSD',
      timeframe: 'M15',
      source: 'MT5_LOCAL_BRIDGE',
      dataMode: 'MT5_LIVE',
      isProxy: false,
      freshness: 'FRESH',
      lastCandleAt: '2026-01-01T00:15:00Z',
      tick: { bid: 100, ask: 100.2, spread: 0.2, timestamp: '2026-01-01T00:15:05Z', source: 'MT5_BROKER' },
      candles: [
        { timestamp: '2026-01-01T00:15:00Z', open: 101, high: 102, low: 100, close: 101.5, volume: 10 },
        { timestamp: '2026-01-01T00:00:00Z', open: 100, high: 101, low: 99, close: 100.5, volume: 8 },
      ],
    },
    {
      instrument: 'XAUUSD',
      timeframe: 'M15',
      endpoint: '/api/trading/ohlc',
      fetchedAtIso: '2026-01-01T00:16:00Z',
    }
  );
  assert.equal(feed.availabilityStatus, 'LIVE');
  assert.equal(feed.candles.length, 2);
  assert.equal(feed.candles[0].time < feed.candles[1].time, true);
  assert.equal(feed.tick?.spread, 0.2);
});

test('normalizeOhlc marks INVALID_TIMESTAMP as ERROR with limitation', () => {
  const feed = normalizeOhlc(
    {
      ok: true,
      source: 'MT5_LOCAL_BRIDGE',
      dataMode: 'MT5_LIVE',
      isProxy: false,
      freshness: 'INVALID_TIMESTAMP',
      sessionNote: 'Timestamp candle berada di masa depan relatif terhadap UTC.',
      candles: [
        { timestamp: '2026-01-01T03:15:00Z', open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 },
      ],
    },
    {
      instrument: 'XAUUSD',
      timeframe: 'M15',
      endpoint: '/api/trading/ohlc',
      fetchedAtIso: '2026-01-01T01:30:00Z',
    }
  );
  assert.equal(feed.availabilityStatus, 'ERROR');
  assert.ok(feed.limitations.some((l) => l.includes('Timestamp')));
});

test('normalizeOhlc with no candles cannot be LIVE', () => {
  const feed = normalizeOhlc(
    { ok: true, source: 'UNAVAILABLE', dataMode: 'NO_DATA', freshness: 'FRESH', candles: [] },
    {
      instrument: 'BTCUSDT',
      timeframe: 'H1',
      endpoint: '/api/trading/ohlc',
      fetchedAtIso: '2026-01-01T00:00:00Z',
    }
  );
  assert.equal(feed.availabilityStatus, 'UNAVAILABLE');
});

test('normalizeOrderFlow keeps PAXG as proxy for XAUUSD but UNAVAILABLE for BTCUSDT', () => {
  const raw = {
    ok: true,
    status: 'LIVE',
    instrument: { symbol: 'PAXGUSDT', venue: 'BINANCE SPOT', isProxy: true, proxyFor: 'Gold order-flow context' },
    source: { provider: 'Binance Spot' },
    classification: 'EXCHANGE_AGGRESSOR',
    percentages: { buy: 47.9, sell: 52.1 },
    delta: -2.1,
    cvd: -2.1,
    imbalance: -0.04,
    bias: 'NEUTRAL',
    window: { trades: 1000, firstTradeAt: '2026-01-01T00:00:00Z', lastTradeAt: '2026-01-01T00:27:00Z' },
    absorption: { status: 'NOT_DETECTED' },
  };
  const xau = normalizeOrderFlow(raw, {
    instrument: 'XAUUSD',
    endpoint: '/api/trading/gold-order-flow',
    fetchedAtIso: '2026-01-01T00:28:00Z',
  });
  assert.equal(xau.availabilityStatus, 'LIVE');
  assert.equal(xau.provenance, 'PROXY');

  const btc = normalizeOrderFlow(raw, {
    instrument: 'BTCUSDT',
    endpoint: '/api/trading/gold-order-flow',
    fetchedAtIso: '2026-01-01T00:28:00Z',
  });
  assert.equal(btc.availabilityStatus, 'UNAVAILABLE');
  assert.ok(btc.limitations.some((l) => l.includes('BTCUSDT')));
});

test('normalizeDecision rejects instrument mismatch', () => {
  const feed = normalizeDecision(
    {
      ok: true,
      decision: { instrument: 'XAUUSD', evaluatedAt: '2026-01-01T00:00:00Z', preliminaryDecision: 'WAIT' },
      finalDecision: 'WAIT',
      calibratedConfidence: null,
      isSignal: false,
    },
    {
      instrument: 'BTCUSDT',
      endpoint: '/api/trading/jini-decision',
      fetchedAtIso: '2026-01-01T00:01:00Z',
    }
  );
  assert.equal(feed.availabilityStatus, 'UNAVAILABLE');
  assert.equal(feed.reportedInstrument, 'XAUUSD');
});

test('normalizeIntermarket treats delayed inputs as STALE, not LIVE', () => {
  const feed = normalizeIntermarket(
    {
      ok: true,
      generatedAt: '2026-01-01T00:00:00Z',
      analysis: {
        status: 'INSUFFICIENT_DATA',
        freshness: { live: 0, delayed: 3, stale: 2, unavailable: 0, total: 5 },
      },
      instruments: [
        { symbol: 'DXY', latest: 104.1, changePercent: 0.1, status: 'DELAYED', provider: 'Yahoo Finance' },
      ],
    },
    { endpoint: '/api/trading/gold-intermarket-factors', fetchedAtIso: '2026-01-01T00:01:00Z' }
  );
  assert.equal(feed.availabilityStatus, 'STALE');
  assert.equal(feed.provenance, 'DELAYED');
});

test('normalizeMacro reports UNAVAILABLE when all fields are null', () => {
  const feed = normalizeMacro(
    { ok: true, pce: { actual: null }, nfp: { actual: null }, foreignFlow: { valueRpMiliar: null }, updatedAt: null },
    { endpoint: '/api/market/macro', fetchedAtIso: '2026-01-01T00:00:00Z' }
  );
  assert.equal(feed.availabilityStatus, 'UNAVAILABLE');
});

test('createUnavailableFeed never marks data as live', () => {
  const feed = createUnavailableFeed({
    feedId: 'OPEN_INTEREST',
    category: 'DERIVATIVES',
    instrument: 'BTCUSDT',
    endpoint: 'N/A',
    fetchedAtIso: '2026-01-01T00:00:00Z',
    limitation: 'No HTTP endpoint exposed by 9Router.',
  });
  assert.equal(feed.availabilityStatus, 'UNAVAILABLE');
  assert.equal(feed.dataQuality, 'UNKNOWN');
  assert.equal(feed.timestampIso, null);
});

if (failures > 0) {
  console.error(`\n${failures} test(s) failed.`);
  process.exitCode = 1;
} else {
  console.log('\nAll 9Router normalizer tests passed.');
}
