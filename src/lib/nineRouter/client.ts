import { getNineRouterBaseUrl, NINE_ROUTER_TIMEOUT_MS } from './config';

export class NineRouterError extends Error {
  readonly endpoint: string;
  readonly status: number | null;
  readonly baseUrl: string;

  constructor(message: string, endpoint: string, status: number | null, baseUrl: string) {
    super(message);
    this.name = 'NineRouterError';
    this.endpoint = endpoint;
    this.status = status;
    this.baseUrl = baseUrl;
  }
}

export interface NineRouterResponse<T> {
  data: T;
  endpoint: string;
  baseUrl: string;
  latencyMs: number;
  fetchedAtIso: string;
}

export async function nineRouterGet<T>(
  endpoint: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<NineRouterResponse<T>> {
  const baseUrl = getNineRouterBaseUrl();
  const timeoutMs = options.timeoutMs ?? NINE_ROUTER_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'UltimateAI-JINI-1D/1.0',
      },
    });
    const text = await res.text();
    if (!res.ok) {
      throw new NineRouterError(
        `9Router HTTP ${res.status} pada ${endpoint}: ${text.slice(0, 200)}`,
        endpoint,
        res.status,
        baseUrl
      );
    }
    let data: T;
    try {
      data = (text ? JSON.parse(text) : null) as T;
    } catch {
      throw new NineRouterError(
        `Respons 9Router bukan JSON valid pada ${endpoint}`,
        endpoint,
        res.status,
        baseUrl
      );
    }
    return {
      data,
      endpoint,
      baseUrl,
      latencyMs: Date.now() - startedAt,
      fetchedAtIso: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof NineRouterError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new NineRouterError(
        `Timeout ${timeoutMs}ms pada ${endpoint}`,
        endpoint,
        null,
        baseUrl
      );
    }
    throw new NineRouterError(
      err instanceof Error ? err.message : String(err),
      endpoint,
      null,
      baseUrl
    );
  } finally {
    clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener('abort', onExternalAbort);
  }
}

export interface NineRouterHealth {
  ok: boolean;
  baseUrl: string;
  latencyMs: number;
  fetchedAtIso: string;
  payload: Record<string, unknown> | null;
  error: string | null;
}

export async function getNineRouterHealth(): Promise<NineRouterHealth> {
  try {
    const res = await nineRouterGet<Record<string, unknown>>('/api/health', { timeoutMs: 5000 });
    return {
      ok: true,
      baseUrl: res.baseUrl,
      latencyMs: res.latencyMs,
      fetchedAtIso: res.fetchedAtIso,
      payload: res.data,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      baseUrl: getNineRouterBaseUrl(),
      latencyMs: -1,
      fetchedAtIso: new Date().toISOString(),
      payload: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
