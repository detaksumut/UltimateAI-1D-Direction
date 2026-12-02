import type {
  BridgeConfig,
  DailyForecastRecord,
  Instrument,
  MonitoringUpdateItem,
} from '../src/types/market';
import {
  deriveConservativeTarget,
  type PaperPosition,
} from '../src/lib/paperTrading';
import { getDb } from './database';

type ForecastRow = {
  id: string;
  owner_id: string;
  instrument: string;
  trading_date: string;
  session_boundary: string;
  status: string;
  pre_london_snapshot: string | null;
  monitoring_updates: string | null;
  eod_evaluation: string | null;
};

function safeParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toRecord(row: ForecastRow): DailyForecastRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    instrument: row.instrument as Instrument,
    tradingDate: row.trading_date,
    sessionBoundary: row.session_boundary as DailyForecastRecord['sessionBoundary'],
    preLondonSnapshot: safeParse(row.pre_london_snapshot, {
      direction: 'INSUFFICIENT_DATA',
      rangeLow: 0,
      rangeHigh: 0,
      invalidationLevel: 0,
      calibratedProbability: 0,
      anchorPrice: 0,
      dataCompletenessPct: 0,
      priceResponseState: 'UNAVAILABLE',
      factorsSummary: '',
      lockedAtIso: new Date(0).toISOString(),
    }),
    monitoringUpdates: safeParse<MonitoringUpdateItem[]>(row.monitoring_updates, []),
    eodEvaluation: row.eod_evaluation
      ? safeParse(row.eod_evaluation, undefined as unknown as DailyForecastRecord['eodEvaluation'])
      : undefined,
    status: row.status as DailyForecastRecord['status'],
  };
}

const safeNum = (v: number, fallback = 0): number => (Number.isFinite(v) ? v : fallback);
const clampPct = (v: number): number => Math.min(100, Math.max(0, safeNum(v, 0)));

