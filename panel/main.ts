// Git Graph Panel: an independent, full-window commit graph view.
// Similar to status section but without host header controls or popovers; 
// it has its own mode tabs and refresh button, and renders a larger graph.

import { connectHost, HostRequestError } from '@openchamber/sdk';
import { applyHostReady, mountButton, mountTabs } from '@openchamber/sdk/ui';

import { layoutGraph } from '../status/graph.ts';
import { STYLE, drawRail, drawRowGraph, element, graphWidth, refBadge, type RefKind } from '../status/view.ts';
import { absoluteDate, relativeTime } from '../status/time.ts';

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('Missing root');
const style = document.createElement('style');
style.textContent = STYLE;
document.head.append(style);
host.onReady((context) => {
  applyHostReady(context, document.documentElement);
});

// ----- Service answers, parsed at the boundary -----

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isString = (value: unknown): value is string => typeof value === 'string';
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isInteger = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
const SHA = /^[a-f0-9]{7,64}$/i;
const refKindSchema = (value: string): value is 'local' | 'remote' | 'tag' => value === 'local' || value === 'remote' || value === 'tag';

const parseLog = (value: unknown): { commits: { hash: string; parents: string[]; author: string; date: string; subject: string; refs: { name: string; kind: 'local' | 'remote' | 'tag'; head: boolean }[] }[]; uncommitted: number } | null => {
  if (!isRecord(value)) return null;
  const commits = value.commits;
  if (!Array.isArray(commits)) return null;
  const parsedCommits: { hash: string; parents: string[]; author: string; date: string; subject: string; refs: { name: string; kind: 'local' | 'remote' | 'tag'; head: boolean }[] }[] = [];
  for (const c of commits) {
    if (!isRecord(c)) continue;
    if (typeof c.hash !== 'string' || !SHA.test(c.hash)) continue;
    if (!Array.isArray(c.parents)) continue;
    let validParents = true;
    for (const p of c.parents) {
      if (typeof p === 'string' && SHA.test(p)) continue;
      validParents = false;
      break;
    }
    if (!validParents) continue;
    if (typeof c.author !== 'string' || typeof c.date !== 'string' || typeof c.subject !== 'string') continue;
    if (!Array.isArray(c.refs)) continue;
    let validRefs = true;
    for (const ref of c.refs) {
      if (!isRecord(ref)) { validRefs = false; break; }
      if (typeof ref.name !== 'string' || typeof ref.kind !== 'string' || refKindSchema(ref.kind) === false || typeof ref.head !== 'boolean') { validRefs = false; break; }
    }
    if (!validRefs) continue;
    parsedCommits.push({ hash: c.hash, parents: c.parents, author: c.author, date: c.date, subject: c.subject, refs: c.refs.map((ref) => ({ name: ref.name, kind: ref.kind, head: ref.head })) });
  }
  const uncommitted = isInteger(value.uncommitted) && value.uncommitted >= 0 ? value.uncommitted : NaN;
  if (Number.isNaN(uncommitted)) return null;
  return { commits: parsedCommits, uncommitted };
};

