import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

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

const MAGIC = 202611;
const NOW_ISO = () => new Date().toISOString();

let mockPositions: unknown[] = [];
let mockIsDemo = true;
let lastSubmit: Record<string, unknown> | null = null;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
  });
}

function json(res: ServerResponse, payload: unknown) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function makePosition(ticket = 900001) {
  return {
    ticket,
    identifier: ticket,
    symbol: 'XAUUSD',
    brokerSymbol: 'GOLD',
    side: 'BUY',
    volume: 0.01,
    entryPrice: 3600,
    currentPrice: 3601,
    stopLoss: 3590,
    takeProfit: 3620,
    profit: 1,
    swap: 0,
    commission: null,
    openTime: Math.floor(Date.now() / 1000) + 7200 - 60,
    magic: MAGIC,
    comment: 'JIN AI BUY',
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/api/trading/account') {
    json(res, {
      ok: true,
      account: {
        login: 318866009,
        server: 'XMGlobal-MT5 7',
        company: 'XM Global Limited',
        tradeMode: mockIsDemo ? 0 : 2,
        isDemo: mockIsDemo,
        balance: 8077.73,
        equity: 8000,
        margin: 10,
        freeMargin: 7990,
        marginLevel: 80000,
        currency: 'USD',
        leverage: 1000,
        tradeAllowed: true,
        tradeExpert: true,
        utcTime: Math.floor(Date.now() / 1000),
        serverUtcOffsetSec: 7200,
        receivedAt: NOW_ISO(),
      },
    });
    return;
  }
  if (url.pathname === '/api/trading/positions') {
    json(res, { ok: true, count: mockPositions.length, receivedAt: NOW_ISO(), positions: mockPositions });
    return;
  }
  if (url.pathname === '/api/trading/ohlc/status') {
    json(res, {
      ok: true,
      dataMode: 'MT5_LIVE',
      source: 'MT5_LOCAL_BRIDGE',
      isProxy: false,
      timeframes: { M1: { lastReceivedAt: NOW_ISO(), freshness: 'FRESH' } },
    });
    return;
  }
  if (url.pathname === '/api/trading/order/submit' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
    lastSubmit = body;
    json(res, {
      ok: true,
      orderId: `ORD-${Date.now()}`,
      status: 'ORDER_SENT',
      order: { orderId: `ORD-${Date.now()}`, status: 'ORDER_SENT' },
    });
    return;
  }
  if (url.pathname === '/api/trading/order/status') {
    const dryRun = lastSubmit?.dryRun === true;
    const orderId = url.searchParams.get('orderId') ?? 'ORD-TEST';
    json(res, {
      ok: true,
      orderId,
      bridgeConnected: true,
      status: dryRun ? 'ORDER_CHECKED' : 'ORDER_FILLED',
      order: {
        orderId,
        status: dryRun ? 'ORDER_CHECKED' : 'ORDER_FILLED',
        retcode: dryRun ? 0 : 10009,
        comment: dryRun ? 'Broker check passed' : 'Filled',
        executionPrice: 3600.5,
        ticket: 555001,
        dryRun,
      },
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: false }));
});

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = (server.address() as AddressInfo).port;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jini-c2-'));
process.env.JINI_DATA_DIR = tmpDir;
process.env.JINI_DB_PATH = path.join(tmpDir, 'c2-test.db');
process.env.JINI_9ROUTER_URL = `http://127.0.0.1:${port}`;
process.env.JINI_EXECUTION_ENABLED = '1';
process.env.JINI_EXECUTION_DRY_RUN = '1';
process.env.JINI_AUTO_EXECUTE = '1';
process.env.JINI_EXECUTION_LOT = '0.01';
process.env.JINI_EXECUTION_MAX_LOT = '0.01';
process.env.JINI_EXECUTION_MAX_OPEN_POSITIONS = '1';
process.env.JINI_EXECUTION_MAGIC = String(MAGIC);

const execution = await import('../server/execution');
const db = await import('../localDb/database');
execution.initializeExecutionSession(new Date(Date.now() - 60_000));

await test('signal executes through bridge with demo-only dry-run first', async () => {
  lastSubmit = null;
  const result = await execution.executeSignal({
    signalId: 'SIG-C2-1',
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3550,
    takeProfit: 3650,
    entry: 3600,
  });
  assert.equal(result.outcome, 'ORDER_CHECKED');
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, true);
  assert.equal(result.volume, 0.01);
  assert.ok(result.orderId);
  const submitted = lastSubmit as Record<string, unknown> | null;
  assert.ok(submitted);
  assert.equal(submitted!.accountMode, 'DEMO');
  assert.equal(submitted!.brokerSymbol, 'GOLD');
  assert.equal(submitted!.dryRun, true);
  assert.equal(submitted!.lotSize, 0.01);
});

