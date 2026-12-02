import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateSignalForExecution } from '../server/execution/guard';
import type {
  ExecutionSessionInfo,
  SignalValidationInput,
} from '../src/types/executionGuard';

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

const SESSION: ExecutionSessionInfo = {
  sessionId: 'session-1300',
  startupWatermarkUtcIso: '2026-12-02T13:00:00.000Z',
  activatedAtUtcIso: '2026-12-02T13:00:00.000Z',
  active: true,
  createdAtIso: '2026-12-02T13:00:00.000Z',
  endedAtIso: null,
};

function input(overrides: Partial<SignalValidationInput> = {}): SignalValidationInput {
  return {
    signalId: 'SIG-1315',
    instrument: 'XAUUSD',
    direction: 'BUY',
    eventUtcIso: '2026-12-02T13:15:00.000Z',
    basis: 'TICK',
    feedLive: true,
    accountDemo: true,
    ...overrides,
  };
}

await test('Guard rejects a 08:00 signal when JINI starts at 13:00', () => {
  const result = evaluateSignalForExecution(
    input({ signalId: 'SIG-0800', eventUtcIso: '2026-12-02T08:00:00.000Z' }),
    SESSION,
    { nowUtcIso: '2026-12-02T13:10:00.000Z' }
  );
  assert.equal(result.valid, false);
  assert.equal(result.status, 'OLD_SIGNAL_REJECTED');
  assert.equal(result.code, 'SIGNAL_BEFORE_STARTUP');
});

await test('Guard rejects a 12:59 signal (one minute before startup)', () => {
  const result = evaluateSignalForExecution(
    input({ signalId: 'SIG-1259', eventUtcIso: '2026-12-02T12:59:00.000Z' }),
    SESSION,
    { nowUtcIso: '2026-12-02T13:10:00.000Z' }
  );
  assert.equal(result.valid, false);
  assert.equal(result.code, 'SIGNAL_BEFORE_STARTUP');
});

await test('Guard rejects a signal exactly at the startup watermark (must be strictly newer)', () => {
  const result = evaluateSignalForExecution(
    input({ signalId: 'SIG-1300', eventUtcIso: '2026-12-02T13:00:00.000Z' }),
    SESSION,
    { nowUtcIso: '2026-12-02T13:10:00.000Z' }
  );
  assert.equal(result.valid, false);
  assert.equal(result.code, 'SIGNAL_BEFORE_STARTUP');
});

await test('Guard validates a new 13:15 signal', () => {
  const result = evaluateSignalForExecution(input(), SESSION, {
    nowUtcIso: '2026-12-02T13:16:00.000Z',
  });
  assert.equal(result.valid, true);
  assert.equal(result.readyForExecution, true);
  assert.equal(result.status, 'READY_FOR_EXECUTION');
  assert.equal(result.code, 'VALIDATION_PASSED');
});

await test('Guard rejects a candle that closed before startup even if the signal event is new', () => {
  const result = evaluateSignalForExecution(
    input({
      signalId: 'SIG-CANDLE-OLD',
      basis: 'CLOSED_CANDLE',
      eventUtcIso: '2026-12-02T13:15:00.000Z',
      candleClosedAtUtcIso: '2026-12-02T12:55:00.000Z',
    }),
    SESSION,
    { nowUtcIso: '2026-12-02T13:16:00.000Z' }
  );
  assert.equal(result.valid, false);
  assert.equal(result.code, 'CANDLE_BEFORE_STARTUP');
});

await test('Guard accepts a candle that closed after startup', () => {
  const result = evaluateSignalForExecution(
    input({
      signalId: 'SIG-CANDLE-NEW',
      basis: 'CLOSED_CANDLE',
      eventUtcIso: '2026-12-02T13:05:00.000Z',
      candleClosedAtUtcIso: '2026-12-02T13:05:00.000Z',
    }),
    SESSION,
    { nowUtcIso: '2026-12-02T13:06:00.000Z' }
  );
  assert.equal(result.valid, true);
});

await test('Restart creates a new watermark and rejects signals from the previous session', () => {
  const restarted: ExecutionSessionInfo = {
    sessionId: 'session-1330',
    startupWatermarkUtcIso: '2026-12-02T13:30:00.000Z',
    activatedAtUtcIso: '2026-12-02T13:30:00.000Z',
    active: true,
    createdAtIso: '2026-12-02T13:30:00.000Z',
    endedAtIso: null,
  };
  const result = evaluateSignalForExecution(input(), restarted, {
    nowUtcIso: '2026-12-02T13:31:00.000Z',
  });
  assert.equal(result.valid, false);
  assert.equal(result.code, 'SIGNAL_BEFORE_STARTUP');
});

