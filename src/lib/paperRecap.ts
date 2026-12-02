import type { Instrument } from '../types/market';
import {
  getDefaultSessionSchedule,
  getInstrumentTradingDayContext,
  type ConfigurableSessionSchedule,
} from './engines/trade1dEngine';
import type { PaperPosition } from './paperTrading';

/**
 * Daily recap boundary: each trading day ends at the New York close,
 * 17:00 America/New_York (DST-aware). `enableWeekendRollover: false` keeps
 * every calendar day as its own session (no weekend collapse) so crypto
 * weekend trades are not folded into Friday.
 */
const NY_CLOSE_RECAP_OVERRIDES: Partial<ConfigurableSessionSchedule> = {
  boundaryMode: 'COMEX_NY',
  boundaryTz: 'America/New_York',
  rolloverHourLocal: 17,
  rolloverMinuteLocal: 0,
  enableWeekendRollover: false,
};

function getNyCloseRecapSchedule(instrument: Instrument): ConfigurableSessionSchedule {
  return getDefaultSessionSchedule(instrument, NY_CLOSE_RECAP_OVERRIDES);
}

export interface PaperDailyRecap {
  tradingDate: string;
  nyCloseIso: string;
  closedCount: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  totalR: number;
  tpConservativeHits: number;
  tpConservativeEligible: number;
  openCount: number;
}

interface TradingDay {
  tradingDate: string;
  nyCloseIso: string;
}

export function getNyCloseTradingDay(instrument: Instrument, unixMs: number): TradingDay {
  const ctx = getInstrumentTradingDayContext(instrument, [], [], unixMs, {
    scheduleConfig: getNyCloseRecapSchedule(instrument),
  });
  return {
    tradingDate: ctx.tradingDate,
    nyCloseIso: new Date(ctx.dayEndSec * 1000).toISOString(),
  };
}

function resolveDay(instrument: Instrument, iso: string, fallbackMs: number): TradingDay {
  const parsed = Date.parse(iso);
  return getNyCloseTradingDay(
    instrument,
    Number.isFinite(parsed) ? parsed : fallbackMs
  );
}

export function summarizePaperByDay(
  positions: PaperPosition[],
  instrument: Instrument,
  options?: { nowMs?: number; limit?: number }
): PaperDailyRecap[] {
  const nowMs = options?.nowMs ?? Date.now();
  const limit = options?.limit ?? 7;
  const byDay = new Map<string, PaperDailyRecap>();

  const ensure = (day: TradingDay): PaperDailyRecap => {
    let row = byDay.get(day.tradingDate);
    if (!row) {
      row = {
        tradingDate: day.tradingDate,
        nyCloseIso: day.nyCloseIso,
        closedCount: 0,
        wins: 0,
        losses: 0,
        winRatePct: null,
        totalR: 0,
        tpConservativeHits: 0,
        tpConservativeEligible: 0,
        openCount: 0,
      };
      byDay.set(day.tradingDate, row);
    }
    return row;
  };

  for (const p of positions) {
    if (p.status === 'OPEN') {
      const day = resolveDay(instrument, p.openedAtIso, nowMs);
      ensure(day).openCount += 1;
      continue;
    }
    const r = p.realizedR;
    if (typeof r !== 'number' || !Number.isFinite(r)) continue;
    const closedMs = p.closedAtIso ? Date.parse(p.closedAtIso) : NaN;
    const day = resolveDay(
      instrument,
      Number.isFinite(closedMs) ? (p.closedAtIso as string) : p.openedAtIso,
      nowMs
    );
    const row = ensure(day);
    row.closedCount += 1;
    row.totalR += r;
    if (r > 0) row.wins += 1;
    else if (r < 0) row.losses += 1;
    if (
      typeof p.takeProfitConservative === 'number' &&
      Number.isFinite(p.takeProfitConservative)
    ) {
      row.tpConservativeEligible += 1;
      if (p.tpConservativeHit) row.tpConservativeHits += 1;
    }
  }

  // Always expose the current trading day, even before the first trade.
  ensure(getNyCloseTradingDay(instrument, nowMs));

  return [...byDay.values()]
    .map((row) => ({
      ...row,
      totalR: Number(row.totalR.toFixed(2)),
      winRatePct:
        row.closedCount > 0 ? Math.round((row.wins / row.closedCount) * 100) : null,
    }))
    .sort((a, b) => b.tradingDate.localeCompare(a.tradingDate))
    .slice(0, limit);
}