export function listForecasts(ownerId: string, instrument: Instrument): DailyForecastRecord[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM forecasts
       WHERE owner_id = ? AND instrument = ?
       ORDER BY trading_date DESC
       LIMIT 80`
    )
    .all(ownerId, instrument) as ForecastRow[];
  return rows.map(toRecord);
}

export function getForecastById(id: string): DailyForecastRecord | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM forecasts WHERE id = ?').get(id) as
    | ForecastRow
    | undefined;
  return row ? toRecord(row) : null;
}

export interface LockForecastInput {
  ownerId: string;
  instrument: Instrument;
  tradingDate: string;
  sessionBoundary: DailyForecastRecord['sessionBoundary'];
  preLondonSnapshot: DailyForecastRecord['preLondonSnapshot'];
}

export function lockForecast(input: LockForecastInput): string {
  const db = getDb();
  const safeUid = input.ownerId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  const docId = `${safeUid}_${input.instrument}_${input.tradingDate}`;

  const existing = db.prepare('SELECT id FROM forecasts WHERE id = ?').get(docId);
  if (existing) {
    throw new Error(
      `Prediksi Pre-London untuk ${input.instrument} tanggal ${input.tradingDate} sudah terkunci permanen dan tidak boleh ditimpa.`
    );
  }

  const snap = input.preLondonSnapshot;
  const nowIso = new Date().toISOString();
  const normalized = {
    direction: snap.direction,
    rangeLow: safeNum(snap.rangeLow),
    rangeHigh: safeNum(snap.rangeHigh),
    invalidationLevel: safeNum(snap.invalidationLevel),
    calibratedProbability: clampPct(snap.calibratedProbability),
    anchorPrice: safeNum(snap.anchorPrice),
    dataCompletenessPct: clampPct(snap.dataCompletenessPct),
    priceResponseState: String(snap.priceResponseState || 'UNAVAILABLE').slice(0, 64),
    factorsSummary: String(snap.factorsSummary || '').slice(0, 500),
    lockedAtIso: String(snap.lockedAtIso || nowIso).slice(0, 40),
  };

  db.prepare(
    `INSERT INTO forecasts (
       id, owner_id, instrument, trading_date, session_boundary, status,
       pre_london_snapshot, monitoring_updates, eod_evaluation, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'LOCKED_PRE_LONDON', ?, '[]', NULL, ?, ?)`
  ).run(
    docId,
    input.ownerId,
    input.instrument,
    input.tradingDate,
    input.sessionBoundary,
    JSON.stringify(normalized),
    nowIso,
    nowIso
  );

  return docId;
}

export function appendMonitoringUpdate(
  forecastId: string,
  nextUpdate: MonitoringUpdateItem
): DailyForecastRecord {
  const db = getDb();
  const row = db.prepare('SELECT * FROM forecasts WHERE id = ?').get(forecastId) as
    | ForecastRow
    | undefined;
  if (!row) {
    throw new Error(`Forecast ${forecastId} tidak ditemukan.`);
  }
  if (row.status === 'EVALUATED_EOD') {
    throw new Error('Forecast sudah dievaluasi EOD; monitoring tidak dapat ditambahkan.');
  }
  const current = safeParse<MonitoringUpdateItem[]>(row.monitoring_updates, []);
  const appended = [...current, nextUpdate];
  db.prepare(
    `UPDATE forecasts
     SET monitoring_updates = ?, status = 'MONITORING_LDN_NY', updated_at = ?
     WHERE id = ?`
  ).run(JSON.stringify(appended), new Date().toISOString(), forecastId);

  return getForecastById(forecastId) as DailyForecastRecord;
}

export function finalizeEodEvaluation(
  forecastId: string,
  evaluation: NonNullable<DailyForecastRecord['eodEvaluation']>
): DailyForecastRecord {
  const db = getDb();
  const row = db.prepare('SELECT * FROM forecasts WHERE id = ?').get(forecastId) as
    | ForecastRow
    | undefined;
  if (!row) {
    throw new Error(`Forecast ${forecastId} tidak ditemukan.`);
  }
  const nowIso = new Date().toISOString();
  const normalized = {
    ...evaluation,
    evaluatedAtIso: evaluation.evaluatedAtIso.slice(0, 40),
  };
  db.prepare(
    `UPDATE forecasts
     SET eod_evaluation = ?, status = 'EVALUATED_EOD', updated_at = ?
     WHERE id = ?`
  ).run(JSON.stringify(normalized), nowIso, forecastId);

  db.prepare(
    `INSERT OR REPLACE INTO eod_evaluations (
       id, owner_id, instrument, trading_date, forecast_id,
       previous_daily_close, london_assessment_price, actual_ny_close,
       realized_daily_direction, forecast_to_ny_direction, forecast_correct,
       realized_daily_move, london_to_ny_move, range_hit, invalidated,
       payload_json, evaluated_at_iso, created_at
     ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, ?, NULL, NULL, ?, ?, ?, ?, ?)`
  ).run(
    `eod_${forecastId}`,
    row.owner_id,
    row.instrument,
    row.trading_date,
    forecastId,
    normalized.actualClosePrice,
    normalized.directionCorrect ? 1 : 0,
    normalized.rangeHit ? 1 : 0,
    normalized.invalidated ? 1 : 0,
    JSON.stringify(normalized),
    normalized.evaluatedAtIso,
    nowIso
  );

  return getForecastById(forecastId) as DailyForecastRecord;
}

export function loadBridgeConfig(userId: string): BridgeConfig | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM bridge_configs WHERE user_id = ?').get(userId) as
    | {
        user_id: string;
        gold_primary_source: string;
        btc_primary_source: string;
        spread_cost_bps: number;
        slippage_cost_bps: number;
        gold_price_offset: number;
      }
    | undefined;
  if (!row) return null;
  return {
    userId: row.user_id,
    goldPrimarySource: row.gold_primary_source as BridgeConfig['goldPrimarySource'],
    btcPrimarySource: row.btc_primary_source as BridgeConfig['btcPrimarySource'],
    spreadCostBps: row.spread_cost_bps,
    slippageCostBps: row.slippage_cost_bps,
    goldPriceOffset: row.gold_price_offset ?? 0,
  };
}

export function saveBridgeConfig(
  userId: string,
  cfg: Omit<BridgeConfig, 'userId'>
): void {
  const db = getDb();
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO bridge_configs (
       user_id, gold_primary_source, btc_primary_source,
       spread_cost_bps, slippage_cost_bps, gold_price_offset, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       gold_primary_source = excluded.gold_primary_source,
       btc_primary_source = excluded.btc_primary_source,
       spread_cost_bps = excluded.spread_cost_bps,
       slippage_cost_bps = excluded.slippage_cost_bps,
       gold_price_offset = excluded.gold_price_offset,
       updated_at = excluded.updated_at`
  ).run(
    userId,
    cfg.goldPrimarySource,
    cfg.btcPrimarySource,
    cfg.spreadCostBps,
    cfg.slippageCostBps,
    cfg.goldPriceOffset ?? 0,
    nowIso,
    nowIso
  );
}

