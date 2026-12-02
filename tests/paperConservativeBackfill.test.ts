import assert from 'node:assert/strict';
import { deriveConservativeTarget } from '../src/lib/paperTrading';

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

test('legacy XAUUSD BUY without stored TP-K derives a valid 1R fallback', () => {
  const tpK = deriveConservativeTarget({
    instrument: 'XAUUSD',
    direction: 'BUY',
    entry: 3645.44,
    stopLoss: 3610.61,
    takeProfit1: 3693.97,
  });
  assert.equal(tpK, 3680.27);
  assert.ok(tpK !== null && tpK > 3645.44 && tpK < 3693.97);
});

test('legacy SELL without stored TP-K derives a target between entry and TP1', () => {
  const tpK = deriveConservativeTarget({
    instrument: 'BTCUSDT',
    direction: 'SELL',
    entry: 60463,
    stopLoss: 60643.1,
    takeProfit1: 59266.7,
  });
  assert.equal(tpK, 60282.9);
  assert.ok(tpK !== null && tpK < 60463 && tpK > 59266.7);
});

test('invalid levels never fabricate a TP-K', () => {
  assert.equal(
    deriveConservativeTarget({
      instrument: 'XAUUSD',
      direction: 'BUY',
      entry: 100,
      stopLoss: 100,
      takeProfit1: 110,
    }),
    null
  );
  assert.equal(
    deriveConservativeTarget({
      instrument: 'XAUUSD',
      direction: 'BUY',
      entry: 100,
      stopLoss: 90,
      takeProfit1: 100.5,
    }),
    null
  );
});

if (failures > 0) {
  console.error(`${failures} paper conservative backfill test(s) failed`);
  process.exit(1);
}
console.log('paper conservative backfill tests passed');
