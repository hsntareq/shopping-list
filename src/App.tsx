import { useEffect, useMemo, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
ArrowDownWideNarrow, ArrowLeft, ArrowUpNarrowWide, Check, ChevronDown, ChevronLeft, ChevronRight, CloudUpload, Filter, ListPlus, LogOut, Pencil, Plus,
CalendarDays, CalendarRange, CircleDot, Coins, Repeat, RotateCcw, Search, Settings, ShoppingBasket, Trash2, X,
} from "lucide-react";
import { api, type ApiResponse } from "./api";
import { FIREBASE_PROJECT_ID, signInWithGoogle, signOutUser, useAuthUser } from "./firebase";
import { COPY, errText, type Copy, type Density, type Lang } from "./i18n";
type State = ApiResponse<typeof api, "getState">;
type List = State["lists"][number];
type Item = List["items"][number];
type Unit = Item["unit"];
type ExpenseType = Item["expenseType"];

// শুধু আসল এককগুলোই — একক না বাছলে শুধু টাকাটাই হিসাব হয়।
const UNITS: Unit[] = ["kg", "g", "pcs", "liter", "packet", "dozen"];
// রেগুলার = রিপিট হওয়া খরচ;
// জেনারেল = রেগুলার খরচের অপশন নেই, এই খরচটা রিপিট হবে না।
const unitShort = (u: Unit, t: Copy) => (u === "none" ? "" : t.units[u]);
const lineTotal = (i: Pick<Item, "quantity" | "unit" | "amount">) =>
  i.unit === "none" ? i.amount : (i.quantity ?? 0) * i.amount;

// মাসিক খরচের লিস্টে প্রতিটি খরচ একটা নির্দিষ্ট মাসের ("YYYY-MM") —
// তাই কোন মাসে কত খরচ হলো তার হিসাব মাসে মাসে আলাদা থাকে, আর এক
// মাসের টাকা বদলালে অন্য মাসের হিসাব বদলায় না।
const monthKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
const currentMonth = () => monthKey(new Date());
const monthNumber = (value: string) => {
  const [year = 0, month = 1] = value.split("-").map(Number);
  return year * 12 + month - 1;
};
const shiftMonth = (value: string, by: number) => {
  const n = monthNumber(value) + by;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
};
const monthLabel = (value: string, t: Copy) =>
  new Date(`${value}-01T00:00:00`).toLocaleDateString(t.locale, { month: "long", year: "numeric" });
const itemMonth = (i: Item) => i.expenseMonth ?? monthKey(new Date(i.createdAt));
const monthItems = (list: List, value: string) =>
  list.kind === "monthly" ? list.items.filter((i) => itemMonth(i) === value) : list.items;
const regularKey = (i: Item) => i.name.trim().toLowerCase();
/** আগের মাসগুলোর কয়টা রেগুলার খরচ এই মাসে এখনো আসেনি (জেনারেল কখনো
 *  আসে না)। সার্ভারও একই নিয়মে আনে। */
function regularToBring(list: List, value: string) {
  const alreadyThere = new Set(
    list.items.filter((i) => i.expenseType === "regular" && itemMonth(i) === value).map(regularKey),
  );
  const due = new Set(
    list.items
      .filter((i) => i.expenseType === "regular" && itemMonth(i) < value)
      .map(regularKey),
  );
  return [...due].filter((key) => !alreadyThere.has(key)).length;
}

// Settings → currency symbol and how many digits show after the decimal
// point. Every amount and total in the app goes through money(), so the
// choice applies everywhere, in both designs and both languages.
const CURRENCIES = ["৳", "$", "€", "£", "₹"] as const;
type Currency = (typeof CURRENCIES)[number];
const DECIMAL_OPTIONS = [0, 1, 2, 3] as const;
type DecimalPlaces = (typeof DECIMAL_OPTIONS)[number];
type MoneySettings = { currency: Currency; decimals: DecimalPlaces };
const money = (n: number, { currency, decimals }: MoneySettings) =>
  currency + n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

// The search filter holds just two filters for now: regular items and
// monthly (fixed) items. Regular items are the everyday items the app
// already knows (in either language, so an item added in Bengali still
// matches in English), plus anything marked a regular expense; monthly
// items are everything in a monthly-expense list, plus the fixed
// expenses the app knows by name.
type ItemFilter = "regular" | "monthly";
const REGULAR_NAMES = [...COPY.bn.commonItems, ...COPY.en.commonItems].map((i) => i.name.toLowerCase());
const MONTHLY_NAMES = [...COPY.bn.monthlyCommon, ...COPY.en.monthlyCommon].map((i) => i.name.toLowerCase());
function matchesItemFilter(item: Item, kind: List["kind"], filter: ItemFilter) {
  const name = item.name.toLowerCase();
  if (filter === "monthly") {
    return kind === "monthly" || MONTHLY_NAMES.some((n) => name.includes(n));
  }
  return item.expenseType === "regular" || (kind !== "monthly" && REGULAR_NAMES.some((n) => name.includes(n)));
}

const LANG_KEY = "shopping-list-language";
const DENSITY_KEY = "shopping-list-density";
const CURRENCY_KEY = "shopping-list-currency";
const DECIMALS_KEY = "shopping-list-decimal-places";

export function App() {
  // আসল Google লগইন — লগইন মানেই Firebase-এ সাইন-ইন করা ইউজার আছে।
  // Firebase-এ পৌঁছানো না গেলে (অফলাইন) অ্যাপ লোকালি চলে — লগইন ছাড়াই।
  const { user, loading: authLoading, firebaseAvailable } = useAuthUser();
  const loggedIn = !!user;
  const [localMode, setLocalMode] = useState<boolean>(() => {
    try { return localStorage.getItem("shopping-list:local-mode") === "1"; } catch { return false; }
  });
  const enterLocalMode = () => {
    try { localStorage.setItem("shopping-list:local-mode", "1"); } catch { /* ignore */ }
    setLocalMode(true);
  };
  const [openId, setOpenId] = useState<number | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showTrash, setShowTrash] = useState(false);
  const [lang, setLangState] = useState<Lang>(() => (localStorage.getItem(LANG_KEY) === "en" ? "en" : "bn"));
  const [density, setDensityState] = useState<Density>(() => (localStorage.getItem(DENSITY_KEY) === "compact" ? "compact" : "normal"));
  const [currency, setCurrencyState] = useState<Currency>(() =>
    CURRENCIES.find((c) => c === localStorage.getItem(CURRENCY_KEY)) ?? "৳");
  const [decimals, setDecimalsState] = useState<DecimalPlaces>(() =>
    DECIMAL_OPTIONS.find((d) => String(d) === localStorage.getItem(DECIMALS_KEY)) ?? 0);
  const t = COPY[lang];
  const inApp = loggedIn || localMode || !firebaseAvailable;
  const offlineNote = !firebaseAvailable ? t.localOnlyNote : !loggedIn ? t.localModeNote : "";
  const moneySettings: MoneySettings = { currency, decimals };
  const setLang = (l: Lang) => { localStorage.setItem(LANG_KEY, l); setLangState(l); api.saveSettings({ lang: l }).catch(() => {}); };
  const setDensity = (d: Density) => { localStorage.setItem(DENSITY_KEY, d); setDensityState(d); api.saveSettings({ density: d }).catch(() => {}); };
  const setCurrency = (c: Currency) => { localStorage.setItem(CURRENCY_KEY, c); setCurrencyState(c); api.saveSettings({ currency: c }).catch(() => {}); };
  const setDecimals = (d: DecimalPlaces) => { localStorage.setItem(DECIMALS_KEY, String(d)); setDecimalsState(d); api.saveSettings({ decimals: d }).catch(() => {}); };
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  // সাইন-ইন করলেই Firebase-এর সেটিংস (ভাষা/ডিজাইন/কারেন্সি/দশমিক) টেনে
  // নেওয়া হয় — অন্য ডিভাইসে বদলানো সেটিংস এখানেও চলে আসে। Firebase-এ
  // কিছু না থাকলে এই ডিভাইসের সেটিংসটাই ওখানে সেভ হয়।
  const settingsSyncedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!user) { settingsSyncedFor.current = null; return; }
    if (settingsSyncedFor.current === user.uid) return;
    settingsSyncedFor.current = user.uid;
    api.loadSettings().then((remote) => {
      if (!remote) {
        api.saveSettings({ lang, density, currency, decimals }).catch(() => {});
        return;
      }
      if (remote.lang === "en" || remote.lang === "bn") setLang(remote.lang);
      if (remote.density === "compact" || remote.density === "normal") setDensity(remote.density);
      if (typeof remote.currency === "string" && (CURRENCIES as readonly string[]).includes(remote.currency)) setCurrency(remote.currency as Currency);
      if (typeof remote.decimals === "number" && (DECIMAL_OPTIONS as readonly number[]).includes(remote.decimals)) setDecimals(remote.decimals as DecimalPlaces);
    }).catch(() => {});
    // এক ইউজারে একবারই — lang/density এখানে ডিপেন্ডেন্সি না।
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);
  const queryClient = useQueryClient();
  const state = useQuery({
    queryKey: ["state"],
    queryFn: () => api.getState({}),
    enabled: inApp,
    refetchInterval: 5000, // অটো সিঙ্ক: অন্য ডিভাইসের পরিবর্তন নিজে থেকে আসে
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["state"] });

  if (authLoading) {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <main className="mx-auto w-full max-w-2xl px-4">
          <p className="py-16 text-center text-[var(--dim)]">{t.loading}</p>
        </main>
      </div>
    );
  }
  if (!inApp) {
    return <Login t={t} density={density} firebaseAvailable={firebaseAvailable} onLocal={enterLocalMode} />;
  }

  const allLists = state.data?.lists ?? [];
  // ট্র্যাশে যাওয়া লিস্ট মেইন পেজে, হিসাবে বা সাজেশনে কোথাও থাকে না —
  // শুধু ট্র্যাশ পেজেই দেখা যায়, সব আইটেমসহ যেমন ছিল তেমনই।
  const lists = allLists.filter((l) => !l.trashedAt);
  const trashed = allLists
    .filter((l) => l.trashedAt)
    .sort((a, b) => Date.parse(b.trashedAt ?? "") - Date.parse(a.trashedAt ?? ""));
  const open = lists.find((l) => l.id === openId) ?? null;
  // আগে লেখা সব আইটেমের নাম (শেষে লেখাটা আগে) — নতুন আইটেম লিখতে
  // গেলেই মিলে যাওয়াগুলো সাজেশন হিসেবে আসে।
  const previousNames = [...new Map(
    lists.flatMap((l) => l.items)
      .sort((a, b) => b.id - a.id)
      .map((i) => [i.name.trim().toLowerCase(), i.name.trim()] as const),
  ).values()];

  return (
    <div className={`min-h-screen bg-[var(--bg)] text-[var(--text)] ${density === "compact" ? "density-compact" : ""}`}>
      <main className="mx-auto w-full max-w-2xl px-4">
        {state.isPending ? (
          <p className="py-16 text-center text-[var(--dim)]">{t.loading}</p>
        ) : state.error ? (
          <div className="py-16 text-center">
            <p className="text-[var(--dim)]">{t.loadError}</p>
            <button type="button" onClick={() => state.refetch()} className="mt-4 rounded-full bg-[var(--accent)] px-5 py-2 font-semibold text-[var(--on-accent)]">
              {t.retry}
            </button>
          </div>
        ) : showSettings ? (
          <SettingsScreen
            t={t} lang={lang} setLang={setLang} density={density} setDensity={setDensity}
            currency={currency} setCurrency={setCurrency} decimals={decimals} setDecimals={setDecimals}
            user={user}
            offlineNote={offlineNote}
            onLogin={() => signInWithGoogle()}
            onBack={() => setShowSettings(false)}
            onLogout={() => {
              setShowSettings(false);
              setOpenId(null);
              signOutUser();
            }}
          />
        ) : showTrash ? (
          <TrashScreen
            t={t} lang={lang} moneySettings={moneySettings}
            lists={trashed}
            onBack={() => setShowTrash(false)}
            invalidate={invalidate}
          />
        ) : open ? (
          <ListDetail t={t} lang={lang} moneySettings={moneySettings} list={open} previousNames={previousNames} onBack={() => setOpenId(null)} invalidate={invalidate} />
        ) : (
          <Home
            t={t} lang={lang} moneySettings={moneySettings}
            lists={lists}
            syncedAt={state.dataUpdatedAt}
            offlineNote={offlineNote}
            onOpen={setOpenId}
            onSettings={() => setShowSettings(true)}
            trashCount={trashed.length}
            onTrash={() => setShowTrash(true)}
            invalidate={invalidate}
          />
        )}
      </main>
    </div>
  );
}

