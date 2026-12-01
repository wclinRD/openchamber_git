# Git Graph Extension Handover

## Quick Start

```bash
cd /Users/wclin/openchamber/openchamber_git
bun install
bun run build
```

## Package Structure

```
openchamber_git/
├── package.json
├── tsconfig.json
├── panel/
│   ├── index.html
│   ├── main.ts
│   └── main.js
├── status/
│   ├── index.html
│   ├── main.ts
│   ├── main.js
│   ├── graph.ts
│   ├── view.ts
│   └── commit-popover.ts
├── service/
│   ├── main.ts
│   └── main.js
├── scripts/
│   └── build.ts
└── docs/
    ├── design.md
    ├── status.md
    ├── panel.md
    └── handover.md
```

## Build Output

- `panel/main.js` → sandboxed iframe for the rail panel (full-window Git Graph view).
- `status/main.js` → sandboxed iframe that renders the commit graph in the Work Status section.
- `service/main.js` → Node.js local service that reads git history, executes mutations (checkout/revert/cherry-pick/reset), and delivers `POST /session-events` (pushing a `git-changed` event to the frames when an agent turn finishes).

Commit both source and built outputs when publishing to the Extensions catalog.

## Adding to OpenChamber

1. Publish this folder as a Git package (e.g. GitHub, local file URL).
2. In OpenChamber → Settings → Extensions, add the repository URL.
3. OpenChamber installs the extension and runs the service when the section is visible.

## Permissions

The `statusSection` is `requiresProject: true`, so it only appears when a project is open. The service requires the `exec` permission for the `git` CLI.

## Updating

- Increment `version` in `package.json`.
- Rebuild with `bun run build`.
- Commit, push, and the extension updates in OpenChamber.

## Known Limits

- The frontend does not use Zod; it validates JSON with manual type guards.
- Popover anchors are a no-op unless the host supports `popovers`.
- The service's mutation endpoints (checkout/revert/cherry-pick/reset) modify the working tree; all other endpoints are read-only.
- The `git-changed` push only fires for agent-driven turns (`turn-finished`); commits made outside the agent (e.g. a human `git commit` in a terminal) are caught by the 2-second poll only.
- The manifest declares `engines.openchamber: ">=2.8.0"` (required by `contributes.sessionEvents`); older hosts drop the key silently.
