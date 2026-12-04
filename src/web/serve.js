import { execFile } from "node:child_process";
import http from "node:http";
import { readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(root, "..", "..");
const port = Number(process.env.PORT ?? 4173);
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

let coreModulesPromise = null;

async function loadCoreModules() {
  if (!coreModulesPromise) {
    const fetchUrl = pathToFileURL(path.join(repoRoot, "dist", "core", "fetch.js")).href;
    const layoutUrl = pathToFileURL(path.join(repoRoot, "dist", "core", "layout.js")).href;
    coreModulesPromise = Promise.all([import(fetchUrl), import(layoutUrl)]).then(
      ([fetchMod, layoutMod]) => ({ fetchMod, layoutMod }),
    );
  }
  return coreModulesPromise;
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

async function readJsonBody(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

function openNativeFolderDialog() {
  return new Promise((resolve, reject) => {
    if (process.platform === "win32") {
      const script = [
        "Add-Type -AssemblyName System.Windows.Forms;",
        "$owner = New-Object System.Windows.Forms.Form;",
        "$owner.TopMost = $true;",
        "$owner.StartPosition = 'CenterScreen';",
        "$owner.ShowInTaskbar = $false;",
        "$owner.Opacity = 0;",
        "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog;",
        "$dialog.Description = 'Select a local Git repository folder';",
        "$dialog.UseDescriptionForTitle = $true;",
        "$dialog.ShowNewFolderButton = $false;",
        "$result = $dialog.ShowDialog($owner);",
        "$owner.Dispose();",
        "if ($result -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }",
      ].join(" ");

      execFile(
        "powershell",
        ["-Sta", "-NoProfile", "-NonInteractive", "-Command", script],
        { windowsHide: true },
        (error, stdout) => {
          if (error) {
            reject(error);
            return;
          }
          resolve(stdout.trim() || null);
        },
      );
      return;
    }

    if (process.platform === "darwin") {
      execFile(
        "osascript",
        ["-e", 'POSIX path of (choose folder with prompt "Select a local Git repository folder")'],
        (error, stdout) => {
          if (error) {
            resolve(null);
            return;
          }
          resolve(stdout.trim() || null);
        },
      );
      return;
    }

    execFile(
      "zenity",
      ["--file-selection", "--directory", "--title=Select a local Git repository folder"],
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        resolve(stdout.trim() || null);
      },
    );
  });
}

async function handleApi(request, response, pathname) {
  try {
    if (pathname === "/api/pick-folder" && request.method === "POST") {
      const selectedPath = await openNativeFolderDialog();
      if (!selectedPath) {
        sendJson(response, 200, { cancelled: true });
        return;
      }
      sendJson(response, 200, { repoPath: selectedPath });
      return;
    }

    const { fetchMod, layoutMod } = await loadCoreModules();

    if (pathname === "/api/load/local" && request.method === "POST") {
      const body = await readJsonBody(request);
      const repoPath = typeof body.repoPath === "string" ? body.repoPath.trim() : "";
      if (!repoPath) {
        sendJson(response, 400, { error: "Please select a local repository folder." });
        return;
      }

      const resolved = path.resolve(repoPath);
      const commits = fetchMod.getLocalGitHistory(resolved);
      if (!commits || commits.length === 0) {
        sendJson(response, 400, { error: "No Git commits found in the selected folder." });
        return;
      }

      const gitInfo = fetchMod.createGitInfo(resolved);
      const track = layoutMod.constructTrack(commits);
      sendJson(response, 200, { gitInfo, track });
      return;
    }

    if (pathname === "/api/load/remote" && request.method === "POST") {
      const body = await readJsonBody(request);
      const url = typeof body.url === "string" ? body.url.trim() : "";
      if (!url || !/^(https?:\/\/|git:\/\/|ssh:\/\/|git@)/i.test(url)) {
        sendJson(response, 400, { error: "Please provide a valid Git repository URL." });
        return;
      }

      let tempDir = "";
      try {
        tempDir = fetchMod.fetchRemoteGitHistory(url);
        const commits = fetchMod.getLocalGitHistory(tempDir);
        if (!commits || commits.length === 0) {
          sendJson(response, 400, { error: "No Git commits were found in the remote repository." });
          return;
        }
        const gitInfo = fetchMod.createGitInfo(tempDir, url);
        const track = layoutMod.constructTrack(commits);
        sendJson(response, 200, { gitInfo, track });
      } finally {
        if (tempDir) {
          await rm(tempDir, { recursive: true, force: true }).catch(() => {});
        }
      }
      return;
    }

    sendJson(response, 404, { error: "Unknown API endpoint." });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load repository history.";
    sendJson(response, 500, { error: message });
  }
}

http.createServer(async (request, response) => {
  try {
    const requestedPath = decodeURIComponent(new URL(request.url, "http://localhost").pathname);

    if (requestedPath.startsWith("/api/")) {
      await handleApi(request, response, requestedPath);
      return;
    }

    const relativePath = requestedPath === "/" ? "index.html" : requestedPath.replace(/^\/+/, "");
    let filePath = path.resolve(root, relativePath);

    if (!filePath.startsWith(root)) throw new Error("Invalid path");
    if ((await stat(filePath)).isDirectory()) filePath = path.join(filePath, "index.html");

    const content = await readFile(filePath);
    response.writeHead(200, {
      "Content-Type": types[path.extname(filePath)] ?? "application/octet-stream",
    });
    response.end(content);
  } catch {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
}).listen(port, () => {
  console.log(`GitTrail playground: http://localhost:${port}`);
});
