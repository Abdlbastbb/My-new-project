import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  inMemoryPersistence,
  reload,
  sendEmailVerification,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { doc, enableNetwork, getDocFromServer, initializeFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = initializeFirestore(
  app,
  { experimentalAutoDetectLongPolling: true },
  firebaseConfig.firestoreDatabaseId
);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.addScope('email');
googleAuthProvider.addScope('profile');
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

let persistenceReadyPromise: Promise<void> | null = null;

export function ensureAuthPersistence(): Promise<void> {
  if (persistenceReadyPromise) return persistenceReadyPromise;
  persistenceReadyPromise = (async () => {
    try {
      await setPersistence(auth, browserLocalPersistence);
    } catch {
      try {
        await setPersistence(auth, browserSessionPersistence);
      } catch {
        try {
          await setPersistence(auth, inMemoryPersistence);
        } catch {
          // Non-fatal fallback
        }
      }
    }
  })();
  return persistenceReadyPromise;
}

// Configure persistence immediately on initialization
void ensureAuthPersistence();

export {
  createUserWithEmailAndPassword,
  getRedirectResult,
  reload,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile,
};

export const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
} as const;

export type OperationTypeValue = (typeof OperationType)[keyof typeof OperationType];

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationTypeValue;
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
  operationType: OperationTypeValue,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isTransientFirestoreOfflineError(error: unknown): boolean {
  if (!error) return false;
  const code =
    typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code.toLowerCase()
      : '';
  if (code === 'unavailable' || code === 'firestore/unavailable') return true;
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    msg.includes('client is offline') ||
    msg.includes('could not reach cloud firestore backend') ||
    msg.includes('backend didn\'t respond') ||
    msg.includes('network error')
  );
}

export async function runFirestoreWithOfflineRetry<T>(
  operation: () => Promise<T>,
  maxAttempts = 3
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (!isTransientFirestoreOfflineError(error) || attempt >= maxAttempts - 1) {
        throw error;
      }
      await enableNetwork(db).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
    }
  }
  throw lastError;
}

let inFlightConnectionTest: Promise<boolean> | null = null;
let lastConnectionOk: boolean | null = null;

export async function testFirestoreConnection(forceRetry = false): Promise<boolean> {
  if (!forceRetry && lastConnectionOk === true) return true;
  if (inFlightConnectionTest) return inFlightConnectionTest;

  inFlightConnectionTest = (async () => {
    if (forceRetry) {
      await enableNetwork(db).catch(() => {});
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await getDocFromServer(doc(db, 'test', 'connection'));
        lastConnectionOk = true;
        return true;
      } catch (error) {
        if (!isTransientFirestoreOfflineError(error)) {
          // Permission-denied or not-found still proves live reachability to Firestore backend.
          lastConnectionOk = true;
          return true;
        }
        if (attempt < 2) {
          await enableNetwork(db).catch(() => {});
          await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
          continue;
        }
        console.warn('Firestore connectivity issue: the client is currently offline.');
        lastConnectionOk = false;
        return false;
      }
    }
    return false;
  })().finally(() => {
    inFlightConnectionTest = null;
  });

  return inFlightConnectionTest;
}
