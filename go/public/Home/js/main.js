/**
 * Main Entry Point
 * Orchestrates all modules, interactions, and entrance sequences.
 */

import { initMouseTracker } from './mouse-tracker.js';
import { initThreeScene } from './three-scene.js';
import { ScrambleText, staggerReveal, fadeIn } from './ui-animations.js';

/* ── Auth ────────────────────────────────────────────────── */

let _loginState = null; // null = 未检查, false = 未登录, object = 已登录用户信息

async function checkLogin() {
  if (_loginState !== null) return _loginState;
  if (window.NeimeAuth?.checkAuth) {
    const user = await window.NeimeAuth.checkAuth();
    _loginState = user || false;
    return _loginState;
  }
  try {
    const res = await fetch('/client/api/me');
    const data = await res.json();
    _loginState = data.loggedIn ? data : false;
  } catch {
    _loginState = false;
  }
  return _loginState;
}

function updateNavAuth(user) {
  const loginBtn = document.getElementById('navLoginBtn');
  const userInfo = document.getElementById('navUserInfo');
  const usernameEl = document.getElementById('navUsername');
  if (!loginBtn || !userInfo) return;
  if (user) {
    loginBtn.classList.add('hidden');
    userInfo.classList.remove('hidden');
    if (usernameEl) usernameEl.textContent = user.username || user.name || '';
  } else {
    loginBtn.classList.remove('hidden');
    userInfo.classList.add('hidden');
  }
}

function openLoginModal(afterLogin) {
  if (window.NeimeAuth?.openAuthModal) {
    window.NeimeAuth.openAuthModal({
      view: 'login',
      mode: 'optional',
      redirectTo: afterLogin || ''
    });
    return;
  }
  const overlay = document.getElementById('loginModal');
  if (!overlay) return;
  overlay.classList.remove('hidden');
  overlay.dataset.afterLogin = afterLogin || '';
  document.getElementById('modalUsername')?.focus();
}

function closeLoginModal() {
  const overlay = document.getElementById('loginModal');
  if (!overlay) return;
  overlay.classList.add('hidden');
  overlay.dataset.afterLogin = '';
  document.getElementById('loginModalStatus').textContent = '';
  document.getElementById('modalUsername').value = '';
  document.getElementById('modalPassword').value = '';
}

function initLoginModal() {
  const overlay = document.getElementById('loginModal');
  const closeBtn = document.getElementById('loginModalClose');
  const submitBtn = document.getElementById('loginModalSubmit');
  const showPwBtn = document.querySelector('.login-modal-show-pw');
  const statusEl = document.getElementById('loginModalStatus');
  if (!overlay) return;

  // 关闭
  closeBtn?.addEventListener('click', closeLoginModal);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeLoginModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !overlay.classList.contains('hidden')) closeLoginModal();
  });

  const EYE_OPEN  = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
  const EYE_CLOSE = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;

  // 显示/隐藏密码
  showPwBtn?.addEventListener('click', () => {
    const pw = document.getElementById('modalPassword');
    if (!pw) return;
    const isHidden = pw.type === 'password';
    pw.type = isHidden ? 'text' : 'password';
    showPwBtn.innerHTML = isHidden ? EYE_CLOSE : EYE_OPEN;
  });

  // 回车提交
  document.getElementById('modalPassword')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitBtn?.click();
  });
  document.getElementById('modalUsername')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('modalPassword')?.focus();
  });

  // 提交登录
  submitBtn?.addEventListener('click', async () => {
    const username = document.getElementById('modalUsername')?.value.trim();
    const password = document.getElementById('modalPassword')?.value;
    if (!username || !password) {
      statusEl.textContent = '请输入账号和密码';
      statusEl.className = 'login-modal-status';
      return;
    }
    submitBtn.disabled = true;
    statusEl.textContent = '登录中…';
    statusEl.className = 'login-modal-status';
    try {
      const res = await fetch('/client/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json();
      if (res.ok && data.loggedIn !== false) {
        _loginState = data;
        statusEl.textContent = '登录成功';
        statusEl.className = 'login-modal-status success';
        updateNavAuth(data);
        const dest = overlay.dataset.afterLogin;
        setTimeout(() => {
          closeLoginModal();
          if (dest) window.location.href = dest;
        }, 600);
      } else {
        statusEl.textContent = data.error || '账号或密码错误';
        statusEl.className = 'login-modal-status';
        submitBtn.disabled = false;
      }
    } catch {
      statusEl.textContent = '网络错误，请重试';
      statusEl.className = 'login-modal-status';
      submitBtn.disabled = false;
    }
  });
}