const refsSchema = (value: unknown): { branch: string | null; upstream: string | null; github: string | null; refs: { name: string; kind: 'local' | 'remote' | 'tag' }[] } | null => {
  if (!isRecord(value)) return null;
  if (value.branch !== null && typeof value.branch !== 'string') return null;
  if (value.upstream !== null && typeof value.upstream !== 'string') return null;
  if (value.github !== null && (typeof value.github !== 'string' || !/^https:\/\/github\.com\//.test(value.github))) return null;
  const refs = value.refs;
  if (!Array.isArray(refs)) return null;
  for (const ref of refs) {
    if (!isRecord(ref)) return null;
    if (typeof ref.name !== 'string' || typeof ref.kind !== 'string' || refKindSchema(ref.kind) === false) return null;
  }
  return { branch: value.branch ?? null, upstream: value.upstream ?? null, github: value.github ?? null, refs: refs.map((ref) => ({ name: ref.name, kind: ref.kind })) };
};

type UncommittedFile = { path: string; status: 'M' | 'A' | 'D' | 'R' | '?'; insertions: number; deletions: number };

const statusSchema = (value: unknown): { files: UncommittedFile[] } | null => {
  if (!isRecord(value)) return null;
  const files = value.files;
  if (!Array.isArray(files)) return null;
  const parsed: UncommittedFile[] = [];
  for (const file of files) {
    if (!isRecord(file)) return null;
    if (typeof file.path !== 'string' || !file.path) return null;
    if (typeof file.status !== 'string' || !['M', 'A', 'D', 'R', '?'].includes(file.status)) return null;
    const insertions = isInteger(file.insertions) && file.insertions >= 0 ? file.insertions : 0;
    const deletions = isInteger(file.deletions) && file.deletions >= 0 ? file.deletions : 0;
    parsed.push({ path: file.path, status: file.status as UncommittedFile['status'], insertions, deletions });
  }
  return { files: parsed };
};

const detailSchema = (value: unknown): { hash: string; parents: string[]; author: string; email: string; date: string; subject: string; body: string; files: number; insertions: number; deletions: number } | null => {
  if (!isRecord(value)) return null;
  if (typeof value.hash !== 'string' || !SHA.test(value.hash)) return null;
  if (!Array.isArray(value.parents)) return null;
  for (const p of value.parents) {
    if (typeof p === 'string' && SHA.test(p)) continue;
    return null;
  }
  if (typeof value.author !== 'string') return null;
  if (typeof value.email !== 'string') return null;
  if (typeof value.date !== 'string') return null;
  if (typeof value.subject !== 'string') return null;
  if (typeof value.body !== 'string') return null;
  if (typeof value.files !== 'number' || !Number.isInteger(value.files) || value.files < 0) return null;
  if (typeof value.insertions !== 'number' || !Number.isInteger(value.insertions) || value.insertions < 0) return null;
  if (typeof value.deletions !== 'number' || !Number.isInteger(value.deletions) || value.deletions < 0) return null;
  return { hash: value.hash, parents: value.parents, author: value.author, email: value.email, date: value.date, subject: value.subject, body: value.body, files: value.files, insertions: value.insertions, deletions: value.deletions };
};

const commitFilesSchema = (value: unknown): { commitFiles: FileChangeStat[] } | null => {
  if (!isRecord(value)) return null;
  const files = value.commitFiles;
  if (!Array.isArray(files)) return null;
  const parsed: FileChangeStat[] = [];
  for (const file of files) {
    if (!isRecord(file)) return null;
    if (typeof file.path !== 'string' || !file.path) return null;
    if (typeof file.status !== 'string' || !['A', 'M', 'R', 'C', 'D'].includes(file.status)) return null;
    const additions = file.additions === null || isInteger(file.additions) ? file.additions : null;
    const deletions = file.deletions === null || isInteger(file.deletions) ? file.deletions : null;
    parsed.push({ path: file.path, status: file.status as FileChangeStat['status'], additions, deletions });
  }
  return { commitFiles: parsed };
};

const fileDiffSchema = (value: unknown): { diff: string } | null => {
  if (!isRecord(value)) return null;
  if (typeof value.diff !== 'string') return null;
  return { diff: value.diff };
};

const failureSchema = (value: unknown): value is { error: string } => isRecord(value) && isString(value.error);
const modeSchema = (value: string): value is 'auto' | 'all' | 'manual' => value === 'auto' || value === 'all' || value === 'manual';
type DiscoveredRepo = { dir: string; label: string };

const discoveredSchema = (value: unknown): { repositories: DiscoveredRepo[] } | null => {
  if (!isRecord(value)) return null;
  const repos = value.repositories;
  if (!Array.isArray(repos)) return null;
  for (const repo of repos) {
    if (!isRecord(repo)) return null;
    const dir = repo.dir;
    const label = repo.label;
    if (typeof dir !== 'string' || !/[a-z]:\\/i.test(dir) && !dir.startsWith('/') || typeof label !== 'string') return null;
  }
  return { repositories: repos.map((repo) => ({ dir: repo.dir, label: repo.label })) };
};

type Failure = 'unauthorized' | 'not-found' | 'bad-request' | 'no-git' | 'not-a-repo' | 'unknown-commit' | 'git-failed';

const askRaw = async <T>(path: string, query: Record<string, string>, schema?: (value: unknown) => T | null): Promise< { error?: Failure; value?: T } > => {
  let result;
  try { result = await host.serviceRequest({ method: 'GET', path, query }); } catch (error) {
    return { error: 'git-failed' };
  }
  let body;
  try { body = JSON.parse(result.body); } catch { return { error: 'git-failed' }; }
  if (failureSchema(body)) return { error: body.error as Failure };
  const parsed = schema ? schema(body) : (body as T);
  if (!parsed && !(parsed === null || parsed === false)) return { error: 'git-failed' };
  return { value: (parsed === null || parsed === false) ? (null as any) : (parsed as T) };
};

type Commit = { hash: string; parents: string[]; author: string; date: string; subject: string; refs: { name: string; kind: 'local' | 'remote' | 'tag'; head: boolean }[] };
type Refs = { branch: string | null; upstream: string | null; github: string | null; refs: { name: string; kind: 'local' | 'remote' | 'tag' }[] };
type Detail = { hash: string; parents: string[]; author: string; email: string; date: string; subject: string; body: string; files: number; insertions: number; deletions: number };
type Mode = 'auto' | 'all' | 'manual';
type DetailState = { status: 'loading' } | { status: 'ready'; detail: Detail } | { status: 'error'; message: string };
type FileChangeStat = { path: string; status: 'A' | 'M' | 'R' | 'C' | 'D'; additions: number | null; deletions: number | null };

type MutationResult = { ok?: boolean; error?: string } | null;

type MutationNotice = { sha: string; message: string; tone: 'error' | 'success' };
let mutationNotice: MutationNotice | null = null;
// A hard reset is destructive, so it is armed first and confirmed by a second click.
// The pending sha lives at module level so it survives the 2s poll re-renders,
// exactly like the other mutation state.
let hardResetPending: string | null = null;
type CheckoutPending = { sha: string; refsAtCommit?: Array<{ name: string; kind: RefKind }>; targetIndex: number } | null;
let checkoutPendingState: CheckoutPending = null;


class ServiceFailure extends Error {}

const describeFailure = (code: string): string => {
  if (code === 'not-a-repo') return 'This project is not a git repository.';
  if (code === 'no-git') return 'git is not installed on the OpenChamber host.';
  if (code === 'unknown-commit') return 'That commit is no longer in this repository.';
  return 'Could not read the git history.';
};

const ask = async <T>(path: string, query: Record<string, string>, schema: (value: unknown) => T | null): Promise<T> => {
  let result;
  try {
    result = await host.serviceRequest({ method: 'GET', path, query });
  } catch (error) {
    throw new ServiceFailure(error instanceof HostRequestError && error.code === 'NO_SERVICE'
      ? 'Allow the local service for this extension in Settings → Extensions.'
      : 'Could not reach the local git service.');
  }
  let body: unknown;
  try { body = JSON.parse(result.body); } catch { throw new ServiceFailure('The git service answered with something unexpected.'); }
  if (failureSchema(body)) throw new ServiceFailure((body as { error: string }).error === 'unknown-commit' ? 'That commit is no longer in this repository.' : describeFailure((body as { error: string }).error));
  const parsed = schema(body);
  if (!parsed) throw new ServiceFailure('The git service answered with something unexpected.');
  return parsed;
};

const doMutation = async (path: string, query: Record<string, string>, shaForError: string, successMessage: string): Promise<void> => {
  mutationNotice = null;
  checkoutPendingState = null;
  try {
    const result = await host.serviceRequest({ method: 'POST', path, query });
    let body; try { body = JSON.parse(result.body); } catch { throw new ServiceFailure('The git service answered with something unexpected.'); }
    if (failureSchema(body)) throw new ServiceFailure((body as { error: string }).error || 'Git operation could not be completed.');
    if ((body as MutationResult)?.ok !== true) throw new ServiceFailure((body as { error?: string }).error || 'Git operation failed.');
    mutationNotice = { sha: shaForError, message: successMessage, tone: 'success' };
  } catch (e) {
    const message = e instanceof ServiceFailure ? e.message : 'Could not execute the git operation.';
    mutationNotice = { sha: shaForError, message, tone: 'error' };
  } finally {
    render();
  }
};

const fetchCheckoutRefs = async (sha: string, useDirectory?: string | null): Promise<void> => {
  checkoutPendingState = { sha, targetIndex: 0 };
  render();
  const dir = useDirectory !== undefined ? (useDirectory === '' ? directory : useDirectory) : (selectedGitDir || directory);
  if (!dir) return;
  try {
    const result = await host.serviceRequest({ method: 'GET', path: '/git/ref-at', query: { directory: dir, sha } });
    let body; try { body = JSON.parse(result.body); } catch { throw new ServiceFailure('Unexpected refs response.'); }
    if ((body as Record<string, unknown>)['refs']) {
      checkoutPendingState = { sha, refsAtCommit: (body as any).refs, targetIndex: 0 };
    } else if (failureSchema(body)) { throw new ServiceFailure((body as any).error); }
    else if ((body as MutationResult)?.ok === true) { /* no-op */ }
  } catch (e) {
    mutationNotice = { sha, message: e instanceof ServiceFailure ? e.message : 'Could not get refs for checkout.', tone: 'error' };
  }
};

const doCheckout = async (sha: string, targetName: string, kind: RefKind): Promise<void> => {
  await doMutation('/mutation/checkout-ref', { directory: (selectedGitDir || directory!)!, sha, refName: targetName, refKind: kind }, sha, `Checked out ${targetName}.`);
  await load().catch(() => undefined);
  render(); // 強制 re-render：mutation 後 commit 清單可能相同，early-return 會跳過畫面更新
};

const doRevert = async (sha: string): Promise<void> => {
  await doMutation('/mutation/revert', { directory: (selectedGitDir || directory!)!, sha }, sha, `Reverted ${sha.slice(0, 7)}.`);
  await load().catch(() => undefined);
  render();
};

const doCherryPick = async (sha: string): Promise<void> => {
  await doMutation('/mutation/cherry-pick', { directory: (selectedGitDir || directory!)!, sha }, sha, `Cherry-picked ${sha.slice(0, 7)}.`);
  await load().catch(() => undefined);
  render();
};

const doReset = async (sha: string, mode: 'hard' | 'mixed' | 'soft'): Promise<void> => {
  await doMutation('/mutation/reset', { directory: (selectedGitDir || directory!)!, sha, mode }, sha, `Reset to ${sha.slice(0, 7)} (${mode}).`);
  await load().catch(() => undefined);
  render(); // hard reset 後 branch 指標移動，commit 清單可能相同，early-return 會讓畫面停在舊狀態
};

// ----- State -----

let directory: string | null = null; // host's open project root (use this for discovery scanning)
let selectedGitDir: string | null = null; // chosen nested git repo working tree. Auto-selected from discovered repos if set.
let discoveredRepos: DiscoveredRepo[] | null = null;

let locale = 'en';
let mode: Mode = 'all';
let picked = new Set<string>();
let refs: Refs | null = null;
let commits: Commit[] = [];
let uncommitted = 0;
let uncommittedFiles: UncommittedFile[] = [];
let dirtyExpanded = true;
let note: string | null = 'Loading commits…';
let openHash: string | null = null;
let preferencesError: string | null = null;
let deviceStorageSupported = false;

let details = new Map<string, DetailState>();
let generation = 0;

// File list / diff overlay state. The overlay lives inside the open detail card;
// these module-level fields survive poll re-renders so the overlay stays open
// while the commit is still in the list (a commit leaving the list clears it).
let commitFilesData: FileChangeStat[] | null = null;
let activeFileListHash: string | null = null;
let activeFileDiffPath: string | null = null;
let activeFileDiffData: string | null = null;

// ----- File list / diff overlay -----

const fetchCommitFiles = async (sha: string): Promise<FileChangeStat[] | null> => {
  const dir = selectedGitDir || directory;
  if (!dir) return null;
  try {
    const result = await ask('/commit/files', { directory: dir, sha }, commitFilesSchema);
    return result.commitFiles;
  } catch { return null; }
};

const fetchFileDiff = async (sha: string, path: string): Promise<string | null> => {
  const dir = selectedGitDir || directory;
  if (!dir || !path) return null;
  try {
    const result = await ask('/commit/diff-file', { directory: dir, sha, file: path }, fileDiffSchema);
    return result.diff;
  } catch { return null; }
};

const clearFileOverlay = () => {
  activeFileListHash = null;
  activeFileDiffPath = null;
  activeFileDiffData = null;
  commitFilesData = null;
};

const createFileRow = (file: FileChangeStat, sha: string): HTMLElement => {
  const row = element('div', 'file-list-row');
  const statusCol = element('span', 'file-list-status');
  if (file.status === 'A') { statusCol.textContent = '+'; statusCol.classList.add('add'); }
  else if (file.status === 'M') { statusCol.textContent = 'M'; statusCol.classList.add('mod'); }
  else if (file.status === 'R' || file.status === 'C') { statusCol.textContent = file.status === 'R' ? 'R→' : 'C'; statusCol.classList.add('moved'); }
  else if (file.status === 'D') { statusCol.textContent = '−'; statusCol.classList.add('mod'); }
  else { statusCol.textContent = '?'; statusCol.style.color = 'var(--oc-muted)'; }

  const pathEl = element('span', 'file-list-path', file.path);
  pathEl.title = file.path;

  const statsEl = element('span', 'file-list-stats');
  const addText = file.additions !== null ? `+${file.additions}` : '';
  const delText = file.deletions !== null ? `−${file.deletions}` : '';
  if (addText) statsEl.classList.add('add');
  if (delText) statsEl.classList.add('del');
  statsEl.textContent = [addText, delText].filter(Boolean).join(' ');

  row.append(statusCol, pathEl, statsEl);
  row.addEventListener('click', () => {
    activeFileDiffPath = file.path;
    activeFileDiffData = null;
    void showFileDiff(sha, file.path);
  });
  return row;
};

const renderFileListOverlay = (card: HTMLElement, sha: string) => {
  const oldOverlay = card.querySelector('[data-file-overlay]');
  if (oldOverlay) oldOverlay.remove();

  const overlay = element('div', 'file-list-overlay');
  overlay.setAttribute('data-file-overlay', sha);

  const header = element('div', 'file-list-header');
  const titleSpan = element('span', 'file-list-header-title');
  const closeBtn = document.createElement('button');
  closeBtn.className = 'file-list-close';
  closeBtn.title = 'Close file list';
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', () => {
    clearFileOverlay();
    render();
  });

  const body = element('div', 'file-list-body');
  overlay.append(header, body);

  if (commitFilesData && commitFilesData.length > 0) {
    titleSpan.textContent = `Files changed (${commitFilesData.length})`;
    header.append(titleSpan, closeBtn);
    for (const file of commitFilesData) {
      body.append(createFileRow(file, sha));
    }
  } else {
    titleSpan.textContent = commitFilesData === null ? 'Failed to load files' : 'No file changes';
    header.append(titleSpan, closeBtn);
    const note = element('div', 'file-list-row');
    note.style.color = 'var(--oc-muted)';
    note.textContent = commitFilesData === null ? 'Could not load the file list.' : 'No changes detected.';
    body.append(note);
  }

  card.append(overlay);
};

