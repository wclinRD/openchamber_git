# Git Graph Panel — Design & Review

This document records the design of the **rail panel** (`panel/`, contributed as `contributes.panel` in `package.json`), what it currently does, the defects found in the 2026-11-30 review, what is missing for a complete Git UI, and recommended UI improvements. The Work Status section lives in `docs/design.md`; this file covers the panel.

## What the panel is

A full-window Git Graph view, independent of the Work Status section:

- `package.json` → `contributes.panel`: `{ id: "git-graph", name: "Git Graph", icon: "git-commit", entry: "panel/index.html" }`.
- `panel/index.html` loads `panel/main.js` (a committed build artifact of `panel/main.ts`, built by `bun run scripts/build.ts`).
- The service (`service/main.js`) runs on `127.0.0.1` behind a Bearer token and exposes the git endpoints used by both the panel and the status section.

The panel shares the graph algorithm, drawing primitives and date formatting with the status section (`status/graph.ts`, `status/view.ts`, `status/time.ts`) — `layoutGraph`, `drawRail`, `drawRowGraph`, `graphWidth`, `refBadge`, `element`, `STYLE`, `relativeTime`, `absoluteDate`. Only the chrome (tabs, refresh, header, detail card actions) is panel-specific.

## Architecture

```
rail panel (panel/index.html → panel/main.js)
   │  host.serviceRequest (GET/POST)
   ▼
service/main.js (Node, 127.0.0.1, Bearer token, exec git)
   ├── GET  /refs?directory=…
   ├── GET  /log?directory=…&mode=…&refs=…&limit=…
   ├── GET  /commit?directory=…&sha=…
   ├── GET  /discover?directory=…
   ├── GET  /git/ref-at?directory=…&sha=…
   └── POST /mutation/{checkout-ref|revert|cherry-pick|reset}
```

Panel bootstrap (module level of `panel/main.ts`):

- `host.onReady(...)` → `applyHostReady(...)` only (the module-level `onDirectory`/`onSessionLifecycle`/`onServiceEvent` and the module-level `render()` do the real bootstrap).
- `host.onDirectory(...)` → loads prefs, resets state, calls `load()`.
- `host.onSessionLifecycle(...)` → reloads after an agent turn completes.
- `host.onServiceEvent(...)` → reloads on the `git-changed` push from the service (same mechanism as the status section).
- Module-level `render()` paints the initial "Loading commits…" note.

`load()` (`panel/main.ts:387`) does the real work: `/refs` + `/log` (limit 40), then — only when the commit list or uncommitted count actually changed — renders and prunes stale `details`. On a no-change tick the relative time labels are still recomputed in place (`updateTimeLabels()`), so `"0 seconds ago"` keeps advancing with the wall clock without rebuilding the DOM. An open card whose commit is still in the list is left alone; its details are re-fetched only if they are not already `ready`. This is the same pattern as the status section's anti-flicker fix (commits `5d3837a`/`e191cc8`, ported to status in `ab1e13e`).

2-second polling (`POLL_INTERVAL_MS = 2_000`) keeps the view live as a floor; `noContentChange` early-return avoids re-rendering when nothing changed. On top of it, the service pushes a `git-changed` event to the frames after an agent turn ends (`contributes.sessionEvents` → `POST /session-events` → `emit('git-changed', { directory })`), and the frame reloads immediately on receipt (`host.onServiceEvent`). The push is best-effort — a human `git commit` in a terminal, or an emit failure, is still caught by the next poll tick. The event is ignored for a different project's directory.

## What it currently does

- Commit graph (lane layout) with per-commit ref badges (local branches colored by hue wheel, remotes, tags), dirty "working tree" row when uncommitted changes exist.
- Mode tabs: Auto (current branch vs upstream) / All / Manual (radio-selected refs), with persisted prefs (`prefsKey(directory)`, device-storage aware).
- Nested-repo discovery with a header `<select>` (`/discover`), auto-selecting the first repo.
- Per-commit expandable detail card: full subject, body, author/email, relative + absolute date, files/+/- stats, hash with copy button, "Open diff" (`host.openCommit`), "Open on GitHub" (`host.openUrl`).
- Per-commit file list overlay: the "N files changed" stat in the card is a clickable trigger that fetches `/commit/files` and fills an in-card overlay with the changed files (status letter, path, +/- counts). Clicking a file fetches `/commit/diff-file` and renders the unified diff in the overlay with add/delete/context coloring; ✕ backs out to the list, closing restores the card. Overlay state lives in module-level vars and is re-mounted by `render()` while the commit stays in the list, so polls do not dismiss it; collapsing the row, switching rows, or the commit leaving the list clears it.
- Mutations (`panel/main.ts:167-218`), each followed by a reload of the list:
  - **Checkout branch/tag** — `/git/ref-at` lists refs pointing at the commit; each is a button (`checkout-ref` mutation).
  - **Revert** — `/mutation/revert` (auto-commit).
  - **Cherry-pick** — `/mutation/cherry-pick` (auto-commit).
  - **Reset** — `/mutation/reset` with soft/mixed/hard popover; the hard option is gated by an inline two-step confirmation (first click arms it, second runs it), never a native dialog.
- Detail card updates **in place** on load completion (`updateOpenedDetailsCard`, `panel/main.ts:376`) instead of re-rendering the whole list.

## Critical defects (2026-11-30 review)

### D1 — `startStatus()` is called but never defined (`panel/main.ts:22`) — FIXED

`panel/main.ts:22` called `startStatus()`, which was never defined in the panel (it is defined in `status/main.ts`, where the whole app is wrapped in `const startStatus = (): void => { … }`). The dead call was removed along with the vestigial `started` guard; the panel bootstraps entirely through the module-level `onDirectory`/`onSessionLifecycle`/`onServiceEvent` wiring and the module-level `render()`.

