import React, { useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Clock,
  Database,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type {
  BacktestSummary,
  BridgeConfig,
  BtcPrimarySource,
  DailyForecastRecord,
  GoldPrimarySource,
  Instrument,
  MarketPayload,
  MonitoringUpdateItem,
  SmcSignalResult,
  Trade1DSignalResult,
} from '../types/market';
import { runWalkForwardBacktest } from '../lib/engines/trade1dEngine';

export type WorkspaceTabId =
  | 'TF1'
  | 'TF5'
  | 'TF15'
  | 'TF1H'
  | 'TF4H'
  | 'TRADE_1D_FLOW'
  | 'FORECAST_LOG'
  | 'BACKTEST_AUDIT';

interface Props {
  activeTab: WorkspaceTabId;
  onTabChange: (tab: WorkspaceTabId) => void;
  instrument: Instrument;
  payload: MarketPayload;
  smc: SmcSignalResult;
  trade1d: Trade1DSignalResult;
  forecasts: DailyForecastRecord[];
  bridgeConfig: Omit<BridgeConfig, 'userId'>;
  onUpdateBridgeConfig: (next: Omit<BridgeConfig, 'userId'>) => Promise<void>;
  onAppendMonitoring: (rec: DailyForecastRecord, item: MonitoringUpdateItem) => Promise<void>;
  onFinalizeEod: (rec: DailyForecastRecord) => Promise<void>;
  onRefreshMarket: () => Promise<void>;
}

const CYCLE_STAGES: { id: Trade1DSignalResult['cycleStage']; label: string }[] = [
  { id: 'HISTORICAL_PREP', label: '1. Historical (D-1/3D/5D)' },
  { id: 'ASIA_ACCUMULATION', label: '2. Asia Session' },
  { id: 'PRE_LONDON_CALC', label: '3. Pre-London Calc' },
  { id: 'LONDON_NY_MONITOR', label: '4. London–NY Monitor' },
  { id: 'EOD_EVALUATION', label: '5. EOD Evaluation' },
];

export const BottomWorkspaceTabs: React.FC<Props> = ({
  activeTab,
  onTabChange,
  instrument,
  payload,
  smc,
  trade1d,
  forecasts,
  bridgeConfig,
  onUpdateBridgeConfig,
  onAppendMonitoring,
  onFinalizeEod,
  onRefreshMarket,
}) => {
  const dec = instrument === 'XAUUSD' ? 2 : 1;

  const [monitorNote, setMonitorNote] = useState('');
  const [monitorSession, setMonitorSession] = useState<'LONDON' | 'NEW_YORK'>('LONDON');
  const [monitorStatus, setMonitorStatus] = useState<'SUPPORTING' | 'CONFLICTING' | 'INVALIDATED'>(
    'SUPPORTING'
  );
  const [relayBusy, setRelayBusy] = useState(false);
  const [relayFeedback, setRelayFeedback] = useState<string | null>(null);

  // Sample MT5 Push Relay fields (editable so trader can test real push payload)
  const [mt5BuyVol, setMt5BuyVol] = useState('1480');
  const [mt5SellVol, setMt5SellVol] = useState('920');
  const [mt5BidDepth, setMt5BidDepth] = useState('640');
  const [mt5AskDepth, setMt5AskDepth] = useState('410');

  const backtest: BacktestSummary = useMemo(
    () =>
      runWalkForwardBacktest({
        instrument,
        dailyCandles: payload.dailyCandles,
        intradayCandles: payload.h1Candles,
        spreadCostBps: bridgeConfig.spreadCostBps,
        slippageCostBps: bridgeConfig.slippageCostBps,
      }),
    [
      instrument,
      payload.dailyCandles,
      payload.h1Candles,
      bridgeConfig.spreadCostBps,
      bridgeConfig.slippageCostBps,
    ]
  );

  const forwardStats = useMemo(() => {
    const evaluated = forecasts.filter((f) => f.status === 'EVALUATED_EOD' && f.eodEvaluation);
    if (evaluated.length === 0) return null;
    const wins = evaluated.filter((f) => f.eodEvaluation!.directionCorrect).length;
    const rangeHits = evaluated.filter((f) => f.eodEvaluation!.rangeHit).length;
    const avgBrier =
      evaluated.reduce((acc, f) => acc + f.eodEvaluation!.brierScore, 0) / evaluated.length;
    return {
      count: evaluated.length,
      winRatePct: Number(((wins / evaluated.length) * 100).toFixed(1)),
      rangeHitPct: Number(((rangeHits / evaluated.length) * 100).toFixed(1)),
      avgBrier: Number(avgBrier.toFixed(3)),
    };
  }, [forecasts]);

  const handlePushMt5Bridge = async () => {
    setRelayBusy(true);
    setRelayFeedback(null);
    try {
      const res = await fetch('/api/bridge/mt5-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instrument,
          bid: payload.bidPrice || 2650,
          ask: payload.askPrice || 2650.54,
          buyVolume: Number(mt5BuyVol) || 0,
          sellVolume: Number(mt5SellVol) || 0,
          bidDepthQty: Number(mt5BidDepth) || 0,
          askDepthQty: Number(mt5AskDepth) || 0,
          largeBuyNotionalUsd: Number(mt5BuyVol) > Number(mt5SellVol) ? 1450000 : 420000,
          largeSellNotionalUsd: Number(mt5SellVol) > Number(mt5BuyVol) ? 1380000 : 390000,
          openInterest: 482310,
          openInterestDeltaPct: 2.4,
          sourceName: 'MT5 XM Local Bridge',
        }),
      });
      if (!res.ok) throw new Error('Gagal mengirim snapshot MT5 Relay');
      setRelayFeedback('Snapshot MT5 Push Relay diterima dan Trade 1D diperbarui.');
      await onRefreshMarket();
    } catch (e) {
      setRelayFeedback(e instanceof Error ? e.message : 'Gagal push MT5');
    } finally {
      setRelayBusy(false);
    }
  };

  const handleClearMt5Bridge = async () => {
    setRelayBusy(true);
    setRelayFeedback(null);
    try {
      await fetch(`/api/bridge/mt5-push?instrument=${instrument}`, { method: 'DELETE' });
      setRelayFeedback('MT5 Push Relay diputuskan. JINI kembali memeriksa ketersediaan feed.');
      await onRefreshMarket();
    } finally {
      setRelayBusy(false);
    }
  };

  const tabButton = (id: WorkspaceTabId, label: string) => (
    <button
      key={id}
      type="button"
      onClick={() => onTabChange(id)}
      className={`px-3 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
        activeTab === id
          ? 'bg-sky-600/20 border-sky-500/60 text-sky-300'
          : 'bg-[#0B111C] border-[#1B2538] text-slate-400 hover:text-slate-200'
      }`}
    >
      {label}
    </button>
  );

  const isSmcSummaryTab =
    activeTab === 'TF1' ||
    activeTab === 'TF5' ||
    activeTab === 'TF15' ||
    activeTab === 'TF1H' ||
    activeTab === 'TF4H';

  return (
    <section className="space-y-3">
      {/* Tab Navigation Strip */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {tabButton('TF1', 'Ringkasan TF1')}
        {tabButton('TF5', 'Ringkasan TF5')}
        {tabButton('TF15', 'Ringkasan TF15')}
        {tabButton('TF1H', 'Ringkasan TF1H')}
        {tabButton('TF4H', 'Ringkasan TF4H')}
        {tabButton('TRADE_1D_FLOW', 'Trade 1D Flow & Cycle')}
        {tabButton('FORECAST_LOG', `Rekaman Pre-London & EOD (${forecasts.length})`)}
        {tabButton('BACKTEST_AUDIT', 'Backtest & Audit Data')}
      </div>

      {/* 1. Ringkasan TF1..TF4H (Matches Original Terminal Bottom Layout) */}
      {isSmcSummaryTab && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          <div className="lg:col-span-8 bg-[#0B111C] border border-[#1B2538] rounded-md p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-[#162032] pb-2">
              <h3 className="text-xs font-semibold text-white">
                Ringkasan Analisis SMC · {activeTab}
              </h3>
              <span className="text-[11px] font-mono text-sky-400">
                {instrument} · {smc.timeframe}
              </span>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">{smc.summaryText}</p>

            {(smc.sessionContext || smc.liquidityEvent || smc.orderFlowEvidence) && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px]">
                {smc.sessionContext && (
                  <div className="bg-[#080D16] border border-[#162032] rounded p-2.5 space-y-1">
                    <div className="font-mono text-[10px] text-sky-400 font-semibold">
                      SESSION HANDOVER ({smc.sessionContext.dstActiveNote.split('·')[0].trim()})
                    </div>
                    <div className="text-slate-300 leading-snug">
                      {smc.sessionContext.summary}
                    </div>
                    <div className="font-mono text-[10px] text-slate-500">
                      Overlap Zero-Double-Count:{' '}
                      {smc.sessionContext.overlapVolumeAudit.zeroDoubleCountVerified ? 'VERIFIED' : 'CHECK'}
                    </div>
                  </div>
                )}

                {smc.liquidityEvent && (
                  <div className="bg-[#080D16] border border-[#162032] rounded p-2.5 space-y-1">
                    <div className="font-mono text-[10px] text-amber-300 font-semibold">
                      LIQUIDITY INTELLIGENCE ({smc.liquidityEvent.confirmed ? 'CONFIRMED' : 'MONITOR'})
                    </div>
                    <div className="text-slate-300 leading-snug">{smc.liquidityEvent.summary}</div>
                    {smc.marketStructure && (
                      <div className="font-mono text-[10px] text-slate-400">
                        {smc.marketStructure.summary}
                      </div>
                    )}
                  </div>
                )}

                {smc.orderFlowEvidence && (
                  <div className="bg-[#080D16] border border-[#162032] rounded p-2.5 space-y-1">
                    <div className="font-mono text-[10px] text-emerald-400 font-semibold">
                      EFFORT VS RESULT (3 LAYER)
                    </div>
                    <div className="text-slate-300 leading-snug">
                      {smc.orderFlowEvidence.modelInterpretation.institutionalConflictSummary}
                    </div>
                    <div className="font-mono text-[10px] text-slate-500">
                      {smc.orderFlowEvidence.observedData.dataAvailabilityNote}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1">
              {smc.mtfRows.map((row) => (
                <div
                  key={row.timeframe}
                  className="bg-[#080D16] border border-[#162032] rounded p-2 text-[11px] font-mono"
                >
                  <div className="flex items-center justify-between text-slate-400">
                    <span>{row.timeframe}</span>
                    <span>RSI {row.rsi14}</span>
                  </div>
                  <div
                    className={`mt-1 font-semibold ${
                      row.bias === 'BULLISH'
                        ? 'text-emerald-400'
                        : row.bias === 'BEARISH'
                        ? 'text-rose-400'
                        : 'text-amber-300'
                    }`}
                  >
                    {row.bias}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Sentimen Pasar Gauge */}
          <div className="lg:col-span-4 bg-[#0B111C] border border-[#1B2538] rounded-md p-4 flex flex-col items-center justify-center">
            <div className="w-full flex items-center justify-between text-xs font-semibold text-slate-200 mb-2">
              <span>Sentimen Struktur Chart</span>
              <span className="font-mono text-slate-400">{smc.timeframe}</span>
            </div>
            <svg viewBox="0 0 180 105" className="w-44 h-28">
              <path
                d="M 20 90 A 70 70 0 0 1 160 90"
                fill="none"
                stroke="#1E293B"
                strokeWidth="12"
                strokeLinecap="round"
              />
              <path
                d="M 20 90 A 70 70 0 0 1 160 90"
                fill="none"
                stroke={
                  smc.sentimentBullPct >= 55
                    ? '#10B981'
                    : smc.sentimentBullPct <= 45
                    ? '#EF4444'
                    : '#F59E0B'
                }
                strokeWidth="12"
                strokeLinecap="round"
                strokeDasharray={`${(smc.sentimentBullPct / 100) * 220} 220`}
              />
              <text
                x="90"
                y="78"
                textAnchor="middle"
                className="fill-white text-lg font-bold font-mono"
              >
                {smc.sentimentBullPct}%
              </text>
              <text x="90" y="96" textAnchor="middle" className="fill-slate-400 text-[10px]">
                {smc.sentimentBullPct >= 55
                  ? 'Bullish Bias'
                  : smc.sentimentBullPct <= 45
                  ? 'Bearish Bias'
                  : 'Netral / Konsolidasi'}
              </text>
            </svg>
          </div>
        </div>
      )}

      {/* 2. Trade 1D Flow, Order Book, Large Trades & Cycle */}
      {activeTab === 'TRADE_1D_FLOW' && (
        <div className="space-y-3">
          {/* 5-Stage Daily Forecast Cycle */}
          <div className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <h3 className="text-xs font-semibold text-white">
                JINI Daily Forecast Cycle ({trade1d.sessionBoundary})
              </h3>
              <span className="text-[11px] font-mono text-slate-400">
                Horizon: {trade1d.horizon}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {CYCLE_STAGES.map((st) => {
                const active = trade1d.cycleStage === st.id;
                return (
                  <div
                    key={st.id}
                    className={`px-2.5 py-2 rounded border text-[11px] font-medium ${
                      active
                        ? 'bg-sky-950/50 border-sky-500/60 text-sky-300'
                        : 'bg-[#080D16] border-[#162032] text-slate-400'
                    }`}
                  >
                    {st.label}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Hierarchical Session Components + 8-Pillar Audit Table */}
          <div className="bg-[#0B111C] border border-[#1B2538] rounded-md overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[#162032]">
              <div>
                <h3 className="text-xs font-semibold text-white">
                  Arsitektur Hierarkis Sesi & Rincian 8 Pilar ({trade1d.weightModelLabel})
                </h3>
                <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                  {trade1d.formulaExplanation} · {trade1d.probabilityNote}
                </p>
              </div>
              <span className="text-[11px] font-mono text-sky-400">
                Initial: {trade1d.initialStrengthClass} · Active: {trade1d.directionStrengthClass} ({trade1d.lockType})
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 p-3 border-b border-[#162032] bg-[#080D16]">
              {trade1d.sessionComponents.map((c) => (
                <div key={c.id} className="border border-[#162032] rounded p-2.5 space-y-1 bg-[#0B111C]">
                  <div className="flex items-center justify-between text-[11px] font-mono">
                    <span className="text-sky-400 font-semibold">{c.weightPct}%</span>
                    <span
                      className={
                        !c.available || c.score === null
                          ? 'text-slate-500'
                          : c.score >= 15
                          ? 'text-emerald-400 font-bold'
                          : c.score <= -15
                          ? 'text-rose-400 font-bold'
                          : 'text-amber-300 font-bold'
                      }
                    >
                      {c.available && c.score !== null ? `${c.score >= 0 ? '+' : ''}${c.score}` : 'UNAV'}
                    </span>
                  </div>
                  <div className="text-xs font-semibold text-white">{c.label}</div>
                  <div className="text-[10px] font-mono text-slate-400">
                    q={c.qualityFactor} · w_eff={c.effectiveWeight}
                  </div>
                  <div className="text-[10px] text-slate-400 leading-snug">{c.antiDoubleCountNote}</div>
                </div>
              ))}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs font-mono tabular-nums">
                <thead>
                  <tr className="bg-[#080D16] text-slate-400 border-b border-[#162032] text-left">
                    <th className="py-2 px-3">Pilar</th>
                    <th className="py-2 px-3">Sumber & Pemilik Sesi</th>
                    <th className="py-2 px-3 text-right">q_i</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3 text-right">s_i</th>
                    <th className="py-2 px-3">Ringkasan Bukti & Anti-Double-Counting</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#141E30]">
                  {trade1d.pillars.map((p) => (
                    <tr key={p.id} className="hover:bg-[#0F1726]">
                      <td className="py-2 px-3 font-semibold text-sky-400">{p.id}</td>
                      <td className="py-2 px-3 font-sans text-slate-200">
                        <div>{p.name}</div>
                        <div className="text-[10px] font-mono text-sky-300/80">
                          Owner: {p.sessionOwner} · {p.source}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right text-slate-300">{p.qualityFactor.toFixed(2)}</td>
                      <td
                        className={`py-2 px-3 font-semibold ${
                          p.status === 'BULLISH'
                            ? 'text-emerald-400'
                            : p.status === 'BEARISH'
                            ? 'text-rose-400'
                            : p.status === 'UNAVAILABLE'
                            ? 'text-slate-500'
                            : 'text-amber-300'
                        }`}
                      >
                        {p.available ? p.status : 'UNAVAILABLE'}
                      </td>
                      <td className="py-2 px-3 text-right text-slate-200">
                        {p.available && p.score !== null ? `${p.score >= 0 ? '+' : ''}${p.score}` : '—'}
                      </td>
                      <td className="py-2 px-3 font-sans text-[11px] text-slate-300">
                        <div>{p.summary}</div>
                        <div className="text-[10px] text-slate-500 mt-0.5">{p.auditDetail}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-2.5 border-t border-[#162032] bg-[#080D16] text-[11px]">
              <div className="font-mono font-semibold text-slate-300 mb-1">
                Riwayat Revisi Arah Harian ({trade1d.revisions.length})
              </div>
              {trade1d.revisions.length === 0 ? (
                <div className="text-slate-400">
                  Belum ada revisi arah sejak baseline harian dikunci ({trade1d.initialDirection}). Pergerakan tick, M5/M15, dan Order Book tidak mengubah arah harian secara sepihak.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {trade1d.revisions.map((rev) => (
                    <div
                      key={rev.id}
                      className="flex flex-wrap items-start justify-between gap-2 border border-amber-500/30 bg-amber-950/15 rounded p-2"
                    >
                      <div className="space-y-0.5">
                        <div className="font-mono text-amber-300 font-semibold">
                          {rev.previousDirection} → {rev.newDirection} · [{rev.triggerRule}] @{rev.observedPrice.toFixed(dec)}
                        </div>
                        <div className="text-slate-200">{rev.aiReason}</div>
                        <div className="text-[10px] text-slate-400">
                          Bukti: {rev.triggerEvidence.join(' · ')}
                        </div>
                      </div>
                      <span className="font-mono text-[10px] text-slate-400 shrink-0">
                        {rev.timestampIso}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Non-Overlapping MTF Aggressor Volume & Price Response Matrix */}
          <div className="bg-[#0B111C] border border-[#1B2538] rounded-md overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[#162032]">
              <div>
                <h3 className="text-xs font-semibold text-white">
                  Executed Buy/Sell Flow MTF (Interval Non-Overlapping)
                </h3>
                <p className="text-[11px] text-slate-400">
                  ΔV = V_BUY − V_SELL · Delta Ratio = ΔV / (V_BUY + V_SELL) × 100% · Diverifikasi terhadap Respons Harga
                </p>
              </div>
              <span className="text-[11px] font-mono text-sky-400">
                {payload.sourceLabel}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs font-mono tabular-nums">
                <thead>
                  <tr className="bg-[#080D16] text-slate-400 border-b border-[#162032] text-left">
                    <th className="py-2 px-3">TF</th>
                    <th className="py-2 px-3">Jendela Disjoin</th>
                    <th className="py-2 px-3 text-right">V_BUY</th>
                    <th className="py-2 px-3 text-right">V_SELL</th>
                    <th className="py-2 px-3 text-right">Net ΔV</th>
                    <th className="py-2 px-3 text-right">Delta Ratio</th>
                    <th className="py-2 px-3 text-right">Δ Harga</th>
                    <th className="py-2 px-3">Respons Harga</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#141E30]">
                  {trade1d.mtfDeltaBuckets.map((b) => (
                    <tr key={b.timeframe} className="hover:bg-[#0F1726]">
                      <td className="py-2 px-3 font-semibold text-white">{b.timeframe}</td>
                      <td className="py-2 px-3 text-slate-400 font-sans text-[11px]">
                        {b.intervalNote}
                      </td>
                      <td className="py-2 px-3 text-right text-emerald-400">
                        {b.available ? b.buyVolume.toLocaleString('en-US') : 'N/A'}
                      </td>
                      <td className="py-2 px-3 text-right text-rose-400">
                        {b.available ? b.sellVolume.toLocaleString('en-US') : 'N/A'}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-semibold ${
                          !b.available
                            ? 'text-slate-500'
                            : b.netDelta >= 0
                            ? 'text-emerald-400'
                            : 'text-rose-400'
                        }`}
                      >
                        {b.available
                          ? `${b.netDelta >= 0 ? '+' : ''}${b.netDelta.toLocaleString('en-US')}`
                          : 'N/A'}
                      </td>
                      <td
                        className={`py-2 px-3 text-right ${
                          !b.available
                            ? 'text-slate-500'
                            : b.deltaRatioPct >= 0
                            ? 'text-emerald-400'
                            : 'text-rose-400'
                        }`}
                      >
                        {b.available
                          ? `${b.deltaRatioPct >= 0 ? '+' : ''}${b.deltaRatioPct}%`
                          : 'N/A'}
                      </td>
                      <td
                        className={`py-2 px-3 text-right ${
                          !b.available
                            ? 'text-slate-500'
                            : b.priceChangePct >= 0
                            ? 'text-emerald-400'
                            : 'text-rose-400'
                        }`}
                      >
                        {b.available
                          ? `${b.priceChangePct >= 0 ? '+' : ''}${b.priceChangePct}%`
                          : 'N/A'}
                      </td>
                      <td className="py-2 px-3 text-[11px] text-slate-300">{b.priceResponse}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Order Book, Large Trade Proxy, Historical Flow Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">Order Book / Market Depth</span>
                <span className="font-mono text-[11px] text-sky-400">
                  {trade1d.orderBook.available ? 'LIVE' : 'UNAVAILABLE'}
                </span>
              </div>
              {trade1d.orderBook.available ? (
                <div className="space-y-1.5 font-mono tabular-nums text-[11px]">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Antrean Bid</span>
                    <span className="text-emerald-400">
                      {trade1d.orderBook.totalBidQty.toLocaleString('en-US')}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Antrean Ask</span>
                    <span className="text-rose-400">
                      {trade1d.orderBook.totalAskQty.toLocaleString('en-US')}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Imbalance</span>
                    <span className="text-white">{trade1d.orderBook.imbalancePct}%</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Bid / Ask Wall</span>
                    <span className="text-slate-200">
                      {trade1d.orderBook.bidWallPrice?.toFixed(dec)} /{' '}
                      {trade1d.orderBook.askWallPrice?.toFixed(dec)}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-slate-400">{trade1d.orderBook.source}</p>
              )}
            </div>

            <div className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">Large Trade Activity</span>
                <span className="font-mono text-[11px] text-sky-400">
                  {trade1d.largeTrades.available ? 'LIVE' : 'UNAVAILABLE'}
                </span>
              </div>
              {trade1d.largeTrades.available ? (
                <div className="space-y-1.5 font-mono tabular-nums text-[11px]">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Label Proxy</span>
                    <span className="text-slate-200">Institutional Proxy</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Large BUY Prints</span>
                    <span className="text-emerald-400">
                      {trade1d.largeTrades.largeBuyCount} ($
                      {(trade1d.largeTrades.largeBuyNotionalUsd / 1000).toFixed(0)}k)
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Large SELL Prints</span>
                    <span className="text-rose-400">
                      {trade1d.largeTrades.largeSellCount} ($
                      {(trade1d.largeTrades.largeSellNotionalUsd / 1000).toFixed(0)}k)
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Eksekusi Bertahap</span>
                    <span className="text-white">
                      {trade1d.largeTrades.staggeredExecutionDetected ? 'Terdeteksi' : 'Minimal'}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-slate-400">
                  Feed transaksi ukuran besar belum terhubung. JINI tidak mengarang klasifikasi pelaku.
                </p>
              )}
            </div>

            <div className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">Historical Market Memory</span>
                <span className="font-mono text-[11px] text-sky-400">D-1 · 3D · 5D</span>
              </div>
              {trade1d.historicalFlow.available ? (
                <div className="space-y-1.5 font-mono tabular-nums text-[11px]">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Prev Day H / L</span>
                    <span className="text-white">
                      {trade1d.historicalFlow.prevDayHigh.toFixed(dec)} /{' '}
                      {trade1d.historicalFlow.prevDayLow.toFixed(dec)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">3D Range</span>
                    <span className="text-slate-200">
                      {trade1d.historicalFlow.threeDayLow.toFixed(dec)} –{' '}
                      {trade1d.historicalFlow.threeDayHigh.toFixed(dec)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">5D Range</span>
                    <span className="text-slate-200">
                      {trade1d.historicalFlow.fiveDayLow.toFixed(dec)} –{' '}
                      {trade1d.historicalFlow.fiveDayHigh.toFixed(dec)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">ATR(14) D1</span>
                    <span className="text-sky-300">
                      {trade1d.historicalFlow.atr14Daily.toFixed(dec)}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-slate-400">Data historis D1 sedang dimuat.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 3. Permanent Pre-London Snapshots & End-of-Day Forward Test Evaluation */}
      {activeTab === 'FORECAST_LOG' && (
        <div className="space-y-3">
          {forwardStats && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3">
                <div className="text-[11px] text-slate-400">Hari Terevaluasi (Forward)</div>
                <div className="text-lg font-mono font-bold text-white mt-0.5">
                  {forwardStats.count} / 30 Hari Target
                </div>
              </div>
              <div className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3">
                <div className="text-[11px] text-slate-400">Akurasi Arah Pre-London</div>
                <div className="text-lg font-mono font-bold text-emerald-400 mt-0.5">
                  {forwardStats.winRatePct}%
                </div>
              </div>
              <div className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3">
                <div className="text-[11px] text-slate-400">Ketepatan Rentang Harga</div>
                <div className="text-lg font-mono font-bold text-sky-400 mt-0.5">
                  {forwardStats.rangeHitPct}%
                </div>
              </div>
              <div className="bg-[#0B111C] border border-[#1B2538] rounded-md p-3">
                <div className="text-[11px] text-slate-400">Rata-rata Brier Score</div>
                <div className="text-lg font-mono font-bold text-white mt-0.5">
                  {forwardStats.avgBrier}
                </div>
              </div>
            </div>
          )}

          {forecasts.length === 0 ? (
            <div className="bg-[#0B111C] border border-[#1B2538] rounded-md p-6 text-center space-y-2">
              <Lock className="w-6 h-6 text-slate-500 mx-auto" />
              <div className="text-sm font-semibold text-white">
                Belum Ada Rekaman Pre-London untuk {instrument}
              </div>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Masuk dengan akun Google dan klik "Kunci Prediksi Pre-London Permanen" pada panel
                Trade 1D untuk menyimpan baseline harian yang tidak dapat ditimpa.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {forecasts.map((rec) => (
                <div
                  key={rec.id}
                  className="bg-[#0B111C] border border-[#1B2538] rounded-md p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#162032] pb-2">
                    <div className="flex items-center gap-2 text-xs font-mono">
                      <span className="font-bold text-white">{rec.tradingDate}</span>
                      <span className="text-slate-500">·</span>
                      <span className="text-sky-400">{rec.instrument}</span>
                      <span className="text-slate-500">·</span>
                      <span
                        className={
                          rec.preLondonSnapshot.direction === 'BULLISH'
                            ? 'text-emerald-400 font-semibold'
                            : rec.preLondonSnapshot.direction === 'BEARISH'
                            ? 'text-rose-400 font-semibold'
                            : 'text-amber-300 font-semibold'
                        }
                      >
                        Pre-London: {rec.preLondonSnapshot.direction} (
                        {rec.preLondonSnapshot.calibratedProbability > 0
                          ? `${rec.preLondonSnapshot.calibratedProbability}%`
                          : 'Belum Terkalibrasi'}
                        )
                      </span>
                    </div>
                    <span className="text-[11px] font-mono text-slate-400">
                      Status: {rec.status}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono tabular-nums">
                    <div>
                      <span className="text-slate-400 block">Anchor Price (Locked)</span>
                      <span className="text-white">
                        {rec.preLondonSnapshot.anchorPrice.toFixed(dec)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Estimasi Rentang</span>
                      <span className="text-sky-300">
                        {rec.preLondonSnapshot.rangeLow.toFixed(dec)} –{' '}
                        {rec.preLondonSnapshot.rangeHigh.toFixed(dec)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Invalidasi</span>
                      <span className="text-rose-300">
                        {rec.preLondonSnapshot.invalidationLevel.toFixed(dec)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Kelengkapan Feed</span>
                      <span className="text-slate-200">
                        {rec.preLondonSnapshot.dataCompletenessPct}%
                      </span>
                    </div>
                  </div>

                  {rec.monitoringUpdates.length > 0 && (
                    <div className="bg-[#080D16] border border-[#162032] rounded p-2.5 space-y-1">
                      <div className="text-[11px] font-semibold text-slate-300">
                        Pembaruan Monitoring London–NY (Baseline Pre-London Tetap Utuh)
                      </div>
                      {rec.monitoringUpdates.map((m, idx) => (
                        <div
                          key={idx}
                          className="text-[11px] font-mono text-slate-400 flex flex-wrap gap-2"
                        >
                          <span className="text-sky-400">{m.sessionPhase}</span>
                          <span>@{m.observedPrice.toFixed(dec)}</span>
                          <span className="text-slate-200">[{m.pressureStatus}]</span>
                          <span className="font-sans text-slate-300">{m.note}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {rec.status !== 'EVALUATED_EOD' ? (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <select
                        value={monitorSession}
                        onChange={(e) => setMonitorSession(e.target.value as 'LONDON' | 'NEW_YORK')}
                        className="bg-[#080D16] border border-[#1B2538] rounded px-2 py-1 text-xs text-slate-200"
                      >
                        <option value="LONDON">Sesi London</option>
                        <option value="NEW_YORK">Sesi New York</option>
                      </select>
                      <select
                        value={monitorStatus}
                        onChange={(e) =>
                          setMonitorStatus(
                            e.target.value as 'SUPPORTING' | 'CONFLICTING' | 'INVALIDATED'
                          )
                        }
                        className="bg-[#080D16] border border-[#1B2538] rounded px-2 py-1 text-xs text-slate-200"
                      >
                        <option value="SUPPORTING">Mendukung Prediksi</option>
                        <option value="CONFLICTING">Bertentangan</option>
                        <option value="INVALIDATED">Menyentuh Invalidasi</option>
                      </select>
                      <input
                        type="text"
                        value={monitorNote}
                        onChange={(e) => setMonitorNote(e.target.value)}
                        placeholder="Catatan order flow London/NY..."
                        className="flex-1 min-w-[180px] bg-[#080D16] border border-[#1B2538] rounded px-2.5 py-1 text-xs text-white placeholder:text-slate-500"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          onAppendMonitoring(rec, {
                            timestampIso: new Date().toISOString(),
                            sessionPhase: monitorSession,
                            observedPrice: payload.spotPrice,
                            pressureStatus: monitorStatus,
                            note: monitorNote.trim() || 'Observasi rutin London–NY.',
                          });
                          setMonitorNote('');
                        }}
                        className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-white rounded"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Tambah Log
                      </button>
                      <button
                        type="button"
                        onClick={() => onFinalizeEod(rec)}
                        className="flex items-center gap-1 px-3 py-1 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Evaluasi EOD Sekarang
                      </button>
                    </div>
                  ) : (
                    rec.eodEvaluation && (
                      <div className="bg-emerald-950/20 border border-emerald-500/30 rounded p-2.5 text-[11px] font-mono tabular-nums flex flex-wrap items-center justify-between gap-3">
                        <span>
                          Actual Close: {rec.eodEvaluation.actualClosePrice.toFixed(dec)} · Arah:{' '}
                          <strong
                            className={
                              rec.eodEvaluation.directionCorrect
                                ? 'text-emerald-400'
                                : 'text-rose-400'
                            }
                          >
                            {rec.eodEvaluation.directionCorrect ? 'BENAR' : 'MELESET'}
                          </strong>
                        </span>
                        <span>
                          Range Hit: {rec.eodEvaluation.rangeHit ? 'YA' : 'TIDAK'} · Brier:{' '}
                          {rec.eodEvaluation.brierScore} · Net Return:{' '}
                          {rec.eodEvaluation.netPnlAfterCosts >= 0 ? '+' : ''}
                          {rec.eodEvaluation.netPnlAfterCosts}%
                        </span>
                      </div>
                    )
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 4. Backtest Walk-Forward & Data Audit + Source Config */}
      {activeTab === 'BACKTEST_AUDIT' && (
        <div className="space-y-4">
          {/* Technical Choices & Execution Cost Config (Section 8) */}
          <div className="bg-[#0B111C] border border-[#1B2538] rounded-md p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#162032] pb-2">
              <h3 className="text-xs font-semibold text-white">
                Konfigurasi Sumber Data Utama & Biaya Transaksi (Bagian 8)
              </h3>
              <span className="text-[11px] font-mono text-slate-400">
                Spread + Slippage: {bridgeConfig.spreadCostBps + bridgeConfig.slippageCostBps} bps
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Sumber Utama Gold (XAUUSD)
                </label>
                <select
                  value={bridgeConfig.goldPrimarySource}
                  onChange={(e) =>
                    onUpdateBridgeConfig({
                      ...bridgeConfig,
                      goldPrimarySource: e.target.value as GoldPrimarySource,
                    })
                  }
                  className="w-full bg-[#080D16] border border-[#1B2538] rounded px-2.5 py-1.5 text-slate-100"
                >
                  <option value="COMEX_PRIMARY">COMEX Futures Utama + MT5 Pembanding</option>
                  <option value="MT5_PRIMARY">MT5 XM Utama + COMEX Konfirmasi</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Sumber Utama BTC (BTCUSDT)
                </label>
                <select
                  value={bridgeConfig.btcPrimarySource}
                  onChange={(e) =>
                    onUpdateBridgeConfig({
                      ...bridgeConfig,
                      btcPrimarySource: e.target.value as BtcPrimarySource,
                    })
                  }
                  className="w-full bg-[#080D16] border border-[#1B2538] rounded px-2.5 py-1.5 text-slate-100"
                >
                  <option value="BINANCE_SPOT_PERP">Binance Spot + Futures BTCUSDT</option>
                  <option value="MT5_PRIMARY">MT5 XM Utama + Exchange Konfirmasi</option>
                  <option value="MULTI_EXCHANGE_MT5">Gabungan Multi-Exchange + MT5 XM</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Asumsi Spread (bps)
                </label>
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={bridgeConfig.spreadCostBps}
                  onChange={(e) =>
                    onUpdateBridgeConfig({
                      ...bridgeConfig,
                      spreadCostBps: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full bg-[#080D16] border border-[#1B2538] rounded px-2.5 py-1.5 font-mono text-slate-100"
                />
              </div>

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Asumsi Slippage (bps)
                </label>
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={bridgeConfig.slippageCostBps}
                  onChange={(e) =>
                    onUpdateBridgeConfig({
                      ...bridgeConfig,
                      slippageCostBps: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full bg-[#080D16] border border-[#1B2538] rounded px-2.5 py-1.5 font-mono text-slate-100"
                />
              </div>
            </div>
          </div>

          {/* Walk-Forward Backtest Results vs Baselines */}
          <div className="bg-[#0B111C] border border-[#1B2538] rounded-md p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-white">
                  Walk-Forward Backtest & Perbandingan Baseline ({instrument})
                </h3>
                <p className="text-[11px] text-slate-400">{backtest.walkForwardSplitNote}</p>
              </div>
              <span
                className={`px-2.5 py-1 text-[11px] font-mono rounded border ${
                  backtest.beatsBaselines
                    ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
                    : 'border-amber-500/40 bg-amber-950/25 text-amber-300'
                }`}
              >
                {backtest.beatsBaselines
                  ? 'UNGGUL DARI BASELINE SEDERHANA'
                  : 'BELUM UNGGUL DARI BASELINE'}
              </span>
            </div>

            {/* 3-Session Ablation Test: Asia-only vs Asia+London vs Asia+London+NY */}
            <div className="bg-[#080D16] border border-[#162032] rounded p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-mono font-semibold text-sky-300">
                  UJI ABLASI 3 SESI ({instrument}) · {backtest.sessionTargetNote}
                </span>
                <span className="text-[11px] font-mono text-slate-400">
                  {backtest.ablationNote}
                </span>
              </div>
              {backtest.ablationAvailable ? (
                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs font-mono tabular-nums">
                  <div className="bg-[#0B111C] border border-[#162032] rounded p-2">
                    <div className="text-[10px] text-slate-400 font-sans">1. Asia-Only</div>
                    <div className="text-sm font-bold text-slate-200 mt-0.5">
                      {backtest.asiaOnlyWinRatePct}%
                    </div>
                  </div>
                  <div className="bg-[#0B111C] border border-[#162032] rounded p-2">
                    <div className="text-[10px] text-slate-400 font-sans">2. Asia + London</div>
                    <div className="text-sm font-bold text-emerald-400 mt-0.5">
                      {backtest.asiaLondonWinRatePct}%
                    </div>
                  </div>
                  <div className="bg-[#0B111C] border border-[#162032] rounded p-2">
                    <div className="text-[10px] text-slate-400 font-sans">3. Asia+Ldn+NY</div>
                    <div className="text-sm font-bold text-sky-300 mt-0.5">
                      {backtest.asiaLondonNyWinRatePct}%
                    </div>
                  </div>
                  <div className="bg-[#0B111C] border border-[#162032] rounded p-2">
                    <div className="text-[10px] text-slate-400 font-sans">Lift London vs Asia</div>
                    <div
                      className={`text-sm font-bold mt-0.5 ${
                        (backtest.londonLiftVsAsiaPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {(backtest.londonLiftVsAsiaPct ?? 0) >= 0 ? '+' : ''}
                      {backtest.londonLiftVsAsiaPct}%
                    </div>
                  </div>
                  <div className="bg-[#0B111C] border border-[#162032] rounded p-2">
                    <div className="text-[10px] text-slate-400 font-sans">False Breakout Asia</div>
                    <div className="text-sm font-bold text-amber-300 mt-0.5">
                      {backtest.falseBreakoutCount} ({backtest.falseBreakoutRatePct}%)
                    </div>
                  </div>
                  <div className="bg-[#0B111C] border border-[#162032] rounded p-2">
                    <div className="text-[10px] text-slate-400 font-sans">NY Reversal Rate</div>
                    <div className="text-sm font-bold text-rose-300 mt-0.5">
                      {backtest.nyReversalCount} ({backtest.nyReversalRatePct}%)
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-[11px] text-amber-300">
                  Data intraday historis 3 sesi belum mencukupi; JINI tidak mengarang data intraday buatan.
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs font-mono tabular-nums">
              <div className="bg-[#080D16] border border-[#162032] rounded p-2.5">
                <div className="text-[10px] text-slate-400 font-sans">Akurasi JINI (Ldn→NY)</div>
                <div className="text-base font-bold text-white mt-0.5">
                  {backtest.jiniWinRatePct}%
                </div>
              </div>
              <div className="bg-[#080D16] border border-[#162032] rounded p-2.5">
                <div className="text-[10px] text-slate-400 font-sans">Baseline Return D-1</div>
                <div className="text-base font-bold text-slate-300 mt-0.5">
                  {backtest.baselineD1WinRatePct}%
                </div>
              </div>
              <div className="bg-[#080D16] border border-[#162032] rounded p-2.5">
                <div className="text-[10px] text-slate-400 font-sans">Baseline Sesi Asia</div>
                <div className="text-base font-bold text-slate-300 mt-0.5">
                  {backtest.baselineH4WinRatePct}%
                </div>
              </div>
              <div className="bg-[#080D16] border border-[#162032] rounded p-2.5">
                <div className="text-[10px] text-slate-400 font-sans">Brier Score</div>
                <div className="text-base font-bold text-sky-300 mt-0.5">
                  {backtest.brierScore}
                </div>
              </div>
              <div className="bg-[#080D16] border border-[#162032] rounded p-2.5">
                <div className="text-[10px] text-slate-400 font-sans">Net Return (After Cost)</div>
                <div
                  className={`text-base font-bold mt-0.5 ${
                    backtest.totalNetReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {backtest.totalNetReturnPct >= 0 ? '+' : ''}
                  {backtest.totalNetReturnPct}%
                </div>
              </div>
              <div className="bg-[#080D16] border border-[#162032] rounded p-2.5">
                <div className="text-[10px] text-slate-400 font-sans">Max Drawdown</div>
                <div className="text-base font-bold text-rose-300 mt-0.5">
                  -{backtest.maxDrawdownPct}%
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs font-mono tabular-nums">
              <div className="bg-[#080D16] border border-[#162032] rounded p-2">
                <div className="text-[10px] text-slate-400 font-sans">Rata-rata Coverage</div>
                <div className="text-sm font-bold text-sky-300 mt-0.5">{backtest.coveragePct}%</div>
              </div>
              <div className="bg-[#080D16] border border-[#162032] rounded p-2">
                <div className="text-[10px] text-slate-400 font-sans">Prediction Stability</div>
                <div className="text-sm font-bold text-emerald-300 mt-0.5">
                  {backtest.predictionStabilityPct}%
                </div>
              </div>
              <div className="bg-[#080D16] border border-[#162032] rounded p-2">
                <div className="text-[10px] text-slate-400 font-sans">Avg Post-London Move</div>
                <div className="text-sm font-bold text-sky-300 mt-0.5">
                  {backtest.postLondonAvgMovePct !== null ? `${backtest.postLondonAvgMovePct}%` : '—'}
                </div>
              </div>
              <div className="bg-[#080D16] border border-[#162032] rounded p-2">
                <div className="text-[10px] text-slate-400 font-sans">False Reversals</div>
                <div className="text-sm font-bold text-amber-300 mt-0.5">
                  {backtest.falseReversalCount} ({backtest.falseReversalRatePct}%)
                </div>
              </div>
              <div className="bg-[#080D16] border border-[#162032] rounded p-2">
                <div className="text-[10px] text-slate-400 font-sans">Invalidation Hit Rate</div>
                <div className="text-sm font-bold text-slate-200 mt-0.5">
                  {backtest.invalidationHitRatePct}%
                </div>
              </div>
            </div>

            {backtest.rows.length > 0 && (
              <div className="max-h-56 overflow-y-auto border border-[#162032] rounded">
                <table className="w-full text-[11px] font-mono tabular-nums">
                  <thead className="sticky top-0 bg-[#080D16] text-slate-400 border-b border-[#162032] text-left">
                    <tr>
                      <th className="py-1.5 px-2.5">Tanggal</th>
                      <th className="py-1.5 px-2.5">Prediksi JINI</th>
                      <th className="py-1.5 px-2.5 text-right">Prob</th>
                      <th className="py-1.5 px-2.5 text-right">Open → Close</th>
                      <th className="py-1.5 px-2.5 text-right">Net Return</th>
                      <th className="py-1.5 px-2.5">Hasil</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#141E30]">
                    {backtest.rows.slice(0, 25).map((r) => (
                      <tr key={r.date} className="hover:bg-[#0F1726]">
                        <td className="py-1.5 px-2.5 text-slate-300">{r.date}</td>
                        <td
                          className={`py-1.5 px-2.5 font-semibold ${
                            r.jiniDirection === 'BULLISH'
                              ? 'text-emerald-400'
                              : r.jiniDirection === 'BEARISH'
                              ? 'text-rose-400'
                              : 'text-slate-400'
                          }`}
                        >
                          {r.jiniDirection}
                        </td>
                        <td className="py-1.5 px-2.5 text-right text-slate-300">{r.jiniProb}%</td>
                        <td className="py-1.5 px-2.5 text-right text-slate-300">
                          {r.anchorOpen.toFixed(dec)} → {r.actualClose.toFixed(dec)}
                        </td>
                        <td
                          className={`py-1.5 px-2.5 text-right ${
                            r.netReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {r.netReturnPct >= 0 ? '+' : ''}
                          {r.netReturnPct}%
                        </td>
                        <td
                          className={`py-1.5 px-2.5 ${
                            r.jiniCorrect ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {r.jiniCorrect ? 'HIT' : 'MISS'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Data Audit Matrix + MT5 Push Relay Tester */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
            <div className="lg:col-span-7 bg-[#0B111C] border border-[#1B2538] rounded-md p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <Database className="w-3.5 h-3.5 text-sky-400" />
                  Audit Ketersediaan Feed Aktual ({instrument})
                </h3>
                <button
                  type="button"
                  onClick={onRefreshMarket}
                  className="flex items-center gap-1 px-2 py-1 text-[11px] bg-[#080D16] border border-[#1B2538] rounded text-slate-300 hover:text-white"
                >
                  <RefreshCw className="w-3 h-3" />
                  Audit Ulang
                </button>
              </div>
              <div className="divide-y divide-[#141E30]">
                {payload.feedAudit.map((item) => (
                  <div key={item.id} className="py-2 flex items-start justify-between gap-3">
                    <div>
                      <div className="text-xs font-medium text-slate-200">{item.name}</div>
                      <div className="text-[11px] text-slate-400">
                        {item.source} · {item.detail}
                      </div>
                    </div>
                    <span
                      className={`text-[11px] font-mono font-semibold whitespace-nowrap ${
                        item.status === 'LIVE'
                          ? 'text-emerald-400'
                          : item.status === 'DELAYED'
                          ? 'text-amber-300'
                          : 'text-rose-400'
                      }`}
                    >
                      {item.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-5 bg-[#0B111C] border border-[#1B2538] rounded-md p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-emerald-400" />
                  MT5 Push Relay Bridge (/api/bridge/mt5-push)
                </h3>
                <span className="text-[11px] font-mono text-slate-400">
                  {payload.mt5BridgeConnected ? 'TERHUBUNG' : 'STANDBY'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Kirim payload snapshot dari MT5 Local Bridge Anda atau uji injeksi Executed BUY/SELL
                & DOM L2 secara langsung ke endpoint relay server.
              </p>

              <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Executed BUY Vol</label>
                  <input
                    type="number"
                    value={mt5BuyVol}
                    onChange={(e) => setMt5BuyVol(e.target.value)}
                    className="w-full bg-[#080D16] border border-[#1B2538] rounded px-2 py-1 text-white"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Executed SELL Vol</label>
                  <input
                    type="number"
                    value={mt5SellVol}
                    onChange={(e) => setMt5SellVol(e.target.value)}
                    className="w-full bg-[#080D16] border border-[#1B2538] rounded px-2 py-1 text-white"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">DOM Bid Qty</label>
                  <input
                    type="number"
                    value={mt5BidDepth}
                    onChange={(e) => setMt5BidDepth(e.target.value)}
                    className="w-full bg-[#080D16] border border-[#1B2538] rounded px-2 py-1 text-white"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">DOM Ask Qty</label>
                  <input
                    type="number"
                    value={mt5AskDepth}
                    onChange={(e) => setMt5AskDepth(e.target.value)}
                    className="w-full bg-[#080D16] border border-[#1B2538] rounded px-2 py-1 text-white"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={relayBusy}
                  onClick={handlePushMt5Bridge}
                  className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white rounded transition-colors"
                >
                  <Play className="w-3.5 h-3.5" />
                  Kirim Snapshot MT5
                </button>
                {payload.mt5BridgeConnected && (
                  <button
                    type="button"
                    disabled={relayBusy}
                    onClick={handleClearMt5Bridge}
                    className="flex items-center gap-1 px-2.5 py-1.5 text-xs bg-rose-950/50 border border-rose-500/40 text-rose-300 hover:bg-rose-900/50 rounded"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Putus
                  </button>
                )}
              </div>

              {relayFeedback && (
                <div className="text-[11px] font-mono text-sky-300 flex items-center gap-1.5">
                  <Clock className="w-3 h-3 shrink-0" />
                  {relayFeedback}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
