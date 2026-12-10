// 설정 → 프로그램 단축키 (캘린더.exe 로 열었을 때). 어느 프로그램을 쓰고 있든 눌러서:
//  · 창 열기: 캘린더 창을 앞으로 (맨 앞일 때 누르면 트레이로)
//  · 할 일 빠른 추가: 할 일 → 정해 둔 폴더 → 새 카드 편집 창
// app.js 의 $, el, api, toast 를 쓴다.
(() => {
  const box = $("#hk");
  if (!box) return;
  let st = null, capturing = null, tree = [], auto = null;

  const pretty = (k) => String(k || "").split("+").join(" + ");
  // KeyboardEvent → 'Ctrl+Alt+C' (서버의 app/hotkey.py 와 같은 이름)
  const KEYS = { Space: "Space", Enter: "Enter", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Insert: "Insert", Home: "Home", End: "End",
    PageUp: "PageUp", PageDown: "PageDown", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
    Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/" };
  function combo(e) {
    const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Win"].filter(Boolean);
    let key = null;
    if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
    else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
    else if (/^F\d{1,2}$/.test(e.code)) key = e.code;
    else if (KEYS[e.code]) key = KEYS[e.code];
    return { mods, key, text: [...mods, key].filter(Boolean).join("+") };
  }

  async function load() {
    try { st = await api("/api/app/hotkey"); } catch { st = { available: false }; }
    if (st.available) {
      try { tree = (await api("/api/kanban/tree")).boards; } catch { tree = []; }
      try { auto = await api("/api/app/autostart"); } catch { auto = null; }
    }
    render();
  }
  async function save(name, changes, msg) {
    try {
      st = await api("/api/app/hotkey", { method: "PUT", body: JSON.stringify({ name, ...changes }) });
      const h = st[name];
      toast(msg || (h.enabled ? `단축키: ${pretty(h.keys)}` : "단축키를 껐어요"));
    } catch (e) { toast(e.message, { ms: 8000 }); }
    capturing = null; render();
  }

  // 단축키 하나: 켜기 스위치 + 누른 글쇠로 정하는 칸
  function block(name, title, desc) {
    const h = st[name] || {};
    const on = el("label", "row-toggle"); on.append(el("span", null, title));
    const oi = document.createElement("input"); oi.type = "checkbox"; oi.className = "switch"; oi.checked = !!h.enabled; oi.setAttribute("aria-label", title);
    oi.onchange = () => save(name, { enabled: oi.checked, keys: h.keys });
    on.append(oi); box.append(on);
    if (!h.enabled) return false;
    const row = el("div", "hk-row");
    const cap = el("button", "hk-keys" + (capturing === name ? " capturing" : "")); cap.type = "button";
    cap.textContent = capturing === name ? "새 단축키를 누르세요…  (Esc 취소)" : pretty(h.keys) || "정하지 않음";
    cap.title = "눌러서 단축키 바꾸기"; cap.setAttribute("aria-label", `${title} 단축키: ${h.keys}`);
    const start = () => { capturing = capturing === name ? null : name; render(); if (capturing) box.querySelector(".hk-keys.capturing")?.focus(); };
    cap.onclick = start;
    cap.onkeydown = (e) => {
      if (capturing !== name) return;
      e.preventDefault(); e.stopPropagation();
      if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.metaKey) { capturing = null; render(); return; }
      const c = combo(e);
      if (!c.key) { cap.textContent = (c.mods.join(" + ") || "새 단축키를 누르세요") + " + …"; return; }   // 아직 글쇠를 안 누름
      save(name, { enabled: true, keys: c.text });
    };
    cap.onblur = () => { if (capturing === name) { capturing = null; render(); } };
    const ch = el("button", "btn ghost small", capturing === name ? "취소" : "바꾸기"); ch.type = "button";
    ch.onmousedown = (e) => e.preventDefault();   // 단축키 칸의 포커스를 뺏지 않게
    ch.onclick = start;
    row.append(cap, ch); box.append(row);
    if (h.error) box.append(el("p", "hint bk-last bad", h.error));
    if (desc) box.append(el("p", "hint", desc));
    return true;
  }

  // 빠른 추가: 어느 연결 폴더 · 어느 하위 폴더에 넣을지
  function folderOptions(b) {
    const out = [["", `${b.name} (맨 위)`]];
    const walk = (node, depth) => { for (const f of node.folders || []) { out.push([f.path, `${"　".repeat(depth)}${f.name}`]); walk(f, depth + 1); } };
    walk(b, 1);
    return out;
  }
  function target() {
    const q = st.quick || {};
    const r = el("div", "hk-target");
    const bs = document.createElement("select"); bs.setAttribute("aria-label", "새 카드를 넣을 연결 폴더");
    bs.append(new Option("지금 보고 있는 폴더", ""));
    for (const b of tree) bs.append(new Option(b.name, b.id));
    bs.value = q.board || "";
    const fs = document.createElement("select"); fs.setAttribute("aria-label", "새 카드를 넣을 하위 폴더");
    const b = tree.find((x) => x.id === q.board);
    if (b) {
      for (const [v, t] of folderOptions(b)) fs.append(new Option(t, v));
      fs.value = q.folder ?? "";
      if (fs.value !== (q.folder ?? "")) fs.value = "";
    } else { fs.append(new Option("그 폴더의 첫 열", "")); fs.disabled = true; }
    bs.onchange = () => {
      const nb = tree.find((x) => x.id === bs.value);
      const first = nb?.view === "kanban" ? (nb.folders[0]?.path ?? "") : "";   // 칸반은 첫 열에
      save("quick", { board: bs.value, folder: nb ? first : "" }, nb ? `빠른 추가: ${nb.name}` : "빠른 추가: 지금 보고 있는 폴더");
    };
    fs.onchange = () => save("quick", { folder: fs.value }, `빠른 추가: ${fs.options[fs.selectedIndex].text.trim()}`);
    const l1 = el("label", "hk-field"); l1.append(el("span", null, "넣을 곳"), bs);
    const l2 = el("label", "hk-field"); l2.append(el("span", null, "하위 폴더"), fs);
    r.append(l1, l2);
    box.append(r);
  }

  function render() {
    box.innerHTML = "";
    if (!st?.available) {
      box.append(el("p", "hint", "캘린더 프로그램(바탕화면의 '캘린더' 바로가기)으로 열었을 때 쓸 수 있어요. 트레이에 들어가 있어도 단축키 한 번으로 창을 열거나 할 일을 바로 추가해요"));
      const all = el("button", "btn ghost small hk-all", "단축키 모두 보기 (Ctrl+/)"); all.type = "button";
      all.onclick = () => { if (typeof setSide === "function") setSide(false); setTimeout(() => window.openShortcuts?.(), 50); };
      box.append(all);
      return;
    }
    if (auto?.available) {   // 윈도를 켜면 트레이로 자동 실행
      const r = el("label", "row-toggle"); r.append(el("span", null, "윈도우를 켜면 자동 실행 (트레이로)"));
      const i = document.createElement("input"); i.type = "checkbox"; i.className = "switch"; i.checked = !!auto.enabled; i.setAttribute("aria-label", "윈도우를 켜면 자동 실행");
      i.onchange = async () => {
        try { auto = await api("/api/app/autostart", { method: "PUT", body: JSON.stringify({ enabled: i.checked }) }); toast(auto.enabled ? "윈도우를 켜면 트레이로 자동 실행돼요" : "자동 실행을 껐어요"); }
        catch (e) { toast(e.message); }
        render();
      };
      r.append(i); box.append(r);
      box.append(el("p", "hint", auto.stale ? "프로그램 위치가 바뀌었어요. 껐다 다시 켜면 새 위치로 맞춰져요" : "PC 를 켜고 로그인하면 창 없이 트레이에서 시작해서, 알림과 단축키가 바로 동작해요"));
      box.append(el("div", "hk-sep"));
    }
    block("open", "단축키로 큰 창 열기", "어느 프로그램을 쓰고 있든 누르면 큰 캘린더 창이 앞으로 나와요 (트레이·미니 창이어도). 큰 창이 맨 앞에 있을 때 누르면 트레이로 숨겨요");
    box.append(el("div", "hk-sep"));
    if (st.mini) {
      block("mini", "단축키로 미니 창 열기", "누르면 미니 달력으로 나와요 (큰 창이었으면 미니로 바꿔요). 미니 창이 맨 앞에 있을 때 누르면 트레이로 숨겨요");
      box.append(el("div", "hk-sep"));
    }
    if (block("quick", "단축키로 할 일 빠른 추가", "누르면 바로 할 일 → 아래에서 고른 폴더에 새 카드 편집 창이 열려요. 제목·내용을 쓰고 닫으면 저장돼요")) target();
    box.append(el("p", "hint", "단축키는 Ctrl · Alt · Win 중 하나와 글쇠를 함께 눌러 정해요 (F1~F24 는 혼자 써도 돼요)"));
    const all = el("button", "btn ghost small hk-all", "단축키 모두 보기 (Ctrl+/)"); all.type = "button";
    all.onclick = () => { if (typeof setSide === "function") setSide(false); setTimeout(() => window.openShortcuts?.(), 50); };
    box.append(all);
  }

  $("#open-side").addEventListener("click", () => load());
  load();
})();