function Login({ t, density, firebaseAvailable, onLocal }: { t: Copy; density: Density; firebaseAvailable: boolean; onLocal: () => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const signIn = async () => {
    setError("");
    setBusy(true);
    try {
      await signInWithGoogle();
    } catch {
      setError(t.signInFailed);
      setBusy(false);
    }
  };
  return (
    <div className={`min-h-screen bg-[var(--bg)] text-[var(--text)] ${density === "compact" ? "density-compact" : ""}`}>
      <main className="mx-auto flex min-h-[85vh] w-full max-w-md flex-col justify-center px-5 py-10">
        <div className="mb-6 flex h-16 w-16 items-center justify-center rounded-3xl bg-[var(--accent)] text-[var(--on-accent)]">
          <ShoppingBasket size={32} />
        </div>
        <h1 className="text-3xl font-bold leading-tight">{t.loginTitle1}<br />{t.loginTitle2}</h1>
        <p className="mt-3 text-[var(--dim)]">
          {t.loginIntro}
        </p>

        <button
          type="button"
          onClick={signIn}
          disabled={busy || !firebaseAvailable}
          className="mt-8 flex w-full items-center justify-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-5 py-3.5 text-lg font-semibold shadow-sm disabled:opacity-60"
        >
          <GoogleG /> {busy ? t.signingIn : t.googleLogin}
        </button>
        {error && <p role="alert" className="mt-3 text-center text-sm font-semibold text-red-600 dark:text-red-400">{error}</p>}
        <p className="mt-5 text-center text-sm text-[var(--dim)]">
          {t.signInNote}
        </p>
        <button
          type="button"
          onClick={onLocal}
          className="mt-3 flex w-full items-center justify-center gap-3 rounded-2xl px-5 py-3.5 text-lg font-semibold text-[var(--accent)]"
        >
          {t.continueLocal}
        </button>
        <p className="mt-2 text-center text-sm text-[var(--dim)]">
          {firebaseAvailable ? t.continueLocalNote : t.offlineLoginNote}
        </p>
      </main>
    </div>
  );
}

function GoogleG() {
  return (
    <svg width="22" height="22" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 18.9 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z" />
    </svg>
  );
}

type SortState = { key: "date" | "price"; direction: "asc" | "desc" } | null;

/** Search filter: just a filter icon beside the search field. Clicking it
 *  opens the two filters there are for now — regular items and monthly
 *  (fixed) items — with no categories or item names written out, and the
 *  sort options inside the same dropdown: by date and by price. Clicking
 *  the chosen filter again turns it off; a sort puts the newest / highest
 *  first, and clicking it again reverses the order. */
function SearchFilter({ t, value, onChange, sort, onSortChange }: {
  t: Copy; value: ItemFilter | null; onChange: (f: ItemFilter | null) => void;
  sort: SortState; onSortChange: (s: SortState) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const options = [
    { filter: "regular" as const, label: t.regularItems, Icon: ShoppingBasket },
    { filter: "monthly" as const, label: t.monthlyItems, Icon: CalendarRange },
  ];
  const sortOptions = [
    { key: "date" as const, label: t.sortByDate, Icon: CalendarDays },
    { key: "price" as const, label: t.sortByPrice, Icon: Coins },
  ];
  const toggleSort = (key: "date" | "price") => {
    onSortChange(sort?.key === key
      ? { key, direction: sort.direction === "desc" ? "asc" : "desc" }
      : { key, direction: "desc" });
    setOpen(false);
  };
  return (
    <div ref={box} className="relative shrink-0">
      <button
        type="button"
        aria-label={t.filter}
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`relative flex h-full items-center justify-center gap-1.5 rounded-r-2xl border-l border-[var(--border)] ${sort ? "w-24" : "w-12"} ${value || sort ? "bg-[var(--mint)] text-[var(--accent)]" : "text-[var(--dim)]"}`}
      >
        <Filter size={20} />
        {sort && (
          <span aria-hidden="true" title={`${t.sort}: ${sort.key === "date" ? t.sortByDate : t.sortByPrice}`} className="flex items-center gap-0.5">
            {sort.key === "date" ? <CalendarDays size={16} /> : <Coins size={16} />}
            {sort.direction === "desc" ? <ArrowDownWideNarrow size={19} /> : <ArrowUpNarrowWide size={19} />}
          </span>
        )}
        {value && <span aria-hidden="true" className="absolute right-2 top-2 h-2 w-2 rounded-full bg-[var(--accent)]" />}
      </button>
      {open && (
        <div
          aria-label={t.filter}
          className="absolute right-0 top-full z-30 mt-2 w-56 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] py-1.5 text-[var(--text)] shadow-xl"
        >
          {options.map(({ filter, label, Icon }) => (
            <button
              key={filter}
              type="button"
              aria-pressed={value === filter}
              onClick={() => { onChange(value === filter ? null : filter); setOpen(false); }}
              className={`flex w-full items-center gap-3 px-4 py-2.5 text-left font-semibold ${value === filter ? "bg-[var(--mint)] text-[var(--accent)]" : ""}`}
            >
              <Icon size={18} className="shrink-0" />
              <span className="min-w-0 flex-1">{label}</span>
              {value === filter && <Check size={17} className="shrink-0" />}
            </button>
          ))}
          <div className="my-1.5 border-t border-[var(--border)]" />
          <p className="flex items-center gap-2 px-4 pb-1 pt-1.5 text-sm font-semibold text-[var(--dim)]"><ArrowDownWideNarrow size={16} /> {t.sort}</p>
          {sortOptions.map(({ key, label, Icon }) => (
            <button
              key={key}
              type="button"
              aria-pressed={sort?.key === key}
              onClick={() => toggleSort(key)}
              className={`flex w-full items-center gap-3 px-4 py-2.5 text-left font-semibold ${sort?.key === key ? "bg-[var(--mint)] text-[var(--accent)]" : ""}`}
            >
              <Icon size={18} className="shrink-0" />
              <span className="min-w-0 flex-1">{label}</span>
              {sort?.key === key && (sort.direction === "desc" ? <ArrowDownWideNarrow size={18} className="shrink-0" /> : <ArrowUpNarrowWide size={18} className="shrink-0" />)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Home({ t, lang, moneySettings, lists, syncedAt, offlineNote, onOpen, onSettings, trashCount, onTrash, invalidate }: {
  t: Copy; lang: Lang; moneySettings: MoneySettings; lists: List[]; syncedAt: number; offlineNote: string; onOpen: (id: number) => void; onSettings: () => void; trashCount: number; onTrash: () => void; invalidate: () => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ItemFilter | null>(null);
  const [listSort, setListSort] = useState<SortState>(null);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const suggestionBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showSuggestions) return;
    const close = (e: PointerEvent) => {
      if (!suggestionBox.current?.contains(e.target as Node)) setShowSuggestions(false);
    };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setShowSuggestions(false); };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [showSuggestions]);
  const create = useMutation({
    mutationFn: (n: string) => api.createList({ name: n }),
    onSuccess: ({ id }) => { setName(""); setError(""); invalidate(); onOpen(id); },
    onError: (e) => setError(errText(e, t, lang)),
  });
  // বামে স্লাইড করলে লিস্ট ট্র্যাশে যায়, মুছে যায় না। ভুল করে স্লাইড হয়ে
  // গেলে নিচের বারটা থেকেই সাথে সাথে ফিরিয়ে আনা যায়।
  const [justTrashed, setJustTrashed] = useState<{ id: number; name: string } | null>(null);
  useEffect(() => {
    if (!justTrashed) return;
    const timer = window.setTimeout(() => setJustTrashed(null), 8000);
    return () => window.clearTimeout(timer);
  }, [justTrashed]);
  const trash = useMutation({
    mutationFn: (l: List) => api.trashList({ id: l.id }),
    onSuccess: (_result, l) => { setJustTrashed({ id: l.id, name: l.name }); invalidate(); },
    onError: (e) => setError(errText(e, t, lang)),
  });
  const undoTrash = useMutation({
    mutationFn: (id: number) => api.restoreList({ id }),
    onSuccess: () => { setJustTrashed(null); invalidate(); },
    onError: (e) => setError(errText(e, t, lang)),
  });
  const q = search.trim().toLowerCase();
  const thisMonth = currentMonth();
  // সার্চ সব লিস্টের নাম আর ভিতরের আইটেমে চলে। ফিল্টার আপাতত দুটোই:
  // রেগুলার আইটেম আর মাসিক আইটেম; ফিল্টার চালু থাকলে শুধু সেই আইটেম
  // আছে এমন লিস্টগুলোই আসে, আইটেমগুলোসহ।
  const matchedLists = lists.flatMap((l) => {
    const byQuery = q ? l.items.filter((i) => i.name.toLowerCase().includes(q)) : [];
    const filtered = filter ? l.items.filter((i) => matchesItemFilter(i, l.kind, filter)) : [];
    const nameMatch = !q || l.name.toLowerCase().includes(q);
    if (filter && filtered.length === 0) return [];
    if (q && !filter && !nameMatch && byQuery.length === 0) return [];
    // সার্চ আর ফিল্টার একসাথে: লিস্টের নাম মিললে তার ফিল্টার করা সব
    // আইটেম, নইলে যেগুলো সার্চেও মেলে শুধু সেগুলো।
    const matched = filter
      ? q && !nameMatch
        ? filtered.filter((i) => i.name.toLowerCase().includes(q))
        : filtered
      : byQuery;
    if (q && filter && matched.length === 0) return [];
    return [{ list: l, matched }];
  });
  // সর্ট: তারিখ অনুযায়ী (শেষ বদলানোর তারিখ) বা দাম অনুযায়ী (লিস্টের মোট)।
  const shown = listSort
    ? [...matchedLists].sort((a, b) => {
        const totalOf = (l: List) => monthItems(l, thisMonth).reduce((sum, i) => sum + lineTotal(i), 0);
        const diff = listSort.key === "date"
          ? Date.parse(a.list.updatedAt) - Date.parse(b.list.updatedAt) || a.list.id - b.list.id
          : totalOf(a.list) - totalOf(b.list) || a.list.id - b.list.id;
        return listSort.direction === "asc" ? diff : -diff;
      })
    : matchedLists;
  // মাসিক লিস্টের ক্ষেত্রে শুধু এই মাসের খরচটাই এখানে ধরা হয়।
  const grand = lists.reduce((s, l) => s + monthItems(l, thisMonth).reduce((a, i) => a + lineTotal(i), 0), 0);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setError(t.listNameRequired); return; }
    create.mutate(name.trim());
  };

  return (
    <div className="pb-10">
      <header className="flex items-start justify-between gap-3 pt-5">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold">{t.myLists}</h1>
          {lists.length > 0 && (
            <p className="num mt-1 text-[var(--dim)]">{t.listsCount(lists.length)} · {t.allTogether} <span className="font-bold text-[var(--amber)]">{money(grand, moneySettings)}</span></p>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end">
          <div className="flex gap-2">
            <button
              type="button"
              aria-label={trashCount > 0 ? t.trashCount(trashCount) : t.trash}
              title={t.trash}
              onClick={onTrash}
              className="relative flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)]"
            >
              <Trash2 size={20} />
              {trashCount > 0 && (
                <span aria-hidden="true" className="num absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-xs font-bold text-white">
                  {trashCount}
                </span>
              )}
            </button>
            <button type="button" aria-label={t.settings} onClick={onSettings} className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)]">
              <Settings size={20} />
            </button>
          </div>
          <p className="mt-1.5 flex items-center justify-end gap-1 text-right text-xs text-[var(--dim)]">
            <CloudUpload size={13} /> {t.autoSync}
            {syncedAt ? ` · ${new Date(syncedAt).toLocaleTimeString(t.locale, { hour: "numeric", minute: "2-digit" })}` : ""}
          </p>
          {offlineNote && (
            <p className="mt-1.5 text-right text-xs font-semibold text-[var(--amber)]">{offlineNote}</p>
          )}
        </div>
      </header>

      <form onSubmit={submit} className="mt-5">
        <label htmlFor="new-list" className="font-semibold">{t.newList}</label>
        <div ref={suggestionBox} className="relative mt-2">
          <div className="flex overflow-hidden rounded-xl border border-[#b9dcbf] focus-within:border-[var(--accent)] focus-within:ring-4 focus-within:ring-[var(--mint)] dark:border-[#2f5440]">
            <div className="relative min-w-0 flex-1">
              <input
                id="new-list"
                name="name"
                value={name}
                onChange={(e) => { setName(e.target.value); setError(""); }}
                placeholder={t.newListPlaceholder}
                className="w-full bg-[#d9efdd] py-3 pl-4 pr-11 text-base text-[var(--text)] outline-none placeholder:text-[#435c4c] dark:bg-[#1e3a28] dark:placeholder:text-[#a9c4b2]"
              />
              <button
                type="button"
                aria-label={t.nameSuggestions}
                aria-expanded={showSuggestions}
                aria-haspopup="listbox"
                onClick={() => setShowSuggestions((v) => !v)}
                className="absolute right-1 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--dim)]"
              >
                <ChevronDown size={20} className={`transition-transform ${showSuggestions ? "rotate-180" : ""}`} />
              </button>
            </div>
            <button
              type="submit"
              aria-label={t.newList}
              title={t.newList}
              disabled={create.isPending}
              className="flex w-[52px] shrink-0 items-center justify-center bg-[var(--accent)] text-[var(--on-accent)] disabled:opacity-60"
            >
              <ListPlus size={23} />
            </button>
          </div>
          {showSuggestions && (
            <ul
              role="listbox"
              aria-label={t.nameSuggestions}
              className="absolute inset-x-0 top-full z-20 mt-2 max-h-80 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] py-1.5 text-[var(--text)] shadow-xl"
            >
              {t.suggestions.filter((s) => !lists.some((l) => l.name === s)).length === 0 ? (
                <li className="px-4 py-2.5 text-sm text-[var(--dim)]">{t.suggestionsDone}</li>
              ) : (
                t.suggestions.filter((s) => !lists.some((l) => l.name === s)).map((s) => (
                  <li key={s} role="option" aria-selected={name === s}>
                    <button
                      type="button"
                      onClick={() => { setName(s); setError(""); setShowSuggestions(false); }}
                      className="flex w-full items-center justify-between px-4 py-2.5 text-left font-semibold"
                    >
                      {s}
                      {name === s && <Check size={17} className="text-[var(--accent)]" />}
                    </button>
                  </li>
                ))
              )}
            </ul>
          )}
        </div>
        {error && <p role="alert" className="mt-2 text-sm font-semibold text-red-600 dark:text-red-400">{error}</p>}
      </form>

      {lists.length > 0 && (
        <>
        <div className="mt-5 flex rounded-2xl border border-[var(--border)] bg-[var(--surface)] focus-within:border-[var(--accent)]">
          <div className="relative min-w-0 flex-1">
          <Search size={18} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[var(--dim)]" />
          <input
            aria-label={t.searchListsItems}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t.searchListsItemsPlaceholder}
            className="w-full bg-transparent py-3 pl-11 pr-10 outline-none"
            />
            {search && (
              <button type="button" aria-label={t.clearSearch} onClick={() => setSearch("")} className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center text-[var(--dim)]">
                <X size={18} />
              </button>
            )}
          </div>
          <SearchFilter t={t} value={filter} onChange={setFilter} sort={listSort} onSortChange={setListSort} />
        </div>
        </>
      )}

      {lists.length === 0 && !q && !filter ? (
        <div className="mt-10 text-center">
          <ShoppingBasket size={44} className="mx-auto text-[var(--dim)]" />
          <p className="mt-3 font-semibold">{t.noLists}</p>
          <p className="mt-1 text-sm text-[var(--dim)]">{t.noListsHint}</p>
        </div>
      ) : shown.length === 0 ? (
        <p className="mt-10 text-center text-[var(--dim)]">{q ? t.noSearchResult(search.trim()) : t.noFilterResult}</p>
      ) : (
        <ul className="mt-5 space-y-3">
          {shown.map(({ list: l, matched }) => {
            const shownItems = monthItems(l, thisMonth);
            const total = shownItems.reduce((a, i) => a + lineTotal(i), 0);
            const done = shownItems.filter((i) => i.checked).length;
            return (
              <li key={l.id}>
                <SwipeToTrash t={t} label={l.name} onTrash={() => trash.mutate(l)}>
                <button type="button" onClick={() => onOpen(l.id)} className="block w-full rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5 text-left shadow-sm">
                  <span className="flex items-start justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block truncate text-lg font-bold">{l.name}</span>
                      {l.kind === "monthly" && (
                        <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-[var(--mint)] px-2 py-0.5 text-xs font-bold text-[var(--accent)]">
                          <CalendarRange size={12} /> {t.monthlyExpenseList} · {monthLabel(thisMonth, t)}
                        </span>
                      )}
                      <span className="mt-0.5 block text-sm text-[var(--dim)]">
                        {shownItems.length === 0 ? t.noItems : `${t.itemsCount(shownItems.length)}${done ? ` · ${t.boughtCount(done)}` : ""}`}
                        {" · "}{new Date(l.updatedAt).toLocaleDateString(t.locale, { day: "numeric", month: "long" })}
                      </span>
                    </span>
                    <span className="num shrink-0 text-xl font-bold text-[var(--amber)]">{money(total, moneySettings)}</span>
                  </span>
                  {matched.length > 0 && (
                    <span className="mt-2 block space-y-1 rounded-xl bg-[var(--mint)] px-3 py-2">
                      {matched.slice(0, 5).map((i) => (
                        <span key={i.id} className="flex items-center justify-between gap-3 text-sm">
                          <span className={`min-w-0 truncate font-semibold ${i.checked ? "text-[var(--dim)] line-through" : ""}`}>
                            {i.name}
                            {i.unit !== "none" && <span className="num font-normal text-[var(--dim)]"> · {i.quantity} {unitShort(i.unit, t)}</span>}
                          </span>
                          <span className="num shrink-0 font-bold">{money(lineTotal(i), moneySettings)}</span>
                        </span>
                      ))}
                      {matched.length > 5 && (
                        <span className="block text-sm text-[var(--dim)]">{t.moreMatched(matched.length - 5)}</span>
                      )}
                    </span>
                  )}
                  {shownItems.length > 0 && (
                    <span className="mt-3 block h-1.5 overflow-hidden rounded-full bg-[var(--mint)]">
                      <span className="block h-full rounded-full bg-[var(--accent)]" style={{ width: `${(done / shownItems.length) * 100}%` }} />
                    </span>
                  )}
                </button>
                </SwipeToTrash>
              </li>
            );
          })}
        </ul>
      )}
      {justTrashed && (
        <div
          role="status"
          className="fixed inset-x-4 bottom-safe-offset-4 z-40 mx-auto flex max-w-2xl items-center gap-3 rounded-2xl bg-[#17251b] px-4 py-3 text-white shadow-xl dark:bg-[#eef6ef] dark:text-[#17251b]"
        >
          <Trash2 size={18} className="shrink-0" />
          <p className="min-w-0 flex-1 truncate font-semibold">{t.trashedNotice(justTrashed.name)}</p>
          <button
            type="button"
            disabled={undoTrash.isPending}
            onClick={() => undoTrash.mutate(justTrashed.id)}
            className="flex shrink-0 items-center gap-1.5 rounded-xl bg-white/15 px-3 py-2 font-bold dark:bg-black/10"
          >
            <RotateCcw size={16} /> {t.undo}
          </button>
          <button type="button" aria-label={t.cancel} onClick={() => setJustTrashed(null)} className="flex h-9 w-9 shrink-0 items-center justify-center">
            <X size={17} />
          </button>
        </div>
      )}
    </div>
  );
}

/** মেইন পেজে লিস্ট বাম দিকে স্লাইড: অল্প টানলে লাল ট্র্যাশ বাটনটা বেরিয়ে
 *  আসে, আরেকটু টেনে ছেড়ে দিলে লিস্টটা সরাসরি ট্র্যাশে যায়। কোনোভাবেই
 *  সাথে সাথে মুছে যায় না — ট্র্যাশ থেকে ফিরিয়ে আনা যায়, স্থায়ীভাবে
 *  মোছা শুধু ট্র্যাশ পেজ থেকেই। উপরে-নিচে স্ক্রল স্বাভাবিকই থাকে
 *  (touch-action: pan-y), আর স্লাইডের পরের ক্লিকটা লিস্ট খুলে ফেলে না। */
const TRASH_REVEAL = 92;
const TRASH_THRESHOLD = 150;
function SwipeToTrash({ t, label, onTrash, children }: { t: Copy; label: string; onTrash: () => void; children: ReactNode }) {
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; base: number; axis: "x" | "y" | null } | null>(null);
  const suppressClick = useRef(false);

  const leave = () => {
    const width = box.current?.offsetWidth ?? 360;
    setDragging(false);
    setDx(-width - 24);
    window.setTimeout(onTrash, 190);
    // সেভ না হলে (নেটওয়ার্ক ইত্যাদি) কার্ডটা যেন হারিয়ে না থাকে।
    window.setTimeout(() => setDx(0), 3000);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, base: dx, axis: null };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const moveX = e.clientX - d.x;
    const moveY = e.clientY - d.y;
    if (!d.axis) {
      if (Math.abs(moveX) < 8 && Math.abs(moveY) < 8) return;
      d.axis = Math.abs(moveX) > Math.abs(moveY) ? "x" : "y";
      if (d.axis === "x") {
        // সত্যিই স্লাইড শুরু হলেই পয়েন্টার ধরি, নইলে সাধারণ ট্যাপে
        // লিস্ট খোলাটা আটকে যেতে পারে।
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
      }
    }
    if (d.axis !== "x") return;
    const width = box.current?.offsetWidth ?? 360;
    setDx(Math.max(-width, Math.min(0, d.base + moveX)));
  };
  const endDrag = (cancelled: boolean) => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (!d || d.axis !== "x") return;
    suppressClick.current = true;
    window.setTimeout(() => { suppressClick.current = false; }, 400);
    if (!cancelled && dx <= -TRASH_THRESHOLD) leave();
    else setDx(!cancelled && dx < -TRASH_REVEAL / 2 ? -TRASH_REVEAL : 0);
  };

  const willTrash = dx <= -TRASH_THRESHOLD;
  return (
    <div ref={box} className="relative overflow-hidden rounded-3xl">
      <div className={`absolute inset-0 rounded-3xl ${willTrash ? "bg-red-700" : "bg-red-600"}`}>
        <button
          type="button"
          aria-label={`${t.moveToTrash} — ${label}`}
          tabIndex={dx < 0 ? 0 : -1}
          onClick={leave}
          style={{ width: Math.max(TRASH_REVEAL, -dx) }}
          className="absolute right-0 top-0 flex h-full flex-col items-center justify-center gap-1 px-2 text-sm font-bold text-white"
        >
          <Trash2 size={22} className={willTrash ? "scale-125" : ""} />
          {t.trash}
        </button>
      </div>
      <div
        style={{
          transform: `translateX(${dx}px)`,
          transition: dragging ? "none" : "transform 220ms ease",
          touchAction: "pan-y",
        }}
        className="relative select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => endDrag(false)}
        onPointerCancel={() => endDrag(true)}
        onClickCapture={(e) => {
          if (suppressClick.current) { e.preventDefault(); e.stopPropagation(); return; }
          // ট্র্যাশ বাটন বেরিয়ে থাকা অবস্থায় কার্ডে ট্যাপ করলে আগে বন্ধ হয়।
          if (dx !== 0) { e.preventDefault(); e.stopPropagation(); setDx(0); }
        }}
      >
        {children}
      </div>
    </div>
  );
}

/** ট্র্যাশ পেজ: স্লাইড করে পাঠানো লিস্টগুলো সব আইটেমসহ এখানে থাকে।
 *  প্রতিটি লিস্টের ফিরিয়ে আনা আর স্থায়ীভাবে মোছা — কম স্পেসিংয়ে,
 *  সবসময় এক লাইনেই। একাধিক লিস্ট চেক করে একসাথে ফিরিয়ে আনা বা
 *  মোছা যায়, আবার ট্র্যাশের সবগুলো একবারে মোছার (remove all)
 *  অপশনও আছে — কনফার্ম ছাড়া স্থায়ীভাবে কিছু মুছে না। */
function TrashScreen({ t, lang, moneySettings, lists, onBack, invalidate }: {
  t: Copy; lang: Lang; moneySettings: MoneySettings; lists: List[]; onBack: () => void; invalidate: () => void;
}) {
  const [checked, setChecked] = useState<number[]>([]);
  const [confirm, setConfirm] = useState<{ ids: number[]; message: string } | null>(null);
  const [error, setError] = useState("");
  // লিস্ট ফিরে গেলে / মুছে গেলে পুরোনো চেক যেন থেকে না যায়।
  const selected = lists.filter((l) => checked.includes(l.id));
  const selectedIds = selected.map((l) => l.id);
  const allChecked = lists.length > 0 && selected.length === lists.length;
  const toggleChecked = (id: number) =>
    setChecked((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));

  const restore = useMutation({
    mutationFn: (ids: number[]) => api.restoreLists({ ids }),
    onSuccess: () => { setChecked([]); setConfirm(null); invalidate(); },
    onError: (e) => setError(errText(e, t, lang)),
  });
  const remove = useMutation({
    mutationFn: (ids: number[]) => api.deleteTrashedLists({ ids }),
    onSuccess: () => { setChecked([]); setConfirm(null); invalidate(); },
    onError: (e) => setError(errText(e, t, lang)),
  });
  const busy = restore.isPending || remove.isPending;

  return (
    <div className="pb-10">
      <header className="flex items-center gap-2 pt-5">
        <button type="button" aria-label={t.backToLists} onClick={onBack} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)]">
          <ArrowLeft size={20} />
        </button>
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-2xl font-bold"><Trash2 size={22} className="shrink-0" /> {t.trash}</h1>
          {lists.length > 0 && <p className="num mt-0.5 text-sm text-[var(--dim)]">{t.listsCount(lists.length)}</p>}
        </div>
      </header>
      {error && <p role="alert" className="mt-3 font-semibold text-red-600 dark:text-red-400">{error}</p>}

      {lists.length === 0 ? (
        <div className="mt-10 text-center">
          <Trash2 size={44} className="mx-auto text-[var(--dim)]" />
          <p className="mt-3 font-semibold">{t.trashEmpty}</p>
          <p className="mx-auto mt-1 max-w-sm text-sm text-[var(--dim)]">{t.trashEmptyHint}</p>
        </div>
      ) : (
        <>
          {/* একাধিক চেক করে একসাথে: ফিরিয়ে আনো / মুছো, আর সব মুছো।
              বাটন তিনটে কম স্পেসিংয়ে এক লাইনেই থাকে। */}
          <div className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-2.5 shadow-sm">
            <div className="flex items-center gap-1">
              <label className="flex min-h-10 flex-1 cursor-pointer items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  aria-label={t.selectAllLists}
                  checked={allChecked}
                  onChange={() => setChecked(allChecked ? [] : lists.map((l) => l.id))}
                  className="h-5 w-5 shrink-0 accent-[#14532d]"
                />
                <span className="min-w-0 truncate">{t.selectAllLists}</span>
              </label>
              {selected.length > 0 && (
                <span className="num shrink-0 text-sm font-bold text-[var(--accent)]">{t.selectedCount(selected.length)}</span>
              )}
            </div>
            <div className="mt-1.5 flex flex-nowrap gap-1.5">
              <button
                type="button"
                disabled={busy || selected.length === 0}
                onClick={() => restore.mutate(selectedIds)}
                className="flex min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-[var(--accent)] px-2 py-2 text-sm font-bold text-[var(--on-accent)] disabled:opacity-40"
              >
                <RotateCcw size={15} className="shrink-0" /> {t.restore}
              </button>
              <button
                type="button"
                disabled={busy || selected.length === 0}
                onClick={() => setConfirm({ ids: selectedIds, message: t.deleteSelectedConfirm(selected.length) })}
                className="flex min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-red-300 px-2 py-2 text-sm font-bold text-red-600 disabled:opacity-40 dark:border-red-900 dark:text-red-400"
              >
                <Trash2 size={15} className="shrink-0" /> {t.deleteSelected}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirm({ ids: lists.map((l) => l.id), message: t.removeAllConfirm(lists.length) })}
                className="flex min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-red-600 px-2 py-2 text-sm font-bold text-white disabled:opacity-40"
              >
                <Trash2 size={15} className="shrink-0" /> {t.removeAll}
              </button>
            </div>
          </div>

          <ul className="mt-2.5 space-y-2">
            {lists.map((l) => {
              const total = l.items.reduce((a, i) => a + lineTotal(i), 0);
              const isChecked = checked.includes(l.id);
              return (
                <li key={l.id} className={`rounded-2xl border bg-[var(--surface)] p-3 shadow-sm ${isChecked ? "border-[var(--accent)]" : "border-[var(--border)]"}`}>
                  <div className="flex items-start gap-1.5">
                    <label className="flex h-10 w-8 shrink-0 cursor-pointer items-center justify-center">
                      <input
                        type="checkbox"
                        aria-label={t.selectList(l.name)}
                        checked={isChecked}
                        onChange={() => toggleChecked(l.id)}
                        className="h-5 w-5 accent-[#14532d]"
                      />
                    </label>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-lg font-bold leading-tight text-[var(--dim)]">{l.name}</p>
                      {l.kind === "monthly" && (
                        <span className="mt-0.5 inline-flex items-center gap-1 rounded-full bg-[var(--mint)] px-2 py-0.5 text-xs font-bold text-[var(--accent)]">
                          <CalendarRange size={12} /> {t.monthlyExpenseList}
                        </span>
                      )}
                      <p className="mt-0.5 text-sm text-[var(--dim)]">
                        {l.items.length === 0 ? t.noItems : t.itemsCount(l.items.length)}
                        {l.trashedAt && <> · {t.trashedOn(new Date(l.trashedAt).toLocaleDateString(t.locale, { day: "numeric", month: "long", year: "numeric" }))}</>}
                      </p>
                    </div>
                    <span className="num shrink-0 text-lg font-bold text-[var(--dim)]">{money(total, moneySettings)}</span>
                  </div>
                  {/* ফিরিয়ে আনা + স্থায়ীভাবে মোছা: কম স্পেসিং, এক লাইনে। */}
                  <div className="mt-2 flex flex-nowrap gap-1.5">
                    <button
                      type="button"
                      aria-label={t.restoreList(l.name)}
                      disabled={busy}
                      onClick={() => restore.mutate([l.id])}
                      className="flex min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-[var(--accent)] px-2 py-2 text-sm font-bold text-[var(--on-accent)] disabled:opacity-60"
                    >
                      <RotateCcw size={15} className="shrink-0" /> {t.restore}
                    </button>
                    <button
                      type="button"
                      aria-label={t.permanentDeleteList(l.name)}
                      disabled={busy}
                      onClick={() => setConfirm({ ids: [l.id], message: t.permanentDeleteConfirm(l.name) })}
                      className="flex min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-red-300 px-2 py-2 text-sm font-bold text-red-600 disabled:opacity-60 dark:border-red-900 dark:text-red-400"
                    >
                      <Trash2 size={15} className="shrink-0" /> {t.permanentDelete}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {confirm && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/45" role="dialog" aria-modal="true" aria-label={t.permanentDelete}>
          <div className="max-h-[96dvh] w-full max-w-md overflow-y-auto rounded-b-3xl bg-[var(--surface)] px-4 pb-4 pt-safe-offset-4 text-[var(--text)] shadow-xl">
            <p className="flex items-start gap-2 font-semibold">
              <Trash2 size={19} className="mt-0.5 shrink-0 text-red-600 dark:text-red-400" />
              <span>{confirm.message}</span>
            </p>
            <div className="mt-3 flex flex-nowrap gap-1.5">
              <button type="button" onClick={() => setConfirm(null)} className="min-w-0 flex-1 whitespace-nowrap rounded-xl border border-[var(--border)] px-2 py-2.5 font-semibold">
                {t.noKeep}
              </button>
              <button
                type="button"
                disabled={remove.isPending}
                onClick={() => remove.mutate(confirm.ids)}
                className="flex min-w-0 flex-[1.4] items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-red-600 px-2 py-2.5 text-sm font-bold text-white disabled:opacity-60"
              >
                <Trash2 size={15} className="shrink-0" /> {t.yesPermanentDelete}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** আইটেম যোগ / এডিটের ফর্ম: পেজের একদম উপরে খোলা ছোট মডাল — ফোনেও,
 *  বড় স্ক্রিনেও উপরের কিনারাতেই থাকে, যাতে কীবোর্ড উঠলেও ফর্মটা
 *  ঢাকা না পড়ে। লিস্টের ভিতরে পুরো এরিয়া জুড়ে বর্ডারসহ ফর্ম খোলে
 *  না, লিস্ট আগের জায়গাতেই থাকে — কাজ শেষে মডালটা বন্ধ করলেই হয়
 *  (বাইরে ট্যাপ, X, বাতিল বা Escape)। */
function ItemSheet({ title, hint, closeLabel, onClose, children }: {
  title: string; hint: string; closeLabel: string; onClose: () => void; children: ReactNode;
}) {
  useEffect(() => {
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", escape);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", escape);
      document.body.style.overflow = previous;
    };
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45"
      role="dialog" aria-modal="true" aria-label={title}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="max-h-[96dvh] w-full max-w-md overflow-y-auto rounded-b-3xl bg-[var(--surface)] px-3.5 pt-safe-offset-3 text-[var(--text)] shadow-xl">
        {/* হেডার এক লাইনে: টাইটেল (+ মাসিক লিস্টে মাসটা পাশেই) আর X —
            আলাদা ব্যাখ্যার লাইন নেই। */}
        <div className="mb-2.5 flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate font-bold leading-tight">
            {title}
            {hint && <span className="ml-2 text-sm font-semibold text-[var(--dim)]">{hint}</span>}
          </p>
          <button type="button" aria-label={closeLabel} onClick={onClose} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)]">
            <X size={17} />
          </button>
        </div>
        <div className="pb-3">{children}</div>
      </div>
    </div>
  );
}

function ListDetail({ t, lang, moneySettings, list, previousNames, onBack, invalidate }: { t: Copy; lang: Lang; moneySettings: MoneySettings; list: List; previousNames: string[]; onBack: () => void; invalidate: () => void }) {
  const [adding, setAdding] = useState(list.items.length === 0);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState(list.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const [itemSearch, setItemSearch] = useState("");
  const [itemFilter, setItemFilter] = useState<ItemFilter | null>(null);
  const [itemSort, setItemSort] = useState<SortState>(null);
  const [selectedMonth, setSelectedMonth] = useState(currentMonth);

  const rename = useMutation({
    mutationFn: () => api.renameList({ id: list.id, name: newName.trim() }),
    onSuccess: () => { setRenaming(false); invalidate(); },
    onError: (e) => setError(errText(e, t, lang)),
  });
  // লিস্টের ভিতরের ট্র্যাশ বাটনটাও ট্র্যাশেই পাঠায়, মুছে ফেলে না —
  // স্থায়ীভাবে মোছা শুধু ট্র্যাশ পেজ থেকে।
  const removeList = useMutation({
    mutationFn: () => api.trashList({ id: list.id }),
    onSuccess: () => { invalidate(); onBack(); },
    onError: (e) => setError(errText(e, t, lang)),
  });
  const toggle = useMutation({
    mutationFn: (i: Item) => api.toggleItem({ id: i.id, checked: !i.checked }),
    onSuccess: invalidate,
    onError: (e) => setError(errText(e, t, lang)),
  });
  const removeItem = useMutation({
    mutationFn: (id: number) => api.deleteItem({ id }),
    onSuccess: () => { setEditingId(null); invalidate(); },
    onError: (e) => setError(errText(e, t, lang)),
  });
  const bringRegular = useMutation({
    mutationFn: () => api.bringRegularItems({ listId: list.id, month: selectedMonth }),
    onSuccess: invalidate,
    onError: (e) => setError(errText(e, t, lang)),
  });

  const isMonthly = list.kind === "monthly";
  // মাসিক লিস্টে শুধু বেছে নেওয়া মাসের খরচগুলোই দেখা যায় — লিস্ট, মোট,
  // রেগুলার খরচের হিসাব, সবই সেই মাসের।
  const scopedItems = monthItems(list, selectedMonth);
  const total = scopedItems.reduce((a, i) => a + lineTotal(i), 0);
  const bought = scopedItems.filter((i) => i.checked).reduce((a, i) => a + lineTotal(i), 0);
  const regularTotal = scopedItems.filter((i) => i.expenseType === "regular").reduce((a, i) => a + lineTotal(i), 0);
  const generalTotal = total - regularTotal;
  const toBring = isMonthly ? regularToBring(list, selectedMonth) : 0;
  const switchMonth = (value: string) => { setEditingId(null); setSelectedMonth(value); };
  const itemQ = itemSearch.trim().toLowerCase();
  const filteredItems = scopedItems.filter((i) =>
    i.id === editingId ||
    ((!itemQ || i.name.toLowerCase().includes(itemQ)) &&
      (!itemFilter || matchesItemFilter(i, list.kind, itemFilter))),
  );
  // সর্ট: তারিখ অনুযায়ী (আইটেম যোগ করার তারিখ) বা দাম অনুযায়ী (আইটেমের
  // মোট দাম)। প্রথম ক্লিকে নতুন / বেশি দাম আগে, আবার ক্লিক করলে উল্টো।
  const visibleItems = itemSort
    ? [...filteredItems].sort((a, b) => {
        const diff = itemSort.key === "date"
          ? Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id
          : lineTotal(a) - lineTotal(b) || a.id - b.id;
        return itemSort.direction === "asc" ? diff : -diff;
      })
    : filteredItems;
  // চেক দেওয়া খরচ মূল লিস্টে থাকে না — নিচে আলাদা কেটে-দেওয়া লিস্টে যায়,
  // যাতে হিসাবটা চোখের সামনেই থাকে।
  const activeItems = visibleItems.filter((i) => !i.checked);
  const doneItems = visibleItems.filter((i) => i.checked);

  const editingItem = scopedItems.find((i) => i.id === editingId) ?? null;
  const itemList = (items: Item[]) => (
    <ul className="mt-3 divide-y divide-[var(--border)] overflow-hidden rounded-3xl border border-[var(--border)] bg-[var(--surface)] empty:hidden">
      {items.map((i) => (
          <li key={i.id} className="flex items-center gap-1 px-2 py-2">
            <label className="flex cursor-pointer items-center p-2" aria-label={t.itemBought(i.name)}>
              <input
                type="checkbox"
                checked={i.checked}
                onChange={() => toggle.mutate(i)}
                aria-label={t.itemBought(i.name)}
                className="h-6 w-6 accent-[#14532d]"
              />
            </label>
            {/* আইটেমে এডিট/ডিলিট বাটন বসে থাকে না — আইটেমটায় ট্যাপ করলেই
                খুলে যায়, সেখান থেকে এই মাসের টাকা কম-বেশি করা যায়। */}
            <button
              type="button"
              aria-label={t.editItem(i.name)}
              onClick={() => setEditingId(i.id)}
              className="flex min-w-0 flex-1 items-center gap-3 py-1 pr-2 text-left"
            >
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-2">
                  <span className={`min-w-0 truncate font-semibold ${i.checked ? "text-[var(--dim)] line-through" : ""}`}>{i.name}</span>
                  {/* টাইটেলের একই লাইনে ছোট ট্যাগ — সারির হাইট বাড়ে না। */}
                  <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-px text-xs font-bold ${i.expenseType === "regular" && !i.checked ? "bg-[var(--mint)] text-[var(--accent)]" : "bg-[var(--bg)] text-[var(--dim)]"}`}>
                    {i.expenseType === "regular" && <Repeat size={10} className="shrink-0" />}
                    {i.expenseType === "regular" ? t.expenseRegular : t.expenseGeneral}
                  </span>
                </span>
                {i.unit !== "none" && (
                  <span className="num mt-0.5 block text-sm text-[var(--dim)]">
                    {`${i.quantity} ${unitShort(i.unit, t)} × ${money(i.amount, moneySettings)}`}
                  </span>
                )}
              </span>
              <span className={`num shrink-0 text-lg font-bold ${i.checked ? "text-[var(--dim)] line-through" : "text-[var(--amber)]"}`}>{money(lineTotal(i), moneySettings)}</span>
            </button>
          </li>
      ))}
    </ul>
  );

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center gap-2 pt-5">
        <button type="button" aria-label={t.backToLists} onClick={onBack} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)]">
          <ArrowLeft size={20} />
        </button>
        {renaming ? (
          <form
            className="flex min-w-0 flex-1 gap-2"
            onSubmit={(e) => { e.preventDefault(); if (!newName.trim()) { setError(t.listNameRequired); return; } rename.mutate(); }}
          >
            <input name="name" aria-label={t.newListName} value={newName} onChange={(e) => setNewName(e.target.value)} className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-semibold outline-none" />
            <button type="submit" aria-label={t.saveName} className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--accent)] text-[var(--on-accent)]"><Check size={19} /></button>
            <button type="button" aria-label={t.cancelRename} onClick={() => { setRenaming(false); setNewName(list.name); }} className="flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)]"><X size={19} /></button>
          </form>
        ) : (
          <>
            <h1 className="min-w-0 flex-1 truncate text-2xl font-bold">{list.name}</h1>
            <button type="button" aria-label={t.renameList} onClick={() => { setNewName(list.name); setRenaming(true); }} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)]">
              <Pencil size={17} />
            </button>
            <button type="button" aria-label={t.deleteList} onClick={() => setConfirmDelete(true)} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-red-600">
              <Trash2 size={17} />
            </button>
          </>
        )}
      </header>

      {confirmDelete && (
        <div className="mt-4 rounded-2xl border border-red-300 bg-red-50 p-4 text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100">
          <p className="font-semibold">{t.deleteConfirm(list.name)}</p>
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => removeList.mutate()} disabled={removeList.isPending} className="rounded-xl bg-red-600 px-4 py-2 font-bold text-white">{t.yesDelete}</button>
            <button type="button" onClick={() => setConfirmDelete(false)} className="rounded-xl border border-current px-4 py-2 font-semibold">{t.noKeep}</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-3 font-semibold text-red-600">{error}</p>}
      {adding && (
        <ItemSheet
          title={t.addItem}
          hint={isMonthly ? monthLabel(selectedMonth, t) : ""}
          closeLabel={t.cancel}
          onClose={() => setAdding(false)}
        >
          <ItemForm
            t={t} lang={lang} moneySettings={moneySettings}
            suggestions={previousNames}
            autoFocusName
            submitLabel={t.addItem}
            onCancel={() => setAdding(false)}
            onSubmit={async (v) => {
              await api.addItem({ listId: list.id, expenseMonth: isMonthly ? selectedMonth : null, ...v });
              invalidate();
              // আইটেম যোগ হলেই মডালটা বন্ধ — লিস্ট আগের জায়গাতেই থাকে।
              setAdding(false);
            }}
          />
        </ItemSheet>
      )}
      {editingItem && (
        <ItemSheet
          title={editingItem.name}
          hint={isMonthly ? monthLabel(selectedMonth, t) : ""}
          closeLabel={t.cancel}
          onClose={() => setEditingId(null)}
        >
          <ItemForm
            key={editingItem.id}
            t={t} lang={lang} moneySettings={moneySettings}
            initial={editingItem}
            submitLabel={t.save}
            onCancel={() => setEditingId(null)}
            onDelete={() => removeItem.mutate(editingItem.id)}
            onSubmit={async (v) => { await api.updateItem({ id: editingItem.id, ...v }); setEditingId(null); invalidate(); }}
          />
        </ItemSheet>
      )}

      {isMonthly && (
        <section aria-label={t.chooseMonth} className="mt-4 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-sm">
          <div className="flex items-center gap-2">
            <button type="button" aria-label={t.previousMonth} onClick={() => switchMonth(shiftMonth(selectedMonth, -1))} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg)]">
              <ChevronLeft size={20} />
            </button>
            <div className="min-w-0 flex-1 text-center">
              <p className="flex items-center justify-center gap-1.5 truncate text-lg font-bold">
                <CalendarRange size={18} className="shrink-0 text-[var(--accent)]" /> {monthLabel(selectedMonth, t)}
              </p>
              {selectedMonth !== currentMonth() && (
                <button type="button" onClick={() => switchMonth(currentMonth())} className="text-sm font-bold text-[var(--accent)]">{t.thisMonth}</button>
              )}
            </div>
            <button type="button" aria-label={t.nextMonth} onClick={() => switchMonth(shiftMonth(selectedMonth, 1))} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg)]">
              <ChevronRight size={20} />
            </button>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-2xl bg-[var(--mint)] px-2 py-3">
              <p className="flex items-center justify-center gap-1 text-xs font-bold text-[var(--accent)]"><Repeat size={12} /> {t.regularExpense}</p>
              <p className="num mt-1 truncate font-bold text-[var(--accent)]">{money(regularTotal, moneySettings)}</p>
            </div>
            <div className="rounded-2xl bg-[var(--bg)] px-2 py-3">
              <p className="text-xs font-bold text-[var(--dim)]">{t.generalExpense}</p>
              <p className="num mt-1 truncate font-bold">{money(generalTotal, moneySettings)}</p>
            </div>
            <div className="rounded-2xl bg-[var(--bg)] px-2 py-3">
              <p className="text-xs font-bold text-[var(--dim)]">{t.monthlyTotal}</p>
              <p className="num mt-1 truncate font-bold text-[var(--amber)]">{money(total, moneySettings)}</p>
            </div>
          </div>
          {toBring > 0 && (
            <button
              type="button"
              disabled={bringRegular.isPending}
              onClick={() => bringRegular.mutate()}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[var(--border)] py-3 font-bold text-[var(--accent)] disabled:opacity-60"
            >
              <Repeat size={17} /> {bringRegular.isPending ? t.bringingRegular : t.bringRegular(toBring)}
            </button>
          )}
        </section>
      )}

      <div className="flex-1 pb-6">
        {scopedItems.length === 0 && !adding && (
          <p className="mt-10 text-center text-[var(--dim)]">{isMonthly ? t.noExpensesThisMonth : t.noItemsInList}</p>
        )}
        {scopedItems.length > 0 && (
          <>
          <div className="mt-5 flex rounded-2xl border border-[var(--border)] bg-[var(--surface)] focus-within:border-[var(--accent)]">
            <div className="relative min-w-0 flex-1">
            <Search size={18} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[var(--dim)]" />
            <input
              aria-label={t.searchItems}
              value={itemSearch}
              onChange={(e) => setItemSearch(e.target.value)}
              placeholder={t.searchItemsPlaceholder}
              className="w-full bg-transparent py-3 pl-11 pr-10 outline-none"
            />
            {itemSearch && (
              <button type="button" aria-label={t.clearItemSearch} onClick={() => setItemSearch("")} className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center text-[var(--dim)]">
                <X size={18} />
              </button>
            )}
            </div>
            <SearchFilter t={t} value={itemFilter} onChange={setItemFilter} sort={itemSort} onSortChange={setItemSort} />
          </div>
          </>
        )}
        {(itemQ || itemFilter) && (
          <p className="mt-2 text-sm text-[var(--dim)]">
            {visibleItems.length > 0
              ? itemQ ? t.foundItems(itemSearch.trim(), visibleItems.length) : t.itemsCount(visibleItems.length)
              : itemQ ? t.noItemNamed(itemSearch.trim()) : t.noFilteredItems}
          </p>
        )}
        {itemList(activeItems)}
        {doneItems.length > 0 && (
          <>
            <p className="num mt-6 flex items-center gap-1.5 text-sm font-bold text-[var(--dim)]">
              <Check size={15} /> {isMonthly ? t.paidExpenses : t.boughtItems} · {t.itemsCount(doneItems.length)} · {money(doneItems.reduce((a, i) => a + lineTotal(i), 0), moneySettings)}
            </p>
            {itemList(doneItems)}
          </>
        )}

        {!adding && (
          <button type="button" onClick={() => setAdding(true)} className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[var(--border)] py-3.5 font-bold text-[var(--accent)]">
            <Plus size={19} /> {t.addItem}
          </button>
        )}
      </div>

      <footer className="sticky bottom-0 -mx-4 border-t border-[var(--border)] bg-[var(--surface)] px-5 pt-3 pb-safe shadow-[0_-6px_24px_rgba(0,0,0,0.06)]">
        <div className="mx-auto flex max-w-2xl items-end justify-between gap-3 pb-3">
          <div>
            <p className="text-sm font-semibold text-[var(--dim)]">{isMonthly ? `${monthLabel(selectedMonth, t)} · ${t.monthlyTotal}` : t.total} · {t.itemsCount(scopedItems.length)}</p>
            {bought > 0 && bought < total && <p className="num text-sm text-[var(--dim)]">{t.boughtLabel} <span className="line-through">{money(bought, moneySettings)}</span></p>}
            {total > 0 && bought === total && <p className="num text-sm font-semibold text-[var(--accent)]">{t.allBought} <span className="line-through">{money(bought, moneySettings)}</span></p>}
          </div>
          <div className="shrink-0 text-right">
            {bought > 0 && <p className="text-xs font-bold text-[var(--accent)]">{t.remainingLabel}</p>}
            <p className="num text-3xl font-bold leading-none text-[var(--accent)]">{money(total - bought, moneySettings)}</p>
          </div>
        </div>
      </footer>
    </div>
  );
}

type ItemValues = {
  name: string; quantity: number | null; unit: Unit; amount: number;
  expenseType: ExpenseType;
};

function ItemForm({ t, lang, moneySettings, initial, suggestions = [], autoFocusName, submitLabel, onSubmit, onCancel, onDelete }: {
  t: Copy; lang: Lang; moneySettings: MoneySettings;
  initial?: Item;
  suggestions?: string[];
  autoFocusName?: boolean;
  submitLabel: string;
  onSubmit: (v: ItemValues) => Promise<void>;
  onCancel?: () => void;
  onDelete?: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [unit, setUnit] = useState<Unit>(initial?.unit ?? "none");
  const [quantity, setQuantity] = useState(initial?.quantity != null ? String(initial.quantity) : "");
  const [amount, setAmount] = useState(initial ? String(initial.amount) : "");
  const [expenseType, setExpenseType] = useState<ExpenseType>(initial?.expenseType ?? "general");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const suggestionBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showSuggestions) return;
    const close = (e: PointerEvent) => {
      if (!suggestionBox.current?.contains(e.target as Node)) setShowSuggestions(false);
    };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setShowSuggestions(false); };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [showSuggestions]);
  // লিখতে লিখতেই আগে লেখা আইটেমের সাজেশন — কোনো ফিক্সড ড্রপডাউন বাটন না।
  const typed = name.trim().toLowerCase();
  const matchedSuggestions = initial || !typed ? [] : suggestions
    .filter((suggestion) => {
      const value = suggestion.toLowerCase();
      return value !== typed && value.includes(typed);
    })
    .sort((a, b) => Number(b.toLowerCase().startsWith(typed)) - Number(a.toLowerCase().startsWith(typed)))
    .slice(0, 6);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocusName) nameInput.current?.focus({ preventScroll: true });
  }, [autoFocusName]);

  const preview = useMemo(() => {
    const a = Number(amount) || 0;
    return unit === "none" ? a : (Number(quantity) || 0) * a;
  }, [amount, quantity, unit]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setError(t.itemNameRequired); return; }
    if (unit !== "none" && !(Number(quantity) > 0)) { setError(t.quantityRequired); return; }
    if (amount === "" || Number(amount) < 0 || Number.isNaN(Number(amount))) { setError(t.priceRequired); return; }
    setSaving(true);
    setError("");
    try {
      await onSubmit({
        name: name.trim(),
        unit,
        quantity: unit === "none" ? null : Number(quantity),
        amount: Number(amount),
        expenseType,
      });
    } catch (err) {
      setError(errText(err, t, lang));
    } finally {
      setSaving(false);
    }
  };

  // স্পেস-অপটিমাইজড ফর্ম: কোনো লেবেল বা ব্যাখ্যার লাইন নেই — সব আইটেমই
  // আছে, কিন্তু প্রতিটা নিজের জায়গাতেই বোঝা যায়। নামের ইনপুটের ভিতরে
  // রেগুলার/জেনারেল, এক লাইনে এককগুলো, আর একক ক্লিক করলেই তার নিচে
  // এক লাইনে হিসাবটা: পরিমাণ কেজি × ৳দাম/কেজি = মোট। একক না বাছলে
  // শুধু মোট দামের ইনপুটটাই — আলাদা মোটের বক্স লাগে না।
  const input = "w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base outline-none transition-shadow placeholder:text-[var(--dim)]/70 focus:border-[var(--accent)] focus:ring-4 focus:ring-[var(--mint)]";
  const suffix = "pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 whitespace-nowrap text-xs font-semibold text-[var(--dim)]";
  return (
    <form onSubmit={submit}>
      <div ref={suggestionBox} className="relative">
        <div className="relative">
          <input
            name="name"
            aria-label={t.itemName}
            ref={nameInput}
            value={name}
            onChange={(e) => { setName(e.target.value); setShowSuggestions(true); }}
            onFocus={() => setShowSuggestions(true)}
            placeholder={t.itemPlaceholder}
            autoComplete="off"
            className={`${input} pr-[108px] font-semibold placeholder:font-normal`}
          />
          {/* রেগুলার না জেনারেল: নামের ইনপুটের ভিতরেই ডানদিকে ছোট পিল —
              ট্যাপ করলেই বদলে যায়, আলাদা কোনো সারি লাগে না। */}
          <button
            type="button"
            aria-label={`${t.expenseType}: ${expenseType === "regular" ? t.expenseRegular : t.expenseGeneral}`}
            aria-pressed={expenseType === "regular"}
            title={expenseType === "regular" ? t.regularRepeats : t.generalNoRepeat}
            onClick={() => setExpenseType(expenseType === "regular" ? "general" : "regular")}
            className={`absolute right-1.5 top-1/2 z-10 flex h-8 -translate-y-1/2 items-center gap-1 rounded-full border px-2.5 text-xs font-bold transition-colors ${expenseType === "regular" ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] bg-[var(--bg)] text-[var(--dim)]"}`}
          >
            {expenseType === "regular" ? <Repeat size={14} className="shrink-0" /> : <CircleDot size={14} className="shrink-0" />}
            {expenseType === "regular" ? t.expenseRegular : t.expenseGeneral}
          </button>
        </div>
        {showSuggestions && matchedSuggestions.length > 0 && (
          <ul
            role="listbox"
            aria-label={t.itemSuggestions}
            className="absolute inset-x-0 top-full z-30 mt-2 max-h-64 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] py-1.5 text-[var(--text)] shadow-xl"
          >
            {matchedSuggestions.map((suggestion) => (
              <li key={suggestion} role="option" aria-selected={name === suggestion}>
                <button
                  type="button"
                  onClick={() => { setName(suggestion); setShowSuggestions(false); }}
                  className="flex w-full items-center px-4 py-2.5 text-left font-semibold"
                >
                  {suggestion}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* এককগুলো এক লাইনে, ডিফল্টে কোনোটাই সিলেক্ট না। যেটা ক্লিক করা
          হবে, নিচের হিসাবটা সেই একক অনুযায়ীই হবে; আবার ক্লিক করলে
          একক উঠে গিয়ে শুধু মোট দাম থাকে। */}
      <div className="mt-2 grid grid-cols-6 gap-1 rounded-xl bg-[var(--bg)] p-1" role="group" aria-label={t.unit}>
        {UNITS.map((u) => (
          <button
            key={u}
            type="button"
            aria-pressed={unit === u}
            onClick={() => setUnit(unit === u ? "none" : u)}
            className={`flex h-9 items-center justify-center whitespace-nowrap rounded-lg px-0.5 text-[13px] font-semibold transition-colors ${unit === u ? "bg-[var(--accent)] text-[var(--on-accent)] shadow-sm" : "text-[var(--dim)]"}`}
          >
            {t.units[u]}
          </button>
        ))}
      </div>

      {unit === "none" ? (
        <span className="relative mt-2 block">
          <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-base font-bold leading-none text-[var(--dim)]">{moneySettings.currency}</span>
          <input name="amount" aria-label={t.totalPriceAria(moneySettings.currency)} type="number" inputMode="decimal" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={t.totalPrice} className={`${input} num pl-8 font-bold`} />
        </span>
      ) : (
        <div className="mt-2 flex items-center gap-1.5">
          <span className="relative min-w-0 flex-1">
            <input name="quantity" aria-label={t.quantityAria(unitShort(unit, t))} type="number" inputMode="decimal" step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder={t.quantity} className={`${input} num pr-12 font-bold`} />
            <span aria-hidden="true" className={suffix}>{unitShort(unit, t)}</span>
          </span>
          <span aria-hidden="true" className="shrink-0 font-bold text-[var(--dim)]">×</span>
          <span className="relative min-w-0 flex-1">
            <span aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-base font-bold leading-none text-[var(--dim)]">{moneySettings.currency}</span>
            <input name="amount" aria-label={t.perUnitPriceAria(unitShort(unit, t), moneySettings.currency)} type="number" inputMode="decimal" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={t.price} className={`${input} num pl-7 pr-14 font-bold`} />
            <span aria-hidden="true" className={suffix}>/{unitShort(unit, t)}</span>
          </span>
          <span aria-hidden="true" className="shrink-0 font-bold text-[var(--dim)]">=</span>
          <output aria-label={t.thisItemTotal} className={`num shrink-0 whitespace-nowrap text-lg font-bold leading-none ${preview > 0 ? "text-[var(--amber)]" : "text-[var(--dim)]"}`}>
            {money(preview, moneySettings)}
          </output>
        </div>
      )}

      {error && <p role="alert" className="mt-2 font-semibold text-red-600">{error}</p>}

      {onDelete && confirmDelete ? (
        <div className="mt-2.5 flex gap-2">
          <button type="button" onClick={onDelete} className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-red-600 py-2.5 font-bold text-white">
            <Trash2 size={16} /> {t.yesDeleteItem}
          </button>
          <button type="button" onClick={() => setConfirmDelete(false)} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 font-semibold text-[var(--dim)]">{t.noKeep}</button>
        </div>
      ) : (
        <div className="mt-2.5 flex gap-2">
          {onDelete && (
            <button
              type="button"
              aria-label={t.deleteThisItem}
              title={t.deleteThisItem}
              onClick={() => setConfirmDelete(true)}
              className="flex w-11 shrink-0 items-center justify-center rounded-xl border border-red-300 text-red-600 dark:border-red-900 dark:text-red-400"
            >
              <Trash2 size={17} />
            </button>
          )}
          <button type="submit" disabled={saving} className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--accent)] py-2.5 font-bold text-[var(--on-accent)] shadow-sm disabled:opacity-60">
            {initial ? <Check size={18} /> : <Plus size={18} />} {saving ? t.saving : submitLabel}
          </button>
          {onCancel && (
            <button type="button" onClick={onCancel} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 font-semibold text-[var(--dim)]">{t.cancel}</button>
          )}
        </div>
      )}
    </form>
  );
}

function SettingsScreen({ t, lang, setLang, density, setDensity, currency, setCurrency, decimals, setDecimals, user, offlineNote, onLogin, onBack, onLogout }: {
  t: Copy; lang: Lang; setLang: (l: Lang) => void; density: Density; setDensity: (d: Density) => void;
  currency: Currency; setCurrency: (c: Currency) => void; decimals: DecimalPlaces; setDecimals: (d: DecimalPlaces) => void;
  user: { displayName: string | null; email: string | null; photoURL: string | null } | null;
  offlineNote: string; onLogin: () => Promise<void>;
  onBack: () => void; onLogout: () => void;
}) {
  const [loginError, setLoginError] = useState("");

  return (
    <div className="pb-10">
      <header className="flex items-center gap-3 pt-5">
        <button type="button" aria-label={t.back} onClick={onBack} className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)]">
          <ArrowLeft size={20} />
        </button>
        <h1 className="text-2xl font-bold">{t.settings}</h1>
      </header>

      <section className="mt-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <p className="flex items-start gap-2 text-sm text-[var(--dim)]">
          <CloudUpload size={17} className="mt-0.5 shrink-0 text-[var(--accent)]" />
          {offlineNote ? t.localSyncNote : t.syncNote}
        </p>
      </section>

      <section className="mt-4 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <h2 className="font-bold">{t.design}</h2>
        <div className="mt-3 grid grid-cols-2 gap-2" role="group" aria-label={t.design}>
          {([
            { value: "normal" as const, title: t.designNormal, hint: t.designNormalHint },
            { value: "compact" as const, title: t.designCompact, hint: t.designCompactHint },
          ]).map((o) => (
            <button
              key={o.value}
              type="button"
              aria-label={o.title}
              aria-pressed={density === o.value}
              onClick={() => setDensity(o.value)}
              className={`rounded-2xl border p-3 text-left ${density === o.value ? "border-[var(--accent)] bg-[var(--mint)]" : "border-[var(--border)]"}`}
            >
              <span className="flex items-center justify-between gap-2 font-bold">
                {o.title}
                {density === o.value && <Check size={17} className="text-[var(--accent)]" />}
              </span>
              <span className="mt-1 block text-sm leading-snug text-[var(--dim)]">{o.hint}</span>
            </button>
          ))}
        </div>

        <h2 className="mt-5 font-bold">{t.language}</h2>
        <div className="mt-3 grid grid-cols-2 gap-2" role="group" aria-label={t.language}>
          {([
            { value: "bn" as const, title: "বাংলা" },
            { value: "en" as const, title: "English" },
          ]).map((o) => (
            <button
              key={o.value}
              type="button"
              aria-label={o.title}
              aria-pressed={lang === o.value}
              onClick={() => setLang(o.value)}
              className={`flex items-center justify-between gap-2 rounded-2xl border p-3 text-left font-bold ${lang === o.value ? "border-[var(--accent)] bg-[var(--mint)]" : "border-[var(--border)]"}`}
            >
              {o.title}
              {lang === o.value && <Check size={17} className="text-[var(--accent)]" />}
            </button>
          ))}
        </div>

        <h2 className="mt-5 font-bold">{t.currency}</h2>
        <div className="mt-3 grid grid-cols-5 gap-2" role="group" aria-label={t.currency}>
          {CURRENCIES.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`${t.currency} ${c}`}
              aria-pressed={currency === c}
              onClick={() => setCurrency(c)}
              className={`rounded-2xl border p-3 text-center text-lg font-bold ${currency === c ? "border-[var(--accent)] bg-[var(--mint)] text-[var(--accent)]" : "border-[var(--border)]"}`}
            >
              {c}
            </button>
          ))}
        </div>

        <h2 className="mt-5 font-bold">{t.decimalPlaces}</h2>
        <div className="mt-3 grid grid-cols-4 gap-2" role="group" aria-label={t.decimalPlaces}>
          {DECIMAL_OPTIONS.map((d) => (
            <button
              key={d}
              type="button"
              aria-label={`${t.decimalPlaces} ${d}`}
              aria-pressed={decimals === d}
              onClick={() => setDecimals(d)}
              className={`num rounded-2xl border p-3 text-center text-lg font-bold ${decimals === d ? "border-[var(--accent)] bg-[var(--mint)] text-[var(--accent)]" : "border-[var(--border)]"}`}
            >
              {d}
            </button>
          ))}
        </div>
      </section>

      <section className="mt-4 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <h2 className="font-bold">{t.account}</h2>
        {user ? (
          <>
            <div className="mt-3 flex items-center gap-3">
              {user.photoURL ? (
                <img src={user.photoURL} alt="" referrerPolicy="no-referrer" className="h-11 w-11 shrink-0 rounded-full" />
              ) : (
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-lg font-bold text-[var(--on-accent)]">
                  {(user.displayName ?? user.email ?? "?").slice(0, 1)}
                </span>
              )}
              <div className="min-w-0">
                <p className="truncate font-bold">{user.displayName ?? user.email ?? ""}</p>
                {user.email && <p className="truncate text-sm text-[var(--dim)]">{user.email}</p>}
              </div>
            </div>
            <p className="mt-3 rounded-xl bg-[var(--mint)] px-3.5 py-2.5 text-sm font-semibold text-[var(--accent)]">
              {t.firebaseLive}
            </p>
            <p className="mt-2 text-sm text-[var(--dim)]">
              {t.projectLabel}: <span className="font-mono">{FIREBASE_PROJECT_ID}</span>
            </p>
          </>
        ) : (
          <>
            <p className="mt-3 font-bold">{t.notLoggedIn}</p>
            <p className="mt-2 text-sm text-[var(--dim)]">{t.localModeNote}</p>
            <button
              type="button"
              onClick={async () => {
                setLoginError("");
                try {
                  await onLogin();
                } catch {
                  setLoginError(t.signInFailed);
                }
              }}
              className="mt-3 flex w-full items-center justify-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-5 py-3 font-semibold"
            >
              <GoogleG /> {t.googleLogin}
            </button>
            {loginError && <p role="alert" className="mt-3 text-center text-sm font-semibold text-red-600 dark:text-red-400">{loginError}</p>}
          </>
        )}
      </section>

      {user && (
        <button type="button" onClick={onLogout} className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] py-3.5 font-bold text-red-600">
          <LogOut size={18} /> {t.logout}
        </button>
      )}
    </div>
  );
}