const EXPORT_TABLES = [
  'forecasts',
  'bridge_configs',
  'paper_positions',
  'asia_context_snapshots',
  'london_assessments',
  'new_york_monitoring',
  'direction_revisions',
  'eod_evaluations',
  'backtest_runs',
  'backtest_results',
  'big_money_events',
  'market_feed_audits',
  'historical_behavior_library',
  'mt5_candles',
  'mt5_feed_state',
  'mt5_integrity_events',
] as const;

export function exportDatabase(): {
  exportedAtIso: string;
  schemaVersion: number;
  tables: Record<string, unknown[]>;
} {
  const db = getDb();
  const tables: Record<string, unknown[]> = {};
  for (const table of EXPORT_TABLES) {
    tables[table] = db.prepare(`SELECT * FROM ${table}`).all() as unknown[];
  }
  const versions = db
    .prepare('SELECT MAX(version) AS v FROM database_migrations')
    .get() as { v: number | null };
  return {
    exportedAtIso: new Date().toISOString(),
    schemaVersion: versions.v ?? 0,
    tables,
  };
}

export function importDatabase(payload: {
  tables?: Record<string, unknown[]>;
}): Record<string, number> {
  const db = getDb();
  const tables = payload?.tables ?? {};
  const inserted: Record<string, number> = {};

  const run = db.transaction(() => {
    for (const table of EXPORT_TABLES) {
      const rows = tables[table];
      if (!Array.isArray(rows) || rows.length === 0) continue;
      let count = 0;
      for (const raw of rows) {
        if (!raw || typeof raw !== 'object') continue;
        const record = raw as Record<string, unknown>;
        const columns = Object.keys(record).filter((key) =>
          /^[a-z_][a-z0-9_]*$/i.test(key)
        );
        if (columns.length === 0) continue;
        const placeholders = columns.map(() => '?').join(', ');
        const values = columns.map((key) => {
          const value = record[key];
          if (value === null || value === undefined) return null;
          if (typeof value === 'object') return JSON.stringify(value);
          if (typeof value === 'boolean') return value ? 1 : 0;
          return value as string | number;
        });
        try {
          const result = db
            .prepare(
              `INSERT OR IGNORE INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`
            )
            .run(...values);
          count += result.changes;
        } catch {
          // Skip malformed / schema-mismatched legacy rows instead of aborting the import.
        }
      }
      inserted[table] = count;
    }
  });
  run();
  return inserted;
}

// ---------------------------------------------------------------------------
// Server-side paper trade persistence.
// Paper positions are stored centrally so every client (Chrome/Edge localhost
// and the OBS CEF browser source) reads the same history instead of keeping
// isolated per-browser localStorage copies. Sync is a non-destructive union:
// records with the same signalKey are merged, never dropped.
// ---------------------------------------------------------------------------

type PaperPositionRow = {
  id: string;
  instrument: string;
  signal_key: string;
  timeframe: string | null;
  direction: string;
  status: string;
  entry: number;
  stop_loss: number;
  take_profit1: number;
  take_profit2: number;
  take_profit_conservative: number | null;
  risk_reward: string | null;
  confidence: number | null;
  setup_type: string | null;
  opened_at_iso: string;
  tp1_hit: number;
  tp_conservative_hit: number;
  tp_conservative_hit_at: string | null;
  closed_at_iso: string | null;
  exit_price: number | null;
  realized_r: number | null;
};

function toPaperPosition(row: PaperPositionRow): PaperPosition {
  const instrument = row.instrument as Instrument;
  const direction = row.direction as PaperPosition['direction'];
  const status = row.status as PaperPosition['status'];
  const takeProfitConservative =
    row.take_profit_conservative ??
    (status === 'OPEN'
      ? deriveConservativeTarget({
          instrument,
          direction,
          entry: row.entry,
          stopLoss: row.stop_loss,
          takeProfit1: row.take_profit1,
        })
      : null);
  return {
    id: row.id,
    instrument,
    signalKey: row.signal_key,
    timeframe: (row.timeframe ?? 'M5') as PaperPosition['timeframe'],
    direction,
    status,
    entry: row.entry,
    stopLoss: row.stop_loss,
    takeProfit1: row.take_profit1,
    takeProfit2: row.take_profit2,
    takeProfitConservative,
    riskReward: row.risk_reward,
    confidence: row.confidence,
    setupType: row.setup_type,
    openedAtIso: row.opened_at_iso,
    tp1Hit: Boolean(row.tp1_hit) || row.status === 'TP2',
    tpConservativeHit: Boolean(row.tp_conservative_hit),
    tpConservativeHitAt: row.tp_conservative_hit_at,
    closedAtIso: row.closed_at_iso,
    exitPrice: row.exit_price,
    realizedR: row.realized_r,
  };
}

