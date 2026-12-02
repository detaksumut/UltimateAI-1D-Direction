/**
 * JINI Stage C2 — LocalRouter order client (submit + poll).
 *
 * The order is enqueued on LocalRouter :20200 and executed by the live MT5
 * bridge. This module only speaks HTTP; it cannot execute anything by itself.
 */

import type { ExecutionSide } from '../../src/types/executionOrder';
import type { Instrument } from '../../src/types/market';

export interface SubmitBridgeOrderInput {
  baseUrl: string;
  idempotencyKey: string;
  instrument: Instrument;
  brokerSymbol: string;
  side: ExecutionSide;
  volume: number;
  stopLoss: number | null;
  takeProfit: number | null;
  comment: string;
  dryRun: boolean;
  timeoutMs?: number;
}

export interface BridgeOrderResult {
  orderId: string | null;
  status: string;
  retcode: number | null;
  comment: string | null;
  executionPrice: number | null;
  ticket: number | null;
  dryRun: boolean | null;
  raw: Record<string, unknown> | null;
}

const TERMINAL_STATUSES = new Set([
  'ORDER_FILLED',
  'ORDER_REJECTED',
  'ORDER_EXPIRED',
  'ORDER_CHECKED',
]);

function toRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function num(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function str(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

async function requestJson(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const payload = (await response.json().catch(() => null)) as unknown;
    return toRecord(payload);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseOrder(raw: Record<string, unknown> | null): BridgeOrderResult {
  const order = toRecord(raw?.order) ?? raw ?? null;
  return {
    orderId: str(order?.orderId) ?? str(raw?.orderId),
    status: String(order?.status ?? raw?.status ?? 'UNKNOWN').toUpperCase(),
    retcode: num(order?.retcode),
    comment: str(order?.comment) ?? str(raw?.error),
    executionPrice: num(order?.executionPrice),
    ticket: num(order?.ticket ?? order?.order ?? order?.deal),
    dryRun: typeof order?.dryRun === 'boolean' ? order.dryRun : null,
    raw: order,
  };
}

export async function submitBridgeOrder(
  input: SubmitBridgeOrderInput
): Promise<BridgeOrderResult> {
  const url = `${input.baseUrl.replace(/\/+$/, '')}/api/trading/order/submit`;
  const payload = {
    idempotencyKey: input.idempotencyKey,
    side: input.side,
    instrument: input.instrument,
    brokerSymbol: input.brokerSymbol,
    symbol: input.brokerSymbol,
    mode: 'LIVE',
    accountMode: 'DEMO',
    lotSize: input.volume,
    volume: input.volume,
    stopLoss: input.stopLoss,
    takeProfit: input.takeProfit,
    comment: input.comment.slice(0, 31),
    // Explicit: LocalRouter defaults this to true, we only go live when the
    // server config has JINI_EXECUTION_DRY_RUN=false.
    dryRun: input.dryRun,
  };

  const raw = await requestJson(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    },
    input.timeoutMs ?? 6_000
  );

  if (!raw) {
    return {
      orderId: null,
      status: 'ORDER_ERROR',
      retcode: null,
      comment: 'LocalRouter tidak merespons saat submit order.',
      executionPrice: null,
      ticket: null,
      dryRun: input.dryRun,
      raw: null,
    };
  }

  const parsed = parseOrder(raw);
  if (raw.ok === false && parsed.status === 'UNKNOWN') {
    parsed.status = 'ORDER_REJECTED';
  }
  return parsed;
}

export async function getBridgeOrderStatus(
  baseUrl: string,
  orderId: string,
  timeoutMs = 3_000
): Promise<BridgeOrderResult> {
  const url = `${baseUrl.replace(/\/+$/, '')}/api/trading/order/status?orderId=${encodeURIComponent(
    orderId
  )}`;
  const raw = await requestJson(url, { method: 'GET', headers: { Accept: 'application/json' } }, timeoutMs);
  if (!raw) {
    return {
      orderId,
      status: 'ORDER_TIMEOUT',
      retcode: null,
      comment: 'Status order tidak tersedia.',
      executionPrice: null,
      ticket: null,
      dryRun: null,
      raw: null,
    };
  }
  const parsed = parseOrder(raw);
  if (!parsed.orderId) parsed.orderId = orderId;
  return parsed;
}

export async function waitForBridgeOrderResult(
  baseUrl: string,
  orderId: string,
  options: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<BridgeOrderResult> {
  const timeoutMs = options.timeoutMs ?? 9_000;
  const intervalMs = options.intervalMs ?? 400;
  const deadline = Date.now() + timeoutMs;
  let last: BridgeOrderResult | null = null;

  while (Date.now() < deadline) {
    last = await getBridgeOrderStatus(baseUrl, orderId, Math.min(2_500, deadline - Date.now()));
    if (TERMINAL_STATUSES.has(last.status)) return last;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  return (
    last ?? {
      orderId,
      status: 'ORDER_TIMEOUT',
      retcode: null,
      comment: 'Order tidak selesai dalam batas waktu.',
      executionPrice: null,
      ticket: null,
      dryRun: null,
      raw: null,
    }
  );
}
