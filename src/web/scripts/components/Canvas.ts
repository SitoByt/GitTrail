import { resolveLayoutPositions, type LayoutMode, type LayoutOrientation } from "../layout/LayoutEngine.js";
import {
  connectGraphNodes,
  deleteGraphNodes,
  mergeGraphNodes,
  moveGraphNodes,
  splitGraphNodes,
  normalizeLanes as normalizeGraphLanes,
  type GraphState,
} from "../graph/GraphActions.js";

interface CanvasNode {
  laneIndex: number;
  commitIndex: number;
  branch: string;
  title: string;
  hash: string;
  author: string;
  timestamp: number;
  message: string;
  description: string;
  color: string;
  parents: string[];
  connectionType: "commit" | "branch" | "merge" | "refactor";
}

interface CanvasBranch {
  name: string;
  description: string;
  isOngoing: boolean;
  color?: string;
}

export function createCanvas(container) {
  container.innerHTML = `
    <div class="canvas-grid" data-tool="select">
      <svg class="branch-svg" aria-hidden="true"></svg>
      <div class="selection-box"></div>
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
    </div>
    <div class="canvas-status"><span class="zoom-icon" aria-hidden="true">⌕</span><span id="canvas-status-text">100%</span></div>
    <div class="canvas-history">
      <button type="button" id="canvas-undo" title="Undo" aria-label="Undo">
        <span aria-hidden="true">↶</span>
      </button>
      <button type="button" id="canvas-redo" title="Redo" aria-label="Redo">
        <span aria-hidden="true">↷</span>
      </button>
    </div>
  `;

  const grid = container.querySelector(".canvas-grid");
  const statusText = container.querySelector("#canvas-status-text");
  statusText.closest(".canvas-status").addEventListener("click", () => {
    scale = 1;
    pan = { x: -80, y: -(laneTop - container.clientHeight / 2) };
    grid.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${scale})`;
    statusText.textContent = "100%";
  });
  const selectionBox = container.querySelector(".selection-box");
  const laneSpacing = 128;
  let laneTop = 50000;
  const commitSpacing = 170;
  const commitLeft = 170;

  let activeTool = "select";
  let pan = { x: 0, y: 0 };
  let scale = 1;
  let canvasInitialized = false;
  let layoutMode: LayoutMode = "standard";
  let orientation: LayoutOrientation = "top-down";
  let layoutPositions = new Map<string, { x: number; y: number }>();
  let nodeCount = 0;
  let selected = new Set<string>();
  let lastSelectedId: string | null = null;
  let splitPendingBranch = null;
  let copiedNodes: Array<{ id: string; data: CanvasNode }> | null = null;
  let connectSource = null;
  let cutNodes: Array<{ id: string; data: CanvasNode }> | null = null;
  let lanes = new Set<number>([0]);
  let nodes = new Map<string, CanvasNode>();
  let branches = new Map<string, CanvasBranch>([
    ["main", { name: "main", description: "Primary branch", isOngoing: true }],
  ]);
  let edgePairs = new Set<string>();
  const undoStack: string[] = [];
  const redoStack: string[] = [];

  function graphState(): GraphState {
    return { nodes, branches, lanes, edgePairs };
  }

  const statusLabels = {
    select: "100%",
    marquee: "Drag to select nodes",
    lasso: "Draw to select nodes",
    node: "Place node",
    branch: "Create branch",
    connect: "Connect nodes",
    pan: "Pan canvas",
  };

  function snapshot() {
    return JSON.stringify({
      nodes: [...nodes.entries()],
      branches: [...branches.entries()],
      edges: [...edgePairs],
      lanes: [...lanes],
      nodeCount,
    });
  }

  function restore(value) {
    const data = JSON.parse(value);
    nodes = new Map(data.nodes);
    branches = new Map(data.branches);
    edgePairs = new Set(data.edges);
    lanes = new Set(data.lanes);
    nodeCount = data.nodeCount;
    selected = new Set();
    grid.querySelectorAll(".canvas-node").forEach((node) => node.remove());
    grid.querySelectorAll(".canvas-edge").forEach((node) => node.remove());
    for (const [id, node] of nodes) createElement(node, id);
    formatPositions();
  }

  function saveAction() {
    undoStack.push(snapshot());
    if (undoStack.length > 10) undoStack.shift();
    redoStack.length = 0;
  }

  function undo() {
    if (!undoStack.length) return;
    redoStack.push(snapshot());
    restore(undoStack.pop());
  }

  function redo() {
    if (!redoStack.length) return;
    undoStack.push(snapshot());
    restore(redoStack.pop());
  }

  window.addEventListener("gittrail:undo", undo);
  window.addEventListener("gittrail:redo", redo);
  window.addEventListener("gittrail:layout", (event) => {
    saveAction();
    const customEvent = event as CustomEvent<{ layout?: LayoutMode }>;
    const requested = customEvent.detail?.layout ?? "standard";
    layoutMode = requested;
    formatPositions();
  });
  window.addEventListener("gittrail:orientation", (event) => {
    saveAction();
    const customEvent = event as CustomEvent<{ orientation?: LayoutOrientation }>;
    orientation = customEvent.detail?.orientation === "left-right" ? "left-right" : "top-down";
    formatPositions();
  });

  function setTool(tool) {
    if (tool === activeTool && ["node", "branch", "connect"].includes(tool)) {
      tool = "select";
    }
    activeTool = tool;
    grid.dataset.tool = tool;
    statusText.textContent = `${Math.round(scale * 100)}%`;
    if (tool !== "connect") connectSource = null;
    container.querySelectorAll(".canvas-hotbar button").forEach((button) => {
      button.classList.toggle("active", button.dataset.tool === tool);
    });
  }

  const hotbar = container.querySelector(".canvas-hotbar");
  hotbar.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => setTool(button.dataset.tool));
    button.addEventListener("dragstart", (event) => {
      event.dataTransfer.setData("text/tool", button.dataset.tool);
    });

    container.querySelector("#canvas-undo").addEventListener("click", () => undo());
    container.querySelector("#canvas-redo").addEventListener("click", () => redo());
  });

  grid.addEventListener("dragover", (event) => event.preventEvent?.() ?? event.preventDefault());
  grid.addEventListener("drop", (event) => {
    event.preventDefault();
    const tool = event.dataTransfer.getData("text/tool");
    if (tool !== "node" && tool !== "branch") return;
    const point = toCanvasPoint(event);
    const laneLocation = laneAtPoint(point.x, point.y);
    let laneIndex = laneLocation.nearest;
    if (!laneLocation.isOnLane) insertLane(laneIndex);
    const commitIndex = commitAtPoint(point.x, point.y);
    if (tool === "branch") {
      const branch = splitPendingBranch ?? nextBranchName();
      splitPendingBranch = null;
      branches.set(branch, { name: branch, description: "", isOngoing: true });
      createNode(point.x, laneIndexToY(laneIndex), { laneIndex, commitIndex, branch });
    } else {
      const laneNodes = [...nodes.entries()].filter(([, node]) => node.laneIndex === laneIndex)
        .sort((a, b) => a[1].commitIndex - b[1].commitIndex);
      let branch = null;
      for (let index = 0; index < laneNodes.length - 1; index += 1) {
        const left = laneNodes[index];
        const right = laneNodes[index + 1];
        if (left[1].branch === right[1].branch &&
            left[1].commitIndex < commitIndex &&
            right[1].commitIndex > commitIndex) {
          branch = left[1].branch;
          break;
        }
      }
      if (!branch) {
        const mainNodes = laneNodes.filter(([, node]) => node.branch === "main");
        if (mainNodes.some(([, node]) => node.commitIndex < commitIndex) &&
            mainNodes.some(([, node]) => node.commitIndex > commitIndex)) branch = "main";
      }
      if (!branch) branch = ongoingBranchOnLane(laneIndex);
      createNode(point.x, laneIndexToY(laneIndex), {
        laneIndex,
        commitIndex,
        branch: branch ?? nextBranchName(),
      });
    }
  });

  function toCanvasPoint(event) {
    const rect = container.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left - pan.x) / scale,
      y: (event.clientY - rect.top - pan.y) / scale,
    };
  }

  function laneIndexToY(index) {
    return laneTop - index * laneSpacing;
  }

  function laneIndexToX(index) {
    return laneTop - index * laneSpacing;
  }

  function commitY(index) {
    return laneTop + index * commitSpacing;
  }

  function nodePositionX(node) {
    return layoutPositions.get(node.hash)?.x
      ?? (orientation === "left-right"
        ? commitX(node.commitIndex, node.laneIndex)
        : laneIndexToX(node.laneIndex));
  }

  function nodePositionY(node) {
    return layoutPositions.get(node.hash)?.y
      ?? (orientation === "left-right"
        ? laneIndexToY(node.laneIndex)
        : commitY(node.commitIndex));
  }

  function laneAtPoint(x: number, y: number) {
    const coordinate = orientation === "top-down" ? x : y;
    const ratio = (laneTop - coordinate) / laneSpacing;
    const nearest = ratio >= 0 ? Math.round(ratio) : -Math.round(-ratio);
    const distance = Math.abs(coordinate - laneIndexToY(nearest));
    return { nearest, isOnLane: distance < laneSpacing * 0.28 };
  }

  function commitAtPoint(x: number, y: number) {
    return Math.max(0, Math.round(
      (orientation === "top-down" ? y - laneTop : x - commitLeft) / commitSpacing
    ));
  }

  function commitX(index, laneIndex = 0) {
    let stagger = 0;
    if (layoutMode === "staggered" && laneIndex !== 0) stagger = laneIndex * 31;
    if (layoutMode === "unique") stagger = laneIndex * 85;
    if (orientation === "top-down") return laneIndexToY(laneIndex);
    return commitLeft + index * commitSpacing + stagger;
  }

  function insertLane(index) {
    if (lanes.has(index)) return;
    if (index > 0) {
      for (const node of nodes.values()) {
        if (node.laneIndex >= index) node.laneIndex += 1;
      }
      const shifted = [...lanes].map((lane) => lane >= index ? lane + 1 : lane);
      lanes = new Set(shifted);
    } else if (index < 0) {
      for (const node of nodes.values()) {
        if (node.laneIndex <= index) node.laneIndex -= 1;
      }
      const shifted = [...lanes].map((lane) => lane <= index ? lane - 1 : lane);
      lanes = new Set(shifted);
    }
    ensureLaneRange(index);
  }

  function ensureLaneRange(targetIndex: number) {
    if (targetIndex > 0) {
      for (let lane = 1; lane <= targetIndex; lane += 1) lanes.add(lane);
    } else if (targetIndex < 0) {
      for (let lane = -1; lane >= targetIndex; lane -= 1) lanes.add(lane);
    }
    if (lanes.size === 0) lanes.add(0);
  }

  function normalizeLanes() {
    const mainNodes = [...nodes.values()].filter((node) => node.branch === "main");
    if (mainNodes.length) {
      const mainLane = [...mainNodes].sort((a, b) => a.commitIndex - b.commitIndex)[0].laneIndex;
      if (mainLane !== 0) {
        for (const node of nodes.values()) node.laneIndex -= mainLane;
      }
    }

    const used = new Set([...nodes.values()].map((node) => node.laneIndex));
    used.add(0);
    const positive = [...used].filter((lane) => lane > 0).sort((a, b) => a - b);
    const positiveMap = new Map(positive.map((lane, index) => [lane, index + 1]));
    const negative = [...used].filter((lane) => lane < 0).sort((a, b) => b - a);
    const negativeMap = new Map(negative.map((lane, index) => [lane, -(index + 1)]));
    for (const node of nodes.values()) {
      if (node.laneIndex > 0) node.laneIndex = positiveMap.get(node.laneIndex);
      else if (node.laneIndex < 0) node.laneIndex = negativeMap.get(node.laneIndex);
    }
    lanes = new Set([...nodes.values()].map((node) => node.laneIndex));
  }

  function formatPositions() {
    laneTop = laneTop || 50000;
    layoutPositions = resolveLayoutPositions(nodes, {
      mode: layoutMode,
      orientation,
      commitLeft,
      commitSpacing,
      laneTop,
      laneSpacing,
    });
    if (!canvasInitialized) {
      pan.y = -(laneTop - container.clientHeight / 2);
      pan.x = -80;
      grid.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${scale})`;
      canvasInitialized = true;
    }
    normalizeLanes();
    const populatedBranches = new Set([...nodes.values()].map((node) => node.branch));
    for (const branchId of branches.keys()) {
      if (branchId !== "main" && !populatedBranches.has(branchId)) branches.delete(branchId);
    }
    for (const [id, node] of nodes) {
      const element = grid.querySelector(`[data-node-id="${id}"]`);
      if (element) {
        element.style.left = `${nodePositionX(node)}px`;
        element.style.top = `${nodePositionY(node)}px`;
      }
    }
    renderLanes();
    renderBranchLabels();
    redrawEdges();
  }

  function renderLanes() {
    grid.querySelectorAll(".lane-row").forEach((lane) => lane.remove());
    for (const laneIndex of [...lanes].sort((a, b) => b - a)) {
      const row = document.createElement("div");
      row.className = "lane-row";
      if (orientation === "top-down") {
        row.style.left = `${laneIndexToY(laneIndex)}px`;
        row.style.top = "28px";
        row.style.bottom = "28px";
        row.style.width = "1px";
        row.style.height = "auto";
        row.style.transform = "none";
      } else {
        row.style.top = `${laneIndexToY(laneIndex)}px`;
      }
      row.innerHTML = `<span>${laneIndex}</span><div class="lane-line"></div>`;
      grid.appendChild(row);
    }
  }

  function nextBranchName() {
    let index = 1;
    while (branches.has(`branch-${index}`)) index += 1;
    return `branch-${index}`;
  }

  function renderBranchLabels() {
    grid.querySelectorAll(".branch-label").forEach((label) => label.remove());
    for (const [branchId, branch] of branches) {
      const branchNodes = [...nodes.entries()]
        .filter(([, node]) => node.branch === branchId)
        .sort((a, b) => a[1].commitIndex - b[1].commitIndex);
      if (!branchNodes.length) continue;
      const [firstId, firstNode] = branchNodes[0];
      const element = grid.querySelector(`[data-node-id="${firstId}"]`);
      if (!element) continue;
      const label = document.createElement("button");
      label.type = "button";
      label.className = "branch-label";
      label.dataset.branch = branchId;
      label.textContent = branch.name;
      label.style.left = `${nodePositionX(firstNode) - 76}px`;
      label.style.top = `${nodePositionY(firstNode) - 29}px`;
      label.addEventListener("click", (event) => {
        event.stopPropagation();
        if (event.ctrlKey || event.metaKey) {
          const branchElementIds = [...nodes.entries()]
            .filter(([, node]) => node.branch === branchId)
            .map(([id]) => grid.querySelector(`[data-node-id="${id}"]`))
            .filter(Boolean);
          selectElements(branchElementIds, true);
        } else {
          openBranchEditor(branchId);
        }
      });
      grid.appendChild(label);
    }
  }

  function selectElements(elements, additive = false) {
    if (!additive) selected.clear();
    for (const element of elements) {
      if (element) {
        selected.add(element.dataset.nodeId);
        lastSelectedId = element.dataset.nodeId;
      }
    }
    grid.querySelectorAll(".canvas-node").forEach((node) => {
      node.classList.toggle("selected", selected.has(node.dataset.nodeId));
      node.classList.toggle("active-detail", node.dataset.nodeId === lastSelectedId);
    });
  }

  function createElement(node, id) {
    const element = document.createElement("article");
    element.className = "canvas-node";
    element.dataset.nodeId = id;
    element.tabIndex = 0;
    element.innerHTML = `
      <span class="node-dot"></span>
      <div class="node-details">
        <div class="node-type">COMMIT</div>
        <div class="node-title">${escapeHtml(node.title)}</div>
        <div class="node-meta">${escapeHtml(node.branch)}</div>
        <button class="node-edit" type="button" title="Edit commit" aria-label="Edit commit">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l4.5-1 9.8-9.8a2 2 0 00-2.8-2.8L5.7 16.2 4 20zm10.8-12.2l2.8 2.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </div>
    `;
    grid.appendChild(element);
    element.querySelector(".node-edit").addEventListener("pointerdown", (event) => {
      event.stopPropagation();
    });
    element.querySelector(".node-edit").addEventListener("click", (event) => {
      event.stopPropagation();
      openNodeEditor(id);
    });
    makeNodeInteractive(element);
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
    })[character]);
  }

  function timestampToDate(timestamp) {
    const date = new Date(timestamp * 1000);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function timestampToTime(timestamp) {
    const date = new Date(timestamp * 1000);
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}:${String(date.getSeconds()).padStart(2, "0")}`;
  }

  function createNode(
    x: number,
    y: number,
    options: Partial<{ laneIndex: number; commitIndex: number; branch: string }> = {},
  ) {
    saveAction();
    nodeCount += 1;
    const laneIndex = Number.isInteger(options.laneIndex)
      ? options.laneIndex
      : laneAtPoint(x, y).nearest;
    if (!lanes.has(laneIndex)) lanes.add(laneIndex);
    const commitIndex = Number.isInteger(options.commitIndex)
      ? options.commitIndex
      : Math.max(0, Math.round((x - commitLeft) / commitSpacing));
    const branch = options.branch ?? "main";
    const id = `node-${nodeCount}`;
    const node: CanvasNode = {
      laneIndex,
      commitIndex,
      branch,
      title: `Node ${String(nodeCount).padStart(2, "0")}`,
      hash: id,
      author: "",
      timestamp: Math.floor(Date.now() / 1000),
      message: "",
      description: "",
      color: "#17191c",
      parents: [],
      connectionType: "commit",
    };
    nodes.set(id, node);
    if (!branches.has(branch)) branches.set(branch, { name: branch, description: "", isOngoing: true });
    createElement(node, id);
    formatPositions();
    selectElements([grid.querySelector(`[data-node-id="${id}"]`)]);
    return id;
  }

  function branchNodes(branch) {
    return [...nodes.entries()].filter(([, node]) => node.branch === branch)
      .sort((a, b) => a[1].commitIndex - b[1].commitIndex);
  }

  function ongoingBranchOnLane(laneIndex) {
    const laneBranches = new Set(
      [...nodes.entries()]
        .filter(([, node]) => node.laneIndex === laneIndex)
        .map(([, node]) => node.branch)
    );
    for (const branchId of laneBranches) {
      if (branches.get(branchId)?.isOngoing) return branchId;
    }
    return null;
  }

  function makeNodeInteractive(element) {
    element.addEventListener("pointerdown", (event) => {
      event.stopPropagation();

      if (activeTool === "connect") {
        const startX = event.clientX;
        const startY = event.clientY;
        const startPan = { ...pan };
        let moved = false;
        const move = (moveEvent) => {
          moved ||= Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 5;
          if (!moved) return;
          pan.x = startPan.x + moveEvent.clientX - startX;
          pan.y = startPan.y + moveEvent.clientY - startY;
          grid.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${scale})`;
        };
        const up = () => {
          element.removeEventListener("pointermove", move);
          element.removeEventListener("pointerup", up);
          if (moved) return;
          if (!connectSource) {
            connectSource = element;
            statusText.textContent = "Select target node";
          } else if (connectSource !== element) {
            saveAction();
            connectGraphNodes(graphState(), connectSource.dataset.nodeId, element.dataset.nodeId);
            connectSource = null;
            statusText.textContent = "Connection created";
            redrawEdges();
          }
        };
        element.addEventListener("pointermove", move);
        element.addEventListener("pointerup", up);
        return;
      }

      if (activeTool === "select") {
        selectElements([element], event.ctrlKey || event.metaKey);
      }

      if (activeTool !== "select" && activeTool !== "node" && activeTool !== "branch") return;
      if (activeTool === "node" || activeTool === "branch") {
        selectElements([element], event.ctrlKey || event.metaKey);
      }
      element.setPointerCapture(event.pointerId);
      const id = element.dataset.nodeId;
      const metadata = nodes.get(id);
      const draggedIds = new Set(selected.has(id) ? selected : [id]);
      const branchItems = [...nodes.entries()].filter(([nodeId]) => draggedIds.has(nodeId));
      const startIndexes = new Map(branchItems.map(([nodeId, node]) => [nodeId, node.commitIndex]));
      const startLanes = new Map(branchItems.map(([nodeId, node]) => [nodeId, node.laneIndex]));
      const startX = event.clientX;
      const startY = event.clientY;
      const startLane = metadata.laneIndex;
      const move = (moveEvent) => {
        const point = toCanvasPoint(moveEvent);
        const commitOffset = orientation === "top-down"
          ? Math.round((moveEvent.clientY - startY) / scale / commitSpacing)
          : Math.round((moveEvent.clientX - startX) / scale / commitSpacing);
        const laneLocation = laneAtPoint(point.x, point.y);
        const laneOffset = (laneLocation.nearest - startLane);
        for (const [nodeId, node] of branchItems) {
          const nodeElement = grid.querySelector(`[data-node-id="${nodeId}"]`);
          if (orientation === "top-down") {
            nodeElement.style.left = `${laneIndexToY((startLanes.get(nodeId) ?? 0) + laneOffset)}px`;
            nodeElement.style.top = `${commitY((startIndexes.get(nodeId) ?? 0) + commitOffset)}px`;
          } else {
            nodeElement.style.left = `${commitX((startIndexes.get(nodeId) ?? 0) + commitOffset, node.laneIndex)}px`;
            nodeElement.style.top = `${laneIndexToY((startLanes.get(nodeId) ?? 0) + laneOffset)}px`;
          }
        }
        redrawEdges();
      };
      const up = (upEvent) => {
        saveAction();
        const point = toCanvasPoint(upEvent);
        const laneLocation = laneAtPoint(point.x, point.y);
        const targetLane = laneLocation.isOnLane ? laneLocation.nearest : laneLocation.nearest;
        insertLane(targetLane);
        const commitOffset = orientation === "top-down"
          ? Math.round((upEvent.clientY - startY) / scale / commitSpacing)
          : Math.round((upEvent.clientX - startX) / scale / commitSpacing);
        const laneOffset = targetLane - startLane;
        moveGraphNodes(
          graphState(),
          branchItems.map(([nodeId]) => nodeId),
          laneOffset,
          commitOffset,
        );
        formatPositions();
        element.removeEventListener("pointermove", move);
        element.removeEventListener("pointerup", up);
      };
      element.addEventListener("pointermove", move);
      element.addEventListener("pointerup", up);
    });
  }

  function redrawEdges() {
    const svg = grid.querySelector(".branch-svg");
    svg.replaceChildren();
    const pairs = new Set(edgePairs);
    const grouped = new Map();
    for (const [id, node] of nodes) {
      if (!grouped.has(node.branch)) grouped.set(node.branch, []);
      grouped.get(node.branch).push({ id, ...node });
    }
    for (const branchNodes of grouped.values()) {
      branchNodes.sort((a, b) => a.commitIndex - b.commitIndex);
      for (let index = 0; index < branchNodes.length - 1; index += 1) {
        const left = branchNodes[index];
        const right = branchNodes[index + 1];
        pairs.add(`${left.id}->${right.id}`);
      }
    }
    for (const pair of pairs) {
      const [sourceId, targetId] = pair.split("->");
      const source = nodes.get(sourceId);
      const target = nodes.get(targetId);
      if (!source || !target) continue;
      const x1 = nodePositionX(source);
      const y1 = nodePositionY(source);
      const x2 = nodePositionX(target);
      const y2 = nodePositionY(target);
      const left = x1 <= x2 ? { x: x1, y: y1 } : { x: x2, y: y2 };
      const right = x1 <= x2 ? { x: x2, y: y2 } : { x: x1, y: y1 };
      const curve = Math.max(28, Math.abs(right.x - left.x) * 0.45);
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.classList.add("canvas-edge");
      path.setAttribute("d", `M ${left.x} ${left.y} C ${left.x + curve} ${left.y}, ${right.x - curve} ${right.y}, ${right.x} ${right.y}`);
      svg.appendChild(path);
    }

    for (const [branchId, branch] of branches) {
      if (!branch.isOngoing) continue;
      const branchNodes = [...nodes.entries()]
        .filter(([, node]) => node.branch === branchId)
        .sort((a, b) => a[1].commitIndex - b[1].commitIndex);
      if (!branchNodes.length) continue;
      const last = nodes.get(branchNodes[branchNodes.length - 1][0]);
      const x = nodePositionX(last);
      const y = nodePositionY(last);
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.classList.add("canvas-edge");
      path.setAttribute("d", `M ${x} ${y} C ${x + 28} ${y}, ${x + 72} ${y}, ${x + 180} ${y}`);
      svg.appendChild(path);
    }
  }

  function openNodeEditor(id) {
    const node = nodes.get(id);
    if (!node) return;
    document.querySelectorAll(".editor-popover").forEach((editor) => editor.remove());
    const dialog = document.createElement("div");
    dialog.className = "editor-popover";
    dialog.innerHTML = `
      <strong>Edit commit</strong>
      <label>Title<input name="title" value="${escapeHtml(node.title)}"></label>
      <label>Author<input name="author" value="${escapeHtml(node.author)}"></label>
      <div class="datetime-row">
        <label>Date<input name="date" type="date" value="${timestampToDate(node.timestamp)}"></label>
        <label>Time<input name="time" type="time" step="1" value="${timestampToTime(node.timestamp)}"></label>
      </div>
      <label>Message<textarea name="message">${escapeHtml(node.message)}</textarea></label>
      <label>Description<textarea name="description">${escapeHtml(node.description)}</textarea></label>
      <label>Color<input name="color" type="color" value="${node.color}"></label>
      <div class="editor-actions"><button type="button" data-action="cancel">Cancel</button><button type="button" data-action="save">Save</button></div>
    `;
    document.body.appendChild(dialog);
    (dialog.querySelector('[data-action="cancel"]') as HTMLButtonElement).onclick = () => dialog.remove();
    (dialog.querySelector('[data-action="save"]') as HTMLButtonElement).onclick = () => {
      saveAction();
      node.title = (dialog.querySelector('[name="title"]') as HTMLInputElement).value;
      node.author = (dialog.querySelector('[name="author"]') as HTMLInputElement).value;
      const dateValue = (dialog.querySelector('[name="date"]') as HTMLInputElement).value;
      const timeValue = (dialog.querySelector('[name="time"]') as HTMLInputElement).value || "00:00:00";
      node.timestamp = Number.isNaN(Date.parse(`${dateValue}T${timeValue}`))
        ? node.timestamp
        : Math.floor(Date.parse(`${dateValue}T${timeValue}`) / 1000);
      node.message = (dialog.querySelector('[name="message"]') as HTMLTextAreaElement).value;
      node.description = (dialog.querySelector('[name="description"]') as HTMLTextAreaElement).value;
      node.color = (dialog.querySelector('[name="color"]') as HTMLInputElement).value;
      dialog.remove();
      formatPositions();
      for (const [nodeId, value] of nodes) {
        if (nodeId === id) grid.querySelector(`[data-node-id="${nodeId}"] .node-title`).textContent = value.title;
      }
    };
  }

  function openBranchEditor(branchId) {
    const branch = branches.get(branchId);
    if (!branch) return;
    document.querySelectorAll(".editor-popover").forEach((editor) => editor.remove());
    const dialog = document.createElement("div");
    dialog.className = "editor-popover";
    dialog.innerHTML = `
      <strong>Edit branch</strong>
      <div class="branch-name-row">
        <label>Name<input name="name" value="${escapeHtml(branch.name)}"></label>
        <label class="ongoing-toggle"><input name="ongoing" type="checkbox" ${branch.isOngoing ? "checked" : ""}><span>Ongoing</span></label>
      </div>
      <label>Description<textarea name="description">${escapeHtml(branch.description)}</textarea></label>
      <label>Color<input name="color" type="color" value="${branch.color || "#718da8"}"></label>
      <div class="editor-actions"><button type="button" data-action="cancel">Cancel</button><button type="button" data-action="save">Save</button></div>
    `;
    document.body.appendChild(dialog);
    (dialog.querySelector('[data-action="cancel"]') as HTMLButtonElement).onclick = () => dialog.remove();
    (dialog.querySelector('[data-action="save"]') as HTMLButtonElement).onclick = () => {
      saveAction();
      branch.name = (dialog.querySelector('[name="name"]') as HTMLInputElement).value;
      branch.description = (dialog.querySelector('[name="description"]') as HTMLTextAreaElement).value;
      branch.color = (dialog.querySelector('[name="color"]') as HTMLInputElement).value;
      branch.isOngoing = (dialog.querySelector('[name="ongoing"]') as HTMLInputElement).checked;
      dialog.remove();
      formatPositions();
    };
  }

  function deleteSelection() {
    if (!selected.size) return;
    saveAction();
    deleteGraphNodes(graphState(), selected);
    for (const id of selected) grid.querySelector(`[data-node-id="${id}"]`)?.remove();
    selected.clear();
    formatPositions();
  }

  function splitSelection() {
    if (!selected.size) return;
    saveAction();
    const branch = nextBranchName();
    splitGraphNodes(graphState(), selected, branch);
    selected.clear();
    lastSelectedId = null;
    splitPendingBranch = branch;
    setTool("branch");
    formatPositions();
  }

  function mergeSelection() {
    if (!selected.size) return;
    saveAction();
    mergeGraphNodes(graphState(), selected);
    selected.clear();
    formatPositions();
  }

  function cutSelection() {
    if (!selected.size) return;
    cutNodes = [...selected].map((id) => ({ id, data: structuredClone(nodes.get(id)) }));
    deleteSelection();
  }

  function copySelection() {
    if (!selected.size) return;
    copiedNodes = [...selected].map((id) => ({ id, data: structuredClone(nodes.get(id)) }));
  }

  function pasteCopied(point) {
    if (!copiedNodes) return;
    saveAction();
    const laneLocation = laneAtPoint(point.x, point.y);
    const laneIndex = laneLocation.nearest;
    const commitIndex = commitAtPoint(point.x, point.y);
    for (const [offset, item] of copiedNodes.entries()) {
      const id = `node-${++nodeCount}`;
      nodes.set(id, { ...structuredClone(item.data), laneIndex, commitIndex: commitIndex + offset });
      createElement(nodes.get(id), id);
    }
    formatPositions();
  }

  function pasteCut(point) {
    if (!cutNodes) return;
    saveAction();
    const laneLocation = laneAtPoint(point.x, point.y);
    const laneIndex = laneLocation.nearest;
    const commitIndex = commitAtPoint(point.x, point.y);
    cutNodes.forEach((item, offset) => {
      const id = `node-${++nodeCount}`;
      nodes.set(id, { ...item.data, laneIndex, commitIndex: commitIndex + offset });
      createElement(nodes.get(id), id);
    });
    cutNodes = null;
    formatPositions();
  }

  grid.addEventListener("pointerdown", (event) => {
    if (event.target.closest(".canvas-node") || event.target.closest(".branch-label")) return;
    const point = toCanvasPoint(event);

    if (activeTool === "node") {
      const startX = event.clientX;
      const startY = event.clientY;
      let moved = false;
      const startPanState = { ...pan };
      const move = (moveEvent) => {
        moved ||= Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 5;
        if (!moved) return;
        pan.x = startPanState.x + moveEvent.clientX - startX;
        pan.y = startPanState.y + moveEvent.clientY - startY;
        grid.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${scale})`;
      };
      const up = (upEvent) => {
        grid.removeEventListener("pointermove", move);
        grid.removeEventListener("pointerup", up);
        if (moved) return;
        const dropPoint = toCanvasPoint(upEvent);
        const laneLocation = laneAtPoint(dropPoint.x, dropPoint.y);
        const laneIndex = laneLocation.nearest;
        if (!laneLocation.isOnLane) insertLane(laneIndex);
        const commitIndex = commitAtPoint(dropPoint.x, dropPoint.y);
        const laneNodes = [...nodes.entries()].filter(([, node]) => node.laneIndex === laneIndex)
          .sort((a, b) => a[1].commitIndex - b[1].commitIndex);
        let branch = null;
        for (let index = 0; index < laneNodes.length - 1; index += 1) {
          const left = laneNodes[index];
          const right = laneNodes[index + 1];
          if (left[1].branch === right[1].branch &&
              left[1].commitIndex < commitIndex &&
              right[1].commitIndex > commitIndex) branch = left[1].branch;
        }
        if (!branch) branch = ongoingBranchOnLane(laneIndex);
        createNode(dropPoint.x, laneIndexToY(laneIndex), {
          laneIndex, commitIndex, branch: branch ?? nextBranchName(),
        });
      };
      grid.addEventListener("pointermove", move);
      grid.addEventListener("pointerup", up);
      return;
    }

    if (activeTool === "branch") {
      const startX = event.clientX;
      const startY = event.clientY;
      let moved = false;
      const startPanState = { ...pan };
      const move = (moveEvent) => {
        moved ||= Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 5;
        if (!moved) return;
        pan.x = startPanState.x + moveEvent.clientX - startX;
        pan.y = startPanState.y + moveEvent.clientY - startY;
        grid.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${scale})`;
      };
      const up = (upEvent) => {
        grid.removeEventListener("pointermove", move);
        grid.removeEventListener("pointerup", up);
        if (moved) return;
        const dropPoint = toCanvasPoint(upEvent);
        const laneLocation = laneAtPoint(dropPoint.x, dropPoint.y);
        const laneIndex = laneLocation.nearest;
        if (!laneLocation.isOnLane) insertLane(laneIndex);
        const branch = splitPendingBranch ?? nextBranchName();
        splitPendingBranch = null;
        branches.set(branch, { name: branch, description: "", isOngoing: true });
        createNode(dropPoint.x, laneIndexToY(laneIndex), {
          laneIndex,
          commitIndex: commitAtPoint(dropPoint.x, dropPoint.y),
          branch,
        });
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
      const move = (moveEvent) => {
        const current = toCanvasPoint(moveEvent);
        const left = Math.min(start.x, current.x);
        const top = Math.min(start.y, current.y);
        const width = Math.abs(current.x - start.x);
        const height = Math.abs(current.y - start.y);
        selectionBox.style.left = `${left}px`;
        selectionBox.style.top = `${top}px`;
        selectionBox.style.width = `${width}px`;
        selectionBox.style.height = `${height}px`;
      };
      const up = (upEvent) => {
        const current = toCanvasPoint(upEvent);
        const left = Math.min(start.x, current.x);
        const right = Math.max(start.x, current.x);
        const top = Math.min(start.y, current.y);
        const bottom = Math.max(start.y, current.y);
        const elements = [];
        for (const [id, node] of nodes) {
          const x = nodePositionX(node);
          const y = nodePositionY(node);
          if (x >= left && x <= right && y >= top && y <= bottom) {
            elements.push(grid.querySelector(`[data-node-id="${id}"]`));
          }
        }
        selectElements(elements, upEvent.ctrlKey || upEvent.metaKey);
        selectionBox.hidden = true;
        grid.removeEventListener("pointermove", move);
        grid.removeEventListener("pointerup", up);
      };
      grid.addEventListener("pointermove", move);
      grid.addEventListener("pointerup", up);
      return;
    }

    if (activeTool === "lasso") {
      const points = [point];
      const lassoSvg = grid.querySelector(".lasso-svg");
      lassoSvg.replaceChildren();
      const polygon = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
      polygon.setAttribute("fill", "rgba(168, 189, 210, 0.18)");
      polygon.setAttribute("stroke", "currentColor");
      polygon.setAttribute("stroke-width", "1");
      polygon.setAttribute("stroke-dasharray", "5 4");
      lassoSvg.appendChild(polygon);
      const move = (moveEvent) => {
        points.push(toCanvasPoint(moveEvent));
        polygon.setAttribute("points", points.map((item) => `${item.x},${item.y}`).join(" "));
      };
      const up = (upEvent) => {
        points.push(toCanvasPoint(upEvent));
        const elements = [];
        for (const [id, node] of nodes) {
          const x = nodePositionX(node);
          const y = nodePositionY(node);
          let inside = false;
          for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
            const xi = points[i].x;
            const yi = points[i].y;
            const xj = points[j].x;
            const yj = points[j].y;
            if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
          }
          if (inside) elements.push(grid.querySelector(`[data-node-id="${id}"]`));
        }
        selectElements(elements, upEvent.ctrlKey || upEvent.metaKey);
        lassoSvg.replaceChildren();
        grid.removeEventListener("pointermove", move);
        grid.removeEventListener("pointerup", up);
      };
      grid.addEventListener("pointermove", move);
      grid.addEventListener("pointerup", up);
      return;
    }

    if (activeTool === "select") {
      if (!point || !event.ctrlKey) selectElements([]);
      startPan(event);
    } else if (activeTool === "pan" || activeTool === "connect") {
      startPan(event);
    }
  });

  function startPan(event) {
    grid.classList.add("dragging");
    grid.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startY = event.clientY;
    const startPan = { ...pan };
    const move = (moveEvent) => {
      pan.x = startPan.x + moveEvent.clientX - startX;
      pan.y = startPan.y + moveEvent.clientY - startY;
      grid.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${scale})`;
    };
    const up = () => {
      grid.classList.remove("dragging");
      grid.removeEventListener("pointermove", move);
      grid.removeEventListener("pointerup", up);
    };
    grid.addEventListener("pointermove", move);
    grid.addEventListener("pointerup", up);
  }

  container.addEventListener("wheel", (event) => {
    event.preventDefault();
    const rect = container.getBoundingClientRect();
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
    grid.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${scale})`;
    statusText.textContent = `${Math.round(scale * 100)}%`;
  }, { passive: false });

  container.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    const branchLabel = event.target.closest(".branch-label");
    const menu = document.createElement("div");
    menu.className = "context-menu";
    menu.innerHTML = `
      ${selected.size ? `
        <button type="button" data-action="copy">Copy</button>
        <button type="button" data-action="cut">Cut</button>
        <button type="button" data-action="delete">Delete</button>
      ` : ""}
      ${(cutNodes || copiedNodes) ? '<button type="button" data-action="paste">Paste</button>' : ""}
      ${selected.size ? `
        <div class="context-divider"></div>
        <button type="button" data-action="split">Split</button>
        <button type="button" data-action="merge">Merge</button>
      ` : ""}
    `;
    menu.style.left = `${event.clientX}px`;
    menu.style.top = `${event.clientY}px`;
    document.body.appendChild(menu);
    menu.querySelectorAll("button").forEach((button) => {
      button.onclick = () => {
        const action = button.dataset.action;
        if (action === "delete") deleteSelection();
        if (action === "split") splitSelection();
        if (action === "merge") mergeSelection();
        if (action === "cut") cutSelection();
        if (action === "copy") copySelection();
        if (action === "paste") {
          if (cutNodes) pasteCut(toCanvasPoint(event));
          else pasteCopied(toCanvasPoint(event));
        }
        menu.remove();
      };
    });
  });

  window.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
      event.preventDefault();
      redo();
    }
    if ((event.key === "Delete" || event.key === "Backspace") &&
        !(event.target as Element)?.matches("input, textarea")) deleteSelection();
  });

  window.addEventListener("pointerdown", (event) => {
    const target = event.target as Element;
    if (!target?.closest(".context-menu")) {
      document.querySelectorAll(".context-menu").forEach((menu) => menu.remove());
    }
    if (!target?.closest(".canvas-node") &&
        !target?.closest(".editor-popover") &&
        !target?.closest(".layout-menu")) {
      lastSelectedId = null;
      grid.querySelectorAll(".canvas-node").forEach((node) => {
        node.classList.remove("active-detail");
      });
      document.querySelectorAll(".editor-popover").forEach((editor) => editor.remove());
    }
  });

  window.addEventListener("gittrail:export", () => {
    const exportedNodes = [...nodes.entries()].map(([id, node]) => ({ id, ...node }));
    const exportedEdges = [...edgePairs].map((pair) => {
      const [source, target] = pair.split("->");
      return { source, target };
    });
    const blob = new Blob([JSON.stringify({ lanes: [...lanes], branches: [...branches], nodes: exportedNodes, edges: exportedEdges }, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "gittrail-graph.json";
    link.click();
    URL.revokeObjectURL(link.href);
  });

  createNode(commitLeft, laneIndexToY(0), { laneIndex: 0, commitIndex: 0, branch: "main" });
  createNode(commitLeft + commitSpacing, laneIndexToY(0), { laneIndex: 0, commitIndex: 1, branch: "main" });
  branches.set("feature-ui", { name: "feature/ui", description: "Interface work", isOngoing: false });
  createNode(commitLeft + commitSpacing * 2, laneIndexToY(1), { laneIndex: 1, commitIndex: 2, branch: "feature-ui" });
  createNode(commitLeft + commitSpacing * 3, laneIndexToY(1), { laneIndex: 1, commitIndex: 3, branch: "feature-ui" });
  createNode(commitLeft + commitSpacing * 4, laneIndexToY(0), { laneIndex: 0, commitIndex: 4, branch: "main" });
  edgePairs.add("node-2->node-3");
  undoStack.length = 0;
  formatPositions();

  return { setTool, undo, redo };
}
