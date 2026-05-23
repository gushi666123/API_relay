function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function titleFromPath(path) {
  const segment = (path || "").split("/").filter(Boolean).slice(-1)[0] || "文档";
  return segment.replace(/\.[^.]+$/, "");
}

function renderFallback(text) {
  return `<pre><code>${escapeHTML(text)}</code></pre>`;
}

export function renderMarkdown(text) {
  if (window.marked && typeof window.marked.parse === "function") {
    return window.marked.parse(text);
  }
  return renderFallback(text);
}

function setBreadcrumb(path) {
  const sep = document.getElementById("bcSep");
  const bcPath = document.getElementById("bcPath");
  if (!sep || !bcPath) return;
  if (path && path !== "/") {
    sep.hidden = false;
    bcPath.textContent = titleFromPath(path);
  } else {
    sep.hidden = true;
    bcPath.textContent = "";
  }
}

async function fetchFile(path) {
  const response = await fetch(`../api/docs/file?path=${encodeURIComponent(path)}`);
  if (!response.ok) throw new Error("文档读取失败");
  return response.text();
}

async function openFile(path) {
  const content = document.getElementById("docContent");
  if (!content) return;

  setBreadcrumb(path);

  content.innerHTML = `<div class="doc-state"><span class="doc-state-tag">LOADING</span><p>正在读取文档…</p></div>`;

  try {
    const raw = await fetchFile(path);
    content.innerHTML = renderMarkdown(raw);
  } catch (error) {
    console.error(error);
    content.innerHTML = `<div class="doc-state"><span class="doc-state-tag">ERROR</span><p>文档读取失败，请检查文件路径或刷新目录。</p></div>`;
  }
}

window.addEventListener("DOMContentLoaded", () => {
  document.addEventListener("docs:file-selected", (event) => {
    openFile(event.detail?.path || "/");
  });
});
