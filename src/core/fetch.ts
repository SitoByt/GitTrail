import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

// --- Types ---
export interface Commit {
    hash: string;
    parents: string[];
    author: string;
    timestamp: number;
    message: string;
    refs: string[];
}

export interface GitConfig {
    projectName: string;
    projectUrl: string;
    projectDescription: string;
}

// ---

export function getLocalGitHistory(repoPath: string): Commit[] {
    const sep = "%x00"
    const format = `%H${sep}%P${sep}%an${sep}%at${sep}%s${sep}%D%x1E`
    const cmd = `git -C "${repoPath}" log --all --topo-order --pretty=format:"${format}"`;
    
    try{
        const stdout = execSync( cmd, {encoding: "utf-8", maxBuffer: 1024 * 1024 * 100})

        const commits: Commit[] = [];
        const lines = stdout.split('\x1E');
        
        for (const line of lines) {
            if(!line.trim()) continue;

            const parts : string[] = line.split("\x00");
            commits.push({
                hash: parts[0]?.trim() ?? "",
                parents: parts[1] ? parts[1].split(" ") : [],
                author: parts[2] ?? "",
                timestamp: parseInt(parts[3] ||'0', 10),
                message: parts[4] ?? "",
                refs: parts[5] ? parts[5].split(",").map(r => r.trim()) : []
            });
        }
        return commits;
    } catch (error) {
        console.error("Error fetching git history:", error);
        return [];
    }
}

export function fetchRemoteGitHistory(url: string): string {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "git-repo-"))
    try {
        execSync(`git clone --bare --filter=blob:none "${url}" "${tempDir}"`, {stdio: "pipe"});
        return tempDir;
    } catch (error) {
        console.error("Error fetching remote git history:", error);
        throw error;
    }
}


export function createGitInfo(repoPath: string, url: string = ""): GitConfig {
    const projectName = path.basename(path.resolve(repoPath));

    if(!url) {
        try {
            url = execSync(`git -C "${repoPath}" remote get-url origin`, { encoding: 'utf-8' }).trim();
        } catch (error) {
            url = "";
        }
    }

    let description = "";
    const descPath = path.join(repoPath, ".git", "description");

    if(fs.existsSync(descPath)){
        try {
            const content = fs.readFileSync(descPath, "utf-8").trim();
            if(content && !content.startsWith("Unnamed repository")) {
                description = content;
            }
        } catch {
            // 
        }
    }

    if(!description){
        description = `Git repository for ${projectName}`;
    }

    return {
        projectName: projectName,
        projectUrl: url,
        projectDescription: description
    };
}