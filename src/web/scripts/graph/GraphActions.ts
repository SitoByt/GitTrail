import {
  cloneLaneState,
  compactCommitSteps,
  compactEmptySteps,
  connectNodes,
  createBranch,
  createEmptyLaneState,
  createLaneStateFromJsonData,
  createLaneStateFromNodes,
  createLaneStateFromTrack,
  deleteBranches,
  deleteNodes,
  deserializeLaneState,
  disconnectNodes,
  editBranch,
  editNode,
  findOngoingBranchOnLane,
  getBranchDepth,
  getBranchLaneIndex,
  getBranchNodes,
  getClusterBranchIds,
  getDisplayLanes,
  getNextBranchName,
  getNextNodeId,
  getNodeLaneIndex,
  getSignedLanes,
  insertNode,
  mergeBranches,
  moveBranchCluster,
  moveNodes,
  moveNodesToSequenceIndex,
  recomputeLayout,
  resetFreeOverrides,
  serializeLaneState,
  splitBranch,
  toTrack,
  type BranchInput,
  type Connection,
  type ConnectionType,
  type CreateBranchOptions,
  type DateOrderedNodeInput,
  type DisplayLanes,
  type EditBranchPatch,
  type EditNodePatch,
  type GraphBranch,
  type GraphNode,
  type GraphTrack,
  type InsertBetweenLanes,
  type InsertNodeOptions,
  type LaneState,
  type MergeBranchesOptions,
  type MoveBranchOptions,
  type MoveMode,
  type SplitBranchOptions,
} from "./LaneManager.js";

export {
  cloneLaneState,
  compactCommitSteps,
  compactEmptySteps,
  connectNodes,
  createBranch,
  createEmptyLaneState,
  createLaneStateFromJsonData,
  createLaneStateFromNodes,
  createLaneStateFromTrack,
  deleteBranches,
  deleteNodes,
  deserializeLaneState,
  disconnectNodes,
  editBranch,
  editNode,
  findOngoingBranchOnLane,
  getBranchDepth,
  getBranchLaneIndex,
  getBranchNodes,
  getClusterBranchIds,
  getDisplayLanes,
  getNextBranchName,
  getNextNodeId,
  getNodeLaneIndex,
  getSignedLanes,
  insertNode,
  mergeBranches,
  moveBranchCluster,
  moveNodes,
  moveNodesToSequenceIndex,
  recomputeLayout,
  resetFreeOverrides,
  serializeLaneState,
  splitBranch,
  toTrack,
};

export type {
  BranchInput,
  Connection,
  ConnectionType,
  CreateBranchOptions,
  DateOrderedNodeInput,
  DisplayLanes,
  EditBranchPatch,
  EditNodePatch,
  GraphBranch,
  GraphNode,
  GraphTrack,
  InsertBetweenLanes,
  InsertNodeOptions,
  LaneState,
  MergeBranchesOptions,
  MoveBranchOptions,
  MoveMode,
  SplitBranchOptions,
};

export interface RenderEdge {
  source: string;
  target: string;
  branchId: string;
  type: ConnectionType;
}

/**
 * Builds the default starter playground graph using LaneManager.
 */
export function createDefaultPlaygroundState(): LaneState {
  const baseTime = Math.floor(Date.now() / 1000) - 3600;
  return createLaneStateFromNodes(
    [
      {
        hash: "node-1",
        title: "Node 01",
        timestamp: baseTime,
        branch: "main",
        parents: [],
        commitIndex: 0,
      },
      {
        hash: "node-2",
        title: "Node 02",
        timestamp: baseTime + 60,
        branch: "main",
        parents: ["node-1"],
        commitIndex: 1,
      },
      {
        hash: "node-3",
        title: "Node 03",
        timestamp: baseTime + 120,
        branch: "feature-ui",
        parents: ["node-2"],
        commitIndex: 2,
      },
      {
        hash: "node-4",
        title: "Node 04",
        timestamp: baseTime + 180,
        branch: "feature-ui",
        parents: ["node-3"],
        commitIndex: 3,
      },
      {
        hash: "node-5",
        title: "Node 05",
        timestamp: baseTime + 240,
        branch: "main",
        parents: ["node-2"],
        commitIndex: 2,
      },
    ],
    [
      { id: "main", name: "main", description: "Primary branch", isOngoing: true },
      { id: "feature-ui", name: "feature/ui", description: "Interface work", isOngoing: false },
    ],
  );
}

