/**
 * JINI Stage C2 — persistent audit trail for demo execution orders.
 */

import { getDb } from '../../localDb/database';
import type { ExecutionSide } from '../../src/types/executionOrder';
import type { Instrument } from '../../src/types/market';

export interface ExecutionOrderRecord {
  orderId: string;
  signalId: string | null;
  sessionId: string | null;
  instrument: Instrument;
  brokerSymbol: string | null;
  side: ExecutionSide;
  volume: number;
  dryRun: boolean;
  status: string;
  retcode: number | null;
  comment: string | null;
  executionPrice: number | null;
  ticket: number | null;
  requestJson: string | null;
  resultJson: string | null;
  createdAtIso: string;
  updatedAtIso: string;
}

interface ExecutionOrderRow {
  order_id: string;
  signal_id: string | null;
  session_id: string | null;
  instrument: string;
  broker_symbol: string | null;
  side: string;
  volume: number;
  dry_run: number;
  status: string;
  retcode: number | null;
  comment: string | null;
  execution_price: number | null;
  ticket: number | null;
  request_json: string | null;
  result_json: string | null;
  created_at_iso: string;
  updated_at_iso: string;
}

function toRecord(row: ExecutionOrderRow): ExecutionOrderRecord {
  return {
    orderId: row.order_id,
    signalId: row.signal_id,
    sessionId: row.session_id,
    instrument: row.instrument as Instrument,
    brokerSymbol: row.broker_symbol,
    side: row.side as ExecutionSide,
    volume: row.volume,
    dryRun: Boolean(row.dry_run),
    status: row.status,
    retcode: row.retcode,
    comment: row.comment,
    executionPrice: row.execution_price,
    ticket: row.ticket,
    requestJson: row.request_json,
    resultJson: row.result_json,
    createdAtIso: row.created_at_iso,
    updatedAtIso: row.updated_at_iso,
  };
}

export function saveExecutionOrder(record: ExecutionOrderRecord): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO execution_orders (
       order_id, signal_id, session_id, instrument, broker_symbol, side, volume,
       dry_run, status, retcode, comment, execution_price, ticket,
       request_json, result_json, created_at_iso, updated_at_iso
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(order_id) DO UPDATE SET
       signal_id = excluded.signal_id,
       session_id = excluded.session_id,
       instrument = excluded.instrument,
       broker_symbol = excluded.broker_symbol,
       side = excluded.side,
       volume = excluded.volume,
       dry_run = excluded.dry_run,
       status = excluded.status,
       retcode = excluded.retcode,
       comment = excluded.comment,
       execution_price = excluded.execution_price,
       ticket = excluded.ticket,
       request_json = excluded.request_json,
       result_json = excluded.result_json,
       updated_at_iso = excluded.updated_at_iso`
  ).run(
    record.orderId,
    record.signalId,
    record.sessionId,
    record.instrument,
    record.brokerSymbol,
    record.side,
    record.volume,
    record.dryRun ? 1 : 0,
    record.status,
    record.retcode,
    record.comment,
    record.executionPrice,
    record.ticket,
    record.requestJson,
    record.resultJson,
    record.createdAtIso,
    record.updatedAtIso
  );
}

export function getExecutionOrder(orderId: string): ExecutionOrderRecord | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM execution_orders WHERE order_id = ?')
    .get(orderId) as ExecutionOrderRow | undefined;
  return row ? toRecord(row) : null;
}

export function listExecutionOrders(limit = 20): ExecutionOrderRecord[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM execution_orders ORDER BY created_at_iso DESC LIMIT ?`
    )
    .all(Math.max(1, Math.min(200, Math.trunc(limit)))) as ExecutionOrderRow[];
  return rows.map(toRecord);
}

/** Flip a validated signal to EXECUTED (or record the rejection reason). */
export function markSignalExecuted(
  signalId: string,
  status: string,
  reason: string
): void {
  if (!signalId) return;
  const db = getDb();
  db.prepare(
    `UPDATE execution_signal_ledger
       SET status = ?, reason = ?
     WHERE signal_id = ?`
  ).run(status, reason, signalId);
}
