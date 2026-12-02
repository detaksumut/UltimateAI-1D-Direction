import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  annotatePositions,
  classifyPositionOwnership,
  computeAccountDataStatus,
  summarizePositions,
  validateAccountPush,
  type NormalizedAccountPush,
} from '../server/mt5Account/validate';

let failures = 0;
async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`FAIL ${name}`);
    console.error(err);
  }
}

const NOW_MS = Date.parse('2026-12-02T06:00:00Z');
const NOW_SEC = Math.floor(NOW_MS / 1000);

interface PositionOptions {
  ticket?: number;
  symbol?: string;
  side?: 'BUY' | 'SELL' | number;
  volume?: number;
  entry?: number;
  current?: number;
  sl?: number;
  tp?: number;
  profit?: number;
  swap?: number;
  commission?: number | null;
  magic?: number;
  comment?: string;
  openTime?: number;
}

function mkPosition(opts: PositionOptions = {}): Record<string, unknown> {
  return {
    ticket: opts.ticket ?? 1001,
    symbol: opts.symbol ?? 'GOLD',
    side: opts.side ?? 'BUY',
    volume: opts.volume ?? 0.10,
    entryPrice: opts.entry ?? 3600.5,
    currentPrice: opts.current ?? 3601.25,
    stopLoss: opts.sl ?? 3590,
    takeProfit: opts.tp ?? 3620,
    floatingProfit: opts.profit ?? 7.5,
    swap: opts.swap ?? -0.12,
    commission: opts.commission === undefined ? -0.35 : opts.commission,
    openTime: opts.openTime ?? NOW_SEC - 600,
    magicNumber: opts.magic ?? 0,
    comment: opts.comment ?? 'manual',
  };
}

function mkPush(positions: Record<string, unknown>[], overrides: Record<string, unknown> = {}) {
  const { account, ...rest } = overrides;
  return {
    account: {
      login: 12345678,
      server: 'XMGlobal-MT5 4',
      company: 'XM Global',
      isDemo: true,
      tradeMode: 'DEMO',
      currency: 'USD',
      balance: 10000,
      equity: 10012.34,
      margin: 120.5,
      freeMargin: 9891.84,
      marginLevelPct: 8307.3,
      leverage: 500,
      tradeAllowed: true,
      expertTradingAllowed: true,
      ...(account as Record<string, unknown> | undefined),
    },
    positions,
    serverTime: NOW_SEC + 7200,
    utcTime: NOW_SEC,
    serverUtcOffsetSec: 7200,
    sourceName: 'XM MT5 XM Global',
    bridgeVersion: 'jini-bridge-ea/1.1',
    ...rest,
  };
}

function expectOk(
  result: ReturnType<typeof validateAccountPush>
): NormalizedAccountPush {
  assert.equal(result.ok, true, result.errors.join(' | '));
  assert.ok(result.value);
  return result.value!;
}

await test('C1 reads one GOLD position with broker values preserved', () => {
  const result = validateAccountPush(
    mkPush([mkPosition({ ticket: 555001, magic: 0 })]),
    { nowUtcSec: NOW_SEC }
  );
  const value = expectOk(result);
  assert.equal(value.account.login, 12345678);
  assert.equal(value.account.server, 'XMGlobal-MT5 4');
  assert.equal(value.account.isDemo, true);
  assert.equal(value.account.balance, 10000);
  assert.equal(value.account.equity, 10012.34);
  assert.equal(value.account.leverage, 500);
  assert.equal(value.positions.length, 1);
  const p = value.positions[0];
  assert.equal(p.ticket, 555001);
  assert.equal(p.symbol, 'GOLD');
  assert.equal(p.instrument, 'XAUUSD');
  assert.equal(p.side, 'BUY');
  assert.equal(p.volume, 0.1);
  assert.equal(p.entryPrice, 3600.5);
  assert.equal(p.currentPrice, 3601.25);
  assert.equal(p.stopLoss, 3590);
  assert.equal(p.takeProfit, 3620);
  assert.equal(p.floatingProfit, 7.5);
  assert.equal(p.swap, -0.12);
  assert.equal(p.commission, -0.35);
  assert.equal(p.magicNumber, 0);
  assert.equal(p.openTimeBrokerSec, NOW_SEC - 600);
  assert.equal(
    p.openTimeUtcIso,
    new Date((NOW_SEC - 600 - 7200) * 1000).toISOString()
  );
});

