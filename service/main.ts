// Runs under the app's Node runtime, on 127.0.0.1, only reachable through the host proxy.
// Reads the history of the project the section shows. Read-only: every git call
// runs with optional locks off, so it never blocks the user's own git commands.
import { execFile } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import * as fs from 'node:fs';
import { createServiceHost, readSessionEventRequest } from '@openchamber/sdk';

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
if (!port || !token) {
  console.error('OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required');
  process.exit(1);
}

const LIMIT_DEFAULT = 40;
const LIMIT_MAX = 100;
const REFS_MAX = 200;
const FIELD = '\x1f';
const RECORD = '\x1e';
const SHA = /^[0-9a-f]{7,64}$/i;
// hash, parents, author, ISO date, decorations (full ref names), subject.
// No relative date here: a pre-formatted "%ar" string is a snapshot that can
// never tick, so both frames derive the label from the ISO timestamp instead.
const LOG_FORMAT = ['%H', '%P', '%an', '%aI', '%D', '%s'].join('%x1f') + '%x1e';
const SHOW_FORMAT = ['%H', '%P', '%an', '%ae', '%aI', '%s', '%b'].join('%x1f');

type RefKind = 'local' | 'remote' | 'tag';
type Ref = { name: string; kind: RefKind; head: boolean };
type Commit = { hash: string; parents: string[]; author: string; date: string; refs: Ref[]; subject: string };
type Refs = { branch: string | null; upstream: string | null; github: string | null; refs: { name: string; kind: RefKind }[] };
type CommitDetail = {
  hash: string; parents: string[]; author: string; email: string; date: string;
  subject: string; body: string; files: number; insertions: number; deletions: number;
};
type Failure = 'unauthorized' | 'not-found' | 'bad-request' | 'no-git' | 'not-a-repo' | 'unknown-commit' | 'git-failed';
type Answer =
  | { commits: Commit[]; uncommitted: number }
  | Refs
  | CommitDetail
  | { files: UncommittedFile[] }
  | { commitFiles: FileChangeStat[] }
  | { diff: string }
  | { error: Failure }
  | { ok: true }
  | { ok: false; error: Failure };
type GitResult = { ok: true; stdout: string } | { ok: false; failure: Failure };
type RefsResult = { ok: true; value: Refs } | { ok: false; failure: Failure };
type RevisionsResult = { ok: true; revisions: string[] } | { ok: false; failure: Failure };

type MutationResult = { ok: true } | { status: number; body: Answer };
type CheckoutRefsResult = { ok: true; refs: { name: string; kind: RefKind }[] } | { ok: false; failure: Failure };

type UncommittedFile = { path: string; status: 'M' | 'A' | 'D' | 'R' | '?'; insertions: number; deletions: number };
type FileChangeStat = { path: string; status: 'A' | 'M' | 'R' | 'C' | 'D'; additions: number | null; deletions: number | null };
type DiscoveredRepo = {
  dir: string; // absolute path of the working tree to operate on with `git -C`
  label: string; // user-visible name, usually the basename of dir when below project root
};

const MAX_DISCOVERED = 30;

// Watch working trees to push `git-changed` events in real time. Started lazily
// for any directory the panel asks about; debounced to coalesce bursts.
const watchers = new Map<string, fs.FSWatcher>();
const watchTimers = new Map<string, NodeJS.Timeout>();

const scheduleChangeEvent = (directory: string) => {
  const existing = watchTimers.get(directory);
  if (existing) clearTimeout(existing);
  watchTimers.set(directory, setTimeout(() => {
    watchTimers.delete(directory);
    void createServiceHost({ env: process.env }).emit('git-changed', { directory }).catch((err) => {
      console.error('git-changed emit failed:', err);
    });
  }, 400));
};

const watchDirectory = (directory: string) => {
  if (watchers.has(directory)) return;
  try {
    const watcher = fs.watch(directory, { recursive: true }, (_eventType, filename) => {
      if (filename && filename.split(path.sep).includes('node_modules')) return;
      scheduleChangeEvent(directory);
    });
    watchers.set(directory, watcher);
    watcher.on('error', () => {
      watchers.delete(directory);
      watcher.close();
    });
  } catch {
    // Unwatchable directory (e.g. permission denied) — the 2s poll remains as fallback.
  }
};

