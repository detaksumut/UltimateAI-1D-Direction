# Audit Hasil Kerja — Stage C2 (Demo Execution)

Tanggal audit: 2026-12-02
Auditor: Antigravity
Cakupan: Implementasi Stage C2 (`server/execution/*`, `server.ts`, `src/App.tsx`, `src/components/AccountPositionsPanel.tsx`, `src/types/execution*.ts`, `tests/executionService.test.ts`).

---

## 1. Ringkasan Eksekutif

Secara keseluruhan, implementasi **Stage C2 (Demo Execution)** yang dikerjakan sudah **rapi, teruji, dan aman secara default**. Seluruh guard keselamatan inti (master switch off by default, dry-run default, demo-only guard, startup watermark, idempotency key, mandatory SL/TP, dan latched Emergency Stop) terpasang dengan benar.

Namun, terdapat **3 temuan tingkat menengah** yang perlu ditindaklanjuti sebelum diaktifkan penuh untuk auto-trading sesuai prinsip trading Anda.

---

## 2. Hasil Verifikasi Otomatis

| Pemeriksaan | Perintah | Hasil | Catatan |
| --- | --- | --- | --- |
| TypeScript check | `bun run lint` (`tsc --noEmit`) | **PASS** | Exit code 0, tidak ada error tipe. |
| Test suite penuh | `bun run test` | **PASS (11/11 suite)** | Termasuk `tests/executionService.test.ts` (8 skenario C2 lulus). |

---

## 3. Kekuatan Implementasi (Yang Sudah Baik)

1. **Konfigurasi Konservatif by Default (`server/execution/config.ts`):**
   - `JINI_EXECUTION_ENABLED=false`, `JINI_EXECUTION_DRY_RUN=true`, `JINI_AUTO_EXECUTE=false`.
   - Batas lot default `0.01` (`lot = Math.min(lot, maxLot)`), allowlist terbatas `XAUUSD` & `BTCUSDT`.
2. **Emergency Stop Persisten & Anti-Race (`server/execution/emergency.ts`, `server/execution/service.ts`):**
   - Status emergency stop disimpan di SQLite (`execution_runtime_state`), sehingga tidak ikut reset saat server restart.
   - Saat diaktifkan, semua reservasi sinyal pending (`READY_FOR_EXECUTION`, `FRESH_SIGNAL_VALIDATED`) langsung di-`CANCELLED`, tanpa menyentuh/menutup posisi yang sudah berjalan di broker.
   - Ada pengecekan ulang `isEmergencyStopActive()` tepat sebelum `submitAndWait()` untuk menutup race window.
3. **Anti-Replay & Idempotency (`server/execution/service.ts`, `server/execution/guard.ts`, `server/execution/orders.ts`):**
   - Sinyal di-reserve ke `execution_signal_ledger` sebelum dikirim ke bridge (`recordSignalValidation`), lalu ditandai `markSignalExecuted` setelah ada respons.
   - Menggunakan `idempotencyKey` (`signal:<signalId>:<instrument>:<side>:<volume>`) dan menyimpan seluruh request/result ke tabel `execution_orders`.
4. **SL & TP Wajib Terpasang (`server/execution/service.ts`):**
   - `validateLevels()` menolak order tanpa `stopLoss > 0` dan `takeProfit > 0`, serta memvalidasi relasi `BUY: SL < entry < TP` dan `SELL: SL > entry > TP`.
5. **Demo-Only Guard Tetap Ketat (`server/execution/service.ts`):**
   - `loadLiveAccount()` memanggil `buildAccountSnapshotRead()`, sehingga akun `REAL`/`CONTEST` atau mismatch account/server ditolak sebelum menyentuh bridge.

---

## 4. Temuan Audit & Rekomendasi Perbaikan

