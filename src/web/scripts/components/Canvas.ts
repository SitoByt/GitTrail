/**
 * Interactive GitTrail graph canvas View.
 *
 * Delegates all graph, cluster, branch, and lane state mutations to `GraphActions` / `LaneManager`
 * via clean function calls, while managing DOM rendering, pointer/drag gestures, viewport pan/zoom,
 * preview indicators (in-between lane preview & Unique Step before/after column indicator),
 * editor popovers, undo/redo snapshots, and the viewport ruler `Sidebars`.
 */

import {
  getEffectiveCommitSpacing,
  resolveLayoutPositions,
  type LayoutMode,
  type LayoutNode,
  type LayoutOrientation,
  type LayoutPosition,
} from "../layout/LayoutEngine.js";
import {
  loadLocalRepositoryHistory,
  loadRemoteRepositoryHistory,
  parseHistoryPayload,
  pickLocalRepositoryFolder,
} from "../graph/CoreAdapter.js";
import {
  collectRenderEdges,
  compactEmptySteps,
  connectNodes,
  createBranch,
  createDefaultPlaygroundState,
  deleteBranches,
  deleteNodes,
  deserializeLaneState,
  editBranch,
  editNode,
  getBranchDepth,
  getBranchLaneIndex,
  getBranchNodes,
  getClusterBranchIds,
  getDisplayLanes,
  getNextNodeId,
  insertNode,
  mergeBranches,
  moveBranchCluster,
  moveNodes,
  moveNodesToSequenceIndex,
  resetFreeOverrides,
  serializeLaneState,
  splitBranch,
  type GraphNode as CommitNode,
  type InsertBetweenLanes,
  type LaneState,
  type MoveMode,
} from "../graph/GraphActions.js";
import { createSidebars, type SidebarVisibility } from "./Sidebars.js";

export interface CanvasOptions {
  onToolChange?: (tool: string) => void;
}

export interface CanvasController {
  setTool: (tool: string) => void;
  undo: () => void;
  redo: () => void;
  getState: () => LaneState;
}

interface ClipboardItem {
  node: CommitNode;
  relLane: number;
  relCommit: number;
}

interface ClipboardData {
  items: ClipboardItem[];
  internalEdges: Array<[number, number]>;
  isCut: boolean;
}

interface LaneDropTarget {
  kind: "existing" | "insert-between" | "out-of-bounds";
  laneIndex: number;
  insertBetween?: InsertBetweenLanes;
  previewCoord?: number;
  badgeText?: string;
}

const DEFAULT_NODE_HEX = "#17191c";
const DEFAULT_BRANCH_HEX = "#718da8";
const DEFAULT_BLACK_HEX = "#000000";

// 5 branch-layer thickness tiers: thicker, thick, normal, thin, thinner (capped at layer 4+)
const DEPTH_STROKE_WIDTHS = [5, 4, 3, 2.2, 1.5] as const;
const DEPTH_NODE_SIZES = [26, 23, 20, 17, 14] as const;
const DEPTH_NODE_BORDERS = [4, 4, 3.5, 3, 2.5] as const;

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  })[ch] ?? ch);
}

