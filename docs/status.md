# Git Graph Status Section — Design & Review

This document records the design of the **Work Status section** (`status/`, contributed as `contributes.statusSection` in `package.json`), what it currently does, the known issues found in the 2026-11-30 review, and recommended improvements. The rail panel lives in [`docs/panel.md`](panel.md); the full architecture overview is in [`docs/design.md`](design.md).

## What the status section is

The original surface of the extension — a compact commit graph that appears next to the chat, with its own host-rendered header controls and a host-initiated popover surface:

- `package.json` → `contributes.statusSection`: `{ entry: "status/index.html", title: "Git Graph", height: 160, defaultExpanded: false, requiresProject: true }`.
- `status/index.html` loads `status/main.js` (a committed build artifact of `status/main.ts`, built by `bun run scripts/build.ts`).
- The service (`service/main.js`) runs on `127.0.0.1` behind a Bearer token and serves the same git endpoints as the panel.

It shares the graph algorithm, drawing primitives and date formatting with the panel (`status/graph.ts`, `status/view.ts`, `status/time.ts`) — `layoutGraph`, `drawRail`, `drawRowGraph`, `graphWidth`, `refBadge`, `element`, `STYLE`, `relativeTime`, `absoluteDate`. Only the chrome (tabs, refresh, host controls, repo selector, detail card) is status-specific.

## Architecture

Bootstrap (the whole app is wrapped in `const startStatus = (): void => { … }`, `status/main.ts:29`):

- `host.onReady` (`status/main.ts:18`) → `applyHostReady(...)`; if `context.surface === 'popover'` → `startCommitPopover(root, host, context)` and return early; otherwise `startStatus()`.
- Inside the wrapper: `host.onStatusControl(...)` handles `header-refresh` (→ `load()`) and `header-mode` (→ `setMode()`).
- Module-level `host.onDirectory` → resets state, loads prefs, publishes controls, calls `load()`.
- Module-level `host.onSessionLifecycle` → reloads after an agent turn completes.
- Module-level `host.onServiceEvent` (`status/main.ts:805`) → reloads on the `git-changed` push from the service (see below).
- Module-level `render()` paints the initial view.

`load()` (`status/main.ts:351`) does the real work: `/refs` + `/log` (limit 40) via `Promise.all`, then — only when the commit list or uncommitted count actually changed — renders and prunes stale `details`. On a no-change tick the relative time labels are still recomputed in place (`updateTimeLabels()`), so `"0 seconds ago"` keeps advancing with the wall clock without rebuilding the DOM. An open card whose commit is still in the list is left alone; its details are re-fetched only if they are not already `ready`.

Anti-flicker contract (ported from the panel in `ab1e13e`, built on `5d3837a`/`e191cc8`):

- `commitsEqual` early-return (`status/main.ts:212`) — skip re-render when the list and uncommitted count are unchanged, but only when `everRendered` is true (the empty-repo first-load edge case, `status/main.ts:200`).
- `everRendered` is reset in every error/discovery/directory-change path that re-seeds state.
- `details` is pruned instead of cleared, and `updateOpenedDetailsCard()` (`status/main.ts:340`) refreshes the open card in place.
- Relative time labels are derived from the ISO `date` on the client (`status/time.ts`) and recomputed in place on every poll tick (`updateTimeLabels()`); the service never sends a pre-formatted relative string, because a snapshot can never tick.

2-second polling (`POLL_INTERVAL_MS = 2_000`) keeps the view live as a floor; `stopStatus()` clears the timer and disposes popover anchors. On top of it, the service pushes a `git-changed` event to the frames after an agent turn ends (`contributes.sessionEvents` → `POST /session-events` → `emit('git-changed', { directory })`), and the frame reloads immediately on receipt (`host.onServiceEvent`). The push is best-effort — a human `git commit` in a terminal, or an emit failure, is still caught by the next poll tick. The event is ignored for a different project's directory.

Host controls (`status/main.ts:436-477`):

- `statusControls()` builds the two controls: a `header-mode` select (auto/all/manual) and a `header-refresh` button.
- `publishStatusControls()` signature-dedups (`publishedControls`/`publishingControls`) and re-renders only when the signature changes; it also re-checks itself after a successful publish.
- When host controls are active, the local bar is hidden and the repo selector lives in a dedicated `repoBar` instead (`status/main.ts:432-434`).

Nested repo discovery (`status/main.ts:293`): if the project root is not a git repository, `attemptDiscovery()` scans for nested working trees (via `/discover`), auto-selects the first one and loads its history. The selector lives in the local bar normally, or in the dedicated `repoBar` when host controls are active.

Prefs (`status/main.ts:235-285`): `prefsKey(dir)` is an FNV-1a hash of the path (128-char storage cap); mode + picked (max 50) saved to `host.storage` with `scope: 'device'` when `deviceStorageSupported`.

Popover surface (`status/commit-popover.ts`): `startCommitPopover(root, host, context)` (line 154) renders a single commit preview from `context.popover.data` — subject, body, author/email, files/+/- stats, refs, hash with copy button, Open diff, Open on GitHub. It validates the payload with `commitPopoverDataSchema` (line 8) and manages its own `ResizeObserver` + `pagehide` cleanup.

## What it currently does