function openAuthPrompt() {
  document.getElementById('authPromptModal')?.classList.remove('hidden');
}

function closeAuthPrompt() {
  document.getElementById('authPromptModal')?.classList.add('hidden');
}

function initAuthPrompt() {
  const modal = document.getElementById('authPromptModal');
  if (!modal) return;

  document.getElementById('authPromptCancelBtn')?.addEventListener('click', closeAuthPrompt);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeAuthPrompt(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) closeAuthPrompt();
  });

  document.getElementById('authPromptLoginBtn')?.addEventListener('click', () => {
    closeAuthPrompt();
    openLoginModal('');
  });
}

function initNavAuth() {
  // 导航登录按钮
  document.getElementById('navLoginBtn')?.addEventListener('click', () => openLoginModal(''));

  // 拦截受保护链接 — initNavAuth 在 checkLogin 之后调用，_loginState 已确定
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented) return;
    const link = e.target.closest('a[href]');
    if (!link) return;
    const href = link.getAttribute('href');
    if (!href || href.startsWith('#') || href.startsWith('http')) return;
    const isPublic = window.NeimeAuth?.isPublicPath
      ? window.NeimeAuth.isPublicPath(href)
      : href === '/' || href === '/docs' || href.startsWith('/docs/') || href === '/pricing' || href.startsWith('/pricing/');
    if (isPublic) return;
    if (_loginState) return; // 已登录放行

    e.preventDefault();
    if (window.NeimeAuth?.requireAuthNavigate) {
      window.NeimeAuth.requireAuthNavigate(href);
    } else {
      openAuthPrompt();
    }
  });
}

/* ── Entrance Sequence ───────────────────────────────────── */

function runEntrance() {
  const bgCanvas = document.getElementById('bg-canvas');
  const nav = document.querySelector('.glass-nav');
  const title = document.getElementById('heroTitle');
  const subtitle = document.getElementById('heroSubtitle');
  const desc = document.getElementById('heroDesc');
  const ctas = document.querySelectorAll('.hero-ctas .magnetic-wrap');
  const bentoItems = document.querySelectorAll('.bento-item');

  if (bgCanvas) {
    requestAnimationFrame(() => bgCanvas.classList.add('visible'));
  }

  if (nav) {
    nav.classList.add('anim-ready');
    requestAnimationFrame(() => nav.classList.add('anim-in-nav'));
  }

  requestAnimationFrame(() => {
    if (title) {
      fadeIn(title, 0.3, 0);
      new ScrambleText(title, {
        onComplete: () => {
          if (subtitle) fadeIn(subtitle, 0.3, 0);
          if (desc) fadeIn(desc, 0.3, 0.08);
          if (ctas.length) {
            staggerReveal(Array.from(ctas), { delay: 0.04, stagger: 0.05, y: 16, duration: 0.3 });
          }
        }
      });
    }
  });

  // Intersection Observer for Bento Grid
  const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        const items = entry.target.querySelectorAll('.bento-item');
        staggerReveal(Array.from(items), { delay: 0.1, stagger: 0.12, y: 40, duration: 0.8 });
        observer.unobserve(entry.target);
      }
    });
  }, { threshold: 0.15 });

  const bentoGrid = document.querySelector('.bento-grid');
  if (bentoGrid) observer.observe(bentoGrid);
}

/* ── Magnetic Buttons ────────────────────────────────────── */

function initMagneticButtons() {
  const isTouch = window.matchMedia('(pointer: coarse)').matches;
  if (isTouch) return;

  document.querySelectorAll('.magnetic-wrap').forEach(wrap => {
    const btn = wrap.querySelector('.btn');
    if (!btn) return;

    // Perf: buffer target values, write only inside RAF
    let pendingX = 0, pendingY = 0, rafId = null;

    wrap.addEventListener('mousemove', (e) => {
      const rect = wrap.getBoundingClientRect();
      pendingX = (e.clientX - rect.left - rect.width  / 2) * 0.3;
      pendingY = (e.clientY - rect.top  - rect.height / 2) * 0.3;
      if (!rafId) rafId = requestAnimationFrame(() => {
        btn.style.transform = `translate(${pendingX}px,${pendingY}px)`;
        rafId = null;
      });
    }, { passive: true });

    wrap.addEventListener('mouseleave', () => {
      if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
      btn.style.transform = 'translate(0,0)';
    });
  });
}

