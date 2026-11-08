import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { GitConfig } from "./config_model.js";
import {
    getDefaultLayoutConfig,
    getDefaultStyleConfig,
    type LayoutConfig,
    type StyleConfig,
    type TrackConfig
} from "./config_model.js";
import type { Track } from "../model/history.js";

export function createTrackConfig(
    gitInfo: GitConfig,
    track: Track,
    styleConfig: StyleConfig,
    layoutConfig: LayoutConfig
): TrackConfig {
    return { gitInfo, track, styleConfig, layoutConfig };
}

export function generateDefaultTrackConfig(
    track: Track,
    gitInfo: GitConfig
): TrackConfig {
    return createTrackConfig(
        gitInfo,
        track,
        getDefaultStyleConfig(),
        getDefaultLayoutConfig()
    );
}

export function writeTrackConfig(
    trackConfig: TrackConfig,
    outputPath = "output/test.json"
): void {
    const resolvedPath = resolve(outputPath);
    mkdirSync(dirname(resolvedPath), { recursive: true });
    writeFileSync(resolvedPath, JSON.stringify(trackConfig, null, 2), "utf8");
}

export function loadTrackConfig(jsonPath: string): TrackConfig {
    const data = readFileSync(jsonPath, "utf8");
    return JSON.parse(data) as TrackConfig;
}
