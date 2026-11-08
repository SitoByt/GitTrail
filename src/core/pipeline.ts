import {
    createGitInfo,
    fetchRemoteGitHistory,
    getLocalGitHistory,
    type GitConfig
} from "./fetch.js";
import { constructTrack } from "./layout.js";
import type { Track } from "../model/history.js";
import {
    createTrackConfig,
    generateDefaultTrackConfig,
    loadTrackConfig,
    writeTrackConfig
} from "../config/config_manager.js";
import type { TrackConfig } from "../config/config_model.js";
import { displayViaTxt } from "../visualizer/visualizer.js";

let gitInfo: GitConfig | undefined;
let track: Track | undefined;

export function initLocal(repoPath: string): string {
    if (!repoPath) {
        console.error("No local repository path was provided.");
        return "";
    }
    gitInfo = createGitInfo(repoPath);
    return repoPath;
}

export function initRemote(url: string): string {
    if (!url) {
        console.error("No remote Git URL was provided.");
        return "";
    }
    const tempDirectory = fetchRemoteGitHistory(url);
    gitInfo = createGitInfo(tempDirectory, url);
    return tempDirectory;
}

export function createTrack(repoPath: string, outputPath?: string): Track {
    if (!gitInfo) {
        throw new Error("Git information has not been initialized.");
    }

    const gitHistory = getLocalGitHistory(repoPath);
    track = constructTrack(gitHistory);
    writeTrackConfig(
        generateDefaultTrackConfig(track, gitInfo),
        outputPath
    );
    return track;
}

export function updateTrack(jsonPath: string, outputPath?: string): Track {
    const trackConfig = loadTrackConfig(jsonPath);
    track = trackConfig.track;
    writeTrackConfig(
        createTrackConfig(
            trackConfig.gitInfo,
            track,
            trackConfig.styleConfig,
            trackConfig.layoutConfig
        ),
        outputPath
    );
    return track;
}

export function displayTrackInTxt(): void {
    if (!track) {
        console.error("No track loaded.");
        return;
    }
    displayViaTxt(track);
}

export function getCurrentTrack(): Track | undefined {
    return track;
}
