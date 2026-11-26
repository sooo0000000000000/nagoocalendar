// 화면 크기: Ctrl+휠 · Ctrl+＋ / Ctrl+－ · Ctrl+0(원래대로). 프로그램 창(캘린더.exe)에서만 맡는다
// (브라우저는 브라우저가 알아서 확대한다). 고른 크기는 다음에 켤 때도 그대로.
(() => {
  const STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
  const KEY = "uiZoom";
  let zoom = 1;
  try { zoom = Number(JSON.parse(localStorage.getItem(KEY))) || 1; } catch {}
  const ready = (fn) => (window.pywebview?.api?.set_zoom ? fn() : addEventListener("pywebviewready", fn, { once: true }));
  const apply = (show) => {
    try { localStorage.setItem(KEY, JSON.stringify(zoom)); } catch {}
    ready(() => window.pywebview.api.set_zoom(zoom));
    if (show && typeof toast === "function") toast(`화면 크기 ${Math.round(zoom * 100)}%`, { ms: 1200 });
  };
  function step(dir) {
    if (!dir) zoom = 1;
    else {
      const i = STEPS.findIndex((s) => s >= zoom - 0.001);
      const at = i < 0 ? STEPS.length - 1 : i;
      const near = Math.abs(STEPS[at] - zoom) < 0.001;
      zoom = STEPS[Math.max(0, Math.min(STEPS.length - 1, dir > 0 ? at + (near ? 1 : 0) : at - 1))];
    }
    apply(true);
  }
  ready(() => {
    if (!window.pywebview.api.set_zoom) return;   // 브라우저 · 예전 프로그램
    if (zoom !== 1) apply(false);
    addEventListener("keydown", (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key, c = e.code;
      const dir = (k === "+" || k === "=" || c === "NumpadAdd") ? 1 : (k === "-" || k === "_" || c === "NumpadSubtract") ? -1
        : (k === "0" || c === "Numpad0") ? 0 : null;
      if (dir === null) return;
      e.preventDefault(); e.stopPropagation();
      step(dir);
    }, true);
    let last = 0;
    addEventListener("wheel", (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const now = Date.now();
      if (now - last < 120 || !e.deltaY) return;   // 휠 한 칸에 한 단계 (터치패드가 잘게 보내도)
      last = now;
      step(e.deltaY < 0 ? 1 : -1);
    }, { passive: false, capture: true });
  });
})();