const discoverNestedRepos = (root: string): DiscoveredRepo[] => {
  const found: DiscoveredRepo[] = [];

  try {
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) return found;
  } catch {
    return found;
  }

  const scan = (dir: string, depth: number): void => {
    if (depth > 2) return;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.name || entry.name === '.git') continue; // avoid scanning the top-level `.git`
        if (entry.name === 'node_modules' || entry.name.startsWith('dist') || entry.name.includes('.min.')) continue;
        if (entry.isDirectory() && !entry.name.startsWith('.')) {
          const child = path.join(dir, entry.name);
          try {
            if (found.length >= MAX_DISCOVERED) return;
            // Check whether the child is its own git working tree.
            if (fs.existsSync(path.join(child, '.git'))) {
              found.push({ dir: child, label: entry.name });
              continue; // do not recurse into discovered repo.
            }
          } catch {}
          scan(child, depth + 1);
        } else if (entry.isFile() && entry.name === '.git') {
          // Rare case: direct file .git inside project child is a worktree reference;
          // still the parent directory is its working tree, but we only look at directories for now.
        } else if (entry.isSymbolicLink()) {
          // Skip symlinks to avoid infinite loops.
        } else if (entry.name.startsWith('.')) {
          // Skip other hidden entries including worktree `.git/**` directories.
        }
      }
    } catch {}
  };

  scan(root, 0);
  return found.slice(0, MAX_DISCOVERED).sort((a, b) => a.label.localeCompare(b.label));
};

const readBody = (req: http.IncomingMessage): Promise<string> => new Promise((resolve, reject) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => resolve(body));
  req.on('error', reject);
});

const json = (res: http.ServerResponse, status: number, body: Answer | { repositories?: DiscoveredRepo[] }): void => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

const git = (directory: string, args: string[]): Promise<GitResult> => new Promise((resolve) => {
  execFile('git', ['-C', directory, ...args], {
    timeout: 8_000,
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
  }, (error, stdout, stderr) => {
    if (!error) { resolve({ ok: true, stdout }); return; }
    if ('code' in error && error.code === 'ENOENT') { resolve({ ok: false, failure: 'no-git' }); return; }
    if (/not a git repository/i.test(stderr)) { resolve({ ok: false, failure: 'not-a-repo' }); return; }
    if (/bad object|unknown revision|bad revision|ambiguous argument/i.test(stderr)) { resolve({ ok: false, failure: 'unknown-commit' }); return; }
    resolve({ ok: false, failure: 'git-failed' });
  });
});

const failureStatus = (failure: Failure): number => (failure === 'not-a-repo' || failure === 'unknown-commit' ? 422 : 500);

const refKind = (full: string): { name: string; kind: RefKind } | null => {
  if (full.startsWith('refs/heads/')) return { name: full.slice('refs/heads/'.length), kind: 'local' };
  if (full.startsWith('refs/remotes/')) {
    const name = full.slice('refs/remotes/'.length);
    return name.endsWith('/HEAD') ? null : { name, kind: 'remote' };
  }
  if (full.startsWith('refs/tags/')) return { name: full.slice('refs/tags/'.length), kind: 'tag' };
  return null;
};

// `%D` with --decorate=full: "HEAD -> refs/heads/main, refs/remotes/origin/main, tag: refs/tags/v1".
const parseDecorations = (value: string): Ref[] => {
  const refs: Ref[] = [];
  for (const raw of value.split(',').map((part) => part.trim()).filter(Boolean)) {
    if (raw === 'HEAD') continue;
    const head = raw.startsWith('HEAD -> ');
    const full = head ? raw.slice('HEAD -> '.length) : raw.startsWith('tag: ') ? raw.slice('tag: '.length) : raw;
    const ref = refKind(full);
    if (!ref) continue;
    // The checked-out branch leads its row.
    if (head) refs.unshift({ ...ref, head });
    else refs.push({ ...ref, head });
  }
  return refs;
};

