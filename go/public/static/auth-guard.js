(function () {
  'use strict';

  var PUBLIC_PATHS = ['/', '/docs', '/pricing'];
  var state = {
    checked: false,
    isAuthenticated: false,
    user: null,
    modal: null,
    modalOptions: null,
    pendingAuth: null,
    scope: detectScope()
  };
  var currentScript = document.currentScript;

  function detectScope() {
    var script = document.currentScript;
    var configured = script && script.getAttribute('data-auth-scope');
    if (configured === 'admin' || configured === 'client') return configured;
    return window.location.pathname.indexOf('/admin') === 0 ? 'admin' : 'client';
  }

  function endpoints() {
    var base = state.scope === 'admin' ? '/admin/api' : '/client/api';
    return {
      me: base + '/me',
      login: base + '/login',
      logout: base + '/logout'
    };
  }

  function normalizePath(path) {
    var value = path || '/';
    try {
      value = new URL(value, window.location.origin).pathname;
    } catch (err) {
      value = window.location.pathname || '/';
    }
    if (value.length > 1 && value.charAt(value.length - 1) === '/') {
      value = value.slice(0, -1);
    }
    return value || '/';
  }

  function isPublicPath(path) {
    var normalized = normalizePath(path);
    if (normalized === '/') return true;
    for (var i = 0; i < PUBLIC_PATHS.length; i += 1) {
      var publicPath = PUBLIC_PATHS[i];
      if (publicPath === '/') continue;
      if (normalized === publicPath || normalized.indexOf(publicPath + '/') === 0) return true;
    }
    return false;
  }

  function ready(fn) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn);
    } else {
      fn();
    }
  }

  function checkAuth(options) {
    options = options || {};
    if (!options.force && state.checked) {
      return Promise.resolve(state.isAuthenticated ? state.user || true : false);
    }
    if (state.pendingAuth) return state.pendingAuth;

    state.pendingAuth = fetch(endpoints().me, {
      credentials: 'same-origin',
      cache: 'no-store'
    })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        state.checked = true;
        state.isAuthenticated = !!(data && data.loggedIn);
        state.user = state.isAuthenticated ? data : null;
        return state.isAuthenticated ? data : false;
      })
      .catch(function () {
        state.checked = true;
        state.isAuthenticated = false;
        state.user = null;
        return false;
      })
      .then(function (result) {
        state.pendingAuth = null;
        return result;
      });

    return state.pendingAuth;
  }

  function injectStyles() {
    if (document.getElementById('neime-auth-styles')) return;
    var style = document.createElement('style');
    style.id = 'neime-auth-styles';
    style.textContent = [
      'body.neime-auth-pending [data-page-transition-root]{visibility:hidden;}',
      'body.neime-auth-locked{overflow:hidden;}',
      'body.neime-auth-locked [data-page-transition-root]{filter:blur(4px) saturate(.82);pointer-events:none;user-select:none;}',
      '.neime-auth-user-badge{position:fixed;right:16px;bottom:14px;z-index:2147482000;display:flex;align-items:center;gap:7px;max-width:min(260px,calc(100vw - 32px));padding:7px 10px;border-radius:999px;background:rgba(15,23,42,.62);color:#e2e8f0;border:1px solid rgba(148,163,184,.18);box-shadow:0 10px 30px rgba(0,0,0,.18);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);font-size:11px;font-weight:700;opacity:.78;cursor:grab;user-select:none;touch-action:none;transition:opacity .18s ease,box-shadow .18s ease,transform .18s ease;}',
      '.neime-auth-user-badge:hover{opacity:.96;box-shadow:0 14px 36px rgba(0,0,0,.24);}',
      '.neime-auth-user-badge.is-dragging{opacity:1;cursor:grabbing;transform:scale(1.02);transition:none;}',
      '.neime-auth-user-dot{width:8px;height:8px;border-radius:999px;background:#22c55e;box-shadow:0 0 0 4px rgba(34,197,94,.16);flex:0 0 auto;}',
      '.neime-auth-user-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.neime-auth-overlay{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(4,7,18,.74);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);opacity:0;transition:opacity .22s ease;}',
      '.neime-auth-overlay.is-open{opacity:1;}',
      '.neime-auth-card{position:relative;width:min(420px,100%);overflow:hidden;border:1px solid rgba(148,163,184,.24);border-top-color:rgba(0,243,255,.38);border-radius:24px;background:linear-gradient(145deg,rgba(15,23,42,.96),rgba(8,13,28,.96));box-shadow:0 30px 90px rgba(0,0,0,.55),0 0 0 1px rgba(0,243,255,.08);padding:30px;transform:translate3d(0,14px,0) scale(.98);opacity:.96;transition:transform .24s cubic-bezier(.2,.8,.2,1),opacity .24s ease;will-change:transform,opacity;}',
      '.neime-auth-overlay.is-open .neime-auth-card{transform:translate3d(0,0,0) scale(1);opacity:1;}',
      '.neime-auth-card:before{content:"";position:absolute;inset:0 18% auto;height:1px;background:linear-gradient(90deg,transparent,#00f3ff,#bc13fe,transparent);}',
      '.neime-auth-close{position:absolute;right:16px;top:14px;width:34px;height:34px;border:0;border-radius:12px;background:rgba(255,255,255,.08);color:#dbeafe;cursor:pointer;font-size:22px;line-height:1;transition:transform .18s ease,background .18s ease;}',
      '.neime-auth-close:hover{transform:translateY(-1px);background:rgba(255,255,255,.14);}',
      '.neime-auth-title{margin:0;color:#fff;font-size:25px;font-weight:800;letter-spacing:-.03em;}',
      '.neime-auth-hint{margin:8px 0 22px;color:rgba(203,213,225,.78);font-size:14px;line-height:1.7;}',
      '.neime-auth-tabs{display:flex;gap:8px;margin-bottom:18px;padding:5px;border-radius:14px;background:rgba(15,23,42,.75);border:1px solid rgba(148,163,184,.16);}',
      '.neime-auth-tabs.is-single{display:none;}',
      '.neime-auth-tab{flex:1;border:0;border-radius:10px;padding:9px 12px;background:transparent;color:#94a3b8;cursor:pointer;font-weight:700;}',
      '.neime-auth-tab.is-active{background:linear-gradient(135deg,rgba(0,243,255,.2),rgba(188,19,254,.22));color:#fff;}',
      '.neime-auth-label{display:block;margin:12px 0 7px;color:#cbd5e1;font-size:12px;font-weight:700;letter-spacing:.04em;}',
      '.neime-auth-input{box-sizing:border-box;width:100%;border:1px solid rgba(148,163,184,.22);border-radius:13px;background:rgba(2,6,23,.62);color:#f8fafc;padding:13px 14px;outline:none;font-size:14px;transition:border-color .18s ease,box-shadow .18s ease;}',
      '.neime-auth-input:focus{border-color:rgba(0,243,255,.58);box-shadow:0 0 0 3px rgba(0,243,255,.12);}',
      '.neime-auth-password-wrap{position:relative;}',
      '.neime-auth-password-wrap .neime-auth-input{padding-right:70px;}',
      '.neime-auth-password-toggle{position:absolute;right:8px;top:50%;transform:translateY(-50%);border:0;border-radius:10px;background:rgba(255,255,255,.09);color:#cbd5e1;padding:7px 10px;cursor:pointer;font-size:12px;font-weight:800;}',
      '.neime-auth-password-toggle:hover{background:rgba(255,255,255,.15);}',
      '.neime-auth-input:disabled{opacity:.58;cursor:not-allowed;}',
      '.neime-auth-submit,.neime-auth-oauth{width:100%;border:0;border-radius:14px;padding:13px 15px;cursor:pointer;font-weight:800;transition:transform .18s ease,filter .18s ease,opacity .18s ease;}',
      '.neime-auth-submit{margin-top:18px;background:linear-gradient(135deg,#00c8d4,#7b2ff7);color:white;box-shadow:0 14px 32px rgba(0,200,212,.18),0 8px 22px rgba(123,47,247,.22);}',
      '.neime-auth-submit:hover,.neime-auth-oauth:hover{transform:translateY(-1px);filter:brightness(1.06);}',
      '.neime-auth-submit:disabled{cursor:not-allowed;opacity:.65;transform:none;}',
      '.neime-auth-oauth{margin-top:10px;background:rgba(255,255,255,.08);color:#e2e8f0;border:1px solid rgba(148,163,184,.2);}',
      '.neime-auth-status{min-height:20px;margin-top:12px;color:#fda4af;font-size:13px;line-height:1.5;}',
      '.neime-auth-status.success{color:#67e8f9;}',
      '.neime-auth-note{border:1px dashed rgba(148,163,184,.3);border-radius:14px;background:rgba(15,23,42,.62);padding:14px;color:#cbd5e1;font-size:13px;line-height:1.7;}',
      '@media (prefers-reduced-motion:reduce){.neime-auth-overlay,.neime-auth-card,.neime-auth-close,.neime-auth-submit,.neime-auth-oauth{transition:none!important;}}',
      '[data-theme="light"] .neime-auth-overlay{background:rgba(226,232,240,.72);}',
      '[data-theme="light"] .neime-auth-card{background:linear-gradient(145deg,rgba(255,255,255,.98),rgba(239,246,255,.98));border-color:rgba(15,23,42,.1);border-top-color:rgba(8,145,178,.35);box-shadow:0 30px 80px rgba(15,23,42,.18),0 0 0 1px rgba(8,145,178,.08);}',
      '[data-theme="light"] .neime-auth-title{color:#0f172a;}',
      '[data-theme="light"] .neime-auth-hint,[data-theme="light"] .neime-auth-label{color:#475569;}',
      '[data-theme="light"] .neime-auth-tabs{background:rgba(226,232,240,.75);border-color:rgba(15,23,42,.08);}',
      '[data-theme="light"] .neime-auth-tab{color:#64748b;}',
      '[data-theme="light"] .neime-auth-tab.is-active{color:#0f172a;background:rgba(255,255,255,.82);}',
      '[data-theme="light"] .neime-auth-input{background:rgba(255,255,255,.88);border-color:rgba(15,23,42,.12);color:#0f172a;}',
      '[data-theme="light"] .neime-auth-password-toggle{background:rgba(15,23,42,.06);color:#334155;}',
      '[data-theme="light"] .neime-auth-oauth{background:rgba(15,23,42,.04);color:#334155;border-color:rgba(15,23,42,.1);}',
      '[data-theme="light"] .neime-auth-close{background:rgba(15,23,42,.06);color:#334155;}',
      '[data-theme="light"] .neime-auth-note{background:rgba(255,255,255,.65);color:#475569;border-color:rgba(15,23,42,.14);}',
      '[data-theme="light"] .neime-auth-user-badge{background:rgba(255,255,255,.86);color:#0f172a;border-color:rgba(15,23,42,.1);box-shadow:0 16px 42px rgba(15,23,42,.14);}'
    ].join('');
    document.head.appendChild(style);
  }

  function userDisplayName(user) {
    if (!user) return '';
    return user.name || user.username || user.email || user.user || user.account || '已登录账号';
  }

  function renderUserBadge(user) {
    if (isPublicPath(window.location.pathname)) return;
    injectStyles();
    var badge = document.getElementById('neimeAuthUserBadge');
    if (!state.isAuthenticated || !user) {
      if (badge) badge.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'neimeAuthUserBadge';
      badge.className = 'neime-auth-user-badge';
      badge.setAttribute('aria-label', '当前登录账号');
      badge.setAttribute('title', '按住左键可拖动位置');
      badge.innerHTML = '<span class="neime-auth-user-dot"></span><span>当前账号：</span><span class="neime-auth-user-name"></span>';
      document.body.appendChild(badge);
      restoreUserBadgePosition(badge);
      bindUserBadgeDrag(badge);
    }
    var name = badge.querySelector('.neime-auth-user-name');
    if (name) name.textContent = userDisplayName(user);
  }

  function restoreUserBadgePosition(badge) {
    var raw = localStorage.getItem('neime_auth_badge_pos');
    if (!raw) return;
    try {
      var pos = JSON.parse(raw);
      if (typeof pos.x !== 'number' || typeof pos.y !== 'number') return;
      moveUserBadge(badge, pos.x, pos.y);
    } catch (err) {
      localStorage.removeItem('neime_auth_badge_pos');
    }
  }

  function moveUserBadge(badge, x, y) {
    var rect = badge.getBoundingClientRect();
    var maxX = Math.max(8, window.innerWidth - rect.width - 8);
    var maxY = Math.max(8, window.innerHeight - rect.height - 8);
    var nextX = Math.min(Math.max(8, x), maxX);
    var nextY = Math.min(Math.max(8, y), maxY);
    badge.style.left = nextX + 'px';
    badge.style.top = nextY + 'px';
    badge.style.right = 'auto';
    badge.style.bottom = 'auto';
  }

  function bindUserBadgeDrag(badge) {
    if (badge.dataset.dragReady === '1') return;
    badge.dataset.dragReady = '1';
    var dragging = false;
    var startX = 0;
    var startY = 0;
    var originX = 0;
    var originY = 0;

    badge.addEventListener('pointerdown', function (event) {
      if (event.button !== 0) return;
      var rect = badge.getBoundingClientRect();
      dragging = true;
      startX = event.clientX;
      startY = event.clientY;
      originX = rect.left;
      originY = rect.top;
      badge.classList.add('is-dragging');
      badge.setPointerCapture(event.pointerId);
      event.preventDefault();
    });

    badge.addEventListener('pointermove', function (event) {
      if (!dragging) return;
      moveUserBadge(badge, originX + event.clientX - startX, originY + event.clientY - startY);
    });

    function finishDrag(event) {
      if (!dragging) return;
      dragging = false;
      badge.classList.remove('is-dragging');
      var rect = badge.getBoundingClientRect();
      localStorage.setItem('neime_auth_badge_pos', JSON.stringify({ x: rect.left, y: rect.top }));
      if (event && badge.hasPointerCapture && badge.hasPointerCapture(event.pointerId)) {
        badge.releasePointerCapture(event.pointerId);
      }
    }

    badge.addEventListener('pointerup', finishDrag);
    badge.addEventListener('pointercancel', finishDrag);
    window.addEventListener('resize', function () {
      var rect = badge.getBoundingClientRect();
      moveUserBadge(badge, rect.left, rect.top);
    });
  }

  function lockPage() {
    document.body.classList.add('neime-auth-locked');
    var roots = document.querySelectorAll('[data-page-transition-root]');
    for (var i = 0; i < roots.length; i += 1) {
      roots[i].setAttribute('aria-hidden', 'true');
      if ('inert' in roots[i]) roots[i].inert = true;
    }
  }

  function unlockPage() {
    document.body.classList.remove('neime-auth-locked');
    document.body.classList.remove('neime-auth-pending');
    var roots = document.querySelectorAll('[data-page-transition-root]');
    for (var i = 0; i < roots.length; i += 1) {
      roots[i].removeAttribute('aria-hidden');
      if ('inert' in roots[i]) roots[i].inert = false;
    }
  }

  function ensureModal() {
    injectStyles();
    if (state.modal) return state.modal;

    var overlay = document.createElement('div');
    overlay.className = 'neime-auth-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.innerHTML = [
      '<section class="neime-auth-card">',
      '<button class="neime-auth-close" type="button" aria-label="关闭">×</button>',
      '<h2 class="neime-auth-title"></h2>',
      '<p class="neime-auth-hint"></p>',
      '<div class="neime-auth-tabs">',
      '<button class="neime-auth-tab" type="button" data-auth-view="login">登录</button>',
      '<button class="neime-auth-tab" type="button" data-auth-view="register">注册</button>',
      '</div>',
      '<div class="neime-auth-body"></div>',
      '</section>'
    ].join('');
    document.body.appendChild(overlay);
    state.modal = overlay;

    overlay.addEventListener('click', function (event) {
      if (event.target === overlay && state.modalOptions && state.modalOptions.mode !== 'required') {
        closeAuthModal();
      }
    });

    overlay.querySelector('.neime-auth-close').addEventListener('click', closeAuthModal);

    var tabs = overlay.querySelectorAll('[data-auth-view]');
    for (var i = 0; i < tabs.length; i += 1) {
      tabs[i].addEventListener('click', function () {
        var view = this.getAttribute('data-auth-view') || 'login';
        renderModal(view);
      });
    }

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && state.modalOptions && state.modalOptions.mode !== 'required') {
        closeAuthModal();
      }
    });

    return overlay;
  }

  function renderModal(view) {
    var overlay = ensureModal();
    var options = state.modalOptions || {};
    var mode = options.mode === 'required' ? 'required' : 'optional';
    var title = overlay.querySelector('.neime-auth-title');
    var hint = overlay.querySelector('.neime-auth-hint');
    var closeBtn = overlay.querySelector('.neime-auth-close');
    var body = overlay.querySelector('.neime-auth-body');
    var tabs = overlay.querySelectorAll('[data-auth-view]');
    var tabsWrap = overlay.querySelector('.neime-auth-tabs');
    var canRegister = state.scope !== 'admin';
    if (view === 'register' && !canRegister) view = 'login';

    for (var i = 0; i < tabs.length; i += 1) {
      var tabView = tabs[i].getAttribute('data-auth-view');
      tabs[i].classList.toggle('is-active', tabView === view);
      tabs[i].style.display = tabView === 'register' && !canRegister ? 'none' : '';
    }
    if (tabsWrap) tabsWrap.classList.toggle('is-single', !canRegister);

    closeBtn.style.display = mode === 'required' ? 'none' : '';
    title.textContent = view === 'register' ? '创建账号' : (mode === 'required' ? '请先登录后继续' : '登录');
    hint.textContent = options.message || (mode === 'required'
      ? '当前页面需要登录后才能正常访问和使用。'
      : '登录成功后会继续打开你刚才选择的页面。');

    if (view === 'register') {
      body.innerHTML = [
        '<label class="neime-auth-label" for="neimeAuthRegisterName">名称</label>',
        '<input id="neimeAuthRegisterName" class="neime-auth-input" type="text" autocomplete="name" placeholder="例如：测试客户">',
        '<label class="neime-auth-label" for="neimeAuthRegisterEmail">邮箱</label>',
        '<input id="neimeAuthRegisterEmail" class="neime-auth-input" type="email" autocomplete="email" placeholder="用于接收 6 位验证码">',
        '<label class="neime-auth-label" for="neimeAuthRegisterPassword">密码</label>',
        '<div class="neime-auth-password-wrap">',
        '<input id="neimeAuthRegisterPassword" class="neime-auth-input" type="password" autocomplete="new-password" placeholder="至少 6 位">',
        '<button class="neime-auth-password-toggle" type="button" data-auth-toggle-password="neimeAuthRegisterPassword">查看</button>',
        '</div>',
        '<label class="neime-auth-label" for="neimeAuthRegisterConfirm">确认密码</label>',
        '<input id="neimeAuthRegisterConfirm" class="neime-auth-input" type="password" autocomplete="new-password" placeholder="再次输入密码">',
        '<div class="neime-auth-code-step">',
        '<label class="neime-auth-label" for="neimeAuthRegisterCode">邮箱验证码</label>',
        '<input id="neimeAuthRegisterCode" class="neime-auth-input" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="先发送验证码，再输入邮件中的 6 位数字" disabled>',
        '</div>',
        '<div class="neime-auth-status" aria-live="polite"></div>',
        '<button class="neime-auth-submit" type="button" data-auth-register-action="send">发送验证码</button>',
        '<button class="neime-auth-oauth" type="button" data-auth-oauth="github">Continue with GitHub</button>'
      ].join('');
      bindRegisterForm(body);
      return;
    }

    body.innerHTML = [
      '<label class="neime-auth-label" for="neimeAuthUsername">账号</label>',
      '<input id="neimeAuthUsername" class="neime-auth-input" type="text" autocomplete="username" placeholder="请输入账号">',
      '<label class="neime-auth-label" for="neimeAuthPassword">密码</label>',
      '<input id="neimeAuthPassword" class="neime-auth-input" type="password" autocomplete="current-password" placeholder="请输入密码">',
      '<div class="neime-auth-status" aria-live="polite"></div>',
      '<button class="neime-auth-submit" type="button">登录</button>',
      '<button class="neime-auth-oauth" type="button" data-auth-oauth="github">Continue with GitHub</button>'
    ].join('');

    var submit = body.querySelector('.neime-auth-submit');
    var username = body.querySelector('#neimeAuthUsername');
    var password = body.querySelector('#neimeAuthPassword');
    var status = body.querySelector('.neime-auth-status');

    function submitLogin() {
      var name = username.value.replace(/^\s+|\s+$/g, '');
      var pass = password.value;
      if (!name || !pass) {
        status.textContent = '请输入账号和密码';
        status.className = 'neime-auth-status';
        return;
      }

      submit.disabled = true;
      status.textContent = '登录中...';
      status.className = 'neime-auth-status';

      fetch(endpoints().login, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: name, password: pass })
      })
        .then(function (res) {
          return res.json().then(function (data) {
            data.__ok = res.ok;
            return data;
          });
        })
        .then(function (data) {
          if (data.__ok && data.loggedIn !== false) {
            state.checked = true;
            state.isAuthenticated = true;
            state.user = data;
            status.textContent = '登录成功';
            status.className = 'neime-auth-status success';
            handleAuthSuccess(data);
          } else {
            status.textContent = data.error || '账号或密码错误';
            status.className = 'neime-auth-status';
            submit.disabled = false;
          }
        })
        .catch(function () {
          status.textContent = '网络错误，请重试';
          status.className = 'neime-auth-status';
          submit.disabled = false;
        });
    }

    submit.addEventListener('click', submitLogin);
    bindGitHubOAuth(body);
    password.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') submitLogin();
    });
    username.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') password.focus();
    });

    setTimeout(function () { username.focus(); }, 30);
  }

  function bindRegisterForm(body) {
    var name = body.querySelector('#neimeAuthRegisterName');
    var email = body.querySelector('#neimeAuthRegisterEmail');
    var password = body.querySelector('#neimeAuthRegisterPassword');
    var confirm = body.querySelector('#neimeAuthRegisterConfirm');
    var codeStep = body.querySelector('.neime-auth-code-step');
    var code = body.querySelector('#neimeAuthRegisterCode');
    var status = body.querySelector('.neime-auth-status');
    var submit = body.querySelector('.neime-auth-submit');
    var codeSent = false;
    bindPasswordToggles(body);

    function sendCode() {
      var nextName = name.value.replace(/^\s+|\s+$/g, '');
      var nextEmail = email.value.replace(/^\s+|\s+$/g, '');
      if (!nextEmail || !password.value || !confirm.value) {
        status.textContent = '请输入邮箱、密码和确认密码';
        status.className = 'neime-auth-status';
        return;
      }
      if (password.value !== confirm.value) {
        status.textContent = '两次输入的密码不一致';
        status.className = 'neime-auth-status';
        return;
      }

      submit.disabled = true;
      status.textContent = '正在发送验证码...';
      status.className = 'neime-auth-status';

      fetch('/client/api/register/send-code', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: nextName,
          email: nextEmail,
          password: password.value,
          confirmPassword: confirm.value
        })
      })
        .then(function (res) {
          return res.text().then(function (text) {
            var data = {};
            try {
              data = text ? JSON.parse(text) : {};
            } catch (err) {
              data = { error: res.status === 404 ? '注册接口未生效，请重启后端服务后再试' : text };
            }
            data.__ok = res.ok;
            return data;
          });
        })
        .then(function (data) {
          if (data.__ok && data.sent !== false) {
            codeSent = true;
            if (codeStep) codeStep.hidden = false;
            if (code) code.disabled = false;
            submit.textContent = '验证并注册';
            submit.setAttribute('data-auth-register-action', 'verify');
            status.textContent = data.message || '验证码已发送，请查收邮箱';
            status.className = 'neime-auth-status success';
            submit.disabled = false;
            if (code) code.focus();
          } else {
            status.textContent = data.error || '验证码发送失败，请重试';
            status.className = 'neime-auth-status';
            submit.disabled = false;
          }
        })
        .catch(function () {
          status.textContent = '网络错误，请重试';
          status.className = 'neime-auth-status';
          submit.disabled = false;
        });
    }

    function verifyCode() {
      var nextEmail = email.value.replace(/^\s+|\s+$/g, '');
      var nextCode = code ? code.value.replace(/^\s+|\s+$/g, '') : '';
      if (!codeSent) {
        sendCode();
        return;
      }
      if (!nextEmail || !nextCode) {
        status.textContent = '请输入邮箱验证码';
        status.className = 'neime-auth-status';
        return;
      }

      submit.disabled = true;
      status.textContent = '正在验证...';
      status.className = 'neime-auth-status';

      fetch('/client/api/register', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: nextEmail, code: nextCode })
      })
        .then(function (res) {
          return res.text().then(function (text) {
            var data = {};
            try {
              data = text ? JSON.parse(text) : {};
            } catch (err) {
              data = { error: res.status === 404 ? '注册接口未生效，请重启后端服务后再试' : text };
            }
            data.__ok = res.ok;
            return data;
          });
        })
        .then(function (data) {
          if (data.__ok && data.loggedIn !== false) {
            state.checked = true;
            state.isAuthenticated = true;
            state.user = data;
            status.textContent = '注册成功';
            status.className = 'neime-auth-status success';
            handleAuthSuccess(data);
          } else {
            status.textContent = data.error || '注册失败，请重试';
            status.className = 'neime-auth-status';
            submit.disabled = false;
          }
        })
        .catch(function () {
          status.textContent = '网络错误，请重试';
          status.className = 'neime-auth-status';
          submit.disabled = false;
        });
    }

    submit.addEventListener('click', function () {
      if (submit.getAttribute('data-auth-register-action') === 'verify') {
        verifyCode();
      } else {
        sendCode();
      }
    });
    bindGitHubOAuth(body);
    confirm.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') sendCode();
    });
    email.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') password.focus();
    });
    password.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') confirm.focus();
    });
    if (code) {
      code.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') verifyCode();
      });
    }

    setTimeout(function () { email.focus(); }, 30);
  }

  function bindPasswordToggles(root) {
    var buttons = root.querySelectorAll('[data-auth-toggle-password]');
    for (var i = 0; i < buttons.length; i += 1) {
      buttons[i].addEventListener('click', function () {
        var input = root.querySelector('#' + this.getAttribute('data-auth-toggle-password'));
        if (!input) return;
        var showing = input.type === 'text';
        input.type = showing ? 'password' : 'text';
        this.textContent = showing ? '查看' : '隐藏';
      });
    }
  }

  function bindGitHubOAuth(body) {
    var button = body.querySelector('[data-auth-oauth="github"]');
    if (!button) return;
    button.addEventListener('click', function () {
      var redirectTo = state.modalOptions && state.modalOptions.redirectTo
        ? state.modalOptions.redirectTo
        : window.location.pathname + window.location.search + window.location.hash;
      var status = body.querySelector('.neime-auth-status');
      var startURL = '/client/api/oauth/github/start?redirectTo=' + encodeURIComponent(redirectTo || '/client/');
      button.disabled = true;
      if (status) {
        status.textContent = '正在连接 GitHub...';
        status.className = 'neime-auth-status';
      }
      fetch(startURL, {
        credentials: 'same-origin',
        redirect: 'manual'
      })
        .then(function (res) {
          var location = res.headers.get('Location');
          if (res.type === 'opaqueredirect' || res.status === 0) {
            window.location.href = startURL;
            return null;
          }
          if (res.status >= 300 && res.status < 400 && location) {
            window.location.href = location;
            return null;
          }
          return res.text().then(function (text) {
            var data = {};
            try { data = text ? JSON.parse(text) : {}; } catch (err) { data = { error: text }; }
            throw new Error(data.error || 'GitHub OAuth 暂不可用');
          });
        })
        .catch(function (err) {
          if (status) {
            status.textContent = err.message || 'GitHub OAuth 暂不可用';
            status.className = 'neime-auth-status';
          }
          button.disabled = false;
        });
    });
  }

  function handleAuthSuccess(user) {
    var options = state.modalOptions || {};
    var redirectTo = options.redirectTo;
    var callback = options.onAuthSuccess;

    window.dispatchEvent(new CustomEvent('neime:auth-success', {
      detail: { user: user, scope: state.scope, redirectTo: redirectTo || '' }
    }));

    setTimeout(function () {
      closeAuthModal(true);
      if (typeof callback === 'function') callback(user);
      if (redirectTo) {
        window.location.href = redirectTo;
      } else if (options.mode === 'required') {
        window.location.reload();
      }
    }, 360);
  }

  function openAuthModal(options) {
    options = options || {};
    state.modalOptions = {
      view: options.view === 'register' ? 'register' : 'login',
      mode: options.mode === 'required' ? 'required' : 'optional',
      redirectTo: options.redirectTo || '',
      message: options.message || '',
      onAuthSuccess: options.onAuthSuccess
    };

    if (state.modalOptions.mode === 'required') lockPage();

    var overlay = ensureModal();
    renderModal(state.modalOptions.view);
    overlay.style.display = 'flex';
    overlay.setAttribute('data-auth-mode', state.modalOptions.mode);
    requestAnimationFrame(function () { overlay.classList.add('is-open'); });
  }

  function closeAuthModal(fromSuccess) {
    if (!state.modal || !state.modalOptions) return;
    if (!fromSuccess && state.modalOptions.mode === 'required') return;

    state.modal.classList.remove('is-open');
    if (state.modalOptions.mode !== 'required' || fromSuccess) unlockPage();
    state.modalOptions = null;
    setTimeout(function () {
      if (state.modal && !state.modalOptions) state.modal.style.display = 'none';
    }, 230);
  }

  function requireAuthNavigate(targetPath) {
    if (!targetPath) return;
    return checkAuth().then(function (user) {
      if (user) {
        window.location.href = targetPath;
        return true;
      }
      openAuthModal({
        view: 'login',
        mode: 'optional',
        redirectTo: targetPath
      });
      return false;
    });
  }

  function guardCurrentPage() {
    if (isPublicPath(window.location.pathname)) return;
    injectStyles();
    document.body.classList.add('neime-auth-pending');
    checkAuth({ force: true }).then(function (user) {
      if (user) {
        unlockPage();
        renderUserBadge(user);
        return;
      }
      renderUserBadge(null);
      openAuthModal({
        view: 'login',
        mode: 'required',
        message: '用户未登录，请先登录后继续使用当前页面。'
      });
    });
  }

  function bindPublicPageInterception() {
    if (!isPublicPath(window.location.pathname)) return;
    document.addEventListener('click', function (event) {
      if (event.defaultPrevented) return;
      var link = event.target && event.target.closest ? event.target.closest('a[href]') : null;
      if (!link) return;
      var rawHref = link.getAttribute('href');
      if (!rawHref || rawHref.charAt(0) === '#' || rawHref.indexOf('mailto:') === 0 || rawHref.indexOf('tel:') === 0) return;
      var url;
      try {
        url = new URL(rawHref, window.location.origin);
      } catch (err) {
        return;
      }
      if (url.origin !== window.location.origin || isPublicPath(url.pathname)) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      requireAuthNavigate(url.pathname + url.search + url.hash);
    }, true);
  }

  function bindAuthInvalidationChecks() {
    document.addEventListener('click', function (event) {
      var target = event.target && event.target.closest ? event.target.closest('#logoutBtn') : null;
      if (!target) return;
      setTimeout(function () {
        state.checked = false;
        state.isAuthenticated = false;
        state.user = null;
        if (!isPublicPath(window.location.pathname)) guardCurrentPage();
      }, 450);
    });

    window.addEventListener('focus', function () {
      if (isPublicPath(window.location.pathname)) return;
      checkAuth({ force: true }).then(function (user) {
        if (!user) guardCurrentPage();
      });
    });
  }

  function isAuthModalTarget(target) {
    return !!(target && target.closest && target.closest('.neime-auth-overlay'));
  }

  function showRequiredLoginAgain() {
    if (isPublicPath(window.location.pathname) || state.isAuthenticated) return;
    openAuthModal({
      view: 'login',
      mode: 'required',
      message: '用户未登录，请先登录后继续使用当前页面。'
    });
  }

  function bindProtectedInteractionTrap() {
    if (isPublicPath(window.location.pathname)) return;
    document.addEventListener('click', function (event) {
      if (state.isAuthenticated || isAuthModalTarget(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      showRequiredLoginAgain();
    }, true);
    document.addEventListener('keydown', function (event) {
      if (state.isAuthenticated || isAuthModalTarget(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      showRequiredLoginAgain();
    }, true);
  }

  window.NeimeAuth = {
    PUBLIC_PATHS: PUBLIC_PATHS.slice(),
    isPublicPath: isPublicPath,
    checkAuth: checkAuth,
    openAuthModal: openAuthModal,
    closeAuthModal: closeAuthModal,
    requireAuthNavigate: requireAuthNavigate,
    guardCurrentPage: guardCurrentPage,
    get isAuthenticated() { return state.isAuthenticated; },
    get user() { return state.user; }
  };

  ready(function () {
    bindPublicPageInterception();
    bindAuthInvalidationChecks();
    bindProtectedInteractionTrap();
    if (currentScript && currentScript.getAttribute('data-auth-auto') === 'false') return;
    guardCurrentPage();
  });
})();
