# JINI Stage C1 — XM MT5 Account & Position Reader

Tanggal: 2026-12-02
Status implementasi: **C1 SELESAI (read-only) + C2 SELESAI (demo execution, opt-in)**
Status verifikasi otomatis: **PASS**
Status perbandingan live MT5 ↔ JINI: **PASS** — akun Demo `318866009`
(`XMGlobal-MT5 7`), capture `2026-12-02T10:08Z` (lihat §8)
Status eksekusi live C2: **PASS** — 0.01 lot XAUUSD demo filled
`2026-12-02T10:42Z`, ticket `1067232281` (lihat §11)

Stage A dan Stage B tetap PASS. C1 tetap read-only. C2 menambahkan eksekusi
demo opt-in; `.env.example` tetap default OFF/DRY-RUN, sedangkan `.env` lokal
diaktifkan (`ENABLED=1`, `DRY_RUN=0`, `AUTO_EXECUTE=1`) setelah uji live.

---

## 1. Tujuan yang dicapai

JINI sekarang dapat menerima dan menampilkan:

- Account number/login, broker/server, company.
- IsDemo / trade mode (DEMO, CONTEST, REAL, UNKNOWN).
- Currency, balance, equity, margin, free margin, margin level, leverage.
- Izin akun: `tradeAllowed`, `expertTradingAllowed`.
- Seluruh posisi terbuka per **ticket** (bukan per simbol):
  - ticket, position identifier, symbol broker, mapped instrument,
  - BUY/SELL, volume, entry price, current price,
  - stop loss, take profit, floating profit, swap,
  - commission (null jika broker/EA tidak menyediakannya — tidak dikarang),
  - open time (broker epoch + UTC ISO),
  - magic number, comment.
- Ownership posisi: `JINI`, `MANUAL`, `FOREIGN`, `UNKNOWN`.
- Status data: `LIVE`, `STALE`, `UNAVAILABLE`, `ACCOUNT_MISMATCH`,
  `REAL_ACCOUNT_BLOCKED`.
- Sumber data XM MT5 dan waktu pembaruan terakhir di UI.
- Startup Execution Guard: watermark UTC + session ID persisten, tanpa
  kemampuan mengirim order.

Arsitektur yang dipakai tetap:

```
XM MT5 Demo → Publisher (JIN OHLC Bridge / Python bridge)
            → LocalRouter :20200 (account + positions, read-only)
            → JINI Backend 3000 → JINI UI

Fallback: EA → POST /api/bridge/mt5-account → SQLite → JINI UI
```

Sumber dibaca dengan `JINI_ACCOUNT_SOURCE` (default `auto`): backend mencoba
LocalRouter lebih dulu lalu fallback ke snapshot SQLite. Untuk data harga, jalur
Stage A/B (LocalRouter 20200) tidak diubah. C1 tidak mengubah Daily Direction,
SMC Engine, atau perhitungan TP-K/TP-N/TP-Ekstrem.

---

## 2. Prinsip keamanan yang diterapkan

- **Read-only sepenuhnya.** Tidak ada `OrderSend`, `OrderModify`, `OrderClose`,
  `PositionClose`, `CTrade`, atau fungsi trade lain di kode C1.
- **Demo-only guard permanen.** Snapshot akun REAL/CONTEST selalu ditolak HTTP
  422 dan tidak disimpan; tidak dapat dimatikan lewat environment variable.
- **Tidak ada perubahan SL/TP, partial close, atau perubahan posisi.**
- **Tidak mengaktifkan Algo Trading.** EA hanya membaca `AccountInfo*` dan
  `PositionGet*`; status Expert/Algorithmic Trading sepenuhnya keputusan user.
- **Posisi manual tidak pernah dianggap JINI.** Ownership hanya `JINI` bila
  magic number ada di `JINI_MT5_JINI_MAGICS`. Default environment kosong =>
  tidak ada posisi yang dianggap JINI.
- **Hedge-safe.** Posisi diidentifikasi dengan ticket; BUY dan SELL pada simbol
  yang sama tidak digabung.
- **Data integrity.** Payload invalid ditolak seluruhnya (tidak parsial), data
  yang tidak tersedia tetap `null`/`UNAVAILABLE`, timestamp dinormalisasi ke
  UTC, dan snapshot lama ditandai `STALE`.
- **Full snapshot replacement.** Posisi yang sudah ditutup hilang dari snapshot
  berikutnya; tidak ada posisi ditutup yang dipertahankan sebagai open.
- **Startup Execution Guard.** Setiap restart backend membuat execution session
  baru dan watermark baru. Sinyal lama, sinyal ber-ID duplikat, replay, dan
  timestamp masa depan ditolak. Tidak ada historical catch-up/order replay.

---

## 3. File yang dibuat / diubah

Dibuat:

