// Data layer — Firebase Realtime Database, one subtree per signed-in user:
//   users/{uid}/lists/{listId}            { name, kind, createdAt, updatedAt, trashedAt }
//   users/{uid}/lists/{listId}/items/{itemId}
//                                          { name, quantity, unit, amount, expenseType, expenseMonth, checked, createdAt }
//   users/{uid}/settings                   { lang, density, currency, decimals }
//
// The method names and argument shapes mirror the old server actions
// exactly, so App.tsx calls them unchanged.
//
// LOCAL-FIRST (Tarik's rule, 21 Dec 2026): the app must run FULLY even
// with no database connection — offline, Firebase unreachable, or not
// logged in. So every mutation is applied to a local copy FIRST (persisted
// in localStorage), the UI updates from that copy immediately, and Firebase
// is only a sync target afterwards:
//   - Signed in + online: writes go to the local copy and to Firebase
//     (a live `onValue` listener keeps the local copy fresh; the 5-second
//     refetch in App.tsx stays as a safety net). If a Firebase write fails,
//     the data is already safe locally and is retried on reconnect.
//   - Offline / logged out: everything works against the local copy only.
//     Lists made while logged out are carried into the account on sign-in.
//   - On reconnect/sign-in the local copy is merged with Firebase
//     (list-level last-writer-wins by updatedAt; permanent deletes are
//     tracked as tombstones so a stale snapshot can never resurrect them).
//   - New ids are timestamp-based (Date.now, monotonic per device), so a
//     list made offline can never collide with an id from Firebase or
//     another device. The old numeric counters are no longer used.
// The app therefore never shows a blank screen or a blocking error just
// because the database can't be reached.

import type { QueryClient } from "@tanstack/react-query";
import { FIREBASE_CONFIG, FIREBASE_PROJECT_ID, ensureFirebase, getFirebase } from "./firebase";

export type Unit = "kg" | "g" | "pcs" | "liter" | "packet" | "dozen" | "none";
export type ExpenseType = "general" | "regular";
export type ListKind = "list" | "monthly";

export interface ItemDoc {
  id: number;
  listId: number;
  name: string;
  quantity: number | null;
  unit: Unit;
  amount: number;
  expenseType: ExpenseType;
  expenseMonth: string | null;
  checked: boolean;
  createdAt: string;
}

export interface ListDoc {
  id: number;
  name: string;
  kind: ListKind;
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
  items: ItemDoc[];
}

export interface State {
  lists: ListDoc[];
  firebaseConfig: string;
  firebase: { ready: boolean; projectId: string; missing: string[] };
}

// Same shape as the old ApiResponse<typeof api, "getState"> helper.
export type ApiResponse<A, K extends keyof A> = Awaited<ReturnType<A[K]>>;

// ---- raw RTDB shapes (millisecond timestamps, string keys) ----
interface RawItem {
  name: string;
  quantity: number | null;
  unit: Unit;
  amount: number;
  expenseType: ExpenseType;
  expenseMonth: string | null;
  checked: boolean;
  createdAt: number;
}
interface RawList {
  name: string;
  kind: ListKind;
  createdAt: number;
  updatedAt: number;
  trashedAt: number | null;
  items?: Record<string, RawItem>;
}
interface RawUser {
  lists?: Record<string, RawList>;
  counters?: { lists?: number; items?: number };
  settings?: { lang?: string; density?: string; currency?: string; decimals?: number };
}

const UNITS: Unit[] = ["kg", "g", "pcs", "liter", "packet", "dozen", "none"];
const MONTH_RE = /^\d{4}-\d{2}$/;

// ---- local store (localStorage, one copy per user, "anon" when logged out) ----
interface LocalData {
  lists: Record<string, RawList>;
  /** Monotonic floor for timestamp ids made on this device. */
  lastId: number;
  /** Ids permanently deleted locally but not yet deleted in Firebase. */
  deletedLists: number[];
  /** Items permanently deleted locally but not yet deleted in Firebase. */
  deletedItems: Array<{ listId: number; itemId: number }>;
  settings?: { lang?: string; density?: string; currency?: string; decimals?: number };
}

