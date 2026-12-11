// 통합 검색 (Ctrl+K): 일정 + 할 일 메모를 한 번에 찾고 바로 연다.
// app.js 의 $, el, api, toast, view, selected, ymd, parseYmd, loadEvents, openEdit 와 kanban.js 의 KB 를 쓴다.
(() => {
  const dlg = document.createElement("dialog");
  dlg.className = "pal"; dlg.id = "pal"; dlg.setAttribute("aria-label", "통합 검색");
  dlg.innerHTML = `<div class="pal-box">
      <div class="pal-q"><svg class="ic"><use href="#i-search"/></svg><input id="pal-q" placeholder="일정 · 할 일 메모 찾기" autocomplete="off" aria-label="찾을 말"><kbd>Esc</kbd></div>
      <div class="pal-list" id="pal-list" role="listbox"></div>
      <div class="pal-foot">↑↓ 고르기 · Enter 열기 · Ctrl+K 로 언제든</div>
    </div>`;
  document.body.append(dlg);
  const q = dlg.querySelector("#pal-q"), list = dlg.querySelector("#pal-list");
  let items = [], hi = 0, seq = 0, timer = null, cards = [], events = [], busy = { cards: false, events: false };
  let hiKey = null;               // 고른 항목 (결과가 늦게 와서 목록을 다시 그려도 같은 항목을 그대로 고른 채로)
  let itemKeys = [];              // 지금 목록의 항목 이름들 (hiKey 찾기용)
  let lastQ = "";                 // 마지막으로 찾은 말 (한글 조합이 끝나며 생기는 '입력' 신호로 다시 찾지 않게)
  let lastMouse = null;           // 마우스를 '실제로 움직였을 때'만 마우스 쪽을 고른다 (목록이 밑으로 움직인 것은 무시)
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });

  function open() {
    if (dlg.open) { q.select(); return; }
    for (const d of document.querySelectorAll("dialog[open]")) if (d !== dlg && d.id !== "kb-dlg") return;   // 다른 창이 떠 있으면 그대로
    dlg.showModal(); q.value = ""; lastQ = ""; hiKey = null; cards = []; events = []; items = []; draw(); q.focus();
  }
  const dateText = (ev) => {
    const d = ev.allDay ? parseYmd(ev.start) : new Date(ev.start);
    const y = d.getFullYear() !== new Date().getFullYear() ? `${d.getFullYear()}. ` : "";
    return `${y}${d.getMonth() + 1}/${d.getDate()}` + (ev.allDay ? "" : ` ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`);
  };
  function draw() {
    list.innerHTML = ""; items = [];
    const s = q.value.trim();
    if (!s) { list.append(el("p", "pal-empty", "일정 제목·메모·장소와 할 일 메모(제목·내용·속성)를 함께 찾아요")); return; }
    const sec = (title, n, loading) => {
      const h = el("div", "pal-sec"); h.append(el("span", null, title), el("span", "n", loading ? (n ? `${n}건 · 더 찾는 중…` : "찾는 중…") : `${n}건`)); list.append(h);
    };
    const keys = [];
    const row = (main, sub, meta, fn, kind, key) => {
      const b = el("button", "pal-item"); b.type = "button"; b.setAttribute("role", "option");
      const ic = el("span", "pal-ic " + kind); ic.innerHTML = kind === "card"
        ? '<svg class="ic" viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>'
        : '<svg class="ic" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
      const t = el("span", "pal-t"); t.append(el("span", "m", main)); if (sub) t.append(el("span", "s", sub));
      b.append(ic, t, el("span", "pal-meta", meta));
      const i = items.length; items.push(fn); keys.push(key);
      b.onmousemove = (e) => {
        if (lastMouse && lastMouse[0] === e.screenX && lastMouse[1] === e.screenY) return;
        lastMouse = [e.screenX, e.screenY];
        if (hi !== i) { hi = i; hiKey = key; mark(false); }
      };
      b.onclick = fn;
      list.append(b);
    };
    sec("할 일 · 메모", cards.length, busy.cards);
    for (const c of cards) row(c.title, c.snippet, `${c.boardName}${c.folder ? " › " + c.folder.split("/").pop() : ""}`, () => { dlg.close(); KB.openCardIn(c.board, c.id); }, "card", `c:${c.board}:${c.id}`);
    sec("일정", events.length, busy.events);
    for (const ev of events.slice(0, 30)) row(ev.title, [ev.location, ev.memo].filter(Boolean).join(" · ").slice(0, 80), `${dateText(ev)} · ${ev.calendarName}`, () => {
      dlg.close();
      KB.setView("cal");
      const d = ev.allDay ? parseYmd(ev.start) : new Date(ev.start);
      view = new Date(d.getFullYear(), d.getMonth(), 1); selected = ymd(d);
      loadEvents().then(() => openEdit(ev));
    }, "event", `e:${ev.id}`);
    if (!busy.cards && !busy.events && !items.length) list.append(el("p", "pal-empty", "찾은 것이 없어요"));
    const keep = hiKey ? keys.indexOf(hiKey) : -1;   // 고른 항목이 다시 그린 목록에도 있으면 그 자리
    hi = keep >= 0 ? keep : Math.min(hi, Math.max(items.length - 1, 0));
    hiKey = keys[hi] ?? null;
    itemKeys = keys;
    mark(false);
  }
  function mark(scroll = true) {
    list.querySelectorAll(".pal-item").forEach((b, i) => b.classList.toggle("hi", i === hi));
    if (scroll) list.querySelectorAll(".pal-item")[hi]?.scrollIntoView({ block: "nearest" });
  }
  async function search() {
    const s = q.value.trim();
    if (s === lastQ) return;   // 찾는 말이 그대로면 목록을 다시 그리지 않는다
    lastQ = s;
    const my = ++seq;
    hi = 0; hiKey = null; cards = []; events = [];
    if (!s) { draw(); return; }
    busy = { cards: true, events: true }; draw();
    api(`/api/kanban/search?q=${encodeURIComponent(s)}`).then((r) => { if (my === seq) cards = r.results; })
      .catch(() => {}).finally(() => { if (my === seq) { busy.cards = false; draw(); } });
    // 일정: 받아 둔 기록에서 찾은 것을 먼저 보여 주고, 구글에 물어본 결과가 오면 그것으로 바꾼다
    const ep = new URLSearchParams({ q: s, fields: "title,memo,location" });
    let gotFull = false;
    api(`/api/search?${ep}&local=1`).then((r) => { if (my === seq && !gotFull) { events = r.events; draw(); } }).catch(() => {});
    api(`/api/search?${ep}`).then((r) => { if (my === seq) { gotFull = true; events = r.events; } })
      .catch(() => {}).finally(() => { if (my === seq) { busy.events = false; draw(); } });
  }
  q.oninput = () => { clearTimeout(timer); timer = setTimeout(search, 220); };
  q.onkeydown = (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!items.length) return;
      hi = e.key === "ArrowDown" ? Math.min(hi + 1, items.length - 1) : Math.max(hi - 1, 0);
      hiKey = itemKeys[hi] ?? hiKey;
      mark();
    }
    else if (e.key === "Enter") {
      e.preventDefault(); if (e.isComposing) return;
      clearTimeout(timer);
      if (q.value.trim() !== lastQ) search(); else if (items[hi]) items[hi]();
    }
  };
  // Ctrl+K: 어디서든 (메모 편집기 안에서는 링크 넣기라 빼고)
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.code !== "KeyK") return;
    if (e.target.closest?.(".CodeMirror")) return;
    e.preventDefault(); e.stopPropagation();
    open();
  }, true);
  window.openPalette = open;
})();
