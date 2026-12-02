import assert from 'node:assert/strict';
import {
  bucketStartSec,
  normalizeOffsetSeconds,
  parseEpochSeconds,
  resolveCandleState,
} from '../server/mt5Bridge/time';
import {
  computeFeedStatus,
  mapBrokerSymbol,
  validatePushPayload,
} from '../server/mt5Bridge/validate';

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

const NOW = 1_700_000_000;
const OFFSET = 7200;
const M5_BUCKET = bucketStartSec(NOW - 300, 'M5');

test('mapBrokerSymbol resolves XM-style symbols without inventing unknowns', () => {
  assert.equal(mapBrokerSymbol('XAUUSD.m'), 'XAUUSD');
  assert.equal(mapBrokerSymbol('GOLD'), 'XAUUSD');
  assert.equal(mapBrokerSymbol('BTCUSD'), 'BTCUSDT');
  assert.equal(mapBrokerSymbol('btcusdt'), 'BTCUSDT');
  assert.equal(mapBrokerSymbol('EURUSD'), null);
  assert.equal(mapBrokerSymbol(''), null);
});

test('parseEpochSeconds accepts seconds, milliseconds, numeric strings and ISO', () => {
  assert.equal(parseEpochSeconds(NOW), NOW);
  assert.equal(parseEpochSeconds(NOW * 1000), NOW);
  assert.equal(parseEpochSeconds(String(NOW)), NOW);
  assert.equal(parseEpochSeconds('2023-11-14T22:13:20Z'), NOW);
  assert.equal(parseEpochSeconds('not-a-date'), null);
});

test('normalizeOffsetSeconds rejects implausible broker offsets', () => {
  assert.equal(normalizeOffsetSeconds(7200), 7200);
  assert.equal(normalizeOffsetSeconds('-10800'), -10800);
  assert.equal(normalizeOffsetSeconds(0), 0);
  assert.equal(normalizeOffsetSeconds(20 * 3600), null);
  assert.equal(normalizeOffsetSeconds('abc'), null);
});

test('resolveCandleState never leaves an elapsed bucket OPEN', () => {
  const bucket = M5_BUCKET;
  assert.equal(resolveCandleState('OPEN', bucket, 'M5', NOW), 'CLOSED');
  assert.equal(resolveCandleState('CLOSED', bucket, 'M5', NOW), 'CLOSED');
  const activeBucket = bucketStartSec(NOW, 'M5');
  assert.equal(resolveCandleState('OPEN', activeBucket, 'M5', NOW), 'OPEN');
  assert.equal(resolveCandleState(undefined, activeBucket, 'M5', NOW), 'OPEN');
});

test('validatePushPayload normalizes broker time to UTC and marks closed candles', () => {
  const res = validatePushPayload(
    {
      instrument: 'XAUUSD.m',
      serverTime: NOW + OFFSET,
      utcTime: NOW,
      serverUtcOffsetSec: OFFSET,
      tick: { bid: 2000.1, ask: 2000.4, spread: 0.3, time: NOW + OFFSET },
      candles: [
        {
          timeframe: 'M5',
          time: M5_BUCKET + OFFSET,
          open: 2000,
          high: 2001,
          low: 1999,
          close: 2000.5,
          tickVolume: 42,
          state: 'OPEN',
        },
      ],
    },
    { nowUtcSec: NOW }
  );

  assert.equal(res.ok, true);
  assert.ok(res.value);
  const v = res.value!;
  assert.equal(v.instrument, 'XAUUSD');
  assert.equal(v.serverUtcOffsetSec, OFFSET);
  assert.equal(v.serverTimeUtcSec, NOW);
  assert.equal(v.candles.length, 1);
  assert.equal(v.candles[0].bucketTimeSec, M5_BUCKET);
  assert.equal(v.candles[0].brokerTimeSec, M5_BUCKET + OFFSET);
  assert.equal(v.candles[0].state, 'CLOSED');
  assert.equal(v.candles[0].tickVolume, 42);
  assert.equal(v.tick?.spread, 0.3);
});