const renderFileDiffOverlay = (card: HTMLElement, sha: string, path: string, diffText: string | null) => {
  const oldOverlay = card.querySelector('[data-file-overlay]');
  if (oldOverlay) oldOverlay.remove();

  const overlay = element('div', 'file-list-overlay');
  overlay.setAttribute('data-file-overlay', sha);

  const header = element('div', 'file-diff-header');
  const fileLabel = element('span', 'file-diff-header-title', path);
  fileLabel.title = path;
  const backBtn = document.createElement('button');
  backBtn.className = 'file-diff-close';
  backBtn.title = 'Back to files list';
  backBtn.textContent = '✕';
  backBtn.addEventListener('click', () => {
    activeFileDiffPath = null;
    activeFileDiffData = null;
    renderFileListOverlay(card, sha);
  });
  header.append(fileLabel, backBtn);

  const body = element('div', 'file-diff-body');
  overlay.append(header, body);

  if (diffText === null) {
    const note = element('div', 'file-list-row');
    note.style.color = 'var(--oc-muted)';
    note.textContent = 'Could not load the diff.';
    body.append(note);
  } else {
    const pre = document.createElement('pre');
    const lines = diffText.replace(/\r\n/g, '\n').split('\n');
    for (const line of lines) {
      // Skip diff header/metadata lines that are not content changes
      if (/^(diff |index |--- |\+\+\+ |new file|deleted file|similarity |rename )/i.test(line)) continue;
      if (/^[+-]/.test(line) && line.length > 1) {
        const p = element('span', 'patch-line ' + (line[0] === '+' ? 'add' : 'del'), line);
        pre.appendChild(p);
      } else if (line) {
        const p = element('span', 'patch-line ctx', line);
        pre.appendChild(p);
      }
    }
    body.append(pre);
  }

  card.append(overlay);
};

