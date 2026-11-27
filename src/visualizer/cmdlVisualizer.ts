import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Branch, Track } from "../core/model/history.js";

export function displayViaTxt(
    track: Track,
    outputPath = "output/git_graph.txt"
): void {
    if (track.lanes.length === 0 || track.nodeHashes.length === 0) {
        return;
    }

    const branchToLane = new Map<string, number>();
    track.lanes.forEach((lane, laneIndex) => {
        lane.forEach(branch => branchToLane.set(branch.id, laneIndex));
    });

    const hashToColumn = new Map(
        track.nodeHashes.map((hash, index) => [hash, index])
    );
    const branchBounds = new Map<string, [number, number]>();

    track.lanes.flat().forEach(branch => {
        const columns = track.nodeHashes
            .filter(hash => track.nodesByHash[hash]?.branch === branch.id)
            .map(hash => hashToColumn.get(hash))
            .filter((column): column is number => column !== undefined);
        if (columns.length > 0) {
            branchBounds.set(branch.id, [
                Math.min(...columns),
                Math.max(...columns)
            ]);
        }
    });

    const grid = Array.from(
        { length: track.lanes.length },
        () => Array(track.nodeHashes.length).fill(" ")
    );

    track.nodeHashes.forEach((hash, column) => {
        const node = track.nodesByHash[hash];
        if (!node?.branch) {
            return;
        }
        const activeLane = branchToLane.get(node.branch);
        if (activeLane === undefined) {
            return;
        }

        const activeBounds = branchBounds.get(node.branch);
        const slashLanes = new Map<number, string>();
        node.parents.forEach((parentHash, parentIndex) => {
            const parentNode = track.nodesByHash[parentHash];
            if (!parentNode?.branch) {
                return;
            }
            const parentLane = branchToLane.get(parentNode.branch);
            if (
                parentLane === undefined ||
                parentLane === activeLane
            ) {
                return;
            }

            const step = activeLane > parentLane ? 1 : -1;
            const character = step === 1 ? "/" : "\\";
            if (column === activeBounds?.[0] && parentIndex === 0) {
                for (
                    let lane = parentLane + step;
                    lane !== activeLane + step;
                    lane += step
                ) {
                    slashLanes.set(lane, character);
                }
            } else if (parentIndex > 0) {
                for (
                    let lane = parentLane;
                    lane !== activeLane;
                    lane += step
                ) {
                    slashLanes.set(lane, character);
                }
            }
        });

        for (let laneIndex = 0; laneIndex < track.lanes.length; laneIndex++) {
            const slash = slashLanes.get(laneIndex);
            if (slash) {
                grid[laneIndex]![column] = slash;
                continue;
            }
            const branchIsAlive = track.lanes[laneIndex]!.some(
                branch => {
                    const bounds = branchBounds.get(branch.id);
                    return bounds !== undefined &&
                        bounds[0] <= column &&
                        column <= bounds[1];
                }
            );
            grid[laneIndex]![column] = branchIsAlive ? "-" : " ";
        }
    });

    const firstNode = track.nodesByHash[track.nodeHashes[0]!];
    const mainLane = firstNode?.branch
        ? branchToLane.get(firstNode.branch) ?? 0
        : 0;
    const lines = [
        `--- GitTrail Horizontal Graph (${track.lanes.length} Lanes, ${track.nodeHashes.length} Commits) ---`
    ];
    for (let lane = track.lanes.length - 1; lane >= 0; lane--) {
        lines.push(`${String(lane - mainLane).padStart(2, " ")} | ${grid[lane]!.join("")}`);
    }

    const resolvedPath = resolve(outputPath);
    mkdirSync(dirname(resolvedPath), { recursive: true });
    writeFileSync(resolvedPath, `${lines.join("\n")}\n`, "utf8");
}

export function getBranchLane(
    lanes: Branch[][],
    branchId: string
): number | undefined {
    return lanes.findIndex(lane =>
        lane.some(branch => branch.id === branchId)
    );
}
