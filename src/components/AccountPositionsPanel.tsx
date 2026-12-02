import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import type {
  Mt5AccountDataStatus,
  Mt5AccountSnapshotResponse,
  Mt5PositionInfo,
} from '../types/mt5Account';
import type { ExecutionGuardStatusResponse } from '../types/executionGuard';

interface AccountPositionsPanelProps {
  instrument: 'XAUUSD' | 'BTCUSDT';
}

const STATUS_STYLE: Record<Mt5AccountDataStatus, string> = {
  LIVE: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  STALE: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  UNAVAILABLE: 'bg-slate-500/15 text-slate-300 border-slate-500/40',
  ACCOUNT_MISMATCH: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
  REAL_ACCOUNT_BLOCKED: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
};

function fmt(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString('en-GB', { hour12: false });
}

function ownerStyle(owner: Mt5PositionInfo['ownership']): string {
  if (owner === 'JINI') return 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10';
  if (owner === 'MANUAL') return 'text-slate-300 border-slate-500/40 bg-slate-500/10';
  if (owner === 'FOREIGN') return 'text-amber-300 border-amber-500/40 bg-amber-500/10';
  return 'text-rose-300 border-rose-500/40 bg-rose-500/10';
}

export function AccountPositionsPanel({ instrument }: AccountPositionsPanelProps) {
  const [snapshot, setSnapshot] = useState<Mt5AccountSnapshotResponse | null>(null);
  const [guard, setGuard] = useState<ExecutionGuardStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [emergencyBusy, setEmergencyBusy] = useState(false);
  const [emergencyMessage, setEmergencyMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [snapshotRes, guardRes] = await Promise.all([
        fetch('/api/xm/account-snapshot', { cache: 'no-store' }),
        fetch('/api/execution/session', { cache: 'no-store' }),
      ]);
      const snapshotJson = (await snapshotRes.json()) as Mt5AccountSnapshotResponse & {
        error?: string;
      };
      const guardJson = (await guardRes.json()) as ExecutionGuardStatusResponse & {
        error?: string;
      };
      if (snapshotJson.error && !snapshotJson.status) {
        throw new Error(snapshotJson.error);
      }
      setSnapshot(snapshotJson);
      if (!guardJson.error) setGuard(guardJson);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat account/positions XM MT5.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void load();
    const timer = window.setInterval(() => void load(), 4000);
    return () => window.clearInterval(timer);
  }, [load]);

  const emergencyActive = guard?.emergencyStop?.active === true;

  const handleEmergencyStop = useCallback(async () => {
    const confirmed = window.confirm(
      'Aktifkan EMERGENCY STOP?\n\n' +
        '• Order baru (sinyal & manual) langsung dihentikan.\n' +
        '• Antrean yang belum dieksekusi dibatalkan.\n' +
        '• Posisi yang sudah terbuka TIDAK ditutup.\n\n' +
        'Lanjutkan?'
    );
    if (!confirmed) return;
    setEmergencyBusy(true);
    setEmergencyMessage(null);
    try {
      const res = await fetch('/api/execution/emergency-stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Tombol EMERGENCY STOP di UI JINI' }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        cancelledSignalIds?: string[];
      };
      if (!res.ok || json.ok === false) {
        throw new Error(json.error ?? 'Gagal mengaktifkan EMERGENCY STOP.');
      }
      const cancelled = Array.isArray(json.cancelledSignalIds)
        ? json.cancelledSignalIds.length
        : 0;
      setEmergencyMessage(
        `EMERGENCY STOP aktif. ${cancelled} antrean dibatalkan. Posisi terbuka tidak disentuh.`
      );
      await load();
    } catch (err) {
      setEmergencyMessage(
        err instanceof Error ? err.message : 'Gagal mengaktifkan EMERGENCY STOP.'
      );
    } finally {
      setEmergencyBusy(false);
    }
  }, [load]);

  const handleEmergencyClear = useCallback(async () => {
    const confirmed = window.confirm(
      'Lepas EMERGENCY STOP dan izinkan eksekusi otomatis kembali?\n\n' +
        'Order baru hanya akan dikirim bila flag .env (JINI_EXECUTION_ENABLED & JINI_AUTO_EXECUTE) aktif.'
    );
    if (!confirmed) return;
    setEmergencyBusy(true);
    setEmergencyMessage(null);
    try {
      const res = await fetch('/api/execution/emergency-stop/clear', { method: 'POST' });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || json.ok === false) {
        throw new Error(json.error ?? 'Gagal melepas EMERGENCY STOP.');
      }
      setEmergencyMessage('EMERGENCY STOP dilepas. Eksekusi otomatis kembali mengikuti flag .env.');
      await load();
    } catch (err) {
      setEmergencyMessage(err instanceof Error ? err.message : 'Gagal melepas EMERGENCY STOP.');
    } finally {
      setEmergencyBusy(false);
    }
  }, [load]);

  const account = snapshot?.account ?? null;
  const positions = snapshot?.positions ?? [];
  const status: Mt5AccountDataStatus = snapshot?.status ?? 'UNAVAILABLE';
  const dec = 2;

  return (
    <section className="bg-[#0B111C] border border-[#1B2538] rounded-md">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1B2538] px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-300">
            XM MT5 Account Status &amp; Open Positions
          </span>
          <span
            className={`px-2 py-0.5 rounded border text-[10px] font-mono font-semibold ${
              STATUS_STYLE[status]
            }`}
          >
            {status}
          </span>
          <span className="text-[10px] font-mono text-slate-500">READ-ONLY</span>
        </div>
        <div className="flex items-center gap-2 text-[10px] text-slate-400">
          <span className="font-mono">
            {snapshot?.source === 'XM_MT5_BRIDGE' ? 'XM MT5 Bridge' : 'XM MT5'} ·{' '}
            {snapshot?.sourceName ?? 'belum tersambung'}
          </span>
          <button
            type="button"
            onClick={() => void load()}
            className="flex items-center gap-1 px-2 py-1 rounded border border-[#1B2538] bg-[#080D16] hover:bg-[#121C2E] text-slate-300"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </header>

      {/* EMERGENCY STOP — stops new orders, cancels queued signals, keeps open positions. */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2.5 ${
          emergencyActive
            ? 'border-rose-500/50 bg-rose-950/35'
            : 'border-[#1B2538] bg-[#080D16]'
        }`}
      >
        <div className="flex items-start gap-2">
          {emergencyActive ? (
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          ) : (
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          )}
          <div>
            <div
              className={`text-[11px] font-semibold ${
                emergencyActive ? 'text-rose-300' : 'text-slate-300'
              }`}
            >
              {emergencyActive
                ? 'EMERGENCY STOP AKTIF — eksekusi otomatis dihentikan'
                : 'EMERGENCY STOP'}
            </div>
            <div className="text-[10px] leading-relaxed text-slate-400">
              Menghentikan order baru &amp; membatalkan antrean yang belum dieksekusi. Posisi yang
              sudah terbuka <span className="font-semibold text-slate-300">TIDAK</span> ditutup.
              {guard?.emergencyStop?.activatedAtIso
                ? ` Aktif sejak ${fmtTime(guard.emergencyStop.activatedAtIso)}.`
                : ''}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {emergencyActive ? (
            <button
              type="button"
              onClick={() => void handleEmergencyClear()}
              disabled={emergencyBusy}
              className="flex items-center gap-1.5 rounded border border-emerald-500/50 bg-emerald-600/20 px-3 py-1.5 text-[11px] font-semibold text-emerald-200 transition-colors hover:bg-emerald-600/30 disabled:opacity-50"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {emergencyBusy ? 'Memproses…' : 'Lepas / Resume Eksekusi'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleEmergencyStop()}
              disabled={emergencyBusy}
              className="flex items-center gap-1.5 rounded border border-rose-500/60 bg-rose-600 px-3.5 py-1.5 text-[11px] font-bold tracking-wide text-white shadow-sm transition-colors hover:bg-rose-500 disabled:opacity-50"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              {emergencyBusy ? 'Menghentikan…' : 'EMERGENCY STOP'}
            </button>
          )}
        </div>
      </div>

      {emergencyMessage && (
        <div
          className={`border-b px-3 py-1.5 text-[11px] ${
            emergencyActive
              ? 'border-rose-500/30 bg-rose-950/20 text-rose-200'
              : 'border-emerald-500/30 bg-emerald-950/20 text-emerald-200'
          }`}
        >
          {emergencyMessage}
        </div>
      )}

      {error && (
        <div className="px-3 py-2 text-[11px] text-rose-300 border-b border-rose-500/30 bg-rose-950/20">
          {error}
        </div>
      )}

      {snapshot && status !== 'LIVE' && (
        <div className="px-3 py-2 text-[11px] border-b border-amber-500/30 bg-amber-950/20 text-amber-200">
          <span className="font-semibold">{status}:</span> {snapshot.reason}{' '}
          <span className="text-amber-300/80">
            Nilai di bawah adalah snapshot terakhir dari broker, bukan data simulasi. Data STALE
            tidak dipakai untuk eksekusi.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-0 border-b border-[#1B2538]">
        <div className="p-3">
          <div className="mb-2 flex items-center gap-2">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            <span className="text-[11px] font-semibold text-slate-300">Account</span>
            <span className="text-[10px] font-mono text-slate-500">
              updated {fmtTime(snapshot?.capturedAtIso)} · age{' '}
              {snapshot?.ageSec !== null && snapshot?.ageSec !== undefined
                ? `${snapshot.ageSec}s`
                : '—'}
            </span>
          </div>
          {account ? (
            <div className="grid grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-1.5 text-[11px] font-mono tabular-nums">
              <Field label="Login" value={String(account.login)} />
              <Field label="Server" value={account.server} wide />
              <Field label="Mode" value={account.tradeMode} />
              <Field label="Currency" value={account.currency} />
              <Field label="Balance" value={fmt(account.balance)} />
              <Field label="Equity" value={fmt(account.equity)} />
              <Field label="Margin" value={fmt(account.margin)} />
              <Field label="Free Margin" value={fmt(account.freeMargin)} />
              <Field
                label="Margin Level"
                value={account.marginLevelPct === null ? '—' : `${fmt(account.marginLevelPct)}%`}
              />
              <Field label="Leverage" value={`1:${account.leverage}`} />
              <Field label="Trade Allowed" value={account.tradeAllowed ? 'YES' : 'NO'} />
              <Field label="Expert Allowed" value={account.expertTradingAllowed ? 'YES' : 'NO'} />
            </div>
          ) : (
            <div className="text-[11px] text-slate-400">
              Belum ada snapshot account dari EA XM MT5. Jalankan bridge EA dan pastikan URL
              account push diizinkan di MT5 WebRequest.
            </div>
          )}
        </div>

        <div className="p-3 border-t lg:border-t-0 lg:border-l border-[#1B2538]">
          <div className="mb-2 flex items-center gap-2">
            {guard?.status === 'WAITING_FOR_NEW_SIGNAL' ? (
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            ) : guard?.status === 'NO_ACTIVE_SESSION' ? (
              <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
            ) : guard?.status === 'EMERGENCY_STOPPED' ? (
              <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
            ) : (
              <ShieldQuestion className="w-3.5 h-3.5 text-amber-400" />
            )}
            <span className="text-[11px] font-semibold text-slate-300">
              Startup Execution Guard
            </span>
            <span
              className={`px-2 py-0.5 rounded border text-[10px] font-mono font-semibold ${
                guard?.status === 'EMERGENCY_STOPPED'
                  ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                  : 'bg-sky-500/10 text-sky-300 border-sky-500/40'
              }`}
            >
              {guard?.status ?? 'NO_ACTIVE_SESSION'}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-1.5 text-[11px] font-mono tabular-nums">
            <Field label="Startup Watermark" value={fmtTime(guard?.session?.startupWatermarkUtcIso)} />
            <Field label="Session ID" value={guard?.session?.sessionId ?? '—'} />
            <Field label="Activated" value={fmtTime(guard?.session?.activatedAtUtcIso)} />
            <Field label="Execution" value={guard?.executionEnabled ? 'ENABLED' : 'DISABLED (C1)'} />
            <Field label="Order Send" value={guard?.orderSendingEnabled ? 'ENABLED' : 'DISABLED'} />
            <Field label="Emergency Stop" value={emergencyActive ? 'ACTIVE' : 'OFF'} />
          </div>
          <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
            {guard?.message ??
              'Sinyal yang terbentuk sebelum startup watermark akan ditolak. Tidak ada order replay / historical catch-up.'}
          </p>
        </div>
      </div>

      <div className="p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-semibold text-slate-300">Open Positions</span>
            <span className="text-[10px] font-mono text-slate-500">
              {snapshot?.summary.total ?? 0} total · {snapshot?.summary.jini ?? 0} JINI ·{' '}
              {snapshot?.summary.manual ?? 0} manual · {snapshot?.summary.foreign ?? 0} foreign
            </span>
          </div>
          <span className="text-[10px] font-mono text-slate-500">
            floating {fmt(snapshot?.summary.floatingProfit ?? 0)} · swap{' '}
            {fmt(snapshot?.summary.swap ?? 0)} · commission{' '}
            {snapshot?.summary.commission !== null &&
            snapshot?.summary.commission !== undefined
              ? fmt(snapshot.summary.commission)
              : '—'}
          </span>
        </div>

        {positions.length === 0 ? (
          <div className="text-[11px] text-slate-500 font-mono">
            {status === 'UNAVAILABLE'
              ? 'Positions UNAVAILABLE — menunggu snapshot XM MT5.'
              : 'Tidak ada posisi terbuka pada snapshot terakhir.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1050px] text-[10.5px] font-mono tabular-nums">
              <thead className="text-slate-500 border-b border-[#1B2538]">
                <tr className="text-left">
                  <th className="py-1.5 pr-2 font-medium">Ticket</th>
                  <th className="py-1.5 pr-2 font-medium">Symbol</th>
                  <th className="py-1.5 pr-2 font-medium">Side</th>
                  <th className="py-1.5 pr-2 font-medium">Vol</th>
                  <th className="py-1.5 pr-2 font-medium">Entry</th>
                  <th className="py-1.5 pr-2 font-medium">Current</th>
                  <th className="py-1.5 pr-2 font-medium">SL</th>
                  <th className="py-1.5 pr-2 font-medium">TP</th>
                  <th className="py-1.5 pr-2 font-medium">Float P/L</th>
                  <th className="py-1.5 pr-2 font-medium">Swap</th>
                  <th className="py-1.5 pr-2 font-medium">Commission</th>
                  <th className="py-1.5 pr-2 font-medium">Magic</th>
                  <th className="py-1.5 pr-2 font-medium">Owner</th>
                  <th className="py-1.5 pr-2 font-medium">Opened</th>
                  <th className="py-1.5 font-medium">Comment</th>
                </tr>
              </thead>
              <tbody>
                {positions.map((p) => (
                  <tr
                    key={p.ticket}
                    className={`border-b border-[#131C2C] ${
                      p.instrument === instrument ? 'bg-[#0F1726]' : ''
                    }`}
                  >
                    <td className="py-1.5 pr-2 text-slate-200">{p.ticket}</td>
                    <td className="py-1.5 pr-2 text-slate-200">
                      {p.symbol}
                      {p.instrument ? (
                        <span className="ml-1 text-slate-500">· {p.instrument}</span>
                      ) : (
                        <span className="ml-1 text-amber-400">· UNMAPPED</span>
                      )}
                    </td>
                    <td
                      className={`py-1.5 pr-2 font-semibold ${
                        p.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {p.side}
                    </td>
                    <td className="py-1.5 pr-2">{fmt(p.volume, 2)}</td>
                    <td className="py-1.5 pr-2">{fmt(p.entryPrice, dec)}</td>
                    <td className="py-1.5 pr-2">{fmt(p.currentPrice, dec)}</td>
                    <td className="py-1.5 pr-2">
                      {p.stopLoss === null || p.stopLoss === 0 ? '—' : fmt(p.stopLoss, dec)}
                    </td>
                    <td className="py-1.5 pr-2">
                      {p.takeProfit === null || p.takeProfit === 0 ? '—' : fmt(p.takeProfit, dec)}
                    </td>
                    <td
                      className={`py-1.5 pr-2 ${
                        p.floatingProfit >= 0 ? 'text-emerald-300' : 'text-rose-300'
                      }`}
                    >
                      {fmt(p.floatingProfit)}
                    </td>
                    <td className="py-1.5 pr-2">{p.swap === null ? '—' : fmt(p.swap)}</td>
                    <td className="py-1.5 pr-2">
                      {p.commission === null ? '—' : fmt(p.commission)}
                    </td>
                    <td className="py-1.5 pr-2">{p.magicNumber ?? '—'}</td>
                    <td className="py-1.5 pr-2">
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[9.5px] ${ownerStyle(
                          p.ownership
                        )}`}
                        title={p.ownershipReason}
                      >
                        {p.ownership}
                      </span>
                    </td>
                    <td className="py-1.5 pr-2 text-slate-400">{fmtTime(p.openTimeUtcIso)}</td>
                    <td className="py-1.5 text-slate-500 max-w-[180px] truncate" title={p.comment}>
                      {p.comment || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-[10px] text-slate-500">
          Read-only: tidak ada OrderSend, modifikasi SL/TP, partial close, atau perubahan posisi.
          Posisi MANUAL/FOREIGN tidak akan dikelola JINI.
        </p>
      </div>
    </section>
  );
}

function Field({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={wide ? 'col-span-2' : ''}>
      <div className="text-[9.5px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className="text-slate-200 truncate" title={value}>
        {value}
      </div>
    </div>
  );
}
