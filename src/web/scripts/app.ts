import { createTopbar } from "./components/Topbar.js";
import { createToolbar } from "./components/Toolbar.js";
import { createCanvas } from "./components/Canvas.js";

const topbar = createTopbar(document.querySelector("#topbar"));
const canvas = createCanvas(document.querySelector("#canvas"));
const toolbar = createToolbar(document.querySelector("#toolbar"), (tool) => {
  canvas.setTool(tool);
});

export { topbar, toolbar };
