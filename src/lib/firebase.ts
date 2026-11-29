import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  getDoc,
  setDoc,
  updateDoc,
  collection,
  query,
  where,
  limit,
  onSnapshot,
  serverTimestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  BridgeConfig,
  DailyForecastRecord,
  Instrument,
  MonitoringUpdateItem,
} from '../types/market';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    return false;
  }
}

export async function signInWithGoogle(): Promise<User> {
  const res = await signInWithPopup(auth, googleProvider);
  return res.user;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export function subscribeAuth(cb: (user: User | null) => void): Unsubscribe {
  return onAuthStateChanged(auth, cb);
}

export function subscribeUserForecasts(
  uid: string,
  instrument: Instrument,
  onData: (records: DailyForecastRecord[]) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const path = 'forecasts';
  const q = query(
    collection(db, path),
    where('ownerId', '==', uid),
    limit(80)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items: DailyForecastRecord[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            ownerId: data.ownerId,
            instrument: data.instrument,
            tradingDate: data.tradingDate,
            sessionBoundary: data.sessionBoundary,
            preLondonSnapshot: data.preLondonSnapshot,
            monitoringUpdates: Array.isArray(data.monitoringUpdates) ? data.monitoringUpdates : [],
            eodEvaluation: data.eodEvaluation,
            status: data.status,
          } as DailyForecastRecord;
        })
        .filter((item) => item.instrument === instrument)
        .sort((a, b) => b.tradingDate.localeCompare(a.tradingDate));
      onData(items);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function lockPreLondonForecast(
  uid: string,
  record: Omit<DailyForecastRecord, 'id' | 'ownerId' | 'monitoringUpdates' | 'status'>
): Promise<string> {
  const safeUid = uid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  const docId = `${safeUid}_${record.instrument}_${record.tradingDate}`;
  const ref = doc(db, 'forecasts', docId);
  const path = `forecasts/${docId}`;

  let docExists = false;
  try {
    const existing = await getDoc(ref);
    docExists = existing.exists();
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }

  if (docExists) {
    throw new Error(
      `Prediksi Pre-London untuk ${record.instrument} tanggal ${record.tradingDate} sudah terkunci permanen dan tidak boleh ditimpa.`
    );
  }

  const snap = record.preLondonSnapshot;
  const safeNum = (v: number, fallback = 0) => (Number.isFinite(v) ? v : fallback);
  const clampPct = (v: number) => Math.min(100, Math.max(0, safeNum(v, 0)));

  try {
    await setDoc(ref, {
      ownerId: uid,
      instrument: record.instrument,
      tradingDate: record.tradingDate,
      sessionBoundary: record.sessionBoundary,
      preLondonSnapshot: {
        direction: snap.direction,
        rangeLow: safeNum(snap.rangeLow),
        rangeHigh: safeNum(snap.rangeHigh),
        invalidationLevel: safeNum(snap.invalidationLevel),
        calibratedProbability: clampPct(snap.calibratedProbability),
        anchorPrice: safeNum(snap.anchorPrice),
        dataCompletenessPct: clampPct(snap.dataCompletenessPct),
        priceResponseState: String(snap.priceResponseState || 'UNAVAILABLE').slice(0, 64),
        factorsSummary: String(snap.factorsSummary || '').slice(0, 500),
        lockedAtIso: String(snap.lockedAtIso || new Date().toISOString()).slice(0, 40),
      },
      monitoringUpdates: [],
      status: 'LOCKED_PRE_LONDON',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return docId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function appendMonitoringUpdate(
  forecastId: string,
  currentUpdates: MonitoringUpdateItem[],
  nextUpdate: MonitoringUpdateItem
): Promise<void> {
  const path = `forecasts/${forecastId}`;
  const trimmed = [...currentUpdates, nextUpdate].slice(-10);
  try {
    await updateDoc(doc(db, 'forecasts', forecastId), {
      monitoringUpdates: trimmed,
      status: 'MONITORING_LDN_NY',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function finalizeEodEvaluation(
  forecastId: string,
  evaluation: NonNullable<DailyForecastRecord['eodEvaluation']>
): Promise<void> {
  const path = `forecasts/${forecastId}`;
  try {
    await updateDoc(doc(db, 'forecasts', forecastId), {
      eodEvaluation: {
        ...evaluation,
        evaluatedAtIso: evaluation.evaluatedAtIso.slice(0, 40),
      },
      status: 'EVALUATED_EOD',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function loadBridgeConfig(uid: string): Promise<BridgeConfig | null> {
  const path = `bridgeConfigs/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'bridgeConfigs', uid));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      userId: d.userId,
      goldPrimarySource: d.goldPrimarySource,
      btcPrimarySource: d.btcPrimarySource,
      spreadCostBps: d.spreadCostBps,
      slippageCostBps: d.slippageCostBps,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveBridgeConfig(uid: string, cfg: Omit<BridgeConfig, 'userId'>): Promise<void> {
  const path = `bridgeConfigs/${uid}`;
  try {
    const ref = doc(db, 'bridgeConfigs', uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        userId: uid,
        goldPrimarySource: cfg.goldPrimarySource,
        btcPrimarySource: cfg.btcPrimarySource,
        spreadCostBps: cfg.spreadCostBps,
        slippageCostBps: cfg.slippageCostBps,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        goldPrimarySource: cfg.goldPrimarySource,
        btcPrimarySource: cfg.btcPrimarySource,
        spreadCostBps: cfg.spreadCostBps,
        slippageCostBps: cfg.slippageCostBps,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}
