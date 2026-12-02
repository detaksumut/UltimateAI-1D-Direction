import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(moduleDir, '..');

export const DATA_DIR = process.env.JINI_DATA_DIR
  ? path.resolve(process.env.JINI_DATA_DIR)
  : path.resolve(projectRoot, 'data');

export const DB_PATH = process.env.JINI_DB_PATH
  ? path.resolve(process.env.JINI_DB_PATH)
  : path.join(DATA_DIR, 'jini-market.db');

export const BACKUP_DIR = process.env.JINI_BACKUP_DIR
  ? path.resolve(process.env.JINI_BACKUP_DIR)
  : path.resolve(projectRoot, 'backups');

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_local_market_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS forecasts (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        instrument TEXT NOT NULL,
        trading_date TEXT NOT NULL,
        session_boundary TEXT NOT NULL,
        status TEXT NOT NULL,
        pre_london_snapshot TEXT,
        monitoring_updates TEXT NOT NULL DEFAULT '[]',
        eod_evaluation TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(owner_id, instrument, trading_date)
      );
      CREATE INDEX IF NOT EXISTS idx_forecasts_owner_instrument
        ON forecasts(owner_id, instrument, trading_date);

      CREATE TABLE IF NOT EXISTS bridge_configs (
        user_id TEXT PRIMARY KEY,
        gold_primary_source TEXT NOT NULL,
        btc_primary_source TEXT NOT NULL,
        spread_cost_bps REAL NOT NULL,
        slippage_cost_bps REAL NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS asia_context_snapshots (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        instrument TEXT NOT NULL,
        trading_date TEXT NOT NULL,
        direction TEXT,
        composite_score REAL,
        range_low REAL,
        range_high REAL,
        anchor_price REAL,
        coverage REAL,
        data_quality TEXT,
        evidence_json TEXT,
        timestamp_iso TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_asia_owner_instrument
        ON asia_context_snapshots(owner_id, instrument, trading_date);

      CREATE TABLE IF NOT EXISTS london_assessments (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        instrument TEXT NOT NULL,
        trading_date TEXT NOT NULL,
        direction TEXT,
        classification TEXT,
        composite_score REAL,
        direction_strength REAL,
        anchor_price REAL,
        range_low REAL,
        range_high REAL,
        invalidation_level REAL,
        coverage REAL,
        probability_status TEXT,
        evidence_json TEXT,
        assessment_timestamp TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_london_owner_instrument
        ON london_assessments(owner_id, instrument, trading_date);

      CREATE TABLE IF NOT EXISTS new_york_monitoring (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        instrument TEXT NOT NULL,
        trading_date TEXT NOT NULL,
        current_direction TEXT,
        current_composite_score REAL,
        payload_json TEXT,
        last_updated_iso TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ny_owner_instrument
        ON new_york_monitoring(owner_id, instrument, trading_date);

      CREATE TABLE IF NOT EXISTS direction_revisions (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        instrument TEXT NOT NULL,
        trading_date TEXT NOT NULL,
        forecast_id TEXT,
        previous_direction TEXT,
        new_direction TEXT,
        previous_score REAL,
        new_score REAL,
        observed_price REAL,
        trigger_rule TEXT,
        trigger_evidence_json TEXT,
        reason TEXT,
        confidence_status TEXT,
        timestamp_iso TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_revisions_owner_instrument
        ON direction_revisions(owner_id, instrument, trading_date);

      CREATE TABLE IF NOT EXISTS eod_evaluations (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        instrument TEXT NOT NULL,
        trading_date TEXT NOT NULL,
        forecast_id TEXT,
        previous_daily_close REAL,
        london_assessment_price REAL,
        actual_ny_close REAL,
        realized_daily_direction TEXT,
        forecast_to_ny_direction TEXT,
        forecast_correct INTEGER,
        realized_daily_move REAL,
        london_to_ny_move REAL,
        range_hit INTEGER,
        invalidated INTEGER,
        payload_json TEXT,
        evaluated_at_iso TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_eod_owner_instrument
        ON eod_evaluations(owner_id, instrument, trading_date);

      CREATE TABLE IF NOT EXISTS backtest_runs (
        id TEXT PRIMARY KEY,
        owner_id TEXT,
        instrument TEXT NOT NULL,
        model TEXT NOT NULL,
        params_json TEXT,
        metrics_json TEXT,
        started_at TEXT,
        finished_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS backtest_results (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        instrument TEXT NOT NULL,
        trading_date TEXT NOT NULL,
        payload_json TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_backtest_results_run ON backtest_results(run_id);

      CREATE TABLE IF NOT EXISTS big_money_events (
        id TEXT PRIMARY KEY,
        instrument TEXT NOT NULL,
        event_timestamp TEXT NOT NULL,
        prior_trend TEXT,
        counter_trend_direction TEXT,
        session TEXT,
        price_location TEXT,
        event_classification TEXT,
        event_outcome TEXT,
        duration TEXT,
        magnitude REAL,
        evidence_quality TEXT,
        payload_json TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_big_money_instrument
        ON big_money_events(instrument, event_timestamp);

      CREATE TABLE IF NOT EXISTS market_feed_audits (
        id TEXT PRIMARY KEY,
        instrument TEXT NOT NULL,
        feed_id TEXT,
        source TEXT,
        venue TEXT,
        status TEXT,
        freshness TEXT,
        data_quality TEXT,
        availability_status TEXT,
        limitations TEXT,
        captured_at TEXT NOT NULL,
        payload_json TEXT
      );

      CREATE TABLE IF NOT EXISTS historical_behavior_library (
        id TEXT PRIMARY KEY,
        instrument TEXT NOT NULL,
        pattern_key TEXT NOT NULL,
        conditions_json TEXT,
        classification TEXT,
        outcome_stats_json TEXT,
        sample_count INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_behavior_instrument
        ON historical_behavior_library(instrument, pattern_key);
    `,
  },
  {
    version: 2,
    name: 'paper_positions_server_persistence',
    sql: `
      CREATE TABLE IF NOT EXISTS paper_positions (
        id TEXT PRIMARY KEY,
        instrument TEXT NOT NULL,
        signal_key TEXT NOT NULL,
        timeframe TEXT,
        direction TEXT NOT NULL,
        status TEXT NOT NULL,
        entry REAL NOT NULL,
        stop_loss REAL NOT NULL,
        take_profit1 REAL NOT NULL,
        take_profit2 REAL NOT NULL,
        take_profit_conservative REAL,
        risk_reward TEXT,
        confidence REAL,
        setup_type TEXT,
        opened_at_iso TEXT NOT NULL,
        tp1_hit INTEGER NOT NULL DEFAULT 0,
        tp_conservative_hit INTEGER NOT NULL DEFAULT 0,
        tp_conservative_hit_at TEXT,
        closed_at_iso TEXT,
        exit_price REAL,
        realized_r REAL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_paper_instrument_signal
        ON paper_positions(instrument, signal_key);
      CREATE INDEX IF NOT EXISTS idx_paper_instrument_opened
        ON paper_positions(instrument, opened_at_iso);
    `,
  },
  {
    version: 3,
    name: 'paper_position_deletions',
    sql: `
      CREATE TABLE IF NOT EXISTS paper_position_deletions (
        instrument TEXT NOT NULL,
        signal_key TEXT NOT NULL,
        deleted_at TEXT NOT NULL,
        PRIMARY KEY (instrument, signal_key)
      );
    `,
  },
  {
    version: 4,
    name: 'bridge_config_gold_price_offset',
    sql: `
      ALTER TABLE bridge_configs ADD COLUMN gold_price_offset REAL NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 5,
    name: 'mt5_bridge_candles_and_feed_state',
    sql: `
      CREATE TABLE IF NOT EXISTS mt5_candles (
        instrument TEXT NOT NULL,
        timeframe TEXT NOT NULL,
        bucket_time INTEGER NOT NULL,
        broker_time INTEGER NOT NULL,
        open REAL NOT NULL,
        high REAL NOT NULL,
        low REAL NOT NULL,
        close REAL NOT NULL,
        tick_volume REAL,
        real_volume REAL,
        state TEXT NOT NULL,
        source_symbol TEXT NOT NULL,
        received_at_iso TEXT NOT NULL,
        updated_at_iso TEXT NOT NULL,
        PRIMARY KEY (instrument, timeframe, bucket_time)
      );
      CREATE INDEX IF NOT EXISTS idx_mt5_candles_lookup
        ON mt5_candles(instrument, timeframe, bucket_time);

      CREATE TABLE IF NOT EXISTS mt5_feed_state (
        instrument TEXT PRIMARY KEY,
        source_symbol TEXT,
        source_name TEXT,
        bridge_version TEXT,
        server_utc_offset_sec INTEGER,
        last_push_at_iso TEXT,
        last_tick_at_iso TEXT,
        last_candle_at_iso TEXT,
        status TEXT NOT NULL DEFAULT 'UNAVAILABLE',
        last_error TEXT,
        validation_passed INTEGER NOT NULL DEFAULT 0,
        validated_at_iso TEXT,
        updated_at_iso TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mt5_integrity_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instrument TEXT NOT NULL,
        kind TEXT NOT NULL,
        detail TEXT,
        created_at_iso TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mt5_integrity_instrument
        ON mt5_integrity_events(instrument, created_at_iso);
    `,
  },
  {
    version: 6,
    name: 'mt5_account_and_position_snapshots',
    sql: `
      CREATE TABLE IF NOT EXISTS mt5_account_snapshots (
        account_login INTEGER NOT NULL,
        account_server TEXT NOT NULL,
        is_demo INTEGER NOT NULL,
        trade_mode TEXT NOT NULL,
        currency TEXT,
        company TEXT,
        balance REAL,
        equity REAL,
        margin REAL,
        free_margin REAL,
        margin_level_pct REAL,
        leverage INTEGER,
        trade_allowed INTEGER NOT NULL DEFAULT 0,
        expert_trading_allowed INTEGER NOT NULL DEFAULT 0,
        source_name TEXT,
        bridge_version TEXT,
        server_time_utc_sec INTEGER,
        server_utc_offset_sec INTEGER,
        captured_at_iso TEXT NOT NULL,
        account_json TEXT NOT NULL,
        positions_json TEXT NOT NULL,
        position_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        updated_at_iso TEXT NOT NULL,
        PRIMARY KEY (account_login, account_server)
      );
      CREATE INDEX IF NOT EXISTS idx_mt5_account_captured
        ON mt5_account_snapshots(captured_at_iso DESC);
    `,
  },
  {
    version: 7,
    name: 'startup_execution_guard_sessions_and_ledger',
    sql: `
      CREATE TABLE IF NOT EXISTS execution_sessions (
        session_id TEXT PRIMARY KEY,
        startup_watermark_utc_iso TEXT NOT NULL,
        activated_at_utc_iso TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at_iso TEXT NOT NULL,
        ended_at_iso TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_execution_sessions_active
        ON execution_sessions(active, created_at_iso DESC);

      CREATE TABLE IF NOT EXISTS execution_signal_ledger (
        signal_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        instrument TEXT NOT NULL,
        direction TEXT NOT NULL,
        event_utc_iso TEXT NOT NULL,
        status TEXT NOT NULL,
        code TEXT NOT NULL,
        reason TEXT,
        created_at_iso TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_execution_ledger_session
        ON execution_signal_ledger(session_id, created_at_iso);
    `,
  },
  {
    version: 8,
    name: 'execution_orders_demo_bridge',
    sql: `
      CREATE TABLE IF NOT EXISTS execution_orders (
        order_id TEXT PRIMARY KEY,
        signal_id TEXT,
        session_id TEXT,
        instrument TEXT NOT NULL,
        broker_symbol TEXT,
        side TEXT NOT NULL,
        volume REAL NOT NULL,
        dry_run INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL,
        retcode INTEGER,
        comment TEXT,
        execution_price REAL,
        ticket INTEGER,
        request_json TEXT,
        result_json TEXT,
        created_at_iso TEXT NOT NULL,
        updated_at_iso TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_execution_orders_created
        ON execution_orders(created_at_iso DESC);
      CREATE INDEX IF NOT EXISTS idx_execution_orders_signal
        ON execution_orders(signal_id);
    `,
  },
  {
    version: 9,
    name: 'execution_emergency_stop_state',
    sql: `
      CREATE TABLE IF NOT EXISTS execution_runtime_state (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at_iso TEXT NOT NULL
      );
    `,
  },
];

let connection: Database.Database | null = null;

function applyMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS database_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM database_migrations')
    .all() as Array<{ version: number }>;
  const applied = new Set(appliedRows.map((row) => row.version));
  const insert = db.prepare(
    'INSERT INTO database_migrations (version, name, applied_at) VALUES (?, ?, ?)'
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    const run = db.transaction(() => {
      db.exec(migration.sql);
      insert.run(migration.version, migration.name, new Date().toISOString());
    });
    run();
  }
}

export function getDb(): Database.Database {
  if (connection) return connection;
  ensureDir(DATA_DIR);
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  applyMigrations(db);
  connection = db;
  return connection;
}

export function closeDb(): void {
  if (connection) {
    try {
      connection.close();
    } catch {
      // ignore close errors
    }
    connection = null;
  }
}

export function getDbStatus(): {
  dbPath: string;
  dataDir: string;
  backupDir: string;
  exists: boolean;
  sizeBytes: number;
  migrationVersions: number[];
} {
  const db = getDb();
  const rows = db
    .prepare('SELECT version FROM database_migrations ORDER BY version')
    .all() as Array<{ version: number }>;
  let sizeBytes = 0;
  try {
    sizeBytes = fs.statSync(DB_PATH).size;
  } catch {
    sizeBytes = 0;
  }
  return {
    dbPath: DB_PATH,
    dataDir: DATA_DIR,
    backupDir: BACKUP_DIR,
    exists: fs.existsSync(DB_PATH),
    sizeBytes,
    migrationVersions: rows.map((row) => row.version),
  };
}

export function listTables(): string[] {
  const db = getDb();
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

export async function backupDatabase(destPath?: string): Promise<string> {
  ensureDir(BACKUP_DIR);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = destPath
    ? path.resolve(destPath)
    : path.join(BACKUP_DIR, `jini-market-${stamp}.db`);
  ensureDir(path.dirname(target));
  const db = getDb();
  await db.backup(target);
  return target;
}

export function restoreDatabase(sourcePath: string): void {
  const src = path.resolve(sourcePath);
  if (!fs.existsSync(src)) {
    throw new Error(`File backup tidak ditemukan: ${src}`);
  }
  const header = Buffer.alloc(16);
  const fd = fs.openSync(src, 'r');
  try {
    fs.readSync(fd, header, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (header.toString('utf8', 0, 15) !== 'SQLite format 3') {
    throw new Error('File yang diberikan bukan database SQLite yang valid.');
  }
  closeDb();
  ensureDir(DATA_DIR);
  fs.copyFileSync(src, DB_PATH);
  try {
    fs.rmSync(`${DB_PATH}-wal`, { force: true });
    fs.rmSync(`${DB_PATH}-shm`, { force: true });
  } catch {
    // ignore
  }
  getDb();
}
