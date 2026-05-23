const SYSTEM_PROMPT = "你是一个有帮助的AI助手。";
    const STORE = {
      chatProfiles: "ai_workbench_chat_profiles_v4",
      imageProfiles: "ai_workbench_image_profiles_v4",
      selectedChatProfileId: "ai_workbench_selected_chat_profile_v4",
      selectedImageProfileId: "ai_workbench_selected_image_profile_v4",
      conversations: "ai_workbench_conversations_v4",
      currentConversationId: "ai_workbench_current_conversation_v4",
      imageHistory: "ai_workbench_image_history_v4"
    };

    const SITE_PROFILE_NAME = "neime_api";
    const SITE_PROFILE_SOURCE = "neime_api_site";
    const SITE_OPENAI_BASE_URL = "/v1";
    const SITE_ANTHROPIC_BASE_URL = "/";

    const IMAGE_DB = {
      name: "ai_workbench_assets_v1",
      store: "image_history"
    };

    const OPENAI_CHAT_PROVIDER_TYPES = new Set(["openai_compatible", "cn_openai", "minimax_openai"]);
    const OPENAI_IMAGE_PROVIDER_TYPES = new Set(["openai_compatible", "cn_openai"]);

    const state = {
      chatProfiles: [],
      imageProfiles: [],
      selectedChatProfileId: "",
      selectedImageProfileId: "",
      editingChatProfileId: "",
      editingImageProfileId: "",
      conversations: [],
      imageHistory: [],
      imageHistoryLoaded: false,
      imageHistoryLoadingPromise: null,
      siteDashboard: null,
      siteDashboardLoadingPromise: null,
      activeTab: "chat",
      currentConversationId: "",
      editingMessageIndex: null,
      lastChatRawResponse: "暂无响应",
      lastImageRawResponse: "暂无响应"
    };

    const $ = id => document.getElementById(id);
    const refs = {
      openConfigModalBtn: $("openConfigModalBtn"),
      openModelsModalBtn: $("openModelsModalBtn"),
      configModal: $("configModal"),
      modelsModal: $("modelsModal"),
      newConversationBtn: $("newConversationBtn"),
      conversationCountText: $("conversationCountText"),
      clearAllConversationsBtn: $("clearAllConversationsBtn"),
      conversationList: $("conversationList"),
      currentConversationBadge: $("currentConversationBadge"),
      topbarChatModel: $("topbarChatModel"),
      topbarImageModel: $("topbarImageModel"),
      tabChat: $("tabChat"),
      tabImage: $("tabImage"),
      chatPanel: $("chatPanel"),
      imagePanel: $("imagePanel"),
      chatProfileSelect: $("chatProfileSelect"),
      imageProfileSelect: $("imageProfileSelect"),
      chatModelMeta: $("chatModelMeta"),
      imageModelMeta: $("imageModelMeta"),
      chatProviderHint: $("chatProviderHint"),
      imageProviderHint: $("imageProviderHint"),
      chatStatus: $("chatStatus"),
      imageStatus: $("imageStatus"),
      chatMessages: $("chatMessages"),
      chatInput: $("chatInput"),
      sendChatBtn: $("sendChatBtn"),
      clearChatBtn: $("clearChatBtn"),
      editNotice: $("editNotice"),
      cancelEditBtn: $("cancelEditBtn"),
      imagePrompt: $("imagePrompt"),
      imageSize: $("imageSize"),
      customImageSize: $("customImageSize"),
      imageCount: $("imageCount"),
      generateImageBtn: $("generateImageBtn"),
      imageResults: $("imageResults"),
      chatProfileName: $("chatProfileName"),
      chatProviderType: $("chatProviderType"),
      chatBaseUrl: $("chatBaseUrl"),
      chatApiKey: $("chatApiKey"),
      chatModel: $("chatModel"),
      createChatConfigBtn: $("createChatConfigBtn"),
      updateChatConfigBtn: $("updateChatConfigBtn"),
      newChatProfileBtn: $("newChatProfileBtn"),
      deleteChatProfileBtn: $("deleteChatProfileBtn"),
      chatConfigStatus: $("chatConfigStatus"),
      chatProfileList: $("chatProfileList"),
      chatProfileCountText: $("chatProfileCountText"),
      imageProfileName: $("imageProfileName"),
      imageProviderType: $("imageProviderType"),
      imageBaseUrl: $("imageBaseUrl"),
      imageApiKey: $("imageApiKey"),
      imageModel: $("imageModel"),
      createImageConfigBtn: $("createImageConfigBtn"),
      updateImageConfigBtn: $("updateImageConfigBtn"),
      newImageProfileBtn: $("newImageProfileBtn"),
      deleteImageProfileBtn: $("deleteImageProfileBtn"),
      imageConfigStatus: $("imageConfigStatus"),
      imageProfileList: $("imageProfileList"),
      imageProfileCountText: $("imageProfileCountText"),
      siteChatConfigBtn: $("siteChatConfigBtn"),
      siteChatProviderType: $("siteChatProviderType"),
      siteChatKeySelect: $("siteChatKeySelect"),
      siteImageConfigBtn: $("siteImageConfigBtn"),
      siteImageProviderType: $("siteImageProviderType"),
      siteImageKeySelect: $("siteImageKeySelect"),
      chatModelPicker: $("chatModelPicker"),
      chatModelPickerList: $("chatModelPickerList"),
      closeChatModelPicker: $("closeChatModelPicker")
    };

    const profileMeta = {
      chat: {
        listKey: "chatProfiles",
        selectedKey: "selectedChatProfileId",
        editingKey: "editingChatProfileId",
        title: "对话配置",
        emptyText: "还没有保存对话配置。",
        useText: "对话配置已切换",
        statusEl: refs.chatConfigStatus,
        countTextEl: refs.chatProfileCountText,
        listEl: refs.chatProfileList,
        selectEl: refs.chatProfileSelect,
        fields: {
          name: refs.chatProfileName,
          providerType: refs.chatProviderType,
          baseUrl: refs.chatBaseUrl,
          apiKey: refs.chatApiKey,
          model: refs.chatModel
        }
      },
      image: {
        listKey: "imageProfiles",
        selectedKey: "selectedImageProfileId",
        editingKey: "editingImageProfileId",
        title: "生图配置",
        emptyText: "还没有保存生图配置。",
        useText: "生图配置已切换",
        statusEl: refs.imageConfigStatus,
        countTextEl: refs.imageProfileCountText,
        listEl: refs.imageProfileList,
        selectEl: refs.imageProfileSelect,
        fields: {
          name: refs.imageProfileName,
          providerType: refs.imageProviderType,
          baseUrl: refs.imageBaseUrl,
          apiKey: refs.imageApiKey,
          model: refs.imageModel
        }
      }
    };

    // 全局 toast（右下角弹窗）
    let toastTimer = null;
    function showToast(message, type) {
      const toast = document.getElementById("globalToast");
      const msg = document.getElementById("globalToastMsg");
      const closeBtn = document.getElementById("globalToastClose");
      if (!toast || !msg) return;

      clearTimeout(toastTimer);
      msg.textContent = message;
      toast.className = `global-toast toast-${type || "info"} is-visible`;

      closeBtn.onclick = () => {
        toast.classList.remove("is-visible");
        clearTimeout(toastTimer);
      };

      toastTimer = setTimeout(() => toast.classList.remove("is-visible"), 3000);
    }

    function setStatus(element, message, type) {
      // chatStatus / imageStatus 已移除，走全局 toast
      if (!element || element === refs.chatStatus || element === refs.imageStatus) {
        showToast(message, type);
        return;
      }
      const classMap = {
        success: "status-box bg-green-50 text-green-700 ring-1 ring-green-100",
        error: "status-box bg-red-50 text-red-700 ring-1 ring-red-100",
        info: "status-box bg-slate-100 text-slate-600 ring-1 ring-slate-200"
      };
      element.className = classMap[type] || classMap.info;
      element.textContent = message;
    }

    function getSiteFields(kind) {
      return kind === "chat"
        ? { providerType: refs.siteChatProviderType, keySelect: refs.siteChatKeySelect, button: refs.siteChatConfigBtn }
        : { providerType: refs.siteImageProviderType, keySelect: refs.siteImageKeySelect, button: refs.siteImageConfigBtn };
    }

    function siteBaseUrl(providerType) {
      return providerType === "anthropic" ? SITE_ANTHROPIC_BASE_URL : SITE_OPENAI_BASE_URL;
    }

    function activeSiteKeys() {
      const keys = Array.isArray(state.siteDashboard?.keys) ? state.siteDashboard.keys : [];
      return keys.filter(item => item && item.is_active && item.full_key);
    }

    function siteModelsForKey(key) {
      const models = Array.isArray(state.siteDashboard?.models) ? state.siteDashboard.models : [];
      const allowed = String(key?.allowed_models || "").split(",").map(item => item.trim()).filter(Boolean);
      if (!allowed.length) return models;
      return models.filter(model => allowed.includes(model.public_name));
    }

    function defaultSiteModel(kind, key) {
      const models = siteModelsForKey(key);
      if (kind === "image") {
        return models.find(model => /image|img|draw|vision|gpt-image|dall/i.test(model.public_name))?.public_name
          || models[0]?.public_name
          || "gpt-image-1";
      }
      return models[0]?.public_name || "deepseek-v4-pro";
    }

    function selectedSiteKey(kind) {
      const keys = activeSiteKeys();
      if (!keys.length) return null;
      const site = getSiteFields(kind);
      const index = keys.length === 1 ? 0 : Number(site.keySelect?.value || 0);
      return keys[index] || keys[0];
    }

    function chatModelPickerModels() {
      const key = selectedSiteKey("chat");
      const models = key ? siteModelsForKey(key) : (Array.isArray(state.siteDashboard?.models) ? state.siteDashboard.models : []);
      return models.filter(model => model && model.public_name);
    }

    async function loadSiteDashboard() {
      if (state.siteDashboard) return state.siteDashboard;
      if (state.siteDashboardLoadingPromise) return state.siteDashboardLoadingPromise;

      state.siteDashboardLoadingPromise = fetch("/client/api/dashboard", {
        credentials: "same-origin",
        cache: "no-store"
      })
        .then(response => response.json().then(data => {
          if (!response.ok) throw new Error(data?.error || "无法读取控制台 Key");
          state.siteDashboard = data;
          return data;
        }))
        .finally(() => {
          state.siteDashboardLoadingPromise = null;
        });

      return state.siteDashboardLoadingPromise;
    }

    function renderSiteKeySelectors() {
      const keys = activeSiteKeys();
      ["chat", "image"].forEach(kind => {
        const site = getSiteFields(kind);
        if (!site.keySelect) return;
        if (!keys.length) {
          site.keySelect.innerHTML = '<option value="">请先在控制台创建可用 Key</option>';
          site.keySelect.disabled = true;
          return;
        }
        site.keySelect.disabled = keys.length <= 1;
        site.keySelect.innerHTML = keys.map((item, index) => (
          `<option value="${index}">${escapeHtml(item.name || "API Key")} / ${escapeHtml(item.key_preview || item.preview || "已保存")}</option>`
        )).join("");
        if (Number(site.keySelect.value) < 0 || Number(site.keySelect.value) >= keys.length) {
          site.keySelect.value = "0";
        }
      });
    }

    async function refreshSiteKeySelectors() {
      try {
        await loadSiteDashboard();
        renderSiteKeySelectors();
      } catch (error) {
        ["chat", "image"].forEach(kind => {
          const site = getSiteFields(kind);
          if (site.keySelect) {
            site.keySelect.innerHTML = '<option value="">无法读取控制台 Key</option>';
            site.keySelect.disabled = true;
          }
        });
        setStatus(refs.chatConfigStatus, error.message || "无法读取控制台 Key", "error");
      }
    }

    async function applySiteConfig(kind) {
      const meta = profileMeta[kind];
      const site = getSiteFields(kind);
      try {
        await loadSiteDashboard();
      } catch (error) {
        return setStatus(meta.statusEl, error.message || "无法读取控制台 Key", "error");
      }

      const keys = activeSiteKeys();
      if (!keys.length) {
        return setStatus(meta.statusEl, "请先在用户端控制台创建一个可用 Key", "error");
      }
      const keyIndex = keys.length === 1 ? 0 : Number(site.keySelect?.value || 0);
      const key = keys[keyIndex] || keys[0];
      const providerType = site.providerType?.value === "anthropic" ? "anthropic" : "openai_compatible";
      const existing = state[meta.listKey].find(item => item.siteProfileSource === SITE_PROFILE_SOURCE) || null;
      const model = existing?.model || defaultSiteModel(kind, key);
      const now = Date.now();
      const profile = {
        id: existing?.id || createId(kind + "_site_profile"),
        name: SITE_PROFILE_NAME,
        providerType,
        baseUrl: siteBaseUrl(providerType),
        apiKey: key.full_key,
        model,
        siteProfileSource: SITE_PROFILE_SOURCE,
        siteKeyId: key.id || "",
        siteKeyPreview: key.key_preview || key.preview || "",
        createdAt: existing?.createdAt || now,
        updatedAt: now
      };

      if (existing) {
        Object.assign(existing, profile);
      } else {
        state[meta.listKey].unshift(profile);
      }
      state[meta.editingKey] = profile.id;
      state[meta.selectedKey] = profile.id;
      fillProfileForm(kind, profile);
      setSiteLockedFields(kind, true);
      persistProfiles();
      if (kind === "chat") updateCurrentConversationBinding();
      renderAll();
      setStatus(meta.statusEl, "本站点配置已生成，模型名可按需修改", "success");
    }

    async function openChatModelPicker() {
      if (!refs.chatModelPicker || !refs.chatModelPickerList) return;
      refs.chatModelPicker.classList.remove("hidden");
      refs.chatModelPickerList.innerHTML = '<div class="model-picker-empty">正在读取模型...</div>';
      try {
        await loadSiteDashboard();
        renderChatModelPicker();
      } catch (error) {
        refs.chatModelPickerList.innerHTML = `<div class="model-picker-empty">${escapeHtml(error.message || "无法读取模型列表")}</div>`;
      }
    }

    function closeChatModelPicker() {
      refs.chatModelPicker?.classList.add("hidden");
    }

    function renderChatModelPicker() {
      if (!refs.chatModelPickerList) return;
      const models = chatModelPickerModels();
      if (!models.length) {
        refs.chatModelPickerList.innerHTML = '<div class="model-picker-empty">没有可选择的站点模型</div>';
        return;
      }
      refs.chatModelPickerList.innerHTML = models.map(model => {
        const name = model.public_name || "";
        const provider = model.provider || "openai";
        const active = refs.chatModel.value.trim() === name;
        return `
          <button type="button" class="model-picker-item ${active ? "is-active" : ""}" data-model-name="${escapeHtml(name)}">
            <span>${escapeHtml(name)}</span>
            <em>${escapeHtml(provider)}</em>
          </button>
        `;
      }).join("");
    }

    function saveConfig(kind = "chat", mode = "create") {
      const meta = profileMeta[kind];
      const fields = meta.fields;
      const payload = {
        name: fields.name.value.trim(),
        providerType: fields.providerType.value,
        baseUrl: fields.baseUrl.value.trim().replace(/\/+$/, ""),
        apiKey: fields.apiKey.value.trim(),
        model: fields.model.value.trim()
      };

      if (!payload.name) return setStatus(meta.statusEl, "请先填写配置名称", "error");
      if (!payload.baseUrl) return setStatus(meta.statusEl, "请先填写 Base URL", "error");
      if (!payload.apiKey) return setStatus(meta.statusEl, "请先填写 API Key", "error");
      if (!payload.model) return setStatus(meta.statusEl, "请先填写模型名", "error");

      const list = state[meta.listKey];
      const editingId = state[meta.editingKey];
      const now = Date.now();
      let target = mode === "update" ? (list.find(item => item.id === editingId) || null) : null;

      if (target) {
        const lockedSiteProfile = target.siteProfileSource === SITE_PROFILE_SOURCE;
        Object.assign(target, payload, {
          name: lockedSiteProfile ? SITE_PROFILE_NAME : payload.name,
          baseUrl: lockedSiteProfile ? siteBaseUrl(payload.providerType) : payload.baseUrl,
          updatedAt: now
        });
        setStatus(meta.statusEl, "配置已更新", "success");
      } else {
        target = { id: createId(kind + "_profile"), ...payload, createdAt: now, updatedAt: now };
        list.unshift(target);
        setStatus(meta.statusEl, mode === "update" ? "未找到正在编辑的配置，已按新配置保存" : "新配置已保存", "success");
      }

      state[meta.editingKey] = target.id;
      state[meta.selectedKey] = target.id;
      persistProfiles();
      if (kind === "chat") updateCurrentConversationBinding();
      renderAll();
    }

    function loadConfig() {
      state.chatProfiles = readJSON(STORE.chatProfiles, []).map(normalizeProfile);
      state.imageProfiles = readJSON(STORE.imageProfiles, []).map(normalizeProfile);
      state.conversations = readJSON(STORE.conversations, []);
      state.selectedChatProfileId = localStorage.getItem(STORE.selectedChatProfileId) || "";
      state.selectedImageProfileId = localStorage.getItem(STORE.selectedImageProfileId) || "";
      state.currentConversationId = localStorage.getItem(STORE.currentConversationId) || "";

      if (!Array.isArray(state.conversations)) state.conversations = [];
      if (!state.chatProfiles.some(item => item.id === state.selectedChatProfileId)) state.selectedChatProfileId = state.chatProfiles[0]?.id || "";
      if (!state.imageProfiles.some(item => item.id === state.selectedImageProfileId)) state.selectedImageProfileId = state.imageProfiles[0]?.id || "";

      state.editingChatProfileId = state.chatProfiles[0]?.id || "";
      state.editingImageProfileId = state.imageProfiles[0]?.id || "";

      if (!state.currentConversationId || !state.conversations.some(item => item.id === state.currentConversationId)) {
        const conversation = createConversation(false);
        state.currentConversationId = conversation.id;
      }

      const currentConversation = getCurrentConversation();
      if (currentConversation?.profileId && state.chatProfiles.some(item => item.id === currentConversation.profileId)) {
        state.selectedChatProfileId = currentConversation.profileId;
      }
    }

    async function loadImageHistory() {
      const legacyHistory = readJSON(STORE.imageHistory, []);
      state.imageHistory = await readImageHistoryFromDb();

      if (!state.imageHistory.length && Array.isArray(legacyHistory) && legacyHistory.length) {
        state.imageHistory = legacyHistory;
        await persistImageHistory();
        localStorage.removeItem(STORE.imageHistory);
      }
    }

    async function ensureImageHistoryLoaded() {
      if (state.imageHistoryLoaded) {
        return;
      }

      if (!state.imageHistoryLoadingPromise) {
        state.imageHistoryLoadingPromise = (async () => {
          await loadImageHistory();
          state.imageHistoryLoaded = true;
        })().finally(() => {
          state.imageHistoryLoadingPromise = null;
        });
      }

      await state.imageHistoryLoadingPromise;
    }

    function extractChatContent(response, providerType = "openai_compatible") {
      if (providerType === "anthropic") {
        return (Array.isArray(response?.content) ? response.content : []).map(item => item?.text || "").filter(Boolean).join("\n");
      }
      if (providerType === "gemini") {
        return (response?.candidates?.[0]?.content?.parts || []).map(item => item?.text || "").filter(Boolean).join("\n");
      }
      if (providerType === "openai_responses") {
        if (typeof response?.output_text === "string" && response.output_text.trim()) return response.output_text.trim();
        const chunks = [];
        (Array.isArray(response?.output) ? response.output : []).forEach(item => {
          (Array.isArray(item?.content) ? item.content : []).forEach(contentItem => {
            if (typeof contentItem?.text === "string") chunks.push(contentItem.text);
          });
        });
        return chunks.join("\n").trim();
      }

      const content = response?.choices?.[0]?.message?.content;
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        return content.map(item => {
          if (typeof item === "string") return item;
          if (item?.type === "text" && item?.text) return item.text;
          return "";
        }).filter(Boolean).join("\n");
      }
      return "";
    }

    function normalizeToDataUrl(raw) {
      let s = String(raw || "").trim();
      if (!s) {
        throw new Error("图片数据为空");
      }

      const prefixRe = /^data:[^;,]+;base64,/i;
      while (prefixRe.test(s)) {
        s = s.replace(prefixRe, "");
      }

      s = s.replace(/\s+/g, "");

      if (!/^[A-Za-z0-9+/=]+$/.test(s)) {
        throw new Error("包含非法 Base64 字符");
      }

      let bin = "";
      try {
        const head = s.slice(0, 64);
        bin = atob(head.padEnd(Math.ceil(head.length / 4) * 4, "="));
      } catch (error) {
        throw new Error("Base64 解码失败：" + error.message);
      }

      const b = [...bin].map(char => char.charCodeAt(0));
      let mime = "image/png";
      if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) mime = "image/jpeg";
      else if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) mime = "image/gif";
      else if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) mime = "image/webp";

      return { src: "data:" + mime + ";base64," + s, kind: "base64" };
    }

    function findImagesInText(text) {
      if (typeof text !== "string" || !text.trim()) {
        return [];
      }

      const hits = [];
      const dataUrlMatches = text.match(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+/g) || [];
      dataUrlMatches.forEach(match => {
        try { hits.push(normalizeToDataUrl(match)); } catch {}
      });

      const markdownMatches = text.match(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g) || [];
      markdownMatches.forEach(match => {
        const urlMatch = match.match(/\((https?:\/\/[^)\s]+)\)/);
        if (urlMatch?.[1]) {
          hits.push({ src: urlMatch[1], kind: "url" });
        }
      });

      const imageUrlMatches = text.match(/https?:\/\/[^\s"'<>`]+?\.(?:png|jpe?g|gif|webp)(?:\?[^\s"'<>`]*)?/gi) || [];
      imageUrlMatches.forEach(url => {
        hits.push({ src: url, kind: "url" });
      });

      const rawB64Matches = text.match(/[A-Za-z0-9+/=\s]{500,}/g) || [];
      rawB64Matches.forEach(match => {
        try { hits.push(normalizeToDataUrl(match)); } catch {}
      });

      return dedupeImages(hits);
    }

    function dedupeImages(images) {
      const seen = new Set();
      return images.filter(item => {
        const key = item?.src || "";
        if (!key || seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      });
    }

    function extractImages(response, providerType = "openai_compatible") {
      if (providerType === "gemini") {
        const images = [];
        (Array.isArray(response?.candidates) ? response.candidates : []).forEach(candidate => {
          (Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []).forEach(part => {
            const inlineData = part?.inlineData || part?.inline_data;
            if (inlineData?.data) {
              try {
                images.push(normalizeToDataUrl(`data:${inlineData.mimeType || "image/png"};base64,${inlineData.data}`));
              } catch {}
            }
            if (typeof part?.text === "string") {
              images.push(...findImagesInText(part.text));
            }
          });
        });
        return dedupeImages(images);
      }

      if (providerType === "minimax_image") {
        const images = [];
        const payload = response?.data || {};
        const urlFields = [payload?.image_urls, payload?.images, payload?.urls];
        const base64Fields = [payload?.image_base64, payload?.base64, payload?.b64_json];

        urlFields.forEach(list => {
          (Array.isArray(list) ? list : (list ? [list] : [])).forEach(item => {
            const src = typeof item === "string" ? item : (item?.image_url || item?.url || "");
            if (src) images.push({ src, kind: "url" });
          });
        });

        base64Fields.forEach(list => {
          (Array.isArray(list) ? list : (list ? [list] : [])).forEach(item => {
            const raw = typeof item === "string" ? item : (item?.image_base64 || item?.b64_json || item?.base64 || "");
            if (raw) {
              try { images.push(normalizeToDataUrl(raw)); } catch {}
            }
          });
        });

        if (!images.length) {
          images.push(...findImagesInText(JSON.stringify(response)));
        }
        return dedupeImages(images);
      }

      const images = [];
      (Array.isArray(response?.data) ? response.data : []).forEach(item => {
        if (item?.url) images.push({ src: item.url, kind: "url" });
        else if (item?.b64_json) {
          try { images.push(normalizeToDataUrl(item.b64_json)); } catch {}
        }
      });

      (Array.isArray(response?.choices) ? response.choices : []).forEach(choice => {
        const msg = choice?.message || choice?.delta || {};
        const content = msg?.content;

        if (typeof content === "string") {
          images.push(...findImagesInText(content));
        } else if (Array.isArray(content)) {
          content.forEach(part => {
            if (part?.type === "image_url" && part?.image_url) {
              const url = typeof part.image_url === "string" ? part.image_url : part.image_url.url;
              if (url) {
                if (url.startsWith("data:")) {
                  try { images.push(normalizeToDataUrl(url)); } catch {}
                } else {
                  images.push({ src: url, kind: "url" });
                }
              }
            }

            if (typeof part?.text === "string") {
              images.push(...findImagesInText(part.text));
            }
          });
        }
      });

      if (!images.length) {
        images.push(...findImagesInText(JSON.stringify(response)));
      }

      return dedupeImages(images);
    }

    async function sendChatMessage() {
      const profile = getSelectedProfile("chat");
      const userText = refs.chatInput.value.trim();
      if (!profile) return setStatus(refs.chatStatus, "请先选择对话配置", "error");
      if (!userText) return setStatus(refs.chatStatus, "请输入对话内容", "error");

      let conversation = getCurrentConversation();
      if (!conversation) {
        conversation = createConversation(false);
        state.currentConversationId = conversation.id;
      }

      var savedMessages = null;
      if (state.editingMessageIndex !== null) {
        var idx = state.editingMessageIndex;
        savedMessages = conversation.messages.slice(idx);
        conversation.messages = conversation.messages.slice(0, idx);
        exitEditState();
      }

      conversation.profileId = profile.id;
      conversation.profileSnapshot = buildProfileSnapshot(profile);
      conversation.messages.push({ role: "user", content: userText, createdAt: Date.now() });
      refreshConversationTitle(conversation);
      conversation.updatedAt = Date.now();
      persistConversations();

      refs.chatInput.value = "";
      renderConversationList();
      renderChatMessages();
      renderHeaderMeta();

      refs.sendChatBtn.disabled = true;
      refs.sendChatBtn.innerHTML = '<span class="spinner"></span><span>发送中...</span>';
      setStatus(refs.chatStatus, "正在请求对话接口...", "info");

      try {
        const request = buildChatRequest(profile, conversation.messages.map(({ role, content }) => ({ role, content })));
        const result = await requestJSON(request.url, request.options);
        state.lastChatRawResponse = result.rawText;

        if (!result.ok || hasProviderApiError(result.data)) throw new Error(readError(result.data, result.status));

        const assistantText = extractChatContent(result.data, profile.providerType);
        if (!assistantText) throw new Error("未从响应中识别到 AI 消息内容");

        conversation.messages.push({ role: "assistant", content: assistantText, createdAt: Date.now() });
        conversation.updatedAt = Date.now();
        persistConversations();
        renderConversationList();
        renderChatMessages();
        renderHeaderMeta();
        setStatus(refs.chatStatus, "对话成功，记录已自动保存", "success");
      } catch (error) {
        conversation.messages.pop();
        if (savedMessages && savedMessages.length) {
          conversation.messages = conversation.messages.concat(savedMessages);
        }
        refreshConversationTitle(conversation);
        conversation.updatedAt = Date.now();
        persistConversations();
        renderConversationList();
        renderChatMessages();
        renderHeaderMeta();
        setStatus(refs.chatStatus, "对话失败：" + error.message, "error");
      } finally {
        refs.sendChatBtn.disabled = false;
        refs.sendChatBtn.innerHTML = "<span>发送</span>";
      }
    }

    async function generateImage() {
      const profile = getSelectedProfile("image");
      const prompt = refs.imagePrompt.value.trim();
      const size = getSelectedImageSize();
      const n = Number(refs.imageCount.value);

      if (!profile) return setStatus(refs.imageStatus, "请先选择生图配置", "error");
      if (!prompt) return setStatus(refs.imageStatus, "请输入生图 Prompt", "error");
      if (!size) return setStatus(refs.imageStatus, "请输入图片尺寸", "error");
      if (!Number.isInteger(n) || n < 1) return setStatus(refs.imageStatus, "生成张数必须是大于等于 1 的整数", "error");

      refs.imageResults.innerHTML = `
        <div class="rounded-[24px] border border-slate-200 bg-white/80 p-6 md:col-span-2 2xl:col-span-3">
          <div class="flex items-center gap-3 text-sm text-slate-600">
            <span class="spinner"></span>
            <span>正在生成图片，请稍候...</span>
          </div>
        </div>
      `;
      refs.generateImageBtn.disabled = true;
      refs.generateImageBtn.innerHTML = '<span class="spinner"></span><span>生成中...</span>';
      setStatus(refs.imageStatus, "正在请求生图接口...", "info");

      try {
        await ensureImageHistoryLoaded();
        const request = buildImageRequest(profile, prompt, size, n);
        const rawResponses = [];
        const images = [];

        for (let i = 0; i < request.repeat; i += 1) {
          const result = await requestJSON(request.url, request.options);
          if (!result.ok || hasProviderApiError(result.data)) throw new Error(readError(result.data, result.status));
          rawResponses.push(request.repeat === 1 ? result.data : { index: i + 1, response: result.data });
          images.push(...extractImages(result.data, profile.providerType));
        }

        state.lastImageRawResponse = JSON.stringify(rawResponses.length === 1 ? rawResponses[0] : rawResponses, null, 2);

        if (!images.length) {
          refs.imageResults.innerHTML = `
            <div class="rounded-[24px] border border-amber-200 bg-amber-50 p-5 text-sm text-amber-800 md:col-span-2 2xl:col-span-3">
              未识别到图片数据，下面展示原始响应，方便调试。
              <pre class="custom-scrollbar mt-3 max-h-80 overflow-auto rounded-[18px] bg-slate-950 p-4 text-xs leading-6 text-slate-100">${escapeHtml(state.lastImageRawResponse)}</pre>
            </div>
          `;
          return setStatus(refs.imageStatus, "未识别到图片，已显示原始响应", "error");
        }

        addImageHistory(createImageHistoryEntry(profile, prompt, size, images));
        renderImageHistoryIfVisible();
        setStatus(refs.imageStatus, "图片生成成功，共 " + images.length + " 张", "success");
      } catch (error) {
        renderImageHistoryIfVisible();
        setStatus(refs.imageStatus, "生图失败：" + error.message, "error");
      } finally {
        refs.generateImageBtn.disabled = false;
        refs.generateImageBtn.innerHTML = "<span>生成图片</span>";
      }
    }

    async function downloadImage(src, filename) {
      try {
        const blob = src.startsWith("data:")
          ? dataUrlToBlob(src)
          : await fetchImageBlob(src);
        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = blobUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();

        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      } catch (error) {
        setStatus(refs.imageStatus, "下载失败：" + error.message + "。如果是外链图片，目标服务器可能未开启 CORS 下载。", "error");
      }
    }

    async function openImageInNewTab(src) {
      try {
        const blob = src.startsWith("data:")
          ? dataUrlToBlob(src)
          : await fetchImageBlob(src);

        const blobUrl = URL.createObjectURL(blob);
        const win = window.open("", "_blank");

        if (!win) {
          URL.revokeObjectURL(blobUrl);
          throw new Error("浏览器拦截了新标签页，请允许弹窗后重试");
        }

        win.opener = null;
        win.location.href = blobUrl;

        setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
      } catch (error) {
        if (!src.startsWith("data:")) {
          const win = window.open("", "_blank");
          if (win) {
            win.opener = null;
            win.location.href = src;
            return;
          }
        }
        setStatus(refs.imageStatus, "打开失败：" + error.message, "error");
      }
    }

    async function fetchImageBlob(src) {
      const response = await fetch(src, { mode: "cors" });
      if (!response.ok) {
        throw new Error("图片下载请求失败，状态码：" + response.status);
      }
      return await response.blob();
    }

    function dataUrlToBlob(dataUrl) {
      const parts = dataUrl.split(",");
      if (parts.length < 2) {
        throw new Error("无效的图片数据");
      }

      const mimeMatch = parts[0].match(/data:(.*?);base64/);
      const mimeType = mimeMatch?.[1] || "image/png";
      const binary = atob(parts[1]);
      const bytes = new Uint8Array(binary.length);

      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }

      return new Blob([bytes], { type: mimeType });
    }

    function createImageHistoryEntry(profile, prompt, size, images) {
      return {
        id: createId("image_history"),
        createdAt: Date.now(),
        prompt,
        size,
        profileName: profile?.name || "未命名配置",
        providerLabel: getProviderLabel(profile?.providerType),
        model: profile?.model || "",
        images
      };
    }

    function addImageHistory(entry) {
      state.imageHistory.unshift(entry);
      state.imageHistory = state.imageHistory.slice(0, 20);
      persistImageHistory().catch(() => {
        setStatus(refs.imageStatus, "图片历史保存失败，当前记录仅保留在本次页面会话中", "error");
      });
    }

    function formatTime(timestamp) {
      try {
        return new Date(timestamp).toLocaleString("zh-CN", { hour12: false });
      } catch {
        return String(timestamp || "");
      }
    }

    function renderImageHistory() {
      if (!state.imageHistoryLoaded) {
        refs.imageResults.innerHTML = `
          <div class="rounded-[22px] border border-dashed border-slate-200 bg-white/80 p-5 text-sm text-slate-500 md:col-span-2 2xl:col-span-3">
            正在加载生图历史...
          </div>
        `;
        return;
      }

      if (!state.imageHistory.length) {
        refs.imageResults.innerHTML = `
          <div class="rounded-[22px] border border-dashed border-slate-200 bg-white/80 p-5 text-sm text-slate-500 md:col-span-2 2xl:col-span-3">
            生成结果会显示在这里，刷新页面后也会保留最近的生图记录。
          </div>
        `;
        return;
      }

      refs.imageResults.innerHTML = state.imageHistory.map(record => `
        <div class="rounded-[26px] border border-slate-200 bg-white/88 p-4 shadow-sm md:col-span-2 2xl:col-span-3">
          <div class="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div class="min-w-0">
              <div class="text-sm font-semibold text-slate-900">${escapeHtml(record.profileName)} / ${escapeHtml(record.model)}</div>
              <div class="mt-1 text-xs text-slate-500">${escapeHtml(record.providerLabel)} · ${escapeHtml(record.size)} · ${escapeHtml(formatTime(record.createdAt))}</div>
            </div>
            <div class="flex items-center gap-2">
              <div class="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-500">${record.images.length} 张</div>
              <button type="button" data-action="remove-image-history" data-id="${record.id}" class="pill-btn bg-red-50 px-3 py-2 text-xs font-medium text-red-600 ring-1 ring-red-100 transition hover:bg-red-100">
                删除记录
              </button>
            </div>
          </div>
          <div class="mb-4 rounded-[18px] bg-slate-50 px-4 py-3 text-sm leading-7 text-slate-700 ring-1 ring-slate-100">
            ${escapeHtml(record.prompt)}
          </div>
          <div class="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
            ${record.images.map((item, index) => `
              <div class="overflow-hidden rounded-[22px] border border-slate-200 bg-white shadow-sm">
                <img src="${item.src}" alt="生成图片 ${index + 1}" loading="lazy" decoding="async" fetchpriority="low" class="h-64 w-full bg-slate-100 object-cover" />
                <div class="space-y-3 p-4">
                  <div class="flex items-center justify-between text-xs text-slate-500">
                    <span>图片 ${index + 1}</span>
                    <span>${item.kind}</span>
                  </div>
                  <div class="grid gap-3 sm:grid-cols-2">
                    <button type="button" data-action="open-image" data-src="${item.src}" class="pill-btn bg-slate-100 px-4 py-2.5 text-center text-sm font-medium text-slate-700 transition hover:bg-slate-200">新标签页打开</button>
                    <button type="button" data-action="download-image" data-src="${item.src}" data-filename="ai-image-${record.id}-${index + 1}.png" class="pill-btn bg-emerald-600 px-4 py-2.5 text-center text-sm font-medium text-white transition hover:bg-emerald-700">下载</button>
                  </div>
                </div>
              </div>
            `).join("")}
          </div>
        </div>
      `).join("");
    }

    function renderImageHistoryIfVisible() {
      if (state.activeTab === "image") {
        renderImageHistory();
      }
    }

    function buildChatRequest(profile, messages) {
      if (profile.providerType === "minimax_official") {
        return {
          url: buildApiUrl(profile.baseUrl, "v1/text/chatcompletion_v2"),
          options: {
            method: "POST",
            headers: { "Authorization": "Bearer " + profile.apiKey, "Content-Type": "application/json" },
            body: JSON.stringify({
              model: profile.model,
              messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages]
            })
          }
        };
      }

      if (profile.providerType === "anthropic") {
        return {
          url: buildApiUrl(profile.baseUrl, "v1/messages"),
          options: {
            method: "POST",
            headers: { "x-api-key": profile.apiKey, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
            body: JSON.stringify({
              model: profile.model,
              system: SYSTEM_PROMPT,
              max_tokens: 1024,
              messages: messages.map(item => ({ role: item.role === "assistant" ? "assistant" : "user", content: item.content }))
            })
          }
        };
      }

      if (profile.providerType === "gemini") {
        const contents = messages.map(item => ({ role: item.role === "assistant" ? "model" : "user", parts: [{ text: item.content }] }));
        if (contents[0]?.role === "user") contents[0].parts[0].text = SYSTEM_PROMPT + "\n\n" + contents[0].parts[0].text;
        else contents.unshift({ role: "user", parts: [{ text: SYSTEM_PROMPT }] });
        return {
          url: buildApiUrl(profile.baseUrl, "v1beta/models/" + encodeURIComponent(profile.model) + ":generateContent"),
          options: {
            method: "POST",
            headers: { "x-goog-api-key": profile.apiKey, "Content-Type": "application/json" },
            body: JSON.stringify({ contents })
          }
        };
      }

      if (profile.providerType === "openai_responses") {
        return {
          url: buildApiUrl(profile.baseUrl, "v1/responses"),
          options: {
            method: "POST",
            headers: { "Authorization": "Bearer " + profile.apiKey, "Content-Type": "application/json" },
            body: JSON.stringify({
              model: profile.model,
              instructions: SYSTEM_PROMPT,
              input: messages.map(item => ({ role: item.role, content: item.content }))
            })
          }
        };
      }

      if (OPENAI_CHAT_PROVIDER_TYPES.has(profile.providerType)) {
        return {
          url: buildOpenAICompatibleUrl(profile.baseUrl, "chat/completions"),
          options: {
            method: "POST",
            headers: { "Authorization": "Bearer " + profile.apiKey, "Content-Type": "application/json" },
            body: JSON.stringify({ model: profile.model, messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages] })
          }
        };
      }

      return {
        url: buildApiUrl(profile.baseUrl, "v1/chat/completions"),
        options: {
          method: "POST",
          headers: { "Authorization": "Bearer " + profile.apiKey, "Content-Type": "application/json" },
          body: JSON.stringify({ model: profile.model, messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages] })
        }
      };
    }

    function buildImageRequest(profile, prompt, size, n) {
      if (profile.providerType === "anthropic") {
        throw new Error("Anthropic Messages API 没有统一的标准生图接口，请改用 OpenAI 兼容、国产 OpenAI 兼容、MiniMax 官方生图或 Gemini。");
      }

      if (profile.providerType === "gemini") {
        return {
          url: buildApiUrl(profile.baseUrl, "v1beta/models/" + encodeURIComponent(profile.model) + ":generateContent"),
          repeat: n,
          options: {
            method: "POST",
            headers: { "x-goog-api-key": profile.apiKey, "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text: `${prompt}\n\n期望图片尺寸：${size}` }] }],
              generationConfig: { responseModalities: ["TEXT", "IMAGE"] }
            })
          }
        };
      }

      if (profile.providerType === "minimax_image") {
        if (n > 9) {
          throw new Error("MiniMax 官方生图单次最多生成 9 张图片，请把张数调整到 9 以内。");
        }
        const dimensions = parseImageSize(size);
        if (!dimensions) {
          throw new Error("MiniMax 官方生图需要宽x高格式尺寸，例如 1024x1024。");
        }
        if (!isValidMiniMaxDimension(dimensions.width) || !isValidMiniMaxDimension(dimensions.height)) {
          throw new Error("MiniMax 官方生图要求宽高在 512 到 2048 之间，且必须是 8 的倍数。");
        }
        return {
          url: buildApiUrl(profile.baseUrl, "v1/image_generation"),
          repeat: 1,
          options: {
            method: "POST",
            headers: { "Authorization": "Bearer " + profile.apiKey, "Content-Type": "application/json" },
            body: JSON.stringify({
              model: profile.model,
              prompt,
              width: dimensions.width,
              height: dimensions.height,
              n,
              response_format: "base64"
            })
          }
        };
      }

      if (profile.providerType === "cn_openai") {
        return {
          url: buildOpenAICompatibleUrl(profile.baseUrl, "images/generations"),
          repeat: 1,
          options: {
            method: "POST",
            headers: { "Authorization": "Bearer " + profile.apiKey, "Content-Type": "application/json" },
            body: JSON.stringify({
              model: profile.model,
              prompt,
              size,
              n
            })
          }
        };
      }

      if (OPENAI_IMAGE_PROVIDER_TYPES.has(profile.providerType)) {
        return {
          url: buildOpenAICompatibleUrl(profile.baseUrl, "images/generations"),
          repeat: 1,
          options: {
            method: "POST",
            headers: { "Authorization": "Bearer " + profile.apiKey, "Content-Type": "application/json" },
            body: JSON.stringify({
              model: profile.model,
              prompt,
              size,
              n,
              response_format: "b64_json"
            })
          }
        };
      }

      return {
        url: buildApiUrl(profile.baseUrl, "v1/images/generations"),
        repeat: 1,
        options: {
          method: "POST",
          headers: { "Authorization": "Bearer " + profile.apiKey, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: profile.model,
            prompt,
            size,
            n,
            response_format: "b64_json"
          })
        }
      };
    }

    async function requestJSON(url, options) {
      const response = await fetch(url, options);
      const rawText = await response.text();
      let data;
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch (error) {
        throw new Error("返回内容不是合法 JSON：\n" + rawText);
      }
      return { ok: response.ok, status: response.status, data, rawText: rawText || "空响应" };
    }

    function hasProviderApiError(data) {
      return Number.isFinite(data?.base_resp?.status_code) && data.base_resp.status_code !== 0;
    }

    function readError(data, status) {
      return data?.base_resp?.status_msg || data?.error?.message || data?.message || ("请求失败，HTTP 状态码：" + status);
    }

    function renderAll() {
      renderMainView();
      renderOpenModals();
    }

    function renderMainView() {
      refs.conversationCountText.textContent = state.conversations.length + " 条";
      renderProfileSelect("chat");
      renderProfileSelect("image");
      renderConversationList();
      renderHeaderMeta();

      if (state.activeTab === "chat") {
        renderChatMessages();
      } else {
        renderImageHistory();
      }
    }

    function renderOpenModals() {
      if (isModalOpen("configModal")) {
        renderProfileForm("chat");
        renderProfileForm("image");
      }

      if (isModalOpen("modelsModal")) {
        renderProfileList("chat");
        renderProfileList("image");
      }
    }

    function renderProfileForm(kind) {
      const meta = profileMeta[kind];
      const profile = state[meta.listKey].find(item => item.id === state[meta.editingKey]) || null;
      fillProfileForm(kind, profile);
      meta.countTextEl.textContent = state[meta.listKey].length + " 条";
      setSiteLockedFields(kind, profile?.siteProfileSource === SITE_PROFILE_SOURCE);
      renderSiteKeySelectors();
    }

    function renderProfileList(kind) {
      const meta = profileMeta[kind];
      const list = [...state[meta.listKey]].sort((a, b) => {
        const aSite = a.siteProfileSource === SITE_PROFILE_SOURCE ? 1 : 0;
        const bSite = b.siteProfileSource === SITE_PROFILE_SOURCE ? 1 : 0;
        if (aSite !== bSite) return bSite - aSite;
        return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
      });
      if (!list.length) {
        meta.listEl.innerHTML = `<div class="rounded-[22px] border border-dashed border-slate-200 bg-white/70 p-4 text-sm text-slate-500">${meta.emptyText}</div>`;
        return;
      }

      meta.listEl.innerHTML = list.map(item => {
        const isActive = item.id === state[meta.selectedKey];
        const isEditing = item.id === state[meta.editingKey];
        const isSite = item.siteProfileSource === SITE_PROFILE_SOURCE;
        const maskedKey = item.apiKey ? "••••" + item.apiKey.slice(-4) : "未填写";
        return `
          <div class="profile-card ${isSite ? "site-profile-card" : ""} rounded-[24px] border p-4 ${isActive ? "border-blue-200 bg-blue-50/70" : "border-slate-200 bg-white/80"}">
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <div class="truncate text-sm font-semibold text-slate-900">${escapeHtml(item.name)}</div>
                <div class="mt-1 text-xs text-slate-500">${escapeHtml(getProviderLabel(item.providerType))}</div>
              </div>
              <div class="flex gap-2">
                ${isSite ? '<span class="rounded-full bg-cyan-100 px-3 py-1 text-[11px] font-semibold text-cyan-700">本站点</span>' : ""}
                ${isActive ? '<span class="rounded-full bg-blue-100 px-3 py-1 text-[11px] font-medium text-blue-700">使用中</span>' : ""}
                ${isEditing ? '<span class="rounded-full bg-slate-100 px-3 py-1 text-[11px] font-medium text-slate-500">编辑中</span>' : ""}
              </div>
            </div>
            <div class="mt-3 grid gap-1 text-xs text-slate-500">
              <div>模型：${escapeHtml(item.model)}</div>
              <div>地址：${escapeHtml(item.baseUrl)}</div>
              <div>Key：${escapeHtml(maskedKey)}</div>
            </div>
            <div class="mt-4 grid gap-2 sm:grid-cols-3">
              <button data-kind="${kind}" data-action="use" data-id="${item.id}" class="pill-btn bg-white px-3 py-2 text-xs font-medium text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50">使用</button>
              <button data-kind="${kind}" data-action="edit" data-id="${item.id}" class="pill-btn bg-white px-3 py-2 text-xs font-medium text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50">编辑</button>
              <button data-kind="${kind}" data-action="remove" data-id="${item.id}" class="pill-btn bg-red-50 px-3 py-2 text-xs font-medium text-red-600 ring-1 ring-red-100 transition hover:bg-red-100">删除</button>
            </div>
          </div>
        `;
      }).join("");
    }

    function renderProfileSelect(kind) {
      const meta = profileMeta[kind];
      const list = state[meta.listKey];
      if (!list.length) {
        meta.selectEl.innerHTML = `<option value="">请先保存${meta.title}</option>`;
        meta.selectEl.value = "";
        return;
      }

      meta.selectEl.innerHTML = [`<option value="">当前未选择${meta.title}</option>`]
        .concat(list.map(item => `<option value="${item.id}">${escapeHtml(item.name)} | ${escapeHtml(getProviderLabel(item.providerType))} | ${escapeHtml(item.model)}</option>`))
        .join("");
      meta.selectEl.value = state[meta.selectedKey] || "";
    }

    function renderConversationList() {
      if (!state.conversations.length) {
        refs.conversationList.innerHTML = `<div class="rounded-[22px] border border-dashed border-slate-200 bg-white/70 p-4 text-sm text-slate-500">还没有对话记录。</div>`;
        return;
      }

      refs.conversationList.innerHTML = state.conversations.map(item => {
        const isActive = item.id === state.currentConversationId;
        const count = Array.isArray(item.messages) ? item.messages.length : 0;
        return `
        <div data-action="open-conversation" data-id="${item.id}" class="rounded-[24px] border p-4 cursor-pointer ${isActive ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white/80 text-slate-900"}">
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <div class="truncate text-sm font-semibold">${escapeHtml(item.title || "新对话")}</div>
                <div class="mt-1 text-xs ${isActive ? "text-slate-300" : "text-slate-500"}">${count} 条消息</div>
              </div>
              <span class="rounded-full ${isActive ? "bg-white/12 text-white" : "bg-slate-100 text-slate-500"} px-3 py-1 text-[11px] font-medium">${isActive ? "当前" : "历史"}</span>
            </div>
            <div class="mt-3 text-xs ${isActive ? "text-slate-300" : "text-slate-500"}">
              <div>配置：${escapeHtml(item.profileSnapshot?.profileName || "未绑定配置")}</div>
              <div class="mt-1">类型：${escapeHtml(item.profileSnapshot?.providerLabel || "未绑定配置")}</div>
              <div class="mt-1">模型：${escapeHtml(item.profileSnapshot?.model || "未设置")}</div>
            </div>
            <div class="mt-4 grid gap-2 sm:grid-cols-2">
              <button data-action="open-conversation" data-id="${item.id}" class="pill-btn ${isActive ? "bg-white/12 text-white" : "bg-white text-slate-700 ring-1 ring-slate-200"} px-3 py-2 text-xs font-medium transition hover:opacity-90">打开</button>
              <button data-action="remove-conversation" data-id="${item.id}" class="pill-btn ${isActive ? "bg-red-500/20 text-red-100 ring-1 ring-white/10" : "bg-red-50 text-red-600 ring-1 ring-red-100"} px-3 py-2 text-xs font-medium transition hover:opacity-90">删除</button>
            </div>
          </div>
        `;
      }).join("");
    }

    function renderChatMessages() {
      const conversation = getCurrentConversation();
      if (!conversation || !conversation.messages.length) {
        refs.chatMessages.innerHTML = `<div data-placeholder="true" class="rounded-[22px] border border-dashed border-slate-200 bg-white/80 p-5 text-sm text-slate-500">当前对话为空，发送第一条消息后会自动保存到本地。</div>`;
        return;
      }

      refs.chatMessages.innerHTML = conversation.messages.map((item, i) => {
        const isUser = item.role === "user";
        const contentHtml = isUser ? escapeHtml(item.content) : renderMarkdown(item.content);
        const actionBtn = isUser
          ? `<button data-action="edit-user" class="msg-edit-btn">修改</button>`
          : `<button data-action="copy-ai" class="msg-copy-btn">复制</button>`;
        if (isUser) {
          return `<div class="msg-row user-msg-row"><div class="chat-bubble user-bubble shadow-sm" data-message-index="${i}" data-role="user">${contentHtml}${actionBtn}</div></div>`;
        }
        return `<div class="flex msg-row justify-start"><div class="chat-bubble shadow-sm border border-slate-200 bg-white text-slate-800" data-message-index="${i}" data-role="assistant"><div class="markdown-content">${contentHtml}</div>${actionBtn}</div></div>`;
      }).join("");
      refs.chatMessages.scrollTop = refs.chatMessages.scrollHeight;
    }

    function renderHeaderMeta() {
      const conversation = getCurrentConversation();
      const chatProfile = getSelectedProfile("chat");
      const imageProfile = getSelectedProfile("image");

      refs.currentConversationBadge.textContent = "当前对话：" + (conversation?.title || "新对话");

      refs.chatModelMeta.textContent = chatProfile
        ? `${chatProfile.name} / ${getProviderLabel(chatProfile.providerType)} / ${chatProfile.model}`
        : (conversation?.profileSnapshot?.profileName ? `${conversation.profileSnapshot.profileName} / ${conversation.profileSnapshot.providerLabel} / ${conversation.profileSnapshot.model}` : "暂未选择配置");

      refs.imageModelMeta.textContent = imageProfile
        ? `${imageProfile.name} / ${getProviderLabel(imageProfile.providerType)} / ${imageProfile.model}`
        : "暂未选择配置";
    }

    function getSelectedImageSize() {
      return refs.imageSize.value === "custom"
        ? refs.customImageSize.value.trim()
        : refs.imageSize.value.trim();
    }

    function syncImageSizeInput() {
      const isCustom = refs.imageSize.value === "custom";
      refs.customImageSize.classList.toggle("hidden", !isCustom);
    }

    function bindEvents() {
      refs.openConfigModalBtn.addEventListener("click", () => openModal("configModal"));
      refs.openModelsModalBtn.addEventListener("click", () => openModal("modelsModal"));
      document.querySelectorAll("[data-close-modal]").forEach(btn => btn.addEventListener("click", () => closeModal(btn.dataset.closeModal)));
      [refs.configModal, refs.modelsModal].forEach(modal => {
        modal.addEventListener("click", event => {
          if (event.target === modal) closeModal(modal.id);
        });
      });

      refs.createChatConfigBtn.addEventListener("click", () => saveConfig("chat", "create"));
      refs.updateChatConfigBtn.addEventListener("click", () => saveConfig("chat", "update"));
      refs.createImageConfigBtn.addEventListener("click", () => saveConfig("image", "create"));
      refs.updateImageConfigBtn.addEventListener("click", () => saveConfig("image", "update"));
      refs.siteChatConfigBtn?.addEventListener("click", () => applySiteConfig("chat"));
      refs.siteImageConfigBtn?.addEventListener("click", () => applySiteConfig("image"));
      refs.siteChatProviderType?.addEventListener("change", () => applySiteProviderChange("chat"));
      refs.siteImageProviderType?.addEventListener("change", () => applySiteProviderChange("image"));
      refs.chatModel.addEventListener("focus", openChatModelPicker);
      refs.chatModel.addEventListener("click", openChatModelPicker);
      refs.closeChatModelPicker?.addEventListener("click", closeChatModelPicker);
      refs.chatModelPickerList?.addEventListener("click", event => {
        const button = event.target.closest("[data-model-name]");
        if (!button) return;
        refs.chatModel.value = button.dataset.modelName || "";
        closeChatModelPicker();
        refs.chatModel.focus();
      });
      document.addEventListener("click", event => {
        if (!refs.chatModelPicker || refs.chatModelPicker.classList.contains("hidden")) return;
        if (refs.chatModelPicker.contains(event.target) || refs.chatModel.contains(event.target)) return;
        closeChatModelPicker();
      });

      refs.newChatProfileBtn.addEventListener("click", () => {
        state.editingChatProfileId = "";
        fillProfileForm("chat", null);
        setSiteLockedFields("chat", false);
        setStatus(refs.chatConfigStatus, "已切换到新建对话配置模式", "info");
      });

      refs.newImageProfileBtn.addEventListener("click", () => {
        state.editingImageProfileId = "";
        fillProfileForm("image", null);
        setSiteLockedFields("image", false);
        setStatus(refs.imageConfigStatus, "已切换到新建生图配置模式", "info");
      });

      refs.deleteChatProfileBtn.addEventListener("click", () => removeProfile("chat", state.editingChatProfileId));
      refs.deleteImageProfileBtn.addEventListener("click", () => removeProfile("image", state.editingImageProfileId));

      refs.chatProfileList.addEventListener("click", handleProfileListClick);
      refs.imageProfileList.addEventListener("click", handleProfileListClick);
      refs.conversationList.addEventListener("click", handleConversationListClick);
      refs.imageResults.addEventListener("click", async event => {
        const openButton = event.target.closest('[data-action="open-image"]');
        if (openButton) {
          openButton.disabled = true;
          const oldText = openButton.textContent;
          openButton.textContent = "打开中...";
          await openImageInNewTab(openButton.dataset.src);
          openButton.disabled = false;
          openButton.textContent = oldText;
          return;
        }

        const removeButton = event.target.closest('[data-action="remove-image-history"]');
        if (removeButton) {
          removeImageHistory(removeButton.dataset.id);
          return;
        }

        const button = event.target.closest('[data-action="download-image"]');
        if (!button) return;
        button.disabled = true;
        const oldText = button.textContent;
        button.textContent = "下载中...";
        await downloadImage(button.dataset.src, button.dataset.filename);
        button.disabled = false;
        button.textContent = oldText;
      });

      refs.chatProfileSelect.addEventListener("change", event => selectProfile("chat", event.target.value));
      refs.imageProfileSelect.addEventListener("change", event => selectProfile("image", event.target.value));
      refs.imageSize.addEventListener("change", syncImageSizeInput);
      refs.chatProviderType.addEventListener("change", () => updateProviderHint("chat"));
      refs.imageProviderType.addEventListener("change", () => updateProviderHint("image"));

      refs.newConversationBtn.addEventListener("click", () => createConversation(true));
      refs.clearAllConversationsBtn.addEventListener("click", clearAllConversations);
      refs.clearChatBtn.addEventListener("click", clearConversationMessages);
      refs.sendChatBtn.addEventListener("click", sendChatMessage);
      refs.generateImageBtn.addEventListener("click", generateImage);
      refs.chatInput.addEventListener("keydown", event => {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          sendChatMessage();
        }
      });

      refs.tabChat.addEventListener("click", () => switchTab("chat"));
      refs.tabImage.addEventListener("click", () => switchTab("image"));

      refs.cancelEditBtn.addEventListener("click", cancelEditMessage);

      refs.chatMessages.addEventListener("click", event => {
        const copyBtn = event.target.closest('[data-action="copy-ai"]');
        if (copyBtn) {
          const bubble = copyBtn.closest('[data-message-index]');
          if (bubble) copyAIMessageText(Number(bubble.dataset.messageIndex));
          return;
        }
        const editBtn = event.target.closest('[data-action="edit-user"]');
        if (editBtn) {
          const bubble = editBtn.closest('[data-message-index]');
          if (bubble) enterEditMessage(Number(bubble.dataset.messageIndex));
          return;
        }
        const codeCopyBtn = event.target.closest('[data-action="copy-code-block"]');
        if (codeCopyBtn) {
          copyCodeBlock(codeCopyBtn);
        }
      });
    }

    function handleProfileListClick(event) {
      const button = event.target.closest("button");
      if (!button) return;
      const { kind, action, id } = button.dataset;
      if (action === "use") return selectProfile(kind, id);
      if (action === "edit") {
        state[profileMeta[kind].editingKey] = id;
        renderProfileForm(kind);
        openModal("configModal");
        return setStatus(profileMeta[kind].statusEl, `已载入${profileMeta[kind].title}到编辑表单`, "info");
      }
      if (action === "remove") return removeProfile(kind, id);
    }

    function handleConversationListClick(event) {
      const button = event.target.closest("button");
      if (!button) return;
      const { action, id } = button.dataset;
      if (action === "open-conversation") return openConversation(id);
      if (action === "remove-conversation") return removeConversation(id);
    }

    function switchTab(tabName) {
      state.activeTab = tabName;
      const isChat = tabName === "chat";
      const showPanel = isChat ? refs.chatPanel : refs.imagePanel;
      const hidePanel = isChat ? refs.imagePanel : refs.chatPanel;
      hidePanel.classList.add("panel-hidden");
      hidePanel.classList.remove("panel-enter");
      showPanel.classList.remove("hidden", "panel-hidden");
      showPanel.classList.add("panel-enter");
      window.setTimeout(() => showPanel.classList.remove("panel-enter"), 260);
      refs.tabChat.classList.toggle("active", isChat);
      refs.tabImage.classList.toggle("active", !isChat);
      if (refs.topbarChatModel) refs.topbarChatModel.classList.toggle("hidden", !isChat);
      if (refs.topbarImageModel) refs.topbarImageModel.classList.toggle("hidden", isChat);

      if (isChat) {
        renderChatMessages();
        return;
      }

      if (state.imageHistoryLoaded) {
        renderImageHistory();
        return;
      }

      renderImageHistory();
      ensureImageHistoryLoaded().then(() => {
        if (state.activeTab === "image") {
          renderImageHistory();
        }
      });
    }

    function openModal(id) {
      const modal = $(id);
      modal.classList.remove("hidden");
      modal.classList.add("flex");
      document.body.classList.add("modal-open");
      window.requestAnimationFrame(() => {
        modal.classList.add("modal-open");
      });

      if (id === "configModal") {
        renderProfileForm("chat");
        renderProfileForm("image");
        refreshSiteKeySelectors();
        return;
      }

      if (id === "modelsModal") {
        renderProfileList("chat");
        renderProfileList("image");
      }
    }

    function closeModal(id) {
      const modal = $(id);
      modal.classList.remove("modal-open");
      window.setTimeout(() => {
        modal.classList.add("hidden");
        modal.classList.remove("flex");
        if (!document.querySelector(".modal-backdrop.modal-open")) {
          document.body.classList.remove("modal-open");
        }
      }, 260);
    }

    function normalizeProfile(profile) {
      return {
        ...profile,
        providerType: profile?.providerType || "openai_compatible",
        model: profile?.model || profile?.chatModel || profile?.imageModel || "",
        siteProfileSource: profile?.siteProfileSource || ""
      };
    }

    function buildApiUrl(baseUrl, path) {
      const cleanBase = String(baseUrl || "").trim().replace(/\/+$/, "");
      const cleanPath = String(path || "").trim().replace(/^\/+/, "");
      if (!cleanBase) return "/" + cleanPath;
      const baseLower = cleanBase.toLowerCase();
      const pathLower = cleanPath.toLowerCase();
      if (baseLower.endsWith("/" + pathLower)) return cleanBase;

      const prefixes = ["v1", "v1beta", "anthropic/v1"];
      for (const prefix of prefixes) {
        if (pathLower.startsWith(prefix + "/") && baseLower.endsWith("/" + prefix)) {
          return cleanBase + "/" + cleanPath.slice(prefix.length + 1);
        }
      }

      return cleanBase + "/" + cleanPath;
    }

    function shouldUseUnversionedOpenAIPath(baseUrl) {
      const normalized = String(baseUrl || "").trim().toLowerCase().replace(/\/+$/, "");
      return normalized.endsWith("/v1")
        || normalized.endsWith("/compatible-mode/v1")
        || normalized.includes("api.deepseek.com");
    }

    function buildOpenAICompatibleUrl(baseUrl, resourcePath) {
      return buildApiUrl(baseUrl, shouldUseUnversionedOpenAIPath(baseUrl) ? resourcePath : ("v1/" + resourcePath));
    }

    function parseImageSize(size) {
      const match = String(size || "").trim().match(/^(\d+)\s*x\s*(\d+)$/i);
      if (!match) return null;
      return { width: Number(match[1]), height: Number(match[2]) };
    }

    function isValidMiniMaxDimension(value) {
      return Number.isInteger(value) && value >= 512 && value <= 2048 && value % 8 === 0;
    }

    function readJSON(key, fallback) {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      try { return JSON.parse(raw); } catch { return fallback; }
    }

    function scheduleIdle(task) {
      if ("requestIdleCallback" in window) {
        window.requestIdleCallback(() => task(), { timeout: 1500 });
      } else {
        window.setTimeout(task, 120);
      }
    }

    function isModalOpen(id) {
      return !$(id).classList.contains("hidden");
    }

    function openImageHistoryDb() {
      return new Promise((resolve, reject) => {
        const request = indexedDB.open(IMAGE_DB.name, 1);

        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(IMAGE_DB.store)) {
            db.createObjectStore(IMAGE_DB.store, { keyPath: "id" });
          }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("无法打开图片历史数据库"));
      });
    }

    async function readImageHistoryFromDb() {
      try {
        const db = await openImageHistoryDb();
        return await new Promise((resolve, reject) => {
          const transaction = db.transaction(IMAGE_DB.store, "readonly");
          const store = transaction.objectStore(IMAGE_DB.store);
          const request = store.getAll();

          request.onsuccess = () => {
            const result = Array.isArray(request.result) ? request.result : [];
            result.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
            resolve(result);
          };
          request.onerror = () => reject(request.error || new Error("读取图片历史失败"));
        });
      } catch {
        return [];
      }
    }

    async function writeImageHistoryToDb(entries) {
      const db = await openImageHistoryDb();
      await new Promise((resolve, reject) => {
        const transaction = db.transaction(IMAGE_DB.store, "readwrite");
        const store = transaction.objectStore(IMAGE_DB.store);
        store.clear();
        entries.forEach(entry => store.put(entry));
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error || new Error("写入图片历史失败"));
      });
    }

    function persistProfiles() {
      localStorage.setItem(STORE.chatProfiles, JSON.stringify(state.chatProfiles));
      localStorage.setItem(STORE.imageProfiles, JSON.stringify(state.imageProfiles));
      localStorage.setItem(STORE.selectedChatProfileId, state.selectedChatProfileId || "");
      localStorage.setItem(STORE.selectedImageProfileId, state.selectedImageProfileId || "");
    }

    function persistConversations() {
      state.conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      localStorage.setItem(STORE.conversations, JSON.stringify(state.conversations));
      localStorage.setItem(STORE.currentConversationId, state.currentConversationId || "");
    }

    async function persistImageHistory() {
      await writeImageHistoryToDb(state.imageHistory);
      localStorage.removeItem(STORE.imageHistory);
    }

    function getProviderLabel(providerType) {
      return {
        openai_compatible: "OpenAI 兼容",
        cn_openai: "国产 OpenAI 兼容",
        minimax_openai: "MiniMax OpenAI 兼容",
        minimax_official: "MiniMax 官方文本",
        minimax_image: "MiniMax 官方生图",
        openai_responses: "OpenAI Responses",
        anthropic: "Anthropic Messages",
        gemini: "Google Gemini"
      }[providerType] || "OpenAI 兼容";
    }

    function getProviderHint(providerType, kind) {
      const hintMap = {
        openai_compatible: "标准 OpenAI 风格接口。Base URL 可填根地址，也可填到 `/v1`；页面会自动拼接常见路径。",
        cn_openai: kind === "chat"
          ? "适合 DeepSeek、智谱 GLM、阿里百炼、Kimi、火山方舟、硅基流动等 OpenAI 兼容聊天接口。建议直接填文档里的 SDK base_url。"
          : "适合支持 OpenAI 图片接口的国产平台。若平台不支持 `b64_json`，该类型会优先走更通用的 URL 返回格式。",
        minimax_openai: "MiniMax OpenAI 兼容聊天建议 Base URL 填 `https://api.minimaxi.com/v1`。",
        minimax_official: "MiniMax 官方文本接口建议 Base URL 填 `https://api.minimaxi.com`，页面会请求 `/v1/text/chatcompletion_v2`。",
        minimax_image: "MiniMax 官方生图建议 Base URL 填 `https://api.minimaxi.com`，页面会请求 `/v1/image_generation`，并优先返回 Base64 图片。",
        openai_responses: "适合 OpenAI Responses 风格接口。Base URL 可填根地址或 `/v1`。",
        anthropic: "适合标准 Anthropic Messages 接口。Base URL 可填根地址或 `/v1`。",
        gemini: "适合 Google Gemini 原生接口。Base URL 一般填 `https://generativelanguage.googleapis.com`。"
      };
      return hintMap[providerType] || hintMap.openai_compatible;
    }

    function updateProviderHint(kind) {
      const fields = profileMeta[kind].fields;
      const hintEl = kind === "chat" ? refs.chatProviderHint : refs.imageProviderHint;
      if (!hintEl) return;
      hintEl.textContent = getProviderHint(fields.providerType.value, kind);
    }

    function createId(prefix) {
      return prefix + "_" + Date.now() + "_" + Math.random().toString(16).slice(2, 8);
    }

    function escapeHtml(text) {
      return String(text)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
    }

    // ==========================================
    // MARKDOWN RENDERING
    // ==========================================

    function hasMarkdownLibs() {
      return typeof marked !== "undefined" && typeof DOMPurify !== "undefined";
    }

    function renderMarkdown(content) {
      if (!hasMarkdownLibs()) return escapeHtml(String(content || "").trim()).replace(/\n/g, "<br>");
      try {
        const rawHtml = marked.parse(String(content || "").trim(), { breaks: true, gfm: true });
        const cleanHtml = DOMPurify.sanitize(rawHtml, {
          ALLOWED_TAGS: ["h1","h2","h3","h4","h5","h6","p","br","strong","em","b","i","u","s","a","ul","ol","li",
            "blockquote","pre","code","table","thead","tbody","tr","th","td","hr","img","span","div","del","sub","sup"],
          ALLOWED_ATTR: ["href","title","target","rel","src","alt","class"]
        });
        return wrapCodeBlocks(cleanHtml);
      } catch (e) {
        return escapeHtml(content);
      }
    }

    function wrapCodeBlocks(html) {
      return html.replace(/(<pre><code\b[^>]*>[\s\S]*?<\/code><\/pre>)/g,
        '<div class="code-block-wrapper"><button class="code-copy-btn" data-action="copy-code-block">复制代码</button>$1</div>');
    }

    // ==========================================
    // AI MESSAGE COPY
    // ==========================================

    async function copyAIMessageText(index) {
      const conversation = getCurrentConversation();
      const msg = conversation?.messages?.[index];
      if (!msg || msg.role !== "assistant") return;
      const text = msg.content;
      const button = document.querySelector(`[data-message-index="${index}"][data-role="assistant"] .msg-copy-btn`);
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed"; ta.style.left = "-9999px";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
        }
        if (button) {
          button.textContent = "已复制";
          button.classList.add("copied");
          setTimeout(() => { button.textContent = "复制"; button.classList.remove("copied"); }, 1500);
        }
      } catch (e) {
        setStatus(refs.chatStatus, "复制失败：" + e.message, "error");
      }
    }

    async function copyCodeBlock(button) {
      const wrapper = button.closest(".code-block-wrapper");
      const code = wrapper?.querySelector("code");
      if (!code) return;
      const text = code.textContent || "";
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed"; ta.style.left = "-9999px";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
        }
        button.textContent = "已复制";
        button.classList.add("copied");
        setTimeout(() => { button.textContent = "复制代码"; button.classList.remove("copied"); }, 1500);
      } catch (e) {
        setStatus(refs.chatStatus, "复制失败：" + e.message, "error");
      }
    }

    // ==========================================
    // EDIT MESSAGE
    // ==========================================

    function enterEditMessage(index) {
      const conversation = getCurrentConversation();
      const msg = conversation?.messages?.[index];
      if (!msg || msg.role !== "user") return;
      if (refs.sendChatBtn.disabled) return;
      state.editingMessageIndex = index;
      refs.chatInput.value = msg.content;
      refs.chatInput.focus();
      refs.chatInput.setSelectionRange(refs.chatInput.value.length, refs.chatInput.value.length);
      updateEditModeUI();
    }

    function cancelEditMessage() {
      state.editingMessageIndex = null;
      refs.chatInput.value = "";
      updateEditModeUI();
    }

    function exitEditState() {
      if (state.editingMessageIndex !== null) {
        state.editingMessageIndex = null;
        updateEditModeUI();
      }
    }

    function updateEditModeUI() {
      const editing = state.editingMessageIndex !== null;
      refs.editNotice.classList.toggle("hidden", !editing);
      refs.sendChatBtn.innerHTML = editing ? "<span>重新发送</span>" : "<span>发送</span>";
    }

    function fillProfileForm(kind, profile) {
      const fields = profileMeta[kind].fields;
      fields.name.value = profile?.name || "";
      fields.providerType.value = profile?.providerType || "openai_compatible";
      fields.baseUrl.value = profile?.baseUrl || "";
      fields.apiKey.value = profile?.apiKey || "";
      fields.model.value = profile?.model || "";
      updateProviderHint(kind);
    }

    function setSiteLockedFields(kind, locked) {
      const fields = profileMeta[kind].fields;
      const site = getSiteFields(kind);
      if (site.providerType && fields.providerType.value !== site.providerType.value && locked) {
        site.providerType.value = fields.providerType.value === "anthropic" ? "anthropic" : "openai_compatible";
      }
      fields.name.readOnly = !!locked;
      fields.providerType.disabled = !!locked;
      fields.baseUrl.readOnly = !!locked;
      fields.apiKey.readOnly = !!locked;
      fields.name.classList.toggle("site-locked-input", !!locked);
      fields.providerType.classList.toggle("site-locked-input", !!locked);
      fields.baseUrl.classList.toggle("site-locked-input", !!locked);
      fields.apiKey.classList.toggle("site-locked-input", !!locked);
      if (locked) {
        fields.name.value = SITE_PROFILE_NAME;
        fields.baseUrl.value = siteBaseUrl(fields.providerType.value);
      }
    }

    function applySiteProviderChange(kind) {
      const meta = profileMeta[kind];
      const profile = state[meta.listKey].find(item => item.id === state[meta.editingKey]) || null;
      const site = getSiteFields(kind);
      const providerType = site.providerType?.value === "anthropic" ? "anthropic" : "openai_compatible";
      if (profile?.siteProfileSource === SITE_PROFILE_SOURCE) {
        profile.providerType = providerType;
        profile.baseUrl = siteBaseUrl(providerType);
        profile.updatedAt = Date.now();
        persistProfiles();
        fillProfileForm(kind, profile);
        setSiteLockedFields(kind, true);
        renderAll();
        setStatus(meta.statusEl, "站内协议已切换，URL 已自动适配", "success");
      }
    }

    function getSelectedProfile(kind) {
      const meta = profileMeta[kind];
      return state[meta.listKey].find(item => item.id === state[meta.selectedKey]) || null;
    }

    function buildProfileSnapshot(profile) {
      return {
        profileId: profile?.id || "",
        profileName: profile?.name || "未绑定配置",
        providerLabel: profile ? getProviderLabel(profile.providerType) : "未绑定配置",
        model: profile?.model || ""
      };
    }

    function createConversation(shouldRender = true) {
      exitEditState();
      const profile = getSelectedProfile("chat");
      const now = Date.now();
      const conversation = {
        id: createId("conversation"),
        title: "新对话",
        profileId: profile?.id || "",
        profileSnapshot: buildProfileSnapshot(profile),
        messages: [],
        createdAt: now,
        updatedAt: now
      };
      state.conversations.unshift(conversation);
      state.currentConversationId = conversation.id;
      persistConversations();
      if (shouldRender) {
        renderAll();
        setStatus(refs.chatStatus, "已创建新对话", "info");
      }
      return conversation;
    }

    function getCurrentConversation() {
      return state.conversations.find(item => item.id === state.currentConversationId) || null;
    }

    function refreshConversationTitle(conversation) {
      const firstUserMessage = conversation.messages.find(item => item.role === "user");
      conversation.title = firstUserMessage ? (firstUserMessage.content.replace(/\s+/g, " ").trim().slice(0, 24) || "新对话") : "新对话";
    }

    function updateCurrentConversationBinding() {
      const conversation = getCurrentConversation();
      const profile = getSelectedProfile("chat");
      if (!conversation) return;
      conversation.profileId = profile?.id || "";
      conversation.profileSnapshot = buildProfileSnapshot(profile);
      conversation.updatedAt = Date.now();
      persistConversations();
    }

    function selectProfile(kind, id) {
      const meta = profileMeta[kind];
      state[meta.selectedKey] = id;
      persistProfiles();
      if (kind === "chat") updateCurrentConversationBinding();
      renderAll();
      setStatus(kind === "chat" ? refs.chatStatus : refs.imageStatus, id ? meta.useText : `当前未选择${meta.title}`, id ? "success" : "info");
    }

    function removeProfile(kind, id) {
      if (!id) return setStatus(profileMeta[kind].statusEl, `当前没有正在编辑的${profileMeta[kind].title}`, "error");
      const meta = profileMeta[kind];
      state[meta.listKey] = state[meta.listKey].filter(item => item.id !== id);
      if (state[meta.selectedKey] === id) state[meta.selectedKey] = state[meta.listKey][0]?.id || "";
      if (state[meta.editingKey] === id) state[meta.editingKey] = state[meta.listKey][0]?.id || "";
      persistProfiles();
      if (kind === "chat") updateCurrentConversationBinding();
      renderAll();
      setStatus(meta.statusEl, `${meta.title}已删除`, "info");
    }

    function openConversation(id) {
      exitEditState();
      const conversation = state.conversations.find(item => item.id === id);
      if (!conversation) return;
      state.currentConversationId = id;
      if (conversation.profileId && state.chatProfiles.some(item => item.id === conversation.profileId)) {
        state.selectedChatProfileId = conversation.profileId;
      }
      persistProfiles();
      persistConversations();
      renderAll();
      switchTab("chat");
      setStatus(refs.chatStatus, "已切换到保存的对话记录", "info");
    }

    function removeConversation(id) {
      if (state.currentConversationId === id) exitEditState();
      state.conversations = state.conversations.filter(item => item.id !== id);
      if (!state.conversations.length) {
        const conversation = createConversation(false);
        state.currentConversationId = conversation.id;
      } else if (state.currentConversationId === id) {
        state.currentConversationId = state.conversations[0].id;
      }
      persistConversations();
      renderAll();
      setStatus(refs.chatStatus, "对话记录已删除", "info");
    }

    function clearAllConversations() {
      exitEditState();
      state.conversations = [];
      const conversation = createConversation(false);
      state.currentConversationId = conversation.id;
      persistConversations();
      renderAll();
      setStatus(refs.chatStatus, "已一键删除全部对话记录", "info");
    }

    async function removeImageHistory(id) {
      state.imageHistory = state.imageHistory.filter(item => item.id !== id);
      await persistImageHistory();
      renderImageHistoryIfVisible();
      setStatus(refs.imageStatus, "已删除这条生图记录", "info");
    }

    function clearConversationMessages() {
      exitEditState();
      const conversation = getCurrentConversation();
      if (!conversation) return;
      conversation.messages = [];
      conversation.title = "新对话";
      conversation.updatedAt = Date.now();
      persistConversations();
      renderConversationList();
      renderChatMessages();
      renderHeaderMeta();
      setStatus(refs.chatStatus, "当前对话已清空，但会话仍保留", "info");
    }

    (function initSidebarToggle() {
      var KEY = "ai_workbench_sidebar_collapsed";
      var sidebar = document.querySelector(".sidebar");
      var toggleBtn = document.getElementById("sidebarToggleBtn");
      var expandBtn = document.getElementById("sidebarExpandBtn");
      var isMobile = function () { return window.innerWidth <= 768; };
      function setCollapsed(c) {
        if (c) sidebar.classList.add("collapsed");
        else sidebar.classList.remove("collapsed");
        if (!isMobile()) localStorage.setItem(KEY, c ? "1" : "0");
      }
      if (!sidebar) return;
      if (!isMobile() && localStorage.getItem(KEY) === "1") setCollapsed(true);
      if (toggleBtn) toggleBtn.addEventListener("click", function () {
        if (isMobile()) { sidebar.classList.toggle("mobile-expanded"); return; }
        setCollapsed(true);
      });
      if (expandBtn) expandBtn.addEventListener("click", function () {
        if (isMobile()) { sidebar.classList.remove("mobile-expanded"); return; }
        setCollapsed(false);
      });
      window.addEventListener("resize", function () {
        if (isMobile()) { sidebar.classList.remove("collapsed"); }
        else { sidebar.classList.remove("mobile-expanded"); }
      });
    })();

    (function initThemeToggle() {
      const KEY = "neime_theme";
      const html = document.documentElement;
      const toggleBtn = document.getElementById("themeToggleBtn");
      if (!toggleBtn) return;
      const saved = localStorage.getItem(KEY) || "dark";
      html.setAttribute("data-theme", saved);
      toggleBtn.addEventListener("click", () => {
        const next = html.getAttribute("data-theme") === "dark" ? "light" : "dark";
        html.setAttribute("data-theme", next);
        localStorage.setItem(KEY, next);
      });
    })();

    window.addEventListener("DOMContentLoaded", () => {
      loadConfig();
      bindEvents();
      renderAll();
      syncImageSizeInput();
      switchTab("chat");
      scheduleIdle(() => {
        ensureImageHistoryLoaded().then(() => {
          if (state.activeTab === "image") {
            renderImageHistory();
          }
        });
      });
      if (!state.chatProfiles.length) setStatus(refs.chatConfigStatus, "还没有对话配置，先保存一套对话配置", "info");
      if (!state.imageProfiles.length) setStatus(refs.imageConfigStatus, "还没有生图配置，先保存一套生图配置", "info");
    });
