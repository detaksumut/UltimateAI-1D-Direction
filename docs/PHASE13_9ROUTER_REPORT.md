# Phase 13 - JINI 1D to 9Router Data Connection Report

Tanggal validasi: 2026-11-30
Status: data connection + normalization + audit selesai. Engine TP1 / price-path / probability BELUM dibuat (sesuai scope).

## 1. 9Router ditemukan

| Item | Nilai |
| --- | --- |
| Implementasi | `D:\Users\ultimateai\server\local_router\LocalRouterServer.mjs` |
| Base URL trading | `http://127.0.0.1:20200` |
| Port env | `LOCAL_ROUTER_PORT` (default 20200) |
| Health | `GET /api/health` -> `gateway: ONLINE`, `mode: HYBRID_CLOUD_PRIMARY`, `version: 2.5.0-HYBRID`, `routerPort: 20200` |
| Latency health (live) | 35-50 ms |

Catatan penting: `NINEROUTER_URL=http://127.0.0.1:20128` di proyek JIN utama adalah image gateway yang butuh auth (401). Itu bukan trading router. Integrasi ini memakai 20200 dan hanya bisa dioverride lewat `JINI_9ROUTER_URL` / `NINE_ROUTER_TRADING_URL` / `LOCAL_ROUTER_PORT`.

## 2. Endpoint 9Router yang dipakai

| Endpoint | Fungsi | Kondisi live |
| --- | --- | --- |
| `GET /api/trading/ohlc/status?symbol=` | status 6 timeframe | D1/H4 FRESH; M1/M5/M15/H1 INVALID_TIMESTAMP |
| `GET /api/trading/ohlc?symbol=&timeframe=&limit=` | candle + tick | data real MT5, isProxy=false |
| `GET /api/trading/gold-order-flow` | agressor flow | PAXGUSDT Binance Spot (proxy emas) |
| `GET /api/trading/gold-intermarket-factors` | DXY/US10Y/WTI | Yahoo/FRED delayed, INSUFFICIENT_DATA |
| `GET /api/trading/jini-decision?symbol=` | engine decision | benar untuk XAUUSD; salah instrumen untuk BTCUSDT |
| `GET /api/market/macro` | PCE/NFP/foreign flow | semua null (UNAVAILABLE) |

Endpoint 9Router yang TIDAK dipakai karena tidak valid untuk kebutuhan: `/api/market/quote` (`CANONICAL_UNRESOLVED`), `/api/market/series` (`ok:false`), `/api/trading/intermarket-quotes` (delayed, sudah terwakili factors), `/api/trading/fundamental-status` (belum dianalisis mendalam, tidak dijadikan feed wajib).

## 3. Hasil audit live per instrumen

Perintah: `bun run audit:9router`

| Metrik | XAUUSD | BTCUSDT |
| --- | --- | --- |
| Total feed | 17 | 17 |
| LIVE | 4 | 2 |
| STALE | 1 | 1 |
| UNAVAILABLE | 8 | 10 |
| ERROR | 4 | 4 |
| Weighted coverage | 40.0% | 20.0% |

### XAUUSD

| Feed | Status | Provenance | Catatan |
| --- | --- | --- | --- |
| OHLC M1/M5/M15/H1 | ERROR | REAL | timestamp candle ~2 jam di depan UTC (INVALID_TIMESTAMP) |
| OHLC H4/D1 | LIVE | REAL | MT5_LOCAL_BRIDGE, dataMode MT5_LIVE, isProxy false |
| ORDER_FLOW | LIVE | PROXY | PAXGUSDT Binance Spot, bukan COMEX GC / XM XAUUSD |
| INTERMARKET | STALE | DELAYED | Yahoo/FRED, analysis INSUFFICIENT_DATA |
| DECISION | LIVE | REAL | preliminary WAIT, final WAIT |
| MACRO | UNAVAILABLE | ESTIMATED | tidak ada angka aktual |

### BTCUSDT

| Feed | Status | Provenance | Catatan |
| --- | --- | --- | --- |
| OHLC M1/M5/M15/H1 | ERROR | REAL | timestamp bug sama |
| OHLC H4/D1 | LIVE | REAL | MT5_LOCAL_BRIDGE |
| ORDER_FLOW | UNAVAILABLE | PROXY | feed yang ada hanya proxy emas, bukan BTC |
| INTERMARKET | STALE | DELAYED | delayed Yahoo/FRED |
| DECISION | UNAVAILABLE | REAL | upstream mengembalikan `decision.instrument=XAUUSD` walau diminta BTCUSDT |
| MACRO | UNAVAILABLE | ESTIMATED | tidak ada angka aktual |

## 4. Feed yang UNAVAILABLE (tidak diisi data simulasi)

| Feed | Alasan |
| --- | --- |
| ORDER_BOOK | 9Router tidak mengekspos order book XAUUSD/BTCUSDT; endpoint depth hanya IDX |
| LARGE_TRADES | tidak ada agregasi large trades per ambang notional |
| OPEN_INTEREST | modul Binance futures ada di `server/market/binanceProviders.mjs`, tetapi tidak diekspos via HTTP |
| FUNDING_RATE | sama seperti OPEN_INTEREST |
| LIQUIDATIONS | sama seperti OPEN_INTEREST |
| LONG_SHORT_RATIO | sama seperti OPEN_INTEREST |
| COT_POSITIONING | data mingguan tertunda, tidak diekspos 9Router |