await test('Reconnect/replay of the same signal ID is rejected as duplicate', () => {
  const result = evaluateSignalForExecution(input(), SESSION, {
    nowUtcIso: '2026-12-02T13:20:00.000Z',
    seenSignalIds: ['SIG-1315'],
  });
  assert.equal(result.valid, false);
  assert.equal(result.code, 'DUPLICATE_SIGNAL_ID');
});

await test('Future timestamps are rejected', () => {
  const result = evaluateSignalForExecution(
    input({ signalId: 'SIG-FUTURE', eventUtcIso: '2026-12-02T14:00:00.000Z' }),
    SESSION,
    { nowUtcIso: '2026-12-02T13:10:00.000Z', maxFutureSkewSec: 120 }
  );
  assert.equal(result.valid, false);
  assert.equal(result.code, 'SIGNAL_TIMESTAMP_FUTURE');
});

await test('Invalid/missing timestamps and signal IDs are rejected', () => {
  const badTime = evaluateSignalForExecution(
    input({ signalId: 'SIG-BADTIME', eventUtcIso: 'not-a-date' }),
    SESSION,
    { nowUtcIso: '2026-12-02T13:10:00.000Z' }
  );
  assert.equal(badTime.code, 'SIGNAL_TIMESTAMP_INVALID');

  const noId = evaluateSignalForExecution(
    input({ signalId: '   ' }),
    SESSION,
    { nowUtcIso: '2026-12-02T13:10:00.000Z' }
  );
  assert.equal(noId.code, 'SIGNAL_ID_MISSING');
});

await test('Feed-off and non-Demo account block execution', () => {
  const feedOff = evaluateSignalForExecution(
    input({ signalId: 'SIG-FEEDOFF', feedLive: false }),
    SESSION,
    { nowUtcIso: '2026-12-02T13:20:00.000Z' }
  );
  assert.equal(feedOff.valid, false);
  assert.equal(feedOff.code, 'FEED_NOT_LIVE');

  const realAccount = evaluateSignalForExecution(
    input({ signalId: 'SIG-REAL', accountDemo: false }),
    SESSION,
    { nowUtcIso: '2026-12-02T13:20:00.000Z' }
  );
  assert.equal(realAccount.valid, false);
  assert.equal(realAccount.code, 'ACCOUNT_NOT_DEMO');
});

await test('No active session means no execution path', () => {
  const result = evaluateSignalForExecution(input(), null, {
    nowUtcIso: '2026-12-02T13:20:00.000Z',
  });
  assert.equal(result.valid, false);
  assert.equal(result.status, 'NO_ACTIVE_SESSION');
  assert.equal(result.code, 'NO_ACTIVE_SESSION');
});

await test('Execution ledger persists signal IDs across a new session (restart protection)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jini-guard-'));
  process.env.JINI_DATA_DIR = tmpDir;
  process.env.JINI_DB_PATH = path.join(tmpDir, 'guard-test.db');
  try {
    const store = await import('../server/execution/store');
    const session = store.startExecutionSession(new Date('2026-12-02T13:00:00Z'));
    const validation = evaluateSignalForExecution(input({ signalId: 'SIG-PERSIST' }), session, {
      nowUtcIso: '2026-12-02T13:16:00.000Z',
    });
    assert.equal(validation.valid, true);
    assert.equal(store.recordSignalValidation(input({ signalId: 'SIG-PERSIST' }), validation), true);
    assert.equal(store.hasSeenSignal('SIG-PERSIST'), true);

    const restarted = store.initializeExecutionSession(new Date('2026-12-02T13:30:00Z'));
    assert.equal(restarted.sessionId !== session.sessionId, true);
    assert.equal(store.getActiveExecutionSession()?.sessionId, restarted.sessionId);
    assert.equal(store.getActiveExecutionSession()?.startupWatermarkUtcIso, '2026-12-02T13:30:00.000Z');

    const replay = evaluateSignalForExecution(input({ signalId: 'SIG-PERSIST', eventUtcIso: '2026-12-02T13:31:00.000Z' }), restarted, {
      nowUtcIso: '2026-12-02T13:32:00.000Z',
      seenSignalIds: store.getSeenSignalIds(),
    });
    assert.equal(replay.valid, false);
    assert.equal(replay.code, 'DUPLICATE_SIGNAL_ID');
    assert.equal(store.recordSignalValidation(input({ signalId: 'SIG-PERSIST' }), replay), false);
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
  console.log('\nAll Startup Execution Guard tests passed.');
}