/* ── Custom Cursor ───────────────────────────────────────── */

function initCustomCursor() {
  if (window.matchMedia('(pointer: coarse)').matches) return;

  const cursor = document.createElement('div');
  cursor.className = 'custom-cursor';
  document.body.appendChild(cursor);
  document.body.style.cursor = 'none';

  // Only record target — never touch DOM in mousemove
  let tx = window.innerWidth / 2;
  let ty = window.innerHeight / 2;
  let cx = tx, cy = ty;
  let half = 10;
  let scale = 1;

  window.addEventListener('mousemove', (e) => {
    tx = e.clientX;
    ty = e.clientY;
  }, { passive: true });

  // Independent RAF — isolated from particle loop
  function loop() {
    cx += (tx - cx) * 0.2;
    cy += (ty - cy) * 0.2;
    cursor.style.transform = `translate3d(${cx - half}px,${cy - half}px,0) scale(${scale})`;
    requestAnimationFrame(loop);
  }
  loop();

  // Hover state via event delegation — one listener, no per-element binding
  const hoverSel = 'a, button, .glass-card, .magnetic-wrap';
  document.addEventListener('mouseover', (e) => {
    const isHover = !!e.target.closest(hoverSel);
    cursor.classList.toggle('hovering', isHover);
    scale = isHover ? 2.4 : 1;
    half = 10;
  });
}

/* ── Bento Card Glow Follow ──────────────────────────────── */

function initBentoGlow() {
  const isTouch = window.matchMedia('(pointer: coarse)').matches;
  if (isTouch) return;

  const cards = Array.from(document.querySelectorAll('.glass-card'));
  if (!cards.length) return;

  // Perf: one rect cache per card, refreshed only on resize
  const rects = new WeakMap();
  const refreshRects = () => cards.forEach(c => rects.set(c, c.getBoundingClientRect()));
  refreshRects();

  // Perf: debounced resize so rect cache stays fresh without thrashing
  let resizeRaf = null;
  window.addEventListener('resize', () => {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => { refreshRects(); resizeRaf = null; });
  }, { passive: true });

  // Perf: single document-level listener + RAF gate — one getBoundingClientRect
  // read per frame maximum, zero forced reflow during mousemove handler
  let activeCard = null;
  let pendingX = 0, pendingY = 0, glowRaf = null;

  document.addEventListener('mousemove', (e) => {
    // Find which card the cursor is over using cached rects (no layout read)
    let found = null;
    for (const card of cards) {
      const r = rects.get(card);
      if (r && e.clientX >= r.left && e.clientX <= r.right &&
               e.clientY >= r.top  && e.clientY <= r.bottom) {
        found = card; break;
      }
    }
    activeCard = found;
    if (!found) return;

    const r = rects.get(found);
    pendingX = ((e.clientX - r.left) / r.width)  * 100;
    pendingY = ((e.clientY - r.top)  / r.height) * 100;

    // Perf: coalesce all writes into a single RAF callback
    if (!glowRaf) glowRaf = requestAnimationFrame(() => {
      if (activeCard) {
        activeCard.style.setProperty('--glow-x', pendingX + '%');
        activeCard.style.setProperty('--glow-y', pendingY + '%');
      }
      glowRaf = null;
    });
  }, { passive: true });
}

/* ── Init ────────────────────────────────────────────────── */

document.addEventListener('DOMContentLoaded', async () => {
  initMouseTracker();
  initThreeScene();
  initMagneticButtons();
  initCustomCursor();
  initBentoGlow();
  runEntrance();
  initLoginModal();
  initAuthPrompt();

  // 先等登录状态确定，再绑定拦截逻辑，避免 _loginState=null 时的竞态
  const user = await checkLogin();
  updateNavAuth(user);
  initNavAuth();

  // 被控制台重定向回来时（?login=1）自动弹出登录窗
  if (!user && new URLSearchParams(location.search).get('login') === '1') {
    openLoginModal('/client/');
  }

  window.addEventListener('neime:auth-success', (event) => {
    _loginState = event.detail?.user || true;
    updateNavAuth(_loginState);
  });
});
