/**
 * JINI Stage C2 — execution configuration (env-driven, safe defaults).
 *
 * Defaults are deliberately conservative:
 *  - execution disabled,
 *  - dry-run true (broker check only),
 *  - 0.01 lot cap,
 *  - only XAUUSD/BTCUSDT,
 *  - max 1 open JINI position.
 */

import type { Instrument } from '../../src/types/market';
import type { ExecutionConfigView } from '../../src/types/executionOrder';
import { getNineRouterBaseUrl } from '../../src/lib/nineRouter/config';

const DEFAULT_INSTRUMENTS: Instrument[] = ['XAUUSD', 'BTCUSDT'];

const DEFAULT_BROKER_SYMBOLS: Record<string, string> = {
  XAUUSD: 'GOLD',
  BTCUSDT: 'BTCUSD',
};

export function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = String(raw).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  return fallback;
}

function envNumber(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) ? n : fallback;
}

function parseInstruments(raw: string | undefined): Instrument[] {
  if (!raw) return [...DEFAULT_INSTRUMENTS];
  const out: Instrument[] = [];
  for (const part of raw.split(',')) {
    const value = part.trim().toUpperCase();
    if (value === 'XAUUSD' || value === 'BTCUSDT') out.push(value);
  }
  return out.length > 0 ? [...new Set(out)] : [...DEFAULT_INSTRUMENTS];
}

function parseBrokerSymbols(raw: string | undefined): Record<string, string> {
  const map: Record<string, string> = { ...DEFAULT_BROKER_SYMBOLS };
  if (!raw) return map;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const [key, value] of Object.entries(parsed)) {
      const instrument = key.trim().toUpperCase();
      const symbol = String(value ?? '').trim().toUpperCase();
      if (instrument && symbol) map[instrument] = symbol;
    }
  } catch {
    // Ignore malformed JSON; safe defaults win.
  }
  return map;
}

function parseInstrumentLots(raw: string | undefined): Record<string, number> {
  const map: Record<string, number> = {};
  if (!raw) return map;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const [key, value] of Object.entries(parsed)) {
      const instrument = key.trim().toUpperCase();
      const lot = Number(value);
      if (instrument && Number.isFinite(lot) && lot > 0) map[instrument] = lot;
    }
  } catch {
    // Ignore malformed JSON; fall back to the global lot.
  }
  return map;
}

export function getExecutionConfig(): ExecutionConfigView {
  const lot = Math.max(0.01, envNumber('JINI_EXECUTION_LOT', 0.01));
  const maxLot = Math.max(0.01, envNumber('JINI_EXECUTION_MAX_LOT', 0.01));
  const maxOpenPositionsRaw = envNumber('JINI_EXECUTION_MAX_OPEN_POSITIONS', 1);
  const baseUrl = getNineRouterBaseUrl().replace(/\/+$/, '');

  return {
    enabled: envBool('JINI_EXECUTION_ENABLED', false),
    dryRun: envBool('JINI_EXECUTION_DRY_RUN', true),
    autoExecute: envBool('JINI_AUTO_EXECUTE', false),
    lot: Math.min(lot, maxLot),
    maxLot,
    lotByInstrument: parseInstrumentLots(process.env.JINI_EXECUTION_LOT_BY_INSTRUMENT),
    maxOpenPositions: Math.max(1, Math.trunc(maxOpenPositionsRaw)),
    signalIgnoreCap: envBool('JINI_EXECUTION_SIGNAL_IGNORE_CAP', false),
    contraMinConfidence: Math.max(
      0,
      Math.min(100, envNumber('JINI_EXECUTION_CONTRA_MIN_CONFIDENCE', 75))
    ),
    allowedInstruments: parseInstruments(process.env.JINI_EXECUTION_ALLOWED_INSTRUMENTS),
    magic: Math.trunc(envNumber('JINI_EXECUTION_MAGIC', 202611)),
    brokerSymbols: parseBrokerSymbols(process.env.JINI_EXECUTION_BROKER_SYMBOLS),
    baseUrl,
  };
}

/** Per-instrument lot, falling back to the global lot. */
export function lotFor(
  instrument: Instrument,
  config: ExecutionConfigView = getExecutionConfig()
): number {
  const configured = config.lotByInstrument[instrument];
  return Math.max(0.01, configured ?? config.lot);
}

/**
 * Per-instrument max lot. The global max still applies, but a configured
 * per-instrument lot is always reachable (e.g. BTC 0.1 with global max 0.01).
 */
export function maxLotFor(
  instrument: Instrument,
  config: ExecutionConfigView = getExecutionConfig()
): number {
  return Math.max(config.maxLot, lotFor(instrument, config));
}

export function brokerSymbolFor(
  instrument: Instrument,
  config: ExecutionConfigView = getExecutionConfig()
): string | null {
  return config.brokerSymbols[instrument] ?? null;
}