await test('C1 hedge account keeps BUY and SELL on the same symbol as separate tickets', () => {
  const result = validateAccountPush(
    mkPush([
      mkPosition({ ticket: 9001, symbol: 'GOLD', side: 'BUY', magic: 0 }),
      mkPosition({ ticket: 9002, symbol: 'GOLD', side: 'SELL', magic: 0 }),
    ]),
    { nowUtcSec: NOW_SEC }
  );
  const value = expectOk(result);
  assert.equal(value.positions.length, 2);
  assert.deepEqual(
    value.positions.map((p) => [p.ticket, p.side]),
    [
      [9001, 'BUY'],
      [9002, 'SELL'],
    ]
  );
});

await test('C1 keeps multiple tickets and never merges positions by symbol', () => {
  const result = validateAccountPush(
    mkPush([
      mkPosition({ ticket: 1, symbol: 'GOLD', magic: 0 }),
      mkPosition({ ticket: 2, symbol: 'GOLD', magic: 0 }),
      mkPosition({ ticket: 3, symbol: 'BTCUSD', magic: 0 }),
    ]),
    { nowUtcSec: NOW_SEC }
  );
  const value = expectOk(result);
  assert.equal(value.positions.length, 3);
  assert.deepEqual(
    value.positions.map((p) => p.ticket),
    [1, 2, 3]
  );
});

await test('C1 classifies manual vs JINI vs foreign positions by magic number only', () => {
  assert.equal(classifyPositionOwnership(0, [777]).ownership, 'MANUAL');
  assert.equal(classifyPositionOwnership(777, [777]).ownership, 'JINI');
  assert.equal(classifyPositionOwnership(999, [777]).ownership, 'FOREIGN');
  assert.equal(classifyPositionOwnership(null, [777]).ownership, 'UNKNOWN');

  const result = validateAccountPush(
    mkPush([
      mkPosition({ ticket: 10, symbol: 'GOLD', magic: 777 }),
      mkPosition({ ticket: 11, symbol: 'GOLD', magic: 0 }),
      mkPosition({ ticket: 12, symbol: 'GOLD', magic: 999 }),
    ]),
    { nowUtcSec: NOW_SEC }
  );
  const value = expectOk(result);
  const annotated = annotatePositions(value.positions, [777]);
  assert.deepEqual(
    annotated.map((p) => [p.ticket, p.ownership, p.jiniManaged]),
    [
      [10, 'JINI', true],
      [11, 'MANUAL', false],
      [12, 'FOREIGN', false],
    ]
  );
  const summary = summarizePositions(annotated);
  assert.equal(summary.total, 3);
  assert.equal(summary.jini, 1);
  assert.equal(summary.manual, 1);
  assert.equal(summary.foreign, 1);
  assert.equal(summary.commission, -1.05);
  const unknownCommission = summarizePositions([
    { ...annotated[0], ticket: 13, commission: null },
  ]);
  assert.equal(unknownCommission.commission, null);
});

await test('C1 rejects duplicate tickets and invalid volumes instead of inventing data', () => {
  const dup = validateAccountPush(
    mkPush([
      mkPosition({ ticket: 42, symbol: 'GOLD' }),
      mkPosition({ ticket: 42, symbol: 'BTCUSD' }),
    ]),
    { nowUtcSec: NOW_SEC }
  );
  assert.equal(dup.ok, false);
  assert.ok(dup.errors.some((e) => e.includes('duplikat')));

  const zeroVol = validateAccountPush(
    mkPush([mkPosition({ ticket: 43, volume: 0 })]),
    { nowUtcSec: NOW_SEC }
  );
  assert.equal(zeroVol.ok, false);
  assert.ok(zeroVol.errors.some((e) => e.includes('volume')));
});

await test('C1 rejects non-Demo/real accounts (demo-only guard)', () => {
  const result = validateAccountPush(
    mkPush([mkPosition()], {
      account: {
        login: 99887766,
        server: 'XMGlobal-MT5 Real',
        isDemo: false,
        tradeMode: 'REAL',
      },
    }),
    { nowUtcSec: NOW_SEC, demoOnly: true }
  );
  assert.equal(result.ok, false);
  assert.equal(result.blockedReason, 'REAL_ACCOUNT_BLOCKED');
  assert.equal(result.value, null);
});

await test('C1 rejects account/server mismatch', () => {
  const result = validateAccountPush(mkPush([mkPosition()]), {
    nowUtcSec: NOW_SEC,
    expectedAccount: 11112222,
    expectedServer: 'XMGlobal-MT5 4',
  });
  assert.equal(result.ok, false);
  assert.equal(result.blockedReason, 'ACCOUNT_MISMATCH');
  assert.ok(result.errors.some((e) => e.includes('Account mismatch')));
});

