import assert from 'node:assert/strict';
import {
  buildLocalRouterSnapshot,
  mapLocalRouterAccount,
  mapLocalRouterPositions,
} from '../server/mt5Account/localRouter';
import { buildAccountSnapshotRead } from '../server/mt5Account/read';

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

const NOW_MS = Date.parse('2026-12-02T10:03:06.918Z');
const NOW_SEC = Math.floor(NOW_MS / 1000);

const ACCOUNT = {
  login: 318866009,
  server: 'XMGlobal-MT5 7',
  company: 'XM Global Limited',
  tradeMode: 0,
  isDemo: true,
  balance: 8077.73,
  equity: 6159.38,
  margin: 458.48,
  freeMargin: 5700.9,
  marginLevel: 1343.43,
  currency: 'USD',
  leverage: 1000,
  tradeAllowed: true,
  tradeExpert: true,
  utcTime: NOW_SEC,
  serverUtcOffsetSec: 7200,
  timestamp: '2026-12-02T10:03:06Z',
  receivedAt: '2026-12-02T10:03:06.918Z',
} as const;

const POSITIONS = [
  {
    ticket: 1066898878,
    identifier: 1066898878,
    symbol: 'BTCUSDT',
    brokerSymbol: 'BTCUSD',
    side: 'SELL',
    volume: 3,
    entryPrice: 59945.8,
    currentPrice: 59718.45,
    stopLoss: 0,
    takeProfit: 0,
    profit: 682.05,
    swap: 0,
    commission: null,
    openTime: 1796191750,
    magic: 0,
    comment: '',
  },
  {
    ticket: 1066912270,
    identifier: 1066912270,
    symbol: 'BTCUSDT',
    brokerSymbol: 'BTCUSD',
    side: 'BUY',
    volume: 3,
    entryPrice: 60270.95,
    currentPrice: 59718.45,
    stopLoss: 0,
    takeProfit: 0,
    profit: -1657.5,
    swap: 0,
    commission: null,
    openTime: 1796193326,
    magic: 0,
    comment: '',
  },
  {
    ticket: 1066915275,
    identifier: 1066915275,
    symbol: 'XAUUSD',
    brokerSymbol: 'GOLD',
    side: 'SELL',
    volume: 0.3,
    entryPrice: 3597.33,
    currentPrice: 3624.33,
    stopLoss: 0,
    takeProfit: 3565.08,
    profit: -810,
    swap: 0,
    // Legacy bridges hardcode 0; adapter must treat that as unavailable.
    commission: 0,
    openTime: 1796192987,
    magic: 0,
    comment: '',
  },
];

await test('buildLocalRouterSnapshot maps account, offset and positions', () => {
  const snapshot = buildLocalRouterSnapshot({
    account: { ...ACCOUNT },
    positions: POSITIONS,
    positionsReceivedAt: ACCOUNT.receivedAt,
    nowMs: NOW_MS,
  });

  assert.ok(snapshot);
  assert.equal(snapshot!.account.login, 318866009);
  assert.equal(snapshot!.account.server, 'XMGlobal-MT5 7');
  assert.equal(snapshot!.account.isDemo, true);
  assert.equal(snapshot!.account.tradeMode, 'DEMO');
  assert.equal(snapshot!.account.margin, 458.48);
  assert.equal(snapshot!.account.freeMargin, 5700.9);
  assert.equal(snapshot!.account.marginLevelPct, 1343.43);
  assert.equal(snapshot!.account.tradeAllowed, true);
  assert.equal(snapshot!.account.expertTradingAllowed, true);
  assert.equal(snapshot!.serverUtcOffsetSec, 7200);
  assert.equal(snapshot!.serverTimeUtcSec, NOW_SEC);
  assert.equal(snapshot!.capturedAtIso, ACCOUNT.receivedAt);
  assert.equal(snapshot!.positions.length, 3);

  const byTicket = new Map(snapshot!.positions.map((p) => [p.ticket, p]));
  const btc = byTicket.get(1066898878)!;
  assert.equal(btc.symbol, 'BTCUSD');
  assert.equal(btc.instrument, 'BTCUSDT');
  assert.equal(btc.side, 'SELL');
  assert.equal(btc.magicNumber, 0);
  assert.equal(btc.commission, null);
  assert.equal(btc.openTimeBrokerSec, 1796191750);
  assert.equal(btc.openTimeUtcIso, new Date((1796191750 - 7200) * 1000).toISOString());

  const gold = byTicket.get(1066915275)!;
  assert.equal(gold.symbol, 'GOLD');
  assert.equal(gold.instrument, 'XAUUSD');
  assert.equal(gold.takeProfit, 3565.08);
  assert.equal(gold.commission, null);
});