const showFilesOverlay = async (card: HTMLElement, sha: string) => {
  // Remove the old overlay and show a loading state first.
  const oldOverlay = card.querySelector('[data-file-overlay]');
  if (oldOverlay) oldOverlay.remove();

  activeFileListHash = sha;
  activeFileDiffPath = null;
  activeFileDiffData = null;

  const overlay = element('div', 'file-list-overlay');
  overlay.setAttribute('data-file-overlay', sha);
  const header = element('div', 'file-list-header');
  header.append(element('span', 'file-list-header-title', 'Loading…'));
  const body = element('div', 'file-list-body');
  overlay.append(header, body);
  card.append(overlay);

  commitFilesData = await fetchCommitFiles(sha);

  // The user may have closed the overlay, or the commit may have left the list
  // while we were fetching; in either case, drop the result.
  if (activeFileListHash !== sha) return;

  renderFileListOverlay(card, sha);
};

const showFileDiff = async (sha: string, path: string) => {
  const card = root.querySelector<HTMLElement>('.commit.open .card');
  if (!card) return;

  // Show a loading state inside the existing overlay.
  const oldOverlay = card.querySelector('[data-file-overlay]');
  if (oldOverlay) {
    const body = oldOverlay.querySelector('.file-diff-body');
    if (body) body.replaceChildren(element('div', 'file-list-row', 'Loading diff…'));
  }

  const diffText = await fetchFileDiff(sha, path);
  if (activeFileListHash !== sha || activeFileDiffPath !== path) return;

  activeFileDiffData = diffText;
  renderFileDiffOverlay(card, sha, path, diffText);
};

const POLL_INTERVAL_MS = 2_000;
let pollTimer: number | null = null;

const clearPollTimer = () => {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
};

const commitsEqual = (a: Commit[], b: Commit[]): boolean => a.length === b.length && a.every((c, i) => {
  const d = b[i];
  if (!d || c.hash !== d.hash) return false;
  const rc = [...c.refs].sort((x, y) => x.name.localeCompare(y.name));
  const rd = [...d.refs].sort((x, y) => x.name.localeCompare(y.name));
  return rc.length === rd.length && rc.every((r, j) => r.name === rd[j]?.name && r.kind === rd[j]?.kind && r.head === rd[j]?.head);
});

const startPolling = () => {
  if (!directory) {
    clearPollTimer();
    return;
  }
  clearPollTimer();
  pollTimer = window.setInterval(() => {
    if (!directory) return;
    void load().catch(() => undefined);
  }, POLL_INTERVAL_MS);
};

const stopStatus = () => {
  clearPollTimer();
};

const refKey = (ref: { name: string; kind: RefKind }) => `${ref.kind}:${ref.name}`;

// Storage keys are capped at 128 characters, so a project is named by a hash of its path.
const prefsKey = (dir: string): string => {
  let hash = 2166136261;
  for (let index = 0; index < dir.length; index++) hash = Math.imul(hash ^ dir.charCodeAt(index), 16777619);
  return `prefs:${(hash >>> 0).toString(36)}`;
};

const storageOptions = () => deviceStorageSupported ? { scope: 'device' as const } : undefined;

const reportPreferencesError = (message: string) => {
  preferencesError = message;
  render();
};

const savePrefs = () => {
  if (!directory) return;
  void host.storage.set(prefsKey(directory), { mode, picked: [...picked].slice(0, 50) }, storageOptions()).catch(() => {
    reportPreferencesError('Could not save display preferences.');
  });
};

const loadPrefs = async (dir: string, useDeviceStorage: boolean) => {
  let value: unknown;
  try {
    value = await host.storage.get(prefsKey(dir), useDeviceStorage ? { scope: 'device' } : undefined);
  } catch {
    if (directory === dir && deviceStorageSupported === useDeviceStorage) {
      reportPreferencesError('Could not load display preferences. Keeping the current view.');
    }
    return;
  }
  if (directory !== dir || deviceStorageSupported !== useDeviceStorage) return;
  if (value === undefined) {
    mode = 'auto';
    picked = new Set();
    preferencesError = null;
    return;
  }
  if (!isRecord(value)) {
    reportPreferencesError('Saved display preferences are invalid. Keeping the current view.');
    return;
  }
  const storedMode = value.mode;
  const storedPicked = value.picked;
  if (typeof storedMode !== 'string' || !modeSchema(storedMode)) {
    reportPreferencesError('Saved display preferences are invalid. Keeping the current view.');
    return;
  }
  if (!Array.isArray(storedPicked)) {
    reportPreferencesError('Saved display preferences are invalid. Keeping the current view.');
    return;
  }
  const validPicked = storedPicked.filter((item): item is string => typeof item === 'string');
  mode = storedMode;
  picked = new Set(validPicked.slice(0, 50));
};

// ----- Loading / Discovery -----