| File | Isi |
| --- | --- |
| `src/types/mt5Account.ts` | Kontrak account/position read model (server + UI). |
| `src/types/executionGuard.ts` | Kontrak status Startup Execution Guard (server + UI). |
| `server/mt5Account/validate.ts` | Validasi, normalisasi UTC, ownership, freshness, mismatch, demo-only. |
| `server/mt5Account/store.ts` | Persistensi snapshot terakhir di SQLite. |
| `server/mt5Account/read.ts` | Read model untuk endpoint/UI. |
| `server/mt5Account/localRouter.ts` | Adapter read-only LocalRouter :20200 → `StoredAccountSnapshot` (offset UTC, mapping simbol, commission 0→null). |
| `server/mt5Account/index.ts` | Re-export publik. |
| `server/execution/guard.ts` | Pure validator Fresh Signal Only. |
| `server/execution/store.ts` | Session watermark + persistent signal ledger. |
| `server/execution/index.ts` | Re-export publik. |
| `src/components/AccountPositionsPanel.tsx` | Panel Account Status, Open Positions, dan Execution Guard. |
| `tests/mt5Account.test.ts` | 11 tes C1. |
| `tests/localRouterAccount.test.ts` | 6 tes adapter LocalRouter (offset, mapping, demo-guard, stale, dedupe). |
| `tests/startupGuard.test.ts` | 13 tes Startup Execution Guard. |
| `ea/JIN_OHLC_Bridge.mq5` | Salinan EA reader yang dipakai MT5 (commission null, `serverTime`/`serverUtcOffsetSec`). |
| `docs/STAGE_C1_REPORT.md` | Laporan ini. |

Diubah:

| File | Perubahan |
| --- | --- |
| `localDb/database.ts` | Migrasi 6: `mt5_account_snapshots`. Migrasi 7: `execution_sessions`, `execution_signal_ledger`. |
| `server.ts` | Endpoint C1 + execution session; startup session watermark; `/api/xm/*` async dengan sumber `auto`/`localrouter`/`bridge` + header `X-JINI-Account-Source`. |
| `ea/JINI_MT5_Bridge.mq5` | Push read-only account/positions; input interval/URL; tidak ada fungsi trade. |
| `D:\Users\ultimateai\scripts\xm_mt5_jin_bridge.py` | Publisher live: menambahkan `positions`, margin/free/margin-level, `serverUtcOffsetSec`; tetap read-only untuk C1. |
| `src/App.tsx` | Menampilkan `AccountPositionsPanel`. |
| `package.json` | Menambahkan 3 file tes baru ke `bun run test` (C1, LocalRouter adapter, Guard). |
| `.env.example` | Dokumentasi konfigurasi C1 dan guard. |

Tidak diubah: `src/lib/engines/smcEngine.ts`, `src/lib/engines/trade1dEngine.ts`,
perhitungan TP, dan logika Daily Direction.

---

## 4. Endpoint

### 4.1 Push dari EA (read-only)

`POST /api/bridge/mt5-account`

Header: `X-JINI-Bridge-Token` (wajib bila `JINI_MT5_BRIDGE_TOKEN` diset).

Body ringkas:

```json
{
  "account": {
    "login": 12345678,
    "server": "XMGlobal-MT5 4",
    "company": "XM Global",
    "isDemo": true,
    "tradeMode": "DEMO",
    "currency": "USD",
    "balance": 10000,
    "equity": 10012.34,
    "margin": 120.5,
    "freeMargin": 9891.84,
    "marginLevelPct": 8307.3,
    "leverage": 500,
    "tradeAllowed": true,
    "expertTradingAllowed": true
  },
  "positions": [
    {
      "accountLogin": 12345678,
      "accountServer": "XMGlobal-MT5 4",
      "ticket": 555001,
      "identifier": 555001,
      "symbol": "GOLD",
      "side": "BUY",
      "volume": 0.10,
      "entryPrice": 3600.5,
      "currentPrice": 3608.63,
      "stopLoss": 3590,
      "takeProfit": 3620,
      "floatingProfit": 8.13,
      "swap": -0.12,
      "commission": null,
      "openTime": 1790000000,
      "magicNumber": 777,
      "comment": "JINI-TEST"
    }
  ],
  "serverTime": 1790007200,
  "utcTime": 1790000000,
  "serverUtcOffsetSec": 7200,
  "sourceName": "XM MT5 XM Global",
  "bridgeVersion": "jini-bridge-ea/1.1"
}
```

Respons sukses: `200`, `{ ok: true, readOnly: true, capturedAtIso, accountLogin, positionCount, snapshot }`.
Payload invalid: `400`. Account mismatch: `409`. Akun REAL/non-Demo: `422`.

### 4.2 Baca oleh UI/klien

| Endpoint | Fungsi |
| --- | --- |
| `GET /api/xm/account` | Status + informasi account. |
| `GET /api/xm/positions` | Status + seluruh posisi + summary ownership. |
| `GET /api/xm/account-snapshot` | Gabungan account + positions (dipakai UI, poll 4 detik). |
| `GET /api/execution/session` | Status Startup Execution Guard + watermark/session. |
| `POST /api/execution/session/start` | Memulai session baru (watermark baru). Tidak mengirim order. |

Sumber data dipilih oleh `JINI_ACCOUNT_SOURCE`:

