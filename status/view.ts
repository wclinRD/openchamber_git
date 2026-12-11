import { lanesBelow, type GraphRow } from './graph.ts';

/** Row height of a collapsed commit, in CSS px. The dot sits in its middle. */
export const ROW = 36;
const LANE = 10;
const MAX_LANES = 8;
const SVG = 'http://www.w3.org/2000/svg';
// Older hosts lack syntax tokens; the existing semantic palette remains their fallback.
const LANE_COLORS = [
  'var(--oc-syntax-keyword, var(--oc-primary))',
  'var(--oc-syntax-string, var(--oc-info))',
  'var(--oc-syntax-number, var(--oc-success))',
  'var(--oc-syntax-function, var(--oc-warning))',
  'var(--oc-syntax-type, var(--oc-error))',
];

export type RefKind = 'local' | 'remote' | 'tag';

const hashToBranchColorIndex = (name: string): number => {
  let h = 2166136261; // FNV-1a offset basis
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619); // FNV-1a prime
    h |= 0;
  }
  return (h >>> 0) % 24; // twenty-four distinct hues around the color wheel
};

export const STYLE = `
  html, body { margin: 0; background: transparent; color: var(--oc-fg); font: 12px/1.35 var(--oc-font); }
  /* The host stops growing the frame at its maximum; past that the page scrolls. */
  html, body { height: 100%; overflow-y: auto; overflow-x: hidden; }
  button { font: inherit; color: inherit; }
  .bar { display: flex; align-items: center; gap: 6px; padding: 2px 0 6px; }
  .bar .grow { flex: 1; }
  .picker { display: flex; flex-direction: column; gap: 2px; max-height: 104px; overflow-y: auto; padding: 0 2px 6px; }
  .bar[hidden], .picker[hidden] { display: none; }
  .picker-group { color: var(--oc-muted); font-size: 11px; padding-top: 2px; }
  .note { color: var(--oc-muted); padding: 6px 2px; }
  .status-list { max-height: calc(6 * ${ROW}px + 10px); overflow-y: auto; padding-left: 12px; }
  .panel-list { min-height: calc(6 * ${ROW}px + 10px); overflow-y: auto; padding-left: 12px; }
  .commit { display: flex; flex-direction: column; }
  .head { all: unset; box-sizing: border-box; display: flex; align-items: stretch; gap: 6px; width: 100%; height: ${ROW}px;
    cursor: pointer; border-radius: 6px; }
  .head:hover { background: var(--oc-hover); }
  .head:focus-visible { box-shadow: 0 0 0 2px var(--oc-focus); }
  .commit.open > .head { background: var(--oc-selection); color: var(--oc-selection-fg); }
  .graph { flex: none; display: block; }
  .text { min-width: 0; flex: 1; display: flex; flex-direction: column; justify-content: center; }
  .line { display: flex; align-items: center; gap: 4px; min-width: 0; }
  .subject { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .meta { color: var(--oc-muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .commit.open .meta { color: inherit; opacity: .8; }
  .ref { flex: none; max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    border-radius: 4px; padding: 0 6px; font-size: 10px; line-height: 15.5px; font-weight: 600;
    background: color-mix(in srgb, var(--branch-color, var(--oc-primary)) 36%, transparent);
    border: 1px solid color-mix(in srgb, var(--branch-color, var(--oc-primary)) 36%, transparent);
    color: inherit; }

  .ref.head-ref { background: var(--oc-primary); color: var(--oc-primary-fg); border-color: transparent; }
  .ref.local { color: inherit; /* dynamic colors via --branch-color set inline */ }

  .ref.remote { background: color-mix(in srgb, var(--oc-info) 24%, transparent); border-color: color-mix(in srgb, var(--oc-info) 24%, transparent); color: var(--oc-info-text); }
  .ref.tag { background: color-mix(in srgb, var(--oc-warning) 24%, transparent); border-color: color-mix(in srgb, var(--oc-warning) 24%, transparent); color: var(--oc-warning-text); }
  .dirty .subject { font-style: italic; color: var(--oc-muted); }
  .dirty > .head { cursor: pointer; }
  .dirty > .head:hover { background: var(--oc-hover); }
  .dirty-list { display: flex; flex-direction: column; gap: 2px; padding: 2px 0 8px 10px; }
  .dirty-file { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--oc-muted); min-width: 0; }
  .dirty-status { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 16px; height: 16px; border-radius: 3px; font-size: 9px; font-weight: 700; font-family: var(--oc-mono); background: color-mix(in srgb, var(--oc-warning) 22%, transparent); color: var(--oc-warning-text); }
  .dirty-status.untracked { background: color-mix(in srgb, var(--oc-muted) 22%, transparent); color: var(--oc-muted); }
  .dirty-file .path { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--oc-mono); }
  .dirty-file .stat { flex: none; font-family: var(--oc-mono); font-size: 10px; }
  .details { display: flex; gap: 6px; }
  .rail { flex: none; position: relative; }
  .rail svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  .card { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 4px; margin: 2px 0 8px; padding: 8px;
    border: 1px solid var(--oc-border); border-radius: var(--oc-radius); background: var(--oc-elevated); color: var(--oc-elevated-fg); }
  .card .full { font-weight: 600; white-space: pre-wrap; overflow-wrap: anywhere; }
  .card .body { color: var(--oc-muted); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 72px; overflow-y: auto; }
  .card .row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; color: var(--oc-muted); }
  .card .add { color: var(--oc-success-text); }
  .card .del { color: var(--oc-error-text); }
  .card code { font-family: var(--oc-mono); color: var(--oc-elevated-fg); }
  .card .actions { display: flex; gap: 6px; flex-wrap: wrap; padding-top: 2px; }
  .card .error { color: var(--oc-error-text); }

  .reset-container { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; flex-basis: 100%; }
  .reset-popover { display: none; flex-direction: column; gap: 4px; width: 100%; padding: 4px 0 0; box-sizing: border-box; }
  .reset-item { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-radius: 4px; background: transparent; text-align: left; width: 100%; }
  .reset-item:hover { background: var(--oc-hover); color: var(--oc-elevated-fg); }
  .reset-item.danger { color: var(--oc-error-text); font-weight: 600; }
   .popover-card { display: flex; flex-direction: column; gap: 6px; box-sizing: border-box; min-height: 0; padding: 10px;
     color: var(--oc-elevated-fg); }
   .popover-author { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; }
   .popover-initials { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 20px; height: 20px;
     border-radius: 4px; background: var(--oc-selection); color: var(--oc-selection-fg); font-size: 10px; font-weight: 600; }
   .popover-author-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
   .popover-meta, .popover-body, .popover-stats, .popover-feedback { color: var(--oc-muted); font-size: 11px; }
   .popover-subject { font-weight: 600; white-space: pre-wrap; overflow-wrap: anywhere; }
   .popover-body { max-height: 72px; overflow-y: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
   .popover-refs, .popover-stats, .popover-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
   .popover-refs .ref { max-width: 100%; }
   .popover-stats .add { color: var(--oc-success-text); }
   .popover-stats .del { color: var(--oc-error-text); }
   .popover-actions { padding-top: 2px; }
   .popover-actions code { margin-right: auto; font-family: var(--oc-mono); }
   .popover-feedback { min-height: 14px; color: var(--oc-error-text); }
   .popover-feedback:empty { display: none; }

   /* Clickable "X files changed" trigger inside the detail card */
   .file-list-trigger { cursor: pointer; text-decoration: underline; text-decoration-style: dotted; text-underline-offset: 2px; }
   .file-list-trigger:hover { color: var(--oc-fg); }

   /* File list / diff overlay inside the detail card */
   .card { position: relative; }
   .file-list-overlay {
     position: absolute; inset: 0; z-index: 10;
     background: var(--oc-elevated); border-radius: calc(var(--oc-radius) - 1px);
     display: flex; flex-direction: column; overflow: hidden;
   }
   .file-list-header, .file-diff-header {
     display: flex; align-items: center; justify-content: space-between; gap: 6px;
     padding: 6px 8px; border-bottom: 1px solid var(--oc-border); flex: none;
   }
   .file-list-header-title { font-weight: 600; font-size: 11px; }
   .file-list-close, .file-diff-close {
     all: unset; cursor: pointer; padding: 2px 6px; border-radius: 4px;
     color: var(--oc-muted); font-size: 12px; line-height: 1; flex: none;
   }
   .file-list-close:hover, .file-diff-close:hover { background: var(--oc-hover); color: var(--oc-fg); }
   .file-list-body { flex: 1; overflow-y: auto; padding: 2px 0; }
   .file-list-row {
     display: flex; align-items: center; gap: 6px; padding: 3px 8px;
     cursor: pointer; font-size: 11px; min-width: 0;
   }
   .file-list-row:hover { background: var(--oc-hover); }
   .file-list-status {
     flex: none; width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center;
     border-radius: 3px; font-size: 9px; font-weight: 700; font-family: var(--oc-mono);
   }
   .file-list-status.add { background: color-mix(in srgb, var(--oc-success) 22%, transparent); color: var(--oc-success-text); }
   .file-list-status.mod { background: color-mix(in srgb, var(--oc-warning) 22%, transparent); color: var(--oc-warning-text); }
   .file-list-status.moved { background: color-mix(in srgb, var(--oc-info) 22%, transparent); color: var(--oc-info-text); }
   .file-list-path {
     flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
     font-family: var(--oc-mono);
   }
   .file-list-stats { flex: none; font-family: var(--oc-mono); font-size: 10px; }
   .file-list-stats.add { color: var(--oc-success-text); }
   .file-list-stats.del { color: var(--oc-error-text); }
   .file-diff-header-title {
     font-weight: 600; font-family: var(--oc-mono); font-size: 11px;
     overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;
   }
   .file-diff-body { flex: 1; overflow: auto; }
   .file-diff-body pre {
     margin: 0; padding: 4px 0; font-family: var(--oc-mono); font-size: 11px; line-height: 1.5;
   }
   .patch-line { display: block; padding: 0 8px; white-space: pre; }
   .patch-line.add { background: color-mix(in srgb, var(--oc-success) 10%, transparent); color: var(--oc-success-text); }
   .patch-line.del { background: color-mix(in srgb, var(--oc-error) 10%, transparent); color: var(--oc-error-text); }
   .patch-line.ctx { color: var(--oc-muted); }
`;

