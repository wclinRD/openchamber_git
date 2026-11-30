# Git Graph Extension

An OpenChamber extension that displays the current project's commit graph in two surfaces — a full-window rail panel (`panel/`) and a Work Status section next to the chat (`status/`) — backed by a host-bound local service (`service/`) that reads the git history and executes guarded mutations (checkout / revert / cherry-pick / reset). TypeScript, strict mode, no framework, plain DOM + SVG, no test runner. OpenChamber installs this extension from Git and never builds it, so the committed bundles are the shipped artifact.

## Posture: committed bundles, direct code, no framework

The extension is a package, not an app. Nothing is built at install time — keep the shipped artifacts self-contained and the source honest.

- **The committed bundle is the product.** OpenChamber installs this extension from Git and never runs a build; `panel/main.js`, `status/main.js` and `service/main.js` are checked in and are what actually ships. Edit the `.ts` source and rebuild — never hand-edit a bundle.
- **Strict TypeScript, plain DOM.** `strict` + `noUncheckedIndexedAccess`, no React/Vue/Svelte, no test runner. Frontends import the shared modules (`status/graph.ts`, `status/view.ts`); they never duplicate them.
- **The service stays dependency-free.** Node built-ins only (`node:http`, `node:child_process`, `node:path`, `node:fs`), bound to `127.0.0.1`, reached only through the host proxy.
- **Read-only by default; mutations are explicit.** Mutations modify the working tree — they must be guarded, surfaced and never fail silently.
- **`panel/main.ts` and `status/main.ts` are hand-maintained copies.** Shared code lives in `status/graph.ts` and `status/view.ts`; every behavior change must land in both frontends, not just one.

## Where things are

| Folder      | Holds                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------- |
| `panel/`    | Rail panel (full-window view): `index.html`, `main.ts` (source), `main.js` (committed bundle) |
| `status/`   | Work Status section + popover: `index.html`, `main.ts`, `graph.ts`, `view.ts`, `commit-popover.ts`, `main.js` (committed bundle) |
| `service/`  | Host-bound Node service: `main.ts` (source), `main.js` (committed bundle)                 |
| `scripts/`  | `build.ts` — produces the three committed bundles                                         |
| `docs/`     | `design.md`, `status.md`, `panel.md`, `handover.md`                                      |
| `package.json` | Extension manifest (`openchamber.contributes`: panel, statusSection, service)          |

| Read it before you                     | Doc                       |
| -------------------------------------- | ------------------------- |
| change how anything is wired or owned  | [design.md](docs/design.md)  |
| work on the Work Status section        | [status.md](docs/status.md)  |
| work on the rail panel                 | [panel.md](docs/panel.md)    |
| onboard, build or package the extension | [handover.md](docs/handover.md) |

## Non-negotiables

Never break these without an explicit task to do so. Anything feature-specific lives in the docs under `docs/`.

- **Committed bundles are never hand-edited.** Rebuild with `bun run build` and commit the output in the same commit as the source change.
- **Service git calls never block the user's own git commands.** Every `git` invocation keeps `GIT_OPTIONAL_LOCKS=0` and `GIT_TERMINAL_PROMPT=0`, the 8s timeout and the 4MB maxBuffer. Do not add a git call without the same env and limits.
- **The service trusts nothing.** Validate every request at the boundary (absolute path, SHA format, query params) and parse every response with manual shape guards — no Zod, no blind casts. The frontends re-check shapes too (`refsSchema`, `parseLog`, `detailSchema`).
- **Mutations modify the working tree — never swallow their failures.** Error state is wired into the UI, not just assigned; destructive operations (reset --hard) keep their explicit confirmation; checkout stays guarded against dirty trees.
- **Keep `panel/main.ts` and `status/main.ts` in sync.** They are hand-maintained copies of the same UI logic (the flicker fixes were each ported by hand). Shared code lives in `status/graph.ts` and `status/view.ts` — never duplicated, never forked.
- **No runtime dependencies.** The extension is installed from Git and the service runs under the host's Node — keep everything self-contained.
- **Commit titles and bodies in Chinese; work on a branch; ask before merging to main.**

## Conventions worth knowing up front

- **Build**: `bun run build` → `scripts/build.ts` → `status/main.js` and `panel/main.js` (browser, IIFE, minified — sandboxed iframes cannot load ES modules) and `service/main.js` (Node ESM, unminified). The committed bundles are what OpenChamber installs.
- **Typecheck**: `bun run typecheck` → `tsc --noEmit`. Currently covers `status/**/*` and `service/**/*` only — `panel/` is excluded (known defect, see [panel.md](docs/panel.md) D2). Run it; don't bypass it.
- **No test runner exists.** Verify with `tsc --noEmit`, `node --check` on the built bundles, and a real load in OpenChamber.
- **Frontend pattern**: `connectHost()` → `onReady` / `onDirectory` / `onSessionLifecycle` → `load()`; 2-second poll with a `commitsEqual` early-return and in-place card updates (`updateOpenedDetailsCard`) instead of a full re-render. This is the anti-flicker contract — do not regress it.
- **Service endpoints** (`service/main.ts`): `GET /refs`, `GET /log`, `GET /commit`, `GET /discover`, `GET /git/ref-at`, and `POST /mutation/{checkout-ref|revert|cherry-pick|reset}`. Bearer auth via `OPENCHAMBER_SERVICE_TOKEN`, bound to `127.0.0.1` only.
- **The two surfaces are deliberately different chrome.** The panel carries its own tabs/refresh/repo selector; the status section publishes host-rendered header controls (`host.setStatusControls`) and serves the popover surface via `startCommitPopover`. Don't merge the two or copy chrome between them.
- **UI text is English only.**
- **`bun.lock` is gitignored by design** — the extension is installed from Git, not from a locked workspace.
- **Repo workflow**: one branch per task; docs updated in the same commit; ask before merging to main.

## Before you finish

- `bun run typecheck` passes with no new errors.
- `bun run build` regenerates the three bundles; the bundles are committed in the same commit as the source change.
- `node --check` passes on the built bundles.
- Any doc your change made wrong is fixed in the same commit (`docs/design.md`, `docs/status.md`, `docs/panel.md`, `docs/handover.md`).
- The change is on a branch, not main — merge is confirmed with the user first.
