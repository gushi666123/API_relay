(function () {
  if (window.Chart) {
    window.Chart.defaults.animation = false;
    window.Chart.defaults.responsive = true;
    window.Chart.defaults.devicePixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
  }

  function isDark() {
    return document.documentElement.getAttribute("data-theme") !== "light";
  }

  function chartColors() {
    return isDark()
      ? { label: "#dbeafe", tick: "#94a3b8", grid: "rgba(255,255,255,.08)", angleLines: "rgba(255,255,255,.12)", xGrid: "rgba(255,255,255,.05)" }
      : { label: "#1e3a5f", tick: "#334155", grid: "rgba(0,0,0,.1)",       angleLines: "rgba(0,0,0,.15)",       xGrid: "rgba(0,0,0,.06)" };
  }

  let radarChart = null;
  const radarZoomState = {
    scale: 1,
    min: 1,
    max: 8,
    baseSize: 0,
    offsetX: 0,
    offsetY: 0,
  };

  const radarPalette = ["#67e8f9", "#a78bfa", "#fb7185", "#4ade80", "#fbbf24", "#38bdf8", "#f97316", "#22c55e", "#e879f9", "#60a5fa"];
  const radarPointStyles = ["circle", "rectRounded", "triangle", "rect", "crossRot", "star", "cross", "line", "dash", "rectRot"];
  const radarSelection = {
    checked: [],
  };

  function toNumber(value) {
    return Number(value || 0);
  }

  function yuanText(value) {
    const amount = toNumber(value);
    return `¥${amount.toFixed(6).replace(/\.?0+$/, "")}`;
  }

  function totalPrice(model) {
    return toNumber(model.cache_hit_input_price_yuan_per_million) +
      toNumber(model.input_price_yuan_per_million) +
      toNumber(model.output_price_yuan_per_million);
  }

  function providerLabel(provider) {
    return provider || "openai";
  }

  function modelSignature(model) {
    return [
      toNumber(model.output_price_yuan_per_million).toFixed(6),
      toNumber(model.cache_hit_input_price_yuan_per_million).toFixed(6),
      toNumber(model.input_price_yuan_per_million).toFixed(6),
    ].join("|");
  }

  function buildDuplicateMeta(models) {
    const bucketMap = {};

    models.forEach(function (model, index) {
      const key = modelSignature(model);
      if (!bucketMap[key]) {
        bucketMap[key] = [];
      }
      bucketMap[key].push(index);
    });

    return models.map(function (model, index) {
      const bucket = bucketMap[modelSignature(model)] || [index];
      return {
        duplicateCount: bucket.length,
        duplicateIndex: bucket.indexOf(index),
      };
    });
  }

  function buildRadarValues(model, duplicateInfo) {
    const baseValues = [
      toNumber(model.output_price_yuan_per_million),
      toNumber(model.cache_hit_input_price_yuan_per_million),
      toNumber(model.input_price_yuan_per_million),
    ];

    if (!duplicateInfo || duplicateInfo.duplicateCount <= 1) {
      return baseValues;
    }

    const center = (duplicateInfo.duplicateCount - 1) / 2;
    const offsetLevel = duplicateInfo.duplicateIndex - center;
    const factor = 1 + offsetLevel * 0.035;

    return baseValues.map(function (value) {
      return value === 0 ? offsetLevel * 0.0005 : value * factor;
    });
  }

  async function fetchModels() {
    const response = await fetch("../api/pricing/models");
    if (!response.ok) {
      throw new Error("模型价格加载失败");
    }
    const data = await response.json();
    return Array.isArray(data.models) ? data.models : [];
  }

  function sortModels(models) {
    return models
      .slice()
      .sort((a, b) => totalPrice(a) - totalPrice(b) || String(a.public_name || "").localeCompare(String(b.public_name || ""), "zh-CN"));
  }

  function sortModelsForCards(models) {
    return models
      .slice()
      .sort((a, b) =>
        providerLabel(a.provider).localeCompare(providerLabel(b.provider), "zh-CN") ||
        totalPrice(a) - totalPrice(b) ||
        String(a.public_name || "").localeCompare(String(b.public_name || ""), "zh-CN")
      );
  }

  function renderModels(models) {
    const host = document.getElementById("plansGrid");
    if (!host) return;

    host.innerHTML = models.map((model) => `
      <article class="plan-card">
        <div class="plan-top">
          <div>
            <span class="eyebrow">${providerLabel(model.provider)}</span>
            <h3>${model.public_name}</h3>
          </div>
          <span class="plan-badge">${providerLabel(model.provider)}</span>
        </div>
        <div class="metrics">
          <div class="metric"><span class="metric-label">输出价格</span><span class="metric-value">${yuanText(model.output_price_yuan_per_million)}</span></div>
          <div class="metric"><span class="metric-label">输入缓存命中</span><span class="metric-value">${yuanText(model.cache_hit_input_price_yuan_per_million)}</span></div>
          <div class="metric"><span class="metric-label">输入缓存未命中</span><span class="metric-value">${yuanText(model.input_price_yuan_per_million)}</span></div>
          <div class="metric"><span class="metric-label">提供商</span><span class="metric-value">${providerLabel(model.provider)}</span></div>
        </div>
      </article>
    `).join("");
  }

  function syncRadarViewport(models) {
    const compactStage = document.querySelector(".chart-stage.compact");
    const zoomSurface = document.getElementById("radarZoomSurface");
    if (!compactStage || !zoomSurface) return;

    const nextHeight = Math.min(720, Math.max(420, 300 + models.length * 14));
    compactStage.style.height = `${nextHeight}px`;
    zoomSurface.style.minHeight = `${nextHeight}px`;
  }

  function renderRadarLegend(models) {
    const host = document.getElementById("radarLegend");
    if (!host) return;

    radarSelection.checked = models.map(function () { return true; });
    host.innerHTML = `
      <button id="radarLegendToggle" class="radar-legend-toggle" type="button">全不选</button>
      <div class="radar-legend-list">
        ${models.map((model, index) => `
          <button class="radar-legend-item is-checked" type="button" data-radar-model-index="${index}" style="--model-color:${radarPalette[index % radarPalette.length]}">
            <span class="radar-legend-swatch" style="color:${radarPalette[index % radarPalette.length]};background:${radarPalette[index % radarPalette.length]};"></span>
            <span class="radar-legend-text">${model.public_name}</span>
            <span class="radar-legend-check" aria-hidden="true"></span>
          </button>
        `).join("")}
      </div>
    `;
  }

  function syncRadarLegendToggle() {
    const button = document.getElementById("radarLegendToggle");
    if (!button) return;
    const allChecked = radarSelection.checked.length > 0 && radarSelection.checked.every(Boolean);
    button.textContent = allChecked ? "全不选" : "全选";
  }

  function bindRadarLegend() {
    const host = document.getElementById("radarLegend");
    if (!host) return;

    host.addEventListener("click", function (event) {
      const toggle = event.target.closest("#radarLegendToggle");
      if (toggle && radarChart) {
        const shouldCheck = !radarSelection.checked.every(Boolean);
        radarSelection.checked = radarSelection.checked.map(function () { return shouldCheck; });
        radarChart.data.datasets.forEach(function (dataset) {
          dataset.hidden = !shouldCheck;
        });
        host.querySelectorAll("[data-radar-model-index]").forEach(function (item) {
          item.classList.toggle("is-checked", shouldCheck);
        });
        syncRadarLegendToggle();
        radarChart.update("none");
        return;
      }

      const item = event.target.closest("[data-radar-model-index]");
      if (!item || !host.contains(item) || !radarChart) return;

      const index = Number(item.dataset.radarModelIndex);
      if (!Number.isInteger(index) || !radarChart.data.datasets[index]) return;

      const nextChecked = !radarSelection.checked[index];
      radarSelection.checked[index] = nextChecked;
      item.classList.toggle("is-checked", nextChecked);
      radarChart.data.datasets[index].hidden = !nextChecked;
      syncRadarLegendToggle();
      radarChart.update("none");
    });
  }

  function clampRadarOffset() {
    const view = document.getElementById("radarZoomView");
    if (!view) return;

    const scaledSize = radarZoomState.baseSize * radarZoomState.scale;
    const extraX = Math.max(0, (scaledSize - view.clientWidth) / 2);
    const extraY = Math.max(0, (scaledSize - view.clientHeight) / 2);
    radarZoomState.offsetX = Math.max(-extraX, Math.min(extraX, radarZoomState.offsetX));
    radarZoomState.offsetY = Math.max(-extraY, Math.min(extraY, radarZoomState.offsetY));
  }

  function updateRadarBaseSize() {
    const view = document.getElementById("radarZoomView");
    if (!view) return;

    radarZoomState.baseSize = Math.max(220, Math.min(view.clientWidth, view.clientHeight) - 12);
  }

  function applyRadarTransform() {
    const surface = document.getElementById("radarZoomSurface");
    const view = document.getElementById("radarZoomView");
    if (!surface || !view) return;

    if (!radarZoomState.baseSize) {
      updateRadarBaseSize();
    }

    clampRadarOffset();
    const scaledSize = radarZoomState.baseSize * radarZoomState.scale;
    const centeredLeft = (view.clientWidth - scaledSize) / 2;
    const centeredTop = (view.clientHeight - scaledSize) / 2;
    surface.style.width = `${scaledSize}px`;
    surface.style.height = `${scaledSize}px`;
    surface.style.left = `${centeredLeft + radarZoomState.offsetX}px`;
    surface.style.top = `${centeredTop + radarZoomState.offsetY}px`;
  }

  function createRadarChart(models) {
    const canvas = document.getElementById("pricingRadarChart");
    if (!canvas || !window.Chart) return;

    const duplicateMeta = buildDuplicateMeta(models);

    radarChart = new Chart(canvas, {
      type: "radar",
      data: {
        labels: ["输出价格", "输入缓存命中", "输入缓存未命中"],
        datasets: models.map((model, index) => ({
          duplicateMeta: duplicateMeta[index],
          label: model.public_name,
          rawData: [
            toNumber(model.output_price_yuan_per_million),
            toNumber(model.cache_hit_input_price_yuan_per_million),
            toNumber(model.input_price_yuan_per_million),
          ],
          data: buildRadarValues(model, duplicateMeta[index]),
          borderColor: radarPalette[index % radarPalette.length],
          backgroundColor: `${radarPalette[index % radarPalette.length]}1f`,
          pointBackgroundColor: radarPalette[index % radarPalette.length],
          pointBorderColor: radarPalette[index % radarPalette.length],
          pointHoverBackgroundColor: radarPalette[index % radarPalette.length],
          pointHoverBorderColor: radarPalette[index % radarPalette.length],
          pointStyle: duplicateMeta[index].duplicateCount > 1 ? radarPointStyles[index % radarPointStyles.length] : "circle",
          pointRadius: duplicateMeta[index].duplicateCount > 1 ? 5 : 4,
          pointHoverRadius: duplicateMeta[index].duplicateCount > 1 ? 8 : 7,
          pointBorderWidth: duplicateMeta[index].duplicateCount > 1 ? 2 : 1,
          borderDash: duplicateMeta[index].duplicateCount > 1 && duplicateMeta[index].duplicateIndex % 2 === 1 ? [8, 6] : [],
          borderWidth: 2,
        })),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        normalized: true,
        interaction: {
          mode: "nearest",
          intersect: true,
        },
        layout: {
          padding: 0,
        },
        elements: {
          line: {
            tension: 0.18,
          },
          point: {
            radius: 4,
            hitRadius: 16,
            hoverRadius: 7,
            hoverBorderWidth: 2,
          },
        },
        scales: {
          r: {
            angleLines: { color: chartColors().angleLines },
            grid: { color: chartColors().grid },
            pointLabels: { color: chartColors().label, font: { size: 11 }, padding: 2 },
            ticks: { display: false, backdropColor: "transparent" },
            suggestedMin: 0,
            suggestedMax: Math.max(1, ...models.flatMap((model) => [
              toNumber(model.output_price_yuan_per_million),
              toNumber(model.cache_hit_input_price_yuan_per_million),
              toNumber(model.input_price_yuan_per_million),
            ])) * 1.1,
          },
        },
        plugins: {
          legend: {
            display: false,
          },
          tooltip: {
            enabled: true,
            displayColors: true,
            usePointStyle: true,
            backgroundColor: "rgba(6, 10, 20, 0.94)",
            borderColor: "rgba(103,232,249,.32)",
            borderWidth: 1,
            titleColor: "#f8fbff",
            bodyColor: "#dbeafe",
            padding: 12,
            callbacks: {
              title(items) {
                return items[0]?.dataset?.label || "";
              },
              label(context) {
                const label = context.label || "";
                const rawValue = context.dataset && context.dataset.rawData
                  ? context.dataset.rawData[context.dataIndex]
                  : context.raw;
                const value = Number(rawValue || 0);
                return `${label}: ¥${value.toFixed(6).replace(/\.?0+$/, "")}`;
              },
              labelPointStyle() {
                return {
                  pointStyle: "circle",
                  rotation: 0,
                };
              },
            },
          },
        },
      },
    });
  }

  function applyRadarZoom(nextScale) {
    radarZoomState.scale = Math.max(radarZoomState.min, Math.min(radarZoomState.max, nextScale));
    applyRadarTransform();
    if (radarChart) {
      radarChart.resize();
    }
  }

  function initRadarZoom() {
    const view = document.getElementById("radarZoomView");
    if (!view) return;

    let dragState = null;

    function isPointerInsideRadar(event) {
      const rect = view.getBoundingClientRect();
      return event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;
    }

    function handleRadarWheel(event) {
      if (!isPointerInsideRadar(event)) return;

      if (!event.ctrlKey) {
        event.preventDefault();
        window.scrollBy({
          top: event.deltaY,
          left: 0,
          behavior: "auto",
        });
        return;
      }

      event.preventDefault();
      const oldScale = radarZoomState.scale;
      const delta = event.deltaY < 0 ? 0.16 : -0.16;
      const nextScale = Math.max(radarZoomState.min, Math.min(radarZoomState.max, oldScale + delta));
      if (nextScale === oldScale) return;

      const rect = view.getBoundingClientRect();
      const localX = event.clientX - rect.left;
      const localY = event.clientY - rect.top;
      const oldSize = radarZoomState.baseSize * oldScale;
      const oldLeft = (view.clientWidth - oldSize) / 2 + radarZoomState.offsetX;
      const oldTop = (view.clientHeight - oldSize) / 2 + radarZoomState.offsetY;
      const ratioX = (localX - oldLeft) / oldSize;
      const ratioY = (localY - oldTop) / oldSize;

      radarZoomState.scale = nextScale;
      const nextSize = radarZoomState.baseSize * nextScale;
      const nextCenteredLeft = (view.clientWidth - nextSize) / 2;
      const nextCenteredTop = (view.clientHeight - nextSize) / 2;
      radarZoomState.offsetX = localX - nextCenteredLeft - ratioX * nextSize;
      radarZoomState.offsetY = localY - nextCenteredTop - ratioY * nextSize;
      applyRadarTransform();
      if (radarChart) {
        radarChart.resize();
      }
    }

    updateRadarBaseSize();
    window.addEventListener("resize", function () {
      updateRadarBaseSize();
      applyRadarTransform();
      if (radarChart) {
        radarChart.resize();
      }
    });

    document.addEventListener("wheel", handleRadarWheel, { passive: false, capture: true });

    view.addEventListener("dblclick", function () {
      radarZoomState.scale = 1;
      radarZoomState.offsetX = 0;
      radarZoomState.offsetY = 0;
      applyRadarTransform();
      if (radarChart) {
        radarChart.resize();
      }
    });

    view.addEventListener("dragstart", function (event) {
      event.preventDefault();
    });

    view.addEventListener("selectstart", function (event) {
      event.preventDefault();
    });

    view.addEventListener("mousedown", function (event) {
      if (event.button !== 0 || radarZoomState.scale <= 1) return;
      dragState = {
        startX: event.clientX,
        startY: event.clientY,
        originX: radarZoomState.offsetX,
        originY: radarZoomState.offsetY,
      };
      view.classList.add("is-dragging");
      event.preventDefault();
    });

    window.addEventListener("mousemove", function (event) {
      if (!dragState || radarZoomState.scale <= 1) return;
      radarZoomState.offsetX = dragState.originX + (event.clientX - dragState.startX);
      radarZoomState.offsetY = dragState.originY + (event.clientY - dragState.startY);
      applyRadarTransform();
      event.preventDefault();
      event.stopPropagation();
    });

    window.addEventListener("mouseup", function (event) {
      if (dragState && event.button === 0) {
        event.preventDefault();
        event.stopPropagation();
      }
      dragState = null;
      view.classList.remove("is-dragging");
    });

    window.addEventListener("blur", function () {
      dragState = null;
      view.classList.remove("is-dragging");
    });
  }

  function createBarChart(models) {
    const canvas = document.getElementById("pricingBarChart");
    if (!canvas || !window.Chart) return;

    new Chart(canvas, {
      type: "bar",
      data: {
        labels: models.map((model) => model.public_name),
        datasets: [
          {
            label: "输出价格",
            data: models.map((model) => toNumber(model.output_price_yuan_per_million)),
            backgroundColor: "rgba(74,222,128,.68)",
            borderRadius: 12,
          },
          {
            label: "输入缓存命中",
            data: models.map((model) => toNumber(model.cache_hit_input_price_yuan_per_million)),
            backgroundColor: "rgba(103,232,249,.78)",
            borderRadius: 12,
          },
          {
            label: "输入缓存未命中",
            data: models.map((model) => toNumber(model.input_price_yuan_per_million)),
            backgroundColor: "rgba(167,139,250,.72)",
            borderRadius: 12,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        normalized: true,
        layout: {
          padding: 0,
        },
        scales: {
          x: {
            ticks: { color: chartColors().label },
            grid: { color: chartColors().xGrid },
          },
          y: {
            ticks: { color: chartColors().tick },
            grid: { color: chartColors().grid },
          },
        },
        plugins: {
          legend: {
            labels: { color: "#eff6ff", boxWidth: 10, boxHeight: 10, padding: 12 },
          },
        },
      },
    });
  }

  function renderError(message) {
    const host = document.getElementById("plansGrid");
    if (host) {
      host.innerHTML = `<article class="plan-card"><h3>无法加载价格数据</h3><p>${message}</p></article>`;
    }
  }

  window.addEventListener("DOMContentLoaded", async function () {
    try {
      const models = await fetchModels();
      const sortedModels = sortModels(models);
      const groupedCardModels = sortModelsForCards(models);
      syncRadarViewport(sortedModels);
      renderModels(groupedCardModels);
      renderRadarLegend(sortedModels);
      createRadarChart(sortedModels);
      bindRadarLegend();
      createBarChart(sortedModels);
      initRadarZoom();
      applyRadarTransform();
      if (radarChart) {
        radarChart.resize();
      }
    } catch (error) {
      console.error(error);
      renderError("请稍后刷新，或先在后台配置可用模型。");
    }
  });

  // 主题切换时更新图表颜色
  new MutationObserver(function () {
    const c = chartColors();
    if (radarChart) {
      radarChart.options.scales.r.angleLines.color = c.angleLines;
      radarChart.options.scales.r.grid.color = c.grid;
      radarChart.options.scales.r.pointLabels.color = c.label;
      radarChart.update("none");
    }
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
})();