const LOCAL_KEY = (u: string | null) => `shopping-list:local:${u ?? "anon"}`;

function emptyLocal(): LocalData {
  return { lists: {}, lastId: 0, deletedLists: [], deletedItems: [] };
}

function loadLocal(u: string | null): LocalData {
  try {
    const raw = localStorage.getItem(LOCAL_KEY(u));
    if (!raw) return emptyLocal();
    const parsed = JSON.parse(raw) as Partial<LocalData>;
    return {
      lists: parsed.lists ?? {},
      lastId: typeof parsed.lastId === "number" ? parsed.lastId : 0,
      deletedLists: Array.isArray(parsed.deletedLists) ? parsed.deletedLists : [],
      deletedItems: Array.isArray(parsed.deletedItems) ? parsed.deletedItems : [],
      settings: parsed.settings,
    };
  } catch {
    return emptyLocal();
  }
}

function saveLocal(u: string | null, data: LocalData): void {
  try {
    localStorage.setItem(LOCAL_KEY(u), JSON.stringify(data));
  } catch {
    // Storage full / unavailable: the in-memory copy still works for
    // this session; the app never blocks on a storage error.
  }
}

let uid: string | null = null;
let cache: State | null = null;
let local: LocalData | null = null;
let pendingSync = false;
let syncInFlight = false;
let queryClient: QueryClient | null = null;
let unsubscribe: (() => void) | null = null;

export function bindQueryClient(qc: QueryClient): void {
  queryClient = qc;
}

function invalidate(): void {
  queryClient?.invalidateQueries({ queryKey: ["state"] });
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
}

// Called from main.tsx on every auth change. Attaches the live listener
// for the signed-in user; detaches and clears everything on sign-out.
// Without a user (or without Firebase) the app runs on the local copy.
export function bindUser(userUid: string | null): void {
  if (userUid === uid) return;
  unsubscribe?.();
  unsubscribe = null;
  cache = null;
  pendingSync = false;
  const prevUid = uid;
  uid = userUid;
  local = loadLocal(userUid);
  queryClient?.removeQueries({ queryKey: ["state"] });
  // Lists made while logged out move into the account on sign-in.
  if (userUid && prevUid === null) {
    const anon = loadLocal(null);
    const anonIds = Object.keys(anon.lists);
    if (anonIds.length > 0 || anon.deletedLists.length > 0) {
      for (const id of anonIds) {
        if (!local.lists[id]) local.lists[id] = anon.lists[id];
      }
      for (const id of anon.deletedLists) {
        if (!local.deletedLists.includes(id)) local.deletedLists.push(id);
      }
      for (const d of anon.deletedItems) local.deletedItems.push(d);
      try {
        localStorage.removeItem(LOCAL_KEY(null));
      } catch { /* ignore */ }
      pendingSync = true;
      saveLocal(userUid, local);
    }
  }
  if (!userUid) {
    cache = buildStateFromLocal(local);
    invalidate();
    return;
  }
  // Show the local mirror immediately; the listener (or getState's fetch)
  // replaces it with the Firebase state as soon as it arrives.
  cache = buildStateFromLocal(local);
  invalidate();
  void ensureFirebase().then((h) => {
    if (!h || uid !== userUid) return;
    unsubscribe = h.db.onValue(h.db.ref(h.database, `users/${userUid}`), (snap) => {
      const remote = (snap.val() as RawUser | null) ?? {};
      mergeRemoteIntoLocal(remote);
      cache = buildStateFromLocal(local!);
      saveLocal(userUid, local!);
      invalidate();
      void maybeSync();
    });
  });
}

/** Push pending local changes to Firebase. Safe to call any time; it is
 *  a no-op when offline, logged out, or when there is nothing to push. */
export async function syncNow(): Promise<void> {
  await maybeSync();
}