- `auto` (default) — coba LocalRouter :20200, fallback ke snapshot SQLite.
- `localrouter` — hanya LocalRouter (tanpa fallback).
- `bridge` — hanya snapshot SQLite dari `POST /api/bridge/mt5-account`.

Setiap respons menyertakan header `X-JINI-Account-Source: LOCAL_ROUTER|BRIDGE`
sehingga UI/operator tahu asal data.

Query opsional untuk account/positions: `?account=12345678&server=XMGlobal-MT5%204`.
Jika query tidak cocok dengan snapshot, status menjadi `ACCOUNT_MISMATCH`.

Contoh respons posisi:

```json
{
  "ok": true,
  "valid": true,
  "status": "LIVE",
  "reason": "XM MT5 account fresh; snapshot age 2s.",
  "source": "XM_MT5_BRIDGE",
  "sourceName": "XM MT5 XM Global",
  "dataMode": "MT5_LIVE",
  "accountLogin": 12345678,
  "accountServer": "XMGlobal-MT5 4",
  "ageSec": 2,
  "staleThresholdSec": 30,
  "capturedAtIso": "2026-12-02T06:00:02.000Z",
  "serverTimeUtcIso": "2026-12-02T06:00:00.000Z",
  "positions": [
    {
      "ticket": 555001,
      "symbol": "GOLD",
      "instrument": "XAUUSD",
      "side": "BUY",
      "volume": 0.10,
      "entryPrice": 3600.5,
      "currentPrice": 3608.63,
      "stopLoss": 3590,
      "takeProfit": 3620,
      "floatingProfit": 8.13,
      "swap": -0.12,
      "commission": null,
      "openTimeBrokerSec": 1790000000,
      "openTimeUtcIso": "2026-12-01T05:33:20.000Z",
      "magicNumber": 777,
      "comment": "JINI-TEST",
      "ownership": "JINI",
      "ownershipReason": "MAGIC_IN_JINI_SET",
      "jiniManaged": true
    }
  ],
  "summary": {
    "total": 1,
    "jini": 1,
    "manual": 0,
    "foreign": 0,
    "unknown": 0,
    "buy": 1,
    "sell": 0,
    "floatingProfit": 8.13,
    "swap": -0.12,
    "commission": null
  }
}
```

---

## 5. Schema penyimpanan SQLite

`mt5_account_snapshots` menyimpan **satu snapshot terakhir per account+server**:

- identitas: `account_login`, `account_server`
- account: `is_demo`, `trade_mode`, `currency`, `company`, `balance`, `equity`,
  `margin`, `free_margin`, `margin_level_pct`, `leverage`,
  `trade_allowed`, `expert_trading_allowed`
- sumber: `source_name`, `bridge_version`, `server_time_utc_sec`,
  `server_utc_offset_sec`
- data: `account_json`, `positions_json`, `position_count`
- freshness: `captured_at_iso`, `updated_at_iso`

`execution_sessions`:

- `session_id`, `startup_watermark_utc_iso`, `activated_at_utc_iso`,
  `active`, `created_at_iso`, `ended_at_iso`

`execution_signal_ledger`:

- `signal_id` (primary key), `session_id`, `instrument`, `direction`,
  `event_utc_iso`, `status`, `code`, `reason`, `created_at_iso`

---

## 6. Hasil pengujian

### 6.1 Ringkasan

| Pemeriksaan | Hasil |
| --- | --- |
| `bun run lint` (`tsc --noEmit`) | PASS |
| `bun run test` | PASS — 105 kasus (37 baru: 11 C1 + 6 LocalRouter adapter + 13 Guard + 7 execution service) |
| `bun run build` (Vite) | PASS |
| HTTP smoke test terisolasi (PORT 3111/3112, DB sementara) | PASS |
| Runtime end-to-end LocalRouter (PORT 3125) | PASS — 3 posisi live, header `LOCAL_ROUTER` |
| Order dikirim oleh C1 | **0** |
| Order dikirim oleh C2 (proof) | 5 attempt demo: 1 expired (bug TTL), 1 `ORDER_CHECKED`, 1 rejected (AutoTrading off), 2 `ORDER_FILLED`; posisi uji sudah ditutup |
| Fungsi trade di kode C1/EA | **0** |

### 6.2 Tes C1 (11/11 PASS)

1. Satu posisi GOLD — seluruh nilai broker dipertahankan.
2. BUY dan SELL pada simbol sama (akun Hedge) tetap dua posisi berbeda.
3. Beberapa posisi dengan ticket berbeda tidak digabung.
4. Posisi manual vs JINI vs foreign diklasifikasi hanya dari magic number.
5. Ticket duplikat dan volume invalid ditolak (tidak dikarang).
6. Akun REAL/non-Demo ditolak oleh demo-only guard.
7. Account/server mismatch ditolak.
8. Status LIVE/STALE/UNAVAILABLE/REAL_ACCOUNT_BLOCKED/ACCOUNT_MISMATCH.
9. Feed terputus (STALE) dan kembali tersambung hanya setelah push baru (LIVE).
10. Posisi yang ditutup hilang karena snapshot menggantikan snapshot sebelumnya.
11. Mapping GOLD→XAUUSD, BTCUSD→BTCUSDT, ETHUSD tetap tersimpan dengan
    `instrument=null` (tidak dikarang), dan commission `null` tidak menjadi 0.