const attemptDiscovery = async (): Promise<DiscoveredRepo[] | null> => {
  const raw = await askRaw('/discover', { directory: directory! });
  if (raw.error === 'not-a-repo' || raw.error) return null;
  const parsed = discoveredSchema(raw.value ?? { repositories: [] });
  if (!parsed || !Array.isArray(parsed.repositories)) return null;
  discoveredRepos = parsed.repositories;
  // Auto-select the first found repo instead of forcing user to choose from a button list.
  const firstRepo = parsed.repositories[0];
  if (firstRepo) {
    selectedGitDir = firstRepo.dir;
    note = null; // allow graph and repo selector to render.
  } else {
    selectedGitDir = null;
    note = null; // falls through to fallback message in load.
  }
  commits = []; refs = null; openHash = null; details.clear();
  clearPollTimer();
  return parsed.repositories.length > 0 ? discoveredRepos : null;
};

const dirForGit = (): string | null => selectedGitDir || directory;

const loadDetailAt = async (hash: string, useDirectory?: string | null) => {
  const known = details.get(hash)?.status;
  if (known === 'ready' || known === 'loading') return;
  const dir = useDirectory !== undefined ? useDirectory : (selectedGitDir || directory);
  if (!dir) return;

  details.set(hash, { status: 'loading' });
  render(); // 先顯示載入中 placeholder，建立已展開的卡片容器。

  try {
    const detail = await ask('/commit', { directory: dir, sha: hash }, detailSchema);
    details.set(hash, { status: 'ready', detail });

    // 如果仍展開同一筆 commit，只在該卡片內更新內容，避免全頁重繪閃爍。
    const currentOpen = openHash === hash && commits.some(c => c.hash === hash);
    if (currentOpen) updateOpenedDetailsCard(hash);

  } catch (error) {
    details.set(hash, { status: 'error', message: error instanceof ServiceFailure ? error.message : 'Could not read this commit.' });

    const currentOpen = openHash === hash && commits.some(c => c.hash === hash);
    if (currentOpen) updateOpenedDetailsCard(hash);
  }
};

const updateOpenedDetailsCard = (hash: string) => {
  const detailsRow = root.querySelector<HTMLElement>(`.commit.open .details`);
  if (!detailsRow) return;
  const card = detailsRow.querySelector<HTMLElement>('.card');
  if (!card) return;
  const commit = commits.find(c => c.hash === hash);
  if (!commit) return;
  card.replaceChildren();
  renderDetail(card, commit);
};

const load = async () => {
  const current = ++generation;
  if (!directory) {
    commits = []; note = 'Open a project to see its commits.'; render();
    clearPollTimer();
    return;
  }

  const useDirectory = selectedGitDir || directory;
  if (commits.length === 0 && !selectedGitDir) note = 'Loading commits…';

  try {
    const [nextRefs, log, statusResult] = await Promise.all([
      ask('/refs', { directory: useDirectory! }, refsSchema),
      ask('/log', { directory: useDirectory!, mode, refs: [...picked].join(','), limit: '40' }, parseLog),
      ask('/status', { directory: useDirectory! }, statusSchema).catch(() => ({ files: [] })),
    ]);
    if (current !== generation) return;

    const oldCommits = [...commits];
    const prevUncommitted = uncommitted;

    refs = nextRefs;
    commits = log.commits;
    uncommitted = mode === 'manual' ? 0 : log.uncommitted;
    uncommittedFiles = uncommitted > 0 ? statusResult.files : [];

    const noContentChange = commitsEqual(oldCommits, log.commits) && prevUncommitted === uncommitted;

    if (noContentChange) {
      // 內容沒有變化，保留現有狀態並跳過 re-render，避免不必要的閃爍。
      // 但相對時間標籤會隨牆鐘前進，就地更新文字即可，不需要重建 DOM。
      updateTimeLabels();
      return; // 現有的 poll timer 繼續從上次成功的載入運作
    }

    note = commits.length === 0 && discoveredRepos === null ? 'No commits yet.' : null;

    // 只清理已不在當前 commit list 的詳細資料，保留仍存在的細節狀態，避免卡片重新載入造成的閃爍。
    const commitHashes = new Set(commits.map(c => c.hash));
    for (const [hash] of details) { if (!commitHashes.has(hash)) details.delete(hash); }

    if (openHash && !commits.some((commit) => commit.hash === openHash)) {
      openHash = null;
      clearFileOverlay();
    } else if (openHash && details.get(openHash)?.status !== 'ready') {
      void loadDetailAt(openHash);
    }

    // Clear the file overlay state if the commit is no longer in the list
    // (e.g. after a reset moved the branch pointer past it).
    if (activeFileListHash && !commitHashes.has(activeFileListHash)) {
      clearFileOverlay();
    }

    startPolling();
  } catch (error) {
    if (current !== generation) return;
    commits = []; openHash = null; details.clear();
    let message: string | null = error instanceof ServiceFailure ? error.message : 'Could not read the git history.';
    // If the failure is "not-a-repo" and discovery has not already been attempted, try scanning subdirectories.
    if (message === 'This project is not a git repository.' && selectedGitDir === null) {
      const repos = await attemptDiscovery();
      if (repos && discoveredRepos) {
        // Auto-selected the first repo; fetch its history immediately so the graph appears without pressing Refresh.
        await load();
        return; // new load will render when it completes.
      } else {
        note = message;
      }
    } else if (selectedGitDir !== null) {
      // Failure on the selected nested repo is a user-facing error message.
      note = message;
    } else {
      // No selected repo, no discovered repos, or other failures show the message directly.
      note = message;
    }
  }
  render();
};

// ----- Header: mode toggles, refresh, manual ref picker -----

const bar = element('div', 'bar');
const picker = element('div', 'picker');
const preferencesNotice = element('div', 'note');
const list = element('div', 'panel-list');
root.append(bar, picker, preferencesNotice, list);

const setMode = (nextValue: string) => {
  if (!modeSchema(nextValue)) return;
  if (nextValue === mode) return;
  mode = nextValue;
  tabs.update({ activeId: mode });
  savePrefs();
  void load();
};

const tabs = mountTabs(bar, {
  items: [{ id: 'auto', label: 'Auto' }, { id: 'all', label: 'All' }, { id: 'manual', label: 'Manual' }],
  activeId: mode,
  onChange: setMode,
});
bar.append(element('span', 'grow'));
const refresh = mountButton(bar, { label: 'Refresh', variant: 'ghost', size: 'xs', onClick: () => { void load(); } });

