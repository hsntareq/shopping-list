# Shopping List

Named expense lists with items, quantities and totals — a static site on
GitHub Pages with a real Firebase backend.

**Live site:** https://hsntareq.github.io/shopping-list/

## What it does

- Named lists; items with quantity, unit (kg / g / pcs / litre / packet / dozen),
  amount and a Regular / General classification
- Slide a list left on the main page to send it to Trash (never deleted outright);
  Trash page with restore, multi-select bring-back / delete, remove-all, and
  one-line buttons
- Add-item modal that opens at the very top of the page, space-optimized
  (name with Regular/General pill inside, one-line unit row, per-unit
  calculation on one line, single total-price field, no unit selected by default)
- Search, filters (Regular / Monthly, sort by date / price), month switcher
  with per-month amounts, currency and decimal-places settings
- Totals with the checked/paid amount struck through and the remaining amount
  large in green; auto-sync across devices
- Google sign-in; every user's lists, items and settings live under their own
  Firebase profile — and the app is local-first: with no internet, no
  Firebase connection, or no login at all, it still runs fully on the device
  (lists, items, trash/restore all work from local storage) and syncs to
  Firebase when the connection and login are back. It never shows a blank
  screen just because the database can't be reached.

## Stack

- React 19 + TanStack Query + lucide-react, bundled with Bun (`bun build.mjs`)
- **Firebase JS SDK 13.4.0 from Google's CDN** (`https://www.gstatic.com/firebasejs/…`)
  — there is intentionally no `firebase` npm dependency. Installing the npm
  package pulls in `@firebase/util`, whose install-time code was blocked by a
  security review (2026-12-13, unverifiable). The CDN route runs no install
  code at all: the browser fetches Google's own published module files.
- Firebase project `shopping-list-cd428` (Google sign-in, Realtime Database,
  us-central1). The web config baked into `src/firebase.ts` holds public
  client identifiers only; security is enforced by the database rules.

## Data layout (Realtime Database)

```
users/{uid}/lists/{listId}                  { name, kind, createdAt, updatedAt, trashedAt }
users/{uid}/lists/{listId}/items/{itemId}   { name, quantity, unit, amount, expenseType, expenseMonth, checked, createdAt }
users/{uid}/counters/lists | items          numeric id counters
users/{uid}/settings                        { lang, density, currency, decimals }
```

Rules (`database.rules.json`): a signed-in user can read/write only their
own subtree (`auth.uid === $uid`). The database must be switched from locked
mode to these rules in the Firebase console, and `hsntareq.github.io` must be
added under Authentication → Settings → Authorized domains, or Google
sign-in from the Pages origin fails with `auth/unauthorized-domain`.

## Build & deploy

```sh
bun install        # react, react-dom, @tanstack/react-query, lucide-react
bun run build      # writes dist/ (index.html + assets/app.js + assets/app.css)
```

`dist/` is committed: the GitHub Actions workflow (`.github/workflows/pages.yml`)
deploys it to Pages on every push to `main` — it does not rebuild. To ship a
change, rebuild locally and push `dist/` with the source.

Notes:

- Local-first data: the data layer (`src/api.ts`) applies every change to a
  localStorage copy first and syncs to Firebase afterwards (merge is
  list-level last-writer-wins by `updatedAt`; permanent deletes are tracked
  as tombstones so a stale snapshot can never resurrect them). New ids are
  timestamp-based, so offline ids can never collide with Firebase's numeric
  counters or with ids made on another device.
- `app.css` is the compiled stylesheet (source: `src/theme.css`). Do not add
  new Tailwind classes to the markup without rebuilding it — the Bun build
  does not run Tailwind.
- The demo data from the earlier prototype is not in this repo; the live site
  starts fresh under each signed-in Google account.