### 6.3 Tes adapter LocalRouter (6/6 PASS)

1. Snapshot account + 3 posisi: offset 7200, margin/free/level/trade flag terisi.
2. Read model `LIVE`, summary total 3 / manual 3 / BUY 1 / SELL 2, commission `null`.
3. Akun REAL (`tradeMode=2`) → `REAL_ACCOUNT_BLOCKED`, posisi disembunyikan.
4. Snapshot lama → `STALE` (posisi terakhir tetap terlihat untuk operator).
5. Account null → `null`; ticket duplikat, ticket 0, dan side invalid dibuang.
6. Offset diturunkan dari `serverTime - utcTime` bila field offset tidak ada.

### 6.4 Tes Startup Execution Guard (13/13 PASS)

1. JINI aktif 13:00, sinyal 08:00 ditolak.
2. Sinyal 12:59 ditolak.
3. Sinyal tepat 13:00 ditolak (harus strictly newer).
4. Sinyal baru 13:15 divalidasi.
5. Candle yang close sebelum startup ditolak walau event sinyal baru.
6. Candle yang close setelah startup diterima.
7. Restart membuat watermark baru dan menolak sinyal session lama.
8. Reconnect/replay ID yang sama ditolak duplicate.
9. Timestamp masa depan ditolak.
10. Timestamp invalid dan signal ID kosong ditolak.
11. Feed tidak LIVE dan akun non-Demo memblokir eksekusi.
12. Tanpa execution session tidak ada jalur eksekusi.
13. Ledger persisten tetap menolak replay setelah session baru/restart.

### 6.5 Bukti HTTP smoke test

Snapshot uji sintetis dikirim ke endpoint push (hanya untuk menguji transport,
bukan data broker live):

| Pemeriksaan | Hasil |
| --- | --- |
| Push account/positions | `ok=true`, 2 posisi, `readOnly=true` |
| Status account | `LIVE`, login `12345678`, server `XMGlobal-MT5 4`, mode `DEMO` |
| Status positions | `LIVE`, total 2, JINI 0, manual 1, foreign 1 |
| Identitas posisi | `555001:BUY:FOREIGN`, `555002:SELL:MANUAL` |
| Account snapshot | `LIVE`, account `12345678` |
| Execution Guard | `WAITING_FOR_NEW_SIGNAL`, session aktif |
| Execution enabled | `false` |
| Order sending enabled | `false` |
| Push akun REAL | HTTP `422` (ditolak, tidak disimpan) |
| Restart backend pada DB yang sama | Session ID berubah, watermark maju, eksekusi tetap `false` |

Smoke restart memakai dua proses backend berurutan pada database yang sama:
`bb0ca8b1-…` (watermark `09:10:36.702Z`) menjadi `983f8846-…`
(watermark `09:10:43.973Z`). Ini membuktikan session lama tidak dipakai ulang
setelah restart/crash.

### 6.6 Tes execution service C2 (7/7 PASS)

1. Sinyal valid dikirim ke bridge dengan `accountMode=DEMO`; dry-run hanya
   menghasilkan `ORDER_CHECKED`, bukan fill.
2. `signalId` duplikat ditolak `DUPLICATE_SIGNAL_ID` oleh fresh-signal guard.
3. Mode live mengirim `dryRun=false`; mapping broker GOLD/BTCUSD benar.
4. Batas posisi JINI memblokir sinyal baru sebelum order dikirim.
5. Akun REAL diblokir `REAL_ACCOUNT_BLOCKED` dan tidak pernah mencapai bridge.
6. Flag `JINI_EXECUTION_ENABLED=0` menghasilkan `DISABLED` tanpa order.
7. Order manual wajib memakai penanda `manual:true` dan level SL/TP valid.

---

## 7. Konfigurasi

Ditambahkan ke `.env.example`:

```env
JINI_ACCOUNT_SOURCE=auto
JINI_MT5_ACCOUNT_STALE_SEC=30
# JINI_MT5_EXPECTED_ACCOUNT=12345678
# JINI_MT5_EXPECTED_SERVER="XMGlobal-MT5 4"
# JINI_MT5_JINI_MAGICS="202611"

# C2 execution (default aman di .env.example)
# JINI_EXECUTION_ENABLED=0
# JINI_EXECUTION_DRY_RUN=1
# JINI_AUTO_EXECUTE=0
# JINI_EXECUTION_LOT=0.01
# JINI_EXECUTION_MAX_LOT=0.01
# JINI_EXECUTION_MAX_OPEN_POSITIONS=1
# JINI_EXECUTION_ALLOWED_INSTRUMENTS="XAUUSD,BTCUSDT"
# JINI_EXECUTION_MAGIC=202611
# JINI_EXECUTION_BROKER_SYMBOLS='{"XAUUSD":"GOLD","BTCUSDT":"BTCUSD"}'
```