const renderPicker = () => {
  picker.replaceChildren();
  picker.hidden = mode !== 'manual';
  if (mode !== 'manual' || !refs) return;
  const choices = refs.refs.filter((ref) => ref.kind !== 'tag').slice(0, 40);
  for (const kind of ['local', 'remote'] as const) {
    const group = choices.filter((ref) => ref.kind === kind);
    if (group.length === 0) continue;
    picker.append(element('div', 'picker-group', kind === 'local' ? 'Branches' : 'Remote branches'));
    for (const ref of group) {
      const checkbox = document.createElement('label');
      checkbox.style.cssText = 'font-size: 11px; display: flex; align-items: center; gap: 4px;';
      const input = document.createElement('input');
      input.type = 'radio';
      const key = refKey(ref);
      input.name = 'manual-ref';
      input.checked = picked.has(key) && picked.size === 1;
      input.addEventListener('change', () => {
        if (input.checked) picked = new Set([key]); else picked = new Set();
        savePrefs();
        void load();
      });
      checkbox.append(input, element('span', '', ref.name));
      picker.append(checkbox);
    }
  }
};

// ----- Rows -----

// Relative labels advance with the wall clock, so each rendered row carries
// its ISO timestamp in a data attribute and this pass recomputes the text on
// every poll tick. Only changed text nodes are written, which keeps the
// anti-flicker contract: no re-render, just in-place updates.
const updateTimeLabels = () => {
  for (const meta of list.querySelectorAll<HTMLElement>('.meta[data-ts]')) {
    const author = meta.dataset.author ?? '';
    const next = `${author} · ${relativeTime(meta.dataset.ts ?? '')}`;
    if (meta.textContent !== next) meta.textContent = next;
  }
  const when = list.querySelector<HTMLElement>('.commit.open .card .row[data-ts]');
  if (when) {
    const iso = when.dataset.ts ?? '';
    const next = `${relativeTime(iso)} · ${absoluteDate(iso, locale)}`;
    if (when.textContent !== next) when.textContent = next;
  }
};

const renderDetail = (card: HTMLElement, commit: Commit) => {
  const state = details.get(commit.hash);
  if (!state || state.status === 'loading') { card.append(element('div', 'row', 'Loading details…')); return; }
  if (state.status === 'error') { card.append(element('div', 'error', state.message)); return; }
  const { detail } = state;
  card.append(element('div', 'full', detail.subject));
  if (detail.body) card.append(element('div', 'body', detail.body));
  const who = element('div', 'row', `${detail.author} <${detail.email}>`);
  const when = element('div', 'row', `${relativeTime(detail.date)} · ${absoluteDate(detail.date, locale)}`);
  when.dataset.ts = detail.date;
  const stats = element('div', 'row');
  const filesChangedElem = element('span', detail.files > 0 ? 'file-list-trigger' : '', `${detail.files} ${detail.files === 1 ? 'file' : 'files'} changed`);
  if (detail.files > 0) {
    filesChangedElem.title = 'View changed files and their diffs';
    filesChangedElem.addEventListener('click', () => {
      void showFilesOverlay(card, detail.hash);
    });
  }
  stats.append(
    filesChangedElem,
    element('span', 'add', `+${detail.insertions}`),
    element('span', 'del', `−${detail.deletions}`),
  );
  const hashRow = element('div', 'row');
  hashRow.append(element('code', '', detail.hash.slice(0, 10)));
  const copy = document.createElement('button');
  copy.className = 'port';
  copy.type = 'button';
  copy.textContent = 'Copy hash';
  copy.title = 'Copy commit hash';
  copy.addEventListener('click', () => {
    void host.writeClipboard(detail.hash).then(() => {
      copy.textContent = 'Copied';
      setTimeout(() => copy.textContent = 'Copy hash', 1500);
    }).catch(() => copy.textContent = 'Copy failed');
  });
  const actions = element('div', 'actions');
  const status = element('div', mutationNotice && mutationNotice.tone === 'error' ? 'error' : '');
  if (mutationNotice && mutationNotice.sha === commit.hash) {
    status.textContent = mutationNotice.message;
    if (mutationNotice.tone === 'success') status.style.color = 'var(--oc-success-text)';
  }
  const openDiff = document.createElement('button');
  openDiff.className = 'port';
  openDiff.type = 'button';
  openDiff.textContent = 'Open diff';
  openDiff.title = 'Open the commit diff in the Diff view';
  openDiff.addEventListener('click', () => {
    status.textContent = '';
    void host.openCommit(detail.hash).catch(() => { status.textContent = 'Could not open the diff.'; });
  });
  actions.append(openDiff);
  const github = refs?.github;
  if (github) {
    const githubBtn = document.createElement('button');
    githubBtn.className = 'port';
    githubBtn.type = 'button';
    githubBtn.textContent = 'Open on GitHub';
    githubBtn.title = 'Open on GitHub';
    githubBtn.addEventListener('click', () => {
      void host.openUrl(`${github}/commit/${detail.hash}`).catch(() => { status.textContent = 'Could not open the link.'; });
    });
    actions.append(githubBtn);
  }

  const mutationControls = element('div', 'actions');
  const checkoutBtn = document.createElement('button');
  checkoutBtn.className = 'port';
  checkoutBtn.type = 'button';
  checkoutBtn.textContent = 'Checkout branch/tag...';
  checkoutBtn.title = 'Show refs that point to this commit and switch to one of them';
  checkoutBtn.addEventListener('click', () => { void fetchCheckoutRefs(detail.hash); });
  mutationControls.append(checkoutBtn);

  const revertBtn = document.createElement('button');
  revertBtn.className = 'port';
  revertBtn.type = 'button';
  revertBtn.textContent = 'Revert commit';
  revertBtn.title = 'Revert this commit on the current branch and auto-commit';
  revertBtn.addEventListener('click', () => { void doRevert(detail.hash); });
  mutationControls.append(revertBtn);

  const cherryPickBtn = document.createElement('button');
  cherryPickBtn.className = 'port';
  cherryPickBtn.type = 'button';
  cherryPickBtn.textContent = 'Cherry-pick commit';
  cherryPickBtn.title = 'Apply this commit to the current branch and auto-commit';
  cherryPickBtn.addEventListener('click', () => { void doCherryPick(detail.hash); });
  mutationControls.append(cherryPickBtn);

  // A native window.confirm is blocked in the sandboxed frame and gives no
  // feedback, so the destructive hard reset uses an inline two-step
  // confirmation instead: the first click arms it, the second runs it.
  if (hardResetPending === detail.hash) {
    const confirmBox = element('div', 'reset-popover');
    confirmBox.style.display = 'flex';
    const warn = element('div', '', 'Hard reset 將捨棄所有未提交變更（含未追蹤檔，ignored 檔除外）並移動 branch 指標，此操作無法復原。');
    warn.style.cssText = 'font-size:11px;color:var(--oc-warning-text);';
    const row = element('div', 'actions');
    const go = document.createElement('button');
    go.className = 'port';
    go.type = 'button';
    go.textContent = '確認 Hard reset';
    go.title = 'Discard uncommitted changes and move branch pointer to this commit';
    go.style.color = 'var(--oc-error-text)';
    go.addEventListener('click', () => {
      hardResetPending = null;
      void doReset(detail.hash, 'hard');
    });
    const cancel = document.createElement('button');
    cancel.className = 'port';
    cancel.type = 'button';
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => {
      hardResetPending = null;
      render();
    });
    row.append(go, cancel);
    confirmBox.append(warn, row);
    mutationControls.append(confirmBox);
  } else {
    const resetTitle = document.createElement('span') as HTMLSpanElement;
    resetTitle.style.cssText = 'font-size:11px;margin-right:6px;';
    resetTitle.textContent = 'Reset to this commit:';
    const resetContainer = element('div', 'reset-container');
    resetContainer.append(resetTitle);

    const resetBtn = document.createElement('button');
    resetBtn.className = 'port';
    resetBtn.type = 'button';
    resetBtn.textContent = 'Reset to this commit…';
    resetBtn.title = 'Choose soft, mixed or hard reset of the current branch to this commit';
    resetContainer.append(resetBtn);

    const resetMenu = element('div', 'reset-popover');

    const resetItems: Array<{ mode: 'soft' | 'mixed' | 'hard'; label: string; title?: string | null }> = [
      { mode: 'soft', label: 'Soft — 保留暫存', title: 'Move branch pointer but keep working tree and staging area exactly as they are.' },
      { mode: 'mixed', label: 'Mixed — 取消暫存變更', title: 'Move branch pointer but keep working tree changes, unstage them.' },
      { mode: 'hard', label: 'Hard — 捨棄所有變更', title: 'Discard uncommitted changes and move branch pointer to this commit. This is irreversible if data was lost.' },
    ];

    for (const item of resetItems) {
      const dropBtn = document.createElement('button');
      dropBtn.className = 'reset-item' + (item.mode === 'hard' ? ' danger' : '');
      dropBtn.type = 'button';
      if (item.title) dropBtn.title = item.title;
      const labelSpan = document.createElement('span');
      labelSpan.textContent = item.label;
      dropBtn.append(labelSpan);
      const mode = item.mode;
      dropBtn.addEventListener('click', () => {
        resetMenu.style.display = 'none';
        if (mode === 'hard') {
          hardResetPending = detail.hash;
          render();
          return;
        }
        void doReset(detail.hash, mode);
      });
      resetMenu.append(dropBtn);
    }

    resetContainer.append(resetMenu);
    mutationControls.append(resetContainer);

    let resetOpen = false;
    resetBtn.addEventListener('click', () => {
      resetOpen = !resetOpen;
      resetMenu.style.display = resetOpen ? 'flex' : 'none';
    });
  }

  // If we have pending checkout refs, display selected targets after mutation controls.
  if (checkoutPendingState && checkoutPendingState.sha === commit.hash && checkoutPendingState.refsAtCommit) {
    const list = element('div', 'actions');
    for (let i = 0; i < checkoutPendingState.refsAtCommit.length; i++) {
      const item = checkoutPendingState.refsAtCommit[i];
      if (!item) continue;
      const label = element('span', '', item.name);
      let kindText = 'branch';
      if (item.kind === 'remote') kindText = 'remote'; else if (item.kind === 'tag') kindText = 'tag';
      label.title = item.kind;
      const checkoutAction = document.createElement('button');
      checkoutAction.className = 'port' + (checkoutPendingState!.targetIndex === i ? ' selected' : '');
      checkoutAction.style.cssText = 'margin-left:8px;';
      checkoutAction.title = `Checkout ${item.name} (${kindText})`;
      checkoutAction.textContent = kindText === 'tag' ? `Check out Tag` : 'Checkout';
      checkoutAction.addEventListener('click', () => { void doCheckout(detail.hash, item.name, item.kind); });
      list.append(label, checkoutAction);
    }
    mutationControls.append(list);
  } else if (checkoutPendingState && checkoutPendingState.sha === commit.hash) {
    // Loading refs state
    const loading = element('div', 'row');
    loading.textContent = 'Loading refs...';
    mutationControls.append(loading);
  }

  card.append(who, when, stats, hashRow, actions, mutationControls, status);
};