const parseLog = (stdout: string): Commit[] => stdout.split(RECORD).map((record) => record.replace(/^\n/, '')).filter(Boolean).map((record) => {
  const [hash = '', parents = '', author = '', date = '', decorations = '', subject = ''] = record.split(FIELD);
  return { hash, parents: parents.split(' ').filter(Boolean), author, date, refs: parseDecorations(decorations), subject };
});

const githubWebUrl = (remote: string): string | null => {
  const match = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim());
  return match ? `https://github.com/${match[1]}/${match[2]}` : null;
};

const readRefs = async (directory: string): Promise<RefsResult> => {
  const listed = await git(directory, ['for-each-ref', `--count=${REFS_MAX}`, '--sort=-committerdate', '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags']);
  if (!listed.ok) return listed;
  const branch = await git(directory, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const upstream = await git(directory, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
  const remote = await git(directory, ['remote', 'get-url', 'origin']);
  return { ok: true, value: {
    branch: branch.ok ? branch.stdout.trim() || null : null,
    upstream: upstream.ok ? upstream.stdout.trim() || null : null,
    github: remote.ok ? githubWebUrl(remote.stdout) : null,
    refs: listed.stdout.split('\n').map((line) => refKind(line.trim())).filter((ref): ref is { name: string; kind: RefKind } => ref !== null),
  } };
};

const fullRefName = (ref: { name: string; kind: RefKind }): string => (
  ref.kind === 'local' ? `refs/heads/${ref.name}` : ref.kind === 'remote' ? `refs/remotes/${ref.name}` : `refs/tags/${ref.name}`
);

/** Which history to walk. Manual names are matched against refs that really exist, never passed through as given. */
const revisions = async (directory: string, mode: string, picked: string[]): Promise<RevisionsResult> => {
  if (mode === 'all') return { ok: true, revisions: ['--branches', '--remotes', '--tags', 'HEAD'] };
  const listed = await readRefs(directory);
  if (!listed.ok) return listed;
  const refs = listed.value;
  if (mode === 'manual') {
    const wanted = new Set(picked);
    const chosen = refs.refs.filter((ref) => wanted.has(`${ref.kind}:${ref.name}`)).map(fullRefName);
    return { ok: true, revisions: chosen.length > 0 ? chosen : ['HEAD'] };
  }
  const upstream = refs.upstream ? refs.refs.find((ref) => ref.kind === 'remote' && ref.name === refs.upstream) : undefined;
  return { ok: true, revisions: upstream ? ['HEAD', fullRefName(upstream)] : ['HEAD'] };
};

const readLog = async (directory: string, mode: string, picked: string[], limit: number): Promise<{ status: number; body: Answer }> => {
  const revs = await revisions(directory, mode, picked);
  if (!revs.ok) return { status: failureStatus(revs.failure), body: { error: revs.failure } };
  const log = await git(directory, ['log', '--topo-order', '--decorate=full', `--max-count=${limit}`, `--format=${LOG_FORMAT}`, ...revs.revisions, '--']);
  if (!log.ok) {
    // A repository without commits has no HEAD yet; that is a real, empty history.
    return log.failure === 'unknown-commit' ? { status: 200, body: { commits: [], uncommitted: 0 } } : { status: failureStatus(log.failure), body: { error: log.failure } };
  }
  const status = await git(directory, ['status', '--porcelain=v1', '--untracked-files=no']);
  const uncommitted = status.ok ? status.stdout.split('\n').filter(Boolean).length : 0;
  return { status: 200, body: { commits: parseLog(log.stdout), uncommitted } };
};

type Stat = Pick<CommitDetail, 'files' | 'insertions' | 'deletions'>;

const shortstat = (value: string): Stat => ({
  files: Number(/(\d+) files? changed/.exec(value)?.[1] ?? 0),
  insertions: Number(/(\d+) insertions?\(\+\)/.exec(value)?.[1] ?? 0),
  deletions: Number(/(\d+) deletions?\(-\)/.exec(value)?.[1] ?? 0),
});

const readCommit = async (directory: string, sha: string): Promise<{ status: number; body: Answer }> => {
  const shown = await git(directory, ['show', '--no-patch', `--format=${SHOW_FORMAT}`, sha, '--']);
  if (!shown.ok) return { status: failureStatus(shown.failure), body: { error: shown.failure } };
  const [hash = '', parents = '', author = '', email = '', date = '', subject = '', body = ''] = shown.stdout.split(FIELD);
  const parentList = parents.split(' ').filter(Boolean);
  // Merges are measured against their first parent, the way a PR reads them.
  const firstParent = parentList[0];
  const stat = firstParent
    ? await git(directory, ['diff', '--shortstat', firstParent, hash, '--'])
    : await git(directory, ['show', '--shortstat', '--format=', hash, '--']);
  return {
    status: 200,
    body: { hash, parents: parentList, author, email, date, subject, body: body.trim(), ...shortstat(stat.ok ? stat.stdout : '') },
  };
};

/** Parse `git diff --numstat` output into a path → { additions, deletions } map.
 *  Binary files report `-	-`, which become null counts. Rename output may carry
 *  an `old -> new` arrow in the path column; the new path is the key. */
const parseNumstat = (stdout: string): Map<string, { additions: number | null; deletions: number | null }> => {
  const map = new Map<string, { additions: number | null; deletions: number | null }>();
  for (const line of stdout.trim().split('\n')) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const ins = parts[0]!;
    const del = parts[1]!;
    const raw = parts.slice(2).join('\t');
    const arrow = raw.indexOf(' -> ');
    const file = arrow >= 0 ? raw.slice(arrow + 4) : raw;
    if (!file) continue;
    map.set(file, {
      additions: ins === '-' ? null : Number.parseInt(ins, 10) || 0,
      deletions: del === '-' ? null : Number.parseInt(del, 10) || 0,
    });
  }
  return map;
};

/** Parse `git diff --name-status` output into a path → status map.
 *  Rename/copy rows carry three columns (`R100\told\tnew`); the new path is the key,
 *  matching what `--numstat` reports for the same change. */
const parseNameStatus = (stdout: string): Map<string, 'A' | 'M' | 'R' | 'C' | 'D'> => {
  const map = new Map<string, 'A' | 'M' | 'R' | 'C' | 'D'>();
  for (const line of stdout.trim().split('\n')) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 2) continue;
    const statusChar = parts[0]![0];
    if (statusChar !== 'A' && statusChar !== 'M' && statusChar !== 'R' && statusChar !== 'C' && statusChar !== 'D') continue;
    // For rename/copy, use the new path (the third column) so it matches numstat.
    const file = (statusChar === 'R' || statusChar === 'C') && parts.length >= 3 ? parts[2]! : parts[1]!;
    if (!file) continue;
    map.set(file, statusChar);
  }
  return map;
};

