export type LayoutMode = "standard" | "staggered" | "unique";
export type LayoutOrientation = "top-down" | "left-right";

export interface LayoutNode {
  laneIndex: number;
  commitIndex: number;
}

export interface LayoutConfig {
  mode: LayoutMode;
  orientation: LayoutOrientation;
  commitLeft: number;
  commitSpacing: number;
  laneTop: number;
  laneSpacing: number;
}

export interface LayoutPosition {
  x: number;
  y: number;
}

export function resolveLayoutPositions(
  nodes: Map<string, LayoutNode>,
  config: LayoutConfig,
): Map<string, LayoutPosition> {
  const positions = new Map<string, LayoutPosition>();
  const ordered = [...nodes.entries()].sort((a, b) => {
    if (a[1].commitIndex !== b[1].commitIndex) return a[1].commitIndex - b[1].commitIndex;
    return a[1].laneIndex - b[1].laneIndex;
  });

  ordered.forEach(([id, node], seqIndex) => {
    const step = config.mode === "unique" ? seqIndex : node.commitIndex;
    const stagger = config.mode === "staggered" ? node.laneIndex * 31 : 0;

    if (config.orientation === "top-down") {
      // 90° clockwise rotation from left-right: positive lanes sit to the RIGHT (+x).
      const x = config.laneTop + node.laneIndex * config.laneSpacing;
      const y = config.commitLeft + step * config.commitSpacing + stagger;
      positions.set(id, { x, y });
      return;
    }

    const x = config.commitLeft + step * config.commitSpacing + stagger;
    const y = config.laneTop - node.laneIndex * config.laneSpacing;
    positions.set(id, { x, y });
  });

  return positions;
}
