const tools = [
  {
    id: "select",
    label: "Select",
    icon: '<path d="M5 3l11 8-5 1.2L8.5 17z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>',
  },
  {
    id: "marquee",
    label: "Rectangle",
    icon: '<rect x="4" y="4" width="16" height="16" rx="1" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="3 3"/>',
  },
  {
    id: "lasso",
    label: "Lasso",
    icon: '<path d="M5 15c0 3 3 5 7 5 5 0 7-2 7-5 0-4-4-7-8-7-4 0-7 2-7 5 0 2 1 3 3 3 2 0 3-1 3-2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-dasharray="3 2"/>',
  },
  {
    id: "pan",
    label: "Pan",
    icon: '<path d="M9 11V6.5a1.5 1.5 0 013 0V10m0-3.5a1.5 1.5 0 013 0V10m0-2a1.5 1.5 0 013 0v5.5c0 4-2.5 6.5-6.5 6.5H11c-2.2 0-3.7-.9-5-2.5L3.5 15a1.5 1.5 0 012.1-2.1L7 14.4V9a1.5 1.5 0 013-1" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  },
] as const;

export interface ToolbarController {
  getActiveTool: () => string;
  setActiveTool: (tool: string) => void;
}

export function createToolbar(
  container: HTMLElement | null,
  onToolChange: (tool: string) => void,
): ToolbarController {
  if (!container) {
    throw new Error("Toolbar container element was not found.");
  }

  container.innerHTML = tools
    .map(
      (tool, index) => `
        <button class="tool-button${index === 0 ? " active" : ""}" type="button"
          data-tool="${tool.id}" aria-label="${tool.label}" title="${tool.label}">
          <svg viewBox="0 0 24 24" aria-hidden="true">${tool.icon}</svg>
          <span>${tool.label}</span>
        </button>
      `,
    )
    .join("");

  const buttons = [...container.querySelectorAll<HTMLButtonElement>(".tool-button")];
  let activeTool = "select";

  const setActiveTool = (tool: string): void => {
    activeTool = tool;
    buttons.forEach((item) => item.classList.toggle("active", item.dataset.tool === tool));
  };

  for (const button of buttons) {
    button.addEventListener("click", () => {
      const tool = button.dataset.tool ?? "select";
      setActiveTool(tool);
      onToolChange(tool);
    });
  }

  return {
    getActiveTool: () => activeTool,
    setActiveTool,
  };
}