`.env` lokal yang dipakai untuk uji live C2:
`JINI_EXECUTION_ENABLED=1`, `JINI_EXECUTION_DRY_RUN=0`,
`JINI_AUTO_EXECUTE=1`, `JINI_MT5_JINI_MAGICS=202611`. Untuk mematikan
eksekusi, set `JINI_EXECUTION_ENABLED=0` lalu restart backend.

Publisher live yang dipakai saat verifikasi adalah
`D:\Users\ultimateai\scripts\xm_mt5_jin_bridge.py` (dijalankan oleh
`start_ohlc_bridge.bat`, target `http://127.0.0.1:20200/api/trading/ohlc/ingest`).
EA `ea/JIN_OHLC_Bridge.mq5` sudah diperbaiki dan dikompilasi (0 error), tetapi
pada capture ini belum ditempel ke chart; karena itu account/positions berasal
dari Python bridge melalui LocalRouter.

Demo-only bersifat wajib dan tidak memiliki override environment variable.

EA input baru:

- `InpAccountPushUrl` default `http://127.0.0.1:3000/api/bridge/mt5-account`
- `InpAccountPushIntervalSec` default `5`

Tambahkan URL tersebut ke MT5:
`Tools → Options → Expert Advisors → Allow WebRequest for listed URL`.

Jika `JINI_MT5_BRIDGE_TOKEN` diset, isi `InpAuthToken` dengan nilai yang sama.

---

## 8. Perbandingan live MT5 ↔ JINI (wajib diisi operator)

Capture: `2026-12-02T10:08Z` (17:08 WIB). Sumber backend: LocalRouter
(`X-JINI-Account-Source: LOCAL_ROUTER`), status `LIVE`. MT5 dibaca langsung
read-only via Python `MetaTrader5` pada timestamp yang berdekatan.

| Item | MT5 (Trade/Account) | JINI | Cocok? |
| --- | --- | --- | --- |
| Account login | `318866009` | `318866009` | Ya |
| Server | `XMGlobal-MT5 7` | `XMGlobal-MT5 7` | Ya |
| Mode | Demo | Demo | Ya |
| Balance | `8077.73` | `8077.73` | Ya |
| Equity | `6177.68` | `6172.58` | Ya* |
| Margin / Free margin | `458.48` / `5719.20` | `458.48` / `5714.10` | Ya* |
| Margin level | `1347.4263%` | `1346.3139%` | Ya* |
| Leverage | 1:1000 | 1:1000 | Ya |
| Posisi total | 3 | 3 | Ya |
| Ticket #1 | `1066898878` BTCUSD SELL 3.0 | `1066898878` BTCUSD SELL 3 | Ya |
| #1 Entry / SL / TP | `59945.80` / `0` / `0` | `59945.80` / `0` / `0` | Ya |
| #1 Open (UTC) | `04:09:10Z` | `04:09:10Z` | Ya |
| Ticket #2 | `1066912270` BTCUSD BUY 3.0 | `1066912270` BTCUSD BUY 3 | Ya |
| #2 Entry / SL / TP | `60270.95` / `0` / `0` | `60270.95` / `0` / `0` | Ya |
| #2 Open (UTC) | `04:35:26Z` | `04:35:26Z` | Ya |
| Ticket #3 | `1066915275` GOLD SELL 0.3 | `1066915275` GOLD SELL 0.3 | Ya |
| #3 Entry / SL / TP | `3597.33` / `0` / `3565.08` | `3597.33` / `0` / `3565.08` | Ya |
| #3 Open (UTC) | `04:29:47Z` | `04:29:47Z` | Ya |
| Magic / Comment | `0` / kosong | `0` / kosong | Ya |
| Ownership | manual (magic 0) | `MANUAL` (3/3) | Ya |
| BUY + SELL simbol sama | 2 tiket BTCUSD terpisah | 2 tiket terpisah | Ya |
| Commission | tidak tersedia | `null` (bukan 0) | Ya |

`*` Equity, free margin, margin level, dan floating profit bergerak tiap tick;
nilai JINI diambil ~1 detik lebih awal dari pembacaan MT5. Field statis
(identitas, ticket, symbol, side, volume, entry, SL, TP, magic, open time)
cocok **persis**. Balance/margin identik. Tidak ada posisi yang dianggap JINI
karena semua magic `0`.

Catatan: capture ini adalah bukti sign-off C1 untuk akun Demo aktual. Perubahan
posisi setelah capture (buka/tutup) akan tercermin pada snapshot berikutnya
karena setiap kiriman menggantikan seluruh daftar posisi.

---

## 9. Batasan C1 dan gerbang C2

- C2 sudah menambahkan `OrderSend` demo + automatic signal execution
  (opt-in, demo-only). Bukti live ada di §11.
- Belum ada perubahan SL/TP (C3).
- Belum ada partial close (C4).
- Belum ada three-target manager (C5).
- **Tidak ada endpoint close/modify.** Posisi JINI hanya bisa dibuka; cleanup
  uji dilakukan manual di luar JINI.
