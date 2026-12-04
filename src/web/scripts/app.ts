import { createTopbar } from "./components/Topbar.js";
import { createToolbar } from "./components/Toolbar.js";
import { createCanvas } from "./components/Canvas.js";

const topbar = createTopbar(document.querySelector<HTMLElement>("#topbar"));
let toolbar: ReturnType<typeof createToolbar>;

const canvas = createCanvas(document.querySelector<HTMLElement>("#canvas"), {
  onToolChange: (tool) => {
    toolbar?.setActiveTool(tool);
  },
});

toolbar = createToolbar(document.querySelector<HTMLElement>("#toolbar"), (tool) => {
  canvas.setTool(tool);
});

export { topbar, toolbar, canvas };