await test('duplicate signal id is rejected by the fresh-signal guard', async () => {
  const result = await execution.executeSignal({
    signalId: 'SIG-C2-1',
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3550,
    takeProfit: 3650,
    entry: 3600,
  });
  assert.equal(result.outcome, 'GUARD_REJECTED');
  assert.equal(result.guard?.code, 'DUPLICATE_SIGNAL_ID');
});

await test('live mode sends dryRun=false with explicit DEMO account mode', async () => {
  process.env.JINI_EXECUTION_DRY_RUN = '0';
  lastSubmit = null;
  const result = await execution.executeSignal({
    signalId: 'SIG-C2-LIVE',
    instrument: 'BTCUSDT',
    side: 'SELL',
    stopLoss: 61000,
    takeProfit: 59000,
    entry: 60000,
  });
  assert.equal(result.outcome, 'ORDER_FILLED');
  assert.equal(result.dryRun, false);
  assert.equal(result.retcode, 10009);
  const submitted = lastSubmit as Record<string, unknown> | null;
  assert.ok(submitted);
  assert.equal(submitted!.brokerSymbol, 'BTCUSD');
  assert.equal(submitted!.dryRun, false);
  process.env.JINI_EXECUTION_DRY_RUN = '1';
});

await test('per-instrument lot override sends BTC 0.1 while XAUUSD stays 0.01', async () => {
  process.env.JINI_EXECUTION_LOT_BY_INSTRUMENT = '{"XAUUSD":0.01,"BTCUSDT":0.1}';
  lastSubmit = null;
  const btc = await execution.executeSignal({
    signalId: 'SIG-C2-BTC-LOT',
    instrument: 'BTCUSDT',
    side: 'BUY',
    stopLoss: 58000,
    takeProfit: 62000,
    entry: 60000,
  });
  assert.equal(btc.outcome, 'ORDER_CHECKED');
  assert.equal(btc.volume, 0.1);
  const submittedBtc = lastSubmit as Record<string, unknown> | null;
  assert.ok(submittedBtc);
  assert.equal(submittedBtc!.lotSize, 0.1);

  lastSubmit = null;
  const xau = await execution.executeSignal({
    signalId: 'SIG-C2-XAU-LOT',
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3550,
    takeProfit: 3650,
    entry: 3600,
  });
  assert.equal(xau.outcome, 'ORDER_CHECKED');
  assert.equal(xau.volume, 0.01);
  const submittedXau = lastSubmit as Record<string, unknown> | null;
  assert.ok(submittedXau);
  assert.equal(submittedXau!.lotSize, 0.01);

  delete process.env.JINI_EXECUTION_LOT_BY_INSTRUMENT;
});

await test('position cap blocks a new signal before any order is sent', async () => {
  process.env.JINI_EXECUTION_SIGNAL_IGNORE_CAP = '0';
  mockPositions = [makePosition()];
  lastSubmit = null;
  const result = await execution.executeSignal({
    signalId: 'SIG-C2-CAP',
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3550,
    takeProfit: 3650,
    entry: 3600,
  });
  assert.equal(result.outcome, 'GUARD_REJECTED');
  assert.match(result.reason, /Batas posisi JINI/);
  assert.equal(lastSubmit, null);
  mockPositions = [];
});

await test('position cap is per instrument: BTC allowed while XAUUSD is open', async () => {
  mockPositions = [makePosition()];
  lastSubmit = null;
  const result = await execution.executeSignal({
    signalId: 'SIG-C2-CAP-BTC',
    instrument: 'BTCUSDT',
    side: 'BUY',
    stopLoss: 58000,
    takeProfit: 61000,
    entry: 59500,
  });
  assert.equal(result.outcome, 'ORDER_CHECKED');
  assert.ok(lastSubmit);
  mockPositions = [];
});

await test('signalIgnoreCap lets a signal open while a JINI position is open', async () => {
  process.env.JINI_EXECUTION_SIGNAL_IGNORE_CAP = '1';
  mockPositions = [makePosition()];
  lastSubmit = null;
  const result = await execution.executeSignal({
    signalId: 'SIG-C2-CAP-BYPASS',
    instrument: 'XAUUSD',
    side: 'SELL',
    stopLoss: 3700,
    takeProfit: 3500,
    entry: 3600,
  });
  assert.equal(result.outcome, 'ORDER_CHECKED');
  assert.ok(lastSubmit);
  mockPositions = [];
  delete process.env.JINI_EXECUTION_SIGNAL_IGNORE_CAP;
});

await test('D1 trend lock rejects a weak countertrend signal', async () => {
  mockPositions = [];
  lastSubmit = null;
  const result = await execution.executeSignal({
    signalId: 'SIG-C2-D1-COUNTER',
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3550,
    takeProfit: 3650,
    entry: 3600,
    d1Bias: 'BEARISH',
    active: true,
    confidence: 60,
  });
  assert.equal(result.outcome, 'GUARD_REJECTED');
  assert.match(result.reason, /Contra-trend .* lemah/);
  assert.equal(lastSubmit, null);
});

