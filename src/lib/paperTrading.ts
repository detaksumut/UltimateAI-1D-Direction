import type { Instrument, SmcSignalResult, Timeframe } from '../types/market';
import { computeConservativeTarget } from './engines/smcEngine';

export type PaperPositionStatus = 'OPEN' | 'TP2' | 'SL';
export type PaperDirection = 'BUY' | 'SELL';

export interface PaperPosition {
  id: string;
  instrument: Instrument;
  timeframe: Timeframe;
  direction: PaperDirection;
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfitConservative: number | null;
  riskReward: string | null;
  confidence: number | null;
  setupType: string | null;
  signalKey: string;
  openedAtIso: string;
  status: PaperPositionStatus;
  tp1Hit: boolean;
  tpConservativeHit: boolean;
  tpConservativeHitAt: string | null;
  closedAtIso: string | null;
  exitPrice: number | null;
  realizedR: number | null;
}

export interface PaperSummary {
  openCount: number;
  closedCount: number;
  wins: number;
  losses: number;
  totalR: number;
  winRatePct: number | null;
  tpConservativeHits: number;
  tpConservativeEligible: number;
  tpConservativeHitRatePct: number | null;
}

const STORAGE_PREFIX = 'ultimateai.paperPositions.v1.';
const MAX_KEPT = 120;

function storageKey(instrument: Instrument): string {
  return `${STORAGE_PREFIX}${instrument}`;
}

export function decimalsFor(instrument: Instrument): number {
  return instrument === 'XAUUSD' ? 2 : 1;
}

/**
 * Deterministic TP-K fallback for legacy OPEN positions persisted before the
 * conservative target existed (no stored value). Uses the same SMC rule as the
 * engine: 1.0R default, clamped to [0.8R, TP1 - 0.2R], validated between entry
 * and TP1. Returns null when the stored levels cannot produce a valid target.
 */
export function deriveConservativeTarget(position: {
  instrument: Instrument;
  direction: PaperDirection;
  entry: number;
  stopLoss: number;
  takeProfit1: number;
}): number | null {
  const risk = Math.abs(position.entry - position.stopLoss);
  if (!Number.isFinite(risk) || risk <= 0) return null;
  const result = computeConservativeTarget({
    direction: position.direction,
    entry: position.entry,
    risk,
    takeProfit1: position.takeProfit1,
    internalSwings: [],
    decimals: decimalsFor(position.instrument),
  });
  const valid =
    position.direction === 'BUY'
      ? result.price > position.entry && result.price < position.takeProfit1
      : result.price < position.entry && result.price > position.takeProfit1;
  return valid ? result.price : null;
}