const handleRepositorySelectorChange = (value: string): void => {
  const chosen = discoveredRepos?.find((repo) => repo.label === value);
  if (!chosen || chosen.dir === selectedGitDir) return;
  selectedGitDir = chosen.dir;
  commits = []; refs = null; openHash = null; details.clear(); picked = new Set();
  note = 'Loading commits…';
  void load().catch(() => undefined);
};

const ensureRepositorySelector = () => {
  if (!discoveredRepos || discoveredRepos.length === 0) return;

  let repoLabel: string | null = selectedGitDir ? discoveredRepos!.find((r) => r.dir === selectedGitDir)?.label ?? basename(selectedGitDir) : null;
  if (!repoLabel && discoveredRepos!.length > 0) {
    const first = discoveredRepos![0] as NonNullable<DiscoveredRepo>;
    repoLabel = String(first.label);
  }

  let repositorySelectElement: HTMLSelectElement | null = bar.querySelector('select');
  if (!repositorySelectElement) {
    repositorySelectElement = document.createElement('select');
    // Use a wider base style for the repo selector so full names like 'NotesLiquidGlass' are readable.
    repositorySelectElement.style.cssText = 'font: inherit; color: var(--oc-fg); background: color-mix(in srgb, var(--oc-elevated) 80%, transparent); border:1.5px solid color-mix(in srgb, var(--oc-border) 80%, transparent); border-radius:var(--oc-radius); padding:2px 6px; font-size:11px; width:150px; white-space:normal;';
    bar.appendChild(repositorySelectElement);
    repositorySelectElement.addEventListener('change', () => {
      if (!repositorySelectElement) return;
      handleRepositorySelectorChange(repositorySelectElement.value);
    });
  }

  // Replace options with the current list and selected value.
  repositorySelectElement.replaceChildren();
  for (const repo of discoveredRepos) {
    const option = document.createElement('option');
    option.value = repo.label;
    option.textContent = repo.label;
    repositorySelectElement.appendChild(option);
  }
  repositorySelectElement.value = repoLabel ?? (discoveredRepos![0] as NonNullable<DiscoveredRepo>).label; // guaranteed by discovery checks.
};

