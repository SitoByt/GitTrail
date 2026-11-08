/**
 * Calculates the layout of the git history for our track
 */

import type { Commit } from "./fetch.js";
import {
    createConnections,
    type Branch,
    type CommitNode,
    type Track
} from "../model/history.js";


/**
 * Track & branch construction
 */



// Calculates the branches from the commits in the Git history 
// TODO?: Maybe improve the algorithm based on the refs defined (main, dev,...)
// TODO: Could the Parent be ambiguous? -> revise(!)
// TODO: Instead of using "Main" as the parent branch for all branches (even ones without reference) 
//       we could create a "super-branch: '?'" that demonstrates that there are distinct Histories that can't be properly connected. 
//       this would stop confusion when the git-history is incomplete. The super-branch would depict a new branch for every node without a proper parent.
function getBranches(commits: Commit[]): Branch[] {
    const commitsByHash: Record<string, Commit> = {};
    commits.forEach(c => commitsByHash[c.hash] = c);

    const assignedHashes = new Set<string>();
    const branches: Branch[] = [];
    const commitRefs: Record<string, string> = {};

    commits.forEach(c =>{
        const refs = (c.refs || [])
            .map(r => r.startsWith("origin/") ? r.split("/").slice(1).join("/") : r)
            .filter(r => !r.startsWith("tag:") && !r.startsWith("HEAD") && !r.startsWith("origin/HEAD"))
        if(refs.length > 0) {
            refs.sort();
            commitRefs[c.hash] = refs[0]!;
        }
    });

    const isParent = new Set<string>();
    commits.forEach(c => {
        if (c.parents.length > 0) isParent.add(c.parents[0]!);
    })    

    const activeTips = new Set(Object.keys(commitRefs));
    commits.forEach(c => {
        if(!isParent.has(c.hash)) activeTips.add(c.hash);
    });

    let count = 0
    while(assignedHashes.size < commits.length) {
        let availableTips = Array.from(activeTips)
                                .filter(t => !assignedHashes.has(t));
        
        if(availableTips.length === 0) {
            for (const c of commits) {
                if (!assignedHashes.has(c.hash)) {
                    availableTips.push(c.hash);
                    break; // Jetzt funktioniert das Break!
                }
            }
        }

        const paths = availableTips.map(tip => {
            let curr: string | null = tip;
            const path: string[] = [];
            let currentCommit = curr ? commitsByHash[curr] : undefined;
            while (curr && !assignedHashes.has(curr) && currentCommit) {
                path.push(curr);
                const parents = currentCommit.parents;
                curr = parents && parents.length > 0 ? parents[0]! : null;
                currentCommit = curr ? commitsByHash[curr] : undefined;
            }
            
            if (path.length > 0) {
                const name = commitRefs[tip] || "";
                return { path, tip, hasRef: name ? 1 : 0, name };
            }
            return null;
        }).filter(p => p !== null) as { path: string[]; tip: string; hasRef: number; name: string }[];

        if (paths.length === 0) break;

        paths.sort((a, b) => {
            if (a.hasRef !== b.hasRef) return b.hasRef - a.hasRef; // Prio 1
            if (a.path.length !== b.path.length) return b.path.length - a.path.length; // Prio 2
            return b.name.localeCompare(a.name); // Prio 3 (Tie-Break)
        });

        const best = paths[0]!;
        best.path.forEach(h => assignedHashes.add(h));

        if (!best.name) {
            count++;
            best.name = `branch-${count}`;
        }

        branches.push({
            id: crypto.randomUUID(),
            name: best.name,
            commits: best.path.reverse(),
            color: "#000000",
            isOngoing: !!best.hasRef
        });
    }

    return branches;

}

function constructLanes(hashToNode: Record<string, CommitNode>, branches: Branch[]): Branch[][] {
    const intervals = computeIntervals(hashToNode, branches);
    if(intervals.length === 0) {
        return [];
    }

    const idToBranch: Record<string, Branch> = {};
    branches.forEach(branch => idToBranch[branch.id] = branch);

    const rootCluster = new Cluster(intervals[0]!, intervals);
    const idLanes = rootCluster.getLanes();

    return idLanes.map(lane =>
        lane.map(id => idToBranch[id]!)
    );
}