/** List the files a commit changed. Merges are measured against their first parent
 *  (the same convention `/commit` uses for its shortstat); root commits compare
 *  against the empty tree via `git show`. */
const readCommitFileChanges = async (directory: string, sha: string): Promise<{ status: number; body: Answer }> => {
  if (!SHA.test(sha)) return { status: 400, body: { error: 'bad-request' } };

  const parentResult = await git(directory, ['rev-list', '--parents', '-n', '1', sha]);
  if (!parentResult.ok) return { status: failureStatus(parentResult.failure), body: { error: parentResult.failure } };
  const parentList = parentResult.stdout.trim().split(' ').slice(1).filter(Boolean);
  const firstParent = parentList[0];

  let statusOut: GitResult;
  let numstatOut: GitResult;
  if (parentList.length === 0) {
    statusOut = await git(directory, ['show', '--name-status', '--format=', sha, '--']);
    numstatOut = await git(directory, ['show', '--numstat', '--format=', sha, '--']);
  } else {
    statusOut = await git(directory, ['diff', '--name-status', `${firstParent}..${sha}`, '--']);
    numstatOut = await git(directory, ['diff', '--numstat', `${firstParent}..${sha}`, '--']);
  }
  if (!statusOut.ok) return { status: failureStatus(statusOut.failure), body: { error: statusOut.failure } };
  if (!numstatOut.ok) return { status: failureStatus(numstatOut.failure), body: { error: numstatOut.failure } };

  // name-status is authoritative for the file list and each status; numstat
  // supplies the line counts. Binary files have `-	-` counts and stay null.
  const statusMap = parseNameStatus(statusOut.stdout);
  const numstatMap = parseNumstat(numstatOut.stdout);
  const commitFiles: FileChangeStat[] = [];
  for (const [path, status] of statusMap) {
    const counts = numstatMap.get(path);
    commitFiles.push({ path, status, additions: counts?.additions ?? null, deletions: counts?.deletions ?? null });
  }
  return { status: 200, body: { commitFiles } };
};

