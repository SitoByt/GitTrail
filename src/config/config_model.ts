import type { Track } from "../core/model/history.js";

export type LineColorType = "branch_indexed";
export type NodeColorType = "commit_typed" | "branch_based";

export interface LineColorPalette {
    name: string;
    type: LineColorType;
    colors: string[];
}

export interface LineStyleConfig {
    colorPalette: LineColorPalette;
}

export interface NodeColorPalette {
    name: string;
    type: NodeColorType;
    colors: Record<string, string>;
}

export interface NodeStyleConfig {
    colorPalette: NodeColorPalette;
}

export interface StyleConfig {
    lineConfig: LineStyleConfig;
    nodeConfig: NodeStyleConfig;
}

export type NodeDisplayType = "circle" | "double_circle";
export type LaneChangeType = "linear" | "curved";
export type ContinuationType = "blunt" | "fade" | "dashed" | "arrow";

export interface MarginsConfig {
    sideMargin: number;
    laneMargin: number;
    commitMargin: number;
}

export interface NodesLayoutConfig {
    toggled: boolean;
    displayType: NodeDisplayType;
    nodeRadius: number;
}

export interface LaneChangeConfig {
    type: LaneChangeType;
    margin: number;
}

export interface BranchLayoutConfig {
    strokeWidth: number;
    decrementPerBranch: number;
    maxDecrement: number;
    continuationType: ContinuationType;
}

export interface ConnectionConfig {
    laneChange: LaneChangeConfig;
    branch: BranchLayoutConfig;
}

export interface LayoutConfig {
    orientation: "horizontal" | "vertical";
    margins: MarginsConfig;
    nodes: NodesLayoutConfig;
    connections: ConnectionConfig;
}

export interface GitConfig {
    projectName: string;
    projectUrl: string;
    projectDescription: string;
}

export interface TrackConfig {
    gitInfo: GitConfig;
    styleConfig: StyleConfig;
    layoutConfig: LayoutConfig;
    track: Track;
}

export function getDefaultStyleConfig(): StyleConfig {
    return {
        lineConfig: {
            colorPalette: {
                name: "default-line",
                type: "branch_indexed",
                colors: ["#000000"]
            }
        },
        nodeConfig: {
            colorPalette: {
                name: "default-node",
                type: "branch_based",
                colors: {
                    commit: "#000000",
                    branch: "#000000",
                    merge: "#000000"
                }
            }
        }
    };
}

export function getDefaultLayoutConfig(): LayoutConfig {
    return {
        orientation: "horizontal",
        margins: {
            sideMargin: 30,
            laneMargin: 50,
            commitMargin: 20
        },
        nodes: {
            toggled: true,
            displayType: "double_circle",
            nodeRadius: 10
        },
        connections: {
            laneChange: {
                type: "linear",
                margin: 10
            },
            branch: {
                strokeWidth: 5,
                decrementPerBranch: 1,
                maxDecrement: 2,
                continuationType: "fade"
            }
        }
    };
}