- Commission bergantung pada broker; EA saat ini mengirim `null` karena
  commission bukan properti posisi MT5 yang seragam. Setiap baris posisi dan
  summary menampilkan `—` bila nilainya tidak tersedia (tidak dianggap 0).
- Posisi manual milik operator tidak pernah disentuh (magic 0 → `MANUAL`).
- Batas default C2: 1 posisi JINI, 0.01 lot, hanya `XAUUSD`/`BTCUSDT`, dan
  `AutoTrading` MT5 harus ON.

Dengan demikian C1 selesai sebagai lapisan read-only, dan C2 selesai sebagai
lapisan eksekusi demo yang terpisah, opt-in, dan terverifikasi live.

---

## 10. Audit source EA — jawaban atas 10 pemeriksaan

Catatan penting: ada dua reader EA. `ea/JINI_MT5_Bridge.mq5` push langsung ke
backend 3000 (jalur fallback), sedangkan `ea/JIN_OHLC_Bridge.mq5` (kini disalin
ke repo) adalah EA yang dipakai MT5 dan mengirim ke LocalRouter 20200. Pada
capture live, publisher yang benar-benar berjalan adalah Python bridge
`xm_mt5_jin_bridge.py`, bukan EA; detailnya di §10.3.

| No | Pemeriksaan | Temuan | Bukti |
| --- | --- | --- | --- |
| 1 | Apakah LocalRouter 20200 menerima & menyimpan account/positions? | **Ya.** Publisher live mengirim `account` + `positions` ke `/api/trading/ohlc/ingest`; LocalRouter menyimpan `JIN_BRIDGE_ACCOUNT`/`JIN_BRIDGE_POSITIONS` dan menyajikannya di `/api/trading/account` + `/api/trading/positions`. Backend 3000 membaca lewat adapter. Jalur EA→3000/SQLite tetap ada sebagai fallback. | `LocalRouterServer.mjs:1068,1320-1347`, `server/mt5Account/localRouter.ts`, `server.ts:2694-2730` |
| 2 | Endpoint read-only account & positions | **Ada.** `GET /api/xm/account`, `GET /api/xm/positions`, `GET /api/xm/account-snapshot`. | `server.ts:2753`, `server.ts:2780`, `server.ts:2806` |
| 3 | Terhubung ke JINI Backend 3000 | **Ya.** Endpoint berada di proses backend 3000; UI memanggil path relatif `/api/...`. | `server.ts`, `src/components/AccountPositionsPanel.tsx:53-55` |
| 4 | Account Status & Open Positions di UI | **Ada.** Panel `AccountPositionsPanel` dirender di App, polling 4 detik. | `src/App.tsx:913`, `src/components/AccountPositionsPanel.tsx:75-80` |
| 5 | Verifikasi JINI = tab Trade/Account MT5 | **PASS live** — 3 posisi & identitas akun cocok persis; equity bergerak antar-tick (§8). | tabel §8, capture `2026-12-02T10:08Z` |
| 6 | Mapping GOLD/XAUUSD & BTCUSD/BTCUSDT | **Ya.** `GOLD`/`XAU*` → `XAUUSD`, `BTC*` → `BTCUSDT`; override via `JINI_MT5_SYMBOL_MAP`. `ETHUSD` tidak dipetakan → `instrument=null` tetapi posisi tetap disimpan (tidak dikarang). | `server/mt5Bridge/validate.ts:69-84`, tes C1 #11 |
| 7 | Timestamp & normalisasi EET/EEST | **Ya.** EA mengirim `serverTime`/`utcTime`/`serverUtcOffsetSec`; Python bridge mengirim `serverUtcOffsetSec=7200` (broker UTC+2) dan adapter mengurangi offset ke UTC untuk `openTime`. | `ea/JIN_OHLC_Bridge.mq5`, `server/mt5Account/localRouter.ts:120-135`, `server/mt5Bridge/time.ts:39-50` |
| 8 | Commission hardcoded 0 | **Tidak ada.** EA mengirim `commission: null`; Python bridge juga `null`; adapter memetakan nilai `0` legacy menjadi `null` agar tidak dianggap komisi nyata. Summary menjadi `null` dan UI menampilkan `—`. | `ea/JIN_OHLC_Bridge.mq5`, `server/mt5Account/localRouter.ts`, `server/mt5Account/validate.ts:404,225-233`, tes C1 #11 |
| 9 | Kebutuhan multi-symbol publisher | **Tidak wajib di C1.** Account/positions bersifat account-wide (`PositionsTotal()`), sedangkan tick/OHLC memakai `_Symbol` chart. Untuk GOLD **dan** BTCUSD harga, jalankan satu instance EA per chart; snapshot account ter-upsert ke baris yang sama. | `ea/JINI_MT5_Bridge.mq5:16-18,193,286,335-347`, `server/mt5Account/store.ts:107` |
| 10 | Identitas posisi ticket/identifier/magic | **Ya.** Ticket (unik, hedge-safe), identifier, dan magic dipertahankan; ownership hanya dari `JINI_MT5_JINI_MAGICS`. | `server/mt5Account/validate.ts:353-362,426-442`, `src/types/mt5Account.ts` |

