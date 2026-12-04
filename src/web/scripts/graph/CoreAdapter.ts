/**
 * Extensible adapter converting GitTrail core calculation objects
 * (CommitNode, Branch, Track, TrackConfig) into display-ready LaneState objects,
 * enriching missing display fields with configurable defaults.
 */

import {
  createLaneStateFromJsonData,
  createLaneStateFromTrack,
  type Connection,
  type GraphBranch,
  type GraphNode,
  type GraphTrack,
  type LaneState,
} from "./LaneManager.js";

export interface CoreCommitNode {
  hash: string;
  author: string;
  timestamp: number;
  message: string;
  branch?: string;
  parents: string[];
  connections: Connection[];
  color: string;
}

export interface CoreBranch {
  id: string;
  name: string;
  color: string;
  commits: string[];
  isOngoing: boolean;
}

export interface CoreTrack {
  lanes: CoreBranch[][];
  nodeHashes: string[];
  nodesByHash: Record<string, CoreCommitNode>;
}

export interface CoreGitInfo {
  projectName: string;
  projectUrl: string;
  projectDescription: string;
}

export interface CoreTrackConfig {
  gitInfo?: CoreGitInfo;
  track: CoreTrack;
  styleConfig?: unknown;
  layoutConfig?: unknown;
}

export interface CoreDisplayConfig {
  defaultNodeColor: string;
  defaultBranchColor: string;
  defaultAuthor: string;
  defaultNodeDescription: string;
  defaultBranchDescription: string;
  formatNodeTitle?: (coreNode: CoreCommitNode, index: number) => string;
  enrichNode?: (node: GraphNode, coreNode: CoreCommitNode, index: number) => GraphNode;
  enrichBranch?: (branch: GraphBranch, coreBranch: CoreBranch, index: number) => GraphBranch;
}

export function getDefaultCoreDisplayConfig(): CoreDisplayConfig {
  return {
    defaultNodeColor: "#17191c",
    defaultBranchColor: "#718da8",
    defaultAuthor: "Unknown",
    defaultNodeDescription: "",
    defaultBranchDescription: "",
    formatNodeTitle: (coreNode) => {
      const firstLine = coreNode.message?.split("\n")[0]?.trim();
      return firstLine || coreNode.hash.slice(0, 7);
    },
  };
}

function mergeDisplayConfig(overrides?: Partial<CoreDisplayConfig>): CoreDisplayConfig {
  return {
    ...getDefaultCoreDisplayConfig(),
    ...overrides,
  };
}

/**
 * Parses a single core CommitNode into a display GraphNode with extensible defaults.
 */
export function parseCoreNode(
  coreNode: CoreCommitNode,
  index: number,
  config?: Partial<CoreDisplayConfig>,
): GraphNode {
  const cfg = mergeDisplayConfig(config);
  const title = cfg.formatNodeTitle
    ? cfg.formatNodeTitle(coreNode, index)
    : coreNode.message?.split("\n")[0]?.trim() || coreNode.hash.slice(0, 7);

  const color =
    coreNode.color && coreNode.color.toLowerCase() !== "#000000"
      ? coreNode.color
      : cfg.defaultNodeColor;

  const node: GraphNode = {
    hash: coreNode.hash,
    author: coreNode.author || cfg.defaultAuthor,
    timestamp: coreNode.timestamp,
    message: coreNode.message ?? "",
    title,
    description: cfg.defaultNodeDescription,
    parents: Array.isArray(coreNode.parents) ? [...coreNode.parents] : [],
    connections: Array.isArray(coreNode.connections)
      ? coreNode.connections.map((c) => ({ ...c }))
      : [],
    commitIndex: index,
    color,
    ...(coreNode.branch !== undefined ? { branch: coreNode.branch } : {}),
  };

  return cfg.enrichNode ? cfg.enrichNode(node, coreNode, index) : node;
}

/**
 * Parses a single core Branch into a display GraphBranch with extensible defaults.
 */
export function parseCoreBranch(
  coreBranch: CoreBranch,
  index: number,
  config?: Partial<CoreDisplayConfig>,
): GraphBranch {
  const cfg = mergeDisplayConfig(config);
  const color =
    coreBranch.color && coreBranch.color.toLowerCase() !== "#000000"
      ? coreBranch.color
      : cfg.defaultBranchColor;

  const branch: GraphBranch = {
    id: coreBranch.id,
    name: coreBranch.name || coreBranch.id,
    color,
    commits: Array.isArray(coreBranch.commits) ? [...coreBranch.commits] : [],
    isOngoing: Boolean(coreBranch.isOngoing),
    description: cfg.defaultBranchDescription,
  };

  return cfg.enrichBranch ? cfg.enrichBranch(branch, coreBranch, index) : branch;
}

