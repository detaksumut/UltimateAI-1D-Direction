import assert from 'node:assert/strict';
import type { PaperPosition } from '../src/lib/paperTrading';
import {
  getNyCloseTradingDay,
  summarizePaperByDay,
} from '../src/lib/paperRecap';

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

function position(overrides: Partial<PaperPosition>): PaperPosition {
  return {
    id: overrides.id ?? `p-${Math.random().toString(36).slice(2, 8)}`,
    instrument: overrides.instrument ?? 'XAUUSD',
    timeframe: overrides.timeframe ?? 'M5',
    direction: overrides.direction ?? 'BUY',
    entry: overrides.entry ?? 100,
    stopLoss: overrides.stopLoss ?? 99,
    takeProfit1: overrides.takeProfit1 ?? 102,
    takeProfit2: overrides.takeProfit2 ?? 103,
    takeProfitConservative: overrides.takeProfitConservative ?? null,
    riskReward: null,
    confidence: null,
    setupType: 'SMC',
    signalKey: overrides.signalKey ?? overrides.id ?? 'k',
    openedAtIso: overrides.openedAtIso ?? '2026-12-01T10:00:00.000Z',
    status: overrides.status ?? 'OPEN',
    tp1Hit: false,
    tpConservativeHit: overrides.tpConservativeHit ?? false,
    tpConservativeHitAt: null,
    closedAtIso: overrides.closedAtIso ?? null,
    exitPrice: overrides.exitPrice ?? null,
    realizedR: overrides.realizedR ?? null,
  };
}

const NOW = Date.parse('2026-12-02T12:00:00.000Z');

test('daily recap groups by trading day ending at 17:00 America/New_York', () => {
  assert.equal(getNyCloseTradingDay('XAUUSD', NOW).tradingDate, '2026-12-02');
  // 21:00Z is before 17:00 EST (22:00Z) -> same day
  assert.equal(
    getNyCloseTradingDay('XAUUSD', Date.parse('2026-12-01T21:00:00.000Z')).tradingDate,
    '2026-12-01'
  );
  // 23:00Z is after 17:00 EST -> next trading day
  assert.equal(
    getNyCloseTradingDay('XAUUSD', Date.parse('2026-12-01T23:00:00.000Z')).tradingDate,
    '2026-12-02'
  );
});

test('recap counts wins/losses/R/TP-K per NY-close day and keeps open positions separate', () => {
  const positions: PaperPosition[] = [
    position({
      id: 'win-1201',
      status: 'TP2',
      realizedR: 2,
      closedAtIso: '2026-12-01T21:00:00.000Z',
      takeProfitConservative: 101,
      tpConservativeHit: true,
    }),
    position({
      id: 'loss-1202',
      status: 'SL',
      realizedR: -1,
      closedAtIso: '2026-12-01T23:00:00.000Z',
    }),
    position({
      id: 'win-1202',
      status: 'TP2',
      realizedR: 1,
      closedAtIso: '2026-12-02T10:00:00.000Z',
    }),
    position({
      id: 'open-1201',
      status: 'OPEN',
      openedAtIso: '2026-12-01T02:56:36.167Z',
    }),
  ];

  const rows = summarizePaperByDay(positions, 'XAUUSD', { nowMs: NOW, limit: 10 });
  assert.equal(rows.length, 2);

  const [dec2, dec1] = rows;
  assert.equal(dec2.tradingDate, '2026-12-02');
  assert.equal(dec2.closedCount, 2);
  assert.equal(dec2.wins, 1);
  assert.equal(dec2.losses, 1);
  assert.equal(dec2.winRatePct, 50);
  assert.equal(dec2.totalR, 0);
  assert.equal(dec2.openCount, 0);

  assert.equal(dec1.tradingDate, '2026-12-01');
  assert.equal(dec1.closedCount, 1);
  assert.equal(dec1.wins, 1);
  assert.equal(dec1.losses, 0);
  assert.equal(dec1.winRatePct, 100);
  assert.equal(dec1.totalR, 2);
  assert.equal(dec1.tpConservativeEligible, 1);
  assert.equal(dec1.tpConservativeHits, 1);
  assert.equal(dec1.openCount, 1);
});

test('recap always shows the current NY-close trading day even with no trades', () => {
  const rows = summarizePaperByDay([], 'BTCUSDT', { nowMs: NOW });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].tradingDate, '2026-12-02');
  assert.equal(rows[0].closedCount, 0);
  assert.equal(rows[0].winRatePct, null);
  assert.equal(rows[0].openCount, 0);
});

test('invalid closedAtIso falls back to openedAtIso instead of dropping the trade', () => {
  const rows = summarizePaperByDay(
    [
      position({
        id: 'bad-iso',
        status: 'SL',
        realizedR: -1,
        openedAtIso: '2026-12-01T10:00:00.000Z',
        closedAtIso: 'not-a-date',
      }),
    ],
    'XAUUSD',
    { nowMs: NOW, limit: 10 }
  );
  const dec1 = rows.find((r) => r.tradingDate === '2026-12-01');
  assert.ok(dec1);
  assert.equal(dec1.closedCount, 1);
  assert.equal(dec1.losses, 1);
});

if (failures > 0) {
  console.error(`${failures} paper recap test(s) failed`);
  process.exit(1);
}
console.log('paper recap tests passed');
