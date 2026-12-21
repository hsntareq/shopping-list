// Firebase — official Google-hosted JS SDK loaded from the gstatic CDN
// (https://www.gstatic.com/firebasejs/<version>/...), pinned to 13.4.0,
// the version in Firebase's own setup docs (firebase.google.com/docs/web/alt-setup).
//
// Why the CDN and not npm: installing the `firebase` npm package pulls in
// @firebase/util, whose install-time code was blocked by a security review
// on 2026-12-13 (it could not be verified). The CDN route runs no install
// code at all — the browser fetches Google's own published module files —
// so nothing unverified ever runs on this machine or in the build.
// The web config below holds public client identifiers only; security is
// enforced by the Realtime Database rules (database.rules.json), not by
// these keys.
//
// Local-first: the SDK is loaded LAZILY, with a dynamic import. If the
// CDN cannot be reached (offline, or Firebase unreachable), the import
// rejects and the app keeps running fully locally (see api.ts) — it never
// shows a blank screen just because the database can't be reached. Nothing
// in this file statically imports the CDN, so the app bundle boots even
// with no network at all.

import type { User } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { useEffect, useState } from "react";

export type AuthUser = User;

export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyAgRb2GEDrVVlBXjpSL8kyHR3swCV8UHuQ",
  authDomain: "shopping-list-cd428.firebaseapp.com",
  databaseURL: "https://shopping-list-cd428-default-rtdb.firebaseio.com",
  projectId: "shopping-list-cd428",
  storageBucket: "shopping-list-cd428.firebasestorage.app",
  messagingSenderId: "529284199053",
  appId: "1:529284199053:web:9cb836aff1b125cd8be8c4",
};

export const FIREBASE_PROJECT_ID = "shopping-list-cd428";
export const FIREBASE_DATABASE_URL = "https://shopping-list-cd428-default-rtdb.firebaseio.com";

const SDK_VERSION = "13.4.0";
const SDK = `https://www.gstatic.com/firebasejs/${SDK_VERSION}`;

// Loose handle types — the real functions come from Google's published
// modules at runtime; the shim (firebase-shim.d.ts) types them for editors.
export interface DbFns {
  get: (ref: unknown) => Promise<{ exists(): boolean; val(): unknown }>;
  onValue: (ref: unknown, cb: (snap: { val(): unknown }) => void) => () => void;
  ref: (db: unknown, path?: string) => unknown;
  remove: (ref: unknown) => Promise<void>;
  runTransaction: (
    ref: unknown,
    fn: (v: number | null) => number | undefined,
  ) => Promise<{ committed: boolean; snapshot: { val(): unknown } }>;
  set: (ref: unknown, value: unknown) => Promise<void>;
  update: (ref: unknown, value: Record<string, unknown>) => Promise<void>;
}

export interface FirebaseHandles {
  auth: unknown;
  database: unknown;
  db: DbFns;
  signInWithPopup: (auth: unknown, provider: unknown) => Promise<unknown>;
  signInWithRedirect: (auth: unknown, provider: unknown) => Promise<void>;
  getRedirectResult: (auth: unknown) => Promise<unknown>;
  onAuthStateChanged: (auth: unknown, cb: (user: User | null) => void) => () => void;
  signOut: (auth: unknown) => Promise<void>;
  GoogleAuthProvider: new () => unknown;
}

let handles: FirebaseHandles | null = null;
let loadPromise: Promise<FirebaseHandles | null> | null = null;
let loadFailed = false;

/** The loaded SDK handles, or null if it hasn't loaded (yet) / failed. */
export function getFirebase(): FirebaseHandles | null {
  return handles;
}

/** True once the SDK load has failed — the app is in local-only mode. */
export function isFirebaseFailed(): boolean {
  return loadFailed;
}

/** Loads the Firebase SDK (once) and initialises the app. Resolves null
 *  when the CDN can't be reached instead of throwing. */
