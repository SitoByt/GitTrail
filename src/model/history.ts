/** 
 *  Defines the Types that we model our graph by
 */

// Types of relationships between nodes
export type ConnectionType = "commit" | "branch" | "merge" |"refactor"

// Defines the relationship between connection holder and target node
export interface Connection{
    targetHash: string;
    connectionType: ConnectionType;
}

// Commit Node - holds all important data of the commit

export interface CommitNode{
    // Data
    hash: string;
    author: string;
    timestamp: number;
    message: string;

    //Layout
    branch?: string;
    parents: string[];
    connections: Connection[];

    //Style
    color: string;
}

// sets the branch a node is on
export function setBranch(node: CommitNode, branch: Branch) {
    node.branch = branch.id
    if (!branch.commits.includes(node.hash)) {
        branch.commits.push(node.hash)
    }
}

// calculates the date from the timestamp
export function getDate(node: CommitNode): Date {
    return new Date(node.timestamp * 1000)
}

// determines whether a node was a merge commit
export function isMerge(node: CommitNode): boolean {
    return node.parents.length > 1;
}

// determines whether a node has no parent
export function isRoot(node: CommitNode): boolean {
    return node.parents.length === 0;
}

// sets the connections of a node
export function createConnections(node: CommitNode, nodesByHash: Record<string, CommitNode>): void {
    node.connections = [];

    node.parents.forEach((parentHash, idx) => {
        const parentNode = nodesByHash[parentHash];

        if(!parentNode) return;

        let connectionType: ConnectionType;

        if (idx > 0) {
            connectionType = "merge";
        } else if (parentNode.branch !== node.branch) {
            connectionType = "branch"
        } else {
            connectionType = "commit"
        }

        parentNode.connections.push({
            targetHash: node.hash,
            connectionType: connectionType
        });
    });
}

// Branch - groups the nodes by their branch
export interface Branch{
    name: string;
    id: string;

    color: string;
    commits: string[];
    isOngoing: boolean;
}


// Holds all the data that was extracted from the githistory
export interface Track{
    lanes: Branch[][];
    nodeHashes: string[];
    nodesByHash: Record<string, CommitNode>;
}