export function constructTrack(commits: Commit[]): Track {
    if (commits.length === 0) {
        return {
            lanes: [],
            nodeHashes: [],
            nodesByHash: {}
        };
    }

    const branches = getBranches(commits);
    const hashToBranchId: Record<string, string> = {};
    branches.forEach(branch => {
        branch.commits.forEach(hash => {
            hashToBranchId[hash] = branch.id;
        });
    });

    const nodesByHash: Record<string, CommitNode> = {};
    const nodeHashes: string[] = [];

    [...commits].reverse().forEach(commit => {
        const branchId = hashToBranchId[commit.hash];
        const node: CommitNode = {
            hash: commit.hash,
            author: commit.author,
            timestamp: commit.timestamp,
            message: commit.message,
            parents: commit.parents,
            connections: [],
            color: "#000000",
            ...(branchId !== undefined ? { branch: branchId } : {})
        };
        nodesByHash[commit.hash] = node;
        nodeHashes.push(commit.hash);
    });

    nodeHashes.forEach(hash => {
        const node = nodesByHash[hash];
        if (node) {
            createConnections(node, nodesByHash);
        }
    });

    return {
        lanes: constructLanes(nodesByHash, branches),
        nodeHashes,
        nodesByHash
    };
}



/**
 * 
 */

/**
 * Interval is a data-class
 */
class Interval {
    branchId: string;
    parentId?: string;
    min: number;
    max: number;

    constructor(branchId: string, min: number, max: number, parentId?: string) {
        this.branchId = branchId;
        if(parentId !== undefined) this.parentId = parentId;
        this.min = min;
        this.max = max;
    }

    intervalContains(contains: Interval): boolean {
        return this.min <= contains.min && this.max >= contains.max;
    }

    intervalsOverlap(other: Interval): boolean {
        return Math.max(this.min, other.min) <= Math.min(this.max, other.max);
    }
}

// Computes intervals from branches
function computeIntervals(hashToNode: Record<string, CommitNode>, branches: Branch[]): Interval[] {
    const nodes = Object.values(hashToNode);
    const hashToStep: Record<string, number> = {};
    nodes.forEach((node, idx) => hashToStep[node.hash] = idx);
    const intervals : Interval[] = [];
    branches.forEach( branch => {
        const branchId = branch.id;
        const steps : number[] = [];
        branch.commits.forEach(hash =>{
            if(hashToStep[hash] !== undefined){
                steps.push(hashToStep[hash]!);
            };
        });
        if(steps.length === 0) return;

        // Computes parent branch
        const firstNode = hashToNode[branch.commits[0]!];
        let parentId;
        if (firstNode && firstNode.parents.length > 0) {
            const parentNode = hashToNode[firstNode.parents[0]!];
            if (parentNode && parentNode.branch) parentId = parentNode.branch;
            if (parentId === branchId) parentId = undefined;
        }

        let minStep = steps[0]!;
        let maxStep = steps[0]!;
        for (let i = 1; i < steps.length; i++) {
            const s = steps[i]!;
            if (s < minStep) minStep = s;
            if (s > maxStep) maxStep = s;
        }

        intervals.push(
        new Interval(branchId, minStep, maxStep, parentId)
        );
    });

    // connecting branches to main as a fallback
    if (intervals.length > 0) {
        intervals.sort((a, b) => a.min - b.min);
        const mainId = intervals[0]!.branchId;
        for(let i = 1; i < intervals.length; i++) {
            const inv = intervals[i]!;
            if(!inv?.parentId){
                inv.parentId = mainId;
            }
        }
    }
    
    return intervals;
}


class Cluster {
    interval: Interval;
    childClusters: Cluster[];
    private min: number;
    private max: number;
    private width: number;
    private clusterLanes: Cluster[][];
    private physicalLanes: Cluster[][];

    constructor(interval: Interval, intervals: Interval[]) {
        this.interval = interval;
        this.childClusters = intervals
            .filter(candidate => candidate.parentId === this.interval.branchId)
            .map(childInterval => new Cluster(childInterval, intervals));
        this.min = this.interval.min;
        this.max = -1;
        this.width = -1;
        this.clusterLanes = [];
        this.physicalLanes = [];
    }

    getLanes(): string[][] {
        return this.getPhysicalLanes().map(lane =>
            lane.map(cluster => cluster.interval.branchId)
        );
    }

