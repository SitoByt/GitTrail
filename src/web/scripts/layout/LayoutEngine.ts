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
  const occupiedColumns = new Set<number>();
  const occupiedRows = new Set<number>();
  const ordered = [...nodes.entries()].sort((a, b) => {
    if (a[1].commitIndex !== b[1].commitIndex) return a[1].commitIndex - b[1].commitIndex;
    return a[1].laneIndex - b[1].laneIndex;
  });

  for (const [id, node] of ordered) {
    if (config.orientation === "top-down") {
      let x = config.laneTop - node.laneIndex * config.laneSpacing;
      let y = config.laneTop + node.commitIndex * config.commitSpacing;
      if (config.mode === "staggered") x += node.laneIndex * 31;
      if (config.mode === "unique") {
        y += node.laneIndex * 85;
        while (occupiedColumns.has(x) && occupiedRows.has(y)) y += 85;
        occupiedColumns.add(x);
        occupiedRows.add(y);
      }
      positions.set(id, {
        x,
        y,
      });
      continue;
    }

    let x = config.commitLeft + node.commitIndex * config.commitSpacing;
    let y = config.laneTop - node.laneIndex * config.laneSpacing;
    if (config.mode === "staggered") x += node.laneIndex * 31;
    if (config.mode === "unique") {
      x += node.laneIndex * 85;
      while (occupiedColumns.has(x) && occupiedRows.has(y)) x += 85;
      occupiedColumns.add(x);
      occupiedRows.add(y);
    }
    positions.set(id, {
      x,
      y: config.laneTop - node.laneIndex * config.laneSpacing,
    });
  }

  return positions;
}
