(function () {
  const KEY = "neime_theme";

  function apply(theme) {
    document.documentElement.setAttribute("data-theme", theme);
  }

  // 立即应用，防止闪烁
  apply(localStorage.getItem(KEY) || "dark");

  function bindBtn() {
    const btn = document.getElementById("themeToggleBtn");
    if (!btn || btn._themeBound) return;
    btn._themeBound = true;
    btn.addEventListener("click", function () {
      const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      apply(next);
      localStorage.setItem(KEY, next);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindBtn);
  } else {
    bindBtn();
  }
})();