test('validatePushPayload deduplicates and lets CLOSED win over OPEN', () => {
  const res = validatePushPayload(
    {
      instrument: 'XAUUSD',
      utcTime: NOW,
      serverUtcOffsetSec: 0,
      candles: [
        { timeframe: 'M5', time: M5_BUCKET, open: 1, high: 2, low: 0.5, close: 1.5, state: 'OPEN' },
        { timeframe: 'M5', time: M5_BUCKET, open: 1, high: 2, low: 0.5, close: 1.8, state: 'CLOSED' },
      ],
    },
    { nowUtcSec: NOW }
  );
  assert.equal(res.ok, true);
  const v = res.value!;
  assert.equal(v.candles.length, 1);
  assert.equal(v.candles[0].state, 'CLOSED');
  assert.equal(v.candles[0].close, 1.8);
});

test('validatePushPayload rejects inconsistent OHLC', () => {
  const res = validatePushPayload(
    {
      instrument: 'XAUUSD',
      utcTime: NOW,
      serverUtcOffsetSec: 0,
      candles: [
        { timeframe: 'M5', time: M5_BUCKET, open: 1, high: 0.5, low: 0.4, close: 1.8, state: 'CLOSED' },
      ],
    },
    { nowUtcSec: NOW }
  );
  assert.equal(res.ok, false);
  assert.equal(res.value?.candles.length ?? -1, 0);
  assert.ok(res.errors.some((e) => e.includes('Semua candle')));
});

test('validatePushPayload rejects far-future candle timestamps', () => {
  const future = M5_BUCKET + 60 * 300;
  const res = validatePushPayload(
    {
      instrument: 'XAUUSD',
      utcTime: NOW,
      serverUtcOffsetSec: 0,
      candles: [
        { timeframe: 'M5', time: future, open: 1, high: 2, low: 0.5, close: 1.5, state: 'CLOSED' },
      ],
    },
    { nowUtcSec: NOW }
  );
  assert.equal(res.ok, false);
  assert.ok(res.warnings.some((w) => w.includes('di luar rentang wajar')));
});

test('validatePushPayload rejects unknown broker symbols and empty payloads', () => {
  const unknown = validatePushPayload({ instrument: 'EURUSD', tick: { bid: 1, ask: 1.1 } });
  assert.equal(unknown.ok, false);

  const empty = validatePushPayload({ instrument: 'XAUUSD' }, { nowUtcSec: NOW });
  assert.equal(empty.ok, false);
  assert.ok(empty.errors.some((e) => e.includes('tidak berisi tick maupun candle')));
});

test('validatePushPayload warns when serverTime is missing but keeps the tick', () => {
  const res = validatePushPayload(
    { instrument: 'XAUUSD', tick: { bid: 100, ask: 100.2 } },
    { nowUtcSec: NOW }
  );
  assert.equal(res.ok, true);
  assert.ok(res.warnings.some((w) => w.includes('serverTime tidak dikirim')));
});

test('computeFeedStatus maps heartbeat age to lifecycle status', () => {
  const nowMs = Date.parse('2026-01-01T00:00:30Z');
  assert.equal(computeFeedStatus({ lastPushAtIso: null, hasValidatedState: false }), 'UNAVAILABLE');

  const fresh = '2026-01-01T00:00:25Z';
  assert.equal(
    computeFeedStatus({ lastPushAtIso: fresh, hasValidatedState: false }, { nowMs, staleThresholdSec: 30 }),
    'LIVE'
  );
  assert.equal(
    computeFeedStatus({ lastPushAtIso: fresh, hasValidatedState: true }, { nowMs, staleThresholdSec: 30 }),
    'LIVE_VALIDATED'
  );

  const old = '2025-12-31T23:59:00Z';
  assert.equal(
    computeFeedStatus({ lastPushAtIso: old, hasValidatedState: true }, { nowMs, staleThresholdSec: 30 }),
    'STALE'
  );
});

if (failures > 0) {
  console.error(`\n${failures} test(s) failed.`);
  process.exitCode = 1;
} else {
  console.log('\nAll MT5 bridge tests passed.');
}