await test('read model reports LIVE with manual-only summary', () => {
  const snapshot = buildLocalRouterSnapshot({
    account: { ...ACCOUNT },
    positions: POSITIONS,
    positionsReceivedAt: ACCOUNT.receivedAt,
    nowMs: NOW_MS,
  })!;
  const read = buildAccountSnapshotRead(snapshot, {
    nowMs: NOW_MS + 2_000,
    jiniMagics: [],
  });

  assert.equal(read.status, 'LIVE');
  assert.equal(read.ok, true);
  assert.equal(read.dataMode, 'MT5_LIVE');
  assert.equal(read.account?.login, 318866009);
  assert.equal(read.summary.total, 3);
  assert.equal(read.summary.manual, 3);
  assert.equal(read.summary.jini, 0);
  assert.equal(read.summary.buy, 1);
  assert.equal(read.summary.sell, 2);
  assert.equal(read.summary.floatingProfit, 682.05 - 1657.5 - 810);
  assert.equal(read.summary.commission, null);
  assert.ok(read.positions.every((p) => p.ownership === 'MANUAL'));
});

await test('real account is blocked and positions hidden', () => {
  const snapshot = buildLocalRouterSnapshot({
    account: { ...ACCOUNT, isDemo: false, tradeMode: 2 },
    positions: POSITIONS,
    positionsReceivedAt: ACCOUNT.receivedAt,
    nowMs: NOW_MS,
  })!;
  const read = buildAccountSnapshotRead(snapshot, { nowMs: NOW_MS + 1_000 });

  assert.equal(snapshot.account.tradeMode, 'REAL');
  assert.equal(snapshot.account.isDemo, false);
  assert.equal(read.status, 'REAL_ACCOUNT_BLOCKED');
  assert.equal(read.ok, false);
  assert.equal(read.positions.length, 0);
  assert.equal(read.summary.total, 0);
});

await test('stale positions snapshot degrades to STALE', () => {
  const snapshot = buildLocalRouterSnapshot({
    account: { ...ACCOUNT },
    positions: POSITIONS,
    positionsReceivedAt: ACCOUNT.receivedAt,
    nowMs: NOW_MS,
  })!;
  const read = buildAccountSnapshotRead(snapshot, {
    nowMs: NOW_MS + 10 * 60 * 1000,
  });

  assert.equal(read.status, 'STALE');
  assert.equal(read.dataMode, 'MT5_STALE');
  assert.equal(read.ok, false);
  // STALE keeps the last known positions visible for the operator.
  assert.equal(read.positions.length, 3);
});

await test('missing account returns null; bad/duplicate positions are skipped', () => {
  assert.equal(
    buildLocalRouterSnapshot({ account: null, positions: POSITIONS, nowMs: NOW_MS }),
    null
  );
  assert.equal(mapLocalRouterAccount(null), null);
  assert.equal(mapLocalRouterAccount({ login: 0, server: 'X' }), null);

  const withBad = [
    ...POSITIONS,
    ...POSITIONS,
    { ticket: 0, brokerSymbol: 'GOLD', side: 'BUY' },
    { ticket: 99, brokerSymbol: 'GOLD', side: 'SIDEWAYS' },
    { ticket: 100, brokerSymbol: 'GOLD', side: 'BUY' },
  ];
  const mapped = mapLocalRouterPositions(
    withBad,
    {
      login: 1,
      server: 'X',
      company: null,
      isDemo: true,
      tradeMode: 'DEMO',
      currency: 'USD',
      balance: 0,
      equity: 0,
      margin: 0,
      freeMargin: 0,
      marginLevelPct: null,
      leverage: 0,
      tradeAllowed: true,
      expertTradingAllowed: true,
    },
    7200
  );
  assert.equal(mapped.length, 4);
  assert.equal(new Set(mapped.map((p) => p.ticket)).size, mapped.length);
  assert.equal(mapped.find((p) => p.ticket === 100)?.instrument, 'XAUUSD');
});

await test('offset is derived from serverTime minus utcTime when absent', () => {
  const mapped = mapLocalRouterAccount({
    ...ACCOUNT,
    serverUtcOffsetSec: undefined,
    serverTime: NOW_SEC + 7200,
    utcTime: NOW_SEC,
  });
  assert.ok(mapped);
  assert.equal(mapped!.offsetSec, 7200);
});

if (failures > 0) {
  console.error(`\n${failures} test(s) failed.`);
  process.exitCode = 1;
} else {
  console.log('\nAll LocalRouter account/position tests passed.');
}