async function maybeSync(): Promise<void> {
  const h = getFirebase();
  if (!h || !uid || syncInFlight || !local) return;
  syncInFlight = true;
  try {
    const snap = await withTimeout(h.db.get(h.db.ref(h.database, `users/${uid}`)), 5000);
    const remote = (snap.val() as RawUser | null) ?? {};
    mergeRemoteIntoLocal(remote);
    const patch: Record<string, unknown> = {};
    for (const [id, l] of Object.entries(local.lists)) {
      const rl = remote.lists?.[id];
      if (!rl || l.updatedAt >= (rl.updatedAt ?? 0)) {
        patch[`users/${uid}/lists/${id}`] = stripLocal(l);
      }
    }
    for (const id of local.deletedLists) patch[`users/${uid}/lists/${id}`] = null;
    for (const d of local.deletedItems) {
      if (remote.lists?.[String(d.listId)]) {
        patch[`users/${uid}/lists/${d.listId}/items/${d.itemId}`] = null;
      }
    }
    if (local.settings) patch[`users/${uid}/settings`] = local.settings;
    if (Object.keys(patch).length > 0) {
      await withTimeout(h.db.update(h.db.ref(h.database), patch), 8000);
    }
    local.deletedLists = [];
    local.deletedItems = [];
    saveLocal(uid, local);
    pendingSync = false;
    cache = buildStateFromLocal(local);
    invalidate();
  } catch {
    // Still offline / unreachable: the data stays safe locally and the
    // next trigger (the 5-second refetch, the `online` event, or the next
    // change) retries the sync. No tight retry loop here.
    pendingSync = true;
  } finally {
    syncInFlight = false;
  }
}

// Merges a Firebase snapshot into the local copy. Lists are merged at
// list level, last-writer-wins by updatedAt; tombstoned ids are never
// resurrected from a stale snapshot.
function mergeRemoteIntoLocal(remote: RawUser): void {
  if (!local) local = loadLocal(uid);
  const remoteLists = remote.lists ?? {};
  for (const [id, rl] of Object.entries(remoteLists)) {
    const lid = Number(id);
    if (local.deletedLists.includes(lid)) continue;
    const ll = local.lists[id];
    if (!ll) {
      local.lists[id] = normalizeList(rl);
      continue;
    }
    if ((rl.updatedAt ?? 0) > ll.updatedAt) {
      local.lists[id] = normalizeList(rl);
    }
  }
  // Items deleted locally stay deleted even if a stale snapshot has them.
  for (const d of local.deletedItems) {
    const l = local.lists[String(d.listId)];
    if (l?.items && String(d.itemId) in l.items) delete l.items[String(d.itemId)];
  }
  if (remote.settings) local.settings = { ...local.settings, ...remote.settings };
}

function normalizeList(rl: RawList): RawList {
  return {
    name: rl.name ?? "",
    kind: rl.kind === "monthly" ? "monthly" : "list",
    createdAt: typeof rl.createdAt === "number" ? rl.createdAt : Date.now(),
    updatedAt: typeof rl.updatedAt === "number" ? rl.updatedAt : Date.now(),
    trashedAt: typeof rl.trashedAt === "number" ? rl.trashedAt : null,
    items: rl.items ?? {},
  };
}

// The local copy already stores the remote shape; this only drops any
// extra fields before a push.
function stripLocal(l: RawList): RawList {
  return {
    name: l.name,
    kind: l.kind,
    createdAt: l.createdAt,
    updatedAt: l.updatedAt,
    trashedAt: l.trashedAt,
    items: l.items ?? {},
  };
}

function buildStateFromLocal(data: LocalData): State {
  return buildState({ lists: data.lists });
}

function currentState(): State {
  if (cache) return cache;
  if (!local) local = loadLocal(uid);
  cache = buildStateFromLocal(local);
  return cache;
}

// Applies a change to the local copy, persists it, and refreshes the UI —
// then tries to sync it to Firebase in the background. The caller never
// waits on the network, so the app stays instant offline.
function applyLocal(fn: (data: LocalData) => void): void {
  if (!local) local = loadLocal(uid);
  fn(local);
  saveLocal(uid, local);
  cache = buildStateFromLocal(local);
  invalidate();
  if (uid) void maybeSync();
}

// Timestamp-based ids: unique across devices and across offline sessions,
// so they can never collide with Firebase's numeric counters or with an
// id made on another device while offline.
function nextLocalId(): number {
  if (!local) local = loadLocal(uid);
  const id = Math.max(Date.now(), (local.lastId || 0) + 1);
  local.lastId = id;
  return id;
}

