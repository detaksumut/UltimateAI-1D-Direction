import type {
  BridgeConfig,
  DailyForecastRecord,
  Instrument,
  MonitoringUpdateItem,
} from '../types/market';

const API_BASE = '';

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new Error(
      (data && typeof data.error === 'string' && data.error) || `HTTP ${res.status} ${path}`
    );
  }
  return data as T;
}

export async function testLocalStoreConnection(): Promise<boolean> {
  try {
    const status = await requestJson<{ ok: boolean }>('/api/db/status');
    return Boolean(status);
  } catch {
    return false;
  }
}

export function subscribeUserForecasts(
  uid: string,
  instrument: Instrument,
  onData: (records: DailyForecastRecord[]) => void,
  onError: (err: Error) => void
): () => void {
  let closed = false;
  let lastSignature = '';

  const poll = async () => {
    if (closed) return;
    try {
      const records = await requestJson<DailyForecastRecord[]>(
        `/api/forecasts?ownerId=${encodeURIComponent(uid)}&instrument=${encodeURIComponent(instrument)}`
      );
      if (closed) return;
      const sorted = [...records].sort((a, b) => b.tradingDate.localeCompare(a.tradingDate));
      const signature = sorted
        .map((r) => `${r.id}:${r.status}:${r.monitoringUpdates.length}`)
        .join('|');
      if (signature !== lastSignature) {
        lastSignature = signature;
        onData(sorted);
      }
    } catch (err) {
      if (closed) return;
      onError(err instanceof Error ? err : new Error(String(err)));
    }
  };

  void poll();
  const timer = setInterval(poll, 5000);
  return () => {
    closed = true;
    clearInterval(timer);
  };
}

export async function lockPreLondonForecast(
  uid: string,
  record: Omit<DailyForecastRecord, 'id' | 'ownerId' | 'monitoringUpdates' | 'status'>
): Promise<string> {
  const res = await requestJson<{ ok: boolean; id: string }>('/api/forecasts/lock', {
    method: 'POST',
    body: JSON.stringify({
      ownerId: uid,
      instrument: record.instrument,
      tradingDate: record.tradingDate,
      sessionBoundary: record.sessionBoundary,
      preLondonSnapshot: record.preLondonSnapshot,
    }),
  });
  return res.id;
}

export async function appendMonitoringUpdate(
  forecastId: string,
  _currentUpdates: MonitoringUpdateItem[],
  nextUpdate: MonitoringUpdateItem
): Promise<void> {
  await requestJson(`/api/forecasts/${encodeURIComponent(forecastId)}/monitoring`, {
    method: 'POST',
    body: JSON.stringify({ update: nextUpdate }),
  });
}

export async function finalizeEodEvaluation(
  forecastId: string,
  evaluation: NonNullable<DailyForecastRecord['eodEvaluation']>
): Promise<void> {
  await requestJson(`/api/forecasts/${encodeURIComponent(forecastId)}/eod`, {
    method: 'POST',
    body: JSON.stringify({ evaluation }),
  });
}

export async function loadBridgeConfig(uid: string): Promise<BridgeConfig | null> {
  const data = await requestJson<BridgeConfig | null>(
    `/api/bridge-config/${encodeURIComponent(uid)}`
  );
  return data;
}

export async function saveBridgeConfig(
  uid: string,
  cfg: Omit<BridgeConfig, 'userId'>
): Promise<void> {
  await requestJson(`/api/bridge-config/${encodeURIComponent(uid)}`, {
    method: 'PUT',
    body: JSON.stringify(cfg),
  });
}

export async function exportLocalDatabase(): Promise<unknown> {
  return requestJson('/api/db/export');
}

export async function importLocalDatabase(payload: unknown): Promise<Record<string, number>> {
  const res = await requestJson<{ ok: boolean; inserted: Record<string, number> }>(
    '/api/db/import',
    { method: 'POST', body: JSON.stringify(payload) }
  );
  return res.inserted;
}

export async function backupLocalDatabase(): Promise<string> {
  const res = await requestJson<{ ok: boolean; path: string }>('/api/db/backup', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return res.path;
}

export async function restoreLocalDatabase(sourcePath: string): Promise<void> {
  await requestJson('/api/db/restore', {
    method: 'POST',
    body: JSON.stringify({ path: sourcePath }),
  });
}