### [MEDIUM-1] Aturan "Maksimal 1 Open per Arah, Boleh Lawan Arah" Belum Terimplementasi
- **Lokasi:** `server/execution/service.ts` (`countJiniPositions`, baris 175–177 & 401–408).
- **Temuan:** Saat ini guard hanya menghitung **total seluruh posisi ber-magic JINI** (`snapshot.positions.filter((p) => p.magicNumber === magic).length >= config.maxOpenPositions`), tanpa memfilter `instrument` maupun `side` (`BUY`/`SELL`).
- **Dampak:**
  - Jika `maxOpenPositions=1`, sinyal **berlawanan arah** (`SELL` saat `BUY` masih open) ikut diblokir.
  - Jika `maxOpenPositions=2`, sistem justru bisa membuka **2 posisi searah** (`BUY` + `BUY`) pada simbol yang sama.
- **Saran Perbaikan:** Tambahkan guard eksplisit per `(instrument, side)`: tolak jika sudah ada posisi JINI dengan `mappedInstrument === instrument && side === side`, sementara arah berlawanan tetap diizinkan.

### [MEDIUM-2] Pemicu Auto-Execute Masih Bergantung pada Browser Client (`src/App.tsx`)
- **Lokasi:** `src/App.tsx` (baris 515–544).
- **Temuan:** `POST /api/execution/signal` dipanggil dari `useEffect` React saat `paperPositions` bertambah.
- **Dampak:** Jika browser/tab UI ditutup atau PC sleep, sinyal baru tidak akan pernah dikirim ke `/api/execution/signal`.
- **Saran Perbaikan:** Untuk auto-trading penuh di masa depan, pindahkan evaluasi sinyal dan pemanggilan `executeSignal()` ke **server-side loop** di backend (`server.ts` / worker), sementara UI cukup menjadi monitor & kontrol manual/emergency stop.

### [MEDIUM-3] Jalur Eksekusi & Cek Akun Masih Terikat ke LocalRouter `:20200`
- **Lokasi:** `server/execution/mt5Order.ts`, `server/execution/service.ts` (`loadLiveAccount`, `isFeedLive`).
- **Temuan:** `submitBridgeOrder`, `isFeedLive`, dan `loadLiveAccount` masih memanggil `http://127.0.0.1:20200`.
- **Dampak:** Jika 9Router/LocalRouter dimatikan (rencana self-hosted penuh), modul eksekusi C2 belum bisa mengirim order langsung lewat EA bridge di port `3000`.
- **Saran Perbaikan:** Siapkan mode transport `DIRECT_BRIDGE` (antrean order di SQLite `:3000` yang di-poll/ack oleh `JINI_MT5_Bridge.mq5`) sebagai pengganti `/api/trading/order/submit` di `:20200`.

### [LOW-1] `takeProfit2` (`TP2`) Belum Terpakai di Backend Eksekusi
- **Lokasi:** `src/App.tsx` (baris 535) & `server/execution/service.ts` (baris 348).
- **Temuan:** Frontend mengirim `takeProfit` (`TP1`) dan `takeProfit2` (`TP2`), tetapi `executeSignal` hanya meneruskan `takeProfit` (`TP1`) ke MT5.
- **Saran Perbaikan:** Putuskan strategi eksekusi 3-tier TP (`TP-K`/`TP1`/`TP2`) di MT5 (single ticket dengan partial close vs split ticket), atau dokumentasikan bahwa MT5 sengaja hanya memakai `TP1`.

### [LOW-2] `server.ts` Semakin Monolitik (~117 KB)
- **Lokasi:** `server.ts`.
- **Saran Perbaikan:** Setelah checkpoint commit selesai, pecah route `/api/execution/*`, `/api/mt5/*`, dan `/api/paper/*` ke file router terpisah di `server/routes/`.

---

## 5. Kesimpulan Status

- **Kelayakan sebagai Fondasi Stage C2 (Demo):** **LAYAK & AMAN** untuk pengujian dry-run (`JINI_EXECUTION_DRY_RUN=1`) dan proof order manual.
- **Sebelum Mengaktifkan `JINI_AUTO_EXECUTE=1` Penuh:** Disarankan memperbaiki **[MEDIUM-1]** (guard per-arah agar sesuai prinsip trading Anda) terlebih dahulu.
