export const NINE_ROUTER_DEFAULT_PORT = 20200;

export const NINE_ROUTER_TIMEOUT_MS = 12_000;

export const NINE_ROUTER_ENDPOINTS = Object.freeze({
  health: '/api/health',
  ohlc: '/api/trading/ohlc',
  ohlcStatus: '/api/trading/ohlc/status',
  orderFlow: '/api/trading/gold-order-flow',
  intermarketFactors: '/api/trading/gold-intermarket-factors',
  intermarketQuotes: '/api/trading/intermarket-quotes',
  decision: '/api/trading/jini-decision',
  macro: '/api/market/macro',
  marketOverview: '/api/market/overview',
  fundamentalStatus: '/api/trading/fundamental-status',
});

/**
 * Resolve the 9Router trading base URL.
 *
 * NOTE: The JIN main project .env `NINEROUTER_URL` points at the *image
 * gateway* (port 20128) which requires an auth key. The trading/data router
 * (LocalRouterServer.mjs) listens on LOCAL_ROUTER_PORT (default 20200) and is
 * what exposes /api/trading/* and /api/market/*. We therefore default to the
 * local trading router and only override via explicit env vars.
 */
export function getNineRouterBaseUrl(): string {
  const explicit =
    process.env.JINI_9ROUTER_URL ||
    process.env.NINE_ROUTER_TRADING_URL ||
    process.env.NINE_ROUTER_URL;
  if (explicit && explicit.trim()) {
    return explicit.trim().replace(/\/+$/, '');
  }
  const port = Number(process.env.LOCAL_ROUTER_PORT || NINE_ROUTER_DEFAULT_PORT);
  const safePort = Number.isFinite(port) && port > 0 ? port : NINE_ROUTER_DEFAULT_PORT;
  return `http://127.0.0.1:${safePort}`;
}