function paperKey(p: PaperPosition): string {
  return p.signalKey && p.signalKey.length > 0 ? p.signalKey : `ID:${p.id}`;
}

function terminalRank(status: PaperPosition['status']): number {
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

export function listPaperPositions(instrument: Instrument): PaperPosition[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM paper_positions
       WHERE instrument = ?
         AND signal_key NOT IN (
           SELECT signal_key FROM paper_position_deletions WHERE instrument = ?
         )
       ORDER BY opened_at_iso DESC`
    )
    .all(instrument, instrument) as PaperPositionRow[];
  return rows.map(toPaperPosition);
}

export function listDeletedPaperKeys(instrument: Instrument): string[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT signal_key FROM paper_position_deletions
       WHERE instrument = ?
       ORDER BY deleted_at DESC`
    )
    .all(instrument) as Array<{ signal_key: string }>;
  return rows.map((r) => r.signal_key);
}

/**
 * Permanently drop a single position (matched by signalKey) and record a tombstone so
 * it cannot be re-inserted by any client's union sync. Other history is untouched.
 */
export function deletePaperPosition(
  instrument: Instrument,
  signalKey: string
): { deletedKeys: string[]; positions: PaperPosition[] } {
  const db = getDb();
  const key = signalKey && signalKey.length > 0 ? signalKey : null;
  if (!key) {
    return { deletedKeys: listDeletedPaperKeys(instrument), positions: listPaperPositions(instrument) };
  }
  const nowIso = new Date().toISOString();
  const run = db.transaction(() => {
    db.prepare(
      `INSERT OR REPLACE INTO paper_position_deletions (instrument, signal_key, deleted_at)
       VALUES (?, ?, ?)`
    ).run(instrument, key, nowIso);
    db.prepare(
      `DELETE FROM paper_positions WHERE instrument = ? AND signal_key = ?`
    ).run(instrument, key);
  });
  run();
  return { deletedKeys: listDeletedPaperKeys(instrument), positions: listPaperPositions(instrument) };
}

export function syncPaperPositions(
  instrument: Instrument,
  incoming: PaperPosition[]
): PaperPosition[] {
  const db = getDb();
  const deleted = new Set(listDeletedPaperKeys(instrument));
  const existing = listPaperPositions(instrument);
  const valid = incoming.filter(
    (p) =>
      p &&
      p.instrument === instrument &&
      Number.isFinite(p.entry) &&
      !deleted.has(paperKey(p))
  );
  const merged = mergePaperPositions(existing, valid);
  const nowIso = new Date().toISOString();

  const upsert = db.prepare(
    `INSERT OR REPLACE INTO paper_positions (
       id, instrument, signal_key, timeframe, direction, status,
       entry, stop_loss, take_profit1, take_profit2, take_profit_conservative,
       risk_reward, confidence, setup_type, opened_at_iso,
       tp1_hit, tp_conservative_hit, tp_conservative_hit_at,
       closed_at_iso, exit_price, realized_r, created_at, updated_at
     ) VALUES (
       ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     )`
  );

  const run = db.transaction(() => {
    for (const p of merged) {
      upsert.run(
        p.id,
        instrument,
        paperKey(p),
        p.timeframe ?? 'M5',
        p.direction,
        p.status,
        p.entry,
        p.stopLoss,
        p.takeProfit1,
        p.takeProfit2,
        p.takeProfitConservative,
        p.riskReward,
        p.confidence,
        p.setupType,
        p.openedAtIso,
        p.tp1Hit ? 1 : 0,
        p.tpConservativeHit ? 1 : 0,
        p.tpConservativeHitAt,
        p.closedAtIso,
        p.exitPrice,
        p.realizedR,
        nowIso,
        nowIso
      );
    }
  });
  run();

  return listPaperPositions(instrument);
}