/** Unified diff of one file in one commit, measured the same way as
 *  `readCommitFileChanges` (first parent for merges, empty tree for roots).
 *  An empty string means the file is not part of the commit. */
const readSingleFileDiff = async (directory: string, sha: string, file: string): Promise<{ status: number; body: Answer }> => {
  if (!SHA.test(sha)) return { status: 400, body: { error: 'bad-request' } };
  if (file.includes('\0') || file.includes('\n') || file.startsWith('-')) return { status: 400, body: { error: 'bad-request' } };

  const parentResult = await git(directory, ['rev-list', '--parents', '-n', '1', sha]);
  if (!parentResult.ok) return { status: failureStatus(parentResult.failure), body: { error: parentResult.failure } };
  const parentList = parentResult.stdout.trim().split(' ').slice(1).filter(Boolean);
  const firstParent = parentList[0];

  const diffOut = firstParent
    ? await git(directory, ['diff', `${firstParent}..${sha}`, '--', file])
    : await git(directory, ['show', '--format=', sha, '--', file]);
  if (!diffOut.ok) return { status: failureStatus(diffOut.failure), body: { error: diffOut.failure } };
  return { status: 200, body: { diff: diffOut.stdout } };
};

const refsAtCommit = async (directory: string, sha: string): Promise<CheckoutRefsResult> => {
  if (!SHA.test(sha)) return { ok: false, failure: 'bad-request' };
  const branches = await git(directory, ['branch', '-a', '--contains', sha]);
  if (!branches.ok) return branches as CheckoutRefsResult;

  const tagsRaw = await git(directory, ['for-each-ref', '--contains', sha, '--format=%(refname)', 'refs/tags']);
  if (!tagsRaw.ok) return tagsRaw as CheckoutRefsResult;

  const refs: { name: string; kind: RefKind }[] = [];
  for (const line of branches.stdout.split('\n')) {
    const rawName = line.trim().replace(/^remotes\/|^\*/g, '').trim();
    if (!rawName) continue;
    const kind: RefKind = line.includes('remotes/') ? 'remote' : 'local';
    refs.push({ name: rawName, kind });
  }

  for (const line of tagsRaw.stdout.split('\n')) {
    const ref = refKind(line.trim());
    if (ref) refs.push(ref);
  }

  return { ok: true, refs };
};

const parseStatus = (xy: string): 'M' | 'A' | 'D' | 'R' | '?' => {
  if (xy === '??') return '?';
  const index = xy[0];
  const work = xy[1];
  const s = index !== ' ' && index !== '?' ? index : work !== ' ' ? work : '?';
  if (s === 'A' || s === 'D' || s === 'R' || s === 'M') return s;
  return '?';
};

const readStatus = async (directory: string): Promise<{ status: number; body: Answer }> => {
  const status = await git(directory, ['status', '--porcelain=v1', '--untracked-files=all']);
  if (!status.ok) return { status: failureStatus(status.failure), body: { error: status.failure } };
  const diff = await git(directory, ['diff', '--numstat', 'HEAD']);
  const numstat = new Map<string, { insertions: number; deletions: number }>();
  if (diff.ok) {
    for (const line of diff.stdout.split('\n').filter(Boolean)) {
      const parts = line.split('\t');
      if (parts.length < 3) continue;
      const [ins, del, ...rest] = parts;
      const raw = rest.join('\t');
      const arrow = raw.indexOf(' -> ');
      const file = arrow >= 0 ? raw.slice(arrow + 4) : raw;
      numstat.set(file, {
        insertions: ins === '-' ? 0 : Number(ins) || 0,
        deletions: del === '-' ? 0 : Number(del) || 0,
      });
    }
  }
  const files: UncommittedFile[] = [];
  for (const line of status.stdout.split('\n').filter(Boolean)) {
    const xy = line.slice(0, 2);
    let file = line.slice(3);
    const arrow = file.indexOf(' -> ');
    if (arrow >= 0) file = file.slice(arrow + 4);
    if (!file) continue;
    const count = numstat.get(file) ?? { insertions: 0, deletions: 0 };
    files.push({ path: file, status: parseStatus(xy), insertions: count.insertions, deletions: count.deletions });
  }
  return { status: 200, body: { files } };
};

