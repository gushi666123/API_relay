const STORAGE_KEY = "docs-sidebar-w";
const MIN_W = 160;
const MAX_W = 520;
const DEFAULT_W = 260;

function getSavedWidth() {
  const v = parseInt(localStorage.getItem(STORAGE_KEY), 10);
  return v >= MIN_W && v <= MAX_W ? v : DEFAULT_W;
}

function applyWidth(w, animate = false) {
  const sidebar = document.getElementById("sidebar");
  const contentArea = document.querySelector(".content-area");
  const contentBar = document.querySelector(".content-bar");
  if (!sidebar) return;

  if (animate) {
    sidebar.style.transition = "";
    contentArea && (contentArea.style.transition = "");
    contentBar && (contentBar.style.transition = "");
  } else {
    sidebar.style.transition = "none";
    contentArea && (contentArea.style.transition = "none");
    contentBar && (contentBar.style.transition = "none");
  }

  sidebar.style.width = w + "px";
  if (contentArea) contentArea.style.left = w + "px";
  if (contentBar) contentBar.style.left = w + "px";
  document.documentElement.style.setProperty("--sidebar-w", w + "px");
}

function setCollapsed(collapsed) {
  const sidebar = document.getElementById("sidebar");
  const openBtn = document.getElementById("sidebarOpen");
  const contentArea = document.querySelector(".content-area");
  const contentBar = document.querySelector(".content-bar");
  if (!sidebar) return;

  sidebar.style.transition = "";
  if (contentArea) contentArea.style.transition = "";
  if (contentBar) contentBar.style.transition = "";

  if (collapsed) {
    sidebar.classList.add("is-collapsed");
    sidebar.style.width = "0";
    if (contentArea) { contentArea.style.left = "0"; }
    if (contentBar) { contentBar.style.left = "0"; }
    if (openBtn) openBtn.hidden = false;
  } else {
    sidebar.classList.remove("is-collapsed");
    const w = getSavedWidth();
    sidebar.style.width = w + "px";
    if (contentArea) { contentArea.style.left = w + "px"; }
    if (contentBar) { contentBar.style.left = w + "px"; }
    if (openBtn) openBtn.hidden = true;
  }

  localStorage.setItem("docs-sidebar-collapsed", collapsed ? "1" : "0");
}

export function initSidebar() {
  const sidebar = document.getElementById("sidebar");
  const resizeHandle = document.getElementById("sidebarResize");
  const toggleBtn = document.getElementById("sidebarToggle");
  const openBtn = document.getElementById("sidebarOpen");
  if (!sidebar) return;

  // restore width
  const savedW = getSavedWidth();
  applyWidth(savedW, false);

  // restore collapsed state
  const wasCollapsed = localStorage.getItem("docs-sidebar-collapsed") === "1";
  if (wasCollapsed) {
    setCollapsed(true);
  } else {
    // ensure content-area left is set correctly on first load
    const contentArea = document.querySelector(".content-area");
    const contentBar = document.querySelector(".content-bar");
    if (contentArea) contentArea.style.left = savedW + "px";
    if (contentBar) contentBar.style.left = savedW + "px";
  }

  // collapse button
  toggleBtn?.addEventListener("click", () => setCollapsed(true));
  openBtn?.addEventListener("click", () => setCollapsed(false));

  // drag resize
  if (!resizeHandle) return;
  let dragging = false;
  let startX = 0;
  let startW = 0;

  resizeHandle.addEventListener("mousedown", (e) => {
    dragging = true;
    startX = e.clientX;
    startW = sidebar.getBoundingClientRect().width;
    resizeHandle.classList.add("is-dragging");
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    e.preventDefault();
  });

  function stopDrag() {
    if (!dragging) return;
    dragging = false;
    resizeHandle.classList.remove("is-dragging");
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    const w = sidebar.getBoundingClientRect().width;
    if (w >= MIN_W) localStorage.setItem(STORAGE_KEY, Math.round(w));
  }

  document.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const delta = e.clientX - startX;
    const newW = Math.min(MAX_W, Math.max(MIN_W, startW + delta));
    applyWidth(newW, false);
  });

  document.addEventListener("mouseup", stopDrag);
  document.addEventListener("mouseleave", stopDrag);
}
