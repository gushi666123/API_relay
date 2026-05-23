const treeState = {
  treeRoot: null,
  selectedPath: "",
  expanded: new Set(["/"]),
};

const textExtensions = [".md", ".markdown", ".txt", ".json", ".yaml", ".yml"];

function isTextFile(name) {
  const lower = name.toLowerCase();
  return textExtensions.some((suffix) => lower.endsWith(suffix));
}

function joinDocPath(parentPath, childName) {
  if (!parentPath || parentPath === "/") {
    return `/${childName}`;
  }
  return `${parentPath}/${childName}`;
}

async function fetchDirectory(dir) {
  const response = await fetch(`../api/docs/list?dir=${encodeURIComponent(dir)}`);
  if (!response.ok) {
    throw new Error("文档目录读取失败");
  }
  return response.json();
}

async function buildNode(dir) {
  const data = await fetchDirectory(dir);
  const items = Array.isArray(data.items) ? data.items : [];
  const node = {
    path: data.dir || dir || "/",
    name: dir === "/" ? "docs" : dir.split("/").filter(Boolean).slice(-1)[0] || "docs",
    isDir: true,
    children: [],
  };

  const childPromises = [];
  items.forEach((item) => {
    const childPath = joinDocPath(node.path, item.name);
    if (item.isDir) {
      childPromises.push(
        buildNode(childPath).then((childNode) => {
          childNode.name = item.name;
          node.children.push(childNode);
        })
      );
      return;
    }
    if (isTextFile(item.name)) {
      node.children.push({
        path: childPath,
        name: item.name,
        isDir: false,
      });
    }
  });

  await Promise.all(childPromises);
  node.children.sort((a, b) => {
    if (a.isDir !== b.isDir) {
      return a.isDir ? -1 : 1;
    }
    return a.name.localeCompare(b.name, "zh-CN");
  });
  return node;
}

function renderTreeNode(node, depth) {
  const item = document.createElement("div");
  item.className = "tree-node";

  const button = document.createElement("button");
  button.type = "button";
  button.className = "tree-node-label";
  button.dataset.path = node.path;
  button.dataset.kind = node.isDir ? "dir" : "file";
  if (node.path === treeState.selectedPath) {
    button.classList.add("is-active");
  }
  button.style.paddingLeft = `${14 + depth * 10}px`;

  const icon = document.createElement("span");
  icon.className = "tree-icon";
  icon.textContent = node.isDir ? (treeState.expanded.has(node.path) ? "▾" : "▸") : "•";

  const label = document.createElement("span");
  label.textContent = node.name;

  button.append(icon, label);
  item.appendChild(button);

  if (node.isDir) {
    const children = document.createElement("div");
    children.className = "tree-children";
    if (!treeState.expanded.has(node.path)) {
      children.hidden = true;
    }

    node.children.forEach((child) => {
      children.appendChild(renderTreeNode(child, depth + 1));
    });
    item.appendChild(children);
  }

  return item;
}

function findFirstFile(node) {
  if (!node || !Array.isArray(node.children)) return "";
  for (const child of node.children) {
    if (child.isDir) {
      const nested = findFirstFile(child);
      if (nested) return nested;
    } else {
      return child.path;
    }
  }
  return "";
}

function updateStatus(message) {
  const status = document.getElementById("treeStatus");
  if (status) status.textContent = message;
}

function paintTree() {
  const host = document.getElementById("docsTree");
  if (!host) return;
  host.innerHTML = "";

  if (!treeState.treeRoot) {
    host.innerHTML = '<div class="doc-state"><span class="doc-state-tag">EMPTY</span><p>目录为空，请在 D:\\API_relay\\Docs 中添加文件。</p></div>';
    return;
  }

  const group = document.createElement("div");
  group.className = "tree-group";
  treeState.treeRoot.children.forEach((child) => {
    group.appendChild(renderTreeNode(child, 0));
  });
  host.appendChild(group);
}

function bindTreeEvents() {
  const host = document.getElementById("docsTree");
  if (!host || host.dataset.bound === "true") return;
  host.dataset.bound = "true";

  host.addEventListener("click", async (event) => {
    const target = event.target.closest(".tree-node-label");
    if (!target) return;

    const path = target.dataset.path || "/";
    const kind = target.dataset.kind;
    if (kind === "dir") {
      if (treeState.expanded.has(path)) {
        treeState.expanded.delete(path);
      } else {
        treeState.expanded.add(path);
      }
      paintTree();
      return;
    }

    treeState.selectedPath = path;
    paintTree();
    document.dispatchEvent(new CustomEvent("docs:file-selected", { detail: { path } }));
  });

  const reloadButton = document.getElementById("reloadTreeBtn");
  if (reloadButton) {
    reloadButton.addEventListener("click", () => {
      loadTree(true);
    });
  }
}

export async function loadTree(forceReload = false) {
  updateStatus(forceReload ? "正在刷新文档目录…" : "正在加载文档目录…");

  try {
    treeState.treeRoot = await buildNode("/");
    if (!treeState.selectedPath) {
      treeState.selectedPath = findFirstFile(treeState.treeRoot);
    }
    paintTree();
    bindTreeEvents();
    const fileCount = treeState.treeRoot.children.length;
    updateStatus(fileCount ? "文档目录已同步，无需重启服务。" : "目录已读取，但还没有可展示的文档文件。");
    if (treeState.selectedPath) {
      setTimeout(() => {
        document.dispatchEvent(new CustomEvent("docs:file-selected", { detail: { path: treeState.selectedPath } }));
      }, 0);
    }
  } catch (error) {
    console.error(error);
    updateStatus("文档目录加载失败，请检查 D:\\API_relay\\Docs 是否存在。");
  }
}

window.addEventListener("DOMContentLoaded", () => {
  bindTreeEvents();
  loadTree();
});