    getVirtualLanes(): Cluster[][] {
        if(this.clusterLanes.length > 0) {
            return this.clusterLanes;
        }

        const lanes: Cluster[][] = [[this]];
        let parentIndex = 0;

        const cascadeInsert = (index: number, cluster: Cluster, pushDirection: -1 | 1): void => {
            if(index < 0) {
                lanes.unshift([cluster]);
                parentIndex++;
                return;
            }
            if(index >= lanes.length) {
                lanes.push([cluster]);
                return;
            }

            const overlapping = lanes[index]!.filter(existing => existing.overlaps(cluster));
            lanes[index] = lanes[index]!
                .filter(existing => !existing.overlaps(cluster))
                .concat(cluster)
                .sort((a, b) => a.getMin() - b.getMin());

            overlapping.forEach(existing =>
                cascadeInsert(index + pushDirection, existing, pushDirection)
            );
        };

        for(const child of this.childClusters) {
            const candidates: Array<[number, boolean, number, number]> = [];

            for(let index = 0; index < lanes.length + 2; index++) {
                if(index === parentIndex) {
                    continue;
                }

                let crossings = 0;
                const checkStart = index < parentIndex ? index + 1 : parentIndex + 1;
                const checkEnd = index < parentIndex ? parentIndex : index;
                for(let laneIndex = checkStart; laneIndex < checkEnd; laneIndex++) {
                    if(
                        laneIndex < lanes.length &&
                        lanes[laneIndex]!.some(existing => child.overlaps(existing))
                    ) {
                        crossings++;
                    }
                }

                const distance = index <= parentIndex
                    ? parentIndex - index
                    : index - 1 - parentIndex;
                const isAbove = index > parentIndex;
                candidates.push([crossings, isAbove, distance, index]);
            }

            candidates.sort((a, b) =>
                a[0] - b[0] ||
                Number(b[1]) - Number(a[1]) ||
                a[2] - b[2]
            );

            const targetIndex = candidates[0]![3];
            const pushDirection: -1 | 1 = targetIndex < parentIndex ? -1 : 1;
            cascadeInsert(targetIndex, child, pushDirection);
        }

        this.clusterLanes = lanes;
        return this.clusterLanes;
    }

    getPhysicalLanes(): Cluster[][] {
        if(this.physicalLanes.length > 0) {
            return this.physicalLanes;
        }

        const virtualLanes = this.getVirtualLanes();
        const physicalLanes: Cluster[][] = [];
        const parentIndex = virtualLanes.findIndex(lane => lane.includes(this));

        virtualLanes.forEach((lane, laneIndex) => {
            if(lane.includes(this)) {
                physicalLanes.push([this]);
                return;
            }

            const laneWidth = lane.reduce(
                (width, cluster) => Math.max(width, cluster.getWidth()),
                0
            );
            const subLanes: Cluster[][] = Array.from(
                { length: laneWidth },
                () => []
            );

            lane.forEach(cluster => {
                let clusterPhysicalLanes = cluster.getPhysicalLanes();
                let offset = 0;
                if(laneIndex < parentIndex) {
                    clusterPhysicalLanes = [...clusterPhysicalLanes].reverse();
                    offset = laneWidth - clusterPhysicalLanes.length;
                }

                clusterPhysicalLanes.forEach((clusterLane, index) => {
                    subLanes[offset + index]!.push(...clusterLane);
                });
            });

            physicalLanes.push(...subLanes);
        });

        this.physicalLanes = physicalLanes;
        return this.physicalLanes;
    }

    getWidth(): number {
        if(this.width === -1) {
            this.width = this.getPhysicalLanes().length;
        }
        return this.width;
    }

    getMin(): number {
        return this.min;
    }

    getMax(): number {
        if(this.max === -1) {
            this.max = this.childClusters.length > 0
                ? Math.max(
                    ...this.childClusters.map(cluster => cluster.getMax()),
                    this.interval.max
                )
                : this.interval.max;
        }
        return this.max;
    }

    getMinMax(): [number, number] {
        return [this.getMin(), this.getMax()];
    }

    contains(other: Cluster): boolean {
        const [min, max] = this.getMinMax();
        const [otherMin, otherMax] = other.getMinMax();
        return min <= otherMin && otherMax <= max;
    }

    overlaps(other: Cluster): boolean {
        const [min, max] = this.getMinMax();
        const [otherMin, otherMax] = other.getMinMax();
        return Math.max(min, otherMin) <= Math.min(max, otherMax);
    }
}