/**
 * Parses a core Track (from constructTrack or TrackConfig.track) into a display LaneState.
 */
export function parseCoreTrack(
  coreTrack: CoreTrack,
  config?: Partial<CoreDisplayConfig>,
): LaneState {
  const cfg = mergeDisplayConfig(config);

  let branchIndex = 0;
  const parsedLanes: GraphBranch[][] = coreTrack.lanes.map((lane) =>
    lane.map((branch) => parseCoreBranch(branch, branchIndex++, cfg)),
  );

  const parsedNodesByHash: Record<string, GraphNode> = {};
  coreTrack.nodeHashes.forEach((hash, idx) => {
    const raw = coreTrack.nodesByHash[hash];
    if (!raw) return;
    parsedNodesByHash[hash] = parseCoreNode(raw, idx, cfg);
  });

  const displayTrack: GraphTrack = {
    lanes: parsedLanes,
    nodeHashes: [...coreTrack.nodeHashes],
    nodesByHash: parsedNodesByHash,
  };

  return createLaneStateFromTrack(displayTrack);
}

/**
 * Parses an uploaded JSON payload (core TrackConfig, core Track, core CommitNode[],
 * or exported playground JSON) through the extensible core adapter.
 */
export function parseHistoryPayload(
  payload: unknown,
  config?: Partial<CoreDisplayConfig>,
): LaneState {
  if (typeof payload === "object" && payload !== null && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    if (record.track && typeof record.track === "object") {
      return parseCoreTrack(record.track as CoreTrack, config);
    }
    if (Array.isArray(record.lanes) && Array.isArray(record.nodeHashes) && record.nodesByHash) {
      return parseCoreTrack(payload as CoreTrack, config);
    }
  }
  return createLaneStateFromJsonData(payload);
}

async function readApiResponse<T>(response: Response, fallbackError: string): Promise<T> {
  const text = await response.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    if (response.status === 404) {
      throw new Error(
        "Repository loader API is not available on this server. Please restart the app with 'npm run web'.",
      );
    }
    throw new Error(text.trim() || fallbackError);
  }
  if (!response.ok) {
    const errMsg = typeof parsed?.error === "string" ? parsed.error : fallbackError;
    throw new Error(errMsg);
  }
  return (parsed ?? {}) as T;
}

/**
 * Opens the native OS folder picker dialog via the local server API.
 */
export async function pickLocalRepositoryFolder(): Promise<string | null> {
  const response = await fetch("/api/pick-folder", { method: "POST" });
  const data = await readApiResponse<{ repoPath?: string; cancelled?: boolean }>(
    response,
    "Failed to open folder picker.",
  );
  if (data.cancelled || !data.repoPath) return null;
  return data.repoPath;
}

/**
 * Fetches a local repository's core Track via the local server API and parses it.
 */
export async function loadLocalRepositoryHistory(
  repoPath: string,
  config?: Partial<CoreDisplayConfig>,
): Promise<{ state: LaneState; gitInfo?: CoreGitInfo }> {
  const response = await fetch("/api/load/local", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ repoPath }),
  });
  const data = await readApiResponse<{ track?: CoreTrack; gitInfo?: CoreGitInfo }>(
    response,
    "Failed to load local Git repository.",
  );
  if (!data.track) {
    throw new Error("No track data was returned for the local repository.");
  }
  return {
    state: parseCoreTrack(data.track, config),
    ...(data.gitInfo ? { gitInfo: data.gitInfo } : {}),
  };
}

/**
 * Fetches an online repository's core Track via the local server API and parses it.
 */
export async function loadRemoteRepositoryHistory(
  url: string,
  config?: Partial<CoreDisplayConfig>,
): Promise<{ state: LaneState; gitInfo?: CoreGitInfo }> {
  const response = await fetch("/api/load/remote", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  const data = await readApiResponse<{ track?: CoreTrack; gitInfo?: CoreGitInfo }>(
    response,
    "Failed to load online Git repository.",
  );
  if (!data.track) {
    throw new Error("No track data was returned for the online repository.");
  }
  return {
    state: parseCoreTrack(data.track, config),
    ...(data.gitInfo ? { gitInfo: data.gitInfo } : {}),
  };
}
