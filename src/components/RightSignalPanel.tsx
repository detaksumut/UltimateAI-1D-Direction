import React from 'react';
import { Lock, AlertTriangle, CheckCircle2, ShieldAlert } from 'lucide-react';
import type {
  DailyForecastRecord,
  Instrument,
  MarketDirectionSummary,
  SmcSignalResult,
  Trade1DSignalResult,
} from '../types/market';

interface Props {
  instrument: Instrument;
  smc: SmcSignalResult;
  trade1d: Trade1DSignalResult;
  mtfDirection: MarketDirectionSummary;
  todayLockedRecord: DailyForecastRecord | null;
  isSignedIn: boolean;
  isLocking: boolean;
  lockMessage: string | null;
  onLockPreLondon: () => void;
  onSignIn: () => void;
}

/**
 * STRICT 2-SIGNAL PANEL CONTRACT:
 * Trading Signals displayed: ONLY 1. SMC SIGNAL & 2. TRADE 1D SIGNAL.
 * Informational Context Block: Multi-Timeframe Direction Scan (8 TF),
 * Market Direction Strength (NOT profit probability), and AI Market Explanation.
 */
export const RightSignalPanel: React.FC<Props> = ({
  instrument,
  smc,
  trade1d,
  mtfDirection,
  todayLockedRecord,
  isSignedIn,
  isLocking,
  lockMessage,
  onLockPreLondon,
  onSignIn,
}) => {
  const dec = instrument === 'XAUUSD' ? 2 : 1;

  const smcColor =
    smc.signal === 'BUY'
      ? 'text-emerald-400 border-emerald-500/40 bg-emerald-950/30'
      : smc.signal === 'SELL'
      ? 'text-rose-400 border-rose-500/40 bg-rose-950/30'
      : 'text-amber-300 border-amber-500/40 bg-amber-950/25';

  const d1Color =
    trade1d.direction === 'BULLISH'
      ? 'text-emerald-400 border-emerald-500/40 bg-emerald-950/30'
      : trade1d.direction === 'BEARISH'
      ? 'text-rose-400 border-rose-500/40 bg-rose-950/30'
      : trade1d.direction === 'INSUFFICIENT_DATA'
      ? 'text-amber-300 border-amber-500/40 bg-amber-950/25'
      : 'text-slate-300 border-slate-600/50 bg-slate-900/60';

  const factorStatusText = (status: string) => {
    if (status === 'BULLISH') return 'text-emerald-400';
    if (status === 'BEARISH') return 'text-rose-400';
    if (status === 'UNAVAILABLE') return 'text-slate-500';
    return 'text-amber-300';
  };

  const dirColor = (dir: string) => {
    if (dir === 'BULLISH') return 'text-emerald-400';
    if (dir === 'BEARISH') return 'text-rose-400';
    if (dir === 'DATA_UNAVAILABLE') return 'text-slate-500';
    return 'text-amber-300';
  };

  const confirmColor = (c: string) => {
    if (c === 'CONFIRMED') return 'text-emerald-400';
    if (c === 'CONFLICT') return 'text-rose-400';
    if (c === 'COUNTER_TREND') return 'text-sky-400';
    if (c === 'UNAVAILABLE') return 'text-slate-500';
    return 'text-amber-300';
  };

  const alignmentLabelMap: Record<MarketDirectionSummary['mtfAlignment'], string> = {
    ALIGNED_BULLISH: 'MTF SELARAS BULLISH',
    ALIGNED_BEARISH: 'MTF SELARAS BEARISH',
    HTF_CONFLICT: 'KONFLIK HTF (D1 ≠ H4)',
    MTF_CONFLICT: 'KONFLIK MTF — COUNTER TREND',
    NEUTRAL: 'NETRAL / KONSOLIDASI',
    DATA_UNAVAILABLE: 'DATA UNAVAILABLE',
  };

  const conditionBadgeClass = (cond: MarketDirectionSummary['signalContext']['signalCondition']) => {
    if (cond === 'ACTIVE') return 'border-emerald-500/40 bg-emerald-950/35 text-emerald-300';
    if (cond === 'PULLBACK') return 'border-amber-500/40 bg-amber-950/30 text-amber-300';
    if (cond === 'COUNTER-TREND') return 'border-sky-500/40 bg-sky-950/35 text-sky-300';
    if (cond === 'INVALIDATED') return 'border-rose-500/40 bg-rose-950/35 text-rose-300';
    return 'border-slate-600/50 bg-slate-900/70 text-slate-300';
  };

  const cycleLabelMap: Record<Trade1DSignalResult['cycleStage'], string> = {
    HISTORICAL_PREP: '1. Historical Prep',
    ASIA_ACCUMULATION: '2. Asia Session',
    PRE_LONDON_CALC: '3. Pre-London Calc',
    LONDON_NY_MONITOR: '4. London–NY Monitor',
    EOD_EVALUATION: '5. EOD Evaluation',
  };

  return (
    <aside className="w-full xl:w-[375px] shrink-0 flex flex-col gap-3">
      {/* Header Label */}
      <div className="px-1 flex items-center justify-between text-[11px] text-slate-400">
        <span className="font-semibold tracking-wider text-slate-300">
          ULTIMATEAI — SIGNAL PANEL
        </span>
        <span className="font-mono">2 Sinyal · MTF Intelligence</span>
      </div>

      {/* 1. SMC SIGNAL (Preserved & Independent) */}
      <section className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3.5">
        <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#162032]">
          <div>
            <div className="text-[11px] font-mono text-slate-400">1. SMC SIGNAL</div>
            <h3 className="text-sm font-semibold text-white mt-0.5">
              SMC v2 · {instrument}
            </h3>
          </div>
          <span
            className={`px-2.5 py-1 text-xs font-mono font-bold rounded border whitespace-nowrap shrink-0 ${smcColor}`}
          >
            {smc.signal}
          </span>
        </div>

        <p className="text-xs text-slate-300 mt-2.5 leading-relaxed">{smc.reason}</p>

        <div className="mt-2.5 pt-2.5 border-t border-[#141E30] flex items-center justify-between text-[11px] font-mono">
          <span className="text-slate-400">Status Data: {smc.dataFreshness}</span>
          <span className="text-slate-400">TF: {smc.timeframe}</span>
        </div>
        <div className="mt-1.5 text-[11px] text-emerald-400/90 font-medium">
          {smc.gateStatus}
        </div>
      </section>

      {/* 2. TRADE 1D SIGNAL (JINI Daily Market Direction — 8-Pillar Synthesis) */}
      <section className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3.5 flex flex-col gap-3">
        <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-[#162032]">
          <div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] font-mono text-sky-400">2. TRADE 1D SIGNAL</span>
              <span
                className={`px-1.5 py-0.5 text-[10px] font-mono rounded border ${
                  trade1d.isRevised
                    ? 'border-amber-500/45 bg-amber-950/35 text-amber-300'
                    : trade1d.lockType === 'PRE_LONDON'
                    ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
                    : trade1d.lockType === 'SESSION_LOCK'
                    ? 'border-sky-500/40 bg-sky-950/30 text-sky-300'
                    : 'border-slate-600/50 bg-slate-900/60 text-slate-400'
                }`}
              >
                {trade1d.isRevised
                  ? `REVISED (${trade1d.initialDirection}→${trade1d.direction})`
                  : trade1d.lockType === 'PRE_LONDON'
                  ? 'LOCKED PRE-LONDON'
                  : trade1d.lockType === 'SESSION_LOCK'
                  ? 'SESSION LOCK'
                  : 'UNLOCKED'}
              </span>
            </div>
            <h3 className="text-sm font-semibold text-white mt-0.5">
              JINI Daily Direction · {instrument === 'XAUUSD' ? 'GOLD' : 'BTC'}
            </h3>
            <div className="text-[10px] font-mono text-sky-300/90 mt-0.5">
              {trade1d.weightModelLabel}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              HORIZON: {trade1d.horizon} · {cycleLabelMap[trade1d.cycleStage]}
              {trade1d.lockedAtIso ? ` · Lock ${trade1d.lockedAtIso.slice(11, 16)} UTC` : ''}
            </div>
          </div>
          <span
            className={`px-2.5 py-1 text-xs font-mono font-bold rounded border whitespace-nowrap shrink-0 ${d1Color}`}
          >
            {trade1d.directionClassification === 'INSUFFICIENT_DATA'
              ? 'INSUFFICIENT DATA'
              : trade1d.directionClassification.replace('_', ' ')}
          </span>
        </div>

        {/* Data Coverage Strip */}
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-[#162032] bg-[#080D16] text-[11px] font-mono">
          <span className="text-slate-400">DATA COVERAGE</span>
          <span
            className={
              trade1d.dataCoverageStatus === 'ANALYSIS_ELIGIBLE'
                ? 'text-emerald-400 font-semibold'
                : trade1d.dataCoverageStatus === 'ANALYSIS_WITH_WARNING'
                ? 'text-amber-300 font-semibold'
                : 'text-rose-400 font-semibold'
            }
          >
            {trade1d.dataCoveragePct}% · {trade1d.dataCoverageStatus.replace(/_/g, ' ')}
          </span>
        </div>

        {trade1d.direction === 'INSUFFICIENT_DATA' ? (
          <div className="p-2.5 rounded border border-amber-500/35 bg-amber-950/20 text-xs space-y-1.5">
            <div className="flex items-center gap-1.5 font-semibold text-amber-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              Data Aktual Belum Mencukupi (Coverage {trade1d.dataCoveragePct}%)
            </div>
            <p className="text-[11px] text-slate-300 leading-relaxed">
              {trade1d.aiFinalConclusion}
            </p>
            <ul className="text-[11px] font-mono text-amber-200/90 space-y-0.5 pl-3 list-disc">
              {trade1d.missingFeeds.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
            <p className="text-[11px] text-slate-400 pt-1">
              Hubungkan MT5 Push Relay pada tab Backtest & Audit Data atau beralih ke BTCUSDT untuk live feed Binance.
            </p>
          </div>
        ) : (
          <>
            {/* DAILY DIRECTION + AI FINAL CONCLUSION */}
            <div className="bg-[#080D16] border border-[#162032] rounded p-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
                <span>DAILY DIRECTION (S_D1 = {trade1d.compositeScore >= 0 ? '+' : ''}{trade1d.compositeScore})</span>
                <span>
                  Awal: <strong className="text-slate-200">{trade1d.initialDirection}</strong>
                </span>
              </div>
              <div
                className={`text-sm font-mono font-bold ${
                  trade1d.direction === 'BULLISH'
                    ? 'text-emerald-400'
                    : trade1d.direction === 'BEARISH'
                    ? 'text-rose-400'
                    : 'text-amber-300'
                }`}
              >
                {trade1d.headline}
              </div>
              <p className="text-[11px] text-slate-200 leading-relaxed">
                <span className="font-mono text-[10px] text-sky-400 mr-1">AI CONCLUSION:</span>
                {trade1d.aiFinalConclusion}
              </p>
            </div>

            {/* DIRECTION STRENGTH vs CALIBRATED PROBABILITY (Strictly Separated) */}
            <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums">
              <div className="bg-[#080D16] border border-[#162032] rounded p-2">
                <div className="text-[10px] text-slate-400">DIRECTION STRENGTH</div>
                <div className="text-sm font-bold text-white mt-0.5">
                  {trade1d.directionStrength}/100
                </div>
                <div className="text-[10px] font-sans text-slate-500 mt-0.5">
                  ABS(S_D1) — dukungan bukti, bukan probabilitas
                </div>
              </div>

              <div className="bg-[#080D16] border border-[#162032] rounded p-2">
                <div className="text-[10px] text-slate-400">CALIBRATED PROBABILITY</div>
                <div
                  className={`text-[11px] font-bold mt-0.5 leading-tight ${
                    trade1d.calibratedProbability !== null ? 'text-emerald-300' : 'text-amber-300'
                  }`}
                >
                  {trade1d.calibratedProbability !== null
                    ? `${trade1d.calibratedProbability}%`
                    : 'BELUM TERVALIDASI STATISTIK'}
                </div>
                <div className="text-[10px] font-sans text-slate-400 mt-0.5 leading-tight">
                  {trade1d.probabilityStatus === 'VALIDATED'
                    ? trade1d.probabilityNote
                    : `${trade1d.probabilitySampleCount}/${trade1d.probabilityRequiredSamples} hari EOD`}
                </div>
              </div>

              <div className="bg-[#080D16] border border-[#162032] rounded p-2">
                <div className="text-[10px] text-slate-400">Estimasi Rentang Harga</div>
                <div className="text-xs font-semibold text-sky-300 mt-0.5">
                  {trade1d.rangeLow !== null && trade1d.rangeHigh !== null
                    ? `${trade1d.rangeLow.toFixed(dec)} – ${trade1d.rangeHigh.toFixed(dec)}`
                    : '—'}
                </div>
              </div>

              <div className="bg-[#080D16] border border-[#162032] rounded p-2">
                <div className="text-[10px] text-slate-400">Level Invalidasi</div>
                <div className="text-xs font-semibold text-rose-300 mt-0.5">
                  {trade1d.invalidationLevel !== null
                    ? trade1d.invalidationLevel.toFixed(dec)
                    : '—'}
                </div>
              </div>
            </div>

            {/* CURRENT MARKET CONDITION (Separated from Daily Direction) */}
            <div className="bg-[#080D16] border border-[#162032] rounded p-2.5 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-mono text-slate-400">
                  CURRENT MARKET CONDITION (M5/M15)
                </span>
                <span
                  className={`px-1.5 py-0.5 text-[10px] font-mono font-semibold rounded border ${
                    trade1d.currentMarketCondition.state === 'TREND_ALIGNED'
                      ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
                      : trade1d.currentMarketCondition.state === 'COUNTER_TREND_REBOUND' ||
                        trade1d.currentMarketCondition.state === 'PULLBACK'
                      ? 'border-sky-500/40 bg-sky-950/30 text-sky-300'
                      : trade1d.currentMarketCondition.state === 'INVALIDATION_BREACHED'
                      ? 'border-rose-500/40 bg-rose-950/35 text-rose-300'
                      : 'border-amber-500/40 bg-amber-950/25 text-amber-300'
                  }`}
                >
                  {trade1d.currentMarketCondition.shortTermTrend}
                </span>
              </div>
              <div className="text-xs font-semibold text-slate-100">
                {trade1d.currentMarketCondition.label}
              </div>
              <p className="text-[11px] text-slate-300 leading-relaxed">
                {trade1d.currentMarketCondition.explanation}
              </p>
            </div>

            {/* DOMINANT & CONTRADICTING EVIDENCE */}
            <div className="grid grid-cols-1 gap-2">
              <div className="bg-[#080D16] border border-[#162032] rounded p-2 space-y-1">
                <div className="text-[10px] font-mono text-emerald-400">DOMINANT EVIDENCE</div>
                <ul className="text-[11px] text-slate-300 space-y-0.5 list-disc pl-3.5">
                  {trade1d.dominantEvidence.slice(0, 3).map((ev, i) => (
                    <li key={i}>{ev}</li>
                  ))}
                </ul>
              </div>
              <div className="bg-[#080D16] border border-[#162032] rounded p-2 space-y-1">
                <div className="text-[10px] font-mono text-amber-300">CONTRADICTING EVIDENCE</div>
                <ul className="text-[11px] text-slate-300 space-y-0.5 list-disc pl-3.5">
                  {trade1d.contradictingEvidence.slice(0, 3).map((ev, i) => (
                    <li key={i}>{ev}</li>
                  ))}
                </ul>
              </div>
            </div>

            {/* INVALIDATION CONDITION */}
            <div className="bg-[#080D16] border border-rose-500/25 rounded p-2 text-[11px]">
              <span className="font-mono text-[10px] text-rose-300 block mb-0.5">
                INVALIDATION CONDITION
              </span>
              <span className="text-slate-300 leading-relaxed">
                {trade1d.invalidationCondition}
              </span>
            </div>
          </>
        )}

        {/* 8-Pillar Compact Synthesis & Formula */}
        <div className="border border-[#162032] rounded bg-[#080D16] overflow-hidden">
          <div className="px-2.5 py-1.5 border-b border-[#141E30] flex items-center justify-between text-[10px] font-mono text-slate-400">
            <span>8 PILAR ({instrument})</span>
            <span>w · q · s_i</span>
          </div>
          <div className="divide-y divide-[#141E30]">
            {trade1d.pillars.map((p) => (
              <div
                key={p.id}
                title={`${p.weightRationale} — ${p.auditDetail}`}
                className="flex items-center justify-between gap-2 px-2.5 py-1 text-[11px]"
              >
                <span className="text-slate-300 truncate">
                  <span className="font-mono text-sky-400 mr-1">{p.id}</span>
                  <span className="font-mono text-[10px] text-slate-500 mr-1">
                    ({p.weightPct}%)
                  </span>
                  {p.name.split('(')[0].trim()}
                </span>
                <span className="font-mono tabular-nums whitespace-nowrap flex items-center gap-1.5">
                  <span className="text-[10px] text-slate-500">q={p.qualityFactor}</span>
                  <span
                    className={`font-semibold w-12 text-right ${
                      !p.available || p.score === null
                        ? 'text-slate-500'
                        : p.score >= 15
                        ? 'text-emerald-400'
                        : p.score <= -15
                        ? 'text-rose-400'
                        : 'text-amber-300'
                    }`}
                  >
                    {p.available && p.score !== null
                      ? `${p.score >= 0 ? '+' : ''}${p.score}`
                      : 'UNAV'}
                  </span>
                </span>
              </div>
            ))}
          </div>
          <div className="px-2.5 py-1.5 border-t border-[#141E30] text-[10px] font-mono text-slate-400">
            {trade1d.formulaExplanation}
          </div>
        </div>

        {/* Daily Revision History (when present) */}
        {trade1d.revisions.length > 0 && (
          <div className="bg-[#080D16] border border-amber-500/35 rounded p-2.5 space-y-1.5">
            <div className="text-[10px] font-mono font-semibold text-amber-300">
              RIWAYAT REVISI HARIAN ({trade1d.revisions.length})
            </div>
            <div className="space-y-1.5">
              {trade1d.revisions.map((rev) => (
                <div key={rev.id} className="text-[11px] border-t border-[#141E30] pt-1 first:border-t-0 first:pt-0">
                  <div className="font-mono text-[10px] text-slate-200 flex items-center justify-between">
                    <span>
                      {rev.previousDirection} → <strong className="text-amber-300">{rev.newDirection}</strong>
                    </span>
                    <span className="text-slate-400">{rev.timestampIso.slice(11, 16)} UTC</span>
                  </div>
                  <div className="text-slate-300 leading-snug mt-0.5">{rev.aiReason}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Permanent Pre-London Snapshot Lock */}
        <div className="pt-1 space-y-2">
          {todayLockedRecord ? (
            <div className="p-2 rounded border border-emerald-500/35 bg-emerald-950/20 text-[11px] space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                Pre-London Terkunci ({todayLockedRecord.tradingDate})
              </div>
              <div className="font-mono text-slate-300">
                {todayLockedRecord.preLondonSnapshot.direction} · Anchor{' '}
                {todayLockedRecord.preLondonSnapshot.anchorPrice.toFixed(dec)}
              </div>
            </div>
          ) : isSignedIn ? (
            <button
              type="button"
              disabled={isLocking}
              onClick={onLockPreLondon}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white transition-colors"
            >
              <Lock className="w-3.5 h-3.5" />
              {isLocking ? 'Menyimpan Snapshot...' : 'Kunci Prediksi Pre-London Permanen'}
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded border border-sky-500/40 bg-sky-950/30 hover:bg-sky-900/40 text-sky-300 transition-colors"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              Masuk Google untuk Simpan Rekaman Pre-London
            </button>
          )}

          {lockMessage && (
            <div className="text-[11px] font-mono text-amber-300">{lockMessage}</div>
          )}
        </div>
      </section>

      {/* ANALYTICAL INTELLIGENCE BLOCK (Informational Only — NOT a 3rd Signal) */}
      <section className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3.5 space-y-3">
        {/* Market Direction Strength Header */}
        <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-[#162032]">
          <div>
            <div className="text-[11px] font-mono text-slate-400">
              ANALISIS KEKUATAN ARAH (NON-SINYAL)
            </div>
            <h3 className="text-sm font-semibold text-white mt-0.5">
              {instrument} ·{' '}
              <span className={dirColor(mtfDirection.dominantDirection)}>
                {mtfDirection.dominantDirection === 'DATA_UNAVAILABLE'
                  ? 'DATA UNAVAILABLE'
                  : mtfDirection.dominantDirection}
              </span>
            </h3>
          </div>
          <div className="text-right font-mono tabular-nums">
            <div className="text-lg font-bold text-white leading-none">
              {mtfDirection.netStrength}/100
            </div>
            <div className="text-[10px] text-slate-400 mt-1">
              Kekuatan arah, bukan peluang profit
            </div>
          </div>
        </div>

        {/* BUY vs SELL Pressure Meter */}
        <div className="bg-[#080D16] border border-[#162032] rounded p-2.5 space-y-2">
          <div className="flex items-center justify-between text-[11px] gap-2">
            <span className="font-semibold text-slate-300">KEKUATAN PASAR (NORMALIZED)</span>
            <span
              className={`font-mono text-[10px] font-semibold text-right ${
                mtfDirection.mtfAlignment === 'ALIGNED_BULLISH'
                  ? 'text-emerald-400'
                  : mtfDirection.mtfAlignment === 'ALIGNED_BEARISH'
                  ? 'text-rose-400'
                  : mtfDirection.mtfAlignment === 'HTF_CONFLICT'
                  ? 'text-rose-300'
                  : mtfDirection.mtfAlignment === 'MTF_CONFLICT'
                  ? 'text-amber-300'
                  : 'text-slate-400'
              }`}
            >
              {alignmentLabelMap[mtfDirection.mtfAlignment]}
            </span>
          </div>

          {mtfDirection.orderFlowAvailable &&
          mtfDirection.buyPressurePct !== null &&
          mtfDirection.sellPressurePct !== null ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                <span className="text-emerald-400 font-semibold">
                  BUY Pressure {mtfDirection.buyPressurePct}%
                </span>
                <span className="text-rose-400 font-semibold">
                  SELL Pressure {mtfDirection.sellPressurePct}%
                </span>
              </div>
              <div className="h-2 w-full bg-rose-500/35 rounded overflow-hidden flex">
                <div
                  className="bg-emerald-500 h-full transition-all"
                  style={{ width: `${mtfDirection.buyPressurePct}%` }}
                />
              </div>
            </div>
          ) : (
            <div className="text-[11px] font-mono text-amber-300/90">
              DATA UNAVAILABLE — Executed BUY/SELL Aggressor Volume belum tersedia (tick volume
              tidak dihitung).
            </div>
          )}
        </div>

        {/* 4-Component Direction Strength Breakdown */}
        {mtfDirection.components.length > 0 && (
          <div className="bg-[#080D16] border border-[#162032] rounded p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-slate-300">KOMPONEN SKOR ARAH (0–100)</span>
              <span className="font-mono text-[10px] text-slate-400">Bobot · Kontribusi</span>
            </div>
            <div className="divide-y divide-[#141E30]">
              {mtfDirection.components.map((comp) => (
                <div
                  key={comp.id}
                  className="py-1 flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums"
                  title={comp.detail}
                >
                  <span className="font-sans text-slate-300 truncate">
                    {comp.label}{' '}
                    <span className="text-[10px] font-mono text-slate-500">({comp.weightPct}%)</span>
                  </span>
                  <span className="flex items-center gap-2 shrink-0">
                    <span className={dirColor(comp.direction)}>
                      {comp.available && comp.score0to100 !== null
                        ? `${comp.score0to100}/100`
                        : 'UNAVAIL'}
                    </span>
                    <span className="text-slate-400 w-10 text-right">
                      {comp.available
                        ? `${comp.contributionPts >= 0 ? '+' : ''}${comp.contributionPts}`
                        : '0'}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Signal Alignment Context: Main Trend vs Short-Term Price Action */}
        <div className="bg-[#080D16] border border-[#162032] rounded p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-300">KONTEKS PERGERAKAN & SINYAL</span>
            <span
              className={`px-2 py-0.5 text-[10px] font-mono font-bold rounded border whitespace-nowrap ${conditionBadgeClass(
                mtfDirection.signalContext.signalCondition
              )}`}
            >
              {mtfDirection.signalContext.signalCondition}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono tabular-nums">
            <div className="bg-[#0B111C] border border-[#162032] rounded px-2 py-1">
              <div className="text-[10px] text-slate-500">Arah Utama (D1/H4)</div>
              <div className={`font-semibold ${dirColor(mtfDirection.signalContext.mainDirection)}`}>
                {mtfDirection.signalContext.mainDirection}
              </div>
            </div>
            <div className="bg-[#0B111C] border border-[#162032] rounded px-2 py-1">
              <div className="text-[10px] text-slate-500">Jangka Pendek (M5/M15)</div>
              <div className={`font-semibold ${dirColor(mtfDirection.signalContext.shortTermDirection)}`}>
                {mtfDirection.signalContext.shortTermDirection}
              </div>
            </div>
            <div className="bg-[#0B111C] border border-[#162032] rounded px-2 py-1 col-span-2 flex items-center justify-between gap-2">
              <span className="text-[10px] text-slate-400">Perilaku Harga</span>
              <span className="text-slate-100 font-semibold text-right">
                {mtfDirection.signalContext.currentPriceBehavior}
              </span>
            </div>
            <div className="bg-[#0B111C] border border-[#162032] rounded px-2 py-1 col-span-2 flex items-center justify-between gap-2">
              <span className="text-[10px] text-slate-400">Invalidasi Struktur</span>
              <span
                className={
                  mtfDirection.signalContext.isInvalidated
                    ? 'text-rose-400 font-bold'
                    : 'text-rose-300 font-semibold'
                }
              >
                {mtfDirection.signalContext.invalidationLevel !== null
                  ? `${mtfDirection.signalContext.invalidationLevel.toFixed(dec)}${
                      mtfDirection.signalContext.isInvalidated ? ' (TERTEMBUS)' : ''
                    }`
                  : '—'}
              </span>
            </div>
          </div>
          <p className="text-[11px] text-slate-300 leading-relaxed">
            {mtfDirection.signalContext.biasReason}
          </p>
        </div>

        {/* MULTI-TIMEFRAME DIRECTION SCAN (D1, H4, H2, H1, M45, M30, M15, M5) */}
        <div>
          <div className="flex items-center justify-between text-[11px] mb-1.5">
            <span className="font-semibold text-slate-300">MULTI-TIMEFRAME DIRECTION SCAN</span>
            <span className="font-mono text-slate-400">8 Timeframe</span>
          </div>
          <div className="border border-[#162032] rounded bg-[#080D16] overflow-hidden">
            <table className="w-full text-[11px] font-mono tabular-nums">
              <thead>
                <tr className="text-slate-500 border-b border-[#162032] text-left">
                  <th className="py-1.5 px-2">TF</th>
                  <th className="py-1.5 px-2">Arah</th>
                  <th className="py-1.5 px-2 text-right">Skor</th>
                  <th className="py-1.5 px-2">Mom.</th>
                  <th className="py-1.5 px-2 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#141E30]">
                {mtfDirection.rows.map((row) => (
                  <tr key={row.timeframe} title={row.basisNote}>
                    <td className="py-1 px-2 font-semibold text-slate-200">{row.timeframe}</td>
                    <td className={`py-1 px-2 font-semibold ${dirColor(row.direction)}`}>
                      {row.direction === 'DATA_UNAVAILABLE' ? 'UNAVAIL' : row.direction}
                    </td>
                    <td className="py-1 px-2 text-right text-slate-200">
                      {row.strength !== null ? `${row.strength}/100` : 'N/A'}
                    </td>
                    <td className="py-1 px-2 text-slate-400">{row.momentum}</td>
                    <td className={`py-1 px-2 text-right ${confirmColor(row.confirmation)}`}>
                      {row.confirmation}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* AI MARKET EXPLANATION */}
        <div className="bg-[#080D16] border border-[#162032] rounded p-2.5 space-y-1">
          <div className="text-[11px] font-semibold text-sky-400">KESIMPULAN AI</div>
          <p className="text-xs text-slate-200 leading-relaxed">{mtfDirection.aiExplanation}</p>
          <div className="text-[10px] font-mono text-slate-500 pt-1">
            {mtfDirection.dataBasisNote}
          </div>
        </div>
      </section>
    </aside>
  );
};