### D2 — `panel/main.ts` is never typechecked (9 strict errors) — FIXED

`tsconfig.json` `include` now covers `panel/**/*` (alongside `status/**/*` and `service/**/*`). The 9 strict errors were fixed: the dead `startStatus()` call (D1), `commitsEqual` uses `b[i]?.hash`, and the checkout-ref loop guards a missing `item` with `if (!item) continue`. `bun run typecheck` is clean.

### D3 — Mutation errors are silently swallowed — FIXED

`let mutationNotice: { sha: string; message: string; tone: 'error' | 'success' } | null` is read by the card's `status` div (`renderDetail` shows the message for the commit whose button was clicked, colored by tone). `doMutation` now takes a `successMessage` and records a success notice on `ok`, so both outcomes are surfaced; `doRevert`/`doCherryPick`/`doReset`/`doCheckout` call `load()` afterwards, same as before, so the list reflects the mutation immediately.

Still open:

- The service (`service/main.ts:105-118`) returns only generic failure codes (`git-failed`, etc.) — never stderr — so a wired-up error still displays `git-failed` instead of a readable message.
- Feedback is an inline line in the card rather than a `host.toast`; there is no global notification.

### D4 — Dead code on the panel surface

- `ResizeObserver` + `host.setHeight()` (`panel/main.ts:810-815`): `host.setHeight` is ignored on non-`status` surfaces ("Other surfaces fill their host chrome and ignore it"), so the observer only measures and discards.
- The `started` guard + `startStatus()` call (D1).

## Functional gaps for a complete Git UI

### Write side (biggest gap)

| Missing | Evidence |
| --- | --- |
| Commit creation (stage + commit) | No `/mutation/commit` endpoint; dirty row is read-only ("N files not committed yet") |
| fetch / pull / push | No endpoints; 2-second poll reads local state only |
| Branch/tag create / delete / rename | Only checkout-ref exists |
| stash (push/pop/list/apply) | No endpoints |
| Conflict handling for revert/cherry-pick | Service returns generic codes; panel shows nothing |
| Checkout dirty-tree guard | No confirm or error surface; git failure is silent |
| Success feedback | No toast; mutation is silent even on success |

### Read side (parsed but never shown)

| Missing | Evidence |
| --- | --- |
| Current branch + upstream state | `refs.branch`/`refs.upstream` parsed (lines 65, 76) but never rendered — `refs` is used only for the manual picker and the GitHub link |
| ahead/behind count | No endpoint value; nothing rendered |
| Search/filter of commits | No filter input; `limit: '40'` hardcoded (service max 100) |
| Load more beyond 40 commits | No pagination |
| Per-commit file list | ~~Card shows only aggregate stats (files/+/-); no file names~~ — resolved: in-card file-list overlay backed by `/commit/files` + `/commit/diff-file` |
| Uncommitted file list | ~~Dirty row shows a count only~~ — resolved earlier: dirty row expands to the working-tree file list via `/status` |

## UI design recommendations

1. **Header shows branch + sync state** — current branch name, ahead/behind vs upstream (`main ↑2 ↓1`), uncommitted count badge. The data is already in `/refs`; it is just not rendered. This is the first thing a user needs from a full-window panel.
2. **Search box in the header** — client-side filter over subject/author/hash/ref (40 rows, no server round-trip). High value, low cost.
3. **Detail card action groups** — split view actions (Copy hash / Open diff / Open on GitHub) from destructive mutations (Checkout / Revert / Cherry-pick / Reset). Use the existing `danger` styling and an explicit "Danger zone" heading. Hard reset keeps its confirm.
4. **Mutation feedback** — wire the existing dead `mutationErrorState` into the card's `status` div (or `host.toast`), and show success too ("Reverted", "Checked out main"). Pair with readable error mapping in the service (include stderr/exit info in the failure body).
5. **Refresh button feedback** — spinner or "Updated just now" timestamp; currently gives no response.
6. **Keyboard navigation** — arrow up/down to move between rows, Enter/Space to expand/collapse (rows are already `<button>`s with `aria-expanded`).
7. **Scroll preservation** — re-renders (content change, mode switch) reset scroll; preserve the list scroll position across re-renders.
8. **Dead code removal** — `ResizeObserver`/`setHeight`, `started` guard, `startStatus()` call.
9. **Typecheck the panel** — add `panel/**/*` to tsconfig and fix the 9 errors.
10. **Deduplicate** — `panel/main.ts` and `status/main.ts` are hand-maintained copies; every fix must be ported by hand (the flicker fix in `5d3837a`/`e191cc8` was never ported to status until `ab1e13e`). Extract shared logic (e.g. `shared/git-view.ts`) so both surfaces use one implementation.

## Priority order

- **P0 — build correctness**: D1 (dead `startStatus()`), D2 (typecheck panel + 9 errors).
- **P1 — experience**: D3 (mutation feedback), header branch/sync/uncommitted display, search box.
- **P2 — functionality**: commit creation, fetch/pull/push, branch/tag management, stash, conflict UI.
- **P3 — UI polish**: keyboard nav, scroll preservation, action groups, dead-code removal, deduplication.

## Files

- `panel/main.ts` — panel implementation (~850 lines).
- `panel/index.html` — entry HTML.
- `panel/main.js` — committed build artifact (rebuild with `bun run scripts/build.ts`).
- `status/graph.ts`, `status/view.ts`, `status/time.ts` — shared layout/drawing/date-formatting primitives.
- `service/main.ts` — git service (reads + mutations).
- `docs/design.md` — Work Status section design (this file covers the rail panel).