/**
 * Collects unique drawable edges:
 * - sequential commits along the same branch
 * - explicit parent links & edgePairs
 */
export function collectRenderEdges(state: LaneState): RenderEdge[] {
  const seen = new Set<string>();
  const edges: RenderEdge[] = [];

  const pickCrossBranchId = (sourceBranch: string | undefined, targetBranch: string | undefined): string => {
    const src = sourceBranch ?? state.rootBranchId;
    const dst = targetBranch ?? state.rootBranchId;
    if (src === dst) return src;
    // Follow the deeper/thinner branch: branching out uses child, merging back uses source.
    return getBranchDepth(state, src) >= getBranchDepth(state, dst) ? src : dst;
  };

  const pushEdge = (source: string, target: string, type: ConnectionType): void => {
    const key = `${source}->${target}`;
    if (seen.has(key)) return;
    const sourceNode = state.nodesByHash[source];
    const targetNode = state.nodesByHash[target];
    if (!sourceNode || !targetNode) return;
    seen.add(key);
    edges.push({
      source,
      target,
      branchId: pickCrossBranchId(sourceNode.branch, targetNode.branch),
      type,
    });
  };

  for (const branchId of state.branchOrder) {
    const bNodes = getBranchNodes(state, branchId);
    for (let i = 0; i < bNodes.length - 1; i += 1) {
      pushEdge(bNodes[i]!.hash, bNodes[i + 1]!.hash, "commit");
    }
  }

  for (const hash of state.nodeHashes) {
    const node = state.nodesByHash[hash];
    if (!node) continue;
    node.parents.forEach((parentHash, idx) => {
      const parentNode = state.nodesByHash[parentHash];
      if (!parentNode) return;
      const type: ConnectionType =
        idx > 0 ? "merge" : parentNode.branch !== node.branch ? "branch" : "commit";
      pushEdge(parentHash, hash, type);
    });
  }

  for (const pair of state.edgePairs) {
    const [source, target] = pair.split("->");
    if (!source || !target) continue;
    const sourceNode = state.nodesByHash[source];
    const targetNode = state.nodesByHash[target];
    if (!sourceNode || !targetNode) continue;
    const type: ConnectionType = sourceNode.branch !== targetNode.branch ? "branch" : "commit";
    pushEdge(source, target, type);
  }

  return edges;
}

export interface BranchMergeMilestone {
  nodeHash: string;
  timestamp: number;
  kind: "branch" | "merge";
}

/**
 * Collects the specific milestone nodes to highlight in the Dates Sidebar:
 * - For a branch-off (`source -> target` where `target` is the first commit on its branch):
 *   records `source` (the node on the parent branch FROM which we branched).
 * - For a merge (`source -> target` where `target` is an existing branch receiving a cross-branch link):
 *   records `target` (the node on the target branch TO which we merged).
 */
export function collectBranchMergeMilestones(state: LaneState): BranchMergeMilestone[] {
  const firstCommitOfBranch = new Map<string, string>();
  for (const branchId of state.branchOrder) {
    const bNodes = getBranchNodes(state, branchId);
    if (bNodes[0]) {
      firstCommitOfBranch.set(branchId, bNodes[0].hash);
    }
  }

  const byNodeHash = new Map<string, BranchMergeMilestone>();
  const edges = collectRenderEdges(state);

  for (const edge of edges) {
    const sourceNode = state.nodesByHash[edge.source];
    const targetNode = state.nodesByHash[edge.target];
    if (!sourceNode || !targetNode) continue;
    if (sourceNode.branch === targetNode.branch) continue;

    const targetBranch = targetNode.branch ?? state.rootBranchId;
    const isBranchStart =
      targetNode.parents.length <= 1 &&
      edge.type !== "merge" &&
      firstCommitOfBranch.get(targetBranch) === targetNode.hash;

    if (isBranchStart) {
      if (!byNodeHash.has(sourceNode.hash)) {
        byNodeHash.set(sourceNode.hash, {
          nodeHash: sourceNode.hash,
          timestamp: sourceNode.timestamp,
          kind: "branch",
        });
      }
    } else {
      byNodeHash.set(targetNode.hash, {
        nodeHash: targetNode.hash,
        timestamp: targetNode.timestamp,
        kind: "merge",
      });
    }
  }

  return Array.from(byNodeHash.values());
}