function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fall through
  }
  return `pp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Rebuild a stored record into a consistent PaperPosition. Closed positions always
 * get realizedR recomputed from their exit price so win/loss/totalR stay in sync,
 * and open positions never keep a stale realized value.
 */
function sanitizePosition(raw: unknown, instrument: Instrument): PaperPosition | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;

  const direction = r.direction === 'BUY' || r.direction === 'SELL' ? r.direction : null;
  const status =
    r.status === 'OPEN' || r.status === 'TP2' || r.status === 'SL' ? r.status : null;
  if (!direction || !status) return null;
  if (
    !isFiniteNum(r.entry) ||
    !isFiniteNum(r.stopLoss) ||
    !isFiniteNum(r.takeProfit1) ||
    !isFiniteNum(r.takeProfit2)
  ) {
    return null;
  }

  const entry = r.entry;
  const stopLoss = r.stopLoss;
  const takeProfit1 = r.takeProfit1;
  const takeProfit2 = r.takeProfit2;
  const risk = Math.abs(entry - stopLoss);
  if (!Number.isFinite(risk) || risk <= 0) return null;

  let exitPrice: number | null = isFiniteNum(r.exitPrice) ? r.exitPrice : null;
  let realizedR: number | null = null;
  let closedAtIso: string | null = typeof r.closedAtIso === 'string' ? r.closedAtIso : null;

  const rawConservative = isFiniteNum(r.takeProfitConservative) ? r.takeProfitConservative : null;
  const conservativeValid =
    rawConservative !== null &&
    (direction === 'BUY'
      ? rawConservative > entry && rawConservative < takeProfit1
      : rawConservative < entry && rawConservative > takeProfit1);
  const takeProfitConservative = conservativeValid
    ? rawConservative
    : status === 'OPEN'
    ? deriveConservativeTarget({ instrument, direction, entry, stopLoss, takeProfit1 })
    : null;
  const tpConservativeHit =
    takeProfitConservative !== null &&
    (status === 'TP2' ? true : Boolean(r.tpConservativeHit));
  const tpConservativeHitAt =
    tpConservativeHit && typeof r.tpConservativeHitAt === 'string'
      ? r.tpConservativeHitAt
      : tpConservativeHit && closedAtIso
      ? closedAtIso
      : null;

  if (status === 'OPEN') {
    exitPrice = null;
    realizedR = null;
    closedAtIso = null;
  } else {
    if (exitPrice === null) exitPrice = status === 'TP2' ? takeProfit2 : stopLoss;
    const diff = direction === 'BUY' ? exitPrice - entry : entry - exitPrice;
    realizedR = Number((diff / risk).toFixed(2));
    if (!closedAtIso) {
      closedAtIso = typeof r.openedAtIso === 'string' ? r.openedAtIso : new Date(0).toISOString();
    }
  }

  return {
    id: typeof r.id === 'string' ? r.id : newId(),
    instrument,
    timeframe: (typeof r.timeframe === 'string' ? r.timeframe : 'M5') as Timeframe,
    direction,
    entry,
    stopLoss,
    takeProfit1,
    takeProfit2,
    takeProfitConservative,
    riskReward: typeof r.riskReward === 'string' ? r.riskReward : null,
    confidence: isFiniteNum(r.confidence) ? r.confidence : null,
    setupType: typeof r.setupType === 'string' ? r.setupType : null,
    signalKey: typeof r.signalKey === 'string' ? r.signalKey : '',
    openedAtIso: typeof r.openedAtIso === 'string' ? r.openedAtIso : new Date(0).toISOString(),
    status,
    tp1Hit: status === 'TP2' ? true : Boolean(r.tp1Hit),
    tpConservativeHit,
    tpConservativeHitAt,
    closedAtIso,
    exitPrice,
    realizedR,
  };
}

export function loadPaperPositions(instrument: Instrument): PaperPosition[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(storageKey(instrument));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const sanitized: PaperPosition[] = [];
    for (const item of parsed) {
      const position = sanitizePosition(item, instrument);
      if (position) sanitized.push(position);
    }
    try {
      window.localStorage.setItem(
        storageKey(instrument),
        JSON.stringify(sanitized.slice(0, MAX_KEPT))
      );
    } catch {
      // Ignore quota / privacy-mode failures
    }
    return sanitized;
  } catch {
    return [];
  }
}

export function savePaperPositions(instrument: Instrument, positions: PaperPosition[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      storageKey(instrument),
      JSON.stringify(positions.slice(0, MAX_KEPT))
    );
  } catch {
    // Ignore quota / privacy-mode failures
  }
}

function round(value: number, dec: number): number {
  return Number(value.toFixed(dec));
}

export function buildSignalKey(smc: SmcSignalResult): string {
  const dec = decimalsFor(smc.instrument);
  const anchor = smc.entryZone?.midpoint ?? smc.stopLoss ?? smc.entry ?? 0;
  return [
    smc.instrument,
    smc.timeframe,
    smc.signal,
    smc.setupType ?? 'NA',
    round(anchor, dec).toFixed(dec),
    round(smc.stopLoss ?? 0, dec).toFixed(dec),
    round(smc.takeProfit1 ?? 0, dec).toFixed(dec),
  ].join('|');
}

/**
 * Open one paper position from a confirmed BUY/SELL SMC signal, using exactly the
 * signal's entry / stop loss / take profit levels.
 *
 * Dedupe rules (one position per direction at a time):
 *  - Skip when the identical setup (signal key) was already handled (open or closed).
 *  - Skip when a same-direction position is still OPEN (avoids duplicate auto-opens
 *    on every tick while price drifts and the signal levels recompute).
 */
export function tryOpenFromSignal(
  smc: SmcSignalResult,
  positions: PaperPosition[]
): PaperPosition | null {
  if (smc.signal !== 'BUY' && smc.signal !== 'SELL') return null;
  if (
    smc.entry === null ||
    smc.stopLoss === null ||
    smc.takeProfit1 === null ||
    smc.takeProfit2 === null
  ) {
    return null;
  }

  const direction: PaperDirection = smc.signal;
  const planned = smc.entryZone?.midpoint ?? smc.entry;
  const risk = Math.abs(planned - smc.stopLoss);
  if (!Number.isFinite(risk) || risk <= 0) return null;

  const levelsValid =
    direction === 'BUY'
      ? smc.stopLoss < planned && smc.takeProfit1 > planned && smc.takeProfit2 >= smc.takeProfit1
      : smc.stopLoss > planned && smc.takeProfit1 < planned && smc.takeProfit2 <= smc.takeProfit1;
  if (!levelsValid) return null;

  const rawConservative = smc.takeProfitConservative;
  const conservativeValid =
    typeof rawConservative === 'number' &&
    (direction === 'BUY'
      ? rawConservative > planned && rawConservative < smc.takeProfit1
      : rawConservative < planned && rawConservative > smc.takeProfit1);
  const takeProfitConservative = conservativeValid ? (rawConservative as number) : null;

  const signalKey = buildSignalKey(smc);
  if (positions.some((p) => p.signalKey === signalKey)) return null;
  if (positions.some((p) => p.status === 'OPEN' && p.direction === direction)) return null;


  return {
    id: newId(),
    instrument: smc.instrument,
    timeframe: smc.timeframe,
    direction,
    entry: smc.entry,
    stopLoss: smc.stopLoss,
    takeProfit1: smc.takeProfit1,
    takeProfit2: smc.takeProfit2,
    takeProfitConservative,
    riskReward: smc.riskReward,
    confidence: smc.confidence,
    setupType: smc.setupType ?? null,
    signalKey,
    openedAtIso: new Date().toISOString(),
    status: 'OPEN',
    tp1Hit: false,
    tpConservativeHit: false,
    tpConservativeHitAt: null,
    closedAtIso: null,
    exitPrice: null,
    realizedR: null,
  };
}

export function rMultiple(position: PaperPosition, exitPrice: number): number {
  const risk = Math.abs(position.entry - position.stopLoss);
  if (!Number.isFinite(risk) || risk <= 0) return 0;
  const diff =
    position.direction === 'BUY' ? exitPrice - position.entry : position.entry - exitPrice;
  return Number((diff / risk).toFixed(2));
}

export function unrealizedR(position: PaperPosition, bid: number, ask: number): number {
  if (position.status !== 'OPEN') return position.realizedR ?? 0;
  const price = position.direction === 'BUY' ? bid : ask;
  if (!Number.isFinite(price) || price <= 0) return 0;
  return rMultiple(position, price);
}

/**
 * Advance open positions with the latest price. Returns the SAME array reference
 * when nothing changed so callers can avoid needless re-renders / persistence.
 */
export function advancePositions(
  positions: PaperPosition[],
  bid: number,
  ask: number
): PaperPosition[] {
  let changed = false;
  const nowIso = new Date().toISOString();

  const next = positions.map((p) => {
    if (p.status !== 'OPEN') return p;
    const price = p.direction === 'BUY' ? bid : ask;
    if (!Number.isFinite(price) || price <= 0) return p;

    const conservativeHit = (base: PaperPosition): PaperPosition =>
      p.takeProfitConservative !== null && !base.tpConservativeHit
        ? { ...base, tpConservativeHit: true, tpConservativeHitAt: nowIso }
        : base;

    const hitTp2 =
      p.direction === 'BUY' ? price >= p.takeProfit2 : price <= p.takeProfit2;
    if (hitTp2) {
      changed = true;
      return conservativeHit({
        ...p,
        status: 'TP2' as const,
        tp1Hit: true,
        closedAtIso: nowIso,
        exitPrice: p.takeProfit2,
        realizedR: rMultiple(p, p.takeProfit2),
      });
    }

    const hitSl = p.direction === 'BUY' ? price <= p.stopLoss : price >= p.stopLoss;
    if (hitSl) {
      changed = true;
      return {
        ...p,
        status: 'SL' as const,
        closedAtIso: nowIso,
        exitPrice: p.stopLoss,
        realizedR: rMultiple(p, p.stopLoss),
      };
    }

    const hitTp1 =
      p.direction === 'BUY' ? price >= p.takeProfit1 : price <= p.takeProfit1;
    if (hitTp1 && !p.tp1Hit) {
      changed = true;
      return conservativeHit({ ...p, tp1Hit: true });
    }

    const hitTpK =
      p.takeProfitConservative !== null &&
      (p.direction === 'BUY' ? price >= p.takeProfitConservative : price <= p.takeProfitConservative);
    if (hitTpK && !p.tpConservativeHit) {
      changed = true;
      return { ...p, tpConservativeHit: true, tpConservativeHitAt: nowIso };
    }

    return p;
  });

  return changed ? next : positions;
}

export function summarizePaper(positions: PaperPosition[]): PaperSummary {
  let openCount = 0;
  let wins = 0;
  let losses = 0;
  let totalR = 0;
  let tpConservativeHits = 0;
  let tpConservativeEligible = 0;
  for (const p of positions) {
    if (typeof p.takeProfitConservative === 'number' && Number.isFinite(p.takeProfitConservative)) {
      tpConservativeEligible += 1;
      if (p.tpConservativeHit) tpConservativeHits += 1;
    }
    if (p.status === 'OPEN') {
      openCount += 1;
      continue;
    }
    const r = p.realizedR;
    if (typeof r !== 'number' || !Number.isFinite(r)) continue;
    totalR += r;
    if (r > 0) wins += 1;
    else if (r < 0) losses += 1;
  }
  const closedCount = wins + losses;
  return {
    openCount,
    closedCount,
    wins,
    losses,
    totalR: Number(totalR.toFixed(2)),
    winRatePct: closedCount > 0 ? Math.round((wins / closedCount) * 100) : null,
    tpConservativeHits,
    tpConservativeEligible,
    tpConservativeHitRatePct:
      tpConservativeEligible > 0
        ? Math.round((tpConservativeHits / tpConservativeEligible) * 100)
        : null,
  };
}

// ---------------------------------------------------------------------------
// Server sync (central persistence). The browser keeps localStorage as an
// offline mirror/fallback, but the authoritative history lives on the backend
// so every client (localhost + OBS browser source) shows identical data.
// ---------------------------------------------------------------------------

function paperKey(position: PaperPosition): string {
  return position.signalKey && position.signalKey.length > 0
    ? position.signalKey
    : `ID:${position.id}`;
}

function terminalRank(status: PaperPositionStatus): number {
  return status === 'OPEN' ? 1 : 2;
}

function preferPaper(a: PaperPosition, b: PaperPosition): PaperPosition {
  const ra = terminalRank(a.status);
  const rb = terminalRank(b.status);
  if (rb > ra) return b;
  if (ra > rb) return a;
  if (a.status === 'OPEN') return a;
  const ta = a.closedAtIso ? Date.parse(a.closedAtIso) : 0;
  const tb = b.closedAtIso ? Date.parse(b.closedAtIso) : 0;
  return tb >= ta ? b : a;
}

function mergePaperOne(a: PaperPosition, b: PaperPosition): PaperPosition {
  const chosen = preferPaper(a, b);
  const other = chosen === a ? b : a;
  return {
    ...chosen,
    tp1Hit: Boolean(a.tp1Hit || b.tp1Hit) || chosen.status === 'TP2',
    tpConservativeHit: Boolean(a.tpConservativeHit || b.tpConservativeHit),
    tpConservativeHitAt:
      chosen.tpConservativeHitAt ?? other.tpConservativeHitAt ?? null,
  };
}

/** Non-destructive union of two position sets, deduped by signalKey. */
export function mergePaperPositions(
  base: PaperPosition[],
  incoming: PaperPosition[]
): PaperPosition[] {
  const map = new Map<string, PaperPosition>();
  for (const p of base) {
    const key = paperKey(p);
    map.set(key, map.has(key) ? mergePaperOne(map.get(key) as PaperPosition, p) : p);
  }
  for (const p of incoming) {
    const key = paperKey(p);
    map.set(key, map.has(key) ? mergePaperOne(map.get(key) as PaperPosition, p) : p);
  }
  return Array.from(map.values()).sort(
    (a, b) => Date.parse(b.openedAtIso) - Date.parse(a.openedAtIso)
  );
}

export async function fetchPaperPositions(
  instrument: Instrument
): Promise<PaperPosition[]> {
  const res = await fetch(`/api/paper-positions?instrument=${encodeURIComponent(instrument)}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`fetch paper positions failed (${res.status})`);
  const data = await res.json();
  return Array.isArray(data) ? (data as PaperPosition[]) : [];
}

