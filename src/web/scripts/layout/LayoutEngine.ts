/**
 * Visual coordinate layout engine for GitTrail's interactive canvas.
 *
 * Supports three spacing modes across both "left-right" and "top-down" (90° clockwise) orientations:
 * - "unique": Strictly sequential steps following the ordered node list, using half of commitSpacing
 *   so single-commit steps remain compact.
 * - "standard" (UI: "Columns"): Places nodes according to their topological column index (`commitIndex`).
 *   Parallel commits on independent branches can share a column, while branch/merge lane changes
 *   always advance to a later column to preserve temporal variance.
 * - "staggered": Column-based placement with a subtle per-lane offset along the commit axis.
 *
 * NOTE / TODO (Future Node Spacing Management):
 * We still need to design a dedicated, unified system for managing custom node/commit spacing
 * (e.g. proportional time-delta spacing, per-column expansion, or interactive gap handles).
 * For now, empty rows/columns created during manual editing can be compacted on demand via
 * the "Utils -> Delete Empty Rows" action (`compactEmptySteps` in `LaneManager.ts`).
 */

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

/**
 * Returns the effective step spacing along the commit axis for the active layout mode.
 * "unique" mode uses half the column spacing so sequential commits stay compact.
 */
export function getEffectiveCommitSpacing(mode: LayoutMode, commitSpacing: number): number {
  return mode === "unique" ? commitSpacing * 0.5 : commitSpacing;
}

/**
 * Resolves 2D canvas coordinates for every node.
 * Note: For "unique" mode, callers pass `nodes` in exact `state.nodeHashes` order so
 * sequential step indices (`0, 1, 2, ...`) match the logical node list 1-to-1.
 */
export function resolveLayoutPositions(
  nodes: Map<string, LayoutNode>,
  config: LayoutConfig,
): Map<string, LayoutPosition> {
  const positions = new Map<string, LayoutPosition>();
  const entries = config.mode === "unique"
    ? [...nodes.entries()]
    : [...nodes.entries()].sort((a, b) => {
        if (a[1].commitIndex !== b[1].commitIndex) return a[1].commitIndex - b[1].commitIndex;
        return a[1].laneIndex - b[1].laneIndex;
      });

  const stepSpacing = getEffectiveCommitSpacing(config.mode, config.commitSpacing);

  entries.forEach(([id, node], seqIndex) => {
    const step = config.mode === "unique" ? seqIndex : node.commitIndex;
    const stagger = config.mode === "staggered" ? node.laneIndex * 31 : 0;

    if (config.orientation === "top-down") {
      // 90° clockwise rotation from left-right: positive lanes sit to the RIGHT (+x).
      const x = config.laneTop + node.laneIndex * config.laneSpacing;
      const y = config.commitLeft + step * stepSpacing + stagger;
      positions.set(id, { x, y });
      return;
    }

    const x = config.commitLeft + step * stepSpacing + stagger;
    const y = config.laneTop - node.laneIndex * config.laneSpacing;
    positions.set(id, { x, y });
  });

  return positions;
}
