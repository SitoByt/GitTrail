import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
    createTrack,
    displayTrackInTxt,
    initLocal,
    initRemote
} from "./core/pipeline.js";

const readline = createInterface({ input, output });
try {
    const choice = (await readline.question(
        "Analyze a local or remote repository? [1] local [2] remote: "
    )).trim();

    let repositoryPath: string;
    if (choice === "1") {
        repositoryPath = initLocal(
            (await readline.question("Repository path: ")).trim()
        );
    } else if (choice === "2") {
        repositoryPath = initRemote(
            (await readline.question("Remote Git URL: ")).trim()
        );
    } else {
        throw new Error("Invalid repository type.");
    }

    if (repositoryPath) {
        createTrack(repositoryPath);
        displayTrackInTxt();
    }
} finally {
    readline.close();
}