const mutationCheckoutRef = async (directory: string, targetName: string, kind: RefKind): Promise<MutationResult> => {
  const refPath = kind === 'tag' ? targetName : (kind === 'remote' ? `refs/remotes/${targetName}` : `refs/heads/${targetName}`);
  const result = await git(directory, ['checkout', refPath]);
  return result.ok ? { ok: true } : { status: failureStatus(result.failure), body: { error: result.failure } };
};

const mutationRevert = async (directory: string, sha: string): Promise<MutationResult> => {
  const result = await git(directory, ['revert', '--no-edit', sha]);
  return result.ok ? { ok: true } : { status: failureStatus(result.failure), body: { error: result.failure } };
};

const mutationCherryPick = async (directory: string, sha: string): Promise<MutationResult> => {
  const result = await git(directory, ['cherry-pick', '--no-edit', sha]);
  return result.ok ? { ok: true } : { status: failureStatus(result.failure), body: { error: result.failure } };
};

const mutationReset = async (directory: string, sha: string, mode: 'hard' | 'mixed' | 'soft'): Promise<MutationResult> => {
  const result = await git(directory, ['reset', `--${mode}`, sha]);
  if (!result.ok) return { status: failureStatus(result.failure), body: { error: result.failure } };
  // A hard reset leaves untracked files behind; "捨棄所有更變" means removing them too.
  // Ignored files are kept (git clean without -x).
  if (mode === 'hard') {
    const clean = await git(directory, ['clean', '-fd']);
    if (!clean.ok) return { status: failureStatus(clean.failure), body: { error: clean.failure } };
  }
  return { ok: true };
};

const parseLimit = (value: string | null): number => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, LIMIT_MAX) : LIMIT_DEFAULT;
};