const laneX = (lane: number): number => LANE / 2 + lane * LANE;
const laneColor = (lane: number): string => LANE_COLORS[lane % LANE_COLORS.length] ?? 'var(--oc-muted)';

const svgNode = <K extends keyof SVGElementTagNameMap>(name: K, attributes: Record<string, string | number>): SVGElementTagNameMap[K] => {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
};

export const graphWidth = (lanes: number): number => Math.min(Math.max(lanes, 1), MAX_LANES) * LANE;

/** One collapsed row of the graph: straight lanes first, curves over them, the dot on top. */
export const drawRowGraph = (row: GraphRow, width: number, dot: 'commit' | 'head' | 'dirty'): SVGSVGElement => {
  const svg = svgNode('svg', { width, height: ROW, class: 'graph', 'aria-hidden': 'true' });
  const visible = (lane: number) => laneX(lane) < width;
  const mid = ROW / 2;
  const x = laneX(row.lane);
  const curves = row.connectors.filter((connector) => connector.type === 'branch-out' || connector.type === 'merge-in');
  const straight = row.connectors.filter((connector) => !curves.includes(connector));
  for (const connector of [...straight, ...curves]) {
    if (!visible(connector.fromLane) || !visible(connector.toLane)) continue;
    const from = laneX(connector.fromLane);
    const to = laneX(connector.toLane);
    const d = connector.type === 'passing' || connector.type === 'commit-lane' ? `M${from} 0 L${from} ${ROW}`
      : connector.type === 'top-stub' ? `M${from} 0 L${from} ${mid}`
        : connector.type === 'bottom-stub' ? `M${from} ${mid} L${from} ${ROW}`
          : connector.type === 'branch-out' ? `M${x} ${mid} C${x} ${(mid + ROW) / 2} ${to} ${(mid + ROW) / 2} ${to} ${ROW}`
            : `M${from} 0 C${from} ${mid / 2} ${x} ${mid / 2} ${x} ${mid}`;
    const lane = connector.type === 'branch-out' ? connector.toLane : connector.fromLane;
    const path = svgNode('path', {
      d, fill: 'none', stroke: laneColor(lane), 'stroke-width': 1.5, 'stroke-linecap': 'round',
      'stroke-opacity': connector.type === 'passing' ? 0.72 : 1,
    });
    // The working tree is not a commit yet: its lane is dashed.
    if (dot === 'dirty' && connector.fromLane === row.lane) path.setAttribute('stroke-dasharray', '2 3');
    svg.append(path);
  }
  if (visible(row.lane)) {
    const color = laneColor(row.lane);
    const circle = svgNode('circle', {
      cx: x, cy: mid, r: dot === 'head' ? 4.5 : 3.5,
      fill: dot === 'dirty' ? 'var(--oc-bg)' : color, stroke: dot === 'dirty' ? color : 'var(--oc-bg)', 'stroke-width': dot === 'dirty' ? 1.5 : 2,
    });
    if (dot === 'dirty') circle.setAttribute('stroke-dasharray', '2 2');
    svg.append(circle);
  }
  return svg;
};