await test('trend lock rejects an inactive signal even when with-trend', async () => {
  mockPositions = [];
  lastSubmit = null;
  const result = await execution.executeSignal({
    signalId: 'SIG-C2-D1-INACTIVE',
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3550,
    takeProfit: 3650,
    entry: 3600,
    d1Bias: 'BULLISH',
  });
  assert.equal(result.outcome, 'GUARD_REJECTED');
  assert.match(result.reason, /tidak aktif/);
  assert.equal(lastSubmit, null);
});

await test('D1 trend lock allows a strong countertrend signal (Contra)', async () => {
  mockPositions = [];
  lastSubmit = null;
  const result = await execution.executeSignal({
    signalId: 'SIG-C2-D1-CONTRA-STRONG',
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3550,
    takeProfit: 3650,
    entry: 3600,
    d1Bias: 'BEARISH',
    active: true,
    confidence: 82,
  });
  assert.equal(result.outcome, 'ORDER_CHECKED');
  assert.ok(lastSubmit);
});

await test('D1 trend lock allows a with-trend signal', async () => {
  mockPositions = [];
  lastSubmit = null;
  const result = await execution.executeSignal({
    signalId: 'SIG-C2-D1-WITH',
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3550,
    takeProfit: 3650,
    entry: 3600,
    d1Bias: 'BULLISH',
    active: true,
  });
  assert.equal(result.outcome, 'ORDER_CHECKED');
  assert.ok(lastSubmit);
});

await test('D1 trend lock blocks a sideways bias', async () => {
  mockPositions = [];
  lastSubmit = null;
  const result = await execution.executeSignal({
    signalId: 'SIG-C2-D1-SIDEWAYS',
    instrument: 'BTCUSDT',
    side: 'SELL',
    stopLoss: 61000,
    takeProfit: 58000,
    entry: 59500,
    d1Bias: 'SIDEWAYS',
    active: true,
  });
  assert.equal(result.outcome, 'GUARD_REJECTED');
  assert.match(result.reason, /abu-abu|SIDEWAYS/);
  assert.equal(lastSubmit, null);
});

await test('real account is blocked and never reaches the bridge', async () => {
  mockIsDemo = false;
  lastSubmit = null;
  const result = await execution.executeSignal({
    signalId: 'SIG-C2-REAL',
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3550,
    takeProfit: 3650,
  });
  assert.equal(result.outcome, 'GUARD_REJECTED');
  assert.match(result.reason, /REAL_ACCOUNT_BLOCKED|Demo/);
  assert.equal(lastSubmit, null);
  mockIsDemo = true;
});

await test('disabled flag returns DISABLED without order', async () => {
  process.env.JINI_EXECUTION_ENABLED = '0';
  lastSubmit = null;
  const result = await execution.executeSignal({
    signalId: 'SIG-C2-OFF',
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3550,
    takeProfit: 3650,
  });
  assert.equal(result.outcome, 'DISABLED');
  assert.equal(lastSubmit, null);
  process.env.JINI_EXECUTION_ENABLED = '1';
});

await test('EMERGENCY STOP blocks new orders and cancels the unexecuted queue', async () => {
  const activation = execution.activateEmergencyStop('test emergency stop');
  assert.equal(activation.state.active, true);
  assert.equal(execution.isEmergencyStopActive(), true);

  lastSubmit = null;
  const result = await execution.executeSignal({
    signalId: 'SIG-C2-ESTOP',
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3550,
    takeProfit: 3650,
    entry: 3600,
  });
  assert.equal(result.outcome, 'EMERGENCY_STOPPED');
  assert.equal(lastSubmit, null);

  const manual = await execution.executeManual({
    manual: true,
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3550,
    takeProfit: 3650,
  });
  assert.equal(manual.outcome, 'EMERGENCY_STOPPED');
  assert.equal(lastSubmit, null);

  const cleared = execution.clearEmergencyStop();
  assert.equal(cleared.active, false);
});

await test('manual order requires the manual marker and respects level validation', async () => {
  const noMarker = await execution.executeManual({
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3550,
    takeProfit: 3650,
  });
  assert.equal(noMarker.outcome, 'ORDER_REJECTED');

  const badLevels = await execution.executeManual({
    manual: true,
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3700,
    takeProfit: 3600,
  });
  assert.equal(badLevels.outcome, 'ORDER_REJECTED');

  lastSubmit = null;
  const ok = await execution.executeManual({
    manual: true,
    instrument: 'XAUUSD',
    side: 'BUY',
    stopLoss: 3550,
    takeProfit: 3650,
  });
  assert.equal(ok.outcome, 'ORDER_CHECKED');
  assert.ok(lastSubmit);
});

server.close();
db.closeDb();
fs.rmSync(tmpDir, { recursive: true, force: true });

if (failures > 0) {
  console.error(`\n${failures} test(s) failed.`);
  process.exitCode = 1;
} else {
  console.log('\nAll execution service tests passed.');
}
