const $ = (id) => document.getElementById(id);
      let state = null;
      let currentClientPage = "overview";
      let editingTokenId = null;
      const paging = {
        logs: { page: 1, pageSize: 10 },
        ledger: { page: 1, pageSize: 10 },
      };
      const filters = {
        logs: { status: "", model: "", keyword: "" },
        ledger: { type: "", keyword: "" },
      };

      const clientPages = {
        overview: ["概览", "余额、调用、令牌和快速接入"],
        tokens: ["令牌", "查看自己的 API Key 和使用限制"],
        playground: ["控制台", "直接测试 OpenAI 兼容聊天接口"],
        usage: ["用量日志", "查看最近的接口调用记录"],
        billing: ["余额流水", "查看充值、扣费和退款记录"],
        models: ["模型价格", "查看可用模型和人民币价格"],
        announcements: ["公告", "查看服务维护、价格和模型调整通知"],
        docs: ["接入文档", "按 OpenAI 兼容方式接入"],
        support: ["支持", "提交问题并查看反馈记录"],
        settings: ["账号设置", "修改客户中心登录密码"],
      };

      function bindSidebarWheel() {
        const sidebar = document.querySelector(".client-sidebar");
        const content = document.querySelector(".client-content");
        const main = document.querySelector(".client-main");
        if (!sidebar || !main) return;
        sidebar.addEventListener("wheel", (event) => {
          const target = content && !content.classList.contains("hidden") ? content : main;
          target.scrollTop += event.deltaY;
          event.preventDefault();
        }, { passive: false });
      }

      function html(value) {
        return String(value ?? "")
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
          .replaceAll('"', "&quot;");
      }

      function yuan(cents) {
        return "¥" + (Number(cents || 0) / 100).toFixed(2);
      }

      function yuanInput(cents) {
        return (Number(cents || 0) / 100).toFixed(2);
      }

      function yuanText(value) {
        return "¥" + Number(value || 0).toFixed(6).replace(/\.?0+$/, "");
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

      function numberText(value) {
        return Number(value || 0).toLocaleString("zh-CN");
      }

      function dayKey(value) {
        if (!value) return "";
        return String(value).slice(0, 10);
      }

      function badge(active, onText = "启用", offText = "禁用") {
        return `<span class="badge ${active ? "" : "off"}">${active ? onText : offText}</span>`;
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

      bindSidebarWheel();

      function showClientPage(page) {
        if (!clientPages[page]) page = "overview";
        currentClientPage = page;
        const [title, hint] = clientPages[page];
        $("clientPageTitle").textContent = title;
        $("clientPageHint").textContent = hint;
        document.querySelectorAll("[data-client-page]").forEach((element) => {
          const shouldShow = element.dataset.clientPage === page;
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
        document.querySelectorAll("[data-client-nav]").forEach((link) => {
          link.classList.toggle("is-active", link.dataset.clientNav === page);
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

      function closeAnimatedModal(element) {
        if (!element || element.classList.contains("hidden")) return;
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          element.classList.add("hidden");
          element.classList.remove("is-open");
          element.removeEventListener("transitionend", handleTransitionEnd);
          if (!document.querySelector(".modal-backdrop.is-open")) {
            document.body.classList.remove("modal-open");
          }
        };
        const handleTransitionEnd = (event) => {
          if (event.target !== element) return;
          finish();
        };
        element.classList.remove("is-open");
        element.addEventListener("transitionend", handleTransitionEnd);
        window.setTimeout(finish, 340);
      }

      function activeKey() {
        const keys = state?.keys || [];
        return keys.find((item) => item.is_active && item.full_key) || keys.find((item) => item.full_key) || null;
      }

      function preferredModel() {
        const key = activeKey();
        const limitedModel = key?.allowed_models
          ?.split(",")
          .map((item) => item.trim())
          .filter(Boolean)[0];
        return limitedModel || state?.models?.[0]?.public_name || "deepseek-v4-pro";
      }

      function accessInfo() {
        return {
          baseUrl: `${location.origin}/v1`,
          key: activeKey()?.full_key || "",
          model: preferredModel(),
        };
      }

      async function copyText(text) {
        await navigator.clipboard.writeText(text);
        showToast("复制成功");
      }

      function showToast(message) {
        const toast = $("toast");
        toast.textContent = message;
        toast.classList.remove("hidden");
        window.requestAnimationFrame(() => {
          toast.classList.add("is-visible");
        });
        clearTimeout(showToast.timer);
        showToast.timer = setTimeout(() => {
          toast.classList.remove("is-visible");
          window.setTimeout(() => toast.classList.add("hidden"), 320);
        }, 1800);
      }

      function table(columns, rows) {
        if (!rows.length) return '<div class="empty">暂无数据</div>';
        return `<table><thead><tr>${columns
          .map((item) => `<th>${html(item.title)}</th>`)
          .join("")}</tr></thead><tbody>${rows
          .map(
            (row, index) =>
              `<tr>${columns
                .map((item) => `<td>${item.render ? item.render(row, index) : html(row[item.key])}</td>`)
                .join("")}</tr>`,
          )
          .join("")}</tbody></table>`;
      }

      function multiplierText(bps) {
        return (Number(bps || 10000) / 10000).toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
      }

      function renderStats() {
        const customer = state.customer || {};
        const usage = state.usage || {};
        const finance = state.finance || {};
        const keyStats = state.keyStats || {};
        const totalCalls = Number(usage.total_calls || 0);
        const successRate = totalCalls
          ? `${((Number(usage.succeeded_calls || 0) / totalCalls) * 100).toFixed(1)}%`
          : "-";
        const items = [
          ["可用余额", yuan(customer.balance_cents), "当前可消费金额"],
          ["冻结金额", yuan(customer.frozen_cents), "请求预扣中的金额"],
          ["累计消费", yuan(usage.total_cost_cents), "成功调用产生的费用"],
          ["累计充值", yuan(finance.total_recharge_cents), "管理员已充值总额"],
          ["累计调用", numberText(usage.total_calls), "全部请求数量"],
          ["成功率", successRate, "成功调用占比"],
          ["累计 Token", numberText(usage.total_tokens), "输入与输出合计"],
          ["活跃令牌", `${numberText(keyStats.active_keys)}/${numberText(keyStats.total_keys)}`, "可用 Key / 全部 Key"],
          ["当前分组", customer.group_name || "默认分组", `${multiplierText(customer.price_multiplier_bps)}x 价格倍率`],
        ];
        $("statsGrid").innerHTML = items
          .map(
            ([label, value, hint]) =>
              `<div class="stat"><div class="label">${html(label)}</div><div class="value">${html(value)}</div><div class="hint">${html(hint)}</div></div>`,
          )
          .join("");
      }

      function renderBalanceWarning() {
        const customer = state.customer || {};
        const balance = Number(customer.balance_cents || 0);
        const frozen = Number(customer.frozen_cents || 0);
        const available = balance - frozen;
        const box = $("balanceWarning");
        if (available >= 500) {
          box.classList.add("hidden");
          box.textContent = "";
          return;
        }
        box.classList.remove("hidden");
        box.innerHTML = `<strong>余额预警：</strong>当前可用余额 ${yuan(Math.max(0, available))}，低余额可能导致请求被拒绝，请联系管理员充值。`;
      }

      function renderUsageTrend() {
        const today = new Date();
        const days = Array.from({ length: 7 }, (_, index) => {
          const date = new Date(today);
          date.setDate(today.getDate() - (6 - index));
          const key = date.toISOString().slice(0, 10);
          return {
            key,
            label: key.slice(5),
            calls: 0,
            tokens: 0,
            cost: 0,
          };
        });
        const byDay = new Map(days.map((item) => [item.key, item]));
        for (const row of state.logs || []) {
          if (row.status !== "succeeded") continue;
          const item = byDay.get(dayKey(row.created_at));
          if (!item) continue;
          item.calls += 1;
          item.tokens += Number(row.total_tokens || 0);
          item.cost += Number(row.cost_cents || 0);
        }
        const maxCost = Math.max(1, ...days.map((item) => item.cost));
        $("usageTrend").innerHTML = days
          .map((item) => {
            const width = Math.max(4, Math.round((item.cost / maxCost) * 100));
            return `<div class="trend-row">
              <span>${html(item.label)}</span>
              <div class="trend-track"><i style="width: ${width}%"></i></div>
              <strong>${yuan(item.cost)}</strong>
              <em>${numberText(item.calls)} 次 / ${numberText(item.tokens)} tokens</em>
            </div>`;
          })
          .join("");
      }

      function renderAccess() {
        const info = accessInfo();
        const modelHint = "请到“模型价格”页选择可用模型";
        const sections = [
          {
            title: "OpenAI 兼容",
            hint: "Cherry Studio、网页端、OpenAI SDK",
            rows: [
              ["Base URL", info.baseUrl],
              ["API Key", info.key || "暂无可用 Key，请联系管理员"],
              ["Model", modelHint],
            ],
          },
          {
            title: "Claude Code",
            hint: "Anthropic Messages 协议",
            rows: [
              ["ANTHROPIC_BASE_URL", location.origin],
              ["ANTHROPIC_API_KEY", info.key || "暂无可用 Key，请联系管理员"],
              ["Model", modelHint],
            ],
          },
        ];
        $("accessRows").innerHTML = sections
          .map(
            (section) =>
              `<article class="access-group">
                <div class="access-group-head">
                  <strong>${html(section.title)}</strong>
                  <span>${html(section.hint)}</span>
                </div>
                ${section.rows
                  .map(
                    ([label, value]) =>
                      `<div class="access-row"><span>${html(label)}</span><code>${html(value)}</code><button class="secondary" type="button" data-copy-value="${html(value)}">复制</button></div>`,
                  )
                  .join("")}
              </article>`,
          )
          .join("");
      }

      function renderAccountSummary() {
        const customer = state.customer || {};
        const rows = [
          ["客户名称", customer.name || "-"],
          ["登录账号", customer.login_username || "-"],
          ["客户分组", customer.group_name || "默认分组"],
          ["价格倍率", `${multiplierText(customer.price_multiplier_bps)}x`],
          ["账号状态", customer.is_active ? "启用" : "禁用"],
          ["登录冻结", customer.login_frozen ? "已冻结" : "未冻结"],
          ["最后登录", dateShort(customer.last_login_at)],
          ["创建时间", dateShort(customer.created_at)],
        ];
        $("accountSummary").innerHTML = rows
          .map(([label, value]) => `<div><span>${html(label)}</span><strong>${html(value)}</strong></div>`)
          .join("");
      }

      function quotaLine(label, limitCents, usedCents) {
        const limit = Number(limitCents || 0);
        const used = Number(usedCents || 0);
        if (limit <= 0) return `${label}不限 / 已用 ${yuan(used)}`;
        return `${label}${yuan(limit)} / 已用 ${yuan(used)} / 剩余 ${yuan(Math.max(0, limit - used))}`;
      }

      function tokenQuota(row) {
        const usage = row.usage_cents || {};
        return [
          quotaLine("日额度 ", row.daily_quota_cents, usage.today_cents),
          quotaLine("月额度 ", row.monthly_quota_cents, usage.month_cents),
          quotaLine("总额度 ", row.total_quota_cents, usage.total_cents),
        ].join("<br />");
      }

      function renderTokens() {
        const rows = state.keys || [];
        $("tokensTable").innerHTML = table(
          [
            {
              title: "名称",
              render: (row) => `<strong>${html(row.name)}</strong><br /><span class="muted">${html(row.key_preview)}</span>`,
            },
            {
              title: "完整 Key",
              render: (row, index) =>
                row.full_key
                  ? `<div class="key-copy"><code>${html(row.full_key)}</code><button class="secondary" type="button" data-copy-key="${index}">复制</button></div>`
                  : '<span class="muted">旧 Key 无法恢复，请联系管理员重发</span>',
            },
            {
              title: "状态",
              render: (row) => badge(row.is_active),
            },
            {
              title: "额度",
              render: tokenQuota,
            },
            {
              title: "限制",
              render: (row) =>
                `<span class="muted">限速：</span>${Number(row.rate_limit_per_minute || 0) > 0 ? `${row.rate_limit_per_minute} 次/分钟` : "不限速"}<br />
                 <span class="muted">模型：</span>${html(row.allowed_models || "不限")}<br />
                 <span class="muted">输出：</span>${Number(row.max_tokens_limit || 0) > 0 ? row.max_tokens_limit : "不限"}`,
            },
            { title: "最后使用", render: (row) => dateShort(row.last_used_at) },
            {
              title: "操作",
              render: (row, index) =>
                `<div class="row-actions">
                  <button class="link-button" type="button" data-token-detail="${index}">详情</button>
                  <button class="link-button" type="button" data-edit-token="${row.id}">编辑</button>
                  <button class="link-button danger-text" type="button" data-delete-token="${row.id}">删除</button>
                </div>`,
            },
          ],
          rows,
        );
      }

      function renderPlaygroundOptions() {
        const keys = (state.keys || []).filter((item) => item.is_active && item.full_key);
        $("playgroundKey").innerHTML = keys.length
          ? keys.map((item, index) => `<option value="${index}">${html(item.name)} / ${html(item.key_preview)}</option>`).join("")
          : '<option value="">暂无可用 Key</option>';
        const models = state.models || [];
        $("playgroundModel").innerHTML = models.length
          ? models.map((item) => `<option value="${html(item.public_name)}">${html(item.public_name)}</option>`).join("")
          : '<option value="deepseek-v4-pro">deepseek-v4-pro</option>';
        const preferred = preferredModel();
        if (models.some((item) => item.public_name === preferred)) {
          $("playgroundModel").value = preferred;
        }
      }

      function showTokenDetail(row) {
        $("tokenTitle").textContent = row.name || "令牌详情";
        $("tokenHint").textContent = row.key_preview || "";
        $("tokenBody").innerHTML = [
          detailRow("完整 Key", row.full_key || "旧 Key 无法恢复"),
          detailRow("状态", row.is_active ? "启用" : "禁用"),
          detailRow("限速", Number(row.rate_limit_per_minute || 0) > 0 ? `${row.rate_limit_per_minute} 次/分钟` : "不限速"),
          detailRow("日额度", Number(row.daily_quota_cents || 0) > 0 ? yuan(row.daily_quota_cents) : "不限"),
          detailRow("月额度", Number(row.monthly_quota_cents || 0) > 0 ? yuan(row.monthly_quota_cents) : "不限"),
          detailRow("总额度", Number(row.total_quota_cents || 0) > 0 ? yuan(row.total_quota_cents) : "不限"),
          detailRow("今日已用", yuan(row.usage_cents?.today_cents)),
          detailRow("本月已用", yuan(row.usage_cents?.month_cents)),
          detailRow("累计已用", yuan(row.usage_cents?.total_cents)),
          detailRow("允许模型", row.allowed_models || "不限"),
          detailRow("输出上限", Number(row.max_tokens_limit || 0) > 0 ? row.max_tokens_limit : "不限"),
          detailRow("创建时间", dateShort(row.created_at)),
          detailRow("最后使用", dateShort(row.last_used_at)),
        ].join("");
        openAnimatedModal($("tokenModal"));
      }

      function closeTokenDetail() {
        closeAnimatedModal($("tokenModal"));
      }

      function openTokenCreate(row = null) {
        editingTokenId = row?.id || null;
        document.querySelector("#tokenCreateModal h2").textContent = editingTokenId ? "编辑令牌" : "新建令牌";
        $("createTokenBtn").textContent = editingTokenId ? "保存令牌" : "创建令牌";
        $("newTokenStatus").classList.remove("error");
        $("newTokenStatus").textContent = "";
        $("newTokenBox").classList.add("hidden");
        $("newTokenBox").textContent = "";
        $("newTokenName").value = row?.name || "";
        $("newTokenModels").value = row?.allowed_models || "";
        $("newTokenRateLimit").value = Number(row?.rate_limit_per_minute ?? 60);
        $("newTokenDailyQuota").value = row ? yuanInput(row.daily_quota_cents) : "";
        $("newTokenMonthlyQuota").value = row ? yuanInput(row.monthly_quota_cents) : "";
        $("newTokenTotalQuota").value = row ? yuanInput(row.total_quota_cents) : "";
        $("newTokenMaxTokens").value = row?.max_tokens_limit || "";
        openAnimatedModal($("tokenCreateModal"));
        $("newTokenName").focus();
      }

      function closeTokenCreate() {
        closeAnimatedModal($("tokenCreateModal"));
        editingTokenId = null;
      }

      function readTokenForm() {
        return {
          name: $("newTokenName").value || "默认 Key",
          allowedModels: $("newTokenModels").value,
          rateLimitPerMinute: Number($("newTokenRateLimit").value || 60),
          dailyQuotaYuan: $("newTokenDailyQuota").value || "0",
          monthlyQuotaYuan: $("newTokenMonthlyQuota").value || "0",
          totalQuotaYuan: $("newTokenTotalQuota").value || "0",
          maxTokensLimit: Number($("newTokenMaxTokens").value || 0),
        };
      }

      function updateFilterOptions() {
        const models = Array.from(new Set((state.logs || []).map((row) => row.model_name).filter(Boolean))).sort();
        $("logModelFilter").innerHTML =
          '<option value="">全部模型</option>' +
          models.map((model) => `<option value="${html(model)}">${html(model)}</option>`).join("");
        $("logModelFilter").value = filters.logs.model;

        const types = Array.from(new Set((state.ledger || []).map((row) => row.type).filter(Boolean))).sort();
        $("ledgerTypeFilter").innerHTML =
          '<option value="">全部类型</option>' +
          types.map((type) => `<option value="${html(type)}">${html(type)}</option>`).join("");
        $("ledgerTypeFilter").value = filters.ledger.type;
      }

      function tokenBreakdown(row) {
        const hit = Number(row.prompt_cache_hit_tokens || 0);
        const miss = Number(row.prompt_cache_miss_tokens ?? row.prompt_tokens ?? 0);
        return `输入 ${numberText(row.prompt_tokens)} / 命中 ${numberText(hit)} / 未命中 ${numberText(miss)} / 输出 ${numberText(row.completion_tokens)}`;
      }

      function paginate(name, rows) {
        const config = paging[name];
        const totalPages = Math.max(1, Math.ceil(rows.length / config.pageSize));
        config.page = Math.min(Math.max(1, config.page), totalPages);
        const start = (config.page - 1) * config.pageSize;
        return {
          pageRows: rows.slice(start, start + config.pageSize),
          totalPages,
          total: rows.length,
        };
      }

      function pagerHtml(name, total, page, totalPages) {
        if (!total) return "";
        return `<span class="muted">第 ${page}/${totalPages} 页，共 ${total} 条</span><div class="pager-actions"><button class="secondary" type="button" data-page-target="${name}" data-page-step="-1" ${page <= 1 ? "disabled" : ""}>上一页</button><button class="secondary" type="button" data-page-target="${name}" data-page-step="1" ${page >= totalPages ? "disabled" : ""}>下一页</button></div>`;
      }

      function renderLogs() {
        const keyword = filters.logs.keyword.trim().toLowerCase();
        const rows = (state.logs || []).filter((row) => {
          if (filters.logs.status && row.status !== filters.logs.status) return false;
          if (filters.logs.model && row.model_name !== filters.logs.model) return false;
          if (!keyword) return true;
          return [
            row.request_id,
            row.model_name,
            row.status,
            row.error_message,
          ]
            .map((item) => String(item || "").toLowerCase())
            .some((text) => text.includes(keyword));
        });
        const page = paginate("logs", rows);
        const pager = pagerHtml("logs", page.total, paging.logs.page, page.totalPages);
        $("logsPagerTop").innerHTML = pager;
        $("logsPagerBottom").innerHTML = pager;
        $("logsTable").innerHTML = table(
          [
            { title: "时间", render: (row) => dateShort(row.created_at) },
            { title: "模型", key: "model_name" },
            { title: "状态", key: "status" },
            { title: "HTTP", render: (row) => row.http_status || "-" },
            { title: "Token 明细", render: tokenBreakdown },
            { title: "扣费", render: (row) => (row.cost_cents == null ? "-" : yuan(row.cost_cents)) },
            { title: "错误", render: (row) => html(row.error_message || "-") },
            { title: "操作", render: (_row, index) => `<button class="link-button" type="button" data-log-detail="${index}">详情</button>` },
          ],
          page.pageRows,
        );
        window.currentLogRows = page.pageRows;
      }

      function renderLedger() {
        renderPaymentInfo();
        $("rechargeRequestsTable").innerHTML = table(
          [
            { title: "时间", render: (row) => dateShort(row.created_at) },
            { title: "金额", render: (row) => yuan(row.amount_cents) },
            { title: "状态", render: (row) => rechargeStatusBadge(row.status) },
            { title: "备注", render: (row) => html(row.note || "-") },
            { title: "审核备注", render: (row) => html(row.admin_note || "-") },
            { title: "审核时间", render: (row) => dateShort(row.reviewed_at) },
          ],
          state.rechargeRequests || [],
        );

        const keyword = filters.ledger.keyword.trim().toLowerCase();
        const rows = (state.ledger || []).filter((row) => {
          if (filters.ledger.type && row.type !== filters.ledger.type) return false;
          if (!keyword) return true;
          return String(row.note || "").toLowerCase().includes(keyword);
        });
        const page = paginate("ledger", rows);
        const pager = pagerHtml("ledger", page.total, paging.ledger.page, page.totalPages);
        $("ledgerPagerTop").innerHTML = pager;
        $("ledgerPagerBottom").innerHTML = pager;
        $("ledgerTable").innerHTML = table(
          [
            { title: "时间", render: (row) => dateShort(row.created_at) },
            { title: "类型", key: "type" },
            { title: "金额", render: (row) => yuan(row.amount_cents) },
            { title: "余额", render: (row) => yuan(row.balance_after_cents) },
            { title: "备注", render: (row) => html(row.note || "-") },
          ],
          page.pageRows,
        );
      }

      function renderPaymentInfo() {
        const settings = state.paymentSettings || {};
        const box = $("paymentInfoBox");
        if (!settings.is_active) {
          box.classList.add("hidden");
          return;
        }
        const lines = [
          ["收款方式", settings.method || "请联系管理员"],
          ["收款人", settings.payee_name || "-"],
          ["最低充值", Number(settings.min_recharge_cents || 0) > 0 ? yuan(settings.min_recharge_cents) : "不限"],
          ["收款账号/说明", settings.account_info || "-"],
          ["充值说明", settings.instructions || "请先付款，再提交充值申请。管理员核对后会入账。"],
        ];
        box.classList.remove("hidden");
        box.innerHTML =
          `<strong>付款说明</strong>` +
          lines
            .map(([label, value]) => `<div><span class="muted">${html(label)}：</span>${html(value)}</div>`)
            .join("") +
          (settings.qr_image_url
            ? `<div><span class="muted">二维码：</span><a href="${html(settings.qr_image_url)}" target="_blank" rel="noreferrer">打开收款二维码</a></div>`
            : "");
      }

      function detailRow(label, value) {
        return `<div><span>${html(label)}</span><strong>${html(value ?? "-")}</strong></div>`;
      }

      function showLogDetail(row) {
        $("detailHint").textContent = dateShort(row.created_at);
        $("detailBody").innerHTML = [
          detailRow("Request ID", row.request_id || "-"),
          detailRow("模型", row.model_name || "-"),
          detailRow("状态", row.status || "-"),
          detailRow("HTTP", row.http_status || "-"),
          detailRow("流式", row.stream ? "是" : "否"),
          detailRow("输入 Token", numberText(row.prompt_tokens)),
          detailRow("缓存命中输入", numberText(row.prompt_cache_hit_tokens)),
          detailRow("缓存未命中输入", numberText(row.prompt_cache_miss_tokens ?? row.prompt_tokens)),
          detailRow("输出 Token", numberText(row.completion_tokens)),
          detailRow("总 Token", numberText(row.total_tokens)),
          detailRow("扣费", row.cost_cents == null ? "-" : yuan(row.cost_cents)),
          detailRow("完成时间", dateShort(row.completed_at)),
          detailRow("错误信息", row.error_message || "-"),
        ].join("");
        $("detailModal").classList.remove("hidden");
      }

      function closeLogDetail() {
        $("detailModal").classList.add("hidden");
      }

      function renderModels() {
        const customer = state.customer || {};
        $("modelsTable").innerHTML = table(
          [
            { title: "模型", render: (row) => `<strong>${html(row.public_name)}</strong><br /><span class="muted">上游：${html(row.upstream_name)}</span><br /><span class="muted">类型：${html(row.provider || "openai")}</span>` },
            { title: "输入缓存命中", render: (row) => yuanText(row.cache_hit_input_price_yuan_per_million) },
            { title: "输入缓存未命中", render: (row) => yuanText(row.input_price_yuan_per_million) },
            { title: "输出", render: (row) => yuanText(row.output_price_yuan_per_million) },
            { title: "状态", render: (row) => badge(row.is_active) },
          ],
          state.models || [],
        );
        const panel = document.querySelector('[data-client-page="models"] .panel-head .muted');
        if (panel) {
          panel.textContent = `当前显示的是 ${customer.group_name || "默认分组"}（${multiplierText(customer.price_multiplier_bps)}x）后的人民币价格，单位为每百万 tokens`;
        }
      }

      function renderAnnouncements() {
        const rows = state.announcements || [];
        $("announcementsList").innerHTML = rows.length
          ? rows
              .map(
                (row) => `<article class="notice-item">
                  <div><strong>${html(row.title)}</strong><span>${dateShort(row.created_at)}</span></div>
                  <p>${html(row.content)}</p>
                </article>`,
              )
              .join("")
          : '<div class="empty">暂无公告</div>';
      }

      function renderFeedback() {
        $("feedbackTable").innerHTML = table(
          [
            { title: "时间", render: (row) => dateShort(row.created_at) },
            { title: "类型", key: "type" },
            { title: "标题", key: "subject" },
            { title: "状态", render: (row) => feedbackStatusBadge(row.status) },
            {
              title: "操作",
              render: (row) => `<button class="link-button" type="button" data-delete-feedback="${row.id}">删除</button>`,
            },
          ],
          state.feedback || [],
        );
      }

      function feedbackStatusBadge(status) {
        if (status === "completed") return badge(true, "处理完成", "处理完成");
        if (status === "closed") return badge(false, "已关闭", "已关闭");
        return badge(true, "处理中", "已关闭");
      }

      function rechargeStatusBadge(status) {
        if (status === "approved") return badge(true, "已通过", "已通过");
        if (status === "rejected") return badge(false, "已拒绝", "已拒绝");
        return badge(true, "待审核", "待审核");
      }

      function renderDocs() {
        const info = accessInfo();
        $("clientConfigCode").textContent = [
          `Base URL: ${info.baseUrl}`,
          `API Key: ${info.key || "你的 neime api Key"}`,
          `Model: ${info.model}`,
        ].join("\n");
        $("cherryCode").textContent = [
          "供应商类型：OpenAI Compatible",
          `API 地址：${info.baseUrl}`,
          `API Key：${info.key || "你的 neime api Key"}`,
          `模型：${info.model}`,
        ].join("\n");
        $("webCode").textContent = [
          `Base URL：${info.baseUrl}`,
          `Key：${info.key || "你的 neime api Key"}`,
          `Model：${info.model}`,
        ].join("\n");
        $("chatCode").textContent = `curl ${info.baseUrl}/chat/completions \\
  -H "Authorization: Bearer ${info.key || "你的 neime api Key"}" \\
  -H "Content-Type: application/json" \\
  -d "{\\"model\\":\\"${info.model}\\",\\"messages\\":[{\\"role\\":\\"user\\",\\"content\\":\\"你好\\"}]}"`;
        $("streamCode").textContent = JSON.stringify(
          {
            model: info.model,
            stream: true,
            messages: [{ role: "user", content: "请用一句话介绍你自己" }],
          },
          null,
          2,
        );
        $("claudeCode").textContent = [
          `ANTHROPIC_BASE_URL=${location.origin}`,
          `ANTHROPIC_API_KEY=${info.key || "你的 neime api Key"}`,
          `模型名使用后台配置的对外模型名：${info.model}`,
        ].join("\n");
        $("jsCode").textContent = `const response = await fetch("${info.baseUrl}/chat/completions", {
  method: "POST",
  headers: {
    "Authorization": "Bearer ${info.key || "你的 neime api Key"}",
    "Content-Type": "application/json"
  },
  body: JSON.stringify({
    model: "${info.model}",
    messages: [{ role: "user", content: "你好" }]
  })
});

console.log(await response.json());`;
        $("pythonCode").textContent = `import requests

resp = requests.post(
    "${info.baseUrl}/chat/completions",
    headers={
        "Authorization": "Bearer ${info.key || "你的 neime api Key"}",
        "Content-Type": "application/json",
    },
    json={
        "model": "${info.model}",
        "messages": [{"role": "user", "content": "你好"}],
    },
)

print(resp.json())`;
        $("errorDocs").innerHTML = [
          ["401", "Key 错误、Key 被禁用、客户被禁用，或登录态过期。"],
          ["402", "余额不足或预扣费失败，需要联系管理员充值。"],
          ["404", "模型不存在，检查 Model 是否和模型价格页一致。"],
          ["429", "触发限速或上游繁忙，稍后重试。"],
          ["5xx", "上游渠道异常，系统会按优先级尝试备用渠道。"],
        ]
          .map(([code, text]) => `<article class="notice-item compact"><div><strong>${html(code)}</strong></div><p>${html(text)}</p></article>`)
          .join("");
      }

      function renderPlaygroundStats(items) {
        $("playgroundStats").innerHTML = items
          .map(
            ([label, value]) =>
              `<div class="stat"><div class="label">${html(label)}</div><div class="value">${html(value)}</div></div>`,
          )
          .join("");
      }

      function estimateDebugCost(usage, modelName) {
        const model = (state.models || []).find((item) => item.public_name === modelName);
        if (!model || !usage) return "-";
        const prompt = Number(usage.prompt_tokens || 0);
        const hit = Number(usage.prompt_cache_hit_tokens || 0);
        const miss = Number(usage.prompt_cache_miss_tokens ?? Math.max(0, prompt - hit));
        const completion = Number(usage.completion_tokens || 0);
        const cost =
          (hit * Number(model.cache_hit_input_price_yuan_per_million || 0)) / 1_000_000 +
          (miss * Number(model.input_price_yuan_per_million || 0)) / 1_000_000 +
          (completion * Number(model.output_price_yuan_per_million || 0)) / 1_000_000;
        return cost <= 0 ? "¥0.00" : `约 ¥${Math.max(0.01, Math.ceil(cost * 100) / 100).toFixed(2)}`;
      }

      function extractMessageText(data) {
        return data?.choices?.[0]?.message?.content || JSON.stringify(data, null, 2);
      }

      async function sendPlaygroundRequest() {
        const keyIndex = Number($("playgroundKey").value);
        const key = (state.keys || []).filter((item) => item.is_active && item.full_key)[keyIndex];
        if (!key?.full_key) throw new Error("没有可用 Key，请先创建或联系管理员发放 Key");
        const model = $("playgroundModel").value || preferredModel();
        const maxTokens = Number($("playgroundMaxTokens").value || 512);
        const stream = $("playgroundStream").value === "1";
        const started = performance.now();
        $("playgroundResponse").textContent = "";
        renderPlaygroundStats([]);

        const response = await fetch("/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${key.full_key}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            stream,
            max_tokens: maxTokens,
            messages: [{ role: "user", content: $("playgroundPrompt").value }],
          }),
        });

        if (!stream) {
          const raw = await response.text();
          const elapsed = Math.round(performance.now() - started);
          const data = safeJson(raw);
          if (!response.ok) {
            $("playgroundResponse").textContent = raw;
            throw new Error(data?.error?.message || `HTTP ${response.status}`);
          }
          $("playgroundResponse").textContent = extractMessageText(data);
          const usage = data?.usage || {};
          renderPlaygroundStats([
            ["HTTP", response.status],
            ["耗时", `${elapsed}ms`],
            ["输入 Token", usage.prompt_tokens || "-"],
            ["输出 Token", usage.completion_tokens || "-"],
            ["总 Token", usage.total_tokens || "-"],
            ["估算扣费", estimateDebugCost(usage, model)],
          ]);
          return;
        }

        if (!response.ok || !response.body) {
          const raw = await response.text();
          const data = safeJson(raw);
          $("playgroundResponse").textContent = raw;
          throw new Error(data?.error?.message || `HTTP ${response.status}`);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let lastUsage = null;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const events = buffer.split(/\n\n/);
          buffer = events.pop() || "";
          for (const event of events) {
            for (const line of event.split(/\r?\n/)) {
              if (!line.startsWith("data:")) continue;
              const payload = line.slice(5).trim();
              if (!payload || payload === "[DONE]") continue;
              const data = safeJson(payload);
              if (data?.usage) lastUsage = data.usage;
              const delta = data?.choices?.[0]?.delta?.content || "";
              if (delta) $("playgroundResponse").textContent += delta;
            }
          }
        }
        const elapsed = Math.round(performance.now() - started);
        renderPlaygroundStats([
          ["HTTP", response.status],
          ["耗时", `${elapsed}ms`],
          ["输入 Token", lastUsage?.prompt_tokens || "-"],
          ["输出 Token", lastUsage?.completion_tokens || "-"],
          ["总 Token", lastUsage?.total_tokens || "-"],
          ["估算扣费", estimateDebugCost(lastUsage, model)],
        ]);
      }

      function safeJson(raw) {
        try {
          return JSON.parse(raw);
        } catch {
          return null;
        }
      }

      async function refresh(showMessage = false) {
        state = await api("/client/api/dashboard");
        renderStats();
        renderBalanceWarning();
        renderUsageTrend();
        renderAccess();
        renderAccountSummary();
        updateFilterOptions();
        renderTokens();
        renderPlaygroundOptions();
        renderLogs();
        renderLedger();
        renderModels();
        renderAnnouncements();
        renderFeedback();
        renderDocs();
        showClientPage(currentClientPage);
        $("refreshStatus").textContent = `已刷新 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
        if (showMessage) showToast("刷新成功");
      }

      async function boot() {
        const me = await api("/client/api/me");
        const loggedIn = Boolean(me.loggedIn);
        $("headerMeta").textContent = loggedIn ? `${me.name} / ${me.username}` : "开发者控制台";
        $("loginPanel").classList.add("hidden");
        $("loginPanel").setAttribute("aria-hidden", "true");
        $("appPanel").classList.toggle("hidden", !loggedIn);
        $("logoutBtn").classList.toggle("hidden", !loggedIn);
        $("refreshBtn").classList.toggle("hidden", !loggedIn);
        $("clientNav").classList.toggle("hidden", !loggedIn);
        $("sidebarNote").classList.toggle("hidden", !loggedIn);
        if (!loggedIn) {
        $("clientPageTitle").textContent = "客户登录";
          $("clientPageHint").textContent = "请在弹窗中登录后继续使用控制台";
          return;
        }
        showClientPage(currentClientPage);
        await refresh();
      }

      document.querySelectorAll("[data-client-nav]").forEach((link) => {
        link.onclick = (event) => {
          event.preventDefault();
          showClientPage(link.dataset.clientNav);
        };
      });

      document.addEventListener("click", async (event) => {
        const target = event.target.closest("button");
        if (!target) return;

        if (target.dataset.togglePassword) {
          const input = $(target.dataset.togglePassword);
          const visible = input.type === "text";
          input.type = visible ? "password" : "text";
          target.textContent = visible ? "显示" : "隐藏";
          return;
        }

        if (target.dataset.copyValue != null) {
          await copyText(target.dataset.copyValue);
          return;
        }

        if (target.dataset.copyKey != null) {
          const key = state.keys[Number(target.dataset.copyKey)]?.full_key;
          if (key) await copyText(key);
          return;
        }

        if (target.dataset.copyCode) {
          await copyText($(target.dataset.copyCode).textContent);
          return;
        }

        if (target.dataset.logDetail != null) {
          const row = window.currentLogRows?.[Number(target.dataset.logDetail)];
          if (row) showLogDetail(row);
          return;
        }

        if (target.dataset.tokenDetail != null) {
          const row = state.keys?.[Number(target.dataset.tokenDetail)];
          if (row) showTokenDetail(row);
          return;
        }

        if (target.dataset.deleteToken != null) {
          const confirmed = window.confirm("确定删除这个令牌吗？删除后这个 Key 将不能继续调用接口，历史日志和流水会保留。");
          if (!confirmed) return;
          await api(`/client/api/keys/${target.dataset.deleteToken}/delete`, {
            method: "POST",
            body: "{}",
          });
          showToast("令牌已删除");
          await refresh();
          return;
        }

        if (target.dataset.editToken != null) {
          const row = state.keys?.find((item) => String(item.id) === String(target.dataset.editToken));
          if (row) openTokenCreate(row);
          return;
        }

        if (target.dataset.deleteFeedback != null) {
          const confirmed = window.confirm("确定删除这条反馈吗？删除后用户端不会再显示。");
          if (!confirmed) return;
          await api(`/client/api/feedback/${target.dataset.deleteFeedback}/delete`, {
            method: "POST",
            body: "{}",
          });
          showToast("反馈已删除");
          await refresh();
          return;
        }

        if (target.dataset.pageTarget) {
          const name = target.dataset.pageTarget;
          paging[name].page += Number(target.dataset.pageStep || 0);
          if (name === "logs") renderLogs();
          if (name === "ledger") renderLedger();
        }
      });

      $("loginBtn").onclick = async () => {
        $("loginStatus").classList.remove("error");
        $("loginStatus").textContent = "";
        try {
          await api("/client/api/login", {
            method: "POST",
            body: JSON.stringify({
              username: $("username").value,
              password: $("password").value,
            }),
          });
          $("password").value = "";
          currentClientPage = "overview";
          await boot();
        } catch (error) {
          $("loginStatus").classList.add("error");
          $("loginStatus").textContent = error.message;
        }
      };

      $("password").addEventListener("keydown", (event) => {
        if (event.key === "Enter") $("loginBtn").click();
      });

      $("logoutBtn").onclick = async () => {
        await api("/client/api/logout", { method: "POST", body: "{}" });
        location.reload();
      };

      $("refreshBtn").onclick = () => refresh(true);
      window.addEventListener("neime:auth-success", async () => {
        currentClientPage = "overview";
        await boot();
      });
      $("detailCloseBtn").onclick = closeLogDetail;
      $("tokenCloseBtn").onclick = closeTokenDetail;
      $("openTokenCreateBtn").onclick = () => openTokenCreate();
      $("closeTokenCreateBtn").onclick = closeTokenCreate;
      $("cancelTokenCreateBtn").onclick = closeTokenCreate;
      $("detailModal").onclick = (event) => {
        if (event.target === $("detailModal")) closeLogDetail();
      };
      $("tokenModal").onclick = (event) => {
        if (event.target === $("tokenModal")) closeTokenDetail();
      };
      $("tokenCreateModal").onclick = (event) => {
        if (event.target === $("tokenCreateModal")) closeTokenCreate();
      };

      $("logStatusFilter").onchange = () => {
        filters.logs.status = $("logStatusFilter").value;
        paging.logs.page = 1;
        renderLogs();
      };
      $("logModelFilter").onchange = () => {
        filters.logs.model = $("logModelFilter").value;
        paging.logs.page = 1;
        renderLogs();
      };
      $("logKeywordFilter").oninput = () => {
        filters.logs.keyword = $("logKeywordFilter").value;
        paging.logs.page = 1;
        renderLogs();
      };
      $("ledgerTypeFilter").onchange = () => {
        filters.ledger.type = $("ledgerTypeFilter").value;
        paging.ledger.page = 1;
        renderLedger();
      };
      $("ledgerKeywordFilter").oninput = () => {
        filters.ledger.keyword = $("ledgerKeywordFilter").value;
        paging.ledger.page = 1;
        renderLedger();
      };

      $("copyAccessBtn").onclick = async () => {
        const info = accessInfo();
        await copyText([`Base URL: ${info.baseUrl}`, `API Key: ${info.key || "暂无可用 Key"}`, `Model: ${info.model}`].join("\n"));
      };

      $("submitRechargeBtn").onclick = async () => {
        $("rechargeStatus").classList.remove("error");
        $("rechargeStatus").textContent = "";
        try {
          await api("/client/api/recharge-requests", {
            method: "POST",
            body: JSON.stringify({
              amount: $("rechargeAmount").value,
              note: $("rechargeNote").value,
            }),
          });
          $("rechargeAmount").value = "";
          $("rechargeNote").value = "";
          $("rechargeStatus").textContent = "充值申请已提交，等待管理员审核";
          await refresh();
        } catch (error) {
          $("rechargeStatus").classList.add("error");
          $("rechargeStatus").textContent = error.message;
        }
      };

      $("createTokenBtn").onclick = async () => {
        $("newTokenStatus").classList.remove("error");
        $("newTokenStatus").textContent = "";
        $("newTokenBox").classList.add("hidden");
        try {
          const payload = readTokenForm();
          const url = editingTokenId ? `/client/api/keys/${editingTokenId}` : "/client/api/keys";
          const result = await api(url, {
            method: "POST",
            body: JSON.stringify(payload),
          });
          await refresh();
          if (editingTokenId) {
            notify("令牌已保存");
            closeTokenCreate();
            return;
          }
          $("newTokenBox").textContent = result.apiKey;
          $("newTokenBox").classList.remove("hidden");
          $("newTokenStatus").textContent = "令牌已创建，请立即保存完整 Key。";
          $("newTokenName").value = "";
        } catch (error) {
          $("newTokenStatus").classList.add("error");
          $("newTokenStatus").textContent = error.message;
        }
      };

      $("sendPlaygroundBtn").onclick = async () => {
        $("playgroundStatus").classList.remove("error");
        $("playgroundStatus").textContent = "请求中...";
        $("sendPlaygroundBtn").disabled = true;
        try {
          await sendPlaygroundRequest();
          $("playgroundStatus").textContent = "请求完成";
          await refresh();
        } catch (error) {
          $("playgroundStatus").classList.add("error");
          $("playgroundStatus").textContent = error.message;
        } finally {
          $("sendPlaygroundBtn").disabled = false;
        }
      };

      $("submitFeedbackBtn").onclick = async () => {
        $("feedbackStatus").classList.remove("error");
        $("feedbackStatus").textContent = "";
        try {
          await api("/client/api/feedback", {
            method: "POST",
            body: JSON.stringify({
              type: $("feedbackType").value,
              subject: $("feedbackSubject").value,
              content: $("feedbackContent").value,
            }),
          });
          $("feedbackSubject").value = "";
          $("feedbackContent").value = "";
          $("feedbackStatus").textContent = "反馈已提交";
          await refresh();
        } catch (error) {
          $("feedbackStatus").classList.add("error");
          $("feedbackStatus").textContent = error.message;
        }
      };

      $("savePasswordBtn").onclick = async () => {
        $("passwordStatus").classList.remove("error");
        $("passwordStatus").textContent = "";
        try {
          await api("/client/api/password", {
            method: "POST",
            body: JSON.stringify({
              currentPassword: $("currentPassword").value,
              newPassword: $("newPassword").value,
              confirmPassword: $("confirmPassword").value,
            }),
          });
          $("currentPassword").value = "";
          $("newPassword").value = "";
          $("confirmPassword").value = "";
          $("passwordStatus").textContent = "密码已修改";
        } catch (error) {
          $("passwordStatus").classList.add("error");
          $("passwordStatus").textContent = error.message;
        }
      };

      boot().catch((error) => {
        $("loginStatus").classList.add("error");
        $("loginStatus").textContent = error.message;
      });
    