const basename = (pathStr: string): string => {
  const parts = pathStr.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? pathStr;
};

const render = () => {
  bar.hidden = false;
  preferencesNotice.hidden = preferencesError === null;
  preferencesNotice.textContent = preferencesError ?? '';
  refresh.update({ disabled: !directory });
  renderPicker();

  // Insert the nested repo selector into the header if discovery found repos.
  ensureRepositorySelector();

  if (note) {
    list.replaceChildren(element('div', 'note', note));
    return;
  }
  // The working tree sits on top of the checked-out commit as a row of its own.
  const headCommit = commits.find((commit) => commit.refs.some((ref) => ref.head)) ?? (mode === 'auto' ? commits[0] : undefined);
  const dirty = uncommitted > 0 && headCommit ? { hash: '(working tree)', parents: [headCommit.hash] } : null;

  const layoutItems = dirty ? [dirty, ...commits] : commits;
  const layout = layoutGraph(layoutItems);
  const width = graphWidth(layout.width);
  const rows: HTMLElement[] = [];
  let index = 0;
  if (dirty) {
    const graph = layout.rows[index++];
    const row = element('div', 'commit dirty');
    const head = element('div', 'head');
    head.setAttribute('role', 'button');
    head.setAttribute('tabindex', '0');
    head.setAttribute('aria-expanded', String(dirtyExpanded));
    if (graph) head.append(drawRowGraph(graph, width, 'dirty'));
    const text = element('div', 'text');
    const line = element('div', 'line');
    line.append(element('span', 'subject', 'Uncommitted changes'));
    text.append(line, element('div', 'meta', `${uncommitted} ${uncommitted === 1 ? 'file' : 'files'} not committed yet`));
    head.append(text);
    head.addEventListener('click', () => { dirtyExpanded = !dirtyExpanded; render(); });
    head.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); dirtyExpanded = !dirtyExpanded; render(); }
    });
    row.append(head);
    if (dirtyExpanded) {
      const listEl = element('div', 'dirty-list');
      for (const file of uncommittedFiles) {
        const entry = element('div', 'dirty-file');
        entry.append(
          element('span', `dirty-status ${file.status === '?' ? 'untracked' : ''}`, file.status),
          element('span', 'path', file.path),
          element('span', 'stat', file.insertions || file.deletions ? `+${file.insertions} −${file.deletions}` : ''),
        );
        listEl.append(entry);
      }
      row.append(listEl);
    }
    rows.push(row);
  }
  for (const commit of commits) {
    const graph = layout.rows[index++];
    const open = commit.hash === openHash;
    const row = element('div', open ? 'commit open' : 'commit');
    const head = element('button', 'head');
    head.type = 'button';
    head.setAttribute('aria-expanded', String(open));
    head.title = commit.subject;
    if (graph) head.append(drawRowGraph(graph, width, commit.refs.some((ref) => ref.head) ? 'head' : 'commit'));
    const text = element('div', 'text');
    const line = element('div', 'line');
    for (const [i, ref] of commit.refs.entries()) line.append(refBadge(ref.name, ref.kind, ref.head, i));
    line.append(element('span', 'subject', commit.subject));
    const meta = element('div', 'meta', `${commit.author} · ${relativeTime(commit.date)}`);
    meta.dataset.ts = commit.date;
    meta.dataset.author = commit.author;
    text.append(line, meta);
    head.append(text);
    // One row open at a time; opening fetches its details once.
    head.addEventListener('click', () => {
      openHash = open ? null : commit.hash;
      // Collapsing or switching to another commit closes any open file overlay.
      clearFileOverlay();
      render();
      if (openHash) void loadDetailAt(openHash);
    });
    row.append(head);
    if (open) {
      const detailsRow = element('div', 'details');
      if (graph) detailsRow.append(drawRail(graph, width));
      const card = element('div', 'card');
      renderDetail(card, commit);
      // Restore the file overlay if it was open for this commit (survives poll re-renders).
      if (activeFileListHash === commit.hash) {
        if (activeFileDiffPath) {
          renderFileDiffOverlay(card, commit.hash, activeFileDiffPath, activeFileDiffData);
        } else {
          renderFileListOverlay(card, commit.hash);
        }
      }
      detailsRow.append(card);
      row.append(detailsRow);
    }
    rows.push(row);
  }
  list.replaceChildren(...rows);
  if (openHash) list.querySelector('.commit.open')?.scrollIntoView({ block: 'nearest' });
};

// ----- Host wiring -----

// The host sizes the frame to this, up to its maximum; beyond that the page scrolls.
let reportedHeight = -1;
new ResizeObserver(() => {
  const height = Math.ceil(root.getBoundingClientRect().height);
  if (height === reportedHeight) return;
  reportedHeight = height;
  void host.setHeight(height).catch(() => undefined);
}).observe(root);

host.onReady((context) => {
  applyHostReady(context, document.documentElement);
  locale = context.locale;
  const nextDeviceStorage = context.features?.deviceStorage === true;
  if (deviceStorageSupported !== nextDeviceStorage) {
    deviceStorageSupported = nextDeviceStorage;
    if (directory) void loadPrefs(directory, deviceStorageSupported);
  }
});

let directorySeen = false;
host.onDirectory((next) => {
  if (directorySeen && next === directory) return;
  directorySeen = true;
  directory = next;
  selectedGitDir = null;
  discoveredRepos = null;
  commits = []; refs = null; openHash = null; details.clear();
  stopStatus();
  void (async () => {
    if (next) await loadPrefs(next, deviceStorageSupported);
    if (directory !== next) return;
    tabs.update({ activeId: mode });
    void load();
  })();
});

// An agent turn that just finished may have committed; read the history again.
let lastPhase: 'started' | 'completed' | null = null;
host.onSessionLifecycle((event) => {
  const finished = lastPhase === 'started' && event.phase === 'completed';
  lastPhase = event.phase as 'started' | 'completed';
  if (finished) void load();
});

// The service pushes a `git-changed` event when an agent turn that may have
// committed finishes; reload right away instead of waiting for the poll.
const eventDirectory = (data: unknown): string | null => {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const dir = (data as Record<string, unknown>).directory;
  return typeof dir === 'string' ? dir : null;
};
host.onServiceEvent((event) => {
  if (event.topic !== 'git-changed') return;
  const dir = eventDirectory(event.data);
  if (dir && dir !== directory) return; // another project's turn; ignore
  void load().catch(() => undefined);
});

render();
