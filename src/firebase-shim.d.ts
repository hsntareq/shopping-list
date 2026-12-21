// Loose typings for the Firebase JS SDK modules imported from Google's
// CDN (https://www.gstatic.com/firebasejs/13.4.0/...). Bun.build does not
// typecheck, so this file exists only so editors / `tsc` can follow the
// imports. The real behaviour comes from Google's published modules.

declare module "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js" {
  export function initializeApp(config: Record<string, string>): unknown;
}

declare module "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js" {
  export class GoogleAuthProvider {
    constructor();
  }
  export interface User {
    uid: string;
    displayName: string | null;
    email: string | null;
    photoURL: string | null;
  }
  export function getAuth(app: unknown): unknown;
  export function signInWithPopup(auth: unknown, provider: GoogleAuthProvider): Promise<unknown>;
  export function signInWithRedirect(auth: unknown, provider: GoogleAuthProvider): Promise<void>;
  export function getRedirectResult(auth: unknown): Promise<unknown>;
  export function onAuthStateChanged(auth: unknown, cb: (user: User | null) => void): () => void;
  export function signOut(auth: unknown): Promise<void>;
}

declare module "https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js" {
  export function getDatabase(app: unknown): unknown;
  export function ref(db: unknown, path?: string): unknown;
  export function onValue(ref: unknown, cb: (snap: DataSnapshotLike) => void): () => void;
  export function get(ref: unknown): Promise<DataSnapshotLike>;
  export function set(ref: unknown, value: unknown): Promise<void>;
  export function update(ref: unknown, value: Record<string, unknown>): Promise<void>;
  export function remove(ref: unknown): Promise<void>;
  export function runTransaction(
    ref: unknown,
    fn: (v: number | null) => number | undefined,
  ): Promise<{ committed: boolean; snapshot: DataSnapshotLike }>;
  export interface DataSnapshotLike {
    exists(): boolean;
    val(): unknown;
  }
}
