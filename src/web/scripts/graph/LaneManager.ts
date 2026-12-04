/**
 * Self-contained Lane, Branch, Node, and Cluster manipulation module for the visual interface.
 *
 * Treats clusters (a branch together with all of its descendant sub-branches/sub-clusters)
 * as inseparable units during lane calculations and cluster moves: moving a cluster moves
 * every sub-branch and sub-cluster with it, and recursively cascades any overlapping sister
 * clusters outward.
 *
 * Invariants:
 * - Empty lanes automatically collapse/delete themselves; only the two immediate outer
 *   guide lanes (minOccupied - 1 and maxOccupied + 1) are exposed for outward placement.
 * - Lane 0 is ALWAYS the lane of the very first node (nodeHashes[0]); if that node moves,
 *   all displayed lane indices shift so the first node stays at lane 0.
 * - Node & branch names reuse the lowest available positive number (node-1, branch-1, ...).
 */

export type ConnectionType = "commit" | "branch" | "merge" | "refactor";
export type MoveMode = "cluster" | "free";

export interface Connection {
  targetHash: string;
  connectionType: ConnectionType;
}

export interface GraphNode {
  hash: string;
  author: string;
  timestamp: number;
  message: string;
  title?: string;
  description?: string;
  branch?: string;
  parents: string[];
  connections: Connection[];
  commitIndex?: number;
  laneIndex?: number;
  manualLaneIndex?: number;
  color: string;
}

export interface GraphBranch {
  id: string;
  name: string;
  color: string;
  commits: string[];
  isOngoing: boolean;
  description?: string;
  parentBranchId?: string;
}

export interface GraphTrack {
  lanes: GraphBranch[][];
  nodeHashes: string[];
  nodesByHash: Record<string, GraphNode>;
}

export interface DateOrderedNodeInput {
  hash: string;
  timestamp: number;
  author?: string;
  message?: string;
  title?: string;
  description?: string;
  branch?: string;
  parents?: string[];
  color?: string;
  commitIndex?: number;
  laneIndex?: number;
  manualLaneIndex?: number;
  refs?: string[];
}

export interface BranchInput {
  id: string;
  name?: string;
  color?: string;
  isOngoing?: boolean;
  description?: string;
  parentBranchId?: string;
}

export interface InsertBetweenLanes {
  lower: number;
  upper: number;
}

export interface DisplayLanes {
  occupied: number[];
  guides: number[];
  minOccupied: number;
  maxOccupied: number;
}

export interface LaneState {
  branches: Record<string, GraphBranch>;
  branchOrder: string[];
  nodesByHash: Record<string, GraphNode>;
  nodeHashes: string[];
  edgePairs: string[];
  clusterLanes: Record<string, string[][]>;
  branchLanes: Record<string, number>;
  signedLaneBranches: Record<number, string[]>;
  lanes: GraphBranch[][];
  rootBranchId: string;
  rootLaneIndex: number;
}

export interface InsertNodeOptions {
  hash?: string;
  title?: string;
  author?: string;
  timestamp?: number;
  message?: string;
  description?: string;
  color?: string;
  branchId?: string;
  laneIndex?: number;
  commitIndex?: number;
  insertAtSequenceIndex?: number;
  parents?: string[];
  connectionType?: ConnectionType;
  mode?: MoveMode;
}

export interface EditNodePatch {
  title?: string;
  author?: string;
  timestamp?: number;
  message?: string;
  description?: string;
  color?: string;
  branchId?: string;
  commitIndex?: number;
  parents?: string[];
}

export interface CreateBranchOptions {
  id?: string;
  name?: string;
  description?: string;
  color?: string;
  isOngoing?: boolean;
  parentBranchId?: string;
  fromNodeId?: string;
  targetLane?: number;
  insertBetween?: InsertBetweenLanes;
  initialNode?: Omit<InsertNodeOptions, "branchId"> | false;
}

export interface EditBranchPatch {
  name?: string;
  description?: string;
  color?: string;
  isOngoing?: boolean;
  parentBranchId?: string;
}

export interface SplitBranchOptions {
  branchId?: string;
  branchName?: string;
  targetLane?: number;
  color?: string;
  isOngoing?: boolean;
}

export interface MergeBranchesOptions {
  newBranchName?: string;
  targetBranchId?: string;
  byNodeIds?: boolean;
  title?: string;
  author?: string;
  timestamp?: number;
  keepSourceBranchesOngoing?: boolean;
}

export interface MoveBranchOptions {
  insertBetween?: InsertBetweenLanes;
}

const SELF_TOKEN = "__SELF__";
const DEFAULT_BRANCH_COLOR = "#718da8";
const DEFAULT_NODE_COLOR = "#17191c";

// ---------------------------------------------------------------------------
// Internal Cluster & Interval Model
// ---------------------------------------------------------------------------

class LaneInterval {
  branchId: string;
  parentId?: string;
  min: number;
  max: number;

  constructor(branchId: string, min: number, max: number, parentId?: string) {
    this.branchId = branchId;
    if (parentId !== undefined) this.parentId = parentId;
    this.min = min;
    this.max = max;
  }
}

class LaneCluster {
  interval: LaneInterval;
  childClusters: LaneCluster[];
  private min: number;
  private max: number;
  private width: number;
  private clusterLanes: LaneCluster[][];
  private physicalLanes: LaneCluster[][];

  constructor(
    interval: LaneInterval,
    intervals: LaneInterval[],
    visited: Set<string> = new Set(),
  ) {
    this.interval = interval;
    const nextVisited = new Set(visited);
    nextVisited.add(this.interval.branchId);
    this.childClusters = intervals
      .filter(
        (candidate) =>
          candidate.parentId === this.interval.branchId &&
          !nextVisited.has(candidate.branchId),
      )
      .map((childInterval) => new LaneCluster(childInterval, intervals, nextVisited));
    this.min = -1;
    this.max = -1;
    this.width = -1;
    this.clusterLanes = [];
    this.physicalLanes = [];
  }

  setVirtualLanes(lanes: LaneCluster[][]): void {
    this.clusterLanes = lanes;
    this.physicalLanes = [];
    this.width = -1;
  }

  getVirtualLanes(): LaneCluster[][] {
    if (this.clusterLanes.length > 0) {
      return this.clusterLanes;
    }

    const lanes: LaneCluster[][] = [[this]];
    for (const child of this.childClusters) {
      scoreAndInsertNewChild(lanes, this, child);
    }

    this.clusterLanes = lanes;
    return this.clusterLanes;
  }

  getPhysicalLanes(): LaneCluster[][] {
    if (this.physicalLanes.length > 0) {
      return this.physicalLanes;
    }

    const virtualLanes = this.getVirtualLanes();
    const physicalLanes: LaneCluster[][] = [];
    const parentIndex = virtualLanes.findIndex((lane) => lane.includes(this));

    virtualLanes.forEach((lane, laneIndex) => {
      if (lane.includes(this)) {
        physicalLanes.push([this]);
        return;
      }

      const laneWidth = lane.reduce(
        (width, cluster) => Math.max(width, cluster.getWidth()),
        0,
      );
      const subLanes: LaneCluster[][] = Array.from({ length: laneWidth }, () => []);

      lane.forEach((cluster) => {
        let clusterPhysicalLanes = cluster.getPhysicalLanes();
        let offset = 0;
        if (laneIndex < parentIndex) {
          clusterPhysicalLanes = [...clusterPhysicalLanes].reverse();
          offset = laneWidth - clusterPhysicalLanes.length;
        }
        clusterPhysicalLanes.forEach((clusterLane, idx) => {
          subLanes[offset + idx]!.push(...clusterLane);
        });
      });

      physicalLanes.push(...subLanes);
    });

    this.physicalLanes = physicalLanes;
    return this.physicalLanes;
  }

  getWidth(): number {
    if (this.width === -1) {
      this.width = this.getPhysicalLanes().length;
    }
    return this.width;
  }

  getMin(): number {
    if (this.min === -1) {
      this.min = this.childClusters.length > 0
        ? Math.min(...this.childClusters.map((c) => c.getMin()), this.interval.min)
        : this.interval.min;
    }
    return this.min;
  }

  getMax(): number {
    if (this.max === -1) {
      this.max = this.childClusters.length > 0
        ? Math.max(...this.childClusters.map((c) => c.getMax()), this.interval.max)
        : this.interval.max;
    }
    return this.max;
  }

  overlaps(other: LaneCluster): boolean {
    return Math.max(this.getMin(), other.getMin()) <= Math.min(this.getMax(), other.getMax());
  }
}

// ---------------------------------------------------------------------------
// Utility & Lowest-Free ID Helpers
// ---------------------------------------------------------------------------

