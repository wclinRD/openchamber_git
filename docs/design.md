# Git Graph Extension Design

## Purpose

An OpenChamber extension that displays the current project's commit graph in two surfaces — a rail **panel** (full-window view) and a Work Status **section** next to the chat. It helps users quickly see branch structure, recent commits, and open a commit's details without leaving the chat context.

## Architecture

### `panel` Surface

The extension contributes a rail panel (`contributes.panel`, `id: "git-graph"`) whose entry page (`panel/index.html` → `panel/main.js`) is a sandboxed iframe in a full-window view. It carries its own mode tabs and Refresh button and renders a larger graph. The full design — architecture, current state, defects, gaps and UI recommendations — lives in [`docs/panel.md`](panel.md).

### `statusSection` Surface

The extension also contributes a `statusSection` (`status/index.html` → `status/main.js`), which appears as a Work Status section next to the chat. It uses a sandboxed iframe and the same host-bound local service. It renders a compact view with host-rendered header controls (`host.setStatusControls`) and per-commit detail cards; when the host opens the popover surface, the same entry serves a commit preview popover (`context.surface === 'popover'` → `startCommitPopover`). The full design — architecture, current state, known issues, gaps and UI recommendations — lives in [`docs/status.md`](status.md).

### Service

The Node.js service runs on `127.0.0.1` with a Bearer token. Read endpoints:

- `GET /refs?directory=<path>` → returns branch, upstream, GitHub remote, and all refs.
- `GET /log?directory=<path>&mode=<auto|all|manual>&refs=<manual-list>&limit=<n>` → returns recent commits and uncommitted count.
- `GET /commit?directory=<path>&sha=<hash>` → returns a single commit's detail (author, email, date, subject, body, files, insertions, deletions).
- `GET /commit/files?directory=<path>&sha=<hash>` → returns the list of files changed by that commit (`{ files: [{ path, status, additions, deletions }] }`); merges are measured against their first parent, root commits against the empty tree.
- `GET /commit/diff-file?directory=<path>&sha=<hash>&file=<path>` → returns the unified diff of one file in that commit (`{ diff: string }`); empty string when the file is not part of the commit.
- `GET /discover?directory=<path>` → returns nested repositories found under the project (for the panel/status repo selector).
- `GET /git/ref-at?directory=<path>&sha=<hash>` → returns refs pointing at a commit (for checkout).
- `GET /status?directory=<path>` → returns the uncommitted working-tree file list (`{ files: [{ path, status, insertions, deletions }] }`).

Session-event delivery (`POST /session-events`, `service/main.ts`): the manifest declares `contributes.sessionEvents` (`events: ["turn-finished"]`), so OpenChamber posts one request per agent turn that ends idle. The service parses the body with `readSessionEventRequest` from `@openchamber/sdk`, then — for a `turn-finished` — emits a `git-changed` event to the frames (`createServiceHost({ env: process.env }).emit`) so the panel/status reload immediately instead of waiting for the 2-second poll. A parse failure answers HTTP 400; an emit failure is logged and answered `{ ok: true }` anyway (the push is best-effort and the poll is the floor). The service needs no panel or background entry for this; `engines.openchamber: ">=2.8.0"` guarantees a host that understands the key.

Mutations (the panel's write side, `service/main.ts`):

- `POST /mutation/checkout-ref` → `git checkout <ref>` (local branch, remote branch or tag).
- `POST /mutation/revert` → `git revert <sha>` (auto-commit).
- `POST /mutation/cherry-pick` → `git cherry-pick <sha>` (auto-commit).
- `POST /mutation/reset` → `git reset --{soft|mixed|hard} <sha>`; for hard mode also `git clean -fd` (ignored files kept) so untracked files are discarded too.

Git commands run with `GIT_OPTIONAL_LOCKS=0` and `GIT_TERMINAL_PROMPT=0` so they never block the user's own Git commands. (Reads are non-blocking; mutations are destructive and must be surfaced clearly.)

### Frontend

Both surfaces share the graph algorithm, drawing primitives and date formatting and are hand-maintained copies of each other's logic — keep them in sync:

- `panel/main.ts` — the rail panel; see [`docs/panel.md`](panel.md) for the full design.
- `status/main.ts` — the Work Status section (see [`docs/status.md`](status.md) for the full design):
  - Parsing snapshots from the service with shape guards.
  - Lane-based commit graph layout (`status/graph.ts`).
  - SVG drawing of commit rows, connectors, and rails (`status/view.ts`).
  - Relative/absolute date formatting derived from the ISO timestamps the service returns (`status/time.ts`); the service never sends a pre-formatted relative string, because a snapshot `"5 minutes ago"` can never tick.
  - Mode selection (auto/current branch, all, manual), host-rendered header controls and the nested-repo selector.
  - Per-commit detail expansion with diff view integration (`host.openCommit`).
  - Commit preview popover via the host popover surface.

Refresh is event-driven on top of polling: the service pushes `git-changed` to the frames via `onServiceEvent` after an agent turn finishes (commits land during turns), and both frames also poll every 2 seconds as a floor — which is also the only path for commits made outside the agent (e.g. a human `git commit` in a terminal).

### State Model

Commit records carry `hash`, `parents`, `author`, `date`, `subject`, `refs`. The relative label shown in each row (`"5 minutes ago"`) is derived on the client from `date` and recomputed in place on every poll tick, so it always tracks the wall clock. The layout algorithm maintains active lanes and merges parents as additional lanes.

## Layout Algorithm

The lane algorithm is ported from OpenChamber's internal Git view:

1. Maintain an `active` array where each slot represents a lane's expected commit hash or `null`.
2. For each commit (newest first):
   - Find a waiting lane that points to this commit's hash; reuse it if found.
   - Otherwise allocate a new lane at the end.
   - Assign this commit's parents to the new/selected slot(s).
   - Emit connectors: `passing`, `commit-lane`, `top-stub`, `bottom-stub`, `branch-out`, `merge-in`.
3. Trim trailing empty lanes.

## Error Handling

- `not-a-repo`: project directory is not a git repository.
- `no-git`: `git` CLI unavailable on host.
- `unknown-commit`: requested commit no longer exists in history.
- `git-failed`: generic git execution failure (mutations return this for checkout/revert/cherry-pick/reset failures; no stderr is surfaced today).