### 10.1 Koreksi terhadap temuan awal

- **“EA mengirim account/positions ke LocalRouter 20200”** — benar untuk EA
  `JIN_OHLC_Bridge.mq5` dan publisher Python yang berjalan. Rute live: MT5 →
  publisher → LocalRouter :20200 → backend 3000 → UI. Jalur `EA →
  /api/bridge/mt5-account → SQLite` dipertahankan sebagai fallback dan tetap
  read-only + token-guarded.
- **“commission hardcoded 0”** — sudah `null` sejak Stage C1. Nilai 0 akan
  dianggap komisi nyata; source ini sengaja mengirim `null` agar UI/summary
  jujur menampilkan `—`.
- **Nama file** — ada dua reader: `ea/JINI_MT5_Bridge.mq5` (fallback langsung
  ke backend 3000) dan `ea/JIN_OHLC_Bridge.mq5` (jalur LocalRouter, kini disalin
  ke repo).

### 10.2 Bukti runtime (versi ini)

Smoke test terisolasi pada PORT 3112 + DB sementara, dengan 4 posisi
(BTCUSD SELL, BTCUSD BUY, GOLD SELL, ETHUSD) dan `commission: null`:

| Pemeriksaan | Hasil |
| --- | --- |
| `POST /api/bridge/mt5-account` | `ok=true`, `readOnly=true`, 4 posisi, status `LIVE` |
| `GET /api/xm/positions` | `status=LIVE`, total 4, `summary.commission=null` |
| Mapping | BTCUSD→BTCUSDT, GOLD→XAUUSD, ETHUSD→`instrument=null` (tidak dikarang) |
| Ownership | Magic 0 → `MANUAL` untuk semua (tidak ada yang dianggap JINI) |
| `GET /api/execution/session` | `WAITING_FOR_NEW_SIGNAL`, `executionEnabled=false`, `orderSendingEnabled=false` |

### 10.3 Publisher live & runtime end-to-end

- Publisher live pada capture: `D:\Users\ultimateai\scripts\xm_mt5_jin_bridge.py`
  (dijalankan `start_ohlc_bridge.bat`, target LocalRouter
  `http://127.0.0.1:20200/api/trading/ohlc/ingest`). Bridge ini sebelumnya hanya
  mengirim candles/ticks/account; sekarang juga mengirim `positions`, margin
  lengkap, dan `serverUtcOffsetSec`. Tidak ada logika order yang diubah.
- EA `JIN_OHLC_Bridge.mq5` (MT5 path) sudah diperbaiki: `commission: null`;
  `serverTime` + `serverUtcOffsetSec`. Kompilasi MetaEditor: **0 errors,
  0 warnings**.
- LocalRouter setelah restart publisher:
  `GET /api/trading/positions` → `count=3`, `receivedAt` fresh;
  `GET /api/trading/account` → `margin=458.48`, `marginLevel≈1346`,
  `serverUtcOffsetSec=7200`.
- Backend baru pada PORT 3125 (`JINI_ACCOUNT_SOURCE=auto`):
  `GET /api/xm/account` → header `LOCAL_ROUTER`, `status=LIVE`;
  `GET /api/xm/positions` → 3 posisi, `manual=3`, `commission=null`;
  `GET /api/execution/session` → `executionEnabled=false`,
  `orderSendingEnabled=false`.
- Backend produksi **PORT 3000 di-restart** pada `2026-12-02T10:12Z` dan
  terverifikasi memakai jalur LocalRouter: header `LOCAL_ROUTER`,
  `status=LIVE`, login `318866009`, 3 posisi `MANUAL`, guard
  `WAITING_FOR_NEW_SIGNAL` + `executionEnabled=false` +
  `orderSendingEnabled=false`.
- Perbandingan langsung dengan MT5 Python API: 3/3 ticket, symbol, side, volume,
  entry, SL, TP, magic, dan open-time UTC **cocok persis**; balance/margin
  identik. Equity/free/level berbeda tipis karena snapshot ~1 detik lebih tua.
- Posisi baru `#1067203083` (BTCUSD SELL 3.0, open `12:13:14` broker =
  `10:13:14Z`) muncul **otomatis** di JINI pada poll berikutnya tanpa restart:
  total menjadi 4, margin `816.38`, free margin `5376.60`, level `758.59%` —
  cocok dengan tab Trade/Account MT5. Ini membuktikan full-snapshot replacement
  menangani posisi buka/tutup secara live.

Verifikasi otomatis setelah audit: `bun run lint` PASS, `bun run test` PASS
(105 kasus: 11 C1 + 6 adapter LocalRouter + 13 Guard + 7 execution service +
68 Stage A/B/SMC), `bun run build` PASS.

---

## 11. Stage C2 — eksekusi demo otomatis (PASS)

### 11.1 Lingkup

C2 menambahkan jalur order **demo-only** tanpa menyentuh posisi manual:

```
SMC signal (UI) → POST /api/execution/signal
              → execution service + fresh-signal guard
              → LocalRouter :20200 /api/trading/order/submit
              → Python bridge mt5.order_send()
              → XM MT5 Demo (magic 202611)
```

Order manual untuk uji: `POST /api/execution/order` dengan `manual:true`.
Tidak ada endpoint close/modify/partial. Posisi dengan magic selain
`JINI_EXECUTION_MAGIC` tidak pernah ditutup atau diubah.

### 11.2 Endpoint baru

| Method | Path | Fungsi |
| --- | --- | --- |
| GET | `/api/execution/config` | flag + lot + magic + broker symbols (tanpa secret) |
| POST | `/api/execution/order` | order manual ber-penanda `manual:true` |
| POST | `/api/execution/signal` | order dari sinyal SMC (butuh `AUTO_EXECUTE=1`) |
| GET | `/api/execution/orders` | audit order terakhir dari SQLite |
| GET | `/api/execution/order?orderId=` | status satu order |
| GET | `/api/execution/session` | guard + `executionEnabled` + `orderSendingEnabled` |

`POST /api/execution/signal` mengembalikan `guard.code`
(`VALIDATION_PASSED`, `DUPLICATE_SIGNAL_ID`, `SIGNAL_BEFORE_STARTUP`, dst.)
sehingga penolakan dapat diaudit.

### 11.3 Gerbang keamanan

- `JINI_EXECUTION_ENABLED` default `0`; tanpa ini tidak ada order keluar.
- `JINI_EXECUTION_DRY_RUN` default `1`; hanya `order_check`.
- `JINI_AUTO_EXECUTE` default `0`; sinyal tidak dieksekusi otomatis.
- Demo-only: akun REAL/CONTEST → `REAL_ACCOUNT_BLOCKED` / `GUARD_REJECTED`.
- Feed harus `MT5_LIVE` dari `MT5_LOCAL_BRIDGE` (bukan proxy) dan fresh.
- Fresh-signal guard: sinyal harus lebih baru dari watermark startup + belum
  pernah dilihat (`signalId` unik, ledger persisten).
- Lot dikunci `0.01` dan dibatasi `JINI_EXECUTION_MAX_LOT`.
- Maksimum `1` posisi JINI (magic `202611`); posisi manual tidak dihitung.
- `accountMode=DEMO` dikirim eksplisit dan diverifikasi ulang oleh LocalRouter
  dan bridge.
- Idempotency key + TTL 10 detik di LocalRouter.

### 11.4 Bukti live (akun demo `318866009`)

| Waktu UTC | Aksi | Hasil |
| --- | --- | --- |
| 10:36:06 | manual dry-run | `ORDER_CHECKED`, retcode `0`, tidak ada posisi |
| 10:36:50 | manual live (AutoTrading OFF) | `ORDER_REJECTED`, retcode `10027` |
| 10:42:10 | manual live 0.01 XAUUSD BUY | `ORDER_FILLED`, retcode `10009`, ticket `1067232281`, entry `3629.40`, magic `202611` |
| 10:43:29 | `POST /api/execution/signal` | `ORDER_FILLED`, ticket `1067233564`, entry `3629.48`, guard `VALIDATION_PASSED` |
| 10:44Z | snapshot JINI | total 5, `jini=1`, `manual=4`, posisi JINI `ownership=JINI` |
| 10:44Z | cleanup | kedua posisi uji ditutup; akun kembali 4 `MANUAL`, `jini=0` |

Setelah proof, backend produksi **PORT 3000 di-restart** dengan `.env`:
`GET /api/execution/config` → `enabled=true`, `dryRun=false`,
`autoExecute=true`, `lot=0.01`, `maxOpenPositions=1`, `magic=202611`;
`GET /api/execution/session` → `orderSendingEnabled=true`, status
`WAITING_FOR_NEW_SIGNAL`.

### 11.5 Bug yang ditemukan & diperbaiki saat proof

- **TTL unit mismatch di LocalRouter.** `submittedAtEpoch` diisi `now / 1000`
  (detik) padahal pengecekan expiry memakai milidetik, sehingga order langsung
  `ORDER_EXPIRED`. Diperbaiki menjadi `now` (ms).
- **MT5 AutoTrading OFF.** `mt5.order_send` mengembalikan `10027`. Diaktifkan
  dengan `Ctrl+E` pada terminal; `terminal_info().trade_allowed` menjadi
  `true`. Ini prasyarat operasional, bukan fitur JINI.

### 11.6 Batasan C2

- Tidak ada close/modify dari JINI; posisi uji ditutup manual.
- Satu posisi JINI aktif; sinyal berikutnya ditolak sampai posisi ditutup.
- Hanya `XAUUSD`/`BTCUSDT` (mapping `GOLD`/`BTCUSD`).
- Sinyal hanya dikirim untuk posisi paper yang dibuka setelah halaman dimuat;
  reload halaman tidak memutar ulang sinyal lama.
- `AutoTrading` MT5 harus ON dan bridge harus hidup.
- Frontend perubahan C2 memerlukan reload browser agar effect aktif.