export async function syncPaperPositions(
  instrument: Instrument,
  positions: PaperPosition[]
): Promise<PaperPosition[]> {
  const res = await fetch('/api/paper-positions/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ instrument, positions }),
  });
  if (!res.ok) throw new Error(`sync paper positions failed (${res.status})`);
  const data = await res.json();
  const merged = data && Array.isArray(data.positions) ? data.positions : [];
  return merged as PaperPosition[];
}

/** Structural equality of two position sets (order-independent by signalKey). */
export function positionsEqual(a: PaperPosition[], b: PaperPosition[]): boolean {
  if (a.length !== b.length) return false;
  const sig = (p: PaperPosition): string =>
    [
      paperKey(p),
      p.status,
      p.closedAtIso ?? '',
      p.exitPrice ?? '',
      p.realizedR ?? '',
      p.tp1Hit ? 1 : 0,
      p.tpConservativeHit ? 1 : 0,
    ].join('~');
  const sa = a.map(sig).sort();
  const sb = b.map(sig).sort();
  for (let i = 0; i < sa.length; i += 1) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

/** signalKeys that were explicitly removed on the server (tombstones). */
export async function fetchDeletedPaperKeys(
  instrument: Instrument
): Promise<string[]> {
  const res = await fetch(
    `/api/paper-positions/deletions?instrument=${encodeURIComponent(instrument)}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) throw new Error(`fetch paper deletions failed (${res.status})`);
  const data = await res.json();
  return data && Array.isArray(data.keys) ? (data.keys as string[]) : [];
}

/** Drop any locally-mirrored positions whose signalKey was deleted server-side. */
export function filterOutDeleted(
  positions: PaperPosition[],
  deletedKeys: string[]
): PaperPosition[] {
  if (deletedKeys.length === 0) return positions;
  const set = new Set(deletedKeys);
  const next = positions.filter((p) => !set.has(paperKey(p)));
  return next.length === positions.length ? positions : next;
}
