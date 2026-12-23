import { initializeApp } from 'firebase/app';
import type { User } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

let latestAuthUser: User | null = null;

export const PRIMARY_ADMIN_EMAIL = 'mdsiraj76@gmail.com';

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
    providerInfo?: Array<{
      providerId?: string | null;
      email?: string | null;
    }>;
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
      userId: latestAuthUser?.uid ?? null,
      email: latestAuthUser?.email ?? null,
      emailVerified: latestAuthUser?.emailVerified ?? null,
      isAnonymous: latestAuthUser?.isAnonymous ?? null,
      tenantId: latestAuthUser?.tenantId ?? null,
      providerInfo:
        latestAuthUser?.providerData?.map((provider) => ({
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

let connectionTested = false;
export async function testFirestoreConnection(): Promise<void> {
  if (connectionTested) return;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testFirestoreConnection();

export async function signInWithGooglePopup(): Promise<User> {
  const { GoogleAuthProvider, getAuth, signInWithPopup } = await import('firebase/auth');
  const googleProvider = new GoogleAuthProvider();
  googleProvider.setCustomParameters({ prompt: 'select_account' });
  const result = await signInWithPopup(getAuth(app), googleProvider);
  latestAuthUser = result.user;
  return result.user;
}

export async function signOutFirebase(): Promise<void> {
  const { getAuth, signOut } = await import('firebase/auth');
  await signOut(getAuth(app));
  latestAuthUser = null;
}

export function subscribeAuthState(callback: (user: User | null) => void): () => void {
  let cancelled = false;
  let unsub: (() => void) | null = null;
  void import('firebase/auth')
    .then(({ getAuth, onAuthStateChanged }) => {
      if (cancelled) return;
      unsub = onAuthStateChanged(getAuth(app), (user) => {
        latestAuthUser = user;
        callback(user);
      });
    })
    .catch(() => {
      if (!cancelled) callback(null);
    });
  return () => {
    cancelled = true;
    unsub?.();
  };
}
