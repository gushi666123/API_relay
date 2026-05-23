(function () {
  const state = {
    services: [],
    summary: {},
    updatedAt: "",
    search: "",
    filter: "all",
    refreshSeconds: 0,
    refreshTimer: null,
  };

  function toNumber(value) {
    return Number(value || 0);
  }

  function statusLabel(status) {
    if (status === "online") return "在线";
    if (status === "degraded") return "波动";
    return "离线";
  }

  function scoreText(service) {
    return toNumber(service.uptime).toFixed(1) + "%";
  }

  function sparklineCount(service) {
    if (service.status === "offline") return 0;
    return Math.max(1, Math.min(24, Math.round(toNumber(service.uptime) / 100 * 24)));
  }

  function summaryStats(summary, services) {
    const online = services.filter(function (item) { return item.status === "online"; }).length;
    const degraded = services.filter(function (item) { return item.status === "degraded"; }).length;
    return [
      '<span><strong>' + toNumber(summary.modelCount || services.length) + '</strong> 个模型</span>',
      '<span><strong>' + online + '</strong> 满可用</span>',
      '<span><strong>' + degraded + '</strong> 波动中</span>',
      '<span>平均可用率 <strong>' + toNumber(summary.availability).toFixed(1) + '%</strong></span>',
    ].join("");
  }

  function setHero(summary, services) {
    const heroStats = document.getElementById("heroStats");
    const overviewHeadline = document.getElementById("overviewHeadline");
    const statusUpdatedAt = document.getElementById("statusUpdatedAt");
    const overviewKpis = document.getElementById("overviewKpis");

    if (heroStats) {
      heroStats.innerHTML = summaryStats(summary, services);
    }

    if (overviewHeadline) {
      if (services.some(function (item) { return item.status === "offline"; })) {
        overviewHeadline.textContent = "当前有模型渠道全部不可用，建议优先处理";
      } else if (services.some(function (item) { return item.status === "degraded"; })) {
        overviewHeadline.textContent = "部分模型存在渠道波动，但整体仍可用";
      } else {
        overviewHeadline.textContent = "所有模型渠道当前都可用";
      }
    }

    if (statusUpdatedAt) {
      statusUpdatedAt.textContent = "最后更新 " + new Date(state.updatedAt).toLocaleString("zh-CN", { hour12: false });
    }

    if (overviewKpis) {
      overviewKpis.innerHTML = [
        {
          label: "平均可用率",
          value: toNumber(summary.availability).toFixed(1) + "%",
        },
        {
          label: "监控模型",
          value: String(toNumber(summary.modelCount)),
        },
        {
          label: "可用渠道",
          value: toNumber(summary.availableCount).toLocaleString("zh-CN"),
        },
        {
          label: "总渠道数",
          value: toNumber(summary.channelCount).toLocaleString("zh-CN"),
        },
      ].map(function (item) {
        return (
          '<article class="kpi">' +
            '<span>' + item.label + '</span>' +
            '<strong>' + item.value + '</strong>' +
          '</article>'
        );
      }).join("");
    }
  }

  function matchesFilters(service) {
    const text = String(service.name || "").toLowerCase();
    const search = state.search.trim().toLowerCase();
    if (search && text.indexOf(search) === -1) return false;
    if (state.filter !== "all" && service.status !== state.filter) return false;
    return true;
  }

  function filteredServices(services) {
    return services.filter(matchesFilters);
  }

  function renderSparkline(service) {
    const activeCount = sparklineCount(service);
    const cells = [];
    for (let i = 0; i < 24; i += 1) {
      cells.push('<span class="' + (i < activeCount ? "active" : "") + '"></span>');
    }
    return cells.join("");
  }

  function renderCard(service) {
    const now = new Date(state.updatedAt || Date.now());
    const timeLabel = now.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" });

    return (
      '<article class="status-card ' + service.status + '">' +
        '<div class="card-top">' +
          '<div class="card-main">' +
            '<div class="card-headline">' +
              '<span class="status-dot" aria-hidden="true"></span>' +
              '<h4>' + service.name + '</h4>' +
            '</div>' +
          '</div>' +
          '<div class="card-side">' +
            '<div class="card-score">' + scoreText(service) + '</div>' +
            '<div class="card-score-label">可用率</div>' +
          '</div>' +
        '</div>' +
        '<div class="sparkline">' + renderSparkline(service) + '</div>' +
        '<div class="card-footer">' +
          '<div class="card-time">' + timeLabel + '</div>' +
        '</div>' +
      '</article>'
    );
  }

  function renderGroups() {
    const groupsHost = document.getElementById("statusGroups");
    const emptyHost = document.getElementById("statusEmpty");
    if (!groupsHost || !emptyHost) return;

    const services = filteredServices(state.services);

    if (!services.length) {
      groupsHost.innerHTML = "";
      emptyHost.classList.remove("hidden");
      return;
    }

    emptyHost.classList.add("hidden");
    groupsHost.innerHTML =
      '<section class="group-card">' +
        '<div class="group-grid">' + services.map(renderCard).join("") + '</div>' +
      '</section>';
  }

  function updateClock() {
    const clock = document.getElementById("refreshClock");
    if (!clock) return;
    const minutes = Math.floor(state.refreshSeconds / 60);
    const seconds = state.refreshSeconds % 60;
    clock.textContent = minutes + ":" + String(seconds).padStart(2, "0");
  }

  function startRefreshClock() {
    if (state.refreshTimer) {
      window.clearInterval(state.refreshTimer);
    }
    state.refreshSeconds = 0;
    updateClock();
    state.refreshTimer = window.setInterval(function () {
      state.refreshSeconds += 1;
      updateClock();
    }, 1000);
  }

  async function loadStatus() {
    const response = await fetch("../api/status");
    if (!response.ok) {
      throw new Error("状态接口请求失败");
    }
    return response.json();
  }

  async function bootstrap() {
    const refreshButton = document.getElementById("refreshStatusBtn");
    if (refreshButton) refreshButton.disabled = true;

    try {
      const data = await loadStatus();
      state.summary = data.summary || {};
      state.services = Array.isArray(data.services) ? data.services : [];
      state.updatedAt = data.updatedAt || new Date().toISOString();
      setHero(state.summary, state.services);
      renderGroups();
      startRefreshClock();
    } catch (error) {
      console.error(error);
      const statusUpdatedAt = document.getElementById("statusUpdatedAt");
      const heroStats = document.getElementById("heroStats");
      if (statusUpdatedAt) statusUpdatedAt.textContent = "状态拉取失败，请稍后重试。";
      if (heroStats) heroStats.innerHTML = "<span>无法连接 /api/status</span>";
    } finally {
      if (refreshButton) refreshButton.disabled = false;
    }
  }

  function bindEvents() {
    const searchInput = document.getElementById("statusSearchInput");
    const filterSelect = document.getElementById("statusFilterSelect");
    const refreshButton = document.getElementById("refreshStatusBtn");

    if (searchInput) {
      searchInput.addEventListener("input", function (event) {
        state.search = event.target.value || "";
        renderGroups();
      });
    }

    if (filterSelect) {
      filterSelect.addEventListener("change", function (event) {
        state.filter = event.target.value || "all";
        renderGroups();
      });
    }

    if (refreshButton) {
      refreshButton.addEventListener("click", function () {
        bootstrap();
      });
    }
  }

  window.addEventListener("DOMContentLoaded", function () {
    bindEvents();
    bootstrap();
  });
})();
