/**
 * Application topbar & settings menu controller.
 *
 * Manages theme switching, history import/export triggers, and the hierarchical
 * settings menu containing four mutually exclusive submenus:
 * - **Design**: Orientation (`Left-Right` / `Top-Down`) and `Branch Layer Sizing`.
 * - **Spacing**: `Columns`, `Stagger Commits`, and `Unique Step`.
 * - **Guides**: Viewport ruler toggles (`Lane Numbers`, `Dates`, and `Helping Lines`).
 * - **Utils**: Graph cleanup actions (`Delete Empty Rows`).
 */

import type { LayoutMode, LayoutOrientation } from "../layout/LayoutEngine.js";
import type { SidebarVisibility } from "./Sidebars.js";

export interface TopbarController {
  setOrientation: (orientation: LayoutOrientation) => void;
  setLayoutMode: (layout: LayoutMode) => void;
}

export function createTopbar(container: HTMLElement | null): TopbarController {
  if (!container) {
    throw new Error("Topbar container element was not found.");
  }

  let currentOrientation: LayoutOrientation = "left-right";
  let currentLayout: LayoutMode = "unique";
  let autoConnectBranch = true;
  let depthScaling = false;
  let guides: SidebarVisibility = {
    showNumbers: true,
    showDates: true,
    showHelpLines: true,
  };

  container.innerHTML = `
    <div class="brand">
      <div class="brand-mark">GT</div>
      <div class="brand-name">GitTrail Playground</div>
    </div>
    <div class="top-actions">
      <button class="top-button" id="load-data" type="button" title="Load repository history">
        <span aria-hidden="true">+</span><span>Load History</span>
      </button>
      <button class="top-button" id="export-data" type="button" title="Export graph">
        <span aria-hidden="true">↗</span><span>Export</span>
      </button>
      <button class="icon-button" id="layout-settings" type="button" title="Layout settings" aria-label="Layout settings">⚙</button>
      <button class="icon-button" id="theme-toggle" type="button" title="Night mode" aria-label="Night mode">
        ◐
      </button>
    </div>
  `;

  const getById = <T extends HTMLElement>(id: string): T => {
    const el = container.querySelector<T>(`#${id}`);
    if (!el) throw new Error(`Missing topbar element #${id}`);
    return el;
  };

  getById("theme-toggle").addEventListener("click", () => {
    const root = document.documentElement;
    const nextTheme = root.dataset.theme === "dark" ? "light" : "dark";
    root.dataset.theme = nextTheme;
    localStorage.setItem("gittrail-theme", nextTheme);
  });

  getById("load-data").addEventListener("click", () => {
    window.dispatchEvent(new CustomEvent("gittrail:load"));
  });

  getById("export-data").addEventListener("click", () => {
    window.dispatchEvent(new CustomEvent("gittrail:export"));
  });

  getById("layout-settings").addEventListener("click", (event) => {
    event.stopPropagation();
    const existing = document.querySelector(".layout-menu");
    if (existing) {
      existing.remove();
      return;
    }

    const menu = document.createElement("div");
    menu.className = "layout-menu";
    menu.innerHTML = `
      <label class="orientation-toggle">
        <span>Auto-Connect Branch</span>
        <input id="auto-connect-toggle" type="checkbox" ${autoConnectBranch ? "checked" : ""}>
      </label>

      <button type="button" class="submenu-heading" data-submenu="design" aria-expanded="false">
        Design <span aria-hidden="true">‹</span>
      </button>
      <div class="layout-submenu design-submenu" data-submenu-panel="design">
        <label class="orientation-toggle">
          <span id="orientation-label">${currentOrientation === "top-down" ? "Top-Down" : "Left-Right"}</span>
          <input id="orientation-toggle" type="checkbox" ${currentOrientation === "top-down" ? "checked" : ""}>
        </label>
        <label class="orientation-toggle">
          <span>Branch Layer Sizing</span>
          <input id="depth-scaling-toggle" type="checkbox" ${depthScaling ? "checked" : ""}>
        </label>
      </div>

      <button type="button" class="submenu-heading" data-submenu="spacing" aria-expanded="false">
        Spacing <span aria-hidden="true">‹</span>
      </button>
      <div class="layout-submenu spacing-submenu" data-submenu-panel="spacing">
        <button type="button" data-layout="standard">Columns</button>
        <button type="button" data-layout="staggered">Stagger Commits</button>
        <button type="button" data-layout="unique">Unique Step</button>
      </div>

      <button type="button" class="submenu-heading" data-submenu="guides" aria-expanded="false">
        Guides <span aria-hidden="true">‹</span>
      </button>
      <div class="layout-submenu guides-submenu" data-submenu-panel="guides">
        <label class="orientation-toggle">
          <span>Lane Numbers</span>
          <input id="guide-numbers-toggle" type="checkbox" ${guides.showNumbers ? "checked" : ""}>
        </label>
        <label class="orientation-toggle">
          <span>Branch Dates</span>
          <input id="guide-dates-toggle" type="checkbox" ${guides.showDates ? "checked" : ""}>
        </label>
        <div class="context-divider"></div>
        <label class="orientation-toggle">
          <span>Helping Lines</span>
          <input id="guide-lines-toggle" type="checkbox" ${guides.showHelpLines ? "checked" : ""}>
        </label>
      </div>

      <button type="button" class="submenu-heading" data-submenu="utils" aria-expanded="false">
        Utils <span aria-hidden="true">‹</span>
      </button>
      <div class="layout-submenu utils-submenu" data-submenu-panel="utils">
        <button type="button" data-action="compact-rows">Delete Empty Rows</button>
      </div>
    `;

    const buttonRect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    menu.style.right = "52px";
    menu.style.top = `${buttonRect.bottom + 8}px`;
    document.body.appendChild(menu);

    // Wire mutually exclusive submenu toggles so floating flyouts never overlap.
    const headings = menu.querySelectorAll<HTMLButtonElement>(".submenu-heading");
    const panels = menu.querySelectorAll<HTMLElement>(".layout-submenu");
    headings.forEach((heading) => {
      heading.addEventListener("click", () => {
        const key = heading.dataset.submenu;
        const targetPanel = menu.querySelector<HTMLElement>(`[data-submenu-panel="${key}"]`);
        const willOpen = !targetPanel?.classList.contains("open");
        panels.forEach((panel) => panel.classList.toggle("open", panel === targetPanel && willOpen));
        headings.forEach((h) => h.setAttribute("aria-expanded", String(h === heading && willOpen)));
      });
    });

    const autoConnectToggle = menu.querySelector<HTMLInputElement>("#auto-connect-toggle");
    autoConnectToggle?.addEventListener("change", () => {
      autoConnectBranch = autoConnectToggle.checked;
      window.dispatchEvent(new CustomEvent("gittrail:auto-connect", {
        detail: { enabled: autoConnectBranch },
      }));
    });

    const orientationToggle = menu.querySelector<HTMLInputElement>("#orientation-toggle");
    const orientationLabel = menu.querySelector<HTMLElement>("#orientation-label");
    orientationToggle?.addEventListener("change", () => {
      currentOrientation = orientationToggle.checked ? "top-down" : "left-right";
      if (orientationLabel) {
        orientationLabel.textContent = currentOrientation === "top-down" ? "Top-Down" : "Left-Right";
      }
      window.dispatchEvent(new CustomEvent("gittrail:orientation", {
        detail: { orientation: currentOrientation },
      }));
    });

    const depthScalingToggle = menu.querySelector<HTMLInputElement>("#depth-scaling-toggle");
    depthScalingToggle?.addEventListener("change", () => {
      depthScaling = depthScalingToggle.checked;
      window.dispatchEvent(new CustomEvent("gittrail:depth-scaling", {
        detail: { enabled: depthScaling },
      }));
    });

    const emitGuides = (): void => {
      window.dispatchEvent(new CustomEvent("gittrail:guides", {
        detail: { ...guides },
      }));
    };

    const numbersToggle = menu.querySelector<HTMLInputElement>("#guide-numbers-toggle");
    numbersToggle?.addEventListener("change", () => {
      guides.showNumbers = numbersToggle.checked;
      emitGuides();
    });

    const datesToggle = menu.querySelector<HTMLInputElement>("#guide-dates-toggle");
    datesToggle?.addEventListener("change", () => {
      guides.showDates = datesToggle.checked;
      emitGuides();
    });

    const linesToggle = menu.querySelector<HTMLInputElement>("#guide-lines-toggle");
    linesToggle?.addEventListener("change", () => {
      guides.showHelpLines = linesToggle.checked;
      emitGuides();
    });

    menu.querySelectorAll<HTMLButtonElement>("[data-layout]").forEach((button) => {
      button.classList.toggle("active", button.dataset.layout === currentLayout);
      button.addEventListener("click", () => {
        const mode = (button.dataset.layout as LayoutMode | undefined) ?? "unique";
        currentLayout = mode;
        window.dispatchEvent(new CustomEvent("gittrail:layout", {
          detail: { layout: mode },
        }));
        menu.remove();
      });
    });

    const compactRowsBtn = menu.querySelector<HTMLButtonElement>('[data-action="compact-rows"]');
    compactRowsBtn?.addEventListener("click", () => {
      window.dispatchEvent(new CustomEvent("gittrail:compact-rows"));
      menu.remove();
    });
  });

  window.addEventListener("pointerdown", (event) => {
    const target = event.target as Element | null;
    if (!target?.closest(".layout-menu") && !target?.closest("#layout-settings")) {
      document.querySelectorAll(".layout-menu").forEach((menu) => menu.remove());
    }
  });

  const savedTheme = localStorage.getItem("gittrail-theme");
  if (savedTheme === "dark") {
    document.documentElement.dataset.theme = "dark";
  }

  return {
    setOrientation(orientation: LayoutOrientation): void {
      currentOrientation = orientation;
    },
    setLayoutMode(layout: LayoutMode): void {
      currentLayout = layout;
    },
  };
}