function iso(ms: number | null | undefined): string | null {
  return ms == null ? null : new Date(ms).toISOString();
}

function buildState(raw: RawUser): State {
  const lists: ListDoc[] = Object.entries(raw.lists ?? {}).map(([id, l]) => ({
    id: Number(id),
    name: l.name,
    kind: l.kind,
    createdAt: new Date(l.createdAt).toISOString(),
    updatedAt: new Date(l.updatedAt).toISOString(),
    trashedAt: iso(l.trashedAt),
    items: Object.entries(l.items ?? {})
      .map(([itemId, i]) => ({
        id: Number(itemId),
        listId: Number(id),
        name: i.name,
        quantity: i.quantity,
        unit: i.unit,
        amount: i.amount,
        expenseType: i.expenseType,
        expenseMonth: i.expenseMonth,
        checked: i.checked,
        createdAt: new Date(i.createdAt).toISOString(),
      }))
      .sort((a, b) => a.id - b.id),
  }));
  lists.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.id - a.id);
  return {
    lists,
    firebaseConfig: JSON.stringify(FIREBASE_CONFIG),
    firebase: { ready: !!getFirebase() && !!uid, projectId: FIREBASE_PROJECT_ID, missing: [] },
  };
}

// ---- validation (same limits and Bangla messages as the old server) ----
function checkName(name: string, what: "list" | "item"): string {
  const n = name.trim();
  if (!n) throw new Error(what === "list" ? "লিস্টের নাম দাও" : "আইটেমের নাম দাও");
  if (n.length > 120) throw new Error(what === "list" ? "লিস্টের নাম দাও" : "আইটেমের নাম দাও");
  return n;
}
function checkItem(v: { name: string; quantity: number | null; unit: Unit; amount: number; expenseType: ExpenseType; expenseMonth: string | null }) {
  const name = checkName(v.name, "item");
  if (!UNITS.includes(v.unit)) throw new Error("আইটেমের নাম দাও");
  if (v.unit === "none") {
    if (v.quantity !== null) throw new Error("পরিমাণ দাও");
  } else if (!(typeof v.quantity === "number" && v.quantity > 0 && v.quantity <= 1_000_000)) {
    throw new Error("পরিমাণ দাও — কয় কেজি / কয়টা?");
  }
  if (typeof v.amount !== "number" || Number.isNaN(v.amount) || v.amount < 0 || v.amount > 100_000_000) {
    throw new Error("দামটা দাও (না জানলে 0)");
  }
  if (v.expenseType !== "general" && v.expenseType !== "regular") throw new Error("আইটেমের নাম দাও");
  if (v.expenseMonth !== null && !MONTH_RE.test(v.expenseMonth)) throw new Error("আইটেমের নাম দাও");
  return { name, quantity: v.unit === "none" ? null : v.quantity, unit: v.unit, amount: v.amount, expenseType: v.expenseType, expenseMonth: v.expenseMonth };
}

function findItem(id: number): { listId: number; item: ItemDoc } {
  const state = currentState();
  for (const l of state.lists) {
    const item = l.items.find((i) => i.id === id);
    if (item) return { listId: l.id, item };
  }
  throw new Error("আইটেমটা পাওয়া যায়নি");
}

const monthKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;

function touchList(data: LocalData, listId: number): void {
  const l = data.lists[String(listId)];
  if (l) l.updatedAt = Date.now();
}

