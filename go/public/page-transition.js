(function () {
  const doc = document.documentElement;
  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const exitDurationMs = 300;
  let isLeaving = false;

  function markEntered() {
    doc.dataset.pageTransition = "entered";
    document.body?.classList.remove("is-page-leaving");
    isLeaving = false;
  }

  function shouldHandleLink(link, event) {
    if (!link || isLeaving || prefersReducedMotion.matches) {
      return false;
    }
    if (event.defaultPrevented || event.button !== 0) {
      return false;
    }
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return false;
    }
    if (link.target && link.target !== "_self") {
      return false;
    }
    if (link.hasAttribute("download") || link.dataset.noPageTransition != null) {
      return false;
    }

    const rawHref = link.getAttribute("href");
    if (!rawHref || rawHref.startsWith("#")) {
      return false;
    }
    if (/^(mailto:|tel:|javascript:)/i.test(rawHref)) {
      return false;
    }

    const url = new URL(link.href, window.location.href);
    if (url.origin !== window.location.origin) {
      return false;
    }
    if (
      url.pathname === window.location.pathname &&
      url.search === window.location.search &&
      url.hash
    ) {
      return false;
    }

    return true;
  }

  function leaveTo(url) {
    if (isLeaving) {
      return;
    }
    isLeaving = true;
    doc.dataset.pageTransition = "leaving";
    document.body.classList.add("is-page-leaving");
    window.setTimeout(() => {
      window.location.assign(url);
    }, exitDurationMs);
  }

  function bindPageLinks() {
    document.addEventListener("click", (event) => {
      const link = event.target.closest("a");
      if (!shouldHandleLink(link, event)) {
        return;
      }
      event.preventDefault();
      leaveTo(link.href);
    });
  }

  function boot() {
    if (prefersReducedMotion.matches) {
      markEntered();
      return;
    }

    requestAnimationFrame(() => {
      requestAnimationFrame(markEntered);
    });
    bindPageLinks();
  }

  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      markEntered();
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