function timestampToDate(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function timestampToTime(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  return [
    String(date.getHours()).padStart(2, "0"),
    String(date.getMinutes()).padStart(2, "0"),
    String(date.getSeconds()).padStart(2, "0"),
  ].join(":");
}

function isCustomColor(color: string | undefined, defaults: string[]): boolean {
  if (!color) return false;
  return !defaults.includes(color.toLowerCase());
}

export function createCanvas(
  container: HTMLElement | null,
  options: CanvasOptions = {},
): CanvasController {
  if (!container) {
    throw new Error("Canvas container element was not found.");
  }
  const root: HTMLElement = container;

  root.innerHTML = `
    <div class="canvas-grid" data-tool="select">
      <svg class="branch-svg" aria-hidden="true"></svg>
      <div class="selection-box" hidden></div>
      <svg class="lasso-svg" aria-hidden="true"></svg>
    </div>
    <div class="canvas-hotbar" aria-label="Canvas tools">
      <button type="button" data-tool="node" draggable="true" title="Node" aria-label="Node">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>
        <span>Node</span>
      </button>
      <button type="button" data-tool="branch" draggable="true" title="Branch" aria-label="Branch">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="7" cy="5" r="2" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="17" cy="19" r="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M7 7v3c0 4 10 3 10 7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
        <span>Branch</span>
      </button>
      <button type="button" data-tool="connect" title="Connect" aria-label="Connect">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 18L18 6M6 18h4M6 18v-4M18 6h-4M18 6v4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <span>Connect</span>
      </button>
      <div class="hotbar-divider" aria-hidden="true"></div>
      <button type="button" id="cluster-mode-toggle" class="active" title="Cluster unit lock (click to switch to Free mode)" aria-pressed="true">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 11V7a4 4 0 018 0v4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
        <span>Cluster</span>
      </button>
    </div>
    <div class="canvas-status" title="Reset view to 100%"><span class="zoom-icon" aria-hidden="true">⌕</span><span id="canvas-status-text">100%</span></div>
    <div class="canvas-history">
      <button type="button" id="canvas-undo" title="Undo (Ctrl+Z)" aria-label="Undo">
        <span aria-hidden="true">↶</span>
      </button>
      <button type="button" id="canvas-redo" title="Redo (Ctrl+Y)" aria-label="Redo">
        <span aria-hidden="true">↷</span>
      </button>
    </div>
  `;

  const grid = root.querySelector<HTMLElement>(".canvas-grid")!;
  const branchSvg = grid.querySelector<SVGSVGElement>(".branch-svg")!;
  const lassoSvg = grid.querySelector<SVGSVGElement>(".lasso-svg")!;
  const selectionBox = grid.querySelector<HTMLElement>(".selection-box")!;
  const statusPill = root.querySelector<HTMLElement>(".canvas-status")!;
  const statusText = root.querySelector<HTMLElement>("#canvas-status-text")!;
  const hotbar = root.querySelector<HTMLElement>(".canvas-hotbar")!;
  const clusterToggleBtn = root.querySelector<HTMLButtonElement>("#cluster-mode-toggle")!;
  const sidebars = createSidebars(root);

  const laneSpacing = 128;
  const laneTop = 50000;
  const commitSpacing = 170;
  const commitLeft = 170;

  let activeTool = "select";
  let moveMode: MoveMode = "cluster";
  let autoConnectNewBranch = true;
  let depthScaling = false;
  let pan = { x: 0, y: 0 };
  let scale = 1;
  let layoutMode: LayoutMode = "unique";
  let orientation: LayoutOrientation = "left-right";
  let layoutPositions = new Map<string, LayoutPosition>();
  let state: LaneState = createDefaultPlaygroundState();
  let selected = new Set<string>();
  let lastSelectedId: string | null = null;
  let connectSourceId: string | null = null;
  let clipboard: ClipboardData | null = null;
  let lastPointerCanvasPoint: LayoutPosition | null = null;
  let lanePreviewEl: HTMLElement | null = null;
  let stepPreviewEl: HTMLElement | null = null;
  let draggingHotbarTool: "node" | "branch" | null = null;

  const undoStack: string[] = [];
  const redoStack: string[] = [];

  function activeStepSpacing(): number {
    return getEffectiveCommitSpacing(layoutMode, commitSpacing);
  }

  function refreshSidebars(overrides?: Map<string, LayoutPosition>): void {
    sidebars.update({
      state,
      orientation,
      pan,
      scale,
      laneCoord,
      getNodeCanvasPosition: (hash: string) => {
        const node = state.nodesByHash[hash];
        return node ? nodePosition(node, overrides) : undefined;
      },
    });
  }

  function applyTransform(): void {
    grid.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${scale})`;
    refreshSidebars();
  }

  function updateStatusText(message?: string): void {
    statusText.textContent = message ?? `${Math.round(scale * 100)}%`;
  }

  function centerViewport(resetZoom = false): void {
    if (resetZoom) scale = 1;
    const width = root.clientWidth || window.innerWidth || 960;
    const height = root.clientHeight || window.innerHeight || 640;
    if (orientation === "top-down") {
      pan = {
        x: width / 2 - laneTop * scale,
        y: 36,
      };
    } else {
      pan = {
        x: 36,
        y: height / 2 - laneTop * scale,
      };
    }
    applyTransform();
    updateStatusText();
  }

  function saveAction(): void {
    undoStack.push(serializeLaneState(state));
    if (undoStack.length > 20) undoStack.shift();
    redoStack.length = 0;
  }

  function restoreSnapshot(serialized: string): void {
    state = deserializeLaneState(serialized);
    selected.clear();
    lastSelectedId = null;
    connectSourceId = null;
    document.querySelectorAll(".editor-popover").forEach((editor) => editor.remove());
    syncRender(true);
  }

  function undo(): void {
    const prev = undoStack.pop();
    if (!prev) return;
    redoStack.push(serializeLaneState(state));
    restoreSnapshot(prev);
  }

  function redo(): void {
    const next = redoStack.pop();
    if (!next) return;
    undoStack.push(serializeLaneState(state));
    restoreSnapshot(next);
  }

  function toCanvasPoint(event: { clientX: number; clientY: number }): LayoutPosition {
    const rect = root.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left - pan.x) / scale,
      y: (event.clientY - rect.top - pan.y) / scale,
    };
  }

  function laneCoord(laneIndex: number): number {
    return orientation === "top-down"
      ? laneTop + laneIndex * laneSpacing
      : laneTop - laneIndex * laneSpacing;
  }

  function commitAtPoint(x: number, y: number): number {
    const stepSpacing = activeStepSpacing();
    const raw = orientation === "top-down"
      ? (y - commitLeft) / stepSpacing
      : (x - commitLeft) / stepSpacing;
    return Math.max(0, Math.round(raw));
  }

  /**
   * Computes the exact insertion index in `state.nodeHashes` corresponding to a
   * visual point in "Unique Step" mode (comparing against each node's coordinate).
   */
  function sequenceIndexAtPoint(point: LayoutPosition, excludeIds?: ReadonlySet<string>): number {
    const targetCoord = orientation === "top-down" ? point.y : point.x;
    let index = 0;
    for (const hash of state.nodeHashes) {
      if (excludeIds?.has(hash)) continue;
      const node = state.nodesByHash[hash];
      if (!node) continue;
      const pos = nodePosition(node);
      const nodeCoord = orientation === "top-down" ? pos.y : pos.x;
      if (targetCoord >= nodeCoord) {
        index += 1;
      } else {
        break;
      }
    }
    return index;
  }

  /**
   * Resolves lane placement target:
   * - Valid placeable lanes are ONLY occupied lanes + the 2 immediate outer guide lanes.
   * - Insert-between is EXCLUSIVE to branch operations AND only between two occupied lanes.
   */
  function analyzeLaneTarget(
    point: LayoutPosition,
    allowInsertBetween: boolean,
  ): LaneDropTarget {
    const display = getDisplayLanes(state);
    const validMin = display.minOccupied - 1;
    const validMax = display.maxOccupied + 1;
    const occupiedSet = new Set(display.occupied);

    const coord = orientation === "top-down" ? point.x : point.y;
    const ratio = orientation === "top-down"
      ? (coord - laneTop) / laneSpacing
      : (laneTop - coord) / laneSpacing;

    if (ratio < validMin - 0.35 || ratio > validMax + 0.35) {
      return {
        kind: "out-of-bounds",
        laneIndex: Math.max(validMin, Math.min(validMax, Math.round(ratio))),
      };
    }

    const nearest = Math.max(validMin, Math.min(validMax, Math.round(ratio)));
    const dist = Math.abs(ratio - nearest);

    if (allowInsertBetween && dist > 0.25) {
      const lower = Math.floor(ratio);
      const upper = Math.ceil(ratio);
      if (occupiedSet.has(lower) && occupiedSet.has(upper)) {
        const midLane = (lower + upper) / 2;
        const midpointCoord = orientation === "top-down"
          ? laneTop + midLane * laneSpacing
          : laneTop - midLane * laneSpacing;
        return {
          kind: "insert-between",
          laneIndex: upper > 0 ? upper : lower,
          insertBetween: { lower, upper },
          previewCoord: midpointCoord,
          badgeText: "+",
        };
      }
    }

    return {
      kind: "existing",
      laneIndex: nearest,
    };
  }

  function showLanePreview(target: LaneDropTarget | null): void {
    if (!target || target.kind !== "insert-between" || target.previewCoord === undefined) {
      hideLanePreview();
      return;
    }

    if (!lanePreviewEl) {
      lanePreviewEl = document.createElement("div");
      lanePreviewEl.innerHTML = `<span>+</span><div class="lane-line"></div>`;
      grid.appendChild(lanePreviewEl);
    }

    lanePreviewEl.className =
      orientation === "top-down"
        ? "lane-row lane-row--vertical lane-preview"
        : "lane-row lane-preview";
    if (orientation === "top-down") {
      lanePreviewEl.style.left = `${target.previewCoord}px`;
      lanePreviewEl.style.removeProperty("top");
    } else {
      lanePreviewEl.style.top = `${target.previewCoord}px`;
      lanePreviewEl.style.removeProperty("left");
    }
    const badge = lanePreviewEl.querySelector("span");
    if (badge) badge.textContent = target.badgeText ?? "+";
  }

  function hideLanePreview(): void {
    if (lanePreviewEl) {
      lanePreviewEl.remove();
      lanePreviewEl = null;
    }
  }

  /**
   * Displays a visual step-slot guide line in "Unique Step" mode showing whether
   * a placed or dragged node will land BEFORE or AFTER an existing step/column.
   */
  function showStepPreview(point: LayoutPosition, excludeIds?: ReadonlySet<string>): void {
    if (layoutMode !== "unique") {
      hideStepPreview();
      return;
    }

    const laneTarget = analyzeLaneTarget(point, true);
    if (laneTarget.kind === "out-of-bounds") {
      hideStepPreview();
      return;
    }

    // Hide insertion indicator when hovering directly on top of an existing node (click selects).
    if (!excludeIds) {
      for (const hash of state.nodeHashes) {
        const n = state.nodesByHash[hash];
        if (!n) continue;
        const pos = nodePosition(n);
        if (Math.hypot(pos.x - point.x, pos.y - point.y) <= 24) {
          hideStepPreview();
          return;
        }
      }
    }

    const activeHashes = excludeIds
      ? state.nodeHashes.filter((h) => !excludeIds.has(h))
      : state.nodeHashes;

    const seqIdx = sequenceIndexAtPoint(point, excludeIds);
    const stepSpacing = activeStepSpacing();

    let previewAxisCoord: number;
    let badgeLabel: string;

    if (activeHashes.length === 0) {
      previewAxisCoord = commitLeft;
      badgeLabel = "Step 1";
    } else if (seqIdx === 0) {
      const firstPos = nodePosition(state.nodesByHash[activeHashes[0]!]!);
      const firstCoord = orientation === "top-down" ? firstPos.y : firstPos.x;
      previewAxisCoord = firstCoord - stepSpacing * 0.5;
      badgeLabel = "Before #1";
    } else if (seqIdx >= activeHashes.length) {
      const lastPos = nodePosition(state.nodesByHash[activeHashes[activeHashes.length - 1]!]!);
      const lastCoord = orientation === "top-down" ? lastPos.y : lastPos.x;
      previewAxisCoord = lastCoord + stepSpacing * 0.5;
      badgeLabel = `After #${activeHashes.length}`;
    } else {
      const prevPos = nodePosition(state.nodesByHash[activeHashes[seqIdx - 1]!]!);
      const nextPos = nodePosition(state.nodesByHash[activeHashes[seqIdx]!]!);
      const prevCoord = orientation === "top-down" ? prevPos.y : prevPos.x;
      const nextCoord = orientation === "top-down" ? nextPos.y : nextPos.x;
      previewAxisCoord = (prevCoord + nextCoord) * 0.5;
      badgeLabel = `#${seqIdx} ▸ #${seqIdx + 1}`;
    }

    const display = getDisplayLanes(state);
    const coordA = laneCoord(display.minOccupied - 1);
    const coordB = laneCoord(display.maxOccupied + 1);
    const spanMin = Math.min(coordA, coordB) - 32;
    const spanMax = Math.max(coordA, coordB) + 32;

    if (!stepPreviewEl) {
      stepPreviewEl = document.createElement("div");
      stepPreviewEl.innerHTML = `<span></span>`;
      grid.appendChild(stepPreviewEl);
    }

    if (orientation === "top-down") {
      stepPreviewEl.className = "step-preview step-preview--horizontal";
      stepPreviewEl.style.top = `${previewAxisCoord}px`;
      stepPreviewEl.style.left = `${spanMin}px`;
      stepPreviewEl.style.width = `${spanMax - spanMin}px`;
      stepPreviewEl.style.removeProperty("height");
    } else {
      stepPreviewEl.className = "step-preview";
      stepPreviewEl.style.left = `${previewAxisCoord}px`;
      stepPreviewEl.style.top = `${spanMin}px`;
      stepPreviewEl.style.height = `${spanMax - spanMin}px`;
      stepPreviewEl.style.removeProperty("width");
    }

    const badge = stepPreviewEl.querySelector("span");
    if (badge) badge.textContent = badgeLabel;
  }

  function hideStepPreview(): void {
    if (stepPreviewEl) {
      stepPreviewEl.remove();
      stepPreviewEl = null;
    }
  }

  function nodePosition(
    node: CommitNode,
    overrides?: Map<string, LayoutPosition>,
  ): LayoutPosition {
    const overridden = overrides?.get(node.hash);
    if (overridden) return overridden;
    const computed = layoutPositions.get(node.hash);
    if (computed) return computed;
    const commitIdx = node.commitIndex ?? 0;
    const laneIdx = node.laneIndex ?? 0;
    const stepSpacing = activeStepSpacing();
    return orientation === "top-down"
      ? { x: laneCoord(laneIdx), y: commitLeft + commitIdx * stepSpacing }
      : { x: commitLeft + commitIdx * stepSpacing, y: laneCoord(laneIdx) };
  }

  function previewNodePosition(
    node: CommitNode,
    targetLane: number,
    targetStep: number,
  ): LayoutPosition {
    const stagger = layoutMode === "staggered" ? targetLane * 31 : 0;
    const stepSpacing = activeStepSpacing();
    if (orientation === "top-down") {
      return {
        x: laneCoord(targetLane),
        y: commitLeft + targetStep * stepSpacing + stagger,
      };
    }
    return {
      x: commitLeft + targetStep * stepSpacing + stagger,
      y: laneCoord(targetLane),
    };
  }

  function findNodeAtPlacement(
    point: LayoutPosition,
    laneIndex: number,
    commitIndex: number,
    isExistingLane: boolean,
  ): string | null {
    for (const hash of state.nodeHashes) {
      const node = state.nodesByHash[hash];
      if (!node) continue;
      const pos = nodePosition(node);
      if (Math.hypot(pos.x - point.x, pos.y - point.y) <= 24) {
        return hash;
      }
      if (
        isExistingLane &&
        layoutMode !== "unique" &&
        (node.laneIndex ?? 0) === laneIndex &&
        (node.commitIndex ?? 0) === commitIndex
      ) {
        return hash;
      }
    }
    return null;
  }

  function setTool(tool: string): void {
    let nextTool = tool;
    if (nextTool === activeTool && ["node", "branch", "connect"].includes(nextTool)) {
      nextTool = "select";
    }
    activeTool = nextTool;
    grid.dataset.tool = nextTool;
    if (nextTool !== "connect") connectSourceId = null;
    if (nextTool !== "branch") hideLanePreview();
    if (nextTool !== "branch" && nextTool !== "node") hideStepPreview();

    hotbar.querySelectorAll<HTMLButtonElement>("button[data-tool]").forEach((button) => {
      button.classList.toggle("active", button.dataset.tool === nextTool);
    });

    if (nextTool === "connect") {
      updateStatusText("Select source node");
    } else {
      updateStatusText();
    }
    options.onToolChange?.(nextTool);
  }

  function setMoveMode(mode: MoveMode): void {
    moveMode = mode;
    const isCluster = mode === "cluster";
    clusterToggleBtn.classList.toggle("active", isCluster);
    clusterToggleBtn.setAttribute("aria-pressed", String(isCluster));
    clusterToggleBtn.title = isCluster
      ? "Cluster unit lock ON (click for Free mode)"
      : "Free move mode ON (click for Cluster unit lock)";
    const label = clusterToggleBtn.querySelector("span");
    if (label) label.textContent = isCluster ? "Cluster" : "Free";
  }

  function updateSelectionClasses(): void {
    grid.querySelectorAll<HTMLElement>(".canvas-node").forEach((el) => {
      const id = el.dataset.nodeId ?? "";
      el.classList.toggle("selected", selected.has(id));
      el.classList.toggle("active-detail", id === lastSelectedId);
    });
    grid.querySelectorAll<HTMLElement>(".branch-label").forEach((label) => {
      const branchId = label.dataset.branch ?? "";
      const bNodes = getBranchNodes(state, branchId);
      const allSelected = bNodes.length > 0 && bNodes.every((n) => selected.has(n.hash));
      label.classList.toggle("selected", allSelected);
    });
  }

  function selectNodeIds(ids: Iterable<string>, additive = false): void {
    if (!additive) selected.clear();
    let last: string | null = additive ? lastSelectedId : null;
    for (const id of ids) {
      if (state.nodesByHash[id]) {
        selected.add(id);
        last = id;
      }
    }
    lastSelectedId = last;
    updateSelectionClasses();
  }

  function isBranchFullySelected(branchId: string): boolean {
    const branchNodeIds = getBranchNodes(state, branchId).map((n) => n.hash);
    return branchNodeIds.length > 0 && branchNodeIds.every((id) => selected.has(id));
  }

  function toggleBranchSelection(branchId: string, additive: boolean): boolean {
    const branchNodeIds = getBranchNodes(state, branchId).map((n) => n.hash);
    const allAlreadySelected = isBranchFullySelected(branchId);

    if (allAlreadySelected && (additive || selected.size === branchNodeIds.length)) {
      branchNodeIds.forEach((id) => selected.delete(id));
      if (lastSelectedId && !selected.has(lastSelectedId)) {
        lastSelectedId = Array.from(selected)[selected.size - 1] ?? null;
      }
      updateSelectionClasses();
      return false;
    }

    selectNodeIds(branchNodeIds, additive);
    return true;
  }

  function getDepthTier(branchId: string | undefined): number {
    if (!branchId) return 0;
    return Math.min(DEPTH_STROKE_WIDTHS.length - 1, getBranchDepth(state, branchId));
  }

  function applyNodeVisualStyle(element: HTMLElement, node: CommitNode): void {
    if (isCustomColor(node.color, [DEFAULT_NODE_HEX, DEFAULT_BLACK_HEX])) {
      element.style.background = node.color;
    } else {
      element.style.removeProperty("background");
    }

    if (depthScaling) {
      const tier = getDepthTier(node.branch);
      const size = DEPTH_NODE_SIZES[tier]!;
      const border = DEPTH_NODE_BORDERS[tier]!;
      element.style.width = `${size}px`;
      element.style.height = `${size}px`;
      element.style.borderWidth = `${border}px`;
    } else {
      element.style.removeProperty("width");
      element.style.removeProperty("height");
      element.style.removeProperty("border-width");
    }
  }

  function syncRender(rebuildNodes = false): void {
    const layoutInput = new Map<string, LayoutNode>();
    for (const hash of state.nodeHashes) {
      const node = state.nodesByHash[hash];
      if (!node) continue;
      layoutInput.set(hash, {
        laneIndex: node.laneIndex ?? 0,
        commitIndex: node.commitIndex ?? 0,
      });
    }

    layoutPositions = resolveLayoutPositions(layoutInput, {
      mode: layoutMode,
      orientation,
      commitLeft,
      commitSpacing,
      laneTop,
      laneSpacing,
    });

    if (rebuildNodes) {
      grid.querySelectorAll(".canvas-node").forEach((el) => el.remove());
    } else {
      grid.querySelectorAll<HTMLElement>(".canvas-node").forEach((el) => {
        const id = el.dataset.nodeId;
        if (!id || !state.nodesByHash[id]) el.remove();
      });
    }

    const fragment = document.createDocumentFragment();
    for (const hash of state.nodeHashes) {
      const node = state.nodesByHash[hash];
      if (!node) continue;

      let element = grid.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(hash)}"]`);
      if (!element) {
        element = createNodeElement(node);
        fragment.appendChild(element);
      } else {
        updateNodeElement(element, node);
      }

      const pos = nodePosition(node);
      element.style.left = `${pos.x}px`;
      element.style.top = `${pos.y}px`;
    }
    if (fragment.childNodes.length > 0) {
      grid.appendChild(fragment);
    }

    renderLanes();
    renderBranchLabels();
    redrawEdges();
    updateSelectionClasses();
    refreshSidebars();
  }

  function updateNodeElement(element: HTMLElement, node: CommitNode): void {
    const branch = node.branch ? state.branches[node.branch] : undefined;
    const titleEl = element.querySelector(".node-title");
    if (titleEl) titleEl.textContent = node.title ?? node.hash;
    const metaEl = element.querySelector(".node-meta");
    if (metaEl) metaEl.textContent = branch?.name ?? node.branch ?? "";
    const typeEl = element.querySelector(".node-type");
    if (typeEl) {
      typeEl.textContent = node.parents.length > 1 ? "MERGE" : "COMMIT";
    }
    applyNodeVisualStyle(element, node);
  }

  function createNodeElement(node: CommitNode): HTMLElement {
    const element = document.createElement("article");
    element.className = "canvas-node";
    element.dataset.nodeId = node.hash;
    element.tabIndex = 0;
    const branchName = (node.branch ? state.branches[node.branch]?.name : undefined) ?? node.branch ?? "";
    const nodeType = node.parents.length > 1 ? "MERGE" : "COMMIT";

    element.innerHTML = `
      <span class="node-dot"></span>
      <div class="node-details">
        <div class="node-type">${nodeType}</div>
        <div class="node-title">${escapeHtml(node.title ?? node.hash)}</div>
        <div class="node-meta">${escapeHtml(branchName)}</div>
        <button class="node-edit" type="button" title="Edit commit" aria-label="Edit commit">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l4.5-1 9.8-9.8a2 2 0 00-2.8-2.8L5.7 16.2 4 20zm10.8-12.2l2.8 2.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </div>
    `;

    applyNodeVisualStyle(element, node);

    const editBtn = element.querySelector<HTMLButtonElement>(".node-edit");
    editBtn?.addEventListener("pointerdown", (event) => event.stopPropagation());
    editBtn?.addEventListener("click", (event) => {
      event.stopPropagation();
      openNodeEditor(node.hash);
    });

    makeNodeInteractive(element);
    return element;
  }

  function renderLanes(): void {
    grid.querySelectorAll(".lane-row:not(.lane-preview)").forEach((el) => el.remove());
    const fragment = document.createDocumentFragment();
    const display = getDisplayLanes(state);
    const guideSet = new Set(display.guides);
    const allDisplayed = [...display.occupied, ...display.guides].sort((a, b) => b - a);

    for (const laneIndex of allDisplayed) {
      const row = document.createElement("div");
      const isGuide = guideSet.has(laneIndex);
      row.className = [
        "lane-row",
        orientation === "top-down" ? "lane-row--vertical" : "",
        isGuide ? "lane-row--guide" : "",
      ]
        .filter(Boolean)
        .join(" ");

      const coord = laneCoord(laneIndex);
      if (orientation === "top-down") {
        row.style.left = `${coord}px`;
      } else {
        row.style.top = `${coord}px`;
      }
      row.innerHTML = `<span>${laneIndex}</span><div class="lane-line"></div>`;
      fragment.appendChild(row);
    }

    grid.appendChild(fragment);
  }

  function renderBranchLabels(): void {
    grid.querySelectorAll(".branch-label").forEach((label) => label.remove());
    const fragment = document.createDocumentFragment();

    for (const branchId of state.branchOrder) {
      const branch = state.branches[branchId];
      if (!branch) continue;
      const bNodes = getBranchNodes(state, branchId);
      const firstNode = bNodes[0];
      if (!firstNode) continue;

      const pos = nodePosition(firstNode);
      const label = document.createElement("button");
      label.type = "button";
      label.className = "branch-label";
      label.dataset.branch = branchId;
      label.textContent = branch.name;

      if (isCustomColor(branch.color, [DEFAULT_BRANCH_HEX, DEFAULT_BLACK_HEX])) {
        label.style.borderLeft = `3px solid ${branch.color}`;
      }

      if (orientation === "top-down") {
        label.style.left = `${pos.x - 86}px`;
        label.style.top = `${pos.y - 34}px`;
      } else {
        label.style.left = `${pos.x - 76}px`;
        label.style.top = `${pos.y - 29}px`;
      }

      makeBranchLabelInteractive(label, branchId);
      fragment.appendChild(label);
    }

    grid.appendChild(fragment);
  }

  function getVisualStepIndex(node: CommitNode): number {
    if (layoutMode === "unique") {
      const seq = state.nodeHashes.indexOf(node.hash);
      return seq >= 0 ? seq : (node.commitIndex ?? 0);
    }
    return node.commitIndex ?? 0;
  }

  function makeBranchLabelInteractive(label: HTMLElement, branchId: string): void {
    label.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.stopPropagation();

      if (event.ctrlKey || event.metaKey) {
        toggleBranchSelection(branchId, true);
        return;
      }

      const startBranchLane = getBranchLaneIndex(state, branchId) ?? 0;
      const startX = event.clientX;
      const startY = event.clientY;
      let dragging = false;

      const clusterIds = moveMode === "cluster"
        ? getClusterBranchIds(state, branchId)
        : [branchId];
      const movedNodes = Object.values(state.nodesByHash).filter(
        (n) => n.branch && clusterIds.includes(n.branch),
      );
      const movedIdSet = new Set(movedNodes.map((n) => n.hash));
      const startSteps = new Map(movedNodes.map((n) => [n.hash, getVisualStepIndex(n)]));
      const startLanes = new Map(movedNodes.map((n) => [n.hash, n.laneIndex ?? 0]));
      const startPoint = toCanvasPoint(event);
      const startPointerLane = analyzeLaneTarget(startPoint, false).laneIndex;
      const stepSpacing = activeStepSpacing();

      label.setPointerCapture(event.pointerId);

      const move = (moveEvent: PointerEvent): void => {
        if (!dragging && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 5) {
          dragging = true;
          label.classList.add("dragging");
        }
        if (!dragging) return;

        const point = toCanvasPoint(moveEvent);
        const dropTarget = analyzeLaneTarget(point, moveMode === "cluster");
        showLanePreview(dropTarget);
        showStepPreview(point, movedIdSet);

        const laneOffset = dropTarget.laneIndex - startPointerLane;
        const stepOffset = orientation === "top-down"
          ? Math.round((moveEvent.clientY - startY) / scale / stepSpacing)
          : Math.round((moveEvent.clientX - startX) / scale / stepSpacing);

        const overrides = new Map<string, LayoutPosition>();
        for (const node of movedNodes) {
          const nextLane = (startLanes.get(node.hash) ?? 0) + laneOffset;
          const nextStep = Math.max(0, (startSteps.get(node.hash) ?? 0) + stepOffset);
          const pos = previewNodePosition(node, nextLane, nextStep);
          overrides.set(node.hash, pos);
          const el = grid.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(node.hash)}"]`);
          if (el) {
            el.style.left = `${pos.x}px`;
            el.style.top = `${pos.y}px`;
          }
        }
        redrawEdges(overrides);
        refreshSidebars(overrides);
      };

      const up = (upEvent: PointerEvent): void => {
        label.removeEventListener("pointermove", move);
        label.removeEventListener("pointerup", up);
        label.classList.remove("dragging");
        hideLanePreview();
        hideStepPreview();

        if (!dragging) {
          const nowSelected = toggleBranchSelection(branchId, false);
          if (nowSelected) {
            openBranchEditor(branchId);
          } else {
            document.querySelectorAll(".editor-popover").forEach((editor) => editor.remove());
          }
          return;
        }

        const point = toCanvasPoint(upEvent);
        const dropTarget = analyzeLaneTarget(point, moveMode === "cluster");
        const laneOffset = dropTarget.laneIndex - startPointerLane;
        const stepOffset = orientation === "top-down"
          ? Math.round((upEvent.clientY - startY) / scale / stepSpacing)
          : Math.round((upEvent.clientX - startX) / scale / stepSpacing);

        if (
          dropTarget.kind === "out-of-bounds" ||
          (laneOffset === 0 && stepOffset === 0 && !dropTarget.insertBetween)
        ) {
          syncRender();
          return;
        }

        saveAction();
        if (moveMode === "cluster") {
          moveBranchCluster(
            state,
            branchId,
            dropTarget.insertBetween ? dropTarget.laneIndex : startBranchLane + laneOffset,
            layoutMode === "unique" ? 0 : stepOffset,
            { ...(dropTarget.insertBetween ? { insertBetween: dropTarget.insertBetween } : {}) },
          );
        } else {
          moveNodes(
            state,
            movedNodes.map((n) => n.hash),
            laneOffset,
            layoutMode === "unique" ? 0 : stepOffset,
            { mode: "free" },
          );
        }

        if (layoutMode === "unique" && stepOffset !== 0) {
          const seqIdx = sequenceIndexAtPoint(point, movedIdSet);
          moveNodesToSequenceIndex(state, movedIdSet, seqIdx);
        }
        syncRender();
      };

      label.addEventListener("pointermove", move);
      label.addEventListener("pointerup", up);
    });
  }

  function redrawEdges(positionOverrides?: Map<string, LayoutPosition>): void {
    branchSvg.replaceChildren();
    const fragment = document.createDocumentFragment();
    const edges = collectRenderEdges(state);

    for (const edge of edges) {
      const source = state.nodesByHash[edge.source];
      const target = state.nodesByHash[edge.target];
      if (!source || !target) continue;

      const p1 = nodePosition(source, positionOverrides);
      const p2 = nodePosition(target, positionOverrides);

      let d: string;
      if (orientation === "top-down") {
        const top = p1.y <= p2.y ? p1 : p2;
        const bottom = p1.y <= p2.y ? p2 : p1;
        const curve = Math.max(28, Math.abs(bottom.y - top.y) * 0.45);
        d = `M ${top.x} ${top.y} C ${top.x} ${top.y + curve}, ${bottom.x} ${bottom.y - curve}, ${bottom.x} ${bottom.y}`;
      } else {
        const left = p1.x <= p2.x ? p1 : p2;
        const right = p1.x <= p2.x ? p2 : p1;
        const curve = Math.max(28, Math.abs(right.x - left.x) * 0.45);
        d = `M ${left.x} ${left.y} C ${left.x + curve} ${left.y}, ${right.x - curve} ${right.y}, ${right.x} ${right.y}`;
      }

      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.classList.add("canvas-edge");
      path.setAttribute("d", d);

      const branchColor = state.branches[edge.branchId]?.color;
      if (isCustomColor(branchColor, [DEFAULT_BRANCH_HEX, DEFAULT_BLACK_HEX])) {
        path.style.stroke = branchColor!;
      }
      if (depthScaling) {
        const tier = getDepthTier(edge.branchId);
        path.style.strokeWidth = `${DEPTH_STROKE_WIDTHS[tier]!}px`;
      }
      fragment.appendChild(path);
    }

    for (const branchId of state.branchOrder) {
      const branch = state.branches[branchId];
      if (!branch?.isOngoing) continue;
      const bNodes = getBranchNodes(state, branchId);
      const last = bNodes[bNodes.length - 1];
      if (!last) continue;

      const pos = nodePosition(last, positionOverrides);
      const tailLen = layoutMode === "unique" ? 120 : 180;
      const d = orientation === "top-down"
        ? `M ${pos.x} ${pos.y} C ${pos.x} ${pos.y + 24}, ${pos.x} ${pos.y + 56}, ${pos.x} ${pos.y + tailLen}`
        : `M ${pos.x} ${pos.y} C ${pos.x + 24} ${pos.y}, ${pos.x + 56} ${pos.y}, ${pos.x + tailLen} ${pos.y}`;

      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.classList.add("canvas-edge");
      path.setAttribute("d", d);
      if (isCustomColor(branch.color, [DEFAULT_BRANCH_HEX, DEFAULT_BLACK_HEX])) {
        path.style.stroke = branch.color;
      }
      if (depthScaling) {
        const tier = getDepthTier(branchId);
        path.style.strokeWidth = `${DEPTH_STROKE_WIDTHS[tier]!}px`;
      }
      fragment.appendChild(path);
    }

    branchSvg.appendChild(fragment);
  }

  function getDraggedNodeGroup(anchorId: string): CommitNode[] {
    const seedIds = selected.has(anchorId) ? Array.from(selected) : [anchorId];
    if (moveMode === "free") {
      return seedIds
        .map((id) => state.nodesByHash[id])
        .filter((n): n is CommitNode => Boolean(n));
    }

    const clusterBranches = new Set<string>();
    for (const id of seedIds) {
      const bId = state.nodesByHash[id]?.branch;
      if (!bId) continue;
      for (const member of getClusterBranchIds(state, bId)) {
        clusterBranches.add(member);
      }
    }
    return Object.values(state.nodesByHash).filter(
      (n) => n.branch && clusterBranches.has(n.branch),
    );
  }

  function makeNodeInteractive(element: HTMLElement): void {
    element.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      const id = element.dataset.nodeId ?? "";
      if (!state.nodesByHash[id]) return;

      if (activeTool === "connect") {
        const startX = event.clientX;
        const startY = event.clientY;
        const startPan = { ...pan };
        let moved = false;
        const move = (moveEvent: PointerEvent): void => {
          moved ||= Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 5;
          if (!moved) return;
          pan.x = startPan.x + moveEvent.clientX - startX;
          pan.y = startPan.y + moveEvent.clientY - startY;
          applyTransform();
        };
        const up = (): void => {
          element.removeEventListener("pointermove", move);
          element.removeEventListener("pointerup", up);
          if (moved) return;
          if (!connectSourceId) {
            connectSourceId = id;
            updateStatusText("Select target node");
          } else if (connectSourceId !== id) {
            saveAction();
            connectNodes(state, connectSourceId, id);
            connectSourceId = null;
            updateStatusText("Connection created");
            syncRender();
          }
        };
        element.addEventListener("pointermove", move);
        element.addEventListener("pointerup", up);
        return;
      }

      if (activeTool !== "select" && activeTool !== "node" && activeTool !== "branch") {
        return;
      }

      const isAdditive = event.ctrlKey || event.metaKey;
      const wasSelected = selected.has(id);
      const wasSoleSelected = wasSelected && selected.size === 1;

      if (!wasSelected) {
        selectNodeIds([id], isAdditive);
      }

      const startX = event.clientX;
      const startY = event.clientY;
      const anchorPoint = toCanvasPoint(event);
      const startPointerLane = analyzeLaneTarget(anchorPoint, false).laneIndex;

      const previewGroup = getDraggedNodeGroup(id);
      const previewIdSet = new Set(previewGroup.map((n) => n.hash));
      const startSteps = new Map(previewGroup.map((n) => [n.hash, getVisualStepIndex(n)]));
      const startLanes = new Map(previewGroup.map((n) => [n.hash, n.laneIndex ?? 0]));
      const draggedIds = selected.has(id) ? Array.from(selected) : [id];
      const stepSpacing = activeStepSpacing();
      let hasDragged = false;

      element.setPointerCapture(event.pointerId);

      const move = (moveEvent: PointerEvent): void => {
        if (!hasDragged && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 4) {
          hasDragged = true;
          element.classList.add("dragging");
        }
        if (!hasDragged) return;

        const point = toCanvasPoint(moveEvent);
        const dropTarget = analyzeLaneTarget(point, moveMode === "cluster");
        showLanePreview(dropTarget);
        showStepPreview(point, previewIdSet);

        const laneOffset = dropTarget.laneIndex - startPointerLane;
        const stepOffset = orientation === "top-down"
          ? Math.round((moveEvent.clientY - startY) / scale / stepSpacing)
          : Math.round((moveEvent.clientX - startX) / scale / stepSpacing);

        const overrides = new Map<string, LayoutPosition>();
        for (const node of previewGroup) {
          const nextLane = (startLanes.get(node.hash) ?? 0) + laneOffset;
          const nextStep = Math.max(0, (startSteps.get(node.hash) ?? 0) + stepOffset);
          const pos = previewNodePosition(node, nextLane, nextStep);
          overrides.set(node.hash, pos);
          const el = grid.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(node.hash)}"]`);
          if (el) {
            el.style.left = `${pos.x}px`;
            el.style.top = `${pos.y}px`;
          }
        }
        redrawEdges(overrides);
        refreshSidebars(overrides);
      };

      const up = (upEvent: PointerEvent): void => {
        element.removeEventListener("pointermove", move);
        element.removeEventListener("pointerup", up);
        element.classList.remove("dragging");
        hideLanePreview();
        hideStepPreview();

        if (!hasDragged) {
          if (isAdditive && wasSelected) {
            selected.delete(id);
            if (lastSelectedId === id) {
              lastSelectedId = Array.from(selected)[selected.size - 1] ?? null;
            }
            updateSelectionClasses();
          } else if (!isAdditive && wasSoleSelected) {
            selected.clear();
            lastSelectedId = null;
            updateSelectionClasses();
          } else if (!isAdditive && wasSelected) {
            selectNodeIds([id], false);
          }
          return;
        }

        const point = toCanvasPoint(upEvent);
        const dropTarget = analyzeLaneTarget(point, moveMode === "cluster");
        const laneOffset = dropTarget.laneIndex - startPointerLane;
        const stepOffset = orientation === "top-down"
          ? Math.round((upEvent.clientY - startY) / scale / stepSpacing)
          : Math.round((upEvent.clientX - startX) / scale / stepSpacing);

        if (
          dropTarget.kind === "out-of-bounds" ||
          (laneOffset === 0 && stepOffset === 0 && !dropTarget.insertBetween)
        ) {
          syncRender();
          return;
        }

        saveAction();
        moveNodes(
          state,
          draggedIds,
          laneOffset,
          layoutMode === "unique" ? 0 : stepOffset,
          {
            mode: moveMode,
            ...(dropTarget.insertBetween ? { insertBetween: dropTarget.insertBetween } : {}),
          },
        );

        if (layoutMode === "unique" && stepOffset !== 0) {
          const seqIdx = sequenceIndexAtPoint(point, previewIdSet);
          moveNodesToSequenceIndex(state, previewIdSet, seqIdx);
        }

        syncRender();
      };

      element.addEventListener("pointermove", move);
      element.addEventListener("pointerup", up);
    });
  }

  function placeAtCanvasPoint(tool: "node" | "branch", point: LayoutPosition): void {
    const allowInsertBetween = tool === "branch";
    const laneTarget = analyzeLaneTarget(point, allowInsertBetween);
    if (laneTarget.kind === "out-of-bounds") {
      return;
    }

    const laneIndex = laneTarget.laneIndex;
    const commitIndex = commitAtPoint(point.x, point.y);

    const existingHit = findNodeAtPlacement(
      point,
      laneIndex,
      commitIndex,
      laneTarget.kind === "existing",
    );
    if (existingHit) {
      selectNodeIds([existingHit], false);
      return;
    }

    const insertAtSequenceIndex =
      layoutMode === "unique" ? sequenceIndexAtPoint(point) : undefined;

    saveAction();
    if (tool === "branch") {
      const singleSelectedId =
        autoConnectNewBranch && selected.size === 1 ? Array.from(selected)[0] : undefined;
      createBranch(state, {
        targetLane: laneIndex,
        ...(laneTarget.insertBetween ? { insertBetween: laneTarget.insertBetween } : {}),
        ...(singleSelectedId ? { fromNodeId: singleSelectedId } : {}),
        initialNode: {
          ...(layoutMode !== "unique" ? { commitIndex } : {}),
          laneIndex,
          mode: moveMode,
          ...(insertAtSequenceIndex !== undefined ? { insertAtSequenceIndex } : {}),
        },
      });
      syncRender();
      return;
    }

    insertNode(state, {
      laneIndex,
      ...(layoutMode !== "unique" ? { commitIndex } : {}),
      mode: moveMode,
      ...(insertAtSequenceIndex !== undefined ? { insertAtSequenceIndex } : {}),
    });
    syncRender();
  }

  function openNodeEditor(id: string): void {
    const node = state.nodesByHash[id];
    if (!node) return;
    document.querySelectorAll(".editor-popover").forEach((editor) => editor.remove());

    const branchOptions = state.branchOrder
      .map((bId) => {
        const branch = state.branches[bId];
        if (!branch) return "";
        const selectedAttr = node.branch === bId ? "selected" : "";
        return `<option value="${escapeHtml(bId)}" ${selectedAttr}>${escapeHtml(branch.name)}</option>`;
      })
      .join("");

    const dialog = document.createElement("div");
    dialog.className = "editor-popover";
    dialog.innerHTML = `
      <strong>Edit commit</strong>
      <label>Title<input name="title" value="${escapeHtml(node.title ?? node.hash)}"></label>
      <label>Branch<select name="branch">${branchOptions}</select></label>
      <label>Author<input name="author" value="${escapeHtml(node.author)}"></label>
      <div class="datetime-row">
        <label>Date<input name="date" type="date" value="${timestampToDate(node.timestamp)}"></label>
        <label>Time<input name="time" type="time" step="1" value="${timestampToTime(node.timestamp)}"></label>
      </div>
      <label>Message<textarea name="message">${escapeHtml(node.message)}</textarea></label>
      <label>Description<textarea name="description">${escapeHtml(node.description ?? "")}</textarea></label>
      <label>Color<input name="color" type="color" value="${escapeHtml(node.color || DEFAULT_NODE_HEX)}"></label>
      <div class="editor-actions"><button type="button" data-action="cancel">Cancel</button><button type="button" data-action="save">Save</button></div>
    `;
    document.body.appendChild(dialog);

    dialog.querySelector<HTMLButtonElement>('[data-action="cancel"]')!.onclick = () => dialog.remove();
    dialog.querySelector<HTMLButtonElement>('[data-action="save"]')!.onclick = () => {
      saveAction();
      const title = dialog.querySelector<HTMLInputElement>('[name="title"]')!.value;
      const branchId = dialog.querySelector<HTMLSelectElement>('[name="branch"]')!.value;
      const author = dialog.querySelector<HTMLInputElement>('[name="author"]')!.value;
      const dateValue = dialog.querySelector<HTMLInputElement>('[name="date"]')!.value;
      const timeValue = dialog.querySelector<HTMLInputElement>('[name="time"]')!.value || "00:00:00";
      const parsedTimestamp = Date.parse(`${dateValue}T${timeValue}`);
      const message = dialog.querySelector<HTMLTextAreaElement>('[name="message"]')!.value;
      const description = dialog.querySelector<HTMLTextAreaElement>('[name="description"]')!.value;
      const color = dialog.querySelector<HTMLInputElement>('[name="color"]')!.value;

      editNode(state, id, {
        title,
        branchId,
        author,
        timestamp: Number.isNaN(parsedTimestamp) ? node.timestamp : Math.floor(parsedTimestamp / 1000),
        message,
        description,
        color,
      });

      dialog.remove();
      syncRender();
    };
  }

  function openBranchEditor(branchId: string): void {
    const branch = state.branches[branchId];
    if (!branch) return;
    document.querySelectorAll(".editor-popover").forEach((editor) => editor.remove());

    const isRoot = branchId === state.rootBranchId;
    const parentOptions = state.branchOrder
      .filter((candidateId) => candidateId !== branchId)
      .map((candidateId) => {
        const candidate = state.branches[candidateId];
        if (!candidate) return "";
        const selectedAttr = branch.parentBranchId === candidateId ? "selected" : "";
        return `<option value="${escapeHtml(candidateId)}" ${selectedAttr}>${escapeHtml(candidate.name)}</option>`;
      })
      .join("");

    const dialog = document.createElement("div");
    dialog.className = "editor-popover";
    dialog.innerHTML = `
      <strong>Edit branch</strong>
      <div class="branch-name-row">
        <label>Name<input name="name" value="${escapeHtml(branch.name)}"></label>
        <label class="ongoing-toggle"><input name="ongoing" type="checkbox" ${branch.isOngoing ? "checked" : ""}><span>Ongoing</span></label>
      </div>
      ${!isRoot ? `<label>Parent branch<select name="parent">${parentOptions}</select></label>` : ""}
      <label>Description<textarea name="description">${escapeHtml(branch.description ?? "")}</textarea></label>
      <label>Color<input name="color" type="color" value="${escapeHtml(branch.color || DEFAULT_BRANCH_HEX)}"></label>
      <div class="editor-actions"><button type="button" data-action="cancel">Cancel</button><button type="button" data-action="save">Save</button></div>
    `;
    document.body.appendChild(dialog);

    dialog.querySelector<HTMLButtonElement>('[data-action="cancel"]')!.onclick = () => dialog.remove();
    dialog.querySelector<HTMLButtonElement>('[data-action="save"]')!.onclick = () => {
      saveAction();
      const name = dialog.querySelector<HTMLInputElement>('[name="name"]')!.value.trim() || branch.name;
      const isOngoing = dialog.querySelector<HTMLInputElement>('[name="ongoing"]')!.checked;
      const description = dialog.querySelector<HTMLTextAreaElement>('[name="description"]')!.value;
      const color = dialog.querySelector<HTMLInputElement>('[name="color"]')!.value;
      const parentSelect = dialog.querySelector<HTMLSelectElement>('[name="parent"]');

      editBranch(state, branchId, {
        name,
        isOngoing,
        description,
        color,
        ...(parentSelect ? { parentBranchId: parentSelect.value } : {}),
      });

      dialog.remove();
      syncRender();
    };
  }

  function openLoadHistoryDialog(): void {
    document.querySelectorAll(".editor-popover").forEach((editor) => editor.remove());
    let activeSource: "json" | "local" | "remote" = "json";

    const dialog = document.createElement("div");
    dialog.className = "editor-popover";
    dialog.innerHTML = `
      <strong>Load History</strong>
      <div class="load-source-tabs" role="tablist">
        <button type="button" data-source="json" class="active">JSON File</button>
        <button type="button" data-source="local">Local Repo</button>
        <button type="button" data-source="remote">Online Repo</button>
      </div>
      <div class="load-panel" data-panel="json">
        <label>Select GitTrail JSON file<input name="file" type="file" accept=".json,application/json"></label>
      </div>
      <div class="load-panel" data-panel="local" hidden>
        <div class="folder-picker-row">
          <button type="button" class="secondary-button" data-action="browse-folder">Choose Repository Folder…</button>
          <input name="repoPath" type="text" readonly placeholder="No folder selected">
        </div>
      </div>
      <div class="load-panel" data-panel="remote" hidden>
        <label>Online Git repository URL<input name="repoUrl" type="url" placeholder="https://github.com/owner/repo.git"></label>
      </div>
      <div class="editor-error" role="alert"></div>
      <div class="editor-actions">
        <button type="button" data-action="cancel">Cancel</button>
        <button type="button" data-action="load">Load</button>
      </div>
    `;
    document.body.appendChild(dialog);

    const fileInput = dialog.querySelector<HTMLInputElement>('[name="file"]')!;
    const localInput = dialog.querySelector<HTMLInputElement>('[name="repoPath"]')!;
    const browseFolderBtn = dialog.querySelector<HTMLButtonElement>('[data-action="browse-folder"]')!;
    const remoteInput = dialog.querySelector<HTMLInputElement>('[name="repoUrl"]')!;
    const errorEl = dialog.querySelector<HTMLElement>(".editor-error")!;
    const loadBtn = dialog.querySelector<HTMLButtonElement>('[data-action="load"]')!;

    browseFolderBtn.addEventListener("click", async () => {
      errorEl.textContent = "";
      browseFolderBtn.disabled = true;
      browseFolderBtn.textContent = "Opening folder picker…";
      try {
        const picked = await pickLocalRepositoryFolder();
        if (picked) {
          localInput.value = picked;
        }
      } catch (err) {
        errorEl.textContent = err instanceof Error ? err.message : "Could not open folder picker.";
      } finally {
        browseFolderBtn.disabled = false;
        browseFolderBtn.textContent = "Choose Repository Folder…";
      }
    });

    dialog.querySelectorAll<HTMLButtonElement>("[data-source]").forEach((tab) => {
      tab.addEventListener("click", () => {
        activeSource = (tab.dataset.source as "json" | "local" | "remote") ?? "json";
        dialog.querySelectorAll<HTMLButtonElement>("[data-source]").forEach((btn) => {
          btn.classList.toggle("active", btn === tab);
        });
        dialog.querySelectorAll<HTMLElement>("[data-panel]").forEach((panel) => {
          panel.hidden = panel.dataset.panel !== activeSource;
        });
        errorEl.textContent = "";
      });
    });

    dialog.querySelector<HTMLButtonElement>('[data-action="cancel"]')!.onclick = () => dialog.remove();

    loadBtn.onclick = async () => {
      errorEl.textContent = "";
      loadBtn.disabled = true;
      loadBtn.textContent = "Loading…";

      try {
        let nextState: LaneState;

        if (activeSource === "json") {
          const file = fileInput.files?.[0];
          if (!file) {
            throw new Error("Please select a JSON file to load.");
          }
          const parsed = JSON.parse(await file.text()) as unknown;
          nextState = parseHistoryPayload(parsed);
        } else if (activeSource === "local") {
          const repoPath = localInput.value.trim();
          if (!repoPath) {
            throw new Error("Please choose a local repository folder first.");
          }
          const loaded = await loadLocalRepositoryHistory(repoPath);
          nextState = loaded.state;
        } else {
          const repoUrl = remoteInput.value.trim();
          if (!repoUrl) {
            throw new Error("Please enter an online repository URL.");
          }
          const loaded = await loadRemoteRepositoryHistory(repoUrl);
          nextState = loaded.state;
        }

        saveAction();
        state = nextState;
        selected.clear();
        lastSelectedId = null;
        dialog.remove();
        syncRender(true);
        centerViewport(false);
      } catch (err) {
        errorEl.textContent = err instanceof Error ? err.message : "Failed to load history.";
      } finally {
        loadBtn.disabled = false;
        loadBtn.textContent = "Load";
      }
    };
  }

  function deleteSelection(): void {
    if (!selected.size) return;
    saveAction();
    deleteNodes(state, selected);
    selected.clear();
    lastSelectedId = null;
    syncRender();
  }

  function splitSelection(): void {
    if (!selected.size) return;
    saveAction();
    const created = splitBranch(state, selected);
    selected.clear();
    lastSelectedId = null;
    syncRender();
    if (created) {
      updateStatusText(`Split into ${created.name}`);
    }
  }

  function mergeSelection(): void {
    if (!selected.size) return;
    const distinctBranches = new Set(
      Array.from(selected)
        .map((id) => state.nodesByHash[id]?.branch)
        .filter((b): b is string => Boolean(b)),
    );
    if (distinctBranches.size < 2) {
      updateStatusText("Select nodes from 2+ branches");
      return;
    }

    saveAction();
    const result = mergeBranches(state, selected, { byNodeIds: true });
    selected.clear();
    lastSelectedId = null;
    syncRender();
    if (result) {
      updateStatusText(`Merged into ${result.branch.name}`);
    }
  }

  function copySelection(isCut = false): void {
    if (!selected.size) return;
    const selectedNodes = Array.from(selected)
      .map((id) => state.nodesByHash[id])
      .filter((n): n is CommitNode => Boolean(n))
      .sort((a, b) => (a.commitIndex ?? 0) - (b.commitIndex ?? 0));

    if (selectedNodes.length === 0) return;
    const baseLane = selectedNodes[0]!.laneIndex ?? 0;
    const baseCommit = selectedNodes[0]!.commitIndex ?? 0;
    const indexByHash = new Map(selectedNodes.map((n, idx) => [n.hash, idx]));

    const internalEdges: Array<[number, number]> = [];
    for (const edge of collectRenderEdges(state)) {
      const fromIdx = indexByHash.get(edge.source);
      const toIdx = indexByHash.get(edge.target);
      if (fromIdx !== undefined && toIdx !== undefined) {
        internalEdges.push([fromIdx, toIdx]);
      }
    }

    clipboard = {
      items: selectedNodes.map((node) => ({
        node: structuredClone(node),
        relLane: (node.laneIndex ?? 0) - baseLane,
        relCommit: (node.commitIndex ?? 0) - baseCommit,
      })),
      internalEdges,
      isCut,
    };

    if (isCut) deleteSelection();
  }

  function pasteClipboard(point?: LayoutPosition): void {
    if (!clipboard || clipboard.items.length === 0) return;
    saveAction();

    const targetPoint = point ?? lastPointerCanvasPoint ?? {
      x: (root.clientWidth / 2 - pan.x) / scale,
      y: (root.clientHeight / 2 - pan.y) / scale,
    };
    const baseLane = analyzeLaneTarget(targetPoint, false).laneIndex;
    const baseCommit = commitAtPoint(targetPoint.x, targetPoint.y);

    const createdIds: string[] = [];
    for (const item of clipboard.items) {
      const newId = getNextNodeId(state);
      const targetLane = baseLane + item.relLane;
      const targetCommit = Math.max(0, baseCommit + item.relCommit);
      const branchId = item.node.branch && state.branches[item.node.branch]
        ? item.node.branch
        : undefined;

      insertNode(state, {
        hash: newId,
        title: item.node.title ?? newId,
        author: item.node.author,
        timestamp: item.node.timestamp,
        message: item.node.message,
        description: item.node.description ?? "",
        color: item.node.color,
        commitIndex: targetCommit,
        laneIndex: targetLane,
        parents: [],
        mode: moveMode,
        ...(branchId ? { branchId } : {}),
      });
      createdIds.push(newId);
    }

    for (const [fromIdx, toIdx] of clipboard.internalEdges) {
      const sourceId = createdIds[fromIdx];
      const targetId = createdIds[toIdx];
      if (sourceId && targetId) {
        connectNodes(state, sourceId, targetId);
      }
    }

    if (clipboard.isCut) clipboard = null;
    syncRender();
    selectNodeIds(createdIds);
  }

  // -------------------------------------------------------------------------
  // Event Wiring
  // -------------------------------------------------------------------------

  statusPill.addEventListener("click", () => {
    centerViewport(true);
  });

  hotbar.querySelectorAll<HTMLButtonElement>("button[data-tool]").forEach((button) => {
    button.addEventListener("click", () => setTool(button.dataset.tool ?? "select"));
    button.addEventListener("dragstart", (event) => {
      const tool = button.dataset.tool;
      draggingHotbarTool = tool === "branch" || tool === "node" ? tool : null;
      event.dataTransfer?.setData("text/tool", tool ?? "");
    });
    button.addEventListener("dragend", () => {
      draggingHotbarTool = null;
      hideLanePreview();
      hideStepPreview();
    });
  });

  clusterToggleBtn.addEventListener("click", () => {
    setMoveMode(moveMode === "cluster" ? "free" : "cluster");
  });

  root.querySelector<HTMLButtonElement>("#canvas-undo")!.addEventListener("click", () => undo());
  root.querySelector<HTMLButtonElement>("#canvas-redo")!.addEventListener("click", () => redo());

  grid.addEventListener("pointermove", (event) => {
    if (activeTool === "branch" || activeTool === "node") {
      const pt = toCanvasPoint(event);
      if (activeTool === "branch") {
        showLanePreview(analyzeLaneTarget(pt, true));
      }
      showStepPreview(pt);
    }
  });

  grid.addEventListener("pointerleave", () => {
    if (activeTool === "branch" || activeTool === "node") {
      hideLanePreview();
      hideStepPreview();
    }
  });

  grid.addEventListener("dragover", (event) => {
    event.preventDefault();
    const pt = toCanvasPoint(event);
    if (draggingHotbarTool === "branch") {
      showLanePreview(analyzeLaneTarget(pt, true));
    } else {
      hideLanePreview();
    }
    if (draggingHotbarTool === "branch" || draggingHotbarTool === "node") {
      showStepPreview(pt);
    }
  });

  grid.addEventListener("dragleave", (event) => {
    if (event.target === grid) {
      hideLanePreview();
      hideStepPreview();
    }
  });

  grid.addEventListener("drop", (event) => {
    event.preventDefault();
    hideLanePreview();
    hideStepPreview();
    draggingHotbarTool = null;
    const tool = event.dataTransfer?.getData("text/tool");
    if (tool !== "node" && tool !== "branch") return;
    placeAtCanvasPoint(tool, toCanvasPoint(event));
  });

  grid.addEventListener("pointerdown", (event) => {
    const target = event.target as Element | null;
    if (target?.closest(".canvas-node") || target?.closest(".branch-label")) return;
    if (event.button !== 0) return;

    const point = toCanvasPoint(event);
    lastPointerCanvasPoint = point;

    if (activeTool === "node" || activeTool === "branch") {
      const toolToPlace = activeTool;
      const startX = event.clientX;
      const startY = event.clientY;
      const startPanState = { ...pan };
      let moved = false;
      const move = (moveEvent: PointerEvent): void => {
        moved ||= Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 5;
        if (!moved) return;
        hideLanePreview();
        hideStepPreview();
        pan.x = startPanState.x + moveEvent.clientX - startX;
        pan.y = startPanState.y + moveEvent.clientY - startY;
        applyTransform();
      };
      const up = (upEvent: PointerEvent): void => {
        grid.removeEventListener("pointermove", move);
        grid.removeEventListener("pointerup", up);
        hideLanePreview();
        hideStepPreview();
        if (moved) return;
        placeAtCanvasPoint(toolToPlace, toCanvasPoint(upEvent));
      };
      grid.addEventListener("pointermove", move);
      grid.addEventListener("pointerup", up);
      return;
    }

    if (activeTool === "marquee") {
      const start = point;
      selectionBox.hidden = false;
      selectionBox.style.left = `${start.x}px`;
      selectionBox.style.top = `${start.y}px`;
      selectionBox.style.width = "0";
      selectionBox.style.height = "0";

      const move = (moveEvent: PointerEvent): void => {
        const current = toCanvasPoint(moveEvent);
        selectionBox.style.left = `${Math.min(start.x, current.x)}px`;
        selectionBox.style.top = `${Math.min(start.y, current.y)}px`;
        selectionBox.style.width = `${Math.abs(current.x - start.x)}px`;
        selectionBox.style.height = `${Math.abs(current.y - start.y)}px`;
      };

      const up = (upEvent: PointerEvent): void => {
        const current = toCanvasPoint(upEvent);
        const left = Math.min(start.x, current.x);
        const right = Math.max(start.x, current.x);
        const top = Math.min(start.y, current.y);
        const bottom = Math.max(start.y, current.y);

        const hits: string[] = [];
        for (const hash of state.nodeHashes) {
          const node = state.nodesByHash[hash];
          if (!node) continue;
          const pos = nodePosition(node);
          if (pos.x >= left && pos.x <= right && pos.y >= top && pos.y <= bottom) {
            hits.push(hash);
          }
        }
        selectNodeIds(hits, upEvent.ctrlKey || upEvent.metaKey);
        selectionBox.hidden = true;
        grid.removeEventListener("pointermove", move);
        grid.removeEventListener("pointerup", up);
      };

      grid.addEventListener("pointermove", move);
      grid.addEventListener("pointerup", up);
      return;
    }

    if (activeTool === "lasso") {
      const points: LayoutPosition[] = [point];
      lassoSvg.replaceChildren();
      const polygon = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
      polygon.setAttribute("fill", "rgba(168, 189, 210, 0.18)");
      polygon.setAttribute("stroke", "currentColor");
      polygon.setAttribute("stroke-width", "1");
      polygon.setAttribute("stroke-dasharray", "5 4");
      lassoSvg.appendChild(polygon);

      const move = (moveEvent: PointerEvent): void => {
        points.push(toCanvasPoint(moveEvent));
        polygon.setAttribute("points", points.map((item) => `${item.x},${item.y}`).join(" "));
      };

      const up = (upEvent: PointerEvent): void => {
        points.push(toCanvasPoint(upEvent));
        const hits: string[] = [];
        for (const hash of state.nodeHashes) {
          const node = state.nodesByHash[hash];
          if (!node) continue;
          const { x, y } = nodePosition(node);
          let inside = false;
          for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
            const pi = points[i]!;
            const pj = points[j]!;
            if (
              ((pi.y > y) !== (pj.y > y)) &&
              (x < ((pj.x - pi.x) * (y - pi.y)) / (pj.y - pi.y) + pi.x)
            ) {
              inside = !inside;
            }
          }
          if (inside) hits.push(hash);
        }
        selectNodeIds(hits, upEvent.ctrlKey || upEvent.metaKey);
        lassoSvg.replaceChildren();
        grid.removeEventListener("pointermove", move);
        grid.removeEventListener("pointerup", up);
      };

      grid.addEventListener("pointermove", move);
      grid.addEventListener("pointerup", up);
      return;
    }

    if (activeTool === "select") {
      if (!event.ctrlKey && !event.metaKey) selectNodeIds([]);
      startPan(event);
    } else if (activeTool === "pan" || activeTool === "connect") {
      startPan(event);
    }
  });

  function startPan(event: PointerEvent): void {
    grid.classList.add("dragging");
    grid.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startY = event.clientY;
    const startPanState = { ...pan };

    const move = (moveEvent: PointerEvent): void => {
      pan.x = startPanState.x + moveEvent.clientX - startX;
      pan.y = startPanState.y + moveEvent.clientY - startY;
      applyTransform();
    };
    const up = (): void => {
      grid.classList.remove("dragging");
      grid.removeEventListener("pointermove", move);
      grid.removeEventListener("pointerup", up);
    };
    grid.addEventListener("pointermove", move);
    grid.addEventListener("pointerup", up);
  }

  root.addEventListener("wheel", (event) => {
    event.preventDefault();
    const rect = root.getBoundingClientRect();
    const pointerX = event.clientX - rect.left;
    const pointerY = event.clientY - rect.top;
    const worldX = (pointerX - pan.x) / scale;
    const worldY = (pointerY - pan.y) / scale;
    const oldScale = scale;
    const zoomFactor = event.deltaY > 0 ? 1 / 1.1 : 1.1;
    scale = Math.min(2.5, Math.max(0.35, scale * zoomFactor));
    pan.x = pointerX - worldX * scale;
    pan.y = pointerY - worldY * scale;
    if (scale === oldScale) return;
    applyTransform();
    updateStatusText();
  }, { passive: false });

  root.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    document.querySelectorAll(".context-menu").forEach((menu) => menu.remove());

    const target = event.target as Element | null;
    const branchLabel = target?.closest<HTMLElement>(".branch-label");
    const clickedNode = target?.closest<HTMLElement>(".canvas-node");
    const clickPoint = toCanvasPoint(event);
    lastPointerCanvasPoint = clickPoint;

    if (clickedNode) {
      const nodeId = clickedNode.dataset.nodeId ?? "";
      if (nodeId && !selected.has(nodeId)) {
        selectNodeIds([nodeId]);
      }
    }

    const menu = document.createElement("div");
    menu.className = "context-menu";

    if (branchLabel?.dataset.branch) {
      const branchId = branchLabel.dataset.branch;
      const selectedBranches = new Set(
        Array.from(selected)
          .map((id) => state.nodesByHash[id]?.branch)
          .filter((b): b is string => Boolean(b)),
      );
      const canMerge = selectedBranches.size >= 2;
      const hasManualOverrides = getBranchNodes(state, branchId).some(
        (n) => n.manualLaneIndex !== undefined,
      );

      menu.innerHTML = `
        <button type="button" data-action="select-branch">Select Branch</button>
        <button type="button" data-action="edit-branch">Edit Branch</button>
        ${canMerge ? '<button type="button" data-action="merge">Merge Selected</button>' : ""}
        ${hasManualOverrides ? '<button type="button" data-action="snap-cluster">Snap to Cluster</button>' : ""}
        ${branchId !== state.rootBranchId ? '<div class="context-divider"></div><button type="button" data-action="delete-branch">Delete Branch</button>' : ""}
      `;

      menu.style.left = `${event.clientX}px`;
      menu.style.top = `${event.clientY}px`;
      document.body.appendChild(menu);

      menu.querySelectorAll<HTMLButtonElement>("button").forEach((button) => {
        button.onclick = () => {
          const action = button.dataset.action;
          if (action === "select-branch") toggleBranchSelection(branchId, true);
          if (action === "edit-branch") openBranchEditor(branchId);
          if (action === "merge") mergeSelection();
          if (action === "snap-cluster") {
            saveAction();
            resetFreeOverrides(state, branchId);
            syncRender();
          }
          if (action === "delete-branch") {
            saveAction();
            deleteBranches(state, [branchId]);
            selected.clear();
            lastSelectedId = null;
            syncRender();
          }
          menu.remove();
        };
      });
      return;
    }

    const selectedBranches = new Set(
      Array.from(selected)
        .map((id) => state.nodesByHash[id]?.branch)
        .filter((b): b is string => Boolean(b)),
    );
    const hasManualInSelection = Array.from(selected).some(
      (id) => state.nodesByHash[id]?.manualLaneIndex !== undefined,
    );

    menu.innerHTML = `
      ${selected.size ? `
        <button type="button" data-action="copy">Copy</button>
        <button type="button" data-action="cut">Cut</button>
        <button type="button" data-action="delete">Delete</button>
      ` : `
        <button type="button" data-action="new-node">New Node Here</button>
        <button type="button" data-action="new-branch">New Branch Here</button>
      `}
      ${clipboard ? '<button type="button" data-action="paste">Paste</button>' : ""}
      ${selected.size ? `
        <div class="context-divider"></div>
        <button type="button" data-action="split">Split to Branch</button>
        ${selectedBranches.size >= 2 ? '<button type="button" data-action="merge">Merge Branches</button>' : ""}
        ${hasManualInSelection ? '<button type="button" data-action="snap-all">Snap to Cluster</button>' : ""}
      ` : ""}
    `;

    menu.style.left = `${event.clientX}px`;
    menu.style.top = `${event.clientY}px`;
    document.body.appendChild(menu);

    menu.querySelectorAll<HTMLButtonElement>("button").forEach((button) => {
      button.onclick = () => {
        const action = button.dataset.action;
        if (action === "copy") copySelection(false);
        if (action === "cut") copySelection(true);
        if (action === "delete") deleteSelection();
        if (action === "paste") pasteClipboard(clickPoint);
        if (action === "split") splitSelection();
        if (action === "merge") mergeSelection();
        if (action === "new-node") placeAtCanvasPoint("node", clickPoint);
        if (action === "new-branch") placeAtCanvasPoint("branch", clickPoint);
        if (action === "snap-all") {
          saveAction();
          resetFreeOverrides(state);
          syncRender();
        }
        menu.remove();
      };
    });
  });

  window.addEventListener("gittrail:undo", undo);
  window.addEventListener("gittrail:redo", redo);
  window.addEventListener("gittrail:load", openLoadHistoryDialog);

  window.addEventListener("gittrail:auto-connect", (event) => {
    const customEvent = event as CustomEvent<{ enabled?: boolean }>;
    autoConnectNewBranch = customEvent.detail?.enabled !== false;
  });

  window.addEventListener("gittrail:depth-scaling", (event) => {
    const customEvent = event as CustomEvent<{ enabled?: boolean }>;
    depthScaling = Boolean(customEvent.detail?.enabled);
    syncRender();
  });

  window.addEventListener("gittrail:guides", (event) => {
    const customEvent = event as CustomEvent<Partial<SidebarVisibility>>;
    if (customEvent.detail) {
      sidebars.setVisibility(customEvent.detail);
    }
  });

  window.addEventListener("gittrail:compact-rows", () => {
    saveAction();
    compactEmptySteps(state);
    syncRender();
  });

  window.addEventListener("gittrail:layout", (event) => {
    const customEvent = event as CustomEvent<{ layout?: LayoutMode }>;
    const requested = customEvent.detail?.layout ?? "unique";
    if (requested === layoutMode) return;
    layoutMode = requested;
    if (layoutMode !== "unique") {
      hideStepPreview();
    }
    syncRender();
  });

  window.addEventListener("gittrail:orientation", (event) => {
    const customEvent = event as CustomEvent<{ orientation?: LayoutOrientation }>;
    const nextOrientation: LayoutOrientation =
      customEvent.detail?.orientation === "top-down" ? "top-down" : "left-right";
    if (nextOrientation === orientation) return;
    orientation = nextOrientation;
    hideLanePreview();
    hideStepPreview();
    syncRender();
    centerViewport(false);
  });

  window.addEventListener("resize", () => {
    refreshSidebars();
  });

  window.addEventListener("gittrail:export", () => {
    const exportedNodes = state.nodeHashes
      .map((hash) => state.nodesByHash[hash])
      .filter((n): n is CommitNode => Boolean(n));
    const exportedBranches = state.branchOrder
      .map((id) => state.branches[id])
      .filter((b): b is NonNullable<typeof b> => Boolean(b));
    const exportedEdges = collectRenderEdges(state).map(({ source, target, type }) => ({
      source,
      target,
      type,
    }));

    const blob = new Blob(
      [
        JSON.stringify(
          {
            lanes: state.lanes.map((lane) => lane.map((b) => b.id)),
            branches: exportedBranches,
            nodes: exportedNodes,
            edges: exportedEdges,
          },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "gittrail-graph.json";
    link.click();
    URL.revokeObjectURL(link.href);
  });

  window.addEventListener("keydown", (event) => {
    const target = event.target as Element | null;
    const isTyping = Boolean(target?.matches("input, textarea, select"));

    if (event.key === "Escape") {
      document.querySelectorAll(".context-menu, .editor-popover, .layout-menu").forEach((el) => el.remove());
      connectSourceId = null;
      hideLanePreview();
      hideStepPreview();
      updateStatusText();
      return;
    }

    if (isTyping) return;

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
      event.preventDefault();
      redo();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
      event.preventDefault();
      copySelection(false);
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "x") {
      event.preventDefault();
      copySelection(true);
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") {
      event.preventDefault();
      pasteClipboard();
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      deleteSelection();
    }
  });

  window.addEventListener("pointerdown", (event) => {
    const target = event.target as Element | null;
    if (!target?.closest(".context-menu")) {
      document.querySelectorAll(".context-menu").forEach((menu) => menu.remove());
    }
    if (
      !target?.closest(".canvas-node") &&
      !target?.closest(".editor-popover") &&
      !target?.closest(".layout-menu") &&
      !target?.closest(".branch-label")
    ) {
      lastSelectedId = null;
      updateSelectionClasses();
      document.querySelectorAll(".editor-popover").forEach((editor) => editor.remove());
    }
  });

  syncRender(true);
  requestAnimationFrame(() => centerViewport(true));

  return {
    setTool,
    undo,
    redo,
    getState: () => state,
  };
}