/** Lanes continuing past an expanded row, drawn beside its details at any height. */
export const drawRail = (row: GraphRow, width: number): HTMLElement => {
  const rail = document.createElement('div');
  rail.className = 'rail';
  rail.style.width = `${width}px`;
  const svg = svgNode('svg', { 'aria-hidden': 'true', preserveAspectRatio: 'none' });
  for (const lane of lanesBelow(row)) {
    if (laneX(lane) >= width) continue;
    svg.append(svgNode('line', { x1: laneX(lane), x2: laneX(lane), y1: 0, y2: '100%', stroke: laneColor(lane), 'stroke-width': 1.5 }));
  }
  rail.append(svg);
  return rail;
};

export const refBadge = (name: string, kind: RefKind, head: boolean, offset: number = 0): HTMLElement => {
  const badge = document.createElement('span');
  let cls = 'ref';
  if (head) {
    cls += ' head-ref';
  } else if (kind === 'local') {
    const base = hashToBranchColorIndex(name);
    // Offset by local position in the row reduces adjacent-label collisions; with 24 hues this gives strong variety.
    const hueIndex = (base + offset) % 24;
    const hslColor = `hsl(${hueIndex * (360 / 24)}deg, 70%, 65%)`;
    // Apply dynamic hue via custom property; CSS rule uses it for background/border with a mid-level opacity mix.
    badge.style.setProperty('--branch-color', hslColor);
  } else if (kind === 'remote') {
    cls += ' remote';
  } else if (kind === 'tag') {
    cls += ' tag';
  }
  badge.className = cls;
  badge.textContent = name;
  badge.title = kind === 'remote' ? `Remote branch ${name}` : kind === 'tag' ? `Tag ${name}` : head ? `Checked out: ${name}` : `Branch ${name}`;
  return badge;
};

export const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
