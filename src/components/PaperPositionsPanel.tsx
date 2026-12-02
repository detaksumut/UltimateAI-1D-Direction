import React from 'react';
import { Crosshair, Target, TrendingDown, TrendingUp } from 'lucide-react';
import type { Instrument } from '../types/market';
import {
  decimalsFor,
  summarizePaper,
  unrealizedR,
  type PaperPosition,
} from '../lib/paperTrading';
import { getNyCloseTradingDay, summarizePaperByDay } from '../lib/paperRecap';

interface Props {
  instrument: Instrument;
  positions: PaperPosition[];
  bid: number;
  ask: number;
}

function fmtTime(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
}

const statusMeta: Record<
  PaperPosition['status'],
  { label: string; cls: string }
> = {
  OPEN: { label: 'OPEN', cls: 'border-sky-500/40 bg-sky-950/40 text-sky-300' },
  TP2: { label: 'TP E', cls: 'border-emerald-500/40 bg-emerald-950/40 text-emerald-300' },
  SL: { label: 'SL', cls: 'border-rose-500/40 bg-rose-950/40 text-rose-300' },
};

type LevelKind = 'tpk' | 'tpn' | 'tpe' | 'sl';

function LevelMark({ reached, kind }: { reached: boolean | null; kind: LevelKind }) {
  if (reached === null) {
    return (
      <span className="text-slate-700" title="Tanpa target">
        —
      </span>
    );
  }
  if (reached) {
    const cls =
      kind === 'sl'
        ? 'text-rose-400'
        : kind === 'tpk'
        ? 'text-amber-400'
        : 'text-emerald-400';
    return (
      <span className={cls} title="Tercapai">
        ✓
      </span>
    );
  }
  return (
    <span className="text-slate-600" title="Tidak tercapai">
      ✗
    </span>
  );
}