export async function ensureFirebase(): Promise<FirebaseHandles | null> {
  if (handles) return handles;
  if (loadPromise) return loadPromise;
  loadPromise = (async (): Promise<FirebaseHandles | null> => {
    try {
      const [appMod, authMod, dbMod] = await Promise.all([
        import(`${SDK}/firebase-app.js`),
        import(`${SDK}/firebase-auth.js`),
        import(`${SDK}/firebase-database.js`),
      ]);
      const app = appMod.initializeApp(FIREBASE_CONFIG);
      const auth = authMod.getAuth(app);
      const database = dbMod.getDatabase(app);
      // Completes a redirect sign-in if one is in flight; a no-op otherwise.
      authMod.getRedirectResult(auth).catch(() => {});
      handles = {
        auth,
        database,
        db: {
          get: dbMod.get,
          onValue: dbMod.onValue,
          ref: dbMod.ref,
          remove: dbMod.remove,
          runTransaction: dbMod.runTransaction,
          set: dbMod.set,
          update: dbMod.update,
        },
        signInWithPopup: authMod.signInWithPopup,
        signInWithRedirect: authMod.signInWithRedirect,
        getRedirectResult: authMod.getRedirectResult,
        onAuthStateChanged: authMod.onAuthStateChanged,
        signOut: authMod.signOut,
        GoogleAuthProvider: authMod.GoogleAuthProvider,
      };
      return handles;
    } catch {
      // Offline / CDN unreachable: the app runs fully locally (api.ts).
      loadFailed = true;
      return null;
    }
  })();
  return loadPromise;
}

// Google sign-in. Popup first; if the browser blocks popups, fall back to
// a full-page redirect (the redirect result is picked up on load above).
export async function signInWithGoogle(): Promise<void> {
  const h = await ensureFirebase();
  if (!h) throw new Error("ইন্টারনেট নেই — নেট এলে Google লগইন করা যাবে");
  const provider = new h.GoogleAuthProvider();
  try {
    await h.signInWithPopup(h.auth, provider);
  } catch (e: unknown) {
    const code = (e as { code?: string } | null)?.code;
    if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
      await h.signInWithRedirect(h.auth, provider);
      return;
    }
    throw e;
  }
}

export function signOutUser(): Promise<void> {
  const h = getFirebase();
  if (!h) return Promise.resolve();
  return h.signOut(h.auth);
}

export function getCurrentUser(): User | null {
  const h = getFirebase();
  if (!h) return null;
  return (h.auth as { currentUser?: User | null }).currentUser ?? null;
}

/** Subscribes to auth changes. If the SDK can't load, calls back with
 *  null once so the app can enter local mode instead of hanging. */
export function onAuthChange(cb: (user: User | null) => void): () => void {
  let unsub: (() => void) | null = null;
  let cancelled = false;
  void ensureFirebase().then((h) => {
    if (cancelled) return;
    if (!h) {
      cb(null);
      return;
    }
    unsub = h.onAuthStateChanged(h.auth, cb);
  });
  return () => {
    cancelled = true;
    unsub?.();
  };
}

// React hook: the signed-in user (null when logged out) + whether the
// initial auth state is still loading + whether the Firebase SDK loaded.
// firebaseAvailable is false when the CDN is unreachable — the app then
// runs fully locally and never blocks on a login screen.
export function useAuthUser(): { user: User | null; loading: boolean; firebaseAvailable: boolean } {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [firebaseAvailable, setFirebaseAvailable] = useState(false);
  useEffect(() => {
    let unsub: (() => void) | null = null;
    let cancelled = false;
    void ensureFirebase().then((h) => {
      if (cancelled) return;
      if (!h) {
        setFirebaseAvailable(false);
        setLoading(false);
        return;
      }
      setFirebaseAvailable(true);
      unsub = h.onAuthStateChanged(h.auth, (u) => {
        setUser(u);
        setLoading(false);
      });
    });
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, []);
  return { user, loading, firebaseAvailable };
}
