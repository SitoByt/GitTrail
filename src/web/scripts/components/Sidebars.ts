/**
 * Viewport-pinned ruler sidebars & helping guide lines for the GitTrail canvas.
 *
 * Provides two independent, orientation-aware bars plus optional helping lines:
 * 1. **Lane Numbers Bar** (`showNumbers`):
 *    - Runs parallel to the lane axis (pinned to the TOP in `top-down`, pinned to the LEFT in `left-right`).
 *    - Displays each lane's signed index ONLY when that lane's in-canvas badge is scrolled out of view.
 * 2. **Branch / Merge Dates Bar** (`showDates`):
 *    - Runs along the commit axis (pinned to the LEFT in `top-down`, pinned to the TOP in `left-right`).
 *    - Displays formatted timestamps (`YYYY.MM.DD` / `at HH:MM`) aligned with the exact node from which
 *      a branch originated or into which a branch merged.
 *    - Dynamically scales typography with canvas zoom (`scale`) so labels fit cleanly at any zoom level.
 * 3. **Helping Lines** (`showHelpLines`):
 *    - Renders subtle dashed guide lines in viewport space pointing from the date sidebar directly to
 *      the corresponding branch/merge milestone node on the canvas.
 */

import {
  collectBranchMergeMilestones,
  getDisplayLanes,
  type LaneState,
} from "../graph/GraphActions.js";
import type { LayoutOrientation, LayoutPosition } from "../layout/LayoutEngine.js";

export interface SidebarVisibility {
  showNumbers: boolean;
  showDates: boolean;
  showHelpLines: boolean;
}

export interface SidebarViewportState {
  state: LaneState;
  orientation: LayoutOrientation;
  pan: { x: number; y: number };
  scale: number;
  laneCoord: (laneIndex: number) => number;
  getNodeCanvasPosition: (nodeHash: string) => LayoutPosition | undefined;
}

export interface SidebarsController {
  update: (viewport: SidebarViewportState) => void;
  setVisibility: (patch: Partial<SidebarVisibility>) => void;
  getVisibility: () => SidebarVisibility;
}

function formatDateParts(timestamp: number): { datePart: string; timePart: string } {
  const date = new Date(timestamp * 1000);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return {
    datePart: `${year}.${month}.${day}`,
    timePart: `at ${hours}:${minutes}`,
  };
}

