(() => {
  const api = () => window.parent?.pywebview?.api || window.pywebview?.api;
  const sliders = [...document.querySelectorAll('[data-opacity]')];
  const pending = new Map();
  let busy = false;
  const inverted = input => input.dataset.opacityInverted === "true";
  function label(input) {
    input.style.setProperty('--fill', ((input.value - input.min) / (input.max - input.min) * 100) + '%');
    input.title = inverted(input) ? `불투명도 ${input.value}% · 오른쪽일수록 불투명` : `투명도 ${input.value}% · 0%는 불투명`;
    document.querySelector(`[data-opacity-output="${input.dataset.opacity}"]`).textContent = input.value + "%";
  }
  function paint(state) {
    for (const input of sliders) {
      const mode = input.dataset.opacity;
      if (pending.has(mode) || document.activeElement === input) continue;
      const transparency = state['transparency_' + mode] ?? 0;
      input.value = inverted(input) ? 100 - transparency : transparency;
      label(input);
    }
  }
  // 큰 창을 닫으면: 트레이로 / 미니 창으로 (큰 창 설정에만 있다)
  const closeBtns = [...document.querySelectorAll('[data-close-to]')];
  function paintClose(v) { for (const b of closeBtns) { const on = b.dataset.closeTo === v; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); } }
  for (const b of closeBtns) b.onclick = async () => {
    try { paintClose((await api().set_close_to(b.dataset.closeTo)).close_to); }
    catch { document.querySelector('[data-opacity-error]').textContent = '저장하지 못했습니다. 다시 눌러 주세요.'; }
  };
  async function refresh() {
    if (!api()?.set_transparency) return;
    const state = await api().ready();
    paint(state); paintClose(state.close_to || 'mini');
    document.querySelectorAll('[data-opacity-controls]').forEach(n => n.hidden = false);
  }
  async function flush() {
    if (busy) return;
    busy = true;
    try {
      while (pending.size) {
        const [mode, value] = pending.entries().next().value;
        pending.delete(mode);
        await api().set_transparency(mode, value);
      }
      document.querySelector('[data-opacity-error]').textContent = '';
    } catch {
      pending.clear();
      document.querySelector('[data-opacity-error]').textContent = '저장하지 못했습니다. 다시 조절해 주세요.';
    } finally { busy = false; }
  }
  for (const input of sliders) input.oninput = () => {
    label(input);
    pending.set(input.dataset.opacity, inverted(input) ? 100 - Number(input.value) : Number(input.value));
    flush();
  };
  document.querySelector('.title-opacity')?.addEventListener('pointerenter', () => refresh().catch(() => {}));
  document.getElementById('open-side')?.addEventListener('click', () => refresh().catch(() => {}));
  addEventListener('pywebviewready', () => refresh().catch(() => {}));
  refresh().catch(() => {});
})();