## 5. File yang dibuat / diubah

Dibuat:

- `src/lib/nineRouter/types.ts` - kontrak feed ternormalisasi.
- `src/lib/nineRouter/config.ts` - resolusi base URL + peta endpoint + timeout 12s.
- `src/lib/nineRouter/client.ts` - `nineRouterGet<T>()` (AbortController), `NineRouterError`, `getNineRouterHealth()`.
- `src/lib/nineRouter/normalizer.ts` - normalizer OHLC, status, order flow, intermarket, decision, macro, unavailable.
- `src/lib/nineRouter/feedAudit.ts` - `buildFeedAudit()`, `getOhlcFeed()`, `getDecisionFeed()`, `getOrderFlowFeed()`, `getIntermarketFeed()`.
- `src/lib/nineRouter/index.ts` - re-export publik.
- `scripts/nine-router-audit.ts` - audit live XAUUSD + BTCUSDT.
- `tests/nineRouter.test.ts` - 9 test normalizer (node:assert).

Diubah:

- `server.ts` - route `GET /api/ninerouter/{status,feed-audit,ohlc,decision,order-flow,intermarket}` (mulai baris 1431).
- `package.json` - script `test` dan `audit:9router`.
- `.env.example` - dokumentasi `JINI_9ROUTER_URL` / `LOCAL_ROUTER_PORT`.

Tidak diubah: `localDb/*`, `src/lib/localStore.ts`, `src/lib/firebase.ts`, `firestore.rules`.

## 6. Aturan normalisasi ("formula")

Freshness -> availability:

- `FRESH` -> `LIVE`
- `STALE`, `DELAYED` -> `STALE`
- `INVALID_TIMESTAMP` -> `ERROR`
- `NO_DATA` / tidak ada / tidak diketahui -> `UNAVAILABLE`
- OHLC tanpa candle tidak boleh `LIVE` (dipaksa `UNAVAILABLE`)
- Decision dengan `decision.instrument` berbeda dari instrumen yang diminta -> `UNAVAILABLE`

Weighted coverage:

- Bobot kategori: OHLC 30, ORDER_FLOW 15, ORDER_BOOK 10, LARGE_TRADES 10, DERIVATIVES 15, INTERMARKET 10, MACRO 5, DECISION 5, POSITIONING 0.
- Bobot per feed = bobot kategori / jumlah feed dalam kategori itu.
- `liveWeightedCoveragePct = (sum bobot feed LIVE|STALE) / (sum semua bobot) * 100`.

Provenance tidak pernah dinaikkan: PROXY tetap PROXY, DELAYED tetap DELAYED, ESTIMATED tetap ESTIMATED.

## 7. Validasi

| Pemeriksaan | Hasil |
| --- | --- |
| `bun run lint` | exit 0 |
| `bun run test` | 9/9 PASS |
| `bun run build` | exit 0 (Vite) |
| `bun run audit:9router` | health ONLINE; audit XAUUSD + BTCUSDT selesai |
| HTTP smoke test (PORT=3102) | `/api/ninerouter/status` 200; feed-audit 200 (XAUUSD & BTCUSDT); ohlc H4 200; order-flow 200; decision BTC 200 (UNAVAILABLE) |

## 8. Limitasi / blocker terbuka

1. `INVALID_TIMESTAMP` pada M1/M5/M15/H1 dari MT5 bridge: candle bertimestamp ~2 jam di depan jam UTC. Kemungkinan timezone broker (mis. UTC+2/+3) dilabeli `Z`. Feed ini dilaporkan ERROR, bukan LIVE. Perbaikan harus di sisi 9Router/MT5 bridge.
2. `jini-decision` mengembalikan XAUUSD untuk `symbol=BTCUSDT`. Bug upstream; feed BTC ditandai UNAVAILABLE.
3. Order flow hanya proxy PAXGUSDT; bukan COMEX GC atau XM XAUUSD.
4. Intermarket hanya delayed Yahoo/FRED dan `INSUFFICIENT_DATA`.
5. Macro kosong (PCE/NFP/foreign flow null).
6. Derivatif (OI, funding, likuidasi, long/short) dan COT tidak punya endpoint HTTP.
7. Server lama di port 3000 masih menjalankan kode lama; restart manual diperlukan agar route `/api/ninerouter/*` aktif.

## 9. Di luar scope (belum dibuat)

Sesuai instruksi, belum ada: engine TP1, price-path, probability, atau klaim prediksi. Lapisan ini hanya menyambungkan dan menilai kualitas data.

## 10. Cara menjalankan

```powershell
bun run lint
bun run test
bun run audit:9router
bun run dev
```

Lalu akses `http://127.0.0.1:3000/api/ninerouter/feed-audit?instrument=XAUUSD` (setelah server lama direstart) atau `http://127.0.0.1:3102/...` bila memakai PORT lain.