export const api = {
  // Wiring used by main.tsx (kept on the api object so main.tsx and
  // App.tsx use one handle; the standalone exports still exist too).
  bindQueryClient,
  bindUser,
  syncNow,

  async getState(_args: Record<string, never>): Promise<State> {
    if (cache) return cache;
    if (!local) local = loadLocal(uid);
    // Signed in: try Firebase first so the first paint has the synced
    // data; on any failure (offline, timeout) fall back to the local copy.
    const h = getFirebase();
    if (h && uid) {
      try {
        const snap = await withTimeout(h.db.get(h.db.ref(h.database, `users/${uid}`)), 4000);
        const remote = (snap.val() as RawUser | null) ?? {};
        mergeRemoteIntoLocal(remote);
        saveLocal(uid, local);
      } catch {
        // Offline: the local copy below is the answer.
      }
    }
    cache = buildStateFromLocal(local);
    if (pendingSync) void maybeSync();
    return cache;
  },

  async createList(args: { name: string }): Promise<{ id: number }> {
    const name = checkName(args.name, "list");
    const id = nextLocalId();
    const now = Date.now();
    applyLocal((d) => {
      d.lists[String(id)] = { name, kind: "list", createdAt: now, updatedAt: now, trashedAt: null, items: {} };
    });
    return { id };
  },

  async renameList(args: { id: number; name: string }): Promise<{ ok: true }> {
    const name = checkName(args.name, "list");
    applyLocal((d) => {
      const l = d.lists[String(args.id)];
      if (!l) throw new Error("লিস্টটা পাওয়া যায়নি");
      l.name = name;
      touchList(d, args.id);
    });
    return { ok: true };
  },

  async trashList(args: { id: number }): Promise<{ ok: true }> {
    applyLocal((d) => {
      const l = d.lists[String(args.id)];
      if (!l) throw new Error("লিস্টটা পাওয়া যায়নি");
      l.trashedAt = Date.now();
      touchList(d, args.id);
    });
    return { ok: true };
  },

  async restoreList(args: { id: number }): Promise<{ ok: true }> {
    applyLocal((d) => {
      const l = d.lists[String(args.id)];
      if (!l) throw new Error("লিস্টটা পাওয়া যায়নি");
      l.trashedAt = null;
      touchList(d, args.id);
    });
    return { ok: true };
  },

  async deleteList(args: { id: number }): Promise<{ ok: true }> {
    const state = currentState();
    const list = state.lists.find((l) => l.id === args.id);
    if (!list) throw new Error("লিস্টটা পাওয়া যায়নি");
    if (!list.trashedAt) throw new Error("ট্র্যাশে থাকা লিস্টই শুধু স্থায়ীভাবে মোছা যায়");
    applyLocal((d) => {
      delete d.lists[String(args.id)];
      if (!d.deletedLists.includes(args.id)) d.deletedLists.push(args.id);
    });
    return { ok: true };
  },

  async restoreLists(args: { ids: number[] }): Promise<{ ok: true }> {
    const now = Date.now();
    applyLocal((d) => {
      for (const id of args.ids) {
        const l = d.lists[String(id)];
        if (!l) continue;
        l.trashedAt = null;
        l.updatedAt = now;
      }
    });
    return { ok: true };
  },

  async deleteTrashedLists(args: { ids: number[] }): Promise<{ ok: true }> {
    const state = currentState();
    for (const id of args.ids) {
      const list = state.lists.find((l) => l.id === id);
      if (!list || !list.trashedAt) throw new Error("ট্র্যাশে থাকা লিস্টই শুধু স্থায়ীভাবে মোছা যায়");
    }
    applyLocal((d) => {
      for (const id of args.ids) {
        delete d.lists[String(id)];
        if (!d.deletedLists.includes(id)) d.deletedLists.push(id);
      }
    });
    return { ok: true };
  },

  async addItem(args: {
    listId: number;
    expenseMonth: string | null;
    name: string;
    quantity: number | null;
    unit: Unit;
    amount: number;
    expenseType: ExpenseType;
  }): Promise<{ id: number }> {
    const v = checkItem(args);
    const id = nextLocalId();
    applyLocal((d) => {
      const l = d.lists[String(args.listId)];
      if (!l) throw new Error("লিস্টটা পাওয়া যায়নি");
      l.items = l.items ?? {};
      l.items[String(id)] = { ...v, checked: false, createdAt: Date.now() };
      touchList(d, args.listId);
    });
    return { id };
  },

  // মাসিক লিস্টে আগের মাসের রেগুলার খরচগুলো এই মাসে আনা — প্রতিটা নামের
  // সবচেয়ে নতুন আগের রেকর্ডটাই আসে (জেনারেল কখনো আসে না)।
  async bringRegularItems(args: { listId: number; month: string }): Promise<{ added: number }> {
    const state = currentState();
    const list = state.lists.find((l) => l.id === args.listId);
    if (!list) throw new Error("লিস্টটা পাওয়া যায়নি");
    const target = args.month;
    const already = new Set(
      list.items
        .filter((i) => i.expenseType === "regular" && (i.expenseMonth ?? monthKey(new Date(i.createdAt))) === target)
        .map((i) => i.name.trim().toLowerCase()),
    );
    const latest = new Map<string, ItemDoc>();
    for (const i of list.items) {
      if (i.expenseType !== "regular") continue;
      const m = i.expenseMonth ?? monthKey(new Date(i.createdAt));
      if (m >= target) continue;
      const key = i.name.trim().toLowerCase();
      const prev = latest.get(key);
      if (!prev || Date.parse(i.createdAt) > Date.parse(prev.createdAt)) latest.set(key, i);
    }
    const toAdd = [...latest.entries()].filter(([key]) => !already.has(key)).map(([, i]) => i);
    if (toAdd.length === 0) return { added: 0 };
    applyLocal((d) => {
      const l = d.lists[String(args.listId)];
      if (!l) throw new Error("লিস্টটা পাওয়া যায়নি");
      l.items = l.items ?? {};
      for (const i of toAdd) {
        const id = nextLocalId();
        l.items[String(id)] = {
          name: i.name,
          quantity: i.quantity,
          unit: i.unit,
          amount: i.amount,
          expenseType: "regular" as const,
          expenseMonth: target,
          checked: false,
          createdAt: Date.now(),
        };
      }
      touchList(d, args.listId);
    });
    return { added: toAdd.length };
  },

  async updateItem(args: {
    id: number;
    name: string;
    quantity: number | null;
    unit: Unit;
    amount: number;
    expenseType: ExpenseType;
  }): Promise<{ ok: true }> {
    const v = checkItem({ ...args, expenseMonth: null });
    const { listId, item } = findItem(args.id);
    applyLocal((d) => {
      const l = d.lists[String(listId)];
      const it = l?.items?.[String(args.id)];
      if (!it) throw new Error("আইটেমটা পাওয়া যায়নি");
      it.name = v.name;
      it.quantity = v.quantity;
      it.unit = v.unit;
      it.amount = v.amount;
      it.expenseType = v.expenseType;
      it.expenseMonth = item.expenseMonth;
      touchList(d, listId);
    });
    return { ok: true };
  },

  async toggleItem(args: { id: number; checked: boolean }): Promise<{ ok: true }> {
    const { listId } = findItem(args.id);
    applyLocal((d) => {
      const it = d.lists[String(listId)]?.items?.[String(args.id)];
      if (!it) throw new Error("আইটেমটা পাওয়া যায়নি");
      it.checked = args.checked;
      touchList(d, listId);
    });
    return { ok: true };
  },

  async deleteItem(args: { id: number }): Promise<{ ok: true }> {
    const { listId } = findItem(args.id);
    applyLocal((d) => {
      const l = d.lists[String(listId)];
      if (!l?.items?.[String(args.id)]) throw new Error("আইটেমটা পাওয়া যায়নি");
      delete l.items[String(args.id)];
      if (!d.deletedItems.some((x) => x.listId === listId && x.itemId === args.id)) {
        d.deletedItems.push({ listId, itemId: args.id });
      }
      touchList(d, listId);
    });
    return { ok: true };
  },

  // ---- settings (synced under the user's profile when online) ----
  async loadSettings(): Promise<{ lang?: string; density?: string; currency?: string; decimals?: number } | null> {
    if (!local) local = loadLocal(uid);
    const h = getFirebase();
    if (h && uid) {
      try {
        const snap = await withTimeout(h.db.get(h.db.ref(h.database, `users/${uid}/settings`)), 4000);
        if (snap.exists()) return snap.val() as { lang?: string; density?: string; currency?: string; decimals?: number };
      } catch {
        // Offline: the local copy below is the answer.
      }
    }
    return local.settings ?? null;
  },

  async saveSettings(patch: { lang?: string; density?: string; currency?: string; decimals?: number }): Promise<void> {
    applyLocal((d) => {
      d.settings = { ...d.settings, ...patch };
    });
  },
};
