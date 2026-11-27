export function createTopbar(container) {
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

  const getById = (id) => container.querySelector(`#${id}`);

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
    document.querySelectorAll(".layout-menu").forEach((menu) => menu.remove());
    const menu = document.createElement("div");
    menu.className = "layout-menu";
    menu.innerHTML = `
      <label class="orientation-toggle">
        <span id="orientation-label">Top-Down</span>
        <input id="orientation-toggle" type="checkbox" checked>
      </label>
      <button type="button" class="spacing-heading" aria-expanded="false">
        Spacing <span aria-hidden="true">‹</span>
      </button>
      <div class="spacing-submenu">
        <button type="button" data-layout="standard">Standard Columns</button>
        <button type="button" data-layout="staggered">Stagger Commits</button>
        <button type="button" data-layout="unique">Unique Step</button>
      </div>
    `;
    const rect = event.currentTarget.getBoundingClientRect();
    menu.style.right = "52px";
    menu.style.top = `${rect.bottom + 8}px`;
    document.body.appendChild(menu);
    const orientationToggle = menu.querySelector<HTMLInputElement>("#orientation-toggle");
    const orientationLabel = menu.querySelector<HTMLElement>("#orientation-label");
    orientationToggle.addEventListener("change", () => {
      orientationLabel.textContent = orientationToggle.checked ? "Top-Down" : "Left-Right";
      window.dispatchEvent(new CustomEvent("gittrail:orientation", {
        detail: { orientation: orientationToggle.checked ? "top-down" : "left-right" },
      }));
    });
    const spacingHeading = menu.querySelector(".spacing-heading");
    const spacingSubmenu = menu.querySelector(".spacing-submenu");
    spacingHeading.addEventListener("click", () => {
      const open = spacingSubmenu.classList.toggle("open");
      spacingHeading.setAttribute("aria-expanded", String(open));
    });
    menu.querySelectorAll<HTMLElement>("[data-layout]").forEach((button) => {
      button.addEventListener("click", () => {
        window.dispatchEvent(new CustomEvent("gittrail:layout", {
          detail: { layout: button.dataset.layout },
        }));
        menu.remove();
      });
    });
  });

  const savedTheme = localStorage.getItem("gittrail-theme");
  if (savedTheme === "dark") {
    document.documentElement.dataset.theme = "dark";
  }

  return {};
}
