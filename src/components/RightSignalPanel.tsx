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

      {/* 1. SMC SIGNAL (Session-Based Smart Money Intelligence — Decoupled from Daily Direction) */}
      <section className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3.5 space-y-2.5">
        <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-[#162032]">
          <div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] font-mono text-slate-400">1. SMC SIGNAL</span>
              {smc.trendAlignment && (
                <span
                  className={`px-1.5 py-0.5 text-[10px] font-mono rounded border ${
                    smc.trendAlignment === 'COUNTERTREND'
                      ? 'border-amber-500/45 bg-amber-950/35 text-amber-300'
                      : smc.trendAlignment === 'WITH-TREND'
                      ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
                      : 'border-slate-600/50 bg-slate-900/60 text-slate-300'
                  }`}
                >
                  {smc.trendAlignment}
                </span>
              )}
              {smc.setupStage && (
                <span className="px-1.5 py-0.5 text-[10px] font-mono rounded border border-sky-500/40 bg-sky-950/30 text-sky-300">
                  {smc.setupStage.replace(/_/g, ' ')}
                </span>
              )}
            </div>
            <h3 className="text-sm font-semibold text-white mt-0.5">
              SMC Session Intelligence · {instrument}
            </h3>
            {smc.setupType && smc.setupType !== 'NONE' && (
              <div className="text-[10px] font-mono text-sky-300 mt-0.5">
                {smc.setupType.replace(/_/g, ' ')}
              </div>
            )}
          </div>
          <span
            className={`px-2.5 py-1 text-xs font-mono font-bold rounded border whitespace-nowrap shrink-0 ${smcColor}`}
          >
            {smc.signal}
          </span>
        </div>

        <p className="text-xs text-slate-300 leading-relaxed">{smc.reason}</p>

        {/* Actionable Entry / SL / TP Levels when Setup Confirmed or Entry Triggered */}
        {(smc.entryZone || smc.entry !== null) && (
          <div className="bg-[#080D16] border border-[#162032] rounded p-2 grid grid-cols-2 gap-1.5 text-[11px] font-mono tabular-nums">
            <div className="col-span-2 flex items-center justify-between border-b border-[#141E30] pb-1">
              <span className="text-slate-400">
                Entry Zone ({smc.entryZone?.source.replace(/_/g, ' ') ?? 'MARKET'})
              </span>
              <span className="text-sky-300 font-semibold">
                {smc.entryZone
                  ? `${smc.entryZone.low.toFixed(dec)} – ${smc.entryZone.high.toFixed(dec)}`
                  : smc.entry?.toFixed(dec) ?? '—'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">Invalidasi / SL</span>
              <span className="text-rose-300 font-semibold">
                {smc.stopLoss !== null ? smc.stopLoss.toFixed(dec) : '—'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">Risk / Reward</span>
              <span className="text-emerald-300 font-semibold">{smc.riskReward ?? '—'}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">Target 1</span>
              <span className="text-emerald-400 font-semibold">
                {smc.takeProfit1 !== null ? smc.takeProfit1.toFixed(dec) : '—'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">Target 2</span>
              <span className="text-emerald-400 font-semibold">
                {smc.takeProfit2 !== null ? smc.takeProfit2.toFixed(dec) : '—'}
              </span>
            </div>
          </div>
        )}

        {/* Session, Liquidity, Market Structure & Order Flow Evidence */}
        <div className="bg-[#080D16] border border-[#162032] rounded p-2 space-y-1.5 text-[11px]">
          {smc.sessionContext && (
            <div className="flex items-start justify-between gap-2">
              <span className="font-mono text-[10px] text-slate-400 shrink-0">Sesi</span>
              <span className="text-slate-200 text-right leading-snug">
                {smc.sessionContext.activeSession.replace(/_/g, ' ')} ·{' '}
                {smc.sessionContext.londonVsAsiaBehaviour.replace(/_/g, ' ')}
              </span>
            </div>
          )}
          {smc.liquidityEvent && (
            <div className="flex items-start justify-between gap-2 border-t border-[#141E30] pt-1">
              <span className="font-mono text-[10px] text-slate-400 shrink-0">Likuiditas</span>
              <span
                className={`text-right leading-snug ${
                  smc.liquidityEvent.confirmed ? 'text-amber-300 font-medium' : 'text-slate-400'
                }`}
              >
                {smc.liquidityEvent.confirmed
                  ? `${smc.liquidityEvent.levelType} ${smc.liquidityEvent.eventType.replace(/_/g, ' ')}`
                  : smc.liquidityEvent.detected
                  ? `${smc.liquidityEvent.levelType} (Belum Konfirm)`
                  : 'Belum ada sweep valid'}
              </span>
            </div>
          )}
          {smc.marketStructure && (
            <div className="flex items-start justify-between gap-2 border-t border-[#141E30] pt-1">
              <span className="font-mono text-[10px] text-slate-400 shrink-0">Struktur</span>
              <span className="text-slate-200 text-right leading-snug">
                {smc.marketStructure.ltfStructure.replace(/_/g, ' ')}
                {smc.marketStructure.displacementDetected
                  ? ` · Disp ${smc.marketStructure.displacementMagnitudeAtr}x ATR`
                  : ''}
              </span>
            </div>
          )}
          {smc.orderFlowEvidence && (
            <div className="flex items-start justify-between gap-2 border-t border-[#141E30] pt-1">
              <span className="font-mono text-[10px] text-slate-400 shrink-0">Order Flow</span>
              <span className="text-slate-300 text-right leading-snug">
                {smc.orderFlowEvidence.observedData.executedFlowAvailable
                  ? `${smc.orderFlowEvidence.derivedMetrics.priceResponseState.replace(/_/g, ' ')} (Δ ${
                      smc.orderFlowEvidence.observedData.deltaRatioPct ?? 0
                    }%)`
                  : smc.orderFlowEvidence.derivedMetrics.absorptionDetected
                  ? `Effort/Result: ${smc.orderFlowEvidence.derivedMetrics.priceResponseState.replace(/_/g, ' ')}`
                  : 'Hanya OHLCV (L2/T&S N/A)'}
              </span>
            </div>
          )}
        </div>

        <div className="pt-1 border-t border-[#141E30] flex items-center justify-between text-[10px] font-mono text-slate-400">
          <span>
            Quality: {smc.dataQuality?.status ?? smc.dataFreshness} ({smc.dataQuality?.scorePct ?? 50}%)
          </span>
          <span>
            {smc.confidence !== null ? `Conf ${smc.confidence}/100` : 'Conf N/A'} · TF {smc.timeframe}
          </span>
        </div>
        {smc.evidenceTimestampIso && (
          <div className="text-[10px] font-mono text-slate-500">
            Evidence: {smc.evidenceTimestampIso.slice(0, 19).replace('T', ' ')} UTC ·{' '}
            {smc.confidenceDisclaimer ?? 'Bukan probabilitas profit terkalibrasi.'}
          </div>
        )}
        <div className="text-[11px] text-emerald-400/90 font-medium">{smc.gateStatus}</div>
      </section>

      {/* 2. TRADE 1D SIGNAL (Signal-First Decision Card — Deep Breakdown in Bottom Tab) */}
      <section className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3.5 flex flex-col gap-3">
        <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-[#162032]">
          <div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] font-mono text-sky-400">2. TRADE 1D SIGNAL</span>
              <span
                className={`px-1.5 py-0.5 text-[10px] font-mono rounded border ${
                  trade1d.isRevised
                    ? 'border-amber-500/45 bg-amber-950/35 text-amber-300'
                    : trade1d.lockType === 'LONDON_ASSESSMENT' || trade1d.lockType === 'PRE_LONDON'
                    ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
                    : 'border-slate-600/50 bg-slate-900/60 text-slate-300'
                }`}
              >
                {trade1d.isRevised
                  ? `REVISED (${trade1d.initialDirection}→${trade1d.direction})`
                  : trade1d.lockType === 'LONDON_ASSESSMENT' || trade1d.lockType === 'PRE_LONDON'
                  ? 'LONDON LOCKED'
                  : 'ASIA CONTEXT'}
              </span>
            </div>
            <h3 className="text-sm font-semibold text-white mt-0.5">
              JINI Daily Signal · {instrument === 'XAUUSD' ? 'GOLD' : 'BTC'}
            </h3>
            <div className="text-[11px] text-slate-400 mt-0.5">
              {cycleLabelMap[trade1d.cycleStage]} · Horizon NY Close
              {trade1d.lockedAtIso ? ` · ${trade1d.lockedAtIso.slice(11, 16)} UTC` : ''}
            </div>
          </div>
          <span
            className={`px-2.5 py-1 text-xs font-mono font-bold rounded border whitespace-nowrap shrink-0 ${d1Color}`}
          >
            {trade1d.directionStrengthClass === 'INSUFFICIENT_DATA'
              ? 'INSUFFICIENT DATA'
              : trade1d.directionStrengthClass.replace('_', ' ')}
          </span>
        </div>

        {trade1d.direction === 'INSUFFICIENT_DATA' ? (
          <div className="p-2.5 rounded border border-amber-500/35 bg-amber-950/20 text-xs space-y-1.5">
            <div className="flex items-center gap-1.5 font-semibold text-amber-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              Feed Wajib Belum Tersedia (Coverage {trade1d.dataCoveragePct}%)
            </div>
            <p className="text-[11px] text-slate-300 leading-relaxed">
              {trade1d.aiFinalConclusion}
            </p>
            <ul className="text-[11px] font-mono text-amber-200/90 space-y-0.5 pl-3 list-disc">
              {trade1d.missingFeeds.slice(0, 3).map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>
        ) : (
          <>
            {/* PRIMARY SIGNAL ACTION CARD */}
            <div className="bg-[#080D16] border border-[#1E2B42] rounded p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[10px] font-mono text-slate-400">KEPUTUSAN SINYAL HARI INI</div>
                  <div
                    className={`text-base font-mono font-bold tracking-tight mt-0.5 ${
                      trade1d.direction === 'BULLISH'
                        ? 'text-emerald-400'
                        : trade1d.direction === 'BEARISH'
                        ? 'text-rose-400'
                        : 'text-amber-300'
                    }`}
                  >
                    {trade1d.headline}
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <div className="text-base font-bold text-white leading-none">
                    {trade1d.directionStrength}/100
                  </div>
                  <div className="text-[10px] text-slate-400 mt-1">
                    Skor {trade1d.compositeScore >= 0 ? '+' : ''}
                    {trade1d.compositeScore}
                  </div>
                </div>
              </div>

              <p className="text-xs text-slate-200 leading-relaxed border-t border-[#141E30] pt-2">
                {trade1d.aiFinalConclusion}
              </p>

              {/* Key Actionable Levels */}
              <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] font-mono tabular-nums">
                <div className="bg-[#0B111C] border border-[#162032] rounded px-2.5 py-1.5">
                  <span className="text-[10px] font-sans text-slate-400 block">Target Rentang NY</span>
                  <span className="text-sky-300 font-semibold">
                    {trade1d.rangeLow !== null && trade1d.rangeHigh !== null
                      ? `${trade1d.rangeLow.toFixed(dec)} – ${trade1d.rangeHigh.toFixed(dec)}`
                      : '—'}
                  </span>
                </div>
                <div className="bg-[#0B111C] border border-[#162032] rounded px-2.5 py-1.5">
                  <span className="text-[10px] font-sans text-slate-400 block">Invalidasi Harian</span>
                  <span className="text-rose-300 font-semibold">
                    {trade1d.invalidationLevel !== null
                      ? trade1d.invalidationLevel.toFixed(dec)
                      : '—'}
                  </span>
                </div>
              </div>
            </div>

            {/* COMPACT CONFIRMATION STRIP (Today Move · D1 Context · 3-Session Flow · Calibration) */}
            <div className="bg-[#080D16] border border-[#162032] rounded p-2.5 space-y-1.5 text-[11px] font-mono tabular-nums">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">Realized R_1D</span>
                <span
                  className={`font-semibold ${
                    trade1d.realizedDaily.realizedDirection === 'UP'
                      ? 'text-emerald-400'
                      : trade1d.realizedDaily.realizedDirection === 'DOWN'
                      ? 'text-rose-400'
                      : 'text-amber-300'
                  }`}
                >
                  {trade1d.realizedDaily.dailyReturnPct >= 0 ? '+' : ''}
                  {trade1d.realizedDaily.dailyReturnPct.toFixed(2)}% · Pos{' '}
                  {trade1d.realizedDaily.rangePositionPct}% (vs{' '}
                  {trade1d.realizedDaily.previousDailyClose > 0
                    ? trade1d.realizedDaily.previousDailyClose.toFixed(dec)
                    : '—'}
                  )
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">Jejak Sesi</span>
                <span className="text-slate-200 text-right truncate">
                  Asia {trade1d.sessions.asiaPacific.returnFromPrevClosePct !== null ? `${trade1d.sessions.asiaPacific.returnFromPrevClosePct >= 0 ? '+' : ''}${trade1d.sessions.asiaPacific.returnFromPrevClosePct.toFixed(2)}%` : '—'}
                  {' → '}Ldn {trade1d.sessions.london.returnFromSessionOpenPct !== null ? `${trade1d.sessions.london.returnFromSessionOpenPct >= 0 ? '+' : ''}${trade1d.sessions.london.returnFromSessionOpenPct.toFixed(2)}%` : 'Pending'}
                  {trade1d.sessions.newYork.available ? ` → NY ${trade1d.sessions.newYork.returnFromSessionOpenPct !== null ? `${trade1d.sessions.newYork.returnFromSessionOpenPct >= 0 ? '+' : ''}${trade1d.sessions.newYork.returnFromSessionOpenPct.toFixed(2)}%` : ''}` : ''}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">Kondisi Chart (M5/M15)</span>
                <span
                  className={`font-semibold ${
                    trade1d.currentMarketCondition.state === 'TREND_ALIGNED'
                      ? 'text-emerald-300'
                      : trade1d.currentMarketCondition.state === 'INVALIDATION_BREACHED'
                      ? 'text-rose-400'
                      : 'text-sky-300'
                  }`}
                >
                  {trade1d.currentMarketCondition.state.replace(/_/g, ' ')}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-[#141E30] pt-1.5 text-[10px]">
                <span className="text-slate-400">
                  D1/H4 Konteks: {trade1d.historicalTrend.d1Direction}/{trade1d.historicalTrend.h4Direction}
                </span>
                <span
                  className={
                    trade1d.dataCoverageStatus === 'ANALYSIS_ELIGIBLE'
                      ? 'text-emerald-400'
                      : 'text-amber-300'
                  }
                >
                  Cov {trade1d.dataCoveragePct}% ·{' '}
                  {trade1d.calibratedProbability !== null
                    ? `Prob ${trade1d.calibratedProbability}%`
                    : `Prob Belum Tervalidasi (${trade1d.probabilitySampleCount}/${trade1d.probabilityRequiredSamples})`}
                </span>
              </div>
            </div>

            {/* SYNTHESIZED SIGNAL REASONS & INVALIDATION */}
            <div className="bg-[#080D16] border border-[#162032] rounded p-2.5 space-y-2 text-[11px]">
              <div>
                <div className="text-[10px] font-mono text-emerald-400 mb-1">
                  ALASAN SINYAL UTAMA
                </div>
                <ul className="text-slate-300 space-y-1 list-disc pl-3.5 leading-snug">
                  {trade1d.dominantEvidence.slice(0, 2).map((ev, i) => (
                    <li key={i}>{ev}</li>
                  ))}
                </ul>
              </div>
              {trade1d.contradictingEvidence.length > 0 && (
                <div className="border-t border-[#141E30] pt-1.5">
                  <div className="text-[10px] font-mono text-amber-300 mb-0.5">
                    RISIKO / KONTRADIKSI
                  </div>
                  <div className="text-slate-400 leading-snug">
                    {trade1d.contradictingEvidence[0]}
                  </div>
                </div>
              )}
              <div className="border-t border-[#141E30] pt-1.5 text-slate-400 leading-snug">
                <span className="font-mono text-[10px] text-rose-300 mr-1">BATAL JIKA:</span>
                {trade1d.invalidationCondition}
              </div>
            </div>
          </>
        )}

        {/* Daily Revision History (when present) */}
        {trade1d.revisions.length > 0 && (
          <div className="bg-[#080D16] border border-amber-500/35 rounded p-2.5 space-y-1.5">
            <div className="text-[10px] font-mono font-semibold text-amber-300">
              RIWAYAT REVISI FORECAST ({trade1d.revisions.length})
            </div>
            <div className="space-y-1.5">
              {trade1d.revisions.map((rev) => (
                <div
                  key={rev.id}
                  className="text-[11px] border-t border-[#141E30] pt-1 first:border-t-0 first:pt-0"
                >
                  <div className="font-mono text-[10px] text-slate-200 flex items-center justify-between">
                    <span>
                      {rev.previousDirection} →{' '}
                      <strong className="text-amber-300">{rev.newDirection}</strong>
                    </span>
                    <span className="text-slate-400">{rev.timestampIso.slice(11, 16)} UTC</span>
                  </div>
                  <div className="text-slate-300 leading-snug mt-0.5">{rev.aiReason}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Permanent London Snapshot Lock */}
        <div className="pt-0.5 space-y-2">
          {todayLockedRecord ? (
            <div className="p-2 rounded border border-emerald-500/35 bg-emerald-950/20 text-[11px] space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                Snapshot London Terkunci ({todayLockedRecord.tradingDate})
              </div>
              <div className="font-mono text-slate-300">
                {todayLockedRecord.preLondonSnapshot.direction} · Anchor{' '}
                {todayLockedRecord.preLondonSnapshot.anchorPrice.toFixed(dec)}
              </div>
            </div>
          ) : isSignedIn ? (
            <button
              type="button"
              disabled={isLocking || !trade1d.londonAssessmentReady}
              onClick={onLockPreLondon}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white transition-colors"
            >
              <Lock className="w-3.5 h-3.5" />
              {isLocking
                ? 'Menyimpan Snapshot...'
                : trade1d.londonAssessmentReady
                ? 'Kunci Initial London Assessment Permanen'
                : 'Menunggu Bukti Minimum London untuk Lock'}
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded border border-sky-500/40 bg-sky-950/30 hover:bg-sky-900/40 text-sky-300 transition-colors"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              Masuk Google untuk Simpan Rekaman London Assessment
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
