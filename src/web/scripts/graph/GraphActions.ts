export interface GraphNode {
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

export interface GraphBranch {
  name: string;
  description: string;
  isOngoing: boolean;
  color?: string;
}

export interface GraphState {
  nodes: Map<string, GraphNode>;
  branches: Map<string, GraphBranch>;
  lanes: Set<number>;
  edgePairs: Set<string>;
}

export function createGraphNode(
  state: GraphState,
  id: string,
  laneIndex: number,
  commitIndex: number,
  branch: string,
): GraphNode {
  const node: GraphNode = {
    laneIndex,
    commitIndex,
    branch,
    title: id,
    hash: id,
    author: "",
    timestamp: Math.floor(Date.now() / 1000),
    message: "",
    description: "",
    color: "#17191c",
    parents: [],
    connectionType: "commit",
  };
  state.nodes.set(id, node);
  state.lanes.add(laneIndex);
  if (!state.branches.has(branch)) {
    state.branches.set(branch, { name: branch, description: "", isOngoing: true });
  }
  return node;
}

export function deleteGraphNodes(state: GraphState, ids: Iterable<string>): void {
  for (const id of ids) {
    state.nodes.delete(id);
    for (const pair of [...state.edgePairs]) {
      if (pair.includes(id)) state.edgePairs.delete(pair);
    }
  }
  removeEmptyBranchesAndLanes(state);
}

export function splitGraphNodes(
  state: GraphState,
  ids: Iterable<string>,
  branchName: string,
): void {
  if (!state.branches.has(branchName)) {
    state.branches.set(branchName, { name: branchName, description: "", isOngoing: true });
  }
  for (const id of ids) {
    const node = state.nodes.get(id);
    if (node) node.branch = branchName;
  }
}

export function mergeGraphNodes(state: GraphState, ids: Iterable<string>): void {
  const selected = [...ids];
  if (!selected.length) return;
  const branchOrder = [...state.nodes.entries()]
    .sort((a, b) => a[1].commitIndex - b[1].commitIndex)
    .map(([, node]) => node.branch);
  const selectedBranches = new Set(selected.map((id) => state.nodes.get(id)?.branch).filter(Boolean));
  const target = branchOrder.find((branch) => selectedBranches.has(branch));
  if (!target) return;
  for (const id of selected) {
    const node = state.nodes.get(id);
    if (node) node.branch = target;
  }
}

export function connectGraphNodes(
  state: GraphState,
  sourceId: string,
  targetId: string,
): void {
  const source = state.nodes.get(sourceId);
  const target = state.nodes.get(targetId);
  if (!source || !target) return;
  if (source.commitIndex <= target.commitIndex) {
    state.edgePairs.add(`${sourceId}->${targetId}`);
  } else {
    state.edgePairs.add(`${targetId}->${sourceId}`);
  }
}

export function moveGraphNodes(
  state: GraphState,
  ids: Iterable<string>,
  laneOffset: number,
  commitOffset: number,
): void {
  for (const id of ids) {
    const node = state.nodes.get(id);
    if (!node) continue;
    node.laneIndex += laneOffset;
    node.commitIndex = Math.max(0, node.commitIndex + commitOffset);
  }
  normalizeLanes(state);
}

export function normalizeLanes(state: GraphState): void {
  const mainNodes = [...state.nodes.values()].filter((node) => node.branch === "main");
  if (mainNodes.length) {
    const mainLane = [...mainNodes]
      .sort((a, b) => a.commitIndex - b.commitIndex)[0].laneIndex;
    if (mainLane !== 0) {
      for (const node of state.nodes.values()) node.laneIndex -= mainLane;
    }
  }

  const used = new Set([...state.nodes.values()].map((node) => node.laneIndex));
  used.add(0);
  const positive = [...used].filter((lane) => lane > 0).sort((a, b) => a - b);
  const positiveMap = new Map(positive.map((lane, index) => [lane, index + 1]));
  const negative = [...used].filter((lane) => lane < 0).sort((a, b) => b - a);
  const negativeMap = new Map(negative.map((lane, index) => [lane, -(index + 1)]));
  for (const node of state.nodes.values()) {
    if (node.laneIndex > 0) node.laneIndex = positiveMap.get(node.laneIndex) ?? 0;
    else if (node.laneIndex < 0) node.laneIndex = negativeMap.get(node.laneIndex) ?? 0;
  }
  state.lanes = new Set([...state.nodes.values()].map((node) => node.laneIndex));
  state.lanes.add(0);
  removeEmptyBranchesAndLanes(state);
}

export function removeEmptyBranchesAndLanes(state: GraphState): void {
  const populatedBranches = new Set([...state.nodes.values()].map((node) => node.branch));
  for (const branchId of state.branches.keys()) {
    if (branchId !== "main" && !populatedBranches.has(branchId)) {
      state.branches.delete(branchId);
    }
  }
  const usedLanes = new Set([...state.nodes.values()].map((node) => node.laneIndex));
  usedLanes.add(0);
  state.lanes = usedLanes;
}
