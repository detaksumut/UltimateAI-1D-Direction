import assert from 'node:assert/strict';
import type { SmcSignalResult } from '../src/types/market';
import { computeConservativeTarget } from '../src/lib/engines/smcEngine';
import {
  advancePositions,
  summarizePaper,
  tryOpenFromSignal,
  type PaperPosition,
} from '../src/lib/paperTrading';

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

function makePosition(overrides: Partial<PaperPosition> = {}): PaperPosition {
  return {
    id: 'test-1',
    instrument: 'BTCUSDT',
    timeframe: 'M5',
    direction: 'BUY',
    entry: 100,
    stopLoss: 90,
    takeProfit1: 110,
    takeProfit2: 120,
    takeProfitConservative: 105,
    riskReward: '1 : 1.0',
    confidence: 70,
    setupType: 'STRUCTURAL_OB_FVG_RETRACEMENT',
    signalKey: 'k1',
    openedAtIso: '2026-01-01T00:00:00.000Z',
    status: 'OPEN',
    tp1Hit: false,
    tpConservativeHit: false,
    tpConservativeHitAt: null,
    closedAtIso: null,
    exitPrice: null,
    realizedR: null,
    ...overrides,
  };
}

// ---------- TP-K calculation ----------

runTest('TP-K BUY fallback 1R when no internal swing', () => {
  const r = computeConservativeTarget({
    direction: 'BUY',
    entry: 60000,
    risk: 1000,
    takeProfit1: 61500,
    internalSwings: [],
    decimals: 1,
  });
  assert.equal(r.price, 61000);
  assert.equal(r.distance, 1000);
  assert.equal(r.source, 'DEFAULT_1R');
});

runTest('TP-K SELL fallback 1R when no internal swing', () => {
  const r = computeConservativeTarget({
    direction: 'SELL',
    entry: 60000,
    risk: 1000,
    takeProfit1: 58500,
    internalSwings: [],
    decimals: 1,
  });
  assert.equal(r.price, 59000);
  assert.equal(r.distance, 1000);
  assert.equal(r.source, 'DEFAULT_1R');
});

runTest('TP-K BUY uses nearest valid internal swing (0.8R..TP1)', () => {
  const r = computeConservativeTarget({
    direction: 'BUY',
    entry: 60000,
    risk: 1000,
    takeProfit1: 61500,
    internalSwings: [60850, 61200, 60500],
    decimals: 1,
  });
  assert.equal(r.price, 60850);
  assert.equal(r.source, 'INTERNAL_SWING');
});

runTest('TP-K SELL uses nearest valid internal swing (mirrored)', () => {
  const r = computeConservativeTarget({
    direction: 'SELL',
    entry: 60000,
    risk: 1000,
    takeProfit1: 58500,
    internalSwings: [59150, 58800, 59400],
    decimals: 1,
  });
  assert.equal(r.price, 59150);
  assert.equal(r.source, 'INTERNAL_SWING');
});

runTest('TP-K ignores swings closer than 0.8R', () => {
  const r = computeConservativeTarget({
    direction: 'BUY',
    entry: 60000,
    risk: 1000,
    takeProfit1: 61500,
    internalSwings: [60300],
    decimals: 1,
  });
  assert.equal(r.price, 61000);
  assert.equal(r.source, 'DEFAULT_1R');
});

runTest('TP-K ignores swings beyond TP1', () => {
  const r = computeConservativeTarget({
    direction: 'BUY',
    entry: 60000,
    risk: 1000,
    takeProfit1: 61500,
    internalSwings: [61600],
    decimals: 1,
  });
  assert.equal(r.price, 61000);
  assert.equal(r.source, 'DEFAULT_1R');
});

runTest('TP-K clamps to TP1 - 0.2R when swing is too close to TP1', () => {
  const r = computeConservativeTarget({
    direction: 'BUY',
    entry: 60000,
    risk: 1000,
    takeProfit1: 61500,
    internalSwings: [61450],
    decimals: 1,
  });
  assert.equal(r.price, 61300);
  assert.equal(r.source, 'CLAMPED_MAX');
});