const server = http.createServer(async (req, res) => {
  try {
    if (req.headers.authorization !== `Bearer ${token}`) {
      json(res, 401, { error: 'unauthorized' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/health') {
      json(res, 200, { ok: true });
      return;
    }
    const directory = url.searchParams.get('directory') ?? '';
    if (path.isAbsolute(directory)) watchDirectory(directory);

    if (req.method === 'GET' && url.pathname === '/discover') {
      if (!path.isAbsolute(directory)) {
        json(res, 400, { error: 'bad-request' }); return;
      } else {
        const repos = discoverNestedRepos(directory);
        json(res, 200, { repositories: repos }); return;
      }
    }

    if (req.method === 'POST' && url.pathname === '/session-events') {
      // The host posts one request per subscribed session event (see contributes.sessionEvents).
      // A turn-finished may have landed a commit, so push a change event to the frames.
      let rawBody = '';
      try { rawBody = await readBody(req); } catch { json(res, 400, { ok: false, error: 'bad-request' }); return; }
      const request = readSessionEventRequest(rawBody);
      if (!request) { json(res, 400, { ok: false, error: 'bad-request' }); return; }
      if (request.event.type === 'turn-finished') {
        try {
          const serviceHost = createServiceHost({ env: process.env });
          await serviceHost.emit('git-changed', { directory: request.event.project.directory });
        } catch (err) {
          // The push is best-effort; the 2s poll is the floor. Do not fail the delivery.
          console.error('session-events emit failed:', err);
        }
      }
      json(res, 200, { ok: true }); return;
    }

    if (req.method === 'POST' && url.pathname.startsWith('/mutation/')) {
      if (!path.isAbsolute(directory)) { json(res, 400, { error: 'bad-request' }); return; }
      const sha = url.searchParams.get('sha') ?? '';
      if (!SHA.test(sha)) { json(res, 400, { error: 'bad-request' }); return; }

      let result: MutationResult;
      switch (url.pathname) {
        case '/mutation/checkout-ref': {
          const targetName = url.searchParams.get('refName') ?? '';
          const kindRaw = url.searchParams.get('refKind') as string;
          let kind: RefKind | null = 'local';
          if (['local', 'remote', 'tag'].includes(kindRaw)) kind = kindRaw as RefKind;
          if (!kind) { json(res, 400, { error: 'bad-request' }); return; }
          result = await mutationCheckoutRef(directory, targetName, kind);
          break;
        }
        case '/mutation/revert': { result = await mutationRevert(directory, sha); break; }
        case '/mutation/cherry-pick': { result = await mutationCherryPick(directory, sha); break; }
        case '/mutation/reset': {
          const modeRaw = url.searchParams.get('mode');
          let mode: 'hard' | 'mixed' | 'soft' = 'hard';
          if (modeRaw === 'mixed') mode = 'mixed'; else if (modeRaw === 'soft') mode = 'soft';
          result = await mutationReset(directory, sha, mode);
          break;
        }
        default: json(res, 404, { error: 'not-found' }); return;
      }

      if ('status' in result) { json(res, (result as { status: number; body: Answer }).status, (result as { status: number; body: Answer }).body); return; }
      json(res, 200, { ok: true }); return;
    }

    if (req.method === 'GET' && url.pathname === '/status') {
      if (!path.isAbsolute(directory)) { json(res, 400, { error: 'bad-request' }); return; }
      const result = await readStatus(directory);
      json(res, result.status, result.body); return;
    }

    if (req.method === 'GET' && url.pathname === '/git/ref-at') {
      const sha = url.searchParams.get('sha');
      if (sha && SHA.test(sha)) {
        const refs = await refsAtCommit(directory, sha);
        if (refs.ok) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ refs: refs.refs })); return; }
        else { json(res, failureStatus(refs.failure), { error: refs.failure as Failure }); return; }
      } else { json(res, 400, { error: 'bad-request' }); return; }
    }

    if (req.method !== 'GET' || !['/log', '/refs', '/commit', '/commit/files', '/commit/diff-file'].includes(url.pathname)) {
      json(res, 404, { error: 'not-found' }); return;
    }
    if (!path.isAbsolute(directory)) { json(res, 400, { error: 'bad-request' }); return; }
    const answer = async (): Promise<{ status: number; body: Answer }> => {
      if (url.pathname === '/refs') {
        const refs = await readRefs(directory);
        return refs.ok ? { status: 200, body: refs.value } : { status: failureStatus(refs.failure), body: { error: refs.failure } };
      }
      if (url.pathname === '/commit') {
        const sha = url.searchParams.get('sha') ?? '';
        return SHA.test(sha) ? readCommit(directory, sha) : { status: 400, body: { error: 'bad-request' } };
      }
      if (url.pathname === '/commit/files') {
        const sha = url.searchParams.get('sha') ?? '';
        return SHA.test(sha) ? readCommitFileChanges(directory, sha) : { status: 400, body: { error: 'bad-request' } };
      }
      if (url.pathname === '/commit/diff-file') {
        const sha = url.searchParams.get('sha') ?? '';
        const file = url.searchParams.get('file') ?? '';
        if (!SHA.test(sha) || !file) return { status: 400, body: { error: 'bad-request' } };
        return readSingleFileDiff(directory, sha, file);
      }
      const picked = (url.searchParams.get('refs') ?? '').split(',').map((entry) => entry.trim()).filter(Boolean);
      return readLog(directory, url.searchParams.get('mode') ?? 'auto', picked, parseLimit(url.searchParams.get('limit')));
    };
    void answer().then(({ status, body }) => json(res, status, body)).catch((err) => {
      console.error('Server answer rejected:', err); json(res, 500, { error: 'git-failed' });
    });
  } catch (err) {
    console.error('Server handler error:', err); json(res, 500, { error: 'git-failed' });
  }
});

server.listen(port, '127.0.0.1');
