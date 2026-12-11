// service/main.ts
import { execFile } from "node:child_process";
import http from "node:http";
import path from "node:path";
import * as fs from "node:fs";
// node_modules/@openchamber/sdk/dist/scrollbar-style.js
var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
function installGuestScrollbarActivity(doc) {
  const root = doc.documentElement;
  if (root.hasAttribute("data-oc-scrollbar-activity"))
    return;
  root.setAttribute("data-oc-scrollbar-activity", "");
  const timers = new WeakMap;
  doc.addEventListener("scroll", (event) => {
    const target = event.target === doc ? root : event.target;
    if (!(target instanceof Element))
      return;
    if (!target.hasAttribute("data-oc-scrolling"))
      target.setAttribute("data-oc-scrolling", "");
    const pending = timers.get(target);
    if (pending !== undefined)
      clearTimeout(pending);
    timers.set(target, setTimeout(() => {
      timers.delete(target);
      target.removeAttribute("data-oc-scrolling");
    }, 1000));
  }, { capture: true, passive: true });
}
var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;
// node_modules/@openchamber/sdk/dist/manifest.js
var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);
// node_modules/@openchamber/sdk/dist/session-events.js
var GUEST_SESSION_EVENT_TYPES = [
  "turn-finished",
  "turn-failed",
  "permission-asked",
  "question-asked",
  "turn-started",
  "session-created",
  "session-archived",
  "session-deleted"
];
var SESSION_EVENTS_WIRE_VERSION = 1;
var SESSION_EVENTS_IDLE_MS = 10 * 60000;
var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);
var isGuestSessionEventType = (value) => EVENT_TYPES.has(value);
var readSessionEventRequest = (body) => {
  let wire;
  try {
    const parsed = JSON.parse(body);
    if (Object(parsed) !== parsed || parsed === null)
      return null;
    wire = parsed;
  } catch {
    return null;
  }
  const { v, requestId, event, content } = wire;
  if (v !== SESSION_EVENTS_WIRE_VERSION)
    return null;
  if (String(requestId) !== requestId || requestId.length === 0)
    return null;
  if (Object(event) !== event || event === undefined)
    return null;
  const { id, type, at, session, project, linked, permission, question } = event;
  if (String(id) !== id || id.length === 0)
    return null;
  if (String(type) !== type || !isGuestSessionEventType(type))
    return null;
  if (!Number.isFinite(at))
    return null;
  if (Object(session) !== session || session === undefined)
    return null;
  const sessionId = session.id;
  if (String(sessionId) !== sessionId || sessionId.length === 0)
    return null;
  const parentId = session.parentId;
  if (parentId !== null && (String(parentId) !== parentId || parentId.length === 0))
    return null;
  if (Object(project) !== project || project === undefined)
    return null;
  const directory = project.directory;
  if (directory !== null && (String(directory) !== directory || directory.length === 0))
    return null;
  if (!Array.isArray(linked))
    return null;
  const request = {
    v: SESSION_EVENTS_WIRE_VERSION,
    requestId,
    event: { id, type, at: Number(at), session: { id: sessionId, parentId }, project: { directory }, linked }
  };
  if (permission !== undefined) {
    if (Object(permission) !== permission)
      return null;
    const permissionRequestId = permission.requestId;
    if (String(permissionRequestId) !== permissionRequestId || permissionRequestId.length === 0)
      return null;
    request.event.permission = { requestId: permissionRequestId };
  }
  if (question !== undefined) {
    if (Object(question) !== question)
      return null;
    const { kind, id: questionId } = question;
    if (kind !== "form" && kind !== "page")
      return null;
    if (String(questionId) !== questionId || questionId.length === 0)
      return null;
    request.event.question = { kind, id: questionId };
  }
  if (content !== undefined) {
    if (Object(content) !== content || content.type !== type)
      return null;
    request.content = content;
  }
  return request;
};
// node_modules/@openchamber/sdk/dist/service-host.js
var SERVICE_HOST_PATH = "/service/call";
var OPENCHAMBER_HOST_CALLBACK_URL_ENV = "OPENCHAMBER_HOST_CALLBACK_URL";
var SERVICE_HOST_TIMEOUT_MS = 30000;
var SERVICE_SCHEDULE_IDLE_MS = 10 * 60000;
var MENTIONS_IDLE_MS = 10 * 60000;
class ServiceHostError extends Error {
  code;
  status;
  constructor(message, code, status) {
    super(message);
    this.name = "ServiceHostError";
    this.code = code;
    this.status = status;
  }
}
var createServiceHost = ({ env }) => {
  const call = async (method, input) => {
    const base = env[OPENCHAMBER_HOST_CALLBACK_URL_ENV];
    const token = env.OPENCHAMBER_SERVICE_TOKEN;
    if (!base || !token)
      throw new ServiceHostError("This service was not started by OpenChamber.", "HOST_UNAVAILABLE", 0);
    let response;
    try {
      response = await fetch(`${base.replace(/\/+$/, "")}${SERVICE_HOST_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, input }),
        signal: AbortSignal.timeout(SERVICE_HOST_TIMEOUT_MS)
      });
    } catch {
      throw new ServiceHostError("OpenChamber did not answer.", "HOST_UNAVAILABLE", 0);
    }
    const body = await response.json().catch(() => null);
    if (response.ok && body?.result !== undefined)
      return body.result;
    throw new ServiceHostError(body?.error?.message ?? `OpenChamber answered HTTP ${response.status}.`, body?.error?.code ?? "HOST_UNAVAILABLE", response.status);
  };
  return {
    sessions: {
      start: (input) => call("sessions.start", input),
      send: (sessionId, prompt) => call("sessions.send", { sessionId, prompt }),
      retry: (sessionId) => call("sessions.retry", { sessionId }),
      status: (sessionId) => call("sessions.status", { sessionId }),
      lastReply: (sessionId) => call("sessions.lastReply", { sessionId }),
      stop: (sessionId) => call("sessions.stop", { sessionId }),
      answerPermission: (sessionId, requestId, answer) => call("sessions.answerPermission", { sessionId, requestId, ...answer }),
      answerForm: (sessionId, formId, values, message) => call("sessions.answerForm", { sessionId, formId, values, ...message === undefined ? {} : { message } })
    },
    setInstructions: (directory, text) => call("instructions.set", { directory, text }),
    emit: (topic, data) => call("panels.emit", { topic, data }),
    readSettings: () => call("settings.read", {}).then(({ settings }) => settings),
    needsConfiguration: (message) => call("status.set", { needsConfiguration: message }),
    setMark: (target, mark) => call("marks.set", { target, mark })
  };
};
// node_modules/@openchamber/sdk/dist/file-editor.js
var patternExpressions = new Map;
// node_modules/@openchamber/sdk/dist/contract.js
var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
var GUEST_GENERATE_LATE_KEEP_MS = 60 * 60000;
var HOST_REQUEST_ERROR_CODES = [
  "HOST_UNAVAILABLE",
  "HOST_TIMEOUT",
  "HOST_REJECTED",
  "DISCONNECTED",
  "DISABLED",
  "BAD_PATH",
  "NO_INTEGRATION",
  "NO_SERVICE",
  "SERVICE_FAILED",
  "REQUEST_FAILED",
  "RESPONSE_TOO_LARGE",
  "NO_SESSION",
  "SESSION_BUSY",
  "NOT_GRANTED",
  "NO_DIRECTORY",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "DENIED",
  "NO_MODEL",
  "MODEL_FAILED",
  "UNSUPPORTED"
];
var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);
var HOST_PUSH_TYPES = new Set([
  "workspace",
  "shells",
  "ready",
  "directory",
  "session",
  "connection",
  "settings",
  "session-lifecycle",
  "item",
  "resolve",
  "action",
  "service-event",
  "status-control-event",
  "popover-closed",
  "file-open",
  "file-snapshot",
  "file-saved",
  "generate-late",
  "microphone-audio",
  "microphone-ended"
]);
// node_modules/@openchamber/sdk/dist/service-providers.js
var BROWSER_CONTROL_ACTIONS = [
  "browser.open",
  "browser.snapshot",
  "browser.click",
  "browser.type",
  "browser.select",
  "browser.scroll",
  "browser.back",
  "browser.forward",
  "browser.inspect",
  "browser.capture",
  "browser.resize",
  "browser.close"
];
var BROWSER_PROVIDER_IDLE_MS = 10 * 60000;
var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 60000;
var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 60000;
var TRACKER_PROVIDER_IDLE_MS = 10 * 60000;
var QUOTA_PROVIDER_IDLE_MS = 10 * 60000;
// node_modules/@openchamber/sdk/dist/service-surface.js
var SURFACE_CONTROLLERS = ["none", "agent", "user"];
var CONTROLLERS = new Set(SURFACE_CONTROLLERS);
// service/main.ts
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
var token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
if (!port || !token) {
  console.error("OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required");
  process.exit(1);
}
var LIMIT_DEFAULT = 40;
var LIMIT_MAX = 100;
var REFS_MAX = 200;
var FIELD = "\x1F";
var RECORD = "\x1E";
var SHA = /^[0-9a-f]{7,64}$/i;
var LOG_FORMAT = ["%H", "%P", "%an", "%aI", "%D", "%s"].join("%x1f") + "%x1e";
var SHOW_FORMAT = ["%H", "%P", "%an", "%ae", "%aI", "%s", "%b"].join("%x1f");
var MAX_DISCOVERED = 30;
var watchers = new Map;
var watchTimers = new Map;
var scheduleChangeEvent = (directory) => {
  const existing = watchTimers.get(directory);
  if (existing)
    clearTimeout(existing);
  watchTimers.set(directory, setTimeout(() => {
    watchTimers.delete(directory);
    createServiceHost({ env: process.env }).emit("git-changed", { directory }).catch((err) => {
      console.error("git-changed emit failed:", err);
    });
  }, 400));
};
var watchDirectory = (directory) => {
  if (watchers.has(directory))
    return;
  try {
    const watcher = fs.watch(directory, { recursive: true }, (_eventType, filename) => {
      if (filename && filename.split(path.sep).includes("node_modules"))
        return;
      scheduleChangeEvent(directory);
    });
    watchers.set(directory, watcher);
    watcher.on("error", () => {
      watchers.delete(directory);
      watcher.close();
    });
  } catch {}
};
var discoverNestedRepos = (root) => {
  const found = [];
  try {
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory())
      return found;
  } catch {
    return found;
  }
  const scan = (dir, depth) => {
    if (depth > 2)
      return;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.name || entry.name === ".git")
          continue;
        if (entry.name === "node_modules" || entry.name.startsWith("dist") || entry.name.includes(".min."))
          continue;
        if (entry.isDirectory() && !entry.name.startsWith(".")) {
          const child = path.join(dir, entry.name);
          try {
            if (found.length >= MAX_DISCOVERED)
              return;
            if (fs.existsSync(path.join(child, ".git"))) {
              found.push({ dir: child, label: entry.name });
              continue;
            }
          } catch {}
          scan(child, depth + 1);
        } else if (entry.isFile() && entry.name === ".git") {} else if (entry.isSymbolicLink()) {} else if (entry.name.startsWith(".")) {}
      }
    } catch {}
  };
  scan(root, 0);
  return found.slice(0, MAX_DISCOVERED).sort((a, b) => a.label.localeCompare(b.label));
};
var readBody = (req) => new Promise((resolve, reject) => {
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
  });
  req.on("end", () => resolve(body));
  req.on("error", reject);
});
var json = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};
var git = (directory, args) => new Promise((resolve) => {
  execFile("git", ["-C", directory, ...args], {
    timeout: 8000,
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" }
  }, (error, stdout, stderr) => {
    if (!error) {
      resolve({ ok: true, stdout });
      return;
    }
    if ("code" in error && error.code === "ENOENT") {
      resolve({ ok: false, failure: "no-git" });
      return;
    }
    if (/not a git repository/i.test(stderr)) {
      resolve({ ok: false, failure: "not-a-repo" });
      return;
    }
    if (/bad object|unknown revision|bad revision|ambiguous argument/i.test(stderr)) {
      resolve({ ok: false, failure: "unknown-commit" });
      return;
    }
    resolve({ ok: false, failure: "git-failed" });
  });
});
var failureStatus = (failure) => failure === "not-a-repo" || failure === "unknown-commit" ? 422 : 500;
var refKind = (full) => {
  if (full.startsWith("refs/heads/"))
    return { name: full.slice("refs/heads/".length), kind: "local" };
  if (full.startsWith("refs/remotes/")) {
    const name = full.slice("refs/remotes/".length);
    return name.endsWith("/HEAD") ? null : { name, kind: "remote" };
  }
  if (full.startsWith("refs/tags/"))
    return { name: full.slice("refs/tags/".length), kind: "tag" };
  return null;
};
var parseDecorations = (value) => {
  const refs = [];
  for (const raw of value.split(",").map((part) => part.trim()).filter(Boolean)) {
    if (raw === "HEAD")
      continue;
    const head = raw.startsWith("HEAD -> ");
    const full = head ? raw.slice("HEAD -> ".length) : raw.startsWith("tag: ") ? raw.slice("tag: ".length) : raw;
    const ref = refKind(full);
    if (!ref)
      continue;
    if (head)
      refs.unshift({ ...ref, head });
    else
      refs.push({ ...ref, head });
  }
  return refs;
};
var parseLog = (stdout) => stdout.split(RECORD).map((record) => record.replace(/^\n/, "")).filter(Boolean).map((record) => {
  const [hash = "", parents = "", author = "", date = "", decorations = "", subject = ""] = record.split(FIELD);
  return { hash, parents: parents.split(" ").filter(Boolean), author, date, refs: parseDecorations(decorations), subject };
});
var githubWebUrl = (remote) => {
  const match = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim());
  return match ? `https://github.com/${match[1]}/${match[2]}` : null;
};
var readRefs = async (directory) => {
  const listed = await git(directory, ["for-each-ref", `--count=${REFS_MAX}`, "--sort=-committerdate", "--format=%(refname)", "refs/heads", "refs/remotes", "refs/tags"]);
  if (!listed.ok)
    return listed;
  const branch = await git(directory, ["symbolic-ref", "--short", "-q", "HEAD"]);
  const upstream = await git(directory, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
  const remote = await git(directory, ["remote", "get-url", "origin"]);
  return { ok: true, value: {
    branch: branch.ok ? branch.stdout.trim() || null : null,
    upstream: upstream.ok ? upstream.stdout.trim() || null : null,
    github: remote.ok ? githubWebUrl(remote.stdout) : null,
    refs: listed.stdout.split(`
`).map((line) => refKind(line.trim())).filter((ref) => ref !== null)
  } };
};
var fullRefName = (ref) => ref.kind === "local" ? `refs/heads/${ref.name}` : ref.kind === "remote" ? `refs/remotes/${ref.name}` : `refs/tags/${ref.name}`;
var revisions = async (directory, mode, picked) => {
  if (mode === "all")
    return { ok: true, revisions: ["--branches", "--remotes", "--tags", "HEAD"] };
  const listed = await readRefs(directory);
  if (!listed.ok)
    return listed;
  const refs = listed.value;
  if (mode === "manual") {
    const wanted = new Set(picked);
    const chosen = refs.refs.filter((ref) => wanted.has(`${ref.kind}:${ref.name}`)).map(fullRefName);
    return { ok: true, revisions: chosen.length > 0 ? chosen : ["HEAD"] };
  }
  const upstream = refs.upstream ? refs.refs.find((ref) => ref.kind === "remote" && ref.name === refs.upstream) : undefined;
  return { ok: true, revisions: upstream ? ["HEAD", fullRefName(upstream)] : ["HEAD"] };
};
var readLog = async (directory, mode, picked, limit) => {
  const revs = await revisions(directory, mode, picked);
  if (!revs.ok)
    return { status: failureStatus(revs.failure), body: { error: revs.failure } };
  const log = await git(directory, ["log", "--topo-order", "--decorate=full", `--max-count=${limit}`, `--format=${LOG_FORMAT}`, ...revs.revisions, "--"]);
  if (!log.ok) {
    return log.failure === "unknown-commit" ? { status: 200, body: { commits: [], uncommitted: 0 } } : { status: failureStatus(log.failure), body: { error: log.failure } };
  }
  const status = await git(directory, ["status", "--porcelain=v1", "--untracked-files=no"]);
  const uncommitted = status.ok ? status.stdout.split(`
`).filter(Boolean).length : 0;
  return { status: 200, body: { commits: parseLog(log.stdout), uncommitted } };
};
var shortstat = (value) => ({
  files: Number(/(\d+) files? changed/.exec(value)?.[1] ?? 0),
  insertions: Number(/(\d+) insertions?\(\+\)/.exec(value)?.[1] ?? 0),
  deletions: Number(/(\d+) deletions?\(-\)/.exec(value)?.[1] ?? 0)
});
var readCommit = async (directory, sha) => {
  const shown = await git(directory, ["show", "--no-patch", `--format=${SHOW_FORMAT}`, sha, "--"]);
  if (!shown.ok)
    return { status: failureStatus(shown.failure), body: { error: shown.failure } };
  const [hash = "", parents = "", author = "", email = "", date = "", subject = "", body = ""] = shown.stdout.split(FIELD);
  const parentList = parents.split(" ").filter(Boolean);
  const firstParent = parentList[0];
  const stat = firstParent ? await git(directory, ["diff", "--shortstat", firstParent, hash, "--"]) : await git(directory, ["show", "--shortstat", "--format=", hash, "--"]);
  return {
    status: 200,
    body: { hash, parents: parentList, author, email, date, subject, body: body.trim(), ...shortstat(stat.ok ? stat.stdout : "") }
  };
};
var parseNumstat = (stdout) => {
  const map = new Map;
  for (const line of stdout.trim().split(`
`)) {
    if (!line)
      continue;
    const parts = line.split("\t");
    if (parts.length < 3)
      continue;
    const ins = parts[0];
    const del = parts[1];
    const raw = parts.slice(2).join("\t");
    const arrow = raw.indexOf(" -> ");
    const file = arrow >= 0 ? raw.slice(arrow + 4) : raw;
    if (!file)
      continue;
    map.set(file, {
      additions: ins === "-" ? null : Number.parseInt(ins, 10) || 0,
      deletions: del === "-" ? null : Number.parseInt(del, 10) || 0
    });
  }
  return map;
};
var parseNameStatus = (stdout) => {
  const map = new Map;
  for (const line of stdout.trim().split(`
`)) {
    if (!line)
      continue;
    const parts = line.split("\t");
    if (parts.length < 2)
      continue;
    const statusChar = parts[0][0];
    if (statusChar !== "A" && statusChar !== "M" && statusChar !== "R" && statusChar !== "C" && statusChar !== "D")
      continue;
    const file = (statusChar === "R" || statusChar === "C") && parts.length >= 3 ? parts[2] : parts[1];
    if (!file)
      continue;
    map.set(file, statusChar);
  }
  return map;
};
var readCommitFileChanges = async (directory, sha) => {
  if (!SHA.test(sha))
    return { status: 400, body: { error: "bad-request" } };
  const parentResult = await git(directory, ["rev-list", "--parents", "-n", "1", sha]);
  if (!parentResult.ok)
    return { status: failureStatus(parentResult.failure), body: { error: parentResult.failure } };
  const parentList = parentResult.stdout.trim().split(" ").slice(1).filter(Boolean);
  const firstParent = parentList[0];
  let statusOut;
  let numstatOut;
  if (parentList.length === 0) {
    statusOut = await git(directory, ["show", "--name-status", "--format=", sha, "--"]);
    numstatOut = await git(directory, ["show", "--numstat", "--format=", sha, "--"]);
  } else {
    statusOut = await git(directory, ["diff", "--name-status", `${firstParent}..${sha}`, "--"]);
    numstatOut = await git(directory, ["diff", "--numstat", `${firstParent}..${sha}`, "--"]);
  }
  if (!statusOut.ok)
    return { status: failureStatus(statusOut.failure), body: { error: statusOut.failure } };
  if (!numstatOut.ok)
    return { status: failureStatus(numstatOut.failure), body: { error: numstatOut.failure } };
  const statusMap = parseNameStatus(statusOut.stdout);
  const numstatMap = parseNumstat(numstatOut.stdout);
  const commitFiles = [];
  for (const [path2, status] of statusMap) {
    const counts = numstatMap.get(path2);
    commitFiles.push({ path: path2, status, additions: counts?.additions ?? null, deletions: counts?.deletions ?? null });
  }
  return { status: 200, body: { commitFiles } };
};
var readSingleFileDiff = async (directory, sha, file) => {
  if (!SHA.test(sha))
    return { status: 400, body: { error: "bad-request" } };
  if (file.includes("\x00") || file.includes(`
`) || file.startsWith("-"))
    return { status: 400, body: { error: "bad-request" } };
  const parentResult = await git(directory, ["rev-list", "--parents", "-n", "1", sha]);
  if (!parentResult.ok)
    return { status: failureStatus(parentResult.failure), body: { error: parentResult.failure } };
  const parentList = parentResult.stdout.trim().split(" ").slice(1).filter(Boolean);
  const firstParent = parentList[0];
  const diffOut = firstParent ? await git(directory, ["diff", `${firstParent}..${sha}`, "--", file]) : await git(directory, ["show", "--format=", sha, "--", file]);
  if (!diffOut.ok)
    return { status: failureStatus(diffOut.failure), body: { error: diffOut.failure } };
  return { status: 200, body: { diff: diffOut.stdout } };
};
var refsAtCommit = async (directory, sha) => {
  if (!SHA.test(sha))
    return { ok: false, failure: "bad-request" };
  const branches = await git(directory, ["branch", "-a", "--contains", sha]);
  if (!branches.ok)
    return branches;
  const tagsRaw = await git(directory, ["for-each-ref", "--contains", sha, "--format=%(refname)", "refs/tags"]);
  if (!tagsRaw.ok)
    return tagsRaw;
  const refs = [];
  for (const line of branches.stdout.split(`
`)) {
    const rawName = line.trim().replace(/^remotes\/|^\*/g, "").trim();
    if (!rawName)
      continue;
    const kind = line.includes("remotes/") ? "remote" : "local";
    refs.push({ name: rawName, kind });
  }
  for (const line of tagsRaw.stdout.split(`
`)) {
    const ref = refKind(line.trim());
    if (ref)
      refs.push(ref);
  }
  return { ok: true, refs };
};
var parseStatus = (xy) => {
  if (xy === "??")
    return "?";
  const index = xy[0];
  const work = xy[1];
  const s = index !== " " && index !== "?" ? index : work !== " " ? work : "?";
  if (s === "A" || s === "D" || s === "R" || s === "M")
    return s;
  return "?";
};
var readStatus = async (directory) => {
  const status = await git(directory, ["status", "--porcelain=v1", "--untracked-files=all"]);
  if (!status.ok)
    return { status: failureStatus(status.failure), body: { error: status.failure } };
  const diff = await git(directory, ["diff", "--numstat", "HEAD"]);
  const numstat = new Map;
  if (diff.ok) {
    for (const line of diff.stdout.split(`
`).filter(Boolean)) {
      const parts = line.split("\t");
      if (parts.length < 3)
        continue;
      const [ins, del, ...rest] = parts;
      const raw = rest.join("\t");
      const arrow = raw.indexOf(" -> ");
      const file = arrow >= 0 ? raw.slice(arrow + 4) : raw;
      numstat.set(file, {
        insertions: ins === "-" ? 0 : Number(ins) || 0,
        deletions: del === "-" ? 0 : Number(del) || 0
      });
    }
  }
  const files = [];
  for (const line of status.stdout.split(`
`).filter(Boolean)) {
    const xy = line.slice(0, 2);
    let file = line.slice(3);
    const arrow = file.indexOf(" -> ");
    if (arrow >= 0)
      file = file.slice(arrow + 4);
    if (!file)
      continue;
    const count = numstat.get(file) ?? { insertions: 0, deletions: 0 };
    files.push({ path: file, status: parseStatus(xy), insertions: count.insertions, deletions: count.deletions });
  }
  return { status: 200, body: { files } };
};
var mutationCheckoutRef = async (directory, targetName, kind) => {
  const refPath = kind === "tag" ? targetName : kind === "remote" ? `refs/remotes/${targetName}` : `refs/heads/${targetName}`;
  const result = await git(directory, ["checkout", refPath]);
  return result.ok ? { ok: true } : { status: failureStatus(result.failure), body: { error: result.failure } };
};
var mutationRevert = async (directory, sha) => {
  const result = await git(directory, ["revert", "--no-edit", sha]);
  return result.ok ? { ok: true } : { status: failureStatus(result.failure), body: { error: result.failure } };
};
var mutationCherryPick = async (directory, sha) => {
  const result = await git(directory, ["cherry-pick", "--no-edit", sha]);
  return result.ok ? { ok: true } : { status: failureStatus(result.failure), body: { error: result.failure } };
};
var mutationReset = async (directory, sha, mode) => {
  const result = await git(directory, ["reset", `--${mode}`, sha]);
  if (!result.ok)
    return { status: failureStatus(result.failure), body: { error: result.failure } };
  if (mode === "hard") {
    const clean = await git(directory, ["clean", "-fd"]);
    if (!clean.ok)
      return { status: failureStatus(clean.failure), body: { error: clean.failure } };
  }
  return { ok: true };
};
var parseLimit = (value) => {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, LIMIT_MAX) : LIMIT_DEFAULT;
};
var server = http.createServer(async (req, res) => {
  try {
    if (req.headers.authorization !== `Bearer ${token}`) {
      json(res, 401, { error: "unauthorized" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/health") {
      json(res, 200, { ok: true });
      return;
    }
    const directory = url.searchParams.get("directory") ?? "";
    if (path.isAbsolute(directory))
      watchDirectory(directory);
    if (req.method === "GET" && url.pathname === "/discover") {
      if (!path.isAbsolute(directory)) {
        json(res, 400, { error: "bad-request" });
        return;
      } else {
        const repos = discoverNestedRepos(directory);
        json(res, 200, { repositories: repos });
        return;
      }
    }
    if (req.method === "POST" && url.pathname === "/session-events") {
      let rawBody = "";
      try {
        rawBody = await readBody(req);
      } catch {
        json(res, 400, { ok: false, error: "bad-request" });
        return;
      }
      const request = readSessionEventRequest(rawBody);
      if (!request) {
        json(res, 400, { ok: false, error: "bad-request" });
        return;
      }
      if (request.event.type === "turn-finished") {
        try {
          const serviceHost = createServiceHost({ env: process.env });
          await serviceHost.emit("git-changed", { directory: request.event.project.directory });
        } catch (err) {
          console.error("session-events emit failed:", err);
        }
      }
      json(res, 200, { ok: true });
      return;
    }
    if (req.method === "POST" && url.pathname.startsWith("/mutation/")) {
      if (!path.isAbsolute(directory)) {
        json(res, 400, { error: "bad-request" });
        return;
      }
      const sha = url.searchParams.get("sha") ?? "";
      if (!SHA.test(sha)) {
        json(res, 400, { error: "bad-request" });
        return;
      }
      let result;
      switch (url.pathname) {
        case "/mutation/checkout-ref": {
          const targetName = url.searchParams.get("refName") ?? "";
          const kindRaw = url.searchParams.get("refKind");
          let kind = "local";
          if (["local", "remote", "tag"].includes(kindRaw))
            kind = kindRaw;
          if (!kind) {
            json(res, 400, { error: "bad-request" });
            return;
          }
          result = await mutationCheckoutRef(directory, targetName, kind);
          break;
        }
        case "/mutation/revert": {
          result = await mutationRevert(directory, sha);
          break;
        }
        case "/mutation/cherry-pick": {
          result = await mutationCherryPick(directory, sha);
          break;
        }
        case "/mutation/reset": {
          const modeRaw = url.searchParams.get("mode");
          let mode = "hard";
          if (modeRaw === "mixed")
            mode = "mixed";
          else if (modeRaw === "soft")
            mode = "soft";
          result = await mutationReset(directory, sha, mode);
          break;
        }
        default:
          json(res, 404, { error: "not-found" });
          return;
      }
      if ("status" in result) {
        json(res, result.status, result.body);
        return;
      }
      json(res, 200, { ok: true });
      return;
    }
    if (req.method === "GET" && url.pathname === "/status") {
      if (!path.isAbsolute(directory)) {
        json(res, 400, { error: "bad-request" });
        return;
      }
      const result = await readStatus(directory);
      json(res, result.status, result.body);
      return;
    }
    if (req.method === "GET" && url.pathname === "/git/ref-at") {
      const sha = url.searchParams.get("sha");
      if (sha && SHA.test(sha)) {
        const refs = await refsAtCommit(directory, sha);
        if (refs.ok) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ refs: refs.refs }));
          return;
        } else {
          json(res, failureStatus(refs.failure), { error: refs.failure });
          return;
        }
      } else {
        json(res, 400, { error: "bad-request" });
        return;
      }
    }
    if (req.method !== "GET" || !["/log", "/refs", "/commit", "/commit/files", "/commit/diff-file"].includes(url.pathname)) {
      json(res, 404, { error: "not-found" });
      return;
    }
    if (!path.isAbsolute(directory)) {
      json(res, 400, { error: "bad-request" });
      return;
    }
    const answer = async () => {
      if (url.pathname === "/refs") {
        const refs = await readRefs(directory);
        return refs.ok ? { status: 200, body: refs.value } : { status: failureStatus(refs.failure), body: { error: refs.failure } };
      }
      if (url.pathname === "/commit") {
        const sha = url.searchParams.get("sha") ?? "";
        return SHA.test(sha) ? readCommit(directory, sha) : { status: 400, body: { error: "bad-request" } };
      }
      if (url.pathname === "/commit/files") {
        const sha = url.searchParams.get("sha") ?? "";
        return SHA.test(sha) ? readCommitFileChanges(directory, sha) : { status: 400, body: { error: "bad-request" } };
      }
      if (url.pathname === "/commit/diff-file") {
        const sha = url.searchParams.get("sha") ?? "";
        const file = url.searchParams.get("file") ?? "";
        if (!SHA.test(sha) || !file)
          return { status: 400, body: { error: "bad-request" } };
        return readSingleFileDiff(directory, sha, file);
      }
      const picked = (url.searchParams.get("refs") ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
      return readLog(directory, url.searchParams.get("mode") ?? "auto", picked, parseLimit(url.searchParams.get("limit")));
    };
    answer().then(({ status, body }) => json(res, status, body)).catch((err) => {
      console.error("Server answer rejected:", err);
      json(res, 500, { error: "git-failed" });
    });
  } catch (err) {
    console.error("Server handler error:", err);
    json(res, 500, { error: "git-failed" });
  }
});
server.listen(port, "127.0.0.1");