await test('C1 computes LIVE/STALE/UNAVAILABLE and real-account status honestly', () => {
  const snapshot = {
    accountLogin: 12345678,
    accountServer: 'XMGlobal-MT5 4',
    isDemo: true,
    capturedAtIso: new Date(NOW_MS).toISOString(),
  };
  const live = computeAccountDataStatus(snapshot, {
    nowMs: NOW_MS + 10_000,
    staleThresholdSec: 30,
  });
  assert.equal(live.status, 'LIVE');
  assert.equal(live.valid, true);

  const stale = computeAccountDataStatus(snapshot, {
    nowMs: NOW_MS + 60_000,
    staleThresholdSec: 30,
  });
  assert.equal(stale.status, 'STALE');
  assert.equal(stale.valid, false);

  const unavailable = computeAccountDataStatus(null);
  assert.equal(unavailable.status, 'UNAVAILABLE');

  const real = computeAccountDataStatus(
    { ...snapshot, isDemo: false },
    { nowMs: NOW_MS, staleThresholdSec: 30 }
  );
  assert.equal(real.status, 'REAL_ACCOUNT_BLOCKED');

  const mismatch = computeAccountDataStatus(snapshot, {
    nowMs: NOW_MS,
    staleThresholdSec: 30,
    expectedAccount: 1,
  });
  assert.equal(mismatch.status, 'ACCOUNT_MISMATCH');
});

await test('C1 feed disconnect/reconnect: stale snapshot recovers only on a new push', () => {
  const snapshot = {
    accountLogin: 12345678,
    accountServer: 'XMGlobal-MT5 4',
    isDemo: true,
    capturedAtIso: new Date(NOW_MS).toISOString(),
  };
  assert.equal(
    computeAccountDataStatus(snapshot, { nowMs: NOW_MS + 5_000, staleThresholdSec: 30 }).status,
    'LIVE'
  );
  assert.equal(
    computeAccountDataStatus(snapshot, { nowMs: NOW_MS + 40_000, staleThresholdSec: 30 }).status,
    'STALE'
  );
  const reconnected = {
    ...snapshot,
    capturedAtIso: new Date(NOW_MS + 40_000).toISOString(),
  };
  assert.equal(
    computeAccountDataStatus(reconnected, {
      nowMs: NOW_MS + 41_000,
      staleThresholdSec: 30,
    }).status,
    'LIVE'
  );
});

await test('C1 maps GOLD/BTCUSD, keeps unmapped ETHUSD, and never fakes commission', () => {
  const result = validateAccountPush(
    mkPush([
      mkPosition({ ticket: 8001, symbol: 'GOLD', commission: null }),
      mkPosition({ ticket: 8002, symbol: 'BTCUSD', commission: null }),
      mkPosition({ ticket: 8003, symbol: 'ETHUSD', commission: null }),
    ]),
    { nowUtcSec: NOW_SEC }
  );
  const value = expectOk(result);
  assert.deepEqual(
    value.positions.map((p) => [p.ticket, p.symbol, p.instrument]),
    [
      [8001, 'GOLD', 'XAUUSD'],
      [8002, 'BTCUSD', 'BTCUSDT'],
      [8003, 'ETHUSD', null],
    ]
  );
  assert.ok(value.positions.every((p) => p.commission === null));
  assert.equal(summarizePositions(annotatePositions(value.positions, [])).commission, null);
});

await test('C1 closed positions disappear because each snapshot fully replaces the previous list', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jini-c1-store-'));
  process.env.JINI_DATA_DIR = tmpDir;
  process.env.JINI_DB_PATH = path.join(tmpDir, 'c1-test.db');
  try {
    const { saveAccountSnapshot, getLatestAccountSnapshot } = await import(
      '../server/mt5Account/store'
    );
    const first = validateAccountPush(
      mkPush([
        mkPosition({ ticket: 7001, symbol: 'GOLD' }),
        mkPosition({ ticket: 7002, symbol: 'BTCUSD' }),
      ]),
      { nowUtcSec: NOW_SEC }
    );
    expectOk(first);
    saveAccountSnapshot(first.value!, new Date(NOW_MS).toISOString());

    const second = validateAccountPush(
      mkPush([mkPosition({ ticket: 7001, symbol: 'GOLD' })]),
      { nowUtcSec: NOW_SEC + 10 }
    );
    expectOk(second);
    saveAccountSnapshot(second.value!, new Date(NOW_MS + 10_000).toISOString());

    const latest = getLatestAccountSnapshot();
    assert.ok(latest);
    assert.equal(latest!.positions.length, 1);
    assert.equal(latest!.positions[0].ticket, 7001);
  } finally {
    const { closeDb } = await import('../localDb/database');
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

if (failures > 0) {
  console.error(`\n${failures} test(s) failed.`);
  process.exitCode = 1;
} else {
  console.log('\nAll Stage C1 account/position tests passed.');
}
