// Parser-blocking by design: set the first paint before the workbench bundle runs.
(() => {
  const query = new URLSearchParams(location.search);
  if (query.has("dockHost") || query.get("embed") === "1") return;

  const root = document.documentElement;
  root.dataset.bootSplash = "on";
  let settings;
  const tier = window.ompStudioPerf?.cached?.tier;
  let still = tier && tier !== "L0";
  try {
    still ||= localStorage.getItem("omp.perf.motion") === "off";
    settings = JSON.parse(localStorage.getItem("omp.appSettings"));
  } catch { /* Storage is optional on the first paint. */ }
  if (still) root.dataset.perfTier = "L1"; // main.tsx subsequently applies the full tier.
  root.dataset.theme = settings?.theme ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  root.lang = settings?.language === "en" || settings?.language === "zh"
    ? settings.language : navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
})();