export function createSidebars(canvasContainer: HTMLElement): SidebarsController {
  const helpSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  helpSvg.classList.add("helping-lines-svg");
  helpSvg.setAttribute("aria-hidden", "true");

  const lanesBar = document.createElement("div");
  lanesBar.className = "canvas-sidebar canvas-sidebar--lanes";
  lanesBar.setAttribute("aria-label", "Lane numbers");

  const datesBar = document.createElement("div");
  datesBar.className = "canvas-sidebar canvas-sidebar--dates";
  datesBar.setAttribute("aria-label", "Branch and merge dates");

  const cornerCap = document.createElement("div");
  cornerCap.className = "canvas-sidebar-corner";
  cornerCap.setAttribute("aria-hidden", "true");

  canvasContainer.append(helpSvg, lanesBar, datesBar, cornerCap);

  let visibility: SidebarVisibility = {
    showNumbers: true,
    showDates: true,
    showHelpLines: true,
  };

  let lastViewport: SidebarViewportState | null = null;

  function render(vp: SidebarViewportState): void {
    const width = canvasContainer.clientWidth || window.innerWidth || 960;
    const height = canvasContainer.clientHeight || window.innerHeight || 640;
    const isTopDown = vp.orientation === "top-down";

    // Compute zoom-responsive font & bar dimensions so text stays readable yet never collides when zoomed out.
    const zoomFactor = Math.pow(vp.scale, 0.55);
    const dateFontPx = Math.max(7, Math.min(12, 10 * zoomFactor));
    const dateSubFontPx = Math.max(6.5, Math.min(10.5, 8.8 * zoomFactor));
    const laneFontPx = Math.max(7.5, Math.min(12, 10 * zoomFactor));

    const laneBarThickness = Math.round(Math.max(24, Math.min(34, 28 * Math.pow(vp.scale, 0.25))));
    const datesLeftWidth = Math.round(Math.max(66, Math.min(108, 92 * Math.pow(vp.scale, 0.3))));
    const datesTopHeight = Math.round(Math.max(30, Math.min(44, 36 * Math.pow(vp.scale, 0.25))));

    const topInset = isTopDown
      ? (visibility.showNumbers ? laneBarThickness : 0)
      : (visibility.showDates ? datesTopHeight : 0);
    const leftInset = isTopDown
      ? (visibility.showDates ? datesLeftWidth : 0)
      : (visibility.showNumbers ? laneBarThickness : 0);

    canvasContainer.style.setProperty("--canvas-top-inset", `${topInset}px`);
    canvasContainer.style.setProperty("--canvas-left-inset", `${leftInset}px`);

    // Corner cap where top and left bars meet
    if (topInset > 0 && leftInset > 0) {
      cornerCap.hidden = false;
      cornerCap.style.width = `${leftInset}px`;
      cornerCap.style.height = `${topInset}px`;
    } else {
      cornerCap.hidden = true;
    }

    // -----------------------------------------------------------------------
    // 1. Lane Numbers Bar (Top in top-down, Left in left-right)
    // -----------------------------------------------------------------------
    lanesBar.replaceChildren();
    if (!visibility.showNumbers) {
      lanesBar.hidden = true;
    } else {
      lanesBar.hidden = false;
      lanesBar.dataset.axis = isTopDown ? "top" : "left";
      if (isTopDown) {
        lanesBar.style.top = "0";
        lanesBar.style.left = `${leftInset}px`;
        lanesBar.style.right = "0";
        lanesBar.style.bottom = "auto";
        lanesBar.style.height = `${laneBarThickness}px`;
        lanesBar.style.width = "auto";
      } else {
        lanesBar.style.top = `${topInset}px`;
        lanesBar.style.left = "0";
        lanesBar.style.bottom = "0";
        lanesBar.style.right = "auto";
        lanesBar.style.width = `${laneBarThickness}px`;
        lanesBar.style.height = "auto";
      }

      const display = getDisplayLanes(vp.state);
      const guideSet = new Set(display.guides);
      const allLanes = [...display.occupied, ...display.guides];
      const frag = document.createDocumentFragment();

      for (const laneIdx of allLanes) {
        const worldCoord = vp.laneCoord(laneIdx);
        if (isTopDown) {
          const screenX = worldCoord * vp.scale + vp.pan.x;
          if (screenX < leftInset + 8 || screenX > width - 8) continue;

          // In top-down, the in-canvas lane badge sits at canvas y ≈ 38px.
          // Only show the number in the bar if the in-canvas badge is outside the visible canvas area.
          const inCanvasBadgeScreenY = 38 * vp.scale + vp.pan.y;
          const badgeVisibleInCanvas =
            inCanvasBadgeScreenY >= topInset + 8 && inCanvasBadgeScreenY <= height - 8;
          if (badgeVisibleInCanvas) continue;

          const item = document.createElement("span");
          item.className = guideSet.has(laneIdx)
            ? "sidebar-lane-item sidebar-lane-item--guide"
            : "sidebar-lane-item";
          item.textContent = String(laneIdx);
          item.style.left = `${screenX - leftInset}px`;
          item.style.fontSize = `${laneFontPx}px`;
          frag.appendChild(item);
        } else {
          const screenY = worldCoord * vp.scale + vp.pan.y;
          if (screenY < topInset + 8 || screenY > height - 8) continue;

          // In left-right, the in-canvas lane badge sits at canvas x ≈ 40px.
          const inCanvasBadgeScreenX = 40 * vp.scale + vp.pan.x;
          const badgeVisibleInCanvas =
            inCanvasBadgeScreenX >= leftInset + 8 && inCanvasBadgeScreenX <= width - 8;
          if (badgeVisibleInCanvas) continue;

          const item = document.createElement("span");
          item.className = guideSet.has(laneIdx)
            ? "sidebar-lane-item sidebar-lane-item--guide"
            : "sidebar-lane-item";
          item.textContent = String(laneIdx);
          item.style.top = `${screenY - topInset}px`;
          item.style.fontSize = `${laneFontPx}px`;
          frag.appendChild(item);
        }
      }
      lanesBar.appendChild(frag);
    }

    // -----------------------------------------------------------------------
    // 2. Branch / Merge Dates Bar & Helping Lines
    // -----------------------------------------------------------------------
    datesBar.replaceChildren();
    helpSvg.replaceChildren();

    const shouldComputeMilestones = visibility.showDates || visibility.showHelpLines;
    if (!visibility.showDates) {
      datesBar.hidden = true;
    } else {
      datesBar.hidden = false;
      datesBar.dataset.axis = isTopDown ? "left" : "top";
      if (isTopDown) {
        datesBar.style.top = `${topInset}px`;
        datesBar.style.left = "0";
        datesBar.style.bottom = "0";
        datesBar.style.right = "auto";
        datesBar.style.width = `${datesLeftWidth}px`;
        datesBar.style.height = "auto";
      } else {
        datesBar.style.top = "0";
        datesBar.style.left = `${leftInset}px`;
        datesBar.style.right = "0";
        datesBar.style.bottom = "auto";
        datesBar.style.height = `${datesTopHeight}px`;
        datesBar.style.width = "auto";
      }
    }

    if (!shouldComputeMilestones) {
      return;
    }

    const milestones = collectBranchMergeMilestones(vp.state)
      .map((m) => {
        const pos = vp.getNodeCanvasPosition(m.nodeHash);
        if (!pos) return null;
        return {
          ...m,
          screenX: pos.x * vp.scale + vp.pan.x,
          screenY: pos.y * vp.scale + vp.pan.y,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => (isTopDown ? a.screenY - b.screenY : a.screenX - b.screenX));

    // NOTE (Future Development):
    // When multiple branch/merge events share the same commit coordinate (or sit close enough
    // that their labels would overlap at the current zoom), we currently display only one date
    // entry for that position. Future iterations can expand stacked dates on hover or group them
    // into a multi-date badge.
    const minClearancePx = isTopDown
      ? Math.max(18, dateFontPx * 2.5)
      : Math.max(46, dateFontPx * 6.2);
    let lastPlacedCoord = -Infinity;

    const dateFrag = document.createDocumentFragment();
    const lineFrag = document.createDocumentFragment();

    for (const item of milestones) {
      const axisCoord = isTopDown ? item.screenY : item.screenX;
      const minBound = isTopDown ? topInset + 10 : leftInset + 24;
      const maxBound = isTopDown ? height - 10 : width - 24;
      if (axisCoord < minBound || axisCoord > maxBound) continue;

      if (axisCoord - lastPlacedCoord < minClearancePx) {
        continue;
      }
      lastPlacedCoord = axisCoord;

      if (visibility.showDates) {
        const { datePart, timePart } = formatDateParts(item.timestamp);
        const label = document.createElement("div");
        label.className = "sidebar-date-item";
        label.innerHTML = `
          <strong style="font-size:${dateFontPx}px">${datePart}</strong>
          <span style="font-size:${dateSubFontPx}px">${timePart}</span>
        `;
        if (isTopDown) {
          label.style.top = `${item.screenY - topInset}px`;
        } else {
          label.style.left = `${item.screenX - leftInset}px`;
        }
        dateFrag.appendChild(label);
      }

      if (visibility.showHelpLines) {
        const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
        line.classList.add("helping-guide-line");
        if (isTopDown) {
          line.setAttribute("x1", String(leftInset));
          line.setAttribute("y1", String(item.screenY));
          line.setAttribute("x2", String(item.screenX));
          line.setAttribute("y2", String(item.screenY));
        } else {
          line.setAttribute("x1", String(item.screenX));
          line.setAttribute("y1", String(topInset));
          line.setAttribute("x2", String(item.screenX));
          line.setAttribute("y2", String(item.screenY));
        }
        lineFrag.appendChild(line);
      }
    }

    if (visibility.showDates) {
      datesBar.appendChild(dateFrag);
    }
    if (visibility.showHelpLines) {
      helpSvg.appendChild(lineFrag);
    }
  }

  return {
    update(viewport: SidebarViewportState): void {
      lastViewport = viewport;
      render(viewport);
    },
    setVisibility(patch: Partial<SidebarVisibility>): void {
      visibility = { ...visibility, ...patch };
      if (lastViewport) {
        render(lastViewport);
      }
    },
    getVisibility(): SidebarVisibility {
      return { ...visibility };
    },
  };
}