export const PaperPositionsPanel: React.FC<Props> = ({ instrument, positions, bid, ask }) => {
  const dec = decimalsFor(instrument);
  const summary = summarizePaper(positions);
  const nowMs = Date.now();
  const dailyRecap = summarizePaperByDay(positions, instrument, { nowMs, limit: 5 });
  const todayRecapDate = getNyCloseTradingDay(instrument, nowMs).tradingDate;
  const open = positions.filter((p) => p.status === 'OPEN');
  const closed = positions.filter((p) => p.status !== 'OPEN').slice(0, 6);

  return (
    <div className="bg-[#0B111C] border border-[#1B2538] rounded-md overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[#1B2538] bg-[#0E1523]">
        <div className="flex items-center gap-2">
          <Crosshair className="w-3.5 h-3.5 text-sky-400" />
          <span className="text-xs font-semibold text-slate-200">AUTO PAPER TRADE (SMC)</span>
          <span className="text-[10px] font-mono text-slate-500">
            entry/SL/TP persis dari sinyal
          </span>
        </div>
        <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums">
          <span className="px-2 py-0.5 rounded border border-sky-500/40 bg-sky-950/40 text-sky-300">
            OPEN {summary.openCount}
          </span>
          <span
            className={`px-2 py-0.5 rounded border ${
              summary.totalR >= 0
                ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-300'
                : 'border-rose-500/40 bg-rose-950/40 text-rose-300'
            }`}
          >
            TOTAL R {summary.totalR >= 0 ? '+' : ''}
            {summary.totalR.toFixed(2)}
          </span>
          <span className="px-2 py-0.5 rounded border border-[#1B2538] bg-[#080C14] text-slate-400">
            WIN {summary.winRatePct === null ? '—' : `${summary.winRatePct}%`}
          </span>
          <span className="text-slate-500">
            {summary.wins}W / {summary.losses}L
          </span>
          <span className="px-2 py-0.5 rounded border border-amber-500/40 bg-amber-950/30 text-amber-300">
            TP-K {summary.tpConservativeHitRatePct === null ? '—' : `${summary.tpConservativeHitRatePct}%`}
          </span>
        </div>
      </div>

      <div className="px-3 py-2 border-b border-[#131D2E] bg-[#0A101A]">
        <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
          <span className="text-[10px] font-mono font-semibold text-slate-300">
            REKAP HARIAN (PAPER)
          </span>
          <span className="text-[10px] font-mono text-slate-600">
            batas hari 17:00 America/New_York (DST-aware)
          </span>
        </div>
        <div className="rounded border border-[#1B2538] overflow-hidden">
          {dailyRecap.map((row) => {
            const isToday = row.tradingDate === todayRecapDate;
            return (
              <div
                key={row.tradingDate}
                className={`flex flex-wrap items-center justify-between gap-2 px-2 py-1 text-[10px] font-mono tabular-nums border-b border-[#131D2E] last:border-b-0 ${
                  isToday ? 'bg-[#0E1A2B]' : ''
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className={isToday ? 'text-sky-300 font-semibold' : 'text-slate-400'}
                  >
                    {row.tradingDate}
                  </span>
                  {isToday && (
                    <span className="px-1 py-0.5 rounded border border-sky-500/40 bg-sky-950/40 text-sky-300">
                      HARI INI
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-slate-400">
                  <span>
                    {row.wins}W / {row.losses}L
                  </span>
                  <span className="text-slate-300">
                    WIN {row.winRatePct === null ? '—' : `${row.winRatePct}%`}
                  </span>
                  <span
                    className={row.totalR >= 0 ? 'text-emerald-300' : 'text-rose-300'}
                  >
                    {row.totalR >= 0 ? '+' : ''}
                    {row.totalR.toFixed(2)}R
                  </span>
                  {row.tpConservativeEligible > 0 && (
                    <span className="text-amber-300">
                      TP-K {row.tpConservativeHits}/{row.tpConservativeEligible}
                    </span>
                  )}
                  <span className="text-slate-500">OPEN {row.openCount}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {positions.length === 0 ? (
        <div className="px-3 py-4 text-[11px] font-mono text-slate-500">
          Menunggu sinyal BUY/SELL terkonfirmasi dari SMC engine...
        </div>
      ) : (
        <div className="divide-y divide-[#131D2E]">
          {open.length > 0 && (
            <div className="px-3 py-2 space-y-1.5">
              {open.map((p) => {
                const isBuy = p.direction === 'BUY';
                const r = unrealizedR(p, bid, ask);
                return (
                  <div
                    key={p.id}
                    className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums bg-[#090E17] border border-[#1B2538] rounded px-2 py-1.5"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-semibold ${
                          isBuy
                            ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-500/40'
                            : 'bg-rose-950/60 text-rose-300 border border-rose-500/40'
                        }`}
                      >
                        {isBuy ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                        {p.direction}
                      </span>
                      <span className="text-slate-400">{p.setupType ?? 'SMC'}</span>
                      {p.tpConservativeHit && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-950/40 border border-amber-500/30 text-amber-300">
                          TP-K ✓
                        </span>
                      )}
                      {p.tp1Hit && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-950/40 border border-emerald-500/30 text-emerald-300">
                          TP N ✓
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 text-slate-300">
                      <span>E <span className="text-white">{p.entry.toFixed(dec)}</span></span>
                      <span className="text-rose-300">SL {p.stopLoss.toFixed(dec)}</span>
                      {p.takeProfitConservative !== null && (
                        <span className="text-amber-300">TP-K {p.takeProfitConservative.toFixed(dec)}</span>
                      )}
                      <span className="text-emerald-300">TP N {p.takeProfit1.toFixed(dec)}</span>
                      <span className="text-emerald-300">TP E {p.takeProfit2.toFixed(dec)}</span>
                      <span className={r >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {r >= 0 ? '+' : ''}
                        {r.toFixed(2)}R
                      </span>
                      <span className="text-slate-500">{fmtTime(p.openedAtIso)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {closed.length > 0 && (
            <div className="px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                <span className="text-[10px] font-mono text-slate-500">RIWAYAT TERAKHIR</span>
                <span className="text-[10px] font-mono text-slate-600">
                  ✓ tercapai · ✗ tidak tercapai · — tanpa target
                </span>
              </div>
              <div className="overflow-x-auto rounded border border-[#1B2538]">
                <table className="min-w-full text-[10px] font-mono tabular-nums">
                  <thead>
                    <tr className="text-slate-500 border-b border-[#1B2538] bg-[#0A101A]">
                      <th className="text-left font-normal px-2 py-1">Waktu</th>
                      <th className="text-left font-normal px-2 py-1">Arah</th>
                      <th className="text-right font-normal px-2 py-1">Entry</th>
                      <th className="text-right font-normal px-2 py-1">Exit</th>
                      <th className="text-center font-normal px-2 py-1">Hasil</th>
                      <th className="text-center font-normal px-2 py-1">TP-K</th>
                      <th className="text-center font-normal px-2 py-1">TP N</th>
                      <th className="text-center font-normal px-2 py-1">TP E</th>
                      <th className="text-center font-normal px-2 py-1">SL</th>
                      <th className="text-right font-normal px-2 py-1">R</th>
                    </tr>
                  </thead>
                  <tbody>
                    {closed.map((p) => {
                      const meta = statusMeta[p.status];
                      const r = p.realizedR ?? 0;
                      const tpEHit = p.status === 'TP2';
                      const slHit = p.status === 'SL';
                      const tpKReached =
                        p.takeProfitConservative === null ? null : p.tpConservativeHit;
                      return (
                        <tr key={p.id} className="border-b border-[#131D2E] last:border-b-0">
                          <td className="px-2 py-1 text-slate-600 whitespace-nowrap">
                            {fmtTime(p.closedAtIso ?? '')}
                          </td>
                          <td
                            className={`px-2 py-1 ${
                              p.direction === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {p.direction}
                          </td>
                          <td className="px-2 py-1 text-right text-slate-400">
                            {p.entry.toFixed(dec)}
                          </td>
                          <td className="px-2 py-1 text-right text-slate-400">
                            {(p.exitPrice ?? 0).toFixed(dec)}
                          </td>
                          <td className="px-2 py-1 text-center">
                            <span className={`px-1.5 py-0.5 rounded border ${meta.cls}`}>
                              {meta.label}
                            </span>
                          </td>
                          <td
                            className="px-2 py-1 text-center"
                            title={
                              p.takeProfitConservative !== null
                                ? `TP-K ${p.takeProfitConservative.toFixed(dec)}`
                                : 'TP-K tidak tersedia'
                            }
                          >
                            <LevelMark reached={tpKReached} kind="tpk" />
                          </td>
                          <td
                            className="px-2 py-1 text-center"
                            title={`TP N ${p.takeProfit1.toFixed(dec)}`}
                          >
                            <LevelMark reached={p.tp1Hit} kind="tpn" />
                          </td>
                          <td
                            className="px-2 py-1 text-center"
                            title={`TP E ${p.takeProfit2.toFixed(dec)}`}
                          >
                            <LevelMark reached={tpEHit} kind="tpe" />
                          </td>
                          <td
                            className="px-2 py-1 text-center"
                            title={`SL ${p.stopLoss.toFixed(dec)}`}
                          >
                            <LevelMark reached={slHit} kind="sl" />
                          </td>
                          <td
                            className={`px-2 py-1 text-right ${
                              r >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {r >= 0 ? '+' : ''}
                            {r.toFixed(2)}R
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="px-3 py-1.5 border-t border-[#131D2E] text-[10px] font-mono text-slate-600 flex items-center gap-1.5">
        <Target className="w-3 h-3" />
        Simulasi saja — tidak mengirim order nyata. Satu posisi per sinyal, duplikat diabaikan.
      </div>
    </div>
  );
};