function generateId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `${prefix}-${globalThis.crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function parseNumericSuffix(value: string, prefix: string): number {
  if (!value.startsWith(prefix)) return 0;
  const parsed = Number.parseInt(value.slice(prefix.length), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function populateNodeConnections(
  node: GraphNode,
  nodesByHash: Record<string, GraphNode>,
): void {
  node.parents.forEach((parentHash, idx) => {
    const parentNode = nodesByHash[parentHash];
    if (!parentNode) return;
    let connectionType: ConnectionType;
    if (idx > 0) {
      connectionType = "merge";
    } else if (parentNode.branch !== node.branch) {
      connectionType = "branch";
    } else {
      connectionType = "commit";
    }
    parentNode.connections.push({
      targetHash: node.hash,
      connectionType,
    });
  });
}

/**
 * Always picks the lowest available positive branch name (e.g. branch-1, branch-2, ...).
 */
export function getNextBranchName(state: LaneState, prefix = "branch-"): string {
  let index = 1;
  const existingNames = new Set(Object.values(state.branches).map((b) => b.name));
  while (state.branches[`${prefix}${index}`] || existingNames.has(`${prefix}${index}`)) {
    index += 1;
  }
  return `${prefix}${index}`;
}

/**
 * Always picks the lowest available positive node ID (e.g. node-1, node-2, ...).
 */
export function getNextNodeId(state: LaneState): string {
  let index = 1;
  while (state.nodesByHash[`node-${index}`]) {
    index += 1;
  }
  return `node-${index}`;
}

export function serializeLaneState(state: LaneState): string {
  return JSON.stringify(state);
}

export function deserializeLaneState(serialized: string): LaneState {
  const parsed = JSON.parse(serialized) as Partial<LaneState>;
  const hydrated: LaneState = {
    branches: parsed.branches ?? {},
    branchOrder: parsed.branchOrder ?? [],
    nodesByHash: parsed.nodesByHash ?? {},
    nodeHashes: parsed.nodeHashes ?? [],
    edgePairs: parsed.edgePairs ?? [],
    clusterLanes: parsed.clusterLanes ?? {},
    branchLanes: parsed.branchLanes ?? {},
    signedLaneBranches: parsed.signedLaneBranches ?? {},
    lanes: parsed.lanes ?? [],
    rootBranchId: parsed.rootBranchId ?? "main",
    rootLaneIndex: parsed.rootLaneIndex ?? 0,
  };
  recomputeLayout(hydrated);
  return hydrated;
}

export function cloneLaneState(state: LaneState): LaneState {
  return deserializeLaneState(serializeLaneState(state));
}

// ---------------------------------------------------------------------------
// Initialization & History Readers
// ---------------------------------------------------------------------------

export function createEmptyLaneState(): LaneState {
  const state: LaneState = {
    branches: {
      main: {
        id: "main",
        name: "main",
        color: DEFAULT_BRANCH_COLOR,
        commits: [],
        isOngoing: true,
        description: "Primary branch",
      },
    },
    branchOrder: ["main"],
    nodesByHash: {},
    nodeHashes: [],
    edgePairs: [],
    clusterLanes: { main: [[SELF_TOKEN]] },
    branchLanes: { main: 0 },
    signedLaneBranches: { 0: ["main"] },
    lanes: [],
    rootBranchId: "main",
    rootLaneIndex: 0,
  };
  recomputeLayout(state);
  return state;
}

function inferBranchesFromDateOrderedNodes(
  orderedNodes: ReadonlyArray<DateOrderedNodeInput>,
): { branchByHash: Record<string, string>; inferredBranches: BranchInput[] } {
  const commitsNewestFirst = [...orderedNodes].reverse();
  const byHash: Record<string, DateOrderedNodeInput> = {};
  commitsNewestFirst.forEach((c) => {
    byHash[c.hash] = c;
  });

  const commitRefs: Record<string, string> = {};
  for (const c of commitsNewestFirst) {
    const refs = (c.refs ?? [])
      .map((r) => (r.startsWith("origin/") ? r.split("/").slice(1).join("/") : r))
      .filter((r) => !r.startsWith("tag:") && !r.startsWith("HEAD") && !r.startsWith("origin/HEAD"));
    if (refs.length > 0) {
      refs.sort();
      commitRefs[c.hash] = refs[0]!;
    }
  }

  const isFirstParent = new Set<string>();
  for (const c of commitsNewestFirst) {
    if (c.parents && c.parents.length > 0 && c.parents[0]) {
      isFirstParent.add(c.parents[0]);
    }
  }

  const activeTips = new Set<string>(Object.keys(commitRefs));
  for (const c of commitsNewestFirst) {
    if (!isFirstParent.has(c.hash)) activeTips.add(c.hash);
  }

  const assigned = new Set<string>();
  const branchByHash: Record<string, string> = {};
  const inferredBranches: BranchInput[] = [];
  let branchCounter = 0;

  while (assigned.size < commitsNewestFirst.length) {
    const availableTips = Array.from(activeTips).filter((t) => !assigned.has(t));
    if (availableTips.length === 0) {
      for (const c of commitsNewestFirst) {
        if (!assigned.has(c.hash)) {
          availableTips.push(c.hash);
          break;
        }
      }
    }

    const paths = availableTips
      .map((tip) => {
        let curr: string | undefined = tip;
        const path: string[] = [];
        while (curr && !assigned.has(curr) && byHash[curr]) {
          path.push(curr);
          const parentList: string[] | undefined = byHash[curr]!.parents;
          curr = parentList && parentList.length > 0 ? parentList[0] : undefined;
        }
        if (path.length === 0) return null;
        const refName = commitRefs[tip] ?? "";
        return { path, tip, hasRef: refName ? 1 : 0, name: refName };
      })
      .filter((p): p is { path: string[]; tip: string; hasRef: number; name: string } => p !== null);

    if (paths.length === 0) break;

    paths.sort((a, b) => {
      if (a.hasRef !== b.hasRef) return b.hasRef - a.hasRef;
      if (a.path.length !== b.path.length) return b.path.length - a.path.length;
      return b.name.localeCompare(a.name);
    });

    const best = paths[0]!;
    best.path.forEach((h) => assigned.add(h));

    let name = best.name;
    let id: string;
    if (!name) {
      if (inferredBranches.length === 0) {
        name = "main";
        id = "main";
      } else {
        branchCounter += 1;
        name = `branch-${branchCounter}`;
        id = name;
      }
    } else {
      id = inferredBranches.some((b) => b.id === name) ? generateId("branch") : name;
    }

    best.path.forEach((h) => {
      branchByHash[h] = id;
    });

    inferredBranches.push({
      id,
      name,
      isOngoing: Boolean(best.hasRef) || id === "main",
    });
  }

  return { branchByHash, inferredBranches };
}

export function createLaneStateFromNodes(
  rawNodes: ReadonlyArray<DateOrderedNodeInput>,
  branchInputs?: ReadonlyArray<BranchInput>,
): LaneState {
  if (rawNodes.length === 0 && (!branchInputs || branchInputs.length === 0)) {
    return createEmptyLaneState();
  }

  const orderedNodes = rawNodes
    .map((node, index) => ({ node, index }))
    .sort((a, b) => (a.node.timestamp - b.node.timestamp) || (a.index - b.index))
    .map((entry) => entry.node);

  const hasAssignedBranches = orderedNodes.some((n) => Boolean(n.branch));
  let inferredMap: Record<string, string> = {};
  let effectiveBranchInputs: ReadonlyArray<BranchInput> = branchInputs ?? [];

  if (!hasAssignedBranches) {
    const inferred = inferBranchesFromDateOrderedNodes(orderedNodes);
    inferredMap = inferred.branchByHash;
    if (effectiveBranchInputs.length === 0) {
      effectiveBranchInputs = inferred.inferredBranches;
    }
  }

  const branches: Record<string, GraphBranch> = {};
  const branchOrder: string[] = [];

  for (const input of effectiveBranchInputs) {
    if (branches[input.id]) continue;
    branches[input.id] = {
      id: input.id,
      name: input.name ?? input.id,
      color: input.color ?? DEFAULT_BRANCH_COLOR,
      commits: [],
      isOngoing: input.isOngoing ?? true,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.parentBranchId !== undefined ? { parentBranchId: input.parentBranchId } : {}),
    };
    branchOrder.push(input.id);
  }

  const nodesByHash: Record<string, GraphNode> = {};
  const nodeHashes: string[] = [];
  const edgePairs: string[] = [];

  orderedNodes.forEach((input, idx) => {
    const branchId = input.branch ?? inferredMap[input.hash] ?? "main";
    if (!branches[branchId]) {
      branches[branchId] = {
        id: branchId,
        name: branchId,
        color: DEFAULT_BRANCH_COLOR,
        commits: [],
        isOngoing: true,
      };
      branchOrder.push(branchId);
    }

    const parents = input.parents ? [...input.parents] : [];
    const node: GraphNode = {
      hash: input.hash,
      author: input.author ?? "",
      timestamp: input.timestamp,
      message: input.message ?? "",
      title: input.title ?? (input.message ? input.message.split("\n")[0] ?? input.hash : input.hash),
      description: input.description ?? "",
      branch: branchId,
      parents,
      connections: [],
      commitIndex: input.commitIndex ?? idx,
      color: input.color ?? DEFAULT_NODE_COLOR,
      ...(input.manualLaneIndex !== undefined ? { manualLaneIndex: input.manualLaneIndex } : {}),
    };

    nodesByHash[node.hash] = node;
    nodeHashes.push(node.hash);
    branches[branchId]!.commits.push(node.hash);
  });

  for (const hash of nodeHashes) {
    const node = nodesByHash[hash]!;
    for (const parentHash of node.parents) {
      if (nodesByHash[parentHash]) {
        edgePairs.push(`${parentHash}->${hash}`);
      }
    }
  }

  const firstBranch = nodeHashes[0] ? nodesByHash[nodeHashes[0]]?.branch : undefined;
  const state: LaneState = {
    branches,
    branchOrder,
    nodesByHash,
    nodeHashes,
    edgePairs: Array.from(new Set(edgePairs)),
    clusterLanes: {},
    branchLanes: {},
    signedLaneBranches: {},
    lanes: [],
    rootBranchId: firstBranch ?? (branches["main"] ? "main" : (branchOrder[0] ?? "main")),
    rootLaneIndex: 0,
  };

  recomputeLayout(state, true);
  return state;
}

export function createLaneStateFromTrack(
  track: GraphTrack,
  branchInputs?: ReadonlyArray<BranchInput>,
): LaneState {
  const branches: Record<string, GraphBranch> = {};
  const branchOrder: string[] = [];
  const extrasById = new Map((branchInputs ?? []).map((b) => [b.id, b]));

  for (const lane of track.lanes) {
    for (const branch of lane) {
      if (branches[branch.id]) continue;
      const extra = extrasById.get(branch.id);
      branches[branch.id] = {
        id: branch.id,
        name: extra?.name ?? branch.name,
        color: extra?.color ?? branch.color ?? DEFAULT_BRANCH_COLOR,
        commits: [...branch.commits],
        isOngoing: extra?.isOngoing ?? branch.isOngoing,
        ...(extra?.description ?? branch.description
          ? { description: extra?.description ?? branch.description }
          : {}),
        ...(extra?.parentBranchId ?? branch.parentBranchId
          ? { parentBranchId: extra?.parentBranchId ?? branch.parentBranchId }
          : {}),
      };
      branchOrder.push(branch.id);
    }
  }

  for (const hash of track.nodeHashes) {
    const node = track.nodesByHash[hash];
    if (!node) continue;
    const branchId = node.branch ?? "main";
    if (!branches[branchId]) {
      const extra = extrasById.get(branchId);
      branches[branchId] = {
        id: branchId,
        name: extra?.name ?? branchId,
        color: extra?.color ?? DEFAULT_BRANCH_COLOR,
        commits: [],
        isOngoing: extra?.isOngoing ?? true,
      };
      branchOrder.push(branchId);
    }
  }

  if (branchOrder.length === 0) {
    return createEmptyLaneState();
  }

  const nodesByHash: Record<string, GraphNode> = {};
  const edgePairs: string[] = [];
  track.nodeHashes.forEach((hash, idx) => {
    const src = track.nodesByHash[hash];
    if (!src) return;
    const copy: GraphNode = {
      hash: src.hash,
      author: src.author,
      timestamp: src.timestamp,
      message: src.message,
      title: src.title ?? (src.message ? src.message.split("\n")[0] ?? src.hash : src.hash),
      description: src.description ?? "",
      branch: src.branch ?? branchOrder[0]!,
      parents: [...src.parents],
      connections: [],
      commitIndex: src.commitIndex ?? idx,
      color: src.color || DEFAULT_NODE_COLOR,
      ...(src.manualLaneIndex !== undefined ? { manualLaneIndex: src.manualLaneIndex } : {}),
    };
    nodesByHash[hash] = copy;
    for (const parentHash of copy.parents) {
      if (track.nodesByHash[parentHash]) {
        edgePairs.push(`${parentHash}->${hash}`);
      }
    }
  });

  const firstBranch = track.nodeHashes[0] ? nodesByHash[track.nodeHashes[0]]?.branch : undefined;
  const preferredRoot = firstBranch ?? (branches["main"] ? "main" : branchOrder[0]!);

  const state: LaneState = {
    branches,
    branchOrder,
    nodesByHash,
    nodeHashes: [...track.nodeHashes],
    edgePairs: Array.from(new Set(edgePairs)),
    clusterLanes: {},
    branchLanes: {},
    signedLaneBranches: {},
    lanes: [],
    rootBranchId: preferredRoot,
    rootLaneIndex: 0,
  };

  recomputeLayout(state, true);
  return state;
}

export function createLaneStateFromJsonData(payload: unknown): LaneState {
  if (Array.isArray(payload)) {
    const nodes = payload.filter(
      (item): item is DateOrderedNodeInput =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as DateOrderedNodeInput).hash === "string",
    );
    return createLaneStateFromNodes(nodes);
  }

  if (typeof payload !== "object" || payload === null) {
    throw new Error("Unsupported graph JSON format.");
  }

  const record = payload as Record<string, unknown>;

  if (record.track && typeof record.track === "object") {
    return createLaneStateFromTrack(record.track as GraphTrack);
  }
  if (Array.isArray(record.lanes) && Array.isArray(record.nodeHashes) && record.nodesByHash) {
    return createLaneStateFromTrack(payload as GraphTrack);
  }

  if (Array.isArray(record.nodes)) {
    const branchInputs: BranchInput[] = [];
    if (Array.isArray(record.branches)) {
      for (const entry of record.branches) {
        if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "object" && entry[1]) {
          const b = entry[1] as Partial<GraphBranch>;
          branchInputs.push({
            id: entry[0],
            ...(b.name !== undefined ? { name: b.name } : {}),
            ...(b.color !== undefined ? { color: b.color } : {}),
            ...(b.isOngoing !== undefined ? { isOngoing: b.isOngoing } : {}),
            ...(b.description !== undefined ? { description: b.description } : {}),
            ...(b.parentBranchId !== undefined ? { parentBranchId: b.parentBranchId } : {}),
          });
        } else if (typeof entry === "object" && entry !== null && typeof (entry as GraphBranch).id === "string") {
          branchInputs.push(entry as BranchInput);
        }
      }
    }

    const rawNodes = (record.nodes as Array<Record<string, unknown>>).map((n, index) => ({
      hash: String(n.hash ?? n.id ?? `node-${index + 1}`),
      timestamp: typeof n.timestamp === "number" ? n.timestamp : index,
      author: typeof n.author === "string" ? n.author : "",
      message: typeof n.message === "string" ? n.message : "",
      title: typeof n.title === "string" ? n.title : String(n.hash ?? n.id ?? `Node ${index + 1}`),
      description: typeof n.description === "string" ? n.description : "",
      branch: typeof n.branch === "string" ? n.branch : "main",
      parents: Array.isArray(n.parents) ? n.parents.map(String) : [],
      color: typeof n.color === "string" ? n.color : DEFAULT_NODE_COLOR,
      ...(typeof n.commitIndex === "number" ? { commitIndex: n.commitIndex } : {}),
      ...(typeof n.manualLaneIndex === "number" ? { manualLaneIndex: n.manualLaneIndex } : {}),
    }));

    const state = createLaneStateFromNodes(rawNodes, branchInputs);
    if (Array.isArray(record.edges)) {
      for (const edge of record.edges as Array<{ source?: string; target?: string }>) {
        if (edge.source && edge.target) {
          connectNodes(state, edge.source, edge.target);
        }
      }
    }
    return state;
  }

  throw new Error("Unrecognized JSON structure for GitTrail.");
}

export function toTrack(state: LaneState): GraphTrack {
  const nodesByHash: Record<string, GraphNode> = {};
  for (const hash of state.nodeHashes) {
    const node = state.nodesByHash[hash];
    if (node) {
      nodesByHash[hash] = {
        ...node,
        parents: [...node.parents],
        connections: node.connections.map((c) => ({ ...c })),
      };
    }
  }
  return {
    lanes: state.lanes.map((lane) =>
      lane.map((branch) => ({
        ...branch,
        commits: [...branch.commits],
      })),
    ),
    nodeHashes: [...state.nodeHashes],
    nodesByHash,
  };
}

// ---------------------------------------------------------------------------
// Cluster Tree & Contiguous Lane Resolution (Lane 0 = First Node's Lane)
// ---------------------------------------------------------------------------

/**
 * Resolves the root branch anchored at lane 0: always the branch of the very
 * first node in state.nodeHashes (falling back to "main" when the graph is empty).
 */
function resolveRootBranchId(state: LaneState): string {
  const firstHash = state.nodeHashes[0];
  const firstNodeBranch = firstHash ? state.nodesByHash[firstHash]?.branch : undefined;
  if (firstNodeBranch && state.branches[firstNodeBranch]) {
    return firstNodeBranch;
  }
  if (state.branches["main"]) return "main";
  return state.branchOrder[0] ?? "main";
}

function wouldCreateParentCycle(
  state: LaneState,
  branchId: string,
  candidateParentId: string,
): boolean {
  let curr: string | undefined = candidateParentId;
  const seen = new Set<string>([branchId]);
  while (curr) {
    if (seen.has(curr)) return true;
    seen.add(curr);
    curr = state.branches[curr]?.parentBranchId;
  }
  return false;
}

function buildClusterTree(state: LaneState): {
  rootCluster: LaneCluster;
  clusterByBranch: Map<string, LaneCluster>;
} {
  const branchIds = state.branchOrder.filter((id) => Boolean(state.branches[id]));
  const intervals: LaneInterval[] = [];

  for (const branchId of branchIds) {
    const branch = state.branches[branchId]!;
    let minStep = 0;
    let maxStep = 0;
    if (branch.commits.length > 0) {
      const steps = branch.commits
        .map((hash) => state.nodesByHash[hash]?.commitIndex)
        .filter((step): step is number => step !== undefined);
      if (steps.length > 0) {
        minStep = Math.min(...steps);
        maxStep = Math.max(...steps);
      }
    }

    let parentId = branchId === state.rootBranchId ? undefined : branch.parentBranchId;
    if (parentId && (!state.branches[parentId] || wouldCreateParentCycle(state, branchId, parentId))) {
      parentId = undefined;
    }

    if (branchId !== state.rootBranchId && !parentId) {
      const firstHash = branch.commits[0];
      const firstNode = firstHash ? state.nodesByHash[firstHash] : undefined;
      if (firstNode) {
        for (const pHash of firstNode.parents) {
          const pBranch = state.nodesByHash[pHash]?.branch;
          if (
            pBranch &&
            pBranch !== branchId &&
            state.branches[pBranch] &&
            !wouldCreateParentCycle(state, branchId, pBranch)
          ) {
            parentId = pBranch;
            break;
          }
        }
      }
      if (!parentId) parentId = state.rootBranchId;
      branch.parentBranchId = parentId;
    }

    intervals.push(new LaneInterval(branchId, minStep, maxStep, parentId));
  }

  const rootInterval = intervals.find((i) => i.branchId === state.rootBranchId) ?? intervals[0]!;
  const rootCluster = new LaneCluster(rootInterval, intervals);
  const clusterByBranch = new Map<string, LaneCluster>();
  const collect = (cluster: LaneCluster): void => {
    clusterByBranch.set(cluster.interval.branchId, cluster);
    cluster.childClusters.forEach(collect);
  };
  collect(rootCluster);

  return { rootCluster, clusterByBranch };
}

function cascadeInsertCluster(
  lanes: LaneCluster[][],
  parentCluster: LaneCluster,
  slotIndex: number,
  cluster: LaneCluster,
  pushDirection: -1 | 1,
): void {
  const parentIndex = lanes.findIndex((lane) => lane.includes(parentCluster));
  if (slotIndex < 0) {
    lanes.unshift([cluster]);
    return;
  }
  if (slotIndex >= lanes.length) {
    lanes.push([cluster]);
    return;
  }

  if (slotIndex === parentIndex) {
    const outwardDir: -1 | 1 = pushDirection === -1 ? 1 : -1;
    cascadeInsertCluster(lanes, parentCluster, slotIndex + outwardDir, cluster, outwardDir);
    return;
  }

  const currentLane = lanes[slotIndex]!;
  const overlapping = currentLane.filter((existing) => existing.overlaps(cluster));
  lanes[slotIndex] = currentLane
    .filter((existing) => !existing.overlaps(cluster))
    .concat(cluster)
    .sort((a, b) => a.getMin() - b.getMin());

  for (const displaced of overlapping) {
    cascadeInsertCluster(lanes, parentCluster, slotIndex + pushDirection, displaced, pushDirection);
  }
}

function scoreAndInsertNewChild(
  lanes: LaneCluster[][],
  parentCluster: LaneCluster,
  child: LaneCluster,
): void {
  const parentIndex = lanes.findIndex((lane) => lane.includes(parentCluster));
  const candidates: Array<[number, boolean, number, number]> = [];

  for (let index = -1; index < lanes.length + 1; index += 1) {
    if (index === parentIndex) continue;

    let crossings = 0;
    const checkStart = index < parentIndex ? Math.max(0, index + 1) : parentIndex + 1;
    const checkEnd = index < parentIndex ? parentIndex : Math.min(lanes.length, index);
    for (let laneIndex = checkStart; laneIndex < checkEnd; laneIndex += 1) {
      if (lanes[laneIndex]!.some((existing) => child.overlaps(existing))) {
        crossings += 1;
      }
    }

    const isAbove = index > parentIndex;
    const distance = index < parentIndex
      ? Math.max(0, parentIndex - 1 - index)
      : index - 1 - parentIndex;
    candidates.push([crossings, isAbove, distance, index]);
  }

  candidates.sort((a, b) =>
    a[0] - b[0] ||
    Number(b[1]) - Number(a[1]) ||
    a[2] - b[2],
  );

  const targetIndex = candidates[0]![3];
  const pushDirection: -1 | 1 = targetIndex < parentIndex ? -1 : 1;
  cascadeInsertCluster(lanes, parentCluster, targetIndex, child, pushDirection);
}

function resolveVirtualLanesRecursive(
  cluster: LaneCluster,
  savedSlots: Record<string, string[][]>,
  resetSlots: boolean,
): void {
  for (const child of cluster.childClusters) {
    resolveVirtualLanesRecursive(child, savedSlots, resetSlots);
  }

  const branchId = cluster.interval.branchId;
  if (cluster.childClusters.length === 0) {
    cluster.setVirtualLanes([[cluster]]);
    savedSlots[branchId] = [[SELF_TOKEN]];
    return;
  }

  const childById = new Map(cluster.childClusters.map((c) => [c.interval.branchId, c]));
  const saved = !resetSlots ? savedSlots[branchId] : undefined;

  if (!saved || saved.length === 0) {
    const computed = cluster.getVirtualLanes();
    savedSlots[branchId] = computed.map((lane) =>
      lane.map((item) => (item === cluster ? SELF_TOKEN : item.interval.branchId)),
    );
    return;
  }

  const lanes: LaneCluster[][] = [];
  const placed = new Set<string>();
  let hasSelf = false;

  for (const slot of saved) {
    const resolvedLane: LaneCluster[] = [];
    for (const token of slot) {
      if (token === SELF_TOKEN) {
        if (!hasSelf) {
          resolvedLane.push(cluster);
          hasSelf = true;
        }
      } else {
        const child = childById.get(token);
        if (child && !placed.has(token)) {
          resolvedLane.push(child);
          placed.add(token);
        }
      }
    }
    if (resolvedLane.length > 0) {
      lanes.push(resolvedLane);
    }
  }

  if (!hasSelf) {
    lanes.unshift([cluster]);
  }

  let parentIndex = lanes.findIndex((lane) => lane.includes(cluster));
  for (let laneIdx = 0; laneIdx < lanes.length; laneIdx += 1) {
    if (laneIdx === parentIndex) continue;
    const lane = lanes[laneIdx]!;
    if (lane.length <= 1) continue;
    lane.sort((a, b) => a.getMin() - b.getMin());
    const kept: LaneCluster[] = [];
    const displaced: LaneCluster[] = [];
    for (const item of lane) {
      if (kept.some((prev) => prev.overlaps(item))) {
        displaced.push(item);
      } else {
        kept.push(item);
      }
    }
    if (displaced.length > 0) {
      lanes[laneIdx] = kept;
      const pushDir: -1 | 1 = laneIdx < parentIndex ? -1 : 1;
      for (const item of displaced) {
        cascadeInsertCluster(lanes, cluster, laneIdx + pushDir, item, pushDir);
        parentIndex = lanes.findIndex((l) => l.includes(cluster));
      }
    }
  }

  for (const child of cluster.childClusters) {
    if (!placed.has(child.interval.branchId)) {
      scoreAndInsertNewChild(lanes, cluster, child);
    }
  }

  const cleaned = lanes.filter((lane) => lane.length > 0);
  cluster.setVirtualLanes(cleaned);
  savedSlots[branchId] = cleaned.map((lane) =>
    lane.map((item) => (item === cluster ? SELF_TOKEN : item.interval.branchId)),
  );
}

/**
 * Shifts all lane numbers so the first node (nodeHashes[0]) is ALWAYS on lane 0,
 * and collapses any empty intermediate lane gaps so empty lanes delete themselves.
 */
function normalizeAndAnchorFirstNodeAtZero(state: LaneState): void {
  const firstHash = state.nodeHashes[0];
  const firstNode = firstHash ? state.nodesByHash[firstHash] : undefined;
  const shift = firstNode ? (firstNode.laneIndex ?? 0) : 0;

  if (shift !== 0) {
    for (const node of Object.values(state.nodesByHash)) {
      node.laneIndex = (node.laneIndex ?? 0) - shift;
      if (node.manualLaneIndex !== undefined) {
        node.manualLaneIndex -= shift;
      }
    }
    for (const branchId of Object.keys(state.branchLanes)) {
      state.branchLanes[branchId] = (state.branchLanes[branchId] ?? 0) - shift;
    }
  }

  // Collapse empty intermediate gaps so empty lanes automatically delete themselves.
  const used = new Set<number>([0]);
  for (const node of Object.values(state.nodesByHash)) {
    used.add(node.laneIndex ?? 0);
  }
  const positive = [...used].filter((l) => l > 0).sort((a, b) => a - b);
  const positiveMap = new Map(positive.map((l, idx) => [l, idx + 1]));
  const negative = [...used].filter((l) => l < 0).sort((a, b) => b - a);
  const negativeMap = new Map(negative.map((l, idx) => [l, -(idx + 1)]));

  const remap = (lane: number): number => {
    if (lane > 0) return positiveMap.get(lane) ?? 0;
    if (lane < 0) return negativeMap.get(lane) ?? 0;
    return 0;
  };

  for (const node of Object.values(state.nodesByHash)) {
    const mapped = remap(node.laneIndex ?? 0);
    node.laneIndex = mapped;
    if (node.manualLaneIndex !== undefined) {
      node.manualLaneIndex = mapped;
    }
  }

  for (const branchId of Object.keys(state.branchLanes)) {
    const branch = state.branches[branchId];
    if (branch && branch.commits.length > 0) {
      const firstCommit = state.nodesByHash[branch.commits[0]!];
      if (firstCommit) {
        state.branchLanes[branchId] = firstCommit.laneIndex ?? 0;
        continue;
      }
    }
    state.branchLanes[branchId] = remap(state.branchLanes[branchId] ?? 0);
  }

  // Rebuild signedLaneBranches from remapped lanes.
  const nextSigned: Record<number, string[]> = {};
  for (const branchId of state.branchOrder) {
    const branch = state.branches[branchId];
    if (!branch) continue;
    if (branch.commits.length === 0 && branchId !== state.rootBranchId) continue;
    const lane = state.branchLanes[branchId] ?? 0;
    const list = nextSigned[lane] ?? [];
    list.push(branchId);
    nextSigned[lane] = list;
  }
  if (!nextSigned[0]) {
    nextSigned[0] = [state.rootBranchId];
  }
  state.signedLaneBranches = nextSigned;
}

export function recomputeLayout(state: LaneState, resetClusterSlots = false): void {
  state.branchOrder = state.branchOrder.filter((id) => Boolean(state.branches[id]));
  for (const id of Object.keys(state.branches)) {
    if (!state.branchOrder.includes(id)) state.branchOrder.push(id);
  }

  if (state.branchOrder.length === 0) {
    state.branches.main = {
      id: "main",
      name: "main",
      color: DEFAULT_BRANCH_COLOR,
      commits: [],
      isOngoing: true,
    };
    state.branchOrder.push("main");
  }

  const orderIndex = new Map(state.nodeHashes.map((h, i) => [h, i]));
  const allHashes = Object.keys(state.nodesByHash);
  allHashes.sort((a, b) => {
    const na = state.nodesByHash[a]!;
    const nb = state.nodesByHash[b]!;
    const ca = na.commitIndex ?? Number.MAX_SAFE_INTEGER;
    const cb = nb.commitIndex ?? Number.MAX_SAFE_INTEGER;
    if (ca !== cb) return ca - cb;
    if (na.timestamp !== nb.timestamp) return na.timestamp - nb.timestamp;
    return (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0);
  });
  state.nodeHashes = allHashes;

  state.nodeHashes.forEach((hash, idx) => {
    const node = state.nodesByHash[hash]!;
    if (node.commitIndex === undefined) node.commitIndex = idx;
    if (!node.branch || !state.branches[node.branch]) {
      node.branch = state.branchOrder[0]!;
    }
  });

  for (const branch of Object.values(state.branches)) {
    branch.commits = [];
  }
  for (const hash of state.nodeHashes) {
    const node = state.nodesByHash[hash]!;
    state.branches[node.branch!]!.commits.push(hash);
  }

  state.rootBranchId = resolveRootBranchId(state);

  const { rootCluster } = buildClusterTree(state);
  if (resetClusterSlots) {
    state.clusterLanes = {};
  }
  resolveVirtualLanesRecursive(rootCluster, state.clusterLanes, resetClusterSlots);

  for (const key of Object.keys(state.clusterLanes)) {
    if (!state.branches[key]) delete state.clusterLanes[key];
  }

  const physicalClusters = rootCluster.getPhysicalLanes();
  state.lanes = physicalClusters
    .map((lane) =>
      lane
        .map((c) => state.branches[c.interval.branchId])
        .filter((b): b is GraphBranch => Boolean(b)),
    )
    .filter((lane) => lane.length > 0);

  if (state.lanes.length === 0) {
    state.lanes = [[state.branches[state.rootBranchId]!]];
  }

  const rootIdx = state.lanes.findIndex((lane) =>
    lane.some((branch) => branch.id === state.rootBranchId),
  );
  state.rootLaneIndex = rootIdx >= 0 ? rootIdx : 0;

  state.branchLanes = {};
  state.lanes.forEach((lane, idx) => {
    const signed = idx - state.rootLaneIndex;
    lane.forEach((branch) => {
      state.branchLanes[branch.id] = signed;
    });
  });

  for (const hash of state.nodeHashes) {
    const node = state.nodesByHash[hash]!;
    if (node.manualLaneIndex !== undefined) {
      node.laneIndex = node.manualLaneIndex;
    } else {
      node.laneIndex = state.branchLanes[node.branch ?? state.rootBranchId] ?? 0;
    }
  }

  // Enforce: lane 0 ALWAYS equals the first node's lane & empty lanes delete themselves.
  normalizeAndAnchorFirstNodeAtZero(state);

  for (const hash of state.nodeHashes) {
    const node = state.nodesByHash[hash]!;
    node.connections = [];
    node.parents = node.parents.filter((p) => p !== hash && Boolean(state.nodesByHash[p]));
  }
  for (const hash of state.nodeHashes) {
    populateNodeConnections(state.nodesByHash[hash]!, state.nodesByHash);
  }

  const validEdges = new Set<string>();
  for (const hash of state.nodeHashes) {
    for (const p of state.nodesByHash[hash]!.parents) {
      validEdges.add(`${p}->${hash}`);
    }
  }
  for (const pair of state.edgePairs) {
    const [source, target] = pair.split("->");
    if (source && target && source !== target && state.nodesByHash[source] && state.nodesByHash[target]) {
      validEdges.add(`${source}->${target}`);
    }
  }
  state.edgePairs = Array.from(validEdges);
}

export function compactCommitSteps(state: LaneState): void {
  state.nodeHashes.forEach((hash, idx) => {
    const node = state.nodesByHash[hash];
    if (node) node.commitIndex = idx;
  });
  recomputeLayout(state);
}

export function removeEmptyBranches(
  state: LaneState,
  keepBranchIds: ReadonlySet<string> = new Set(),
): void {
  const populated = new Set(
    Object.values(state.nodesByHash)
      .map((n) => n.branch)
      .filter((b): b is string => Boolean(b)),
  );

  for (const branchId of [...state.branchOrder]) {
    if (branchId === state.rootBranchId || branchId === "main" || keepBranchIds.has(branchId)) {
      continue;
    }
    if (!populated.has(branchId)) {
      const deleted = state.branches[branchId];
      const fallbackParent = deleted?.parentBranchId && state.branches[deleted.parentBranchId]
        ? deleted.parentBranchId
        : state.rootBranchId;
      for (const candidate of Object.values(state.branches)) {
        if (candidate.parentBranchId === branchId) {
          candidate.parentBranchId = fallbackParent;
        }
      }
      delete state.branches[branchId];
      delete state.clusterLanes[branchId];
    }
  }
  state.branchOrder = state.branchOrder.filter((id) => Boolean(state.branches[id]));
}

// ---------------------------------------------------------------------------
// Query Helpers
// ---------------------------------------------------------------------------

export function getNodeLaneIndex(state: LaneState, nodeId: string): number {
  return state.nodesByHash[nodeId]?.laneIndex ?? 0;
}

export function getBranchLaneIndex(state: LaneState, branchId: string): number | undefined {
  return state.branchLanes[branchId];
}

/**
 * Returns the branch hierarchy layer depth (0 = root/first branch, 1 = child of root, ...).
 */
export function getBranchDepth(state: LaneState, branchId: string): number {
  if (!state.branches[branchId] || branchId === state.rootBranchId) return 0;
  let depth = 0;
  let curr: string | undefined = branchId;
  const visited = new Set<string>();
  while (curr && curr !== state.rootBranchId && !visited.has(curr)) {
    visited.add(curr);
    const parentId: string | undefined = state.branches[curr]?.parentBranchId;
    if (!parentId || !state.branches[parentId]) {
      return depth + 1;
    }
    depth += 1;
    curr = parentId;
  }
  return depth;
}

/**
 * Returns the contiguous occupied signed lanes plus the two immediate outer empty
 * guide lanes (maxOccupied + 1 and minOccupied - 1) where outward placement is allowed.
 */
export function getDisplayLanes(state: LaneState): DisplayLanes {
  const occupiedSet = new Set<number>([0]);
  for (const node of Object.values(state.nodesByHash)) {
    occupiedSet.add(node.laneIndex ?? 0);
  }
  const occupied = [...occupiedSet].sort((a, b) => b - a);
  const maxOccupied = occupied[0] ?? 0;
  const minOccupied = occupied[occupied.length - 1] ?? 0;
  return {
    occupied,
    guides: [maxOccupied + 1, minOccupied - 1],
    minOccupied,
    maxOccupied,
  };
}

export function getSignedLanes(state: LaneState): number[] {
  return getDisplayLanes(state).occupied;
}

export function getClusterBranchIds(state: LaneState, branchId: string): string[] {
  if (!state.branches[branchId]) return [];
  const result: string[] = [];
  const visited = new Set<string>();

  const visit = (currentId: string): void => {
    if (visited.has(currentId) || !state.branches[currentId]) return;
    visited.add(currentId);
    result.push(currentId);
    for (const candidate of Object.values(state.branches)) {
      if (candidate.parentBranchId === currentId) {
        visit(candidate.id);
      }
    }
  };

  visit(branchId);
  return result;
}

export function getBranchNodes(state: LaneState, branchId: string): GraphNode[] {
  return Object.values(state.nodesByHash)
    .filter((node) => node.branch === branchId)
    .sort((a, b) => (a.commitIndex ?? 0) - (b.commitIndex ?? 0) || a.timestamp - b.timestamp);
}

export function findOngoingBranchOnLane(
  state: LaneState,
  signedLane: number,
  commitIndex?: number,
): string | undefined {
  const branchIds = state.signedLaneBranches[signedLane] ?? [];
  for (const bId of branchIds) {
    const branch = state.branches[bId];
    if (!branch?.isOngoing) continue;
    if (commitIndex === undefined) return bId;
    const bNodes = getBranchNodes(state, bId);
    if (bNodes.length === 0) return bId;
    const firstStep = bNodes[0]!.commitIndex ?? 0;
    if (commitIndex >= firstStep) return bId;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Node Manipulation
// ---------------------------------------------------------------------------

function computeTimestampAtSequenceIndex(state: LaneState, seqIndex: number): number {
  const prevHash = seqIndex > 0 ? state.nodeHashes[seqIndex - 1] : undefined;
  const nextHash = seqIndex < state.nodeHashes.length ? state.nodeHashes[seqIndex] : undefined;
  const prevNode = prevHash ? state.nodesByHash[prevHash] : undefined;
  const nextNode = nextHash ? state.nodesByHash[nextHash] : undefined;

  if (prevNode && nextNode) {
    if (nextNode.timestamp - prevNode.timestamp > 1) {
      return Math.floor((prevNode.timestamp + nextNode.timestamp) / 2);
    }
    return prevNode.timestamp;
  }
  if (prevNode) return prevNode.timestamp + 60;
  if (nextNode) return Math.max(0, nextNode.timestamp - 60);
  return Math.floor(Date.now() / 1000);
}

export function insertNode(state: LaneState, options: InsertNodeOptions = {}): GraphNode {
  const hash = options.hash ?? getNextNodeId(state);
  const display = getDisplayLanes(state);
  const rawLane = options.laneIndex ?? 0;
  const targetLane = Math.max(display.minOccupied - 1, Math.min(display.maxOccupied + 1, rawLane));

  let commitIndex: number;
  let timestamp = options.timestamp;

  if (options.insertAtSequenceIndex !== undefined) {
    const seqIdx = Math.max(0, Math.min(state.nodeHashes.length, options.insertAtSequenceIndex));
    if (timestamp === undefined) {
      timestamp = computeTimestampAtSequenceIndex(state, seqIdx);
    }
    state.nodeHashes.forEach((existingHash, idx) => {
      const existingNode = state.nodesByHash[existingHash];
      if (!existingNode) return;
      existingNode.commitIndex = idx >= seqIdx ? idx + 1 : idx;
    });
    commitIndex = seqIdx;
  } else {
    commitIndex = Math.max(0, options.commitIndex ?? state.nodeHashes.length);
  }

  let branchId = options.branchId;
  let createdFreshBranch = false;

  if (!branchId) {
    const laneNodes = Object.values(state.nodesByHash)
      .filter((n) => (n.laneIndex ?? 0) === targetLane)
      .sort((a, b) => (a.commitIndex ?? 0) - (b.commitIndex ?? 0));

    for (let i = 0; i < laneNodes.length - 1; i += 1) {
      const left = laneNodes[i]!;
      const right = laneNodes[i + 1]!;
      if (
        left.branch &&
        left.branch === right.branch &&
        (left.commitIndex ?? 0) < commitIndex &&
        (right.commitIndex ?? 0) > commitIndex
      ) {
        branchId = left.branch;
        break;
      }
    }

    if (!branchId) {
      branchId = findOngoingBranchOnLane(state, targetLane, commitIndex);
    }
  }

  if (!branchId) {
    const created = createBranch(state, {
      targetLane,
      initialNode: false,
    });
    branchId = created.branch.id;
    createdFreshBranch = true;
  }

  if (!state.branches[branchId]) {
    state.branches[branchId] = {
      id: branchId,
      name: branchId,
      color: DEFAULT_BRANCH_COLOR,
      commits: [],
      isOngoing: true,
      ...(branchId !== state.rootBranchId ? { parentBranchId: state.rootBranchId } : {}),
    };
    state.branchOrder.push(branchId);
    createdFreshBranch = true;
  }

  const existingBranchNodes = getBranchNodes(state, branchId);
  const parents = options.parents ? [...options.parents] : [];

  const numSuffix = parseNumericSuffix(hash, "node-");
  const defaultTitle = numSuffix > 0 ? `Node ${String(numSuffix).padStart(2, "0")}` : hash;

  const node: GraphNode = {
    hash,
    author: options.author ?? "",
    timestamp: timestamp ?? Math.floor(Date.now() / 1000),
    message: options.message ?? "",
    title: options.title ?? defaultTitle,
    description: options.description ?? "",
    branch: branchId,
    parents,
    connections: [],
    commitIndex,
    color: options.color ?? DEFAULT_NODE_COLOR,
    ...(options.mode === "free" ? { manualLaneIndex: targetLane } : {}),
  };

  state.nodesByHash[hash] = node;
  if (options.insertAtSequenceIndex !== undefined) {
    const idx = Math.max(0, Math.min(state.nodeHashes.length, options.insertAtSequenceIndex));
    state.nodeHashes.splice(idx, 0, hash);
  }
  recomputeLayout(state);

  if (
    options.mode !== "free" &&
    (createdFreshBranch || existingBranchNodes.length === 0) &&
    branchId !== state.rootBranchId &&
    options.laneIndex !== undefined
  ) {
    const currentLane = getBranchLaneIndex(state, branchId);
    if (currentLane !== targetLane) {
      moveBranchCluster(state, branchId, targetLane, 0);
    }
  }

  return state.nodesByHash[hash]!;
}

export function editNode(
  state: LaneState,
  nodeId: string,
  patch: EditNodePatch,
): GraphNode | undefined {
  const node = state.nodesByHash[nodeId];
  if (!node) return undefined;

  if (patch.title !== undefined) node.title = patch.title;
  if (patch.author !== undefined) node.author = patch.author;
  if (patch.timestamp !== undefined) node.timestamp = patch.timestamp;
  if (patch.message !== undefined) node.message = patch.message;
  if (patch.description !== undefined) node.description = patch.description;
  if (patch.color !== undefined) node.color = patch.color;
  if (patch.commitIndex !== undefined) node.commitIndex = Math.max(0, patch.commitIndex);
  if (patch.parents !== undefined) node.parents = [...patch.parents];
  if (patch.branchId !== undefined && state.branches[patch.branchId]) {
    node.branch = patch.branchId;
    delete node.manualLaneIndex;
  }

  recomputeLayout(state);
  return node;
}

export function deleteNodes(
  state: LaneState,
  nodeIds: Iterable<string>,
  options: { reconnectParents?: boolean } = {},
): string[] {
  const toDelete = new Set(Array.from(nodeIds).filter((id) => Boolean(state.nodesByHash[id])));
  if (toDelete.size === 0) return [];

  const reconnect = options.reconnectParents !== false;

  const resolveSurvivingParents = (
    parentHashes: string[],
    visited = new Set<string>(),
  ): string[] => {
    const result: string[] = [];
    for (const pHash of parentHashes) {
      if (visited.has(pHash)) continue;
      visited.add(pHash);
      if (!toDelete.has(pHash)) {
        if (state.nodesByHash[pHash]) result.push(pHash);
      } else if (reconnect && state.nodesByHash[pHash]) {
        result.push(...resolveSurvivingParents(state.nodesByHash[pHash]!.parents, visited));
      }
    }
    return Array.from(new Set(result));
  };

  for (const node of Object.values(state.nodesByHash)) {
    if (toDelete.has(node.hash)) continue;
    if (node.parents.some((p) => toDelete.has(p))) {
      node.parents = resolveSurvivingParents(node.parents);
    }
  }

  for (const id of toDelete) {
    delete state.nodesByHash[id];
  }

  state.edgePairs = state.edgePairs.filter((pair) => {
    const [source, target] = pair.split("->");
    return Boolean(source && target && !toDelete.has(source) && !toDelete.has(target));
  });

  removeEmptyBranches(state);
  recomputeLayout(state);
  return Array.from(toDelete);
}

export function connectNodes(state: LaneState, sourceId: string, targetId: string): boolean {
  const source = state.nodesByHash[sourceId];
  const target = state.nodesByHash[targetId];
  if (!source || !target || sourceId === targetId) return false;

  const sourceStep = source.commitIndex ?? 0;
  const targetStep = target.commitIndex ?? 0;
  const [fromId, toId] = sourceStep <= targetStep ? [sourceId, targetId] : [targetId, sourceId];

  const toNode = state.nodesByHash[toId]!;
  if (!toNode.parents.includes(fromId)) {
    toNode.parents.push(fromId);
  }
  const pair = `${fromId}->${toId}`;
  if (!state.edgePairs.includes(pair)) {
    state.edgePairs.push(pair);
  }

  recomputeLayout(state);
  return true;
}

export function disconnectNodes(state: LaneState, sourceId: string, targetId: string): boolean {
  const forward = `${sourceId}->${targetId}`;
  const backward = `${targetId}->${sourceId}`;
  const prevLen = state.edgePairs.length;

  state.edgePairs = state.edgePairs.filter((pair) => pair !== forward && pair !== backward);
  const targetNode = state.nodesByHash[targetId];
  if (targetNode) {
    targetNode.parents = targetNode.parents.filter((p) => p !== sourceId);
  }
  const sourceNode = state.nodesByHash[sourceId];
  if (sourceNode) {
    sourceNode.parents = sourceNode.parents.filter((p) => p !== targetId);
  }

  recomputeLayout(state);
  return state.edgePairs.length !== prevLen;
}

export function moveNodesToSequenceIndex(
  state: LaneState,
  nodeIds: Iterable<string>,
  targetSeqIndex: number,
): void {
  const moveSet = new Set(Array.from(nodeIds).filter((id) => Boolean(state.nodesByHash[id])));
  if (moveSet.size === 0) return;

  const movedOrdered = state.nodeHashes.filter((h) => moveSet.has(h));
  const remaining = state.nodeHashes.filter((h) => !moveSet.has(h));
  const clampedIdx = Math.max(0, Math.min(remaining.length, targetSeqIndex));

  const nextOrder = [
    ...remaining.slice(0, clampedIdx),
    ...movedOrdered,
    ...remaining.slice(clampedIdx),
  ];

  state.nodeHashes = nextOrder;
  nextOrder.forEach((hash, idx) => {
    const node = state.nodesByHash[hash];
    if (node) node.commitIndex = idx;
  });

  recomputeLayout(state);
}

export function moveNodes(
  state: LaneState,
  nodeIds: Iterable<string>,
  deltaLane: number,
  deltaCommit: number,
  options: { mode?: MoveMode; insertBetween?: InsertBetweenLanes } = {},
): void {
  const ids = Array.from(nodeIds).filter((id) => Boolean(state.nodesByHash[id]));
  if (ids.length === 0) return;

  const mode = options.mode ?? "cluster";
  if (mode === "free") {
    const display = getDisplayLanes(state);
    let minCommit = Number.MAX_SAFE_INTEGER;
    for (const id of ids) {
      minCommit = Math.min(minCommit, state.nodesByHash[id]!.commitIndex ?? 0);
    }
    const clampedDeltaCommit = Math.max(-minCommit, deltaCommit);

    for (const id of ids) {
      const node = state.nodesByHash[id]!;
      const rawNext = (node.laneIndex ?? 0) + deltaLane;
      const clampedLane = Math.max(display.minOccupied - 1, Math.min(display.maxOccupied + 1, rawNext));
      node.manualLaneIndex = clampedLane;
      node.laneIndex = clampedLane;
      node.commitIndex = Math.max(0, (node.commitIndex ?? 0) + clampedDeltaCommit);
    }
    recomputeLayout(state);
    return;
  }

  const selectedBranches = new Set(
    ids.map((id) => state.nodesByHash[id]!.branch).filter((b): b is string => Boolean(b)),
  );
  const isAncestorSelected = (branchId: string): boolean => {
    let curr = state.branches[branchId]?.parentBranchId;
    const seen = new Set<string>([branchId]);
    while (curr && !seen.has(curr)) {
      if (selectedBranches.has(curr)) return true;
      seen.add(curr);
      curr = state.branches[curr]?.parentBranchId;
    }
    return false;
  };

  const topBranches = Array.from(selectedBranches).filter((b) => !isAncestorSelected(b));
  if (topBranches.length === 0) return;

  const startLanes = new Map<string, number>();
  for (const branchId of topBranches) {
    startLanes.set(branchId, getBranchLaneIndex(state, branchId) ?? 0);
  }

  for (const branchId of topBranches) {
    const targetLane = (startLanes.get(branchId) ?? 0) + deltaLane;
    moveBranchCluster(state, branchId, targetLane, deltaCommit, {
      ...(options.insertBetween ? { insertBetween: options.insertBetween } : {}),
    });
  }
}

// ---------------------------------------------------------------------------
// Branch & Cluster Manipulation
// ---------------------------------------------------------------------------

function findLowestCommonAncestorBranch(
  state: LaneState,
  branchA: string,
  branchB: string,
): string {
  const ancestorsA = new Set<string>();
  let curr: string | undefined = branchA;
  while (curr && !ancestorsA.has(curr)) {
    ancestorsA.add(curr);
    curr = curr === state.rootBranchId ? undefined : state.branches[curr]?.parentBranchId;
  }

  curr = branchB;
  const seenB = new Set<string>();
  while (curr && !seenB.has(curr)) {
    if (ancestorsA.has(curr)) return curr;
    seenB.add(curr);
    curr = curr === state.rootBranchId ? undefined : state.branches[curr]?.parentBranchId;
  }

  return state.rootBranchId;
}

function resolveInsertBetweenParent(
  state: LaneState,
  insertBetween: InsertBetweenLanes,
): string {
  const lowerBranches = state.signedLaneBranches[insertBetween.lower] ?? [];
  const upperBranches = state.signedLaneBranches[insertBetween.upper] ?? [];
  const lowerBranch = lowerBranches[0];
  const upperBranch = upperBranches[0];
  if (lowerBranch && upperBranch) {
    return findLowestCommonAncestorBranch(state, lowerBranch, upperBranch);
  }
  return state.rootBranchId;
}

/**
 * Splices branchId into parentId's saved clusterLanes at the exact gap between
 * insertBetween.lower and insertBetween.upper BEFORE recomputing layout, so
 * existing sister clusters are never needlessly displaced by auto-scoring.
 */
function spliceBranchIntoBetweenGap(
  state: LaneState,
  branchId: string,
  parentId: string,
  insertBetween: InsertBetweenLanes,
): void {
  const { rootCluster, clusterByBranch } = buildClusterTree(state);
  resolveVirtualLanesRecursive(rootCluster, state.clusterLanes, false);

  const parentCluster = clusterByBranch.get(parentId);
  const movingCluster = clusterByBranch.get(branchId);
  if (!parentCluster || !movingCluster) return;

  const physicalClusters = rootCluster.getPhysicalLanes();
  const vLanes = parentCluster.getVirtualLanes().map((lane) => [...lane]);
  const parentSlotIndex = vLanes.findIndex((lane) => lane.includes(parentCluster));
  const fromSlot = vLanes.findIndex((lane) => lane.includes(movingCluster));
  if (parentSlotIndex < 0) return;

  const directChildren = new Set(parentCluster.childClusters.map((c) => c.interval.branchId));
  const findDirectChildOwner = (candidateBranchId: string): string | undefined => {
    let curr: string | undefined = candidateBranchId;
    const seen = new Set<string>();
    while (curr && !seen.has(curr)) {
      if (directChildren.has(curr)) return curr;
      seen.add(curr);
      curr = state.branches[curr]?.parentBranchId;
    }
    return undefined;
  };

  const slotOfPhysicalLane = (signedLane: number): number | undefined => {
    const pIdx = signedLane + state.rootLaneIndex;
    if (pIdx < 0 || pIdx >= physicalClusters.length) return undefined;
    const laneClusters = physicalClusters[pIdx]!;
    if (laneClusters.some((c) => c.interval.branchId === parentId)) {
      return parentSlotIndex;
    }
    for (const c of laneClusters) {
      const owner = findDirectChildOwner(c.interval.branchId);
      if (owner && owner !== branchId) {
        const slot = vLanes.findIndex((lane) =>
          lane.some((item) => item.interval.branchId === owner),
        );
        if (slot >= 0) return slot;
      }
    }
    return undefined;
  };

  const lowerSlot = slotOfPhysicalLane(insertBetween.lower);
  const upperSlot = slotOfPhysicalLane(insertBetween.upper);

  let spliceIndex: number;
  if (lowerSlot !== undefined && upperSlot !== undefined && lowerSlot !== upperSlot) {
    // Handles both normal (+side: lowerSlot < upperSlot) and mirrored (-side: lowerSlot > upperSlot)
    spliceIndex = Math.max(lowerSlot, upperSlot);
  } else if (upperSlot !== undefined && lowerSlot === undefined) {
    spliceIndex = upperSlot;
  } else if (lowerSlot !== undefined && upperSlot === undefined) {
    spliceIndex = lowerSlot + 1;
  } else {
    // Both physical lanes belong to the same sister cluster; place on its outer boundary.
    const anchorSlot = upperSlot ?? lowerSlot;
    if (anchorSlot !== undefined) {
      spliceIndex = anchorSlot > parentSlotIndex ? anchorSlot + 1 : anchorSlot;
    } else {
      spliceIndex = insertBetween.upper > 0 ? vLanes.length : 0;
    }
  }

  if (fromSlot >= 0) {
    vLanes[fromSlot] = vLanes[fromSlot]!.filter((c) => c !== movingCluster);
  }
  vLanes.splice(spliceIndex, 0, [movingCluster]);

  const cleaned = vLanes.filter((lane) => lane.length > 0);
  state.clusterLanes[parentId] = cleaned.map((lane) =>
    lane.map((item) => (item === parentCluster ? SELF_TOKEN : item.interval.branchId)),
  );
}

export function createBranch(
  state: LaneState,
  options: CreateBranchOptions = {},
): { branch: GraphBranch; node?: GraphNode } {
  const id = options.id ?? getNextBranchName(state);
  const name = options.name ?? id;

  let parentBranchId = options.parentBranchId;
  if (!parentBranchId && options.fromNodeId) {
    parentBranchId = state.nodesByHash[options.fromNodeId]?.branch;
  }
  if (!parentBranchId && options.insertBetween) {
    parentBranchId = resolveInsertBetweenParent(state, options.insertBetween);
  }
  if (!parentBranchId || !state.branches[parentBranchId]) {
    parentBranchId = state.rootBranchId;
  }

  // Snapshot existing virtual lanes before creating the new branch so splicing
  // into an insertBetween gap never triggers premature auto-scoring shifts.
  const preExistingParentSlots = state.clusterLanes[parentBranchId]
    ? state.clusterLanes[parentBranchId]!.map((slot) => [...slot])
    : undefined;

  const branch: GraphBranch = {
    id,
    name,
    color: options.color ?? DEFAULT_BRANCH_COLOR,
    commits: [],
    isOngoing: options.isOngoing ?? true,
    description: options.description ?? "",
    ...(id !== state.rootBranchId ? { parentBranchId } : {}),
  };

  state.branches[id] = branch;
  if (!state.branchOrder.includes(id)) {
    state.branchOrder.push(id);
  }

  let createdNode: GraphNode | undefined;
  if (options.initialNode !== false && options.initialNode !== undefined) {
    const fromNode = options.fromNodeId ? state.nodesByHash[options.fromNodeId] : undefined;
    const commitIndex =
      options.initialNode.commitIndex ??
      (fromNode ? (fromNode.commitIndex ?? 0) + 1 : state.nodeHashes.length);
    const parents =
      options.initialNode.parents ?? (options.fromNodeId ? [options.fromNodeId] : []);

    if (options.insertBetween && id !== state.rootBranchId) {
      // Splice into exact between-gap BEFORE auto-scoring can displace existing lanes.
      const hash = options.initialNode.hash ?? getNextNodeId(state);
      let finalCommitIndex = commitIndex;
      let timestamp = options.initialNode.timestamp;

      if (options.initialNode.insertAtSequenceIndex !== undefined) {
        const seqIdx = Math.max(0, Math.min(state.nodeHashes.length, options.initialNode.insertAtSequenceIndex));
        if (timestamp === undefined) {
          timestamp = computeTimestampAtSequenceIndex(state, seqIdx);
        }
        state.nodeHashes.forEach((existingHash, idx) => {
          const existingNode = state.nodesByHash[existingHash];
          if (!existingNode) return;
          existingNode.commitIndex = idx >= seqIdx ? idx + 1 : idx;
        });
        finalCommitIndex = seqIdx;
      }

      const numSuffix = parseNumericSuffix(hash, "node-");
      const defaultTitle = numSuffix > 0 ? `Node ${String(numSuffix).padStart(2, "0")}` : hash;
      const node: GraphNode = {
        hash,
        author: options.initialNode.author ?? "",
        timestamp: timestamp ?? Math.floor(Date.now() / 1000),
        message: options.initialNode.message ?? "",
        title: options.initialNode.title ?? defaultTitle,
        description: options.initialNode.description ?? "",
        branch: id,
        parents: [...parents],
        connections: [],
        commitIndex: finalCommitIndex,
        color: options.initialNode.color ?? DEFAULT_NODE_COLOR,
      };
      state.nodesByHash[hash] = node;
      branch.commits.push(hash);
      if (options.initialNode.insertAtSequenceIndex !== undefined) {
        const idx = Math.max(0, Math.min(state.nodeHashes.length, options.initialNode.insertAtSequenceIndex));
        state.nodeHashes.splice(idx, 0, hash);
      } else {
        state.nodeHashes.push(hash);
      }

      if (preExistingParentSlots) {
        state.clusterLanes[parentBranchId] = preExistingParentSlots;
      }
      spliceBranchIntoBetweenGap(state, id, parentBranchId, options.insertBetween);
      recomputeLayout(state);
      createdNode = state.nodesByHash[hash];
    } else {
      createdNode = insertNode(state, {
        ...options.initialNode,
        branchId: id,
        commitIndex,
        parents,
        ...(options.targetLane !== undefined ? { laneIndex: options.targetLane } : {}),
      });
    }
  } else {
    if (options.insertBetween && id !== state.rootBranchId) {
      if (preExistingParentSlots) {
        state.clusterLanes[parentBranchId] = preExistingParentSlots;
      }
      spliceBranchIntoBetweenGap(state, id, parentBranchId, options.insertBetween);
      recomputeLayout(state);
    } else {
      recomputeLayout(state);
      if (options.targetLane !== undefined && id !== state.rootBranchId) {
        moveBranchCluster(state, id, options.targetLane, 0);
      }
    }
  }

  return createdNode ? { branch, node: createdNode } : { branch };
}

export function editBranch(
  state: LaneState,
  branchId: string,
  patch: EditBranchPatch,
): GraphBranch | undefined {
  const branch = state.branches[branchId];
  if (!branch) return undefined;

  if (patch.name !== undefined) branch.name = patch.name;
  if (patch.description !== undefined) branch.description = patch.description;
  if (patch.color !== undefined) branch.color = patch.color;
  if (patch.isOngoing !== undefined) branch.isOngoing = patch.isOngoing;
  if (
    patch.parentBranchId !== undefined &&
    patch.parentBranchId !== branchId &&
    state.branches[patch.parentBranchId] &&
    !wouldCreateParentCycle(state, branchId, patch.parentBranchId)
  ) {
    branch.parentBranchId = patch.parentBranchId;
  }

  recomputeLayout(state);
  return branch;
}

export function deleteBranches(
  state: LaneState,
  branchIds: Iterable<string>,
  options: { deleteDescendants?: boolean } = {},
): string[] {
  const requested = Array.from(branchIds).filter((id) => Boolean(state.branches[id]));
  if (requested.length === 0) return [];

  const deleteSet = new Set<string>();
  for (const id of requested) {
    if (options.deleteDescendants) {
      for (const descendantId of getClusterBranchIds(state, id)) {
        deleteSet.add(descendantId);
      }
    } else {
      deleteSet.add(id);
    }
  }

  const nodeIdsToDelete = Object.values(state.nodesByHash)
    .filter((node) => node.branch && deleteSet.has(node.branch))
    .map((node) => node.hash);

  if (!options.deleteDescendants) {
    for (const branch of Object.values(state.branches)) {
      if (!deleteSet.has(branch.id) && branch.parentBranchId && deleteSet.has(branch.parentBranchId)) {
        let ancestor = state.branches[branch.parentBranchId]?.parentBranchId;
        const seen = new Set<string>([branch.id]);
        while (ancestor && deleteSet.has(ancestor) && !seen.has(ancestor)) {
          seen.add(ancestor);
          ancestor = state.branches[ancestor]?.parentBranchId;
        }
        branch.parentBranchId =
          ancestor && state.branches[ancestor] && !deleteSet.has(ancestor)
            ? ancestor
            : state.rootBranchId;
      }
    }
  }

  for (const branchId of deleteSet) {
    if (branchId !== state.rootBranchId && branchId !== "main") {
      delete state.branches[branchId];
      delete state.clusterLanes[branchId];
    }
  }
  state.branchOrder = state.branchOrder.filter((id) => Boolean(state.branches[id]));

  deleteNodes(state, nodeIdsToDelete, { reconnectParents: false });
  return Array.from(deleteSet);
}

/**
 * Moves an entire cluster (branchId + all of its sub-branches and sub-clusters)
 * to targetSignedLane (or splices a brand-new lane between two occupied lanes when
 * options.insertBetween is specified), recursively cascading any overlapping sister clusters.
 */
export function moveBranchCluster(
  state: LaneState,
  branchId: string,
  targetSignedLane: number,
  deltaCommit = 0,
  options: MoveBranchOptions = {},
): void {
  const branch = state.branches[branchId];
  if (!branch) return;

  const clusterIds = getClusterBranchIds(state, branchId);
  const clusterNodes = Object.values(state.nodesByHash).filter(
    (n) => n.branch && clusterIds.includes(n.branch),
  );

  for (const node of clusterNodes) {
    delete node.manualLaneIndex;
  }

  if (deltaCommit !== 0 && clusterNodes.length > 0) {
    const minCommit = Math.min(...clusterNodes.map((n) => n.commitIndex ?? 0));
    const clamped = Math.max(-minCommit, deltaCommit);
    for (const node of clusterNodes) {
      node.commitIndex = Math.max(0, (node.commitIndex ?? 0) + clamped);
    }
  }

  recomputeLayout(state);

  if (branchId === state.rootBranchId) {
    return;
  }

  const currentLane = getBranchLaneIndex(state, branchId);
  if (!options.insertBetween && currentLane !== undefined && currentLane === targetSignedLane) {
    return;
  }

  const parentId =
    branch.parentBranchId && state.branches[branch.parentBranchId]
      ? branch.parentBranchId
      : state.rootBranchId;

  const { rootCluster, clusterByBranch } = buildClusterTree(state);
  resolveVirtualLanesRecursive(rootCluster, state.clusterLanes, false);

  const parentCluster = clusterByBranch.get(parentId);
  const movingCluster = clusterByBranch.get(branchId);
  if (!parentCluster || !movingCluster) return;

  const physicalClusters = rootCluster.getPhysicalLanes();
  const vLanes = parentCluster.getVirtualLanes().map((lane) => [...lane]);
  const parentSlotIndex = vLanes.findIndex((lane) => lane.includes(parentCluster));
  const fromSlot = vLanes.findIndex((lane) => lane.includes(movingCluster));
  if (parentSlotIndex < 0 || fromSlot < 0) return;

  const directChildren = new Set(parentCluster.childClusters.map((c) => c.interval.branchId));

  const findDirectChildOwner = (candidateBranchId: string): string | undefined => {
    let curr: string | undefined = candidateBranchId;
    const seen = new Set<string>();
    while (curr && !seen.has(curr)) {
      if (directChildren.has(curr)) return curr;
      seen.add(curr);
      curr = state.branches[curr]?.parentBranchId;
    }
    return undefined;
  };

  // --- Mode A: Explicitly splice a brand-new lane IN BETWEEN two occupied lanes (any parent cluster!) ---
  if (options.insertBetween) {
    spliceBranchIntoBetweenGap(state, branchId, parentId, options.insertBetween);
    recomputeLayout(state);
    return;
  }

  // --- Mode B: Place onto targetSignedLane (existing occupied lane or immediate outer lane) ---
  const targetPhysicalLane = targetSignedLane + state.rootLaneIndex;
  const parentPhysicalLane = physicalClusters.findIndex((lane) =>
    lane.some((c) => c.interval.branchId === parentId),
  );

  let targetSlot: number | null = null;
  if (targetPhysicalLane >= 0 && targetPhysicalLane < physicalClusters.length) {
    const ownerIds = new Set<string>();
    for (const c of physicalClusters[targetPhysicalLane]!) {
      const owner = findDirectChildOwner(c.interval.branchId);
      if (owner) ownerIds.add(owner);
    }
    if (ownerIds.size === 1 && ownerIds.has(branchId)) {
      return;
    }
    for (const ownerId of ownerIds) {
      if (ownerId === branchId) continue;
      const ownerSlot = vLanes.findIndex((lane) =>
        lane.some((c) => c.interval.branchId === ownerId),
      );
      if (ownerSlot >= 0) {
        targetSlot = ownerSlot;
        break;
      }
    }
  }

  if (targetSlot === null) {
    if (parentId === state.rootBranchId) {
      if (targetSignedLane === 0) {
        targetSlot = fromSlot > parentSlotIndex ? parentSlotIndex + 1 : parentSlotIndex - 1;
      } else if (targetPhysicalLane < 0) {
        targetSlot = -1;
      } else {
        targetSlot = vLanes.length;
      }
    } else {
      const parentSignedLane = parentPhysicalLane - state.rootLaneIndex;
      const isMirrored = parentSignedLane < 0;
      const movedHigherThanParent = targetPhysicalLane > parentPhysicalLane;

      if (targetPhysicalLane === parentPhysicalLane) {
        targetSlot = fromSlot > parentSlotIndex ? parentSlotIndex - 1 : parentSlotIndex + 1;
      } else {
        const wantAboveSlot = isMirrored ? !movedHigherThanParent : movedHigherThanParent;
        targetSlot = wantAboveSlot ? vLanes.length : -1;
      }
    }
  }

  if (targetSlot === fromSlot) return;

  vLanes[fromSlot] = vLanes[fromSlot]!.filter((c) => c !== movingCluster);

  let pushDirection: -1 | 1;
  const samePositiveSide = fromSlot > parentSlotIndex && targetSlot > parentSlotIndex;
  const sameNegativeSide = fromSlot < parentSlotIndex && targetSlot < parentSlotIndex;
  if (samePositiveSide && targetSlot > fromSlot) {
    pushDirection = -1;
  } else if (sameNegativeSide && targetSlot < fromSlot) {
    pushDirection = 1;
  } else {
    pushDirection = targetSlot > parentSlotIndex ? 1 : -1;
  }

  cascadeInsertCluster(vLanes, parentCluster, targetSlot, movingCluster, pushDirection);

  const cleaned = vLanes.filter((lane) => lane.length > 0);
  state.clusterLanes[parentId] = cleaned.map((lane) =>
    lane.map((item) => (item === parentCluster ? SELF_TOKEN : item.interval.branchId)),
  );

  recomputeLayout(state);
}

export function splitBranch(
  state: LaneState,
  nodeIds: Iterable<string>,
  options: SplitBranchOptions = {},
): GraphBranch | undefined {
  const selectedNodes = Array.from(nodeIds)
    .map((id) => state.nodesByHash[id])
    .filter((n): n is GraphNode => Boolean(n))
    .sort((a, b) => (a.commitIndex ?? 0) - (b.commitIndex ?? 0) || a.timestamp - b.timestamp);

  if (selectedNodes.length === 0) return undefined;

  const selectedSet = new Set(selectedNodes.map((n) => n.hash));
  const earliest = selectedNodes[0]!;
  const sourceBranchId = earliest.branch ?? state.rootBranchId;

  let parentBranchId: string | undefined;
  for (const pHash of earliest.parents) {
    if (!selectedSet.has(pHash)) {
      const pBranch = state.nodesByHash[pHash]?.branch;
      if (pBranch && state.branches[pBranch]) {
        parentBranchId = pBranch;
        break;
      }
    }
  }

  const sourceRemaining = Object.values(state.nodesByHash).some(
    (n) => n.branch === sourceBranchId && !selectedSet.has(n.hash),
  );
  if (!parentBranchId) {
    if (sourceRemaining) {
      parentBranchId = sourceBranchId;
    } else {
      parentBranchId = state.branches[sourceBranchId]?.parentBranchId ?? state.rootBranchId;
    }
  }

  const baseName = options.branchName ?? getNextBranchName(state);
  let newBranchId = options.branchId ?? baseName;
  while (state.branches[newBranchId]) {
    newBranchId = generateId("branch");
  }

  const newBranch: GraphBranch = {
    id: newBranchId,
    name: baseName,
    color: options.color ?? DEFAULT_BRANCH_COLOR,
    commits: selectedNodes.map((n) => n.hash),
    isOngoing: options.isOngoing ?? true,
    description: "",
    parentBranchId: parentBranchId === newBranchId ? state.rootBranchId : parentBranchId,
  };

  state.branches[newBranchId] = newBranch;
  state.branchOrder.push(newBranchId);

  for (const node of selectedNodes) {
    node.branch = newBranchId;
    delete node.manualLaneIndex;
  }

  removeEmptyBranches(state, new Set([newBranchId]));
  recomputeLayout(state);

  if (options.targetLane !== undefined) {
    moveBranchCluster(state, newBranchId, options.targetLane, 0);
  }

  return state.branches[newBranchId];
}

export function mergeBranches(
  state: LaneState,
  selectionIds: Iterable<string>,
  options: MergeBranchesOptions = {},
): { branch: GraphBranch; mergeNode: GraphNode } | undefined {
  const items = Array.from(selectionIds);
  if (items.length === 0) return undefined;

  const looksLikeNodes =
    options.byNodeIds === true ||
    (options.byNodeIds !== false && items.some((id) => Boolean(state.nodesByHash[id])));

  const branchTips = new Map<string, GraphNode>();

  if (looksLikeNodes) {
    for (const nodeId of items) {
      const node = state.nodesByHash[nodeId];
      if (!node?.branch || !state.branches[node.branch]) continue;
      const prev = branchTips.get(node.branch);
      if (!prev || (node.commitIndex ?? 0) >= (prev.commitIndex ?? 0)) {
        branchTips.set(node.branch, node);
      }
    }
  } else {
    for (const branchId of items) {
      if (!state.branches[branchId]) continue;
      const bNodes = getBranchNodes(state, branchId);
      const tip = bNodes[bNodes.length - 1];
      if (tip) branchTips.set(branchId, tip);
    }
  }

  if (branchTips.size < 2) {
    return undefined;
  }

  const orderedBranchIds = Array.from(branchTips.keys()).sort((a, b) => {
    if (a === state.rootBranchId) return -1;
    if (b === state.rootBranchId) return 1;
    const tipA = branchTips.get(a)!;
    const tipB = branchTips.get(b)!;
    return (tipA.commitIndex ?? 0) - (tipB.commitIndex ?? 0);
  });

  const primaryBranchId =
    options.targetBranchId && state.branches[options.targetBranchId]
      ? options.targetBranchId
      : orderedBranchIds[0]!;

  const tipNodes = orderedBranchIds.map((id) => branchTips.get(id)!);
  const maxTipStep = Math.max(...tipNodes.map((n) => n.commitIndex ?? 0));
  const maxTipTimestamp = Math.max(...tipNodes.map((n) => n.timestamp));

  let targetBranch: GraphBranch;
  if (options.targetBranchId && state.branches[options.targetBranchId]) {
    targetBranch = state.branches[options.targetBranchId]!;
  } else {
    const name = options.newBranchName ?? getNextBranchName(state, "merge-");
    let id = name;
    while (state.branches[id]) {
      id = generateId("branch");
    }
    targetBranch = {
      id,
      name,
      color: DEFAULT_BRANCH_COLOR,
      commits: [],
      isOngoing: true,
      description: `Merged ${orderedBranchIds.map((b) => state.branches[b]?.name ?? b).join(", ")}`,
      parentBranchId: primaryBranchId,
    };
    state.branches[id] = targetBranch;
    state.branchOrder.push(id);
  }

  if (!options.keepSourceBranchesOngoing) {
    for (const sourceId of orderedBranchIds) {
      if (sourceId !== targetBranch.id && state.branches[sourceId]) {
        state.branches[sourceId]!.isOngoing = false;
      }
    }
  }

  const parentHashes = [
    branchTips.get(primaryBranchId)?.hash,
    ...orderedBranchIds
      .filter((id) => id !== primaryBranchId)
      .map((id) => branchTips.get(id)?.hash),
  ].filter((h): h is string => Boolean(h));

  const branchNames = orderedBranchIds.map((id) => state.branches[id]?.name ?? id);
  const mergeNode = insertNode(state, {
    branchId: targetBranch.id,
    commitIndex: maxTipStep + 1,
    parents: parentHashes,
    title: options.title ?? `Merge ${branchNames.join(" + ")}`,
    author: options.author ?? "",
    timestamp: options.timestamp ?? Math.max(Math.floor(Date.now() / 1000), maxTipTimestamp + 1),
    message: `Merge ${branchNames.join(", ")}`,
  });

  return {
    branch: state.branches[targetBranch.id]!,
    mergeNode,
  };
}

export function resetFreeOverrides(state: LaneState, branchId?: string): void {
  for (const node of Object.values(state.nodesByHash)) {
    if (!branchId || node.branch === branchId) {
      delete node.manualLaneIndex;
    }
  }
  recomputeLayout(state);
}