runTest('TP-K ordering invariant holds for BUY and SELL', () => {
  for (const swings of [[], [60850], [61450]]) {
    const buy = computeConservativeTarget({
      direction: 'BUY',
      entry: 60000,
      risk: 1000,
      takeProfit1: 61500,
      internalSwings: swings,
      decimals: 1,
    });
    assert.ok(buy.price > 60000 && buy.price < 61500, `BUY ${buy.price}`);
  }
  for (const swings of [[], [59150], [58550]]) {
    const sell = computeConservativeTarget({
      direction: 'SELL',
      entry: 60000,
      risk: 1000,
      takeProfit1: 58500,
      internalSwings: swings,
      decimals: 1,
    });
    assert.ok(sell.price < 60000 && sell.price > 58500, `SELL ${sell.price}`);
  }
});

// ---------- Paper trading: open + milestones ----------

function makeSignal(overrides: Partial<SmcSignalResult> = {}): SmcSignalResult {
  return {
    signal: 'BUY',
    instrument: 'BTCUSDT',
    timeframe: 'M5',
    entry: 100,
    stopLoss: 90,
    takeProfit1: 110,
    takeProfit2: 120,
    takeProfitConservative: 105,
    riskReward: '1 : 1.0',
    confidence: 70,
    setupType: 'STRUCTURAL_OB_FVG_RETRACEMENT',
    entryZone: { low: 99, high: 101, midpoint: 100, source: 'OB_FVG_CONFLUENCE' },
    ...overrides,
  } as unknown as SmcSignalResult;
}

runTest('Paper open stores TP-K from the signal', () => {
  const pos = tryOpenFromSignal(makeSignal(), []);
  assert.ok(pos);
  assert.equal(pos!.takeProfitConservative, 105);
  assert.equal(pos!.tpConservativeHit, false);
});

runTest('Paper open drops an invalid TP-K (outside entry..TP1)', () => {
  const pos = tryOpenFromSignal(makeSignal({ takeProfitConservative: 130 }), []);
  assert.ok(pos);
  assert.equal(pos!.takeProfitConservative, null);
});

runTest('TP-K alone is a milestone, not a win', () => {
  const pos = makePosition();
  const next = advancePositions([pos], 106, 106);
  assert.notEqual(next[0], pos);
  assert.equal(next[0].status, 'OPEN');
  assert.equal(next[0].tpConservativeHit, true);
  assert.equal(next[0].tp1Hit, false);
  assert.equal(next[0].realizedR, null);

  const summary = summarizePaper(next);
  assert.equal(summary.wins, 0);
  assert.equal(summary.losses, 0);
  assert.equal(summary.closedCount, 0);
  assert.equal(summary.tpConservativeHits, 1);
  assert.equal(summary.tpConservativeEligible, 1);
  assert.equal(summary.tpConservativeHitRatePct, 100);
});

runTest('TP1 hit keeps position open and preserves TP-K hit', () => {
  const next = advancePositions([makePosition()], 111, 111);
  assert.equal(next[0].status, 'OPEN');
  assert.equal(next[0].tp1Hit, true);
  assert.equal(next[0].tpConservativeHit, true);
});

runTest('TP2 closes as WIN with realized R and TP-K marked', () => {
  const next = advancePositions([makePosition()], 121, 121);
  assert.equal(next[0].status, 'TP2');
  assert.equal(next[0].realizedR, 2);
  assert.equal(next[0].tpConservativeHit, true);

  const summary = summarizePaper(next);
  assert.equal(summary.wins, 1);
  assert.equal(summary.totalR, 2);
  assert.equal(summary.tpConservativeHitRatePct, 100);
});

runTest('SL closes as LOSS; TP-K not hit stays false', () => {
  const next = advancePositions([makePosition()], 89, 89);
  assert.equal(next[0].status, 'SL');
  assert.equal(next[0].realizedR, -1);
  assert.equal(next[0].tpConservativeHit, false);

  const summary = summarizePaper(next);
  assert.equal(summary.losses, 1);
  assert.equal(summary.totalR, -1);
  assert.equal(summary.tpConservativeHits, 0);
  assert.equal(summary.tpConservativeHitRatePct, 0);
});

runTest('advancePositions keeps same reference when nothing changes', () => {
  const positions = [makePosition()];
  const next = advancePositions(positions, 100, 100);
  assert.equal(next, positions);
});

console.log('ALL_THREE_TIER_TP_TESTS_PASSED');