- Commit graph (lane layout) with per-commit ref badges (local branches hue-wheel colored, remotes, tags), dirty "working tree" row when uncommitted changes exist.
- Mode tabs: Auto (current branch vs upstream) / All / Manual (radio-selected refs), with persisted prefs (`prefsKey(directory)`, device-storage aware).
- Host-rendered header controls (`header-mode` + `header-refresh`) when the host supports them, with signature-deduped re-publish.
- Manual ref picker (single-select radio per group, local + remote).
- Nested-repo discovery with a header `<select>` (`/discover`), auto-selecting the first repo.
- Per-commit expandable detail card: full subject, body, author/email, relative + absolute date, files/+/- stats, hash with copy button, "Open diff" (`host.openCommit`), "Open on GitHub" (`host.openUrl`).
- In-place card update on load completion instead of re-rendering the whole list.
- 2-second polling + service-pushed `git-changed` reload + session-lifecycle reload + `ResizeObserver` → `host.setHeight`.
- Commit preview popover via the host popover surface.

## Known issues / notes (2026-11-30 review)

### N1 — Hand-maintained copy of the panel

`status/main.ts` duplicates `panel/main.ts`'s logic by hand. Every behavior change must land in both files — the anti-flicker fix (`5d3837a`/`e191cc8`) was only ported to status separately (`ab1e13e`). Shared code lives in `status/graph.ts` and `status/view.ts`; the two `main.ts` files are the drift risk.

### N2 — `askRaw` diverges from the `ask()` pattern

`askRaw()` (`status/main.ts:130`) returns `{ error?: Failure; value?: T }` with a `(null as any)` cast and only a loose null check; it is used solely for `/discover` and bypasses the `ServiceFailure`/`describeFailure` pattern used everywhere else. Worth unifying when the file is next touched.

### N3 — Dead popover-anchor branch

`if (popoversSupported) { /* no-op */ }` (`status/main.ts:715`) — popover anchors are intentionally not mounted in the frame-only build. The branch, the `popoverAnchors` Set (line 198) and the dispose loop in `render()` (line 654) are vestigial; `popoversSupported` still gates `publishStatusControls()` behavior, so it must not be removed wholesale.

### N4 — `removeRepositorySelectorIfNeeded` is an empty function

`status/main.ts:638` — it's a no-op by design (the selector stays visible once discovered), but reads like an unfinished guard. Delete it or make it honest.

### N5 — No mutations, by design

The status section is strictly read-only — there is no way to checkout/revert/cherry-pick/reset from it. Mutations live in the panel (`docs/panel.md`). This is a deliberate split, not a defect; it is the thing to revisit if the goal becomes a complete git UI in the status surface.

### N6 — Repo selector depends on discovery success

`ensureRepositorySelector()` (`status/main.ts:596`) only shows the selector when `discoveredRepos` is non-empty; the auto-select path (`attemptDiscovery()`) is the only route that triggers it. If discovery fails silently, the user sees a graph without a selector — there is no "retry discovery" affordance.

## Functional gaps (same family as panel.md, status-specific)

### Read side (parsed but never shown)

| Missing | Evidence |
| --- | --- |
| Current branch + upstream state | `refs.branch`/`refs.upstream` parsed (`status/main.ts:77-89`) but never rendered — `refs` is used only for the manual picker and the GitHub link |
| ahead/behind count | No endpoint value; nothing rendered |
| Search/filter of commits | No filter input; `limit: '40'` hardcoded (service max 100) |
| Load more beyond 40 commits | No pagination |
| Per-commit file list | ~~Card shows only aggregate stats (files/+/-); no file names~~ — resolved: in-card file-list overlay backed by `/commit/files` + `/commit/diff-file` |
| Uncommitted file list | ~~Dirty row shows a count only~~ — resolved earlier: dirty row expands to the working-tree file list via `/status` |

### Write side (intentionally absent)

| Missing | Why |
| --- | --- |
| Mutations (checkout/revert/cherry-pick/reset) | By design — live in the panel. See `docs/panel.md` |
| Commit creation / fetch / push / stash | Not in the service at all; the panel would need it too |

## UI design recommendations

1. **Header shows branch + sync state** — the data is already in `/refs`; render the current branch and ahead/behind next to the host controls (or in the status bar area). This is the first thing a user needs from a full-window panel, and it applies to the status section too.
2. **Keep the in-place card update + anti-flicker contract** — do not regress it when touching `render()` or `load()`.
3. **Detail card action groups** — split view actions (Copy hash / Open diff / Open on GitHub) from anything destructive; the status section has no destructive actions today, so the split is mostly about the card structure.
4. **Refresh feedback** — the host `header-refresh` button currently gives no feedback; a spinner or "Updated just now" would help.
5. **Search box** — same as the panel: client-side filter over subject/author/hash/ref (40 rows).
6. **Keyboard navigation** — arrow up/down between rows, Enter/Space to expand/collapse.
7. **Dead code cleanup** — `removeRepositorySelectorIfNeeded`, the popover-anchor branch, and the `askRaw` cast.
8. **`everRendered` semantics** — keep the empty-repo first-load edge case explicit; it is the reason `noContentChange` alone can't skip the very first render.

## Priority order

- **P0 — correctness**: keep `status/main.ts` typechecked (it is, via tsconfig), keep it in sync with the panel.
- **P1 — experience**: branch/sync display, refresh feedback, search box.
- **P2 — functionality**: file lists, ahead/behind count (needs a service change).
- **P3 — polish**: keyboard nav, dead code cleanup, dead-branch removal.

## Files

- `status/main.ts` — status section implementation (~800 lines).
- `status/index.html` — entry HTML.
- `status/main.js` — committed build artifact (rebuild with `bun run scripts/build.ts`).
- `status/graph.ts` — lane layout (pure).
- `status/view.ts` — SVG drawing + shared STYLE.
- `status/time.ts` — relative/absolute date formatting (pure).
- `status/commit-popover.ts` — popover surface.
- `docs/design.md` — full extension design (this file covers the status section).
- `docs/panel.md` — rail panel design (the sibling surface).
