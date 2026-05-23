const $ = (id) => document.getElementById(id);
      let state = {
        stats: {},
        customers: [],
        keys: [],
        channels: [],
        models: [],
        logs: [],
        ledger: [],
        modelStats: [],
        customerStats: [],
        operationLogs: [],
        announcements: [],
        feedback: [],
        customerGroups: [],
      };
      let currentUser = "";
      let editingKeyLimitId = null;
      let editingChannelId = null;
      let channelProtocolFilter = "openai-compatible";
      let currentDetailCustomerId = null;
      let currentCustomerDetail = null;
      const customerDetailPagination = {
        ledger: 1,
        logs: 1,
        pageSize: 8,
      };
      let dialogResolver = null;
      let currentAdminPage = "overview";
      const adminPages = {
        overview: ["概览", "人民币余额、模型售价与调用审计"],
        customers: ["客户", "创建客户、充值、发 Key 和查看客户详情"],
        keys: ["API Keys", "查看完整 Key、状态、限速、额度和模型限制"],
        models: ["模型", "配置模型售价、上游成本和价格试算"],
        channels: ["渠道", "管理上游渠道、连接测试和失败切换"],
        announcements: ["公告", "发布客户公告并查看客户反馈"],
        finance: ["财务", "查看客户财务报表和余额流水"],
        logs: ["日志", "查看调用日志和管理员操作日志"],
        settings: ["设置", "管理后台账号和密码"],
      };

      function bindSidebarWheel() {
        const sidebar = document.querySelector(".admin-sidebar");
        const main = document.querySelector(".admin-main");
        if (!sidebar || !main) return;
        sidebar.addEventListener("wheel", (event) => {
          const target = $("appPanel") && !$("appPanel").classList.contains("hidden") ? $("appPanel") : main;
          target.scrollTop += event.deltaY;
          event.preventDefault();
        }, { passive: false });
      }

      function showAdminPage(page) {
        if (!adminPages[page]) page = "overview";
        currentAdminPage = page;
        const [title, hint] = adminPages[page];
        $("adminPageTitle").textContent = title;
        $("adminPageHint").textContent = hint;
        document.querySelectorAll("[data-admin-page]").forEach((element) => {
          const pages = element.dataset.adminPage.split(/\s+/);
          const shouldShow = pages.includes(page);
          if (shouldShow) {
            element.classList.remove("page-hidden");
            element.classList.add("page-enter");
            window.requestAnimationFrame(() => {
              window.setTimeout(() => element.classList.remove("page-enter"), 320);
            });
          } else {
            element.classList.add("page-hidden");
            element.classList.remove("page-enter");
          }
        });
        document.querySelectorAll("[data-admin-nav]").forEach((link) => {
          link.classList.toggle("is-active", link.dataset.adminNav === page);
        });
      }

      function openAnimatedModal(element) {
        if (!element) return;
        document.body.classList.add("modal-open");
        element.classList.remove("hidden");
        window.requestAnimationFrame(() => {
          element.classList.add("is-open");
        });
      }

      function closeAnimatedModal(element, onClosed) {
        if (!element || element.classList.contains("hidden")) {
          if (typeof onClosed === "function") onClosed();
          return;
        }
        element.classList.remove("is-open");
        const finish = () => {
          element.classList.add("hidden");
          element.removeEventListener("transitionend", handleTransitionEnd);
          if (!document.querySelector(".modal-backdrop.is-open")) {
            document.body.classList.remove("modal-open");
          }
          if (typeof onClosed === "function") onClosed();
        };
        const handleTransitionEnd = (event) => {
          if (event.target !== element) return;
          finish();
        };
        element.addEventListener("transitionend", handleTransitionEnd);
        window.setTimeout(finish, 340);
      }

      function dashboardPath() {
        const params = new URLSearchParams();
        const customerQuery = $("customerSearch")?.value.trim();
        const startDate = $("startDate")?.value;
        const endDate = $("endDate")?.value;
        if (customerQuery) params.set("customerQuery", customerQuery);
        if (startDate) params.set("startDate", startDate);
        if (endDate) params.set("endDate", endDate);
        const query = params.toString();
        return query ? `/admin/api/dashboard?${query}` : "/admin/api/dashboard";
      }

      async function api(path, options = {}) {
        const response = await fetch(path, {
          ...options,
          headers: {
            "Content-Type": "application/json",
            ...(options.headers || {}),
          },
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          const message = typeof data.error === "string" ? data.error : data.error?.message;
          throw new Error(message || "请求失败");
        }
        return data;
      }

      function yuan(cents) {
        return "¥" + (Number(cents || 0) / 100).toFixed(2);
      }

      function yuanInput(cents) {
        return (Number(cents || 0) / 100).toFixed(2);
      }

      function multiplierText(bps) {
        return (Number(bps || 10000) / 10000).toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
      }

      function customerGroupOptions(selectedId) {
        return (state.customerGroups || [])
          .map(
            (group) =>
              `<option value="${group.id}" ${String(group.id) === String(selectedId) ? "selected" : ""}>${html(group.name)} / ${multiplierText(group.price_multiplier_bps)}x</option>`,
          )
          .join("");
      }

      function quotaLine(label, limitCents, usedCents) {
        const limit = Number(limitCents || 0);
        const used = Number(usedCents || 0);
        const remaining = limit > 0 ? Math.max(0, limit - used) : 0;
        return `${label} ${limit > 0 ? `${yuan(limit)} / 已用 ${yuan(used)} / 剩余 ${yuan(remaining)}` : `不限 / 已用 ${yuan(used)}`}`;
      }

      function keyQuotaLines(row) {
        const usage = row.usage_cents || {};
        return [
          quotaLine("日", row.daily_quota_cents, usage.today_cents),
          quotaLine("月", row.monthly_quota_cents, usage.month_cents),
          quotaLine("总", row.total_quota_cents, usage.total_cents),
        ].join("<br />");
      }

      function yuanText(value, digits = 6) {
        return "¥" + Number(value || 0).toFixed(digits);
      }

      function pricePerMillion(row, yuanKey, microCentsKey) {
        const direct = Number(row?.[yuanKey]);
        if (Number.isFinite(direct)) return direct;
        const microCents = Number(row?.[microCentsKey]);
        return Number.isFinite(microCents) ? microCents / 1_000_000 : 0;
      }

      function billableYuanFromTokenPrice(tokens, yuanPerMillion) {
        const yuanValue = (Number(tokens || 0) * Number(yuanPerMillion || 0)) / 1_000_000;
        if (yuanValue <= 0) return 0;
        return Math.max(0.01, Math.ceil(yuanValue * 100) / 100);
      }

      function costYuanFromTokenPrice(tokens, yuanPerMillion) {
        return (Number(tokens || 0) * Number(yuanPerMillion || 0)) / 1_000_000;
      }

      function tokenBreakdown(row) {
        return `输入 ${Number(row.prompt_tokens || 0)} / 命中 ${Number(row.prompt_cache_hit_tokens || 0)} / 未命中 ${Number(row.prompt_cache_miss_tokens ?? row.prompt_tokens ?? 0)} / 输出 ${Number(row.completion_tokens || 0)}`;
      }

      function dateShort(value) {
        if (!value) return "-";
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return String(value);
        return date.toLocaleString("zh-CN", {
          timeZone: "Asia/Shanghai",
          hour12: false,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }).replace(/\//g, "-");
      }

      function html(value) {
        return String(value ?? "")
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
          .replaceAll('"', "&quot;");
      }

      function badge(active, onText = "启用", offText = "禁用") {
        return `<span class="badge ${active ? "" : "off"}">${active ? onText : offText}</span>`;
      }

      const providerNames = {
        deepseek: "DeepSeek",
        minimax: "MiniMax",
        glm: "GLM / 智谱",
        kimi: "Kimi / Moonshot",
        mimo: "MiMo / 小米",
        openai: "OpenAI",
        claude: "Claude 兼容",
        "openai-compatible": "OpenAI 兼容",
      };

      const providerBaseUrls = {
        deepseek: "https://api.deepseek.com/v1",
        minimax: "https://api.minimax.chat/v1",
        glm: "https://open.bigmodel.cn/api/paas/v4",
        kimi: "https://api.moonshot.cn/v1",
        mimo: "https://platform.xiaomimimo.com/v1",
        openai: "https://api.openai.com/v1",
        claude: "https://api.anthropic.com/v1",
        "openai-compatible": "",
      };

      function providerLabel(value) {
        return providerNames[value] || value || "-";
      }

      function protocolLabel(value) {
        return value === "anthropic" ? "Anthropic / Claude" : "OpenAI 兼容";
      }

      function channelProtocolShortLabel(value) {
        return value === "anthropic" ? "Anthropic" : "OpenAI";
      }

      function feedbackStatusBadge(status) {
        if (status === "completed") return badge(true, "处理完成", "处理完成");
        if (status === "closed") return badge(false, "已关闭", "已关闭");
        return badge(true, "处理中", "已关闭");
      }

      function rechargeRequestStatusBadge(status) {
        if (status === "approved") return badge(true, "已通过", "已通过");
        if (status === "rejected") return badge(false, "已拒绝", "已拒绝");
        return badge(true, "待审核", "待审核");
      }

      function actionName(action) {
        const names = {
          login: "登录后台",
          logout: "退出登录",
          create_customer: "创建客户",
          enable_customer: "启用客户",
          disable_customer: "禁用客户",
          recharge_customer: "客户充值",
          create_api_key: "发放 Key",
          enable_api_key: "启用 Key",
          disable_api_key: "禁用 Key",
          delete_api_key: "删除 Key",
          rename_api_key: "重命名 Key",
          update_api_key_rate_limit: "修改 Key 限速",
          update_api_key_limits: "修改 Key 限制",
          create_customer_login: "开通客户登录",
          reset_customer_login: "重置客户登录",
          freeze_customer_login: "冻结客户中心登录",
          unfreeze_customer_login: "解冻客户中心登录",
          upsert_model: "保存模型",
          create_upstream_channel: "创建上游渠道",
          update_upstream_channel: "更新上游渠道",
          enable_upstream_channel: "启用上游渠道",
          disable_upstream_channel: "禁用上游渠道",
          delete_upstream_channel: "删除上游渠道",
          test_upstream_channel: "测试上游渠道",
          create_announcement: "发布公告",
          enable_announcement: "启用公告",
          disable_announcement: "禁用公告",
          delete_announcement: "删除公告",
          open_client_feedback: "重新打开反馈",
          close_client_feedback: "关闭反馈",
          complete_client_feedback: "处理完成反馈",
          approve_recharge_request: "通过充值申请",
          reject_recharge_request: "拒绝充值申请",
          update_payment_settings: "修改支付设置",
          update_channel_monitor_settings: "修改渠道自动检测",
          create_customer_group: "创建客户分组",
          update_customer_group: "修改客户分组",
          update_admin_profile: "修改管理员账号",
          download_backup: "下载数据库备份",
        };
        return names[action] || action;
      }

      function table(columns, rows) {
        if (!rows.length) return '<div class="muted">暂无数据</div>';
        return `<table><thead><tr>${columns
          .map((item) => `<th>${html(item.title)}</th>`)
          .join("")}</tr></thead><tbody>${rows
          .map(
            (row) =>
              `<tr>${columns
                .map((item) => `<td>${item.render ? item.render(row) : html(row[item.key])}</td>`)
                .join("")}</tr>`,
          )
          .join("")}</tbody></table>`;
      }

      function pageRows(rows, page) {
        const pageSize = customerDetailPagination.pageSize;
        const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
        const safePage = Math.min(Math.max(1, page), totalPages);
        const start = (safePage - 1) * pageSize;
        return {
          rows: rows.slice(start, start + pageSize),
          page: safePage,
          totalPages,
          total: rows.length,
        };
      }

      function pagerHtml(type, page, totalPages, total) {
        if (total <= customerDetailPagination.pageSize) {
          return total ? `<div class="pager compact muted">共 ${total} 条</div>` : "";
        }
        return `<div class="pager">
          <span class="muted">第 ${page} / ${totalPages} 页，共 ${total} 条</span>
          <div class="pager-actions">
            <button class="secondary" ${page <= 1 ? "disabled" : ""} data-action="changeCustomerDetailPage" data-type="${type}" data-page="${page - 1}">上一页</button>
            <button class="secondary" ${page >= totalPages ? "disabled" : ""} data-action="changeCustomerDetailPage" data-type="${type}" data-page="${page + 1}">下一页</button>
          </div>
        </div>`;
      }

      function exportCsv(filename, columns, rows) {
        const escape = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
        const lines = [
          columns.map((item) => escape(item.title)).join(","),
          ...rows.map((row) =>
            columns
              .map((item) => escape(item.value ? item.value(row) : row[item.key]))
              .join(","),
          ),
        ];
        const blob = new Blob(["\ufeff" + lines.join("\n")], {
          type: "text/csv;charset=utf-8",
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.click();
        URL.revokeObjectURL(url);
      }

      function closeDialog(result) {
        const resolve = dialogResolver;
        dialogResolver = null;
        closeAnimatedModal($("dialogModal"), () => {
          if (resolve) resolve(result);
        });
      }

      function showDialog(options) {
        $("dialogTitle").textContent = options.title || "提示";
        $("dialogMessage").textContent = options.message || "";
        $("dialogOkBtn").textContent = options.okText || "确定";
        $("dialogCancelBtn").textContent = options.cancelText || "取消";
        $("dialogInputWrap").classList.toggle("hidden", !options.input);
        $("dialogCancelBtn").classList.toggle("hidden", options.cancelText === null);
        $("dialogCloseBtn").classList.toggle("hidden", options.cancelText === null);
        if (options.input) {
          $("dialogInputLabel").textContent = options.inputLabel || "内容";
          $("dialogInput").value = options.defaultValue || "";
        }
        openAnimatedModal($("dialogModal"));
        if (options.input) $("dialogInput").focus();
        return new Promise((resolve) => {
          dialogResolver = resolve;
        });
      }

      async function showAlert(message, title = "提示") {
        await showDialog({ title, message, cancelText: null, okText: "知道了" });
      }

      async function showConfirm(message, title = "确认") {
        return Boolean(await showDialog({ title, message, okText: "确定", cancelText: "取消" }));
      }

      async function showInput(message, defaultValue, inputLabel = "内容", title = "请输入") {
        const result = await showDialog({
          title,
          message,
          input: true,
          inputLabel,
          defaultValue,
          okText: "保存",
          cancelText: "取消",
        });
        return result === false ? null : result;
      }

      function togglePassword(inputId, button) {
        const input = $(inputId);
        const visible = input.type === "text";
        input.type = visible ? "password" : "text";
        button.textContent = visible ? "显示" : "隐藏";
      }

      $("dialogOkBtn").onclick = () => {
        const hasInput = !$("dialogInputWrap").classList.contains("hidden");
        closeDialog(hasInput ? $("dialogInput").value : true);
      };
      $("dialogCancelBtn").onclick = () => closeDialog(false);
      $("dialogCloseBtn").onclick = () => closeDialog(false);
      $("dialogModal").onclick = (event) => {
        if (event.target === $("dialogModal")) closeDialog(false);
      };
      $("dialogInput").addEventListener("keydown", (event) => {
        if (event.key === "Enter") $("dialogOkBtn").click();
      });

      bindSidebarWheel();

      document.addEventListener("click", async (event) => {
        const target = event.target instanceof Element ? event.target.closest("[data-action], [data-toggle-password]") : null;
        if (!(target instanceof HTMLElement)) return;

        if (target.dataset.togglePassword) {
          togglePassword(target.dataset.togglePassword, target);
          return;
        }

        const { action } = target.dataset;
        if (!action) return;

        try {
          switch (action) {
            case "changeCustomerDetailPage":
              changeCustomerDetailPage(target.dataset.type || "", Number(target.dataset.page || 1));
              return;
            case "quickRecharge":
              quickRecharge(Number(target.dataset.id));
              return;
            case "quickKey":
              quickKey(Number(target.dataset.id));
              return;
            case "showCustomerDetail":
              await showCustomerDetail(Number(target.dataset.id));
              return;
            case "toggleCustomer":
              await toggleCustomer(Number(target.dataset.id));
              return;
            case "editCustomerGroup":
              editCustomerGroup(Number(target.dataset.id));
              return;
            case "copyText":
              await copyText(target.dataset.text || "");
              return;
            case "renameKey":
              await renameKey(Number(target.dataset.id), target.dataset.name || "");
              return;
            case "toggleKey":
              await toggleKey(Number(target.dataset.id), Number(target.dataset.active || 0));
              return;
            case "editKeyRateLimit":
              await editKeyRateLimit(Number(target.dataset.id), Number(target.dataset.limit || 0));
              return;
            case "editKeyLimits":
              await editKeyLimits(Number(target.dataset.id));
              return;
            case "deleteKey":
              await deleteKey(Number(target.dataset.id), target.dataset.name || "");
              return;
            case "editModel":
              editModel(Number(target.dataset.id));
              return;
            case "deleteModel":
              await deleteModel(Number(target.dataset.id), target.dataset.name || "");
              return;
            case "editChannel":
              editChannel(Number(target.dataset.id));
              return;
            case "testChannel":
              await testChannel(Number(target.dataset.id));
              return;
            case "toggleChannel":
              await toggleChannel(Number(target.dataset.id), Number(target.dataset.active || 0));
              return;
            case "deleteChannel":
              await deleteChannel(Number(target.dataset.id), target.dataset.name || "");
              return;
            case "toggleAnnouncement":
              await toggleAnnouncement(Number(target.dataset.id), Number(target.dataset.active || 0));
              return;
            case "deleteAnnouncement":
              await deleteAnnouncement(Number(target.dataset.id), target.dataset.title || "");
              return;
            case "setFeedbackStatus":
              await setFeedbackStatus(Number(target.dataset.id), target.dataset.status || "open");
              return;
            case "reviewRechargeRequest":
              await reviewRechargeRequest(Number(target.dataset.id), target.dataset.status || "approved");
              return;
            default:
              return;
          }
        } catch (error) {
          await showAlert(error instanceof Error ? error.message : String(error));
        }
      });

      function renderStats() {
        const stats = state.stats || {};
        const items = [
          ["客户", `${stats.active_customers || 0}/${stats.total_customers || 0}`],
          ["可用余额", yuan(stats.total_balance_cents)],
          ["冻结金额", yuan(stats.total_frozen_cents)],
          ["API Keys", `${stats.active_keys || 0}/${stats.total_keys || 0}`],
          ["累计调用", stats.total_calls || 0],
          ["今日调用", stats.today_calls || 0],
          ["累计收入", yuan(stats.total_revenue_cents)],
          ["累计成本", yuanText(stats.total_cost_yuan)],
          ["累计毛利", yuanText(stats.total_profit_yuan)],
          ["今日收入", yuan(stats.today_revenue_cents)],
          ["今日成本", yuanText(stats.today_cost_yuan)],
          ["今日毛利", yuanText(stats.today_profit_yuan)],
        ];
        $("statsGrid").innerHTML = items
          .map(
            ([label, value]) =>
              `<div class="stat"><div class="label">${html(label)}</div><div class="value">${html(value)}</div></div>`,
          )
          .join("");
      }

      function renderPriceWarnings() {
        const warnings = [];
        for (const model of state.models) {
          const checks = [
            {
              label: "输入缓存命中",
              price: pricePerMillion(model, "cache_hit_input_price_yuan_per_million", "cache_hit_input_price_micro_cents_per_million"),
              cost: pricePerMillion(model, "upstream_cache_hit_input_cost_yuan_per_million", "upstream_cache_hit_input_cost_micro_cents_per_million"),
            },
            {
              label: "输入缓存未命中",
              price: pricePerMillion(model, "input_price_yuan_per_million", "input_price_micro_cents_per_million"),
              cost: pricePerMillion(model, "upstream_input_cost_yuan_per_million", "upstream_input_cost_micro_cents_per_million"),
            },
            {
              label: "输出",
              price: pricePerMillion(model, "output_price_yuan_per_million", "output_price_micro_cents_per_million"),
              cost: pricePerMillion(model, "upstream_output_cost_yuan_per_million", "upstream_output_cost_micro_cents_per_million"),
            },
          ];
          for (const check of checks) {
            if (Number(check.cost || 0) > 0 && Number(check.price || 0) < Number(check.cost || 0)) {
              warnings.push(
                `${model.public_name} 的${check.label}售价 ¥${Number(check.price || 0).toFixed(6)} / 百万，低于上游成本 ¥${Number(check.cost || 0).toFixed(6)} / 百万`,
              );
            }
          }
        }

        const box = $("priceWarnings");
        box.className = warnings.length ? "warning-box" : "safe-box";
        box.innerHTML = warnings.length
          ? `<strong>价格风险：</strong>${warnings.map((item) => `<div>${html(item)}</div>`).join("")}`
          : "<strong>价格风险：</strong>暂无售价低于上游成本的模型。";
      }

      function renderChannelWarnings() {
        const channels = state.channels || [];
        const monitor = state.channelMonitorSettings || {};
        const activeCount = channels.filter((channel) => channel.is_active).length;
        const warnings = [];
        if (!monitor.enabled) {
          warnings.push("渠道自动检测未启用；建议在渠道页开启自动巡检。");
        }
        if (!activeCount) {
          warnings.push("尚未启用上游渠道；当前仍会回退使用 .env 里的 DeepSeek 配置。");
        }
        const untested = channels.filter((channel) => channel.is_active && !channel.last_test_status);
        if (untested.length) {
          warnings.push(`有 ${untested.length} 个启用渠道尚未测试：${untested.map((item) => item.name).join("、")}`);
        }
        for (const channel of channels) {
          if (channel.last_test_status === "failed") {
            warnings.push(`${channel.name} 最近测试失败：${channel.last_test_message || "未知错误"}`);
          }
        }
        $("channelWarnings").classList.toggle("hidden", !warnings.length);
        $("channelWarnings").innerHTML = warnings.length
          ? `<strong>渠道提示：</strong>${warnings.map((item) => `<div>${html(item)}</div>`).join("")}`
          : "";
      }

      function channelHealthText(channel) {
        if (!channel.last_test_status) return "未测试";
        if (channel.last_test_status === "succeeded") return "正常";
        if (channel.last_test_status === "failed") return "异常";
        return channel.last_test_status;
      }

      function nextMonitorRunText(settings) {
        if (!settings?.enabled) return "-";
        if (!settings.last_run_at) return "服务将在下一轮巡检中执行";
        const nextTime = new Date(new Date(settings.last_run_at).getTime() + Number(settings.interval_minutes || 5) * 60_000);
        return dateShort(nextTime.toISOString());
      }

      function renderPriceCalculator() {
        const modelOptions = state.models
          .map((model) => `<option value="${model.id}">${html(model.public_name)}</option>`)
          .join("");
        const currentValue = $("calcModel").value;
        $("calcModel").innerHTML = modelOptions;
        if (currentValue && state.models.some((model) => String(model.id) === currentValue)) {
          $("calcModel").value = currentValue;
        }
        const currentGroupValue = $("calcCustomerGroup").value;
        $("calcCustomerGroup").innerHTML = customerGroupOptions(currentGroupValue);
        if (currentGroupValue && (state.customerGroups || []).some((group) => String(group.id) === currentGroupValue)) {
          $("calcCustomerGroup").value = currentGroupValue;
        }

        const model = state.models.find((item) => String(item.id) === $("calcModel").value) || state.models[0];
        if (!model) {
          $("priceCalcStatus").textContent = "暂无模型，先创建一个模型配置。";
          $("priceCalcGrid").innerHTML = "";
          return;
        }

        const cacheHitTokens = Number($("calcCacheHitTokens").value || 0);
        const cacheMissTokens = Number($("calcCacheMissTokens").value || 0);
        const completionTokens = Number($("calcCompletionTokens").value || 0);
        const values = [cacheHitTokens, cacheMissTokens, completionTokens];
        if (values.some((value) => !Number.isFinite(value) || value < 0)) {
          $("priceCalcStatus").textContent = "token 数必须是大于等于 0 的数字。";
          $("priceCalcGrid").innerHTML = "";
          return;
        }

        const group = (state.customerGroups || []).find((item) => String(item.id) === $("calcCustomerGroup").value);
        const multiplier = Number(group?.price_multiplier_bps || 10000) / 10000;
        const hitPrice = pricePerMillion(model, "cache_hit_input_price_yuan_per_million", "cache_hit_input_price_micro_cents_per_million");
        const missPrice = pricePerMillion(model, "input_price_yuan_per_million", "input_price_micro_cents_per_million");
        const outputPrice = pricePerMillion(model, "output_price_yuan_per_million", "output_price_micro_cents_per_million");
        const hitCost = pricePerMillion(model, "upstream_cache_hit_input_cost_yuan_per_million", "upstream_cache_hit_input_cost_micro_cents_per_million");
        const missCost = pricePerMillion(model, "upstream_input_cost_yuan_per_million", "upstream_input_cost_micro_cents_per_million");
        const outputCost = pricePerMillion(model, "upstream_output_cost_yuan_per_million", "upstream_output_cost_micro_cents_per_million");
        const hitRevenue = billableYuanFromTokenPrice(cacheHitTokens, hitPrice * multiplier);
        const missRevenue = billableYuanFromTokenPrice(cacheMissTokens, missPrice * multiplier);
        const outputRevenue = billableYuanFromTokenPrice(completionTokens, outputPrice * multiplier);
        const revenue = hitRevenue + missRevenue + outputRevenue;
        const cost =
          costYuanFromTokenPrice(cacheHitTokens, hitCost) +
          costYuanFromTokenPrice(cacheMissTokens, missCost) +
          costYuanFromTokenPrice(completionTokens, outputCost);
        const profit = revenue - cost;
        const profitRate = revenue > 0 ? (profit / revenue) * 100 : null;
        const totalTokens = cacheHitTokens + cacheMissTokens + completionTokens;

        $("priceCalcStatus").textContent = `当前模型：${model.public_name}；分组：${group?.name || "默认分组"} ${multiplierText(group?.price_multiplier_bps)}x；总 token：${totalTokens}`;
        $("priceCalcGrid").innerHTML = [
          ["客户扣费", yuanText(revenue, 2)],
          ["上游成本", yuanText(cost, 6)],
          ["毛利", yuanText(profit, 6)],
          ["毛利率", profitRate == null ? "-" : `${profitRate.toFixed(2)}%`],
          ["命中输入扣费", yuanText(hitRevenue, 2)],
          ["未命中输入扣费", yuanText(missRevenue, 2)],
          ["输出扣费", yuanText(outputRevenue, 2)],
          ["命中输入成本", yuanText(costYuanFromTokenPrice(cacheHitTokens, hitCost), 6)],
          ["未命中输入成本", yuanText(costYuanFromTokenPrice(cacheMissTokens, missCost), 6)],
          ["输出成本", yuanText(costYuanFromTokenPrice(completionTokens, outputCost), 6)],
        ]
          .map(
            ([label, value]) =>
              `<div class="stat"><div class="label">${html(label)}</div><div class="value">${html(value)}</div></div>`,
          )
          .join("");
      }

      function renderPaymentSettings() {
        const settings = state.paymentSettings || {};
        $("paymentMethod").value = settings.method || "manual";
        $("paymentPayeeName").value = settings.payee_name || "";
        $("paymentMinRecharge").value = yuanInput(settings.min_recharge_cents || 0);
        $("paymentActive").value = String(settings.is_active ?? 1);
        $("paymentAccountInfo").value = settings.account_info || "";
        $("paymentQrImageUrl").value = settings.qr_image_url || "";
        $("paymentInstructions").value = settings.instructions || "";
      }

      function renderChannelMonitorSettings() {
        const settings = state.channelMonitorSettings || {};
        $("channelMonitorEnabled").value = String(settings.enabled ?? 0);
        $("channelMonitorInterval").value = String(settings.interval_minutes || 5);
        $("channelMonitorSummary").className = Number(settings.last_failed || 0) > 0 ? "warning-box" : "safe-box";
        $("channelMonitorSummary").innerHTML =
          `<strong>自动检测：</strong>${settings.enabled ? "已启用" : "已关闭"} / 间隔 ${settings.interval_minutes || 5} 分钟` +
          `<div>最近检测：${dateShort(settings.last_run_at)}；成功 ${settings.last_succeeded || 0} 个，失败 ${settings.last_failed || 0} 个，共 ${settings.last_total || 0} 个</div>` +
          `<div>下次检测：${html(nextMonitorRunText(settings))}</div>`;
      }

      async function refresh() {
        state = await api(dashboardPath());
        renderStats();
        renderPriceWarnings();
        renderChannelWarnings();
        renderPriceCalculator();
        renderPaymentSettings();
        renderChannelMonitorSettings();

        $("customerCount").textContent = `${state.customers.length} 个客户`;
        $("keyCount").textContent = `${state.keys.length} 个 Key`;

        const customerOptions = state.customers
          .map((customer) => `<option value="${customer.id}">${html(customer.name)} / ${yuan(customer.balance_cents)}</option>`)
          .join("");
        $("rechargeCustomer").innerHTML = customerOptions;
        $("keyCustomer").innerHTML = customerOptions;
        $("customerGroup").innerHTML = customerGroupOptions(
          (state.customerGroups || []).find((group) => group.is_default)?.id || 1,
        );

        $("customersTable").innerHTML = table(
          [
            { title: "ID", key: "id" },
            { title: "名称", key: "name" },
            { title: "分组", render: (row) => `${html(row.group_name || "默认分组")}<br /><span class="muted">${multiplierText(row.price_multiplier_bps)}x</span>` },
            { title: "登录账号", render: (row) => row.login_username ? html(row.login_username) : '<span class="muted">未开通</span>' },
            { title: "客户中心", render: (row) => row.login_username ? badge(!row.login_frozen, "可登录", "已冻结") : '<span class="muted">未开通</span>' },
            { title: "余额", render: (row) => yuan(row.balance_cents) },
            { title: "冻结", render: (row) => yuan(row.frozen_cents) },
            { title: "状态", render: (row) => badge(row.is_active) },
            { title: "最后登录", render: (row) => dateShort(row.last_login_at) },
            { title: "创建时间", render: (row) => dateShort(row.created_at) },
            {
              title: "操作",
              render: (row) =>
                `<div class="row-actions">
                  <button class="secondary" data-action="quickRecharge" data-id="${row.id}">充值</button>
                  <button class="secondary" data-action="quickKey" data-id="${row.id}">发 Key</button>
                  <button class="secondary" data-action="showCustomerDetail" data-id="${row.id}">详情</button>
                  <button class="${row.is_active ? "danger" : "secondary"}" data-action="toggleCustomer" data-id="${row.id}">${row.is_active ? "禁用" : "启用"}</button>
                </div>`,
            },
          ],
          state.customers,
        );

        $("customerGroupsTable").innerHTML = table(
          [
            { title: "ID", key: "id" },
            { title: "分组名称", key: "name" },
            { title: "价格倍率", render: (row) => `${multiplierText(row.price_multiplier_bps)}x` },
            { title: "默认", render: (row) => badge(row.is_default, "默认", "普通") },
            { title: "更新时间", render: (row) => dateShort(row.updated_at) },
            {
              title: "操作",
              render: (row) =>
                `<button class="secondary" data-action="editCustomerGroup" data-id="${row.id}">编辑</button>`,
            },
          ],
          state.customerGroups || [],
        );

        $("keysTable").innerHTML = table(
          [
            {
              title: "Key 信息",
              render: (row) =>
                `<div class="key-meta">
                  <strong>${html(row.name)}</strong><br />
                  <span class="muted">#${html(row.id)} / ${html(row.customer_name)}</span><br />
                  <span class="muted">${html(row.key_preview)}</span>
                </div>`,
            },
            {
              title: "完整 Key",
              render: (row) =>
                row.full_key
                  ? `<div class="key-cell"><div class="copy-box">${html(row.full_key)}</div></div>`
                  : '<span class="muted">旧 Key 无法恢复，请重新生成</span>',
            },
            {
              title: "状态与限制",
              render: (row) =>
                `<div class="limit-meta">
                  ${badge(row.is_active)}
                  <span class="muted">限速：</span>${
                    Number(row.rate_limit_per_minute || 0) > 0
                  ? `${row.rate_limit_per_minute} 次/分钟`
                  : "不限速"
                }<br />
                  <span class="muted">额度：</span><br />${keyQuotaLines(row)}<br />
                  <span class="muted">模型：</span>${html(row.allowed_models || "不限")}<br />
                  <span class="muted">输出：</span>${Number(row.max_tokens_limit || 0) > 0 ? row.max_tokens_limit : "不限"}
                </div>`,
            },
            { title: "最后使用", render: (row) => dateShort(row.last_used_at) },
            {
              title: "操作",
              render: (row) =>
                `<div class="row-actions key-actions">
                  ${
                    row.full_key
                      ? `<button class="secondary" data-action="copyText" data-text="${html(String(row.full_key))}">复制 Key</button>`
                      : ""
                  }
                  <button class="secondary" data-action="renameKey" data-id="${row.id}" data-name="${html(String(row.name))}">重命名</button>
                  <button class="${row.is_active ? "danger" : "secondary"}" data-action="toggleKey" data-id="${row.id}" data-active="${row.is_active ? 0 : 1}">${row.is_active ? "禁用" : "启用"}</button>
                  <button class="secondary" data-action="editKeyRateLimit" data-id="${row.id}" data-limit="${Number(row.rate_limit_per_minute || 0)}">改限速</button>
                  <button class="secondary" data-action="editKeyLimits" data-id="${row.id}">改限制</button>
                  <button class="danger" data-action="deleteKey" data-id="${row.id}" data-name="${html(String(row.name))}">删除</button>
                </div>`,
            },
          ],
          state.keys,
        );

        $("modelsTable").innerHTML = table(
          [
            { title: "对外模型", key: "public_name" },
            { title: "供应商", render: (row) => providerLabel(row.provider) },
            { title: "上游模型", key: "upstream_name" },
            { title: "输入价（命中）", render: (row) => `¥${pricePerMillion(row, "cache_hit_input_price_yuan_per_million", "cache_hit_input_price_micro_cents_per_million").toFixed(6)} / 百万` },
            { title: "输入价（未命中）", render: (row) => `¥${pricePerMillion(row, "input_price_yuan_per_million", "input_price_micro_cents_per_million").toFixed(6)} / 百万` },
            { title: "输出价", render: (row) => `¥${pricePerMillion(row, "output_price_yuan_per_million", "output_price_micro_cents_per_million").toFixed(6)} / 百万` },
            { title: "上游输入成本（命中）", render: (row) => `¥${pricePerMillion(row, "upstream_cache_hit_input_cost_yuan_per_million", "upstream_cache_hit_input_cost_micro_cents_per_million").toFixed(6)} / 百万` },
            { title: "上游输入成本（未命中）", render: (row) => `¥${pricePerMillion(row, "upstream_input_cost_yuan_per_million", "upstream_input_cost_micro_cents_per_million").toFixed(6)} / 百万` },
            { title: "上游输出成本", render: (row) => `¥${pricePerMillion(row, "upstream_output_cost_yuan_per_million", "upstream_output_cost_micro_cents_per_million").toFixed(6)} / 百万` },
            { title: "状态", render: (row) => badge(row.is_active) },
            {
              title: "操作",
              render: (row) =>
                `<div class="row-actions">
                  <button class="secondary" data-action="editModel" data-id="${row.id}">编辑</button>
                  <button class="danger" data-action="deleteModel" data-id="${row.id}" data-name="${html(String(row.public_name))}">删除</button>
                </div>`,
            },
          ],
          state.models,
        );

        const channelRows = (state.channels || []).filter((row) => (row.protocol || "openai-compatible") === channelProtocolFilter);
        const openAiChannelCount = (state.channels || []).filter((row) => (row.protocol || "openai-compatible") === "openai-compatible").length;
        const claudeChannelCount = (state.channels || []).filter((row) => row.protocol === "anthropic").length;
        document.querySelectorAll("[data-channel-protocol-filter]").forEach((button) => {
          const protocol = button.dataset.channelProtocolFilter;
          button.classList.toggle("is-active", protocol === channelProtocolFilter);
          const count = protocol === "anthropic" ? claudeChannelCount : openAiChannelCount;
          button.textContent = `${channelProtocolShortLabel(protocol)}（${count}）`;
        });
        $("channelProtocolHint").textContent = `当前显示 ${protocolLabel(channelProtocolFilter)} 渠道，另一种协议请用右侧切换查看。`;
        $("channelsTable").innerHTML = table(
          [
            {
              title: "渠道",
              render: (row) =>
                `<div class="key-meta">
                  <strong>${html(row.name)}</strong><br />
                  <span class="muted">#${html(row.id)} / ${html(providerLabel(row.provider))} / ${html(protocolLabel(row.protocol))}</span><br />
                  <span class="muted channel-url">${html(row.base_url)}</span>
                </div>`,
            },
            {
              title: "Key",
              render: (row) =>
                row.full_api_key
                  ? `<div class="key-cell"><div class="copy-box">${html(row.full_api_key)}</div></div>`
                  : row.api_key_status_message
                    ? `<span class="muted">${html(row.api_key_status_message)}</span>`
                    : html(row.api_key_preview || "未配置"),
            },
            {
              title: "模型",
              render: (row) => html(row.models || "不限"),
            },
            {
              title: "状态",
              render: (row) =>
                `<div class="limit-meta">
                  ${badge(row.is_active)}
                  <span class="muted">优先级：</span>${html(row.priority)}<br />
                  <span class="muted">健康：</span>${html(channelHealthText(row))}<br />
                  <span class="muted">时间：</span>${dateShort(row.last_test_at)}<br />
                  <span class="muted">结果：</span><span class="channel-result">${html(row.last_test_message || "-")}</span>
                </div>`,
            },
            {
              title: "操作",
              render: (row) =>
                `<div class="row-actions">
                  <button class="secondary" data-action="editChannel" data-id="${row.id}">编辑</button>
                  <button class="secondary" data-action="testChannel" data-id="${row.id}">测试</button>
                  <button class="${row.is_active ? "danger" : "secondary"}" data-action="toggleChannel" data-id="${row.id}" data-active="${row.is_active ? 0 : 1}">${row.is_active ? "禁用" : "启用"}</button>
                  <button class="danger" data-action="deleteChannel" data-id="${row.id}" data-name="${html(String(row.name))}">删除</button>
                </div>`,
            },
          ],
          channelRows,
        );

        $("announcementsTable").innerHTML = table(
          [
            { title: "时间", render: (row) => dateShort(row.created_at) },
            { title: "标题", key: "title" },
            { title: "内容", render: (row) => html(row.content || "-") },
            { title: "状态", render: (row) => badge(row.is_active) },
            {
              title: "操作",
              render: (row) =>
                `<div class="row-actions">
                  <button class="${row.is_active ? "danger" : "secondary"}" data-action="toggleAnnouncement" data-id="${row.id}" data-active="${row.is_active ? 0 : 1}">${row.is_active ? "禁用" : "启用"}</button>
                  <button class="danger" data-action="deleteAnnouncement" data-id="${row.id}" data-title="${html(String(row.title))}">删除</button>
                </div>`,
            },
          ],
          state.announcements || [],
        );

        $("feedbackTable").innerHTML = table(
          [
            { title: "时间", render: (row) => dateShort(row.created_at) },
            { title: "客户", key: "customer_name" },
            { title: "类型", key: "type" },
            { title: "标题", key: "subject" },
            { title: "内容", render: (row) => html(row.content || "-") },
            { title: "状态", render: (row) => feedbackStatusBadge(row.status) },
            {
              title: "操作",
              render: (row) =>
                `<div class="row-actions">
                  ${
                    row.status === "closed"
                      ? `<button class="secondary" data-action="setFeedbackStatus" data-id="${row.id}" data-status="open">重新打开</button>`
                      : `<button class="secondary" data-action="setFeedbackStatus" data-id="${row.id}" data-status="completed">处理完成</button>
                         <button class="danger" data-action="setFeedbackStatus" data-id="${row.id}" data-status="closed">关闭</button>`
                  }
                </div>`,
            },
          ],
          state.feedback || [],
        );

        $("modelStatsTable").innerHTML = table(
          [
            { title: "模型", key: "model_name" },
            { title: "调用", key: "total_calls" },
            { title: "成功", key: "succeeded_calls" },
            { title: "Token 明细", render: tokenBreakdown },
            { title: "Token", key: "total_tokens" },
            { title: "收入", render: (row) => yuan(row.revenue_cents) },
            { title: "成本", render: (row) => yuanText(row.cost_yuan) },
            { title: "毛利", render: (row) => yuanText(row.profit_yuan) },
            { title: "毛利率", render: (row) => row.profit_rate_percent == null ? "-" : `${row.profit_rate_percent}%` },
          ],
          state.modelStats || [],
        );

        $("customerStatsTable").innerHTML = table(
          [
            { title: "客户", key: "customer_name" },
            { title: "调用", key: "total_calls" },
            { title: "成功", key: "succeeded_calls" },
            { title: "失败", key: "failed_calls" },
            { title: "Token 明细", render: tokenBreakdown },
            { title: "总 Token", key: "total_tokens" },
            { title: "收入", render: (row) => yuan(row.revenue_cents) },
            { title: "成本", render: (row) => yuanText(row.cost_yuan) },
            { title: "毛利", render: (row) => yuanText(row.profit_yuan) },
            { title: "毛利率", render: (row) => row.profit_rate_percent == null ? "-" : `${row.profit_rate_percent}%` },
            { title: "余额", render: (row) => yuan(row.balance_cents) },
          ],
          state.customerStats || [],
        );

        $("rechargeRequestsTable").innerHTML = table(
          [
            { title: "时间", render: (row) => dateShort(row.created_at) },
            { title: "客户", key: "customer_name" },
            { title: "金额", render: (row) => yuan(row.amount_cents) },
            { title: "状态", render: (row) => rechargeRequestStatusBadge(row.status) },
            { title: "备注", render: (row) => html(row.note || "-") },
            { title: "审核备注", render: (row) => html(row.admin_note || "-") },
            { title: "审核人", render: (row) => html(row.reviewed_by || "-") },
            { title: "审核时间", render: (row) => dateShort(row.reviewed_at) },
            {
              title: "操作",
              render: (row) =>
                row.status === "pending"
                  ? `<div class="row-actions">
                      <button class="secondary" data-action="reviewRechargeRequest" data-id="${row.id}" data-status="approved">通过</button>
                      <button class="danger" data-action="reviewRechargeRequest" data-id="${row.id}" data-status="rejected">拒绝</button>
                    </div>`
                  : '<span class="muted">已处理</span>',
            },
          ],
          state.rechargeRequests || [],
        );

        $("logsTable").innerHTML = table(
          [
            { title: "时间", render: (row) => dateShort(row.created_at) },
            { title: "客户", key: "customer_name" },
            { title: "模型", key: "model_name" },
            { title: "渠道", render: (row) => html(row.upstream_channel_name || "-") },
            { title: "状态", key: "status" },
            { title: "HTTP", render: (row) => row.http_status || "-" },
            { title: "Token 明细", render: tokenBreakdown },
            { title: "Token", render: (row) => row.total_tokens || "-" },
            { title: "扣费", render: (row) => (row.cost_cents == null ? "-" : yuan(row.cost_cents)) },
            { title: "错误", render: (row) => html(row.error_message || "-") },
          ],
          state.logs,
        );

        $("ledgerTable").innerHTML = table(
          [
            { title: "时间", render: (row) => dateShort(row.created_at) },
            { title: "客户", key: "customer_name" },
            { title: "类型", key: "type" },
            { title: "金额", render: (row) => yuan(row.amount_cents) },
            { title: "余额", render: (row) => yuan(row.balance_after_cents) },
            { title: "备注", key: "note" },
          ],
          state.ledger,
        );

        $("operationLogsTable").innerHTML = table(
          [
            { title: "时间", render: (row) => dateShort(row.created_at) },
            { title: "管理员", key: "admin_username" },
            { title: "操作", render: (row) => actionName(row.action) },
            { title: "对象", render: (row) => row.target_type ? `${html(row.target_type)} #${html(row.target_id || "-")}` : "-" },
            { title: "详情", render: (row) => html(row.details || "-") },
            { title: "IP", render: (row) => html(row.ip || "-") },
          ],
          state.operationLogs || [],
        );
        showAdminPage(currentAdminPage);
      }

      async function refreshWithFeedback() {
        $("refreshBtn").disabled = true;
        $("refreshBtn").textContent = "刷新中...";
        $("refreshStatus").classList.remove("hidden", "error");
        $("refreshStatus").textContent = "正在刷新";
        try {
          await refresh();
          $("refreshStatus").textContent = `已刷新 ${new Date().toLocaleTimeString()}`;
        } catch (error) {
          $("refreshStatus").classList.add("error");
          $("refreshStatus").textContent = `刷新失败：${error.message}`;
        } finally {
          $("refreshBtn").disabled = false;
          $("refreshBtn").textContent = "刷新";
        }
      }

      async function boot() {
        const me = await api("/admin/api/me");
        currentUser = me.username || "";
        $("headerMeta").textContent = me.loggedIn ? `当前管理员：${currentUser}` : "本地 neime api 运营面板";
        $("profileUsername").value = currentUser;
        $("loginPanel").classList.toggle("hidden", me.loggedIn);
        $("appPanel").classList.toggle("hidden", !me.loggedIn);
        $("logoutBtn").classList.toggle("hidden", !me.loggedIn);
        $("refreshBtn").classList.toggle("hidden", !me.loggedIn);
        $("backupBtn").classList.toggle("hidden", !me.loggedIn);
        $("refreshStatus").classList.toggle("hidden", !me.loggedIn);
        const warnings = me.securityWarnings || [];
        $("securityWarnings").classList.toggle("hidden", !me.loggedIn || !warnings.length);
        $("securityWarnings").innerHTML = warnings.length
          ? `<strong>安全提示：</strong>${warnings.map((item) => `<div>${html(item)}</div>`).join("")}`
          : "";
        if (me.loggedIn) {
          showAdminPage(currentAdminPage);
          await refresh();
          showAdminPage(currentAdminPage);
        }
      }

      $("loginBtn").onclick = async () => {
        $("loginStatus").textContent = "";
        try {
          await api("/admin/api/login", {
            method: "POST",
            body: JSON.stringify({
              username: $("username").value,
              password: $("password").value,
            }),
          });
          await boot();
        } catch (error) {
          $("loginStatus").textContent = error.message;
        }
      };

      $("refreshBtn").onclick = refreshWithFeedback;
      document.querySelectorAll("[data-admin-nav]").forEach((link) => {
        link.onclick = (event) => {
          event.preventDefault();
          showAdminPage(link.dataset.adminNav);
        };
      });

      $("backupBtn").onclick = async () => {
        const confirmed = await showConfirm(
          "数据库备份包含客户、余额、Key 密文和调用记录等敏感数据。确定下载吗？",
          "下载数据库备份",
        );
        if (!confirmed) return;

        const response = await fetch("/admin/api/backup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ confirm: "DOWNLOAD_BACKUP" }),
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          await showAlert(typeof data.error === "string" ? data.error : "备份下载失败");
          return;
        }
        const blob = await response.blob();
        const disposition = response.headers.get("content-disposition") || "";
        const match = disposition.match(/filename="?([^"]+)"?/i);
        const filename = match?.[1] || "api-relay-backup.sqlite";
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.click();
        URL.revokeObjectURL(url);
      };

      $("applyFiltersBtn").onclick = async () => {
        $("filterStatus").textContent = "筛选已应用";
        await refresh();
      };

      $("clearFiltersBtn").onclick = async () => {
        $("customerSearch").value = "";
        $("startDate").value = "";
        $("endDate").value = "";
        $("filterStatus").textContent = "筛选已清空";
        await refresh();
      };

      $("customerSearch").addEventListener("keydown", async (event) => {
        if (event.key === "Enter") {
          $("filterStatus").textContent = "筛选已应用";
          await refresh();
        }
      });

      $("logoutBtn").onclick = async () => {
        await api("/admin/api/logout", { method: "POST", body: "{}" });
        location.reload();
      };

      $("exportLogsBtn").onclick = () => {
        exportCsv(
          "call-logs.csv",
          [
            { title: "时间", value: (row) => dateShort(row.created_at) },
            { title: "客户", key: "customer_name" },
            { title: "模型", key: "model_name" },
            { title: "渠道", key: "upstream_channel_name" },
            { title: "状态", key: "status" },
            { title: "HTTP", key: "http_status" },
            { title: "Token 明细", value: tokenBreakdown },
            { title: "Token", key: "total_tokens" },
            { title: "扣费(元)", value: (row) => (Number(row.cost_cents || 0) / 100).toFixed(2) },
            { title: "错误", key: "error_message" },
          ],
          state.logs,
        );
      };

      $("exportLedgerBtn").onclick = () => {
        exportCsv(
          "balance-ledger.csv",
          [
            { title: "时间", value: (row) => dateShort(row.created_at) },
            { title: "客户", key: "customer_name" },
            { title: "类型", key: "type" },
            { title: "金额(元)", value: (row) => (Number(row.amount_cents || 0) / 100).toFixed(2) },
            { title: "余额(元)", value: (row) => (Number(row.balance_after_cents || 0) / 100).toFixed(2) },
            { title: "备注", key: "note" },
          ],
          state.ledger,
        );
      };

      $("exportCustomerStatsBtn").onclick = () => {
        exportCsv(
          "customer-finance.csv",
          [
            { title: "客户", key: "customer_name" },
            { title: "调用", key: "total_calls" },
            { title: "成功", key: "succeeded_calls" },
            { title: "失败", key: "failed_calls" },
            { title: "Token 明细", value: tokenBreakdown },
            { title: "总 Token", key: "total_tokens" },
            { title: "收入(元)", value: (row) => (Number(row.revenue_cents || 0) / 100).toFixed(2) },
            { title: "成本(元)", key: "cost_yuan" },
            { title: "毛利(元)", key: "profit_yuan" },
            { title: "毛利率", value: (row) => row.profit_rate_percent == null ? "" : `${row.profit_rate_percent}%` },
            { title: "余额(元)", value: (row) => (Number(row.balance_cents || 0) / 100).toFixed(2) },
          ],
          state.customerStats || [],
        );
      };

      $("closeCustomerDetailBtn").onclick = () => {
        $("customerDetailPanel").classList.add("hidden");
        currentDetailCustomerId = null;
        currentCustomerDetail = null;
      };

      $("saveCustomerLoginBtn").onclick = async () => {
        if (!currentDetailCustomerId) return;
        $("customerLoginStatus").classList.remove("error");
        $("customerLoginStatus").textContent = "";
        try {
          await api(`/admin/api/customers/${currentDetailCustomerId}/login`, {
            method: "POST",
            body: JSON.stringify({
              loginUsername: $("detailLoginUsername").value,
              loginPassword: $("detailLoginPassword").value,
            }),
          });
          $("detailLoginPassword").value = "";
          $("customerLoginStatus").textContent = "客户登录账号已保存";
          await refresh();
          await showCustomerDetail(currentDetailCustomerId);
        } catch (error) {
          $("customerLoginStatus").classList.add("error");
          $("customerLoginStatus").textContent = error.message;
        }
      };

      $("toggleCustomerLoginFrozenBtn").onclick = async () => {
        if (!currentDetailCustomerId) return;
        const customer = state.customers.find((item) => item.id === currentDetailCustomerId);
        const nextFrozen = !Boolean(customer?.login_frozen);
        const confirmed = await showConfirm(
          nextFrozen
            ? "确定冻结这个客户的客户中心登录吗？冻结后客户不能再登录客户中心，但余额、Key、日志和流水都会保留。"
            : "确定解冻这个客户的客户中心登录吗？解冻后客户可以继续用原账号密码登录客户中心。",
          nextFrozen ? "冻结客户中心登录" : "解冻客户中心登录",
        );
        if (!confirmed) return;
        $("customerLoginStatus").classList.remove("error");
        $("customerLoginStatus").textContent = "";
        try {
          await api(`/admin/api/customers/${currentDetailCustomerId}/login/freeze`, {
            method: "POST",
            body: JSON.stringify({ frozen: nextFrozen }),
          });
          $("customerLoginStatus").textContent = nextFrozen
            ? "客户中心登录已冻结"
            : "客户中心登录已解冻";
          await refresh();
          await showCustomerDetail(currentDetailCustomerId);
        } catch (error) {
          $("customerLoginStatus").classList.add("error");
          $("customerLoginStatus").textContent = error.message;
        }
      };

      $("deleteCustomerBtn").onclick = async () => {
        if (!currentDetailCustomerId || !currentCustomerDetail?.customer) return;
        const customer = currentCustomerDetail.customer;
        const confirmed = await showConfirm(
          `确定删除客户「${customer.name}」吗？这会同步删除该客户的 Key、预扣费记录、余额流水、调用日志、反馈、充值申请和关联管理员审计记录，且不可恢复。`,
          "删除客户",
        );
        if (!confirmed) return;
        $("customerDeleteStatus").classList.remove("error");
        $("customerDeleteStatus").textContent = "";
        try {
          await api(`/admin/api/customers/${currentDetailCustomerId}/delete`, {
            method: "POST",
            body: "{}",
          });
          $("customerDeleteStatus").textContent = "客户已删除";
          $("customerDetailPanel").classList.add("hidden");
          currentCustomerDetail = null;
          currentDetailCustomerId = null;
          await refresh();
        } catch (error) {
          $("customerDeleteStatus").classList.add("error");
          $("customerDeleteStatus").textContent = error.message;
        }
      };

      $("saveCustomerGroupForCustomerBtn").onclick = async () => {
        if (!currentDetailCustomerId) return;
        $("customerGroupDetailStatus").textContent = "";
        $("customerGroupDetailStatus").classList.remove("error");
        try {
          await api(`/admin/api/customers/${currentDetailCustomerId}/group`, {
            method: "POST",
            body: JSON.stringify({ groupId: Number($("detailCustomerGroup").value || 1) }),
          });
          $("customerGroupDetailStatus").textContent = "客户分组已保存";
          await refresh();
          await showCustomerDetail(currentDetailCustomerId);
        } catch (error) {
          $("customerGroupDetailStatus").classList.add("error");
          $("customerGroupDetailStatus").textContent = error.message;
        }
      };

      $("saveProfileBtn").onclick = async () => {
        $("profileStatus").textContent = "";
        $("profileStatus").classList.remove("error");
        try {
          const result = await api("/admin/api/profile", {
            method: "POST",
            body: JSON.stringify({
              username: $("profileUsername").value,
              currentPassword: $("profileCurrentPassword").value,
              newPassword: $("profileNewPassword").value,
              confirmPassword: $("profileConfirmPassword").value,
            }),
          });
          currentUser = result.username;
          $("profileCurrentPassword").value = "";
          $("profileNewPassword").value = "";
          $("profileConfirmPassword").value = "";
          $("profileStatus").textContent = "管理员账号已保存";
          await boot();
        } catch (error) {
          $("profileStatus").classList.add("error");
          $("profileStatus").textContent = error.message;
        }
      };

      $("savePaymentSettingsBtn").onclick = async () => {
        $("paymentSettingsStatus").textContent = "";
        $("paymentSettingsStatus").classList.remove("error");
        try {
          await api("/admin/api/payment-settings", {
            method: "POST",
            body: JSON.stringify({
              method: $("paymentMethod").value,
              payeeName: $("paymentPayeeName").value,
              accountInfo: $("paymentAccountInfo").value,
              qrImageUrl: $("paymentQrImageUrl").value,
              instructions: $("paymentInstructions").value,
              minRechargeYuan: $("paymentMinRecharge").value || "0",
              isActive: $("paymentActive").value === "1",
            }),
          });
          $("paymentSettingsStatus").textContent = "支付设置已保存";
          await refresh();
        } catch (error) {
          $("paymentSettingsStatus").classList.add("error");
          $("paymentSettingsStatus").textContent = error.message;
        }
      };

      $("createCustomerBtn").onclick = async () => {
        $("customerStatus").textContent = "";
        try {
          await api("/admin/api/customers", {
            method: "POST",
            body: JSON.stringify({
              name: $("customerName").value,
              loginUsername: $("customerLoginUsername").value,
              loginPassword: $("customerLoginPassword").value,
              groupId: Number($("customerGroup").value || 1),
            }),
          });
          $("customerName").value = "";
          $("customerLoginUsername").value = "";
          $("customerLoginPassword").value = "";
          $("customerStatus").textContent = "客户已创建";
          await refresh();
        } catch (error) {
          $("customerStatus").textContent = error.message;
        }
      };

      let editingCustomerGroupId = null;

      $("newCustomerGroupBtn").onclick = () => {
        editingCustomerGroupId = null;
        $("customerGroupName").value = "";
        $("customerGroupMultiplier").value = "1";
        $("customerGroupDefault").value = "0";
        $("customerGroupStatus").textContent = "";
        $("customerGroupName").focus();
      };

      $("saveCustomerGroupBtn").onclick = async () => {
        $("customerGroupStatus").textContent = "";
        $("customerGroupStatus").classList.remove("error");
        try {
          await api("/admin/api/customer-groups", {
            method: "POST",
            body: JSON.stringify({
              id: editingCustomerGroupId,
              name: $("customerGroupName").value,
              priceMultiplier: $("customerGroupMultiplier").value || "1",
              isDefault: $("customerGroupDefault").value === "1",
            }),
          });
          $("customerGroupStatus").textContent = "客户分组已保存";
          editingCustomerGroupId = null;
          await refresh();
          showAdminPage("customers");
        } catch (error) {
          $("customerGroupStatus").classList.add("error");
          $("customerGroupStatus").textContent = error.message;
        }
      };

      $("rechargeBtn").onclick = async () => {
        $("rechargeStatus").textContent = "";
        try {
          await api(`/admin/api/customers/${$("rechargeCustomer").value}/recharge`, {
            method: "POST",
            body: JSON.stringify({
              amount: $("rechargeAmount").value,
              note: $("rechargeNote").value || "手动充值",
            }),
          });
          $("rechargeAmount").value = "";
          $("rechargeStatus").textContent = "充值完成";
          await refresh();
        } catch (error) {
          $("rechargeStatus").textContent = error.message;
        }
      };

      $("createKeyBtn").onclick = async () => {
        $("keyStatus").textContent = "";
        $("newKeyBox").classList.add("hidden");
        try {
          const result = await api(`/admin/api/customers/${$("keyCustomer").value}/keys`, {
            method: "POST",
            body: JSON.stringify({ name: $("keyName").value || "默认 Key" }),
          });
          $("newKeyBox").textContent = result.apiKey;
          $("newKeyBox").classList.remove("hidden");
          $("keyStatus").textContent = "请立刻保存这个 Key，刷新后不会再显示明文。";
          await refresh();
        } catch (error) {
          $("keyStatus").textContent = error.message;
        }
      };

      $("newModelBtn").onclick = () => {
        $("modelPublicName").value = "";
        $("modelUpstreamName").value = "";
        $("modelProvider").value = "deepseek";
        $("cacheHitInputPrice").value = "";
        $("inputPrice").value = "";
        $("outputPrice").value = "";
        $("upstreamCacheHitInputCost").value = "";
        $("upstreamInputCost").value = "";
        $("upstreamOutputCost").value = "";
        $("modelActive").value = "1";
        $("modelPublicName").focus();
      };

      $("newChannelBtn").onclick = () => {
        editingChannelId = null;
        $("channelName").value = "";
        $("channelProvider").value = "deepseek";
        $("channelProtocol").value = channelProtocolFilter;
        $("channelBaseUrl").value = providerBaseUrls.deepseek;
        $("channelApiKey").value = "";
        $("channelModels").value = "";
        $("channelPriority").value = "0";
        $("channelActive").value = "1";
        $("channelStatus").classList.remove("error");
        $("channelStatus").textContent = "新建渠道时需要填写 API Key。";
        $("channelName").focus();
      };

      $("channelProvider").onchange = () => {
        const suggested = providerBaseUrls[$("channelProvider").value];
        if (suggested && (!$("channelBaseUrl").value || Object.values(providerBaseUrls).includes($("channelBaseUrl").value))) {
          $("channelBaseUrl").value = suggested;
        }
      };

      document.querySelectorAll("[data-channel-protocol-filter]").forEach((button) => {
        button.onclick = () => {
          channelProtocolFilter = button.dataset.channelProtocolFilter || "openai-compatible";
          $("channelProtocol").value = channelProtocolFilter;
          $("channelStatus").classList.remove("error");
          $("channelStatus").textContent = `已切换到 ${protocolLabel(channelProtocolFilter)} 渠道。`;
          refresh();
        };
      });

      $("testAllChannelsBtn").onclick = async () => {
        $("channelStatus").classList.remove("error");
        $("channelStatus").textContent = "正在测试全部启用渠道...";
        $("testAllChannelsBtn").disabled = true;
        try {
          const result = await api("/admin/api/channels/test-all", {
            method: "POST",
            body: "{}",
          });
          $("channelStatus").textContent = `测试完成：共 ${result.total} 个，成功 ${result.succeeded} 个，失败 ${result.failed} 个`;
          await refresh();
          showAdminPage("channels");
        } catch (error) {
          $("channelStatus").classList.add("error");
          $("channelStatus").textContent = error.message;
          await refresh();
          showAdminPage("channels");
        } finally {
          $("testAllChannelsBtn").disabled = false;
        }
      };

      $("saveChannelMonitorBtn").onclick = async () => {
        $("channelMonitorStatus").classList.remove("error");
        $("channelMonitorStatus").textContent = "";
        try {
          await api("/admin/api/channel-monitor-settings", {
            method: "POST",
            body: JSON.stringify({
              enabled: $("channelMonitorEnabled").value === "1",
              intervalMinutes: Number($("channelMonitorInterval").value || 5),
            }),
          });
          $("channelMonitorStatus").textContent = "渠道自动检测设置已保存";
          await refresh();
          showAdminPage("channels");
        } catch (error) {
          $("channelMonitorStatus").classList.add("error");
          $("channelMonitorStatus").textContent = error.message;
        }
      };

      $("createAnnouncementBtn").onclick = async () => {
        $("announcementStatus").classList.remove("error");
        $("announcementStatus").textContent = "";
        try {
          await api("/admin/api/announcements", {
            method: "POST",
            body: JSON.stringify({
              title: $("announcementTitle").value,
              content: $("announcementContent").value,
              isActive: $("announcementActive").value === "1",
            }),
          });
          $("announcementTitle").value = "";
          $("announcementContent").value = "";
          $("announcementActive").value = "1";
          $("announcementStatus").textContent = "公告已发布";
          await refresh();
        } catch (error) {
          $("announcementStatus").classList.add("error");
          $("announcementStatus").textContent = error.message;
        }
      };

      const toggleAnnouncement = async (id, active) => {
        await api(`/admin/api/announcements/${id}/toggle`, {
          method: "POST",
          body: JSON.stringify({ active: Boolean(active) }),
        });
        await refresh();
      };

      const deleteAnnouncement = async (id, title) => {
        const confirmed = await showConfirm(
          `确定删除公告“${title}”吗？删除后用户端不会再看到这条公告。`,
          "删除公告",
        );
        if (!confirmed) return;
        await api(`/admin/api/announcements/${id}/delete`, {
          method: "POST",
          body: JSON.stringify({}),
        });
        await refresh();
      };

      const setFeedbackStatus = async (id, status) => {
        await api(`/admin/api/feedback/${id}/status`, {
          method: "POST",
          body: JSON.stringify({ status }),
        });
        await refresh();
      };

      const reviewRechargeRequest = async (id, status) => {
        const approved = status === "approved";
        const note = await showInput(
          approved
            ? "确认通过这笔充值申请吗？通过后会立即增加客户余额。"
            : "确认拒绝这笔充值申请吗？拒绝后不会入账。",
          "",
          "审核备注（可选）",
          approved ? "通过充值申请" : "拒绝充值申请",
        );
        if (note === null) return;
        await api(`/admin/api/recharge-requests/${id}/status`, {
          method: "POST",
          body: JSON.stringify({ status, adminNote: note }),
        });
        await refresh();
        showAdminPage("finance");
      };

      $("saveChannelBtn").onclick = async () => {
        $("channelStatus").classList.remove("error");
        $("channelStatus").textContent = "";
        try {
          await api("/admin/api/channels", {
            method: "POST",
            body: JSON.stringify({
              id: editingChannelId,
              name: $("channelName").value,
              provider: $("channelProvider").value,
              protocol: $("channelProtocol").value,
              baseUrl: $("channelBaseUrl").value,
              apiKey: $("channelApiKey").value,
              models: $("channelModels").value,
              priority: Number($("channelPriority").value || 0),
              isActive: $("channelActive").value === "1",
            }),
          });
          $("channelApiKey").value = "";
          $("channelStatus").textContent = "渠道已保存";
          editingChannelId = null;
          await refresh();
          showAdminPage("channels");
        } catch (error) {
          $("channelStatus").classList.add("error");
          $("channelStatus").textContent = error.message;
        }
      };

      $("saveModelBtn").onclick = async () => {
        $("modelStatus").textContent = "";
        try {
          await api("/admin/api/models", {
            method: "POST",
            body: JSON.stringify({
              publicName: $("modelPublicName").value,
              upstreamName: $("modelUpstreamName").value,
              provider: $("modelProvider").value,
              cacheHitInputPriceYuan: $("cacheHitInputPrice").value,
              inputPriceYuan: $("inputPrice").value,
              outputPriceYuan: $("outputPrice").value,
              upstreamCacheHitInputCostYuan: $("upstreamCacheHitInputCost").value || "0",
              upstreamInputCostYuan: $("upstreamInputCost").value || "0",
              upstreamOutputCostYuan: $("upstreamOutputCost").value || "0",
              isActive: $("modelActive").value === "1",
            }),
          });
          $("modelStatus").textContent = "模型已保存";
          await refresh();
        } catch (error) {
          $("modelStatus").textContent = error.message;
        }
      };

      const deleteModel = async (id, name) => {
        const confirmed = await showConfirm(
          `确定删除模型「${name}」吗？如果已有历史调用记录，系统会隐藏并禁用它，历史账单仍会保留。`,
          "删除模型",
        );
        if (!confirmed) return;
        const result = await api(`/admin/api/models/${id}/delete`, { method: "POST", body: "{}" });
        await showAlert(result.mode === "soft" ? "模型已隐藏并禁用，历史记录已保留" : "模型已删除");
        await refresh();
        showAdminPage("models");
      };

      ["calcModel", "calcCustomerGroup", "calcCacheHitTokens", "calcCacheMissTokens", "calcCompletionTokens"].forEach((id) => {
        $(id).addEventListener("input", renderPriceCalculator);
        $(id).addEventListener("change", renderPriceCalculator);
      });

      const quickRecharge = (customerId) => {
        showAdminPage("customers");
        $("rechargeCustomer").value = String(customerId);
        $("rechargeAmount").focus();
      };

      const quickKey = (customerId) => {
        showAdminPage("customers");
        $("keyCustomer").value = String(customerId);
        $("keyName").focus();
      };

      function renderCustomerDetailLedger() {
        const detail = currentCustomerDetail;
        if (!detail) return;
        const columns = [
          { title: "时间", render: (row) => dateShort(row.created_at) },
          { title: "类型", key: "type" },
          { title: "金额", render: (row) => yuan(row.amount_cents) },
          { title: "余额", render: (row) => yuan(row.balance_after_cents) },
        ];
        const page = pageRows(detail.ledger, customerDetailPagination.ledger);
        customerDetailPagination.ledger = page.page;
        $("customerLedgerTable").innerHTML = table(columns, page.rows);
        $("customerLedgerPager").innerHTML = pagerHtml("ledger", page.page, page.totalPages, page.total);
      }

      function renderCustomerDetailLogs() {
        const detail = currentCustomerDetail;
        if (!detail) return;
        const columns = [
          { title: "时间", render: (row) => dateShort(row.created_at) },
          { title: "模型", key: "model_name" },
          { title: "渠道", render: (row) => html(row.upstream_channel_name || "-") },
          { title: "状态", key: "status" },
          { title: "Token 明细", render: tokenBreakdown },
          { title: "Token", render: (row) => row.total_tokens || "-" },
          { title: "扣费", render: (row) => row.cost_cents == null ? "-" : yuan(row.cost_cents) },
          { title: "错误", render: (row) => html(row.error_message || "-") },
        ];
        const page = pageRows(detail.logs, customerDetailPagination.logs);
        customerDetailPagination.logs = page.page;
        $("customerLogsTable").innerHTML = table(columns, page.rows);
        $("customerLogsPager").innerHTML = pagerHtml("logs", page.page, page.totalPages, page.total);
      }

      const changeCustomerDetailPage = (type, page) => {
        if (type === "ledger") {
          customerDetailPagination.ledger = page;
          renderCustomerDetailLedger();
        }
        if (type === "logs") {
          customerDetailPagination.logs = page;
          renderCustomerDetailLogs();
        }
      };

      const showCustomerDetail = async (customerId) => {
        showAdminPage("customers");
        const detail = await api(`/admin/api/customers/${customerId}/detail`);
        currentDetailCustomerId = customerId;
        currentCustomerDetail = detail;
        customerDetailPagination.ledger = 1;
        customerDetailPagination.logs = 1;
        $("customerDetailPanel").classList.remove("hidden");
        $("customerDetailTitle").textContent = `客户详情：${detail.customer.name}`;
        $("customerDetailMeta").textContent = `余额 ${yuan(detail.customer.balance_cents)} / 冻结 ${yuan(detail.customer.frozen_cents)} / 登录账号 ${detail.customer.login_username || "未开通"} / 客户中心 ${detail.customer.login_username ? (detail.customer.login_frozen ? "已冻结" : "可登录") : "未开通"} / 最后登录 ${dateShort(detail.customer.last_login_at)}`;
        $("detailLoginUsername").value = detail.customer.login_username || "";
        $("detailLoginPassword").value = "";
        $("detailCustomerGroup").innerHTML = customerGroupOptions(detail.customer.group_id);
        $("toggleCustomerLoginFrozenBtn").disabled = !detail.customer.login_username;
        $("toggleCustomerLoginFrozenBtn").textContent = detail.customer.login_frozen
          ? "解冻客户中心登录"
          : "冻结客户中心登录";
        $("toggleCustomerLoginFrozenBtn").classList.toggle("danger", !detail.customer.login_frozen);
        $("toggleCustomerLoginFrozenBtn").classList.toggle("secondary", Boolean(detail.customer.login_frozen));
        $("customerLoginStatus").textContent = detail.customer.login_username
          ? detail.customer.login_frozen
            ? "客户中心登录已冻结。可解冻，或填写新密码后保存。"
            : "填写新密码后保存即可重置客户密码。"
          : "填写登录账号和密码后保存，即可开通客户登录。";
        $("customerLoginStatus").classList.remove("error");
        $("customerDeleteStatus").textContent = "";
        $("customerDeleteStatus").classList.remove("error");
        $("customerStatsGrid").innerHTML = [
          ["调用次数", detail.usage.total_calls || 0],
          ["成功调用", detail.usage.succeeded_calls || 0],
          ["失败调用", detail.usage.failed_calls || 0],
          ["累计 Token", detail.usage.total_tokens || 0],
          ["累计扣费", yuan(detail.usage.total_cost_cents)],
          ["累计充值", yuan(detail.finance.total_recharge_cents)],
          ["上游成本", yuanText(detail.usage.upstream_cost_yuan)],
          ["累计毛利", yuanText(detail.usage.profit_yuan)],
          ["毛利率", detail.usage.profit_rate_percent == null ? "-" : `${detail.usage.profit_rate_percent}%`],
          ["Key", `${detail.keyStats.active_keys || 0}/${detail.keyStats.total_keys || 0}`],
          ["客户中心", detail.customer.login_username ? (detail.customer.login_frozen ? "已冻结" : "可登录") : "未开通"],
          ["客户分组", `${detail.customer.group_name || "默认分组"} / ${multiplierText(detail.customer.price_multiplier_bps)}x`],
        ]
          .map(
            ([label, value]) =>
              `<div class="stat"><div class="label">${html(label)}</div><div class="value">${html(value)}</div></div>`,
          )
          .join("");

        $("customerKeysTable").innerHTML = table(
          [
            {
              title: "Key 信息",
              render: (row) =>
                `<div class="key-meta">
                  <strong>${html(row.name)}</strong><br />
                  <span class="muted">${html(row.key_preview)}</span>
                </div>`,
            },
            {
              title: "完整 Key",
              render: (row) => row.full_key ? `<div class="key-cell"><div class="copy-box">${html(row.full_key)}</div></div>` : '<span class="muted">旧 Key 无法恢复</span>',
            },
            {
              title: "状态与限制",
              render: (row) =>
                `<div class="limit-meta">
                  ${badge(row.is_active)}
                  <span class="muted">限速：</span>${
                    Number(row.rate_limit_per_minute || 0) > 0
                      ? `${row.rate_limit_per_minute} 次/分钟`
                      : "不限速"
                  }<br />
                  <span class="muted">额度：</span><br />${keyQuotaLines(row)}<br />
                  <span class="muted">模型：</span>${html(row.allowed_models || "不限")}<br />
                  <span class="muted">输出：</span>${Number(row.max_tokens_limit || 0) > 0 ? row.max_tokens_limit : "不限"}
                </div>`,
            },
          ],
          detail.keys,
        );

        renderCustomerDetailLedger();
        renderCustomerDetailLogs();
        $("customerDetailPanel").scrollIntoView({ behavior: "smooth", block: "start" });
      };

      const editCustomerGroup = (id) => {
        const group = (state.customerGroups || []).find((item) => item.id === id);
        if (!group) return;
        editingCustomerGroupId = id;
        $("customerGroupName").value = group.name;
        $("customerGroupMultiplier").value = multiplierText(group.price_multiplier_bps);
        $("customerGroupDefault").value = String(group.is_default ? 1 : 0);
        $("customerGroupStatus").textContent = `正在编辑：${group.name}`;
        $("customerGroupName").focus();
      };

      const editModel = (id) => {
        const model = state.models.find((item) => item.id === id);
        if (!model) return;
        showAdminPage("models");
        $("modelPublicName").value = model.public_name;
        $("modelUpstreamName").value = model.upstream_name;
        $("modelProvider").value = model.provider || "deepseek";
        $("cacheHitInputPrice").value = pricePerMillion(model, "cache_hit_input_price_yuan_per_million", "cache_hit_input_price_micro_cents_per_million").toString();
        $("inputPrice").value = pricePerMillion(model, "input_price_yuan_per_million", "input_price_micro_cents_per_million").toString();
        $("outputPrice").value = pricePerMillion(model, "output_price_yuan_per_million", "output_price_micro_cents_per_million").toString();
        $("upstreamCacheHitInputCost").value = pricePerMillion(model, "upstream_cache_hit_input_cost_yuan_per_million", "upstream_cache_hit_input_cost_micro_cents_per_million").toString();
        $("upstreamInputCost").value = pricePerMillion(model, "upstream_input_cost_yuan_per_million", "upstream_input_cost_micro_cents_per_million").toString();
        $("upstreamOutputCost").value = pricePerMillion(model, "upstream_output_cost_yuan_per_million", "upstream_output_cost_micro_cents_per_million").toString();
        $("modelActive").value = model.is_active ? "1" : "0";
        $("modelPublicName").focus();
      };

      const editChannel = (id) => {
        const channel = state.channels.find((item) => item.id === id);
        if (!channel) return;
        editingChannelId = id;
        showAdminPage("channels");
        $("channelName").value = channel.name;
        $("channelProvider").value = channel.provider;
        $("channelProtocol").value = channel.protocol || "openai-compatible";
        $("channelBaseUrl").value = channel.base_url;
        $("channelApiKey").value = channel.full_api_key || "";
        $("channelModels").value = channel.models || "";
        $("channelPriority").value = String(channel.priority || 0);
        $("channelActive").value = channel.is_active ? "1" : "0";
        $("channelStatus").classList.toggle("error", !channel.full_api_key && !!channel.api_key_status_message);
        $("channelStatus").textContent = channel.full_api_key
          ? "已带出当前 API Key，可直接修改后保存。"
          : (channel.api_key_status_message || "旧渠道没有可恢复的完整 API Key，需要重新输入。");
        $("channelName").focus();
      };

      const testChannel = async (id) => {
        const channel = state.channels.find((item) => item.id === id);
        $("channelStatus").classList.remove("error");
        $("channelStatus").textContent = `正在测试 ${channel?.name || "渠道"}...`;
        try {
          const result = await api(`/admin/api/channels/${id}/test`, {
            method: "POST",
            body: "{}",
          });
          $("channelStatus").textContent = result.message || "渠道测试成功";
          await refresh();
          showAdminPage("channels");
        } catch (error) {
          $("channelStatus").classList.add("error");
          $("channelStatus").textContent = error.message;
          await refresh();
          showAdminPage("channels");
        }
      };

      const toggleChannel = async (id, active) => {
        await api(`/admin/api/channels/${id}/toggle`, {
          method: "POST",
          body: JSON.stringify({ active: Boolean(active) }),
        });
        await refresh();
        showAdminPage("channels");
      };

      const deleteChannel = async (id, name) => {
        const confirmed = await showConfirm(
          `确定删除上游渠道「${name}」吗？删除后不会再使用这个渠道转发。`,
          "删除上游渠道",
        );
        if (!confirmed) return;
        await api(`/admin/api/channels/${id}/delete`, { method: "POST", body: "{}" });
        await refresh();
        showAdminPage("channels");
      };

      const toggleCustomer = async (id) => {
        await api(`/admin/api/customers/${id}/toggle`, { method: "POST", body: "{}" });
        await refresh();
      };

      const copyText = async (text) => {
        await navigator.clipboard.writeText(text);
        await showAlert("复制成功");
      };

      const renameKey = async (id, currentName) => {
        const name = await showInput("请输入新的 Key 名称。", currentName, "Key 名称", "重命名 Key");
        if (name === null) return;
        if (!name.trim()) {
          await showAlert("Key 名称不能为空");
          return;
        }
        await api(`/admin/api/keys/${id}/rename`, {
          method: "POST",
          body: JSON.stringify({ name }),
        });
        await refresh();
      };

      const editKeyRateLimit = async (id, currentLimit) => {
        const input = await showInput("请输入每分钟请求上限，0 表示不限速。", String(currentLimit || 0), "每分钟请求上限", "修改 Key 限速");
        if (input === null) return;
        const limit = Number(input);
        if (!Number.isInteger(limit) || limit < 0) {
          await showAlert("请输入大于等于 0 的整数");
          return;
        }
        await api(`/admin/api/keys/${id}/rate-limit`, {
          method: "POST",
          body: JSON.stringify({ rateLimitPerMinute: limit }),
        });
        await refresh();
      };

      const editKeyLimits = async (id) => {
        const key = state.keys.find((item) => item.id === id);
        if (!key) return;
        editingKeyLimitId = id;
        $("keyLimitsTitle").textContent = `#${key.id} / ${key.customer_name} / ${key.name}`;
        $("limitDailyQuota").value = yuanInput(key.daily_quota_cents);
        $("limitMonthlyQuota").value = yuanInput(key.monthly_quota_cents);
        $("limitTotalQuota").value = yuanInput(key.total_quota_cents);
        $("limitAllowedModels").value = key.allowed_models || "";
        $("limitMaxTokens").value = String(key.max_tokens_limit || 0);
        $("keyLimitsStatus").textContent = "0 表示不限；允许模型留空表示不限。";
        $("keyLimitsStatus").classList.remove("error");
        openAnimatedModal($("keyLimitsModal"));
        $("limitDailyQuota").focus();
      };

      function closeKeyLimitsModal() {
        editingKeyLimitId = null;
        closeAnimatedModal($("keyLimitsModal"));
      }

      $("closeKeyLimitsBtn").onclick = closeKeyLimitsModal;
      $("cancelKeyLimitsBtn").onclick = closeKeyLimitsModal;
      $("keyLimitsModal").onclick = (event) => {
        if (event.target === $("keyLimitsModal")) closeKeyLimitsModal();
      };

      $("saveKeyLimitsBtn").onclick = async () => {
        if (!editingKeyLimitId) return;
        $("keyLimitsStatus").classList.remove("error");
        $("keyLimitsStatus").textContent = "";

        const maxTokensLimit = Number($("limitMaxTokens").value || 0);
        if (!Number.isInteger(maxTokensLimit) || maxTokensLimit < 0) {
          $("keyLimitsStatus").classList.add("error");
          $("keyLimitsStatus").textContent = "max_tokens 上限必须是大于等于 0 的整数";
          return;
        }

        try {
          await api(`/admin/api/keys/${editingKeyLimitId}/limits`, {
            method: "POST",
            body: JSON.stringify({
              dailyQuotaYuan: $("limitDailyQuota").value || "0",
              monthlyQuotaYuan: $("limitMonthlyQuota").value || "0",
              totalQuotaYuan: $("limitTotalQuota").value || "0",
              allowedModels: $("limitAllowedModels").value,
              maxTokensLimit,
            }),
          });
          closeKeyLimitsModal();
          await refresh();
        } catch (error) {
          $("keyLimitsStatus").classList.add("error");
          $("keyLimitsStatus").textContent = error.message;
        }
      };

      const toggleKey = async (id, active) => {
        await api(`/admin/api/keys/${id}/toggle`, {
          method: "POST",
          body: JSON.stringify({ active: Boolean(active) }),
        });
        await refresh();
      };

      const deleteKey = async (id, name) => {
        const confirmed = await showConfirm(
          `确定删除 API Key「${name}」吗？删除后这个 Key 会立刻失效。`,
          "删除 Key",
        );
        if (!confirmed) return;
        await api(`/admin/api/keys/${id}/delete`, { method: "POST", body: "{}" });
        await refresh();
      };

      boot().catch((error) => {
        $("loginStatus").textContent = error.message;
      });
    
