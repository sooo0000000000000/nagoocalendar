// 할 일 칸반: 옵시디언 폴더(열) · 메모(카드). app.js 의 $, el, svg, api, store, toast, closableDialog 를 쓴다.
const KB = {};
(() => {
  const KB_DEFAULTS = {
    groupBy: "folder", sorts: [],
    filter: { q: "", props: {}, tags: [], date: "any", hideEmpty: false },
    size: "m", previewLines: 3, colWidth: 280, showProps: null, showTags: true, showTasks: true, showDate: "mtime",
    stripPrefix: true, dimDone: true, doneCol: null, hiddenCols: [], collapsed: [], colColors: {}, wip: {}, colOrder: [],
    views: [], activeView: null,
  };
  let opts = { ...KB_DEFAULTS, ...store.get("kanban", {}) };
  opts.filter = { ...KB_DEFAULTS.filter, ...(opts.filter || {}) };
  // 정렬은 여러 단계 (위에 있을수록 먼저). 옛 설정 { key, dir } 는 한 단계로 옮긴다
  const sortsFrom = (o) => (Array.isArray(o.sorts) ? o.sorts.map((x) => ({ ...x }))
    : o.sort?.key && o.sort.key !== "manual" ? [{ key: o.sort.key, dir: o.sort.dir || "asc" }] : []);
  opts.sorts = sortsFrom(opts); delete opts.sort;
  const isManual = () => !opts.sorts.length;
  let board = null, drag = null, colDrag = null, loading = false;
  const save = () => store.set("kanban", opts);

  // ---------- 보기 전환 (캘린더 / 할 일) ----------
  function setView(v) {
    document.body.dataset.view = v;
    store.set("appView", v);
    for (const b of document.querySelectorAll("#view-switch button")) b.setAttribute("aria-selected", String(b.dataset.view === v));
    $("#kanban").hidden = v !== "kanban";
    if (v === "kanban") load();
  }
  for (const b of document.querySelectorAll("#view-switch button")) b.onclick = () => setView(b.dataset.view);

  // ---------- 데이터 ----------
  async function load({ quiet = false } = {}) {
    if (loading) return;
    loading = true;
    try {
      const b = await api("/api/kanban");
      const changed = !board || JSON.stringify(b) !== JSON.stringify(board);
      board = b;
      if (changed) { colorCache.clear(); render(); }
    } catch (e) { if (!quiet) toast("할 일 보드를 읽지 못했습니다: " + e.message); }
    finally { loading = false; }
  }
  setInterval(() => {
    if (document.body.dataset.view === "kanban" && !document.hidden && !drag && !document.querySelector("dialog[open]")) load({ quiet: true });
  }, 15000);

  const colLabel = (key) => {
    if (!key) return "(분류 없음)";
    if (opts.groupBy !== "folder") return key === "\u0000" ? "(비어 있음)" : valLabel(opts.groupBy.slice(5), key);
    return opts.stripPrefix ? key.replace(/^[^\p{L}\p{N}]*\s*\d+\s*[.)]\s*/u, "") || key : key;
  };
  const doneKey = () => {
    if (opts.groupBy !== "folder" || !board) return null;
    return opts.doneCol ?? (board.columns.find((c) => /완료|done/i.test(c.key))?.key || null);
  };
  const propStr = (v) => (Array.isArray(v) ? v.join(", ") : v == null ? "" : String(v));

  // ---------- 속성 종류 (노션처럼: 텍스트·숫자·선택·다중 선택·체크박스·날짜·링크) ----------
  // 파일의 값은 그대로 두고 보기·편집 방식만 바꾼다. 지정 안 한 속성은 값 모양을 보고 짐작한다
  const TYPES = [["text", "텍스트", "Aa"], ["number", "숫자", "#"], ["select", "선택", "◉"], ["multi", "다중 선택", "☰"],
    ["checkbox", "체크박스", "✓"], ["date", "날짜", "▦"], ["url", "링크", "↗"]];
  const typeInfo = (t) => TYPES.find((x) => x[0] === t) || TYPES[0];
  const truthy = (v) => v === true || /^(true|yes|y|1|x|o|v|완료|예|체크)$/i.test(String(v ?? "").trim());
  const listOf = (v) => (Array.isArray(v) ? v.map(String).filter((x) => x.trim()) : v == null || v === "" ? [] : String(v).split(",").map((x) => x.trim()).filter(Boolean));
  const empty = (v) => v == null || v === "" || (Array.isArray(v) && !v.length);
  function inferType(k) {
    const vals = (board?.cards || []).map((c) => c.props[k]).filter((v) => !empty(v));
    if (!vals.length) return "text";
    if (vals.every((v) => typeof v === "boolean")) return "checkbox";
    if (vals.every((v) => typeof v === "number")) return "number";
    if (vals.some(Array.isArray)) return "multi";
    if (vals.every((v) => /^\d{4}-\d{2}-\d{2}/.test(String(v)))) return "date";
    if (vals.every((v) => /^https?:\/\//i.test(String(v)))) return "url";
    return "text";
  }
  const typeOf = (k) => board?.schema?.[k]?.type || inferType(k);
  // 선택지: 지정한 순서 + 카드에 쓰인 값
  function optionsOf(k) {
    const out = [...(board?.schema?.[k]?.options || [])];
    for (const c of board?.cards || []) for (const v of listOf(c.props[k])) if (!out.includes(v)) out.push(v);
    return out;
  }
  async function setType(k, type, options, colors) {
    const r = await api("/api/kanban/schema", { method: "PUT", body: JSON.stringify({ key: k, type, options, colors }) });
    board.schema = r.schema; colorCache.clear();
  }
  // 선택지 색 (노션 팔레트처럼). [이름, 색상각, 채도 배율]
  const OPT_COLORS = [["blue", "파랑", 245, 1], ["green", "초록", 150, 1], ["orange", "주황", 55, 1], ["purple", "보라", 300, 1],
    ["pink", "분홍", 350, 1], ["yellow", "노랑", 92, 1], ["teal", "청록", 190, 1], ["red", "빨강", 25, 1.1], ["brown", "갈색", 55, 0.45], ["gray", "회색", 0, 0]];
  // 속성마다: 사용자가 고른 색 먼저, 나머지 선택지는 아직 안 쓴 색을 차례로 (선택지가 팔레트보다 많을 때만 겹친다)
  const colorCache = new Map();
  function colorsOf(k) {
    if (colorCache.has(k)) return colorCache.get(k);
    const custom = board?.schema?.[k]?.colors || {}, map = new Map(), used = new Set();
    const names = k ? optionsOf(k) : [];
    for (const n of names) if (custom[n]) { map.set(n, custom[n]); used.add(custom[n]); }
    let i = 0;
    for (const n of names) {
      if (map.has(n)) continue;
      let c = OPT_COLORS.find(([id]) => !used.has(id))?.[0];
      if (!c) c = OPT_COLORS[i++ % OPT_COLORS.length][0];
      map.set(n, c); used.add(c);
    }
    colorCache.set(k, map);
    return map;
  }
  function optChip(k, s) {
    const id = colorsOf(k).get(s) || "gray", c = OPT_COLORS.find((x) => x[0] === id) || OPT_COLORS.at(-1);
    const x = el("span", "kb-opt", s); x.style.setProperty("--h", c[2]); x.style.setProperty("--c", c[3]);
    return x;
  }
  function fmtDate(v) {
    const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}:\d{2}))?/);
    if (!m) return propStr(v);
    const md = `${+m[2]}월 ${+m[3]}일`;
    return (+m[1] !== new Date().getFullYear() ? `${m[1]}년 ` : "") + md + (m[4] ? ` ${m[4]}` : "");
  }
  // 필터·묶기용 값 목록
  function valsOf(c, k) {
    const t = typeOf(k), v = c.props[k];
    if (t === "checkbox") return [truthy(v) ? "true" : "false"];
    if (t === "multi") return listOf(v);
    return [propStr(v)];
  }
  const valLabel = (k, v) => (typeOf(k) === "checkbox" ? (v === "true" ? "체크됨" : "체크 안 됨") : v === "" ? "(비어 있음)" : typeOf(k) === "date" ? fmtDate(v) : v);
  // 저장할 값: 종류에 맞게
  function coerce(t, v) {
    if (t === "checkbox") return truthy(v);
    if (t === "number") { if (empty(v)) return ""; const n = Number(String(v).replace(/,/g, "")); return Number.isFinite(n) ? n : String(v); }
    if (t === "multi") return listOf(v);
    if (t === "select") return Array.isArray(v) ? (v[0] ?? "") : String(v ?? "").trim();
    return Array.isArray(v) ? v.join(", ") : String(v ?? "");
  }

  // 열 목록 (그룹 기준에 따라)
  function columns() {
    if (opts.groupBy === "folder") {
      const keys = board.columns.map((c) => c.key);
      const order = opts.colOrder.filter((k) => keys.includes(k));
      return [...order, ...keys.filter((k) => !order.includes(k))];
    }
    const prop = opts.groupBy.slice(5), t = typeOf(prop);
    const vals = new Set(board.cards.map(groupOf));
    const rank = t === "select" ? optionsOf(prop) : t === "checkbox" ? ["true", "false"] : null;
    const at = (x) => { const i = rank ? rank.indexOf(x) : -1; return i < 0 ? 1e6 : i; };
    const keys = [...vals].sort((a, b) => (a === "\u0000") - (b === "\u0000") || at(a) - at(b) || a.localeCompare(b, "ko", { numeric: true }));
    const order = opts.colOrder.filter((k) => keys.includes(k));
    return [...order, ...keys.filter((k) => !order.includes(k))];
  }
  const groupOf = (c) => {
    if (opts.groupBy === "folder") return c.folder;
    const k = opts.groupBy.slice(5);
    return typeOf(k) === "checkbox" ? valsOf(c, k)[0] : propStr(c.props[k]) || "\u0000";
  };

  // 필터
  function passes(c) {
    const f = opts.filter;
    if (f.q) {
      const hay = [c.title, c.preview, ...Object.values(c.props).map(propStr), ...c.tags].join("\n").toLowerCase();
      if (!f.q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w))) return false;
    }
    for (const [k, vals] of Object.entries(f.props || {})) {
      if (!vals?.length) continue;
      const have = valsOf(c, k);
      if (!vals.some((x) => (x === "" ? !have.some(Boolean) : have.includes(x)))) return false;
    }
    if (f.tags?.length && !f.tags.some((t) => c.tags.includes(t))) return false;
    if (f.date !== "any") {
      const age = (Date.now() - new Date(c.modified)) / 86400000;
      if (f.date === "7d" && age > 7) return false;
      if (f.date === "30d" && age > 30) return false;
      if (f.date === "old" && age <= 30) return false;
    }
    return true;
  }
  const activeFilterCount = () => {
    const f = opts.filter;
    return Object.values(f.props || {}).filter((v) => v?.length).length + (f.tags?.length ? 1 : 0) + (f.date !== "any" ? 1 : 0) + (f.hideEmpty ? 1 : 0);
  };

  // 정렬
  const SORT_FIELDS = () => [["title", "제목"], ["ctime", "만든 날"], ["mtime", "수정한 날"],
    ["tasks", "체크리스트 진행률"], ["tasksLeft", "남은 체크리스트 수"], ["tasksTotal", "체크리스트 개수"], ["folder", "폴더 (열 순서)"],
    ...(board?.propKeys || []).map((k) => [`prop:${k}`, k])];
  const sortLabel = (key) => SORT_FIELDS().find((f) => f[0] === key)?.[1] || key.replace(/^prop:/, "");
  // 정렬 방향 이름: 종류에 맞게 (날짜는 오래된/최근, 체크박스는 안 됨/됨 …)
  function dirNames(key) {
    const t = key.startsWith("prop:") ? typeOf(key.slice(5)) : key;
    if (["ctime", "mtime", "date"].includes(t)) return ["오래된 순", "최근 순"];
    if (["number", "tasksLeft", "tasksTotal"].includes(t)) return ["작은 순", "큰 순"];
    if (t === "tasks") return ["덜 한 순", "많이 한 순"];
    if (t === "checkbox") return ["안 됨 먼저", "됨 먼저"];
    if (t === "select" || t === "multi") return ["선택지 순", "거꾸로"];
    if (t === "folder") return ["열 순서", "거꾸로"];
    return ["가나다 순", "거꾸로"];
  }
  function sorted(list, colKey) {
    const order = opts.groupBy === "folder" ? board.order[colKey] || [] : [];
    const pos = (c) => { const i = order.indexOf(c.id); return i < 0 ? 1e6 : i; };
    const manual = (a, b) => pos(a) - pos(b) || b.created.localeCompare(a.created);
    if (isManual()) return [...list].sort(manual);
    const folderAt = new Map(board.columns.map((c, i) => [c.key, i]));
    const rules = opts.sorts.map(({ key, dir }) => {
      let val;
      if (key === "title") val = (c) => c.title;
      else if (key === "ctime") val = (c) => c.created;
      else if (key === "mtime") val = (c) => c.modified;
      else if (key === "tasks") val = (c) => (c.tasks.total ? c.tasks.done / c.tasks.total : null);
      else if (key === "tasksLeft") val = (c) => (c.tasks.total ? c.tasks.total - c.tasks.done : null);
      else if (key === "tasksTotal") val = (c) => c.tasks.total;
      else if (key === "folder") val = (c) => folderAt.get(c.folder) ?? null;
      else {
        const k = key.slice(5), t = typeOf(k);
        if (t === "number") val = (c) => { const n = Number(c.props[k]); return empty(c.props[k]) || !Number.isFinite(n) ? null : n; };
        else if (t === "checkbox") val = (c) => (truthy(c.props[k]) ? 1 : 0);
        else if (t === "select" || t === "multi") {
          const rank = optionsOf(k);
          val = (c) => { const v = listOf(c.props[k]); return v.length ? rank.indexOf(v[0]) * 1000 + v.length : null; };
        } else val = (c) => (empty(c.props[k]) ? null : propStr(c.props[k]));
      }
      return { val, s: dir === "desc" ? -1 : 1 };
    });
    // 빈 값은 방향과 상관없이 맨 뒤 (노션처럼)
    return [...list].sort((a, b) => {
      for (const { val, s } of rules) {
        const x = val(a), y = val(b);
        if (x === y || (x == null && y == null)) continue;
        if (x == null) return 1;
        if (y == null) return -1;
        const d = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "ko", { numeric: true });
        if (d) return d * s;
      }
      return manual(a, b) || a.title.localeCompare(b.title, "ko");
    });
  }

  // 미리보기용: 마크다운 기호를 덜어낸 글
  function previewText(md) {
    return md.replace(/```[\s\S]*?```/g, " ").replace(/^#{1,6}\s+/gm, "").replace(/^\s*[-*+]\s+\[( |x|X)\]\s*/gm, (m, x) => (x.trim() ? "☑ " : "☐ "))
      .replace(/^\s*[-*+]\s+/gm, "· ").replace(/^\s*>\s?/gm, "").replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2").replace(/\[\[([^\]]+)\]\]/g, "$1").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/(\*\*|__|~~|==)/g, "").replace(/`([^`]+)`/g, "$1").replace(/\n{3,}/g, "\n\n").trim();
  }
  const fmtDay = (iso) => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()}`; };

  // ---------- 그리기 ----------
  function render() {
    if (!board) return;
    const host = $("#kb-board");
    const scroll = [host.scrollLeft, ...[...host.querySelectorAll(".kb-col-body")].map((x) => x.scrollTop)];
    host.innerHTML = "";
    host.style.setProperty("--kb-col-w", `${opts.colWidth}px`);
    host.dataset.size = opts.size;
    renderToolbar();
    renderViews();
    if (!board.exists) {
      host.append(el("div", "kb-empty", `보드 폴더를 찾을 수 없어요: ${board.root}. 보기 옵션에서 폴더 경로를 정해 주세요`));
      return;
    }
    const visible = board.cards.filter(passes);
    $("#kb-count").textContent = `${visible.length}개` + (visible.length !== board.cards.length ? ` / 전체 ${board.cards.length}개` : "");
    const done = doneKey();
    for (const key of columns()) {
      if (opts.hiddenCols.includes(key)) continue;
      const cards = sorted(visible.filter((c) => groupOf(c) === key), key);
      if (opts.filter.hideEmpty && !cards.length) continue;
      host.append(renderColumn(key, cards, key === done));
    }
    if (opts.groupBy === "folder") {
      const add = el("button", "kb-add-col"); add.type = "button";
      add.innerHTML = `${svg("i-plus")}<span>열 추가</span>`;
      add.onclick = addColumn;
      host.append(add);
    }
    requestAnimationFrame(() => {
      host.scrollLeft = scroll[0];
      [...host.querySelectorAll(".kb-col-body")].forEach((x, i) => { if (scroll[i + 1]) x.scrollTop = scroll[i + 1]; });
    });
  }

  function renderColumn(key, cards, isDone) {
    const col = el("section", "kb-col" + (opts.collapsed.includes(key) ? " collapsed" : "") + (isDone && opts.dimDone ? " done" : ""));
    col.dataset.key = key;
    const color = opts.colColors[key];
    if (color) col.style.setProperty("--col", color);
    const head = el("header", "kb-col-head");
    const dot = el("span", "kb-dot" + (color ? "" : " none"));
    const name = el("span", "kb-col-name", colLabel(key)); name.title = key || "(분류 없음)";
    const wip = Number(opts.wip[key]) || 0;
    const count = el("span", "kb-col-count" + (wip && cards.length > wip ? " over" : ""), wip ? `${cards.length}/${wip}` : String(cards.length));
    const menu = el("button", "icon-btn tiny kb-col-menu"); menu.type = "button"; menu.innerHTML = svg("i-more"); menu.setAttribute("aria-label", "열 설정");
    menu.onclick = (e) => { e.stopPropagation(); openColMenu(key, menu); };
    head.append(dot, name, count, menu);
    head.ondblclick = () => toggleCollapse(key);
    // 열 머리를 끌어 다른 열 위에 놓으면 순서가 바뀐다
    head.draggable = true; head.title = "끌어서 열 순서 바꾸기 · 두 번 누르면 접기";
    head.ondragstart = (e) => { colDrag = key; col.classList.add("col-dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", key); };
    head.ondragend = () => { colDrag = null; col.classList.remove("col-dragging"); document.querySelectorAll(".kb-col.col-over-l, .kb-col.col-over-r").forEach((x) => x.classList.remove("col-over-l", "col-over-r")); };
    col.addEventListener("dragover", (e) => {
      if (!colDrag || colDrag === key) return;
      e.preventDefault();
      const r = col.getBoundingClientRect(), right = e.clientX > r.left + r.width / 2;
      col.classList.toggle("col-over-r", right); col.classList.toggle("col-over-l", !right);
    });
    col.addEventListener("dragleave", (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove("col-over-l", "col-over-r"); });
    col.addEventListener("drop", (e) => {
      if (!colDrag || colDrag === key) return;
      e.preventDefault(); e.stopPropagation();
      const right = col.classList.contains("col-over-r");
      const cols = columns().filter((k) => k !== colDrag);
      cols.splice(cols.indexOf(key) + (right ? 1 : 0), 0, colDrag);
      opts.colOrder = cols; colDrag = null; save(); render();
    });
    col.append(head);
    if (opts.collapsed.includes(key)) {
      col.onclick = () => toggleCollapse(key);
      col.title = "펼치기";
      dropTarget(col, key, null);
      return col;
    }
    const body = el("div", "kb-col-body");
    for (const c of cards) body.append(renderCard(c));
    if (!cards.length) body.append(el("div", "kb-col-empty", opts.filter.q || activeFilterCount() ? "조건에 맞는 카드 없음" : "비어 있음"));
    dropTarget(body, key, body);
    col.append(body);
    if (opts.groupBy === "folder") {
      const add = el("button", "kb-quick-add"); add.type = "button";
      add.innerHTML = `${svg("i-plus")}<span>카드 추가</span>`;
      add.onclick = () => openNew(key);
      col.append(add);
    }
    return col;
  }

  function propBadge(c, k) {
    const t = typeOf(k), v = c.props[k];
    if (t === "checkbox") {   // 보드에서 바로 체크
      const on = truthy(v), b = el("button", "kb-prop kb-prop-check" + (on ? " on" : "")); b.type = "button";
      b.title = `${k}: ${on ? "체크됨" : "체크 안 됨"} · 눌러서 바꾸기`;
      b.append(el("span", "box"), el("span", "k", k));
      b.onclick = (e) => { e.stopPropagation(); toggleCheck(c, k); };
      return b;
    }
    const p = el("span", "kb-prop kb-prop-" + t); p.title = `${k}: ${t === "date" ? fmtDate(v) : propStr(v)}`;
    p.append(el("span", "k", k));
    if (t === "select" || t === "multi") { p.classList.add("opts"); for (const x of listOf(v).slice(0, 4)) p.append(optChip(k, x)); return p; }
    if (t === "url") {
      const a = el("a", "v", String(v).replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, ""));
      a.href = String(v); a.target = "_blank"; a.rel = "noopener"; a.onclick = (e) => e.stopPropagation();
      p.append(a); return p;
    }
    p.append(el("span", "v", t === "date" ? fmtDate(v) : propStr(v)));
    return p;
  }
  async function toggleCheck(c, k) {
    const before = k in c.props ? c.props[k] : null, now = !truthy(before);
    try {
      await api(`/api/kanban/card?id=${encodeURIComponent(c.id)}`, { method: "PATCH", body: JSON.stringify({ props: { [k]: now } }) });
      undoStack.push({ type: "props", id: c.id, props: { [k]: before ?? "" }, label: `'${c.title}' ${k}` });
    } catch (err) { toast(err.message); }
    load();
  }

  function renderCard(c) {
    const card = el("article", "kb-card"); card.tabIndex = 0; card.draggable = true; card.dataset.id = c.id;
    card.append(el("div", "kb-card-title", c.title));
    const keys = (opts.showProps ?? board.propKeys).filter((k) => (typeOf(k) === "checkbox" ? k in c.props : !empty(c.props[k])));
    if (keys.length) {
      const props = el("div", "kb-props");
      for (const k of keys) props.append(propBadge(c, k));
      card.append(props);
    }
    if (opts.previewLines > 0) {
      const t = previewText(c.preview);
      if (t) { const pv = el("div", "kb-preview", t); pv.style.setProperty("--lines", opts.previewLines); card.append(pv); }
    }
    const foot = el("div", "kb-card-foot");
    if (opts.showTags && c.tags.length) for (const t of c.tags.slice(0, 4)) {
      const tg = el("button", "kb-tag", "#" + t); tg.type = "button"; tg.title = `#${t} 태그로 거르기`;
      tg.onclick = (e) => { e.stopPropagation(); if (!opts.filter.tags.includes(t)) opts.filter.tags.push(t); save(); render(); };
      foot.append(tg);
    }
    if (opts.showTasks && c.tasks.total) {
      const tk = el("span", "kb-tasks" + (c.tasks.done === c.tasks.total ? " all" : ""));
      tk.innerHTML = `<span class="bar"><span style="width:${Math.round((c.tasks.done / c.tasks.total) * 100)}%"></span></span>`;
      tk.append(`${c.tasks.done}/${c.tasks.total}`);
      foot.append(tk);
    }
    if (opts.showDate !== "none") foot.append(el("span", "kb-date", `${fmtDay(opts.showDate === "mtime" ? c.modified : c.created)} ${opts.showDate === "mtime" ? "수정" : ""}`.trim()));
    if (foot.children.length) card.append(foot);
    card.onclick = () => openCard(c.id);
    card.onkeydown = (e) => { if (e.key === "Enter") openCard(c.id); };
    card.ondragstart = (e) => {
      drag = { id: c.id, from: groupOf(c) }; card.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", c.title);
    };
    card.ondragend = () => { card.classList.remove("dragging"); drag = null; clearMarks(); };
    return card;
  }

  // ---------- 끌어서 옮기기 ----------
  const clearMarks = () => { document.querySelectorAll(".kb-drop-line").forEach((x) => x.remove()); document.querySelectorAll(".kb-col.over").forEach((x) => x.classList.remove("over")); };
  function insertIndex(body, y) {
    const cards = [...body.querySelectorAll(".kb-card:not(.dragging)")];
    const i = cards.findIndex((c) => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; });
    return i < 0 ? cards.length : i;
  }
  function dropTarget(zone, key, body) {
    zone.addEventListener("dragover", (e) => {
      if (!drag || colDrag) return;
      e.preventDefault(); e.dataTransfer.dropEffect = "move";
      clearMarks(); zone.closest(".kb-col").classList.add("over");
      if (body && isManual()) {
        const idx = insertIndex(body, e.clientY), cards = [...body.querySelectorAll(".kb-card:not(.dragging)")];
        const line = el("div", "kb-drop-line");
        cards[idx] ? body.insertBefore(line, cards[idx]) : body.append(line);
      }
    });
    zone.addEventListener("dragleave", (e) => { if (!zone.contains(e.relatedTarget)) clearMarks(); });
    zone.addEventListener("drop", async (e) => {
      e.preventDefault();
      if (!drag) return;
      const d = drag, idx = body ? insertIndex(body, e.clientY) : 0;
      clearMarks();
      await dropCard(d, key, idx, body);
    });
  }
  async function dropCard(d, key, idx, body) {
    const card = board.cards.find((c) => c.id === d.id);
    if (!card) return;
    try {
      if (opts.groupBy === "folder") {
        if (key === d.from) {
          if (!isManual()) { toast("직접 정렬일 때만 카드 순서를 바꿀 수 있어요 · 정렬에서 '직접 정렬로'를 눌러 주세요"); return; }
          const ids = [...body.querySelectorAll(".kb-card")].map((x) => x.dataset.id).filter((x) => x !== d.id);
          ids.splice(idx, 0, d.id);
          board.order[key] = ids; render();
          await api("/api/kanban/order", { method: "POST", body: JSON.stringify({ folder: key, ids }) });
        } else {
          const from = card.folder;
          const r = await api("/api/kanban/move", { method: "POST", body: JSON.stringify({ id: d.id, folder: key, index: isManual() ? idx : null }) });
          undoStack.push({ type: "move", id: r.id, folder: from, label: `'${card.title}' 옮기기` });
          toast(`'${card.title}'을(를) ${colLabel(key)}(으)로 옮겼어요`, { action: "되돌리기", onAction: async () => {
            await api("/api/kanban/move", { method: "POST", body: JSON.stringify({ id: r.id, folder: from }) }); load();
          } });
        }
      } else {
        if (key === d.from) return;
        const prop = opts.groupBy.slice(5), before = card.props[prop] ?? null;
        const value = key === "\u0000" ? "" : coerce(typeOf(prop), key);
        await api(`/api/kanban/card?id=${encodeURIComponent(d.id)}`, { method: "PATCH", body: JSON.stringify({ props: { [prop]: value } }) });
        undoStack.push({ type: "props", id: d.id, props: { [prop]: before ?? "" }, label: `'${card.title}' ${prop}` });
        toast(`${prop}: ${colLabel(key)}`, { action: "되돌리기", onAction: async () => {
          await api(`/api/kanban/card?id=${encodeURIComponent(d.id)}`, { method: "PATCH", body: JSON.stringify({ props: { [prop]: before ?? "" } }) }); load();
        } });
      }
    } catch (err) { toast("옮기지 못했어요: " + err.message); }
    await load();
  }

  // ---------- 열 ----------
  function toggleCollapse(key) {
    opts.collapsed = opts.collapsed.includes(key) ? opts.collapsed.filter((k) => k !== key) : [...opts.collapsed, key];
    save(); render();
  }
  function openColMenu(key, anchor) {
    const pop = $("#kb-col-pop"); pop.innerHTML = "";
    pop.append(el("div", "kb-pop-title", colLabel(key)));
    const sw = el("div", "kb-swatches");
    const none = el("button", "kb-sw none"); none.type = "button"; none.title = "색 없음";
    none.onclick = () => { delete opts.colColors[key]; save(); render(); openColMenu(key, anchor); };
    sw.append(none);
    for (const c of ["#b93b4f", "#e0744e", "#daa12b", "#26aa85", "#4058b5", "#8d4de2", "#777d85", ...(typeof NAVER_PALETTE !== "undefined" ? [] : [])]) {
      const b = el("button", "kb-sw" + (opts.colColors[key] === c ? " on" : "")); b.type = "button"; b.style.background = c;
      b.onclick = () => { opts.colColors[key] = c; save(); render(); openColMenu(key, anchor); };
      sw.append(b);
    }
    pop.append(sw);
    const wip = el("label", "kb-pop-row"); wip.append(el("span", null, "카드 수 한도"));
    const wi = document.createElement("input"); wi.type = "number"; wi.min = 0; wi.max = 999; wi.value = opts.wip[key] || ""; wi.placeholder = "없음";
    wi.onchange = () => { const n = Number(wi.value); if (n > 0) opts.wip[key] = n; else delete opts.wip[key]; save(); render(); };
    wip.append(wi); pop.append(wip);
    const act = (label, fn) => { const b = el("button", "kb-pop-item", label); b.type = "button"; b.onclick = () => { pop.hidden = true; fn(); }; pop.append(b); };
    const cols = columns(), i = cols.indexOf(key);
    if (i > 0) act("왼쪽으로 옮기기", () => moveCol(key, -1));
    if (i < cols.length - 1) act("오른쪽으로 옮기기", () => moveCol(key, 1));
    act(opts.collapsed.includes(key) ? "펼치기" : "접기", () => toggleCollapse(key));
    act("숨기기", () => { opts.hiddenCols.push(key); save(); render(); toast(`'${colLabel(key)}' 열을 숨겼어요. 보기 옵션에서 다시 보이게 할 수 있어요`); });
    if (opts.groupBy === "folder") act("완료 열로 지정", () => { opts.doneCol = key; opts.dimDone = true; save(); render(); });
    placePop(pop, anchor);
  }
  function moveCol(key, d) {
    const cols = columns(), i = cols.indexOf(key);
    cols.splice(i, 1); cols.splice(i + d, 0, key);
    opts.colOrder = cols; save(); render();
  }
  async function addColumn() {
    const name = prompt("새 열(폴더) 이름");
    if (!name) return;
    try { await api("/api/kanban/column", { method: "POST", body: JSON.stringify({ name }) }); await load(); }
    catch (e) { toast(e.message); }
  }
  // 새 카드: 누르자마자 세부 창 (제목·속성값·내용). 제목을 쓰고 닫으면 그때 파일이 만들어진다
  const presetKeys = () => (board?.propKeys || []).filter((k) => ["select", "multi"].includes(typeOf(k)));
  const defaultFolder = () => (opts.groupBy === "folder" ? document.querySelector(".kb-col:not(.collapsed)")?.dataset.key : null) ?? board.columns[0]?.key ?? "";
  function openNew(folder, preset = {}) {
    if (!board) return;
    const pre = { ...preset };
    if (opts.groupBy !== "folder" && folder !== undefined && folder !== null && !board.columns.some((c) => c.key === folder)) {
      // 속성으로 묶은 보드의 열: 그 열의 값을 미리 넣는다
      const p = opts.groupBy.slice(5);
      if (folder !== "\u0000" && !(p in pre)) pre[p] = typeOf(p) === "multi" ? [folder] : coerce(typeOf(p), folder);
      folder = null;
    }
    const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    fillCard({ id: null, isNew: true, folder: folder ?? defaultFolder(), title: "", body: "", content: "", props: pre, tags: [], created: now, modified: now });
  }
  // 도구 막대 '카드 추가 ▾' ( ] 키): 선택지마다 번호. 숫자를 누르면 바로 그 값으로 추가
  let numBuf = "", numT = null;
  function openNewPop() {
    const pop = $("#kb-new-pop");
    pop.innerHTML = "";
    const items = [];
    const head = el("div", "kb-pop-title kb-new-pop-head"); head.append(el("span", null, "속성값을 정해서 추가"), el("span", "kb-muted", "숫자 키로 바로"));
    pop.append(head);
    const keys = presetKeys();
    if (!keys.length) pop.append(el("p", "hint", "선택·다중 선택 속성이 생기면, 여기서 선택지를 골라 바로 카드를 만들 수 있어요"));
    for (const k of keys) {
      pop.append(el("div", "kb-pop-sub", k));
      const row = el("div", "kb-chips");
      for (const o of optionsOf(k)) {
        const go = () => { pop.hidden = true; numBuf = ""; openNew(null, { [k]: typeOf(k) === "multi" ? [o] : o }); };
        items.push(go);
        const b = el("button", "kb-preset-opt"); b.type = "button"; b.title = `${k}: ${o} 카드 추가 (${items.length})`;
        b.append(el("span", "kb-num", String(items.length)), optChip(k, o));
        b.onclick = go;
        row.append(b);
      }
      if (!optionsOf(k).length) row.append(el("span", "hint", "선택지가 아직 없어요"));
      pop.append(row);
    }
    pop._items = items; numBuf = "";
    placePop(pop, $("#kb-new-more"));
  }
  function pickNum(d) {
    const items = $("#kb-new-pop")._items || [];
    if (!items.length) return;
    numBuf += d; clearTimeout(numT);
    const go = () => { const f = items[Number(numBuf) - 1]; numBuf = ""; f?.(); };
    // 더 이어 칠 수 있는 번호면 잠깐 기다린다 (예: 1 → 12)
    if (Number(numBuf) * 10 > items.length || numBuf.length >= String(items.length).length) go(); else numT = setTimeout(go, 600);
  }
  $("#kb-new-more").onclick = (e) => {
    e.stopPropagation();
    const pop = $("#kb-new-pop");
    if (!pop.hidden) { pop.hidden = true; return; }
    openNewPop();
  };

  // ---------- 도구 막대 ----------
  function renderToolbar() {
    const n = activeFilterCount();
    $("#kb-filter-btn").classList.toggle("on", n > 0);
    $("#kb-filter-btn .badge").textContent = n ? String(n) : "";
    const gs = $("#kb-group"); gs.innerHTML = "";
    gs.append(new Option("폴더별", "folder"));
    for (const k of board?.propKeys || []) gs.append(new Option(`${k}별`, `prop:${k}`));
    gs.value = opts.groupBy;
    const sb = $("#kb-sort-btn"), first = opts.sorts[0];
    sb.classList.toggle("on", !isManual());
    sb.querySelector(".lbl").textContent = isManual() ? "직접 정렬" : `${sortLabel(first.key)} ${first.dir === "desc" ? "↓" : "↑"}`;
    sb.querySelector(".badge").textContent = opts.sorts.length > 1 ? `+${opts.sorts.length - 1}` : "";
    if ($("#kb-q") !== document.activeElement) $("#kb-q").value = opts.filter.q;
  }
  $("#kb-q").addEventListener("input", (e) => { opts.filter.q = e.target.value; save(); render(); });
  $("#kb-group").onchange = (e) => { opts.groupBy = e.target.value; opts.colOrder = []; save(); render(); };
  // 정렬 창: 여러 기준을 우선순위대로 (끌어서 순서 바꾸기)
  $("#kb-sort-btn").onclick = (e) => { e.stopPropagation(); const pop = $("#kb-sort-pop"); if (!pop.hidden) { pop.hidden = true; return; } renderSortPop(); placePop(pop, $("#kb-sort-btn")); };
  function renderSortPop() {
    const pop = $("#kb-sort-pop"); pop.innerHTML = "";
    pop.append(el("div", "kb-pop-title", "정렬"));
    pop.append(el("p", "hint", isManual() ? "지금은 직접 정렬이에요. 카드를 끌어서 순서를 정해요" : "위에 있는 기준부터 먼저 따져요. ⠿ 을 끌어서 우선순위를 바꿔요"));
    const changed = () => { save(); render(); renderSortPop(); };
    const list = el("div", "kb-sort-list");
    let dragI = null;
    opts.sorts.forEach((r, i) => {
      const row = el("div", "kb-sort-row"); row.dataset.i = i;
      const grip = el("span", "grip", "⠿"); grip.title = "끌어서 우선순위 바꾸기"; grip.setAttribute("aria-hidden", "true");
      row.draggable = true;
      row.ondragstart = (ev) => { dragI = i; row.classList.add("dragging"); ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", String(i)); };
      row.ondragend = () => row.classList.remove("dragging");
      row.ondragover = (ev) => { if (dragI === null) return; ev.preventDefault(); row.classList.add("over"); };
      row.ondragleave = () => row.classList.remove("over");
      row.ondrop = (ev) => { ev.preventDefault(); if (dragI === null || dragI === i) return; const [m] = opts.sorts.splice(dragI, 1); opts.sorts.splice(i, 0, m); dragI = null; changed(); };
      const n = el("span", "n", String(i + 1));
      const sel = document.createElement("select"); sel.setAttribute("aria-label", `${i + 1}번째 정렬 기준`);
      for (const [v, t] of SORT_FIELDS()) sel.append(new Option(t, v));
      sel.value = r.key; sel.onchange = () => { r.key = sel.value; changed(); };
      const [asc, desc] = dirNames(r.key);
      const seg = el("div", "seg kb-seg kb-sort-dir");
      for (const [v, t] of [["asc", asc], ["desc", desc]]) {
        const b = el("button", null, t); b.type = "button"; b.setAttribute("aria-checked", String(r.dir === v));
        b.onclick = () => { r.dir = v; changed(); };
        seg.append(b);
      }
      const up = el("button", "icon-btn tiny kb-sort-up", "↑"); up.type = "button"; up.title = "우선순위 올리기"; up.setAttribute("aria-label", "우선순위 올리기"); up.disabled = i === 0;
      up.onclick = () => { [opts.sorts[i - 1], opts.sorts[i]] = [opts.sorts[i], opts.sorts[i - 1]]; changed(); };
      const x = el("button", "icon-btn tiny"); x.type = "button"; x.innerHTML = svg("i-x"); x.setAttribute("aria-label", "이 정렬 지우기");
      x.onclick = () => { opts.sorts.splice(i, 1); changed(); };
      row.append(grip, n, sel, seg, up, x); list.append(row);
    });
    pop.append(list);
    const foot = el("div", "kb-sort-foot");
    const add = el("button", "text-btn small-link", "+ 정렬 기준 추가"); add.type = "button";
    add.onclick = () => {
      const used = opts.sorts.map((r) => r.key);
      const key = (SORT_FIELDS().find(([k]) => !used.includes(k)) || SORT_FIELDS()[0])[0];
      opts.sorts.push({ key, dir: ["ctime", "mtime"].includes(key) ? "desc" : "asc" }); changed();
    };
    foot.append(add);
    if (!isManual()) {
      const clr = el("button", "text-btn small-link", "직접 정렬로"); clr.type = "button"; clr.title = "정렬을 모두 지우고 끌어 놓은 순서로";
      clr.onclick = () => { opts.sorts = []; changed(); };
      foot.append(clr);
    }
    pop.append(foot);
  }
  $("#kb-trash").onclick = () => openTrash("kanban");
  $("#kb-new").onclick = () => openNew(null);

  // 필터 창
  $("#kb-filter-btn").onclick = (e) => {
    e.stopPropagation();
    const pop = $("#kb-filter-pop"); pop.innerHTML = "";
    pop.append(el("div", "kb-pop-title", "필터"));
    for (const k of board.propKeys) {
      const t = typeOf(k), rank = t === "select" || t === "multi" ? optionsOf(k) : null;
      const at = (x) => { const i = rank ? rank.indexOf(x) : -1; return i < 0 ? 1e6 : i; };
      const vals = t === "checkbox" ? ["true", "false"]
        : [...new Set(board.cards.flatMap((c) => { const v = valsOf(c, k); return v.length ? v : [""]; }))]
          .sort((a, b) => (a === "") - (b === "") || at(a) - at(b) || a.localeCompare(b, "ko", { numeric: true }));
      pop.append(el("div", "kb-pop-sub", k));
      const row = el("div", "kb-chips");
      for (const v of vals) {
        const on = (opts.filter.props[k] || []).includes(v);
        const b = el("button", "kb-chip" + (on ? " on" : ""), valLabel(k, v)); b.type = "button";
        b.onclick = () => {
          const cur = new Set(opts.filter.props[k] || []); on ? cur.delete(v) : cur.add(v);
          opts.filter.props[k] = [...cur]; save(); render(); $("#kb-filter-btn").click();
        };
        row.append(b);
      }
      pop.append(row);
    }
    const tags = [...new Set(board.cards.flatMap((c) => c.tags))].sort();
    if (tags.length) {
      pop.append(el("div", "kb-pop-sub", "태그"));
      const row = el("div", "kb-chips");
      for (const t of tags) {
        const on = opts.filter.tags.includes(t);
        const b = el("button", "kb-chip" + (on ? " on" : ""), "#" + t); b.type = "button";
        b.onclick = () => { opts.filter.tags = on ? opts.filter.tags.filter((x) => x !== t) : [...opts.filter.tags, t]; save(); render(); $("#kb-filter-btn").click(); };
        row.append(b);
      }
      pop.append(row);
    }
    pop.append(el("div", "kb-pop-sub", "수정한 날"));
    const seg = el("div", "seg kb-seg");
    for (const [v, t] of [["any", "전체"], ["7d", "7일 안"], ["30d", "30일 안"], ["old", "30일 넘음"]]) {
      const b = el("button", null, t); b.type = "button"; b.setAttribute("aria-checked", String(opts.filter.date === v));
      b.onclick = () => { opts.filter.date = v; save(); render(); $("#kb-filter-btn").click(); };
      seg.append(b);
    }
    pop.append(seg);
    const he = el("label", "row-toggle"); he.innerHTML = '<span>빈 열 숨기기</span><input type="checkbox" class="switch">';
    he.querySelector("input").checked = opts.filter.hideEmpty;
    he.querySelector("input").onchange = (ev) => { opts.filter.hideEmpty = ev.target.checked; save(); render(); };
    pop.append(he);
    const reset = el("button", "btn ghost small", "필터 모두 지우기"); reset.type = "button";
    reset.onclick = () => { opts.filter = { ...KB_DEFAULTS.filter, q: opts.filter.q }; save(); render(); pop.hidden = true; };
    pop.append(reset);
    placePop(pop, $("#kb-filter-btn"));
  };

  // 보기 옵션 창
  $("#kb-opt-btn").onclick = (e) => {
    e.stopPropagation();
    const pop = $("#kb-opt-pop"); pop.innerHTML = "";
    pop.append(el("div", "kb-pop-title", "보기 옵션"));
    const segRow = (label, key, items) => {
      pop.append(el("div", "kb-pop-sub", label));
      const seg = el("div", "seg kb-seg");
      for (const [v, t] of items) {
        const b = el("button", null, t); b.type = "button"; b.setAttribute("aria-checked", String(opts[key] === v));
        b.onclick = () => { opts[key] = v; save(); render(); $("#kb-opt-btn").click(); };
        seg.append(b);
      }
      pop.append(seg);
    };
    const range = (label, key, min, max, step, unit) => {
      const r = el("label", "kb-pop-row"); r.append(el("span", null, label));
      const v = el("span", "kb-range-val", `${opts[key]}${unit}`);
      const i = document.createElement("input"); i.type = "range"; i.min = min; i.max = max; i.step = step; i.value = opts[key];
      i.oninput = () => { opts[key] = Number(i.value); v.textContent = `${i.value}${unit}`; save(); render(); };
      r.append(i, v); pop.append(r);
    };
    const toggle = (label, key) => {
      const t = el("label", "row-toggle"); t.innerHTML = `<span>${label}</span><input type="checkbox" class="switch">`;
      t.querySelector("input").checked = !!opts[key];
      t.querySelector("input").onchange = (ev) => { opts[key] = ev.target.checked; save(); render(); };
      pop.append(t);
    };
    segRow("카드 크기", "size", [["s", "작게"], ["m", "보통"], ["l", "크게"]]);
    range("미리보기 줄 수", "previewLines", 0, 10, 1, "줄");
    range("열 너비", "colWidth", 220, 440, 10, "px");
    pop.append(el("div", "kb-pop-sub", "카드에 보일 속성"));
    const pr = el("div", "kb-chips");
    for (const k of board.propKeys) {
      const shown = (opts.showProps ?? board.propKeys).includes(k);
      const b = el("button", "kb-chip" + (shown ? " on" : ""), k); b.type = "button";
      b.onclick = () => {
        const cur = new Set(opts.showProps ?? board.propKeys); shown ? cur.delete(k) : cur.add(k);
        opts.showProps = [...cur]; save(); render(); $("#kb-opt-btn").click();
      };
      pr.append(b);
    }
    pop.append(pr);
    if (board.propKeys.length) {
      pop.append(el("div", "kb-pop-sub", "속성 종류 · ⠿ 를 끌어 순서 바꾸기"));
      let dragK = null;
      for (const k of board.propKeys) {
        const r = el("label", "kb-pop-row kb-type-row"); r.draggable = true;
        r.ondragstart = (e) => { dragK = k; r.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", k); };
        r.ondragend = () => { r.classList.remove("dragging"); dragK = null; };
        r.ondragover = (e) => { if (dragK === null) return; e.preventDefault(); r.classList.add("over"); };
        r.ondragleave = () => r.classList.remove("over");
        r.ondrop = async (e) => {
          e.preventDefault(); r.classList.remove("over"); if (dragK === null || dragK === k) return;
          const keys = board.propKeys.filter((x) => x !== dragK);
          keys.splice(keys.indexOf(k) + (board.propKeys.indexOf(dragK) < board.propKeys.indexOf(k) ? 1 : 0), 0, dragK);
          await savePropOrder(keys); $("#kb-opt-btn").click();
        };
        const grip = el("span", "grip", "⠿"); grip.title = "끌어서 순서 바꾸기";
        r.append(grip, el("span", null, k));
        const s2 = document.createElement("select"); s2.className = "kb-type-select"; s2.setAttribute("aria-label", `${k} 속성 종류`);
        for (const [v, t, g] of TYPES) s2.append(new Option(`${g}  ${t}`, v));
        s2.value = typeOf(k);
        s2.onchange = async () => { try { await setType(k, s2.value); render(); } catch (err) { toast(err.message); } };
        r.append(s2); pop.append(r);
      }
    }
    toggle("태그 보이기", "showTags");
    toggle("체크리스트 진행률 보이기", "showTasks");
    segRow("날짜", "showDate", [["mtime", "수정한 날"], ["ctime", "만든 날"], ["none", "숨김"]]);
    toggle("폴더 이름 앞 번호·기호 숨기기", "stripPrefix");
    toggle("완료 열 카드 흐리게", "dimDone");
    if (opts.hiddenCols.length) {
      pop.append(el("div", "kb-pop-sub", "숨긴 열"));
      const hr = el("div", "kb-chips");
      for (const k of opts.hiddenCols) {
        const b = el("button", "kb-chip", `${colLabel(k)} 보이기`); b.type = "button";
        b.onclick = () => { opts.hiddenCols = opts.hiddenCols.filter((x) => x !== k); save(); render(); $("#kb-opt-btn").click(); };
        hr.append(b);
      }
      pop.append(hr);
    }
    pop.append(el("div", "kb-pop-sub", "보드 폴더"));
    const rootRow = el("div", "kb-root-row");
    const ri = document.createElement("input"); ri.value = board.root; ri.setAttribute("aria-label", "보드 폴더 경로");
    const rb = el("button", "btn ghost small", "적용"); rb.type = "button";
    rb.onclick = async () => {
      try { await api("/api/kanban/root", { method: "PUT", body: JSON.stringify({ root: ri.value }) }); opts.colOrder = []; save(); board = null; await load(); pop.hidden = true; }
      catch (err) { toast(err.message); }
    };
    rootRow.append(ri, rb); pop.append(rootRow);
    pop.append(el("p", "hint", "이 폴더 바로 아래 폴더들이 열이 됩니다"));
    pop.append(el("div", "kb-pop-sub", "옵시디언 보관함 ([[링크]] 검색 범위)"));
    const vRow = el("div", "kb-root-row");
    const vi = document.createElement("input"); vi.placeholder = "비우면 자동 (.obsidian 이 있는 폴더)"; vi.setAttribute("aria-label", "보관함 폴더 경로");
    loadPages().then((v) => { vi.value = v.vault || ""; });
    const vb = el("button", "btn ghost small", "적용"); vb.type = "button";
    vb.onclick = async () => {
      try { const r = await api("/api/kanban/vault", { method: "PUT", body: JSON.stringify({ vault: vi.value }) }); vi.value = r.vault; await loadPages(); toast(`보관함: 메모 ${vault.pages.length}개`); }
      catch (err) { toast(err.message); }
    };
    vRow.append(vi, vb); pop.append(vRow);
    const reset = el("button", "btn ghost small", "보기 옵션 처음대로"); reset.type = "button";
    reset.onclick = () => {
      opts = { ...KB_DEFAULTS, views: opts.views, filter: opts.filter, sorts: opts.sorts, groupBy: opts.groupBy };
      save(); render(); pop.hidden = true;
    };
    pop.append(reset);
    placePop(pop, $("#kb-opt-btn"));
  };

  // 저장한 보기 (노션의 보기 탭처럼: 필터·정렬·그룹 기준을 이름 붙여 저장)
  function renderViews() {
    const box = $("#kb-views"); box.innerHTML = "";
    const tab = (name, idx) => {
      const b = el("button", "kb-view" + (opts.activeView === idx ? " on" : ""), name); b.type = "button";
      b.onclick = () => {
        opts.activeView = idx;
        if (idx === null) { opts.filter = { ...KB_DEFAULTS.filter }; opts.sorts = []; opts.groupBy = "folder"; }
        else { const v = opts.views[idx]; opts.filter = structuredClone(v.filter); opts.sorts = sortsFrom(v); opts.groupBy = v.groupBy; }
        save(); render();
      };
      if (idx !== null) {
        const x = el("span", "x"); x.innerHTML = svg("i-x"); x.title = "이 보기 지우기";
        x.onclick = (e) => {
          e.stopPropagation();
          if (!confirm(`'${name}' 보기를 지울까요?`)) return;
          opts.views.splice(idx, 1); if (opts.activeView === idx) opts.activeView = null; save(); render();
        };
        b.append(x);
      }
      box.append(b);
    };
    tab("전체", null);
    opts.views.forEach((v, i) => tab(v.name, i));
    const add = el("button", "kb-view add"); add.type = "button"; add.innerHTML = `${svg("i-plus")}보기 저장`;
    add.title = "지금 필터·정렬·그룹 기준을 보기로 저장";
    add.onclick = () => {
      const name = prompt("보기 이름 (예: 진행중만, 업무구분별)");
      if (!name?.trim()) return;
      opts.views.push({ name: name.trim(), filter: structuredClone(opts.filter), sorts: structuredClone(opts.sorts), groupBy: opts.groupBy });
      opts.activeView = opts.views.length - 1; save(); render();
    };
    box.append(add);
  }

  // 작은 창 위치
  function placePop(pop, anchor, alignLeft = false) {
    for (const p of document.querySelectorAll(".kb-pop")) if (p !== pop) p.hidden = true;
    pop.hidden = false;
    const r = anchor.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.top = `${r.bottom + 6 + h > innerHeight - 12 ? Math.max(12, r.top - h - 6) : r.bottom + 6}px`;
    pop.style.left = `${Math.max(12, Math.min(alignLeft ? r.left : r.right - w, innerWidth - w - 12))}px`;
  }
  document.addEventListener("click", (e) => {
    if (!e.composedPath().some((n) => n.classList?.contains("kb-pop"))) for (const p of document.querySelectorAll(".kb-pop")) p.hidden = true;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") for (const p of document.querySelectorAll(".kb-pop")) p.hidden = true;
    if (document.body.dataset.view !== "kanban" || document.querySelector("dialog[open]")) return;
    if (e.target.closest("input, textarea, select")) return;
    if (e.key === "/") { e.preventDefault(); $("#kb-q").focus(); }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === "z" || e.key === "Z")) { e.preventDefault(); undoLast(); }
    if (e.key === "n" || e.key === "N") { e.preventDefault(); $("#kb-new").click(); }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "]" || e.code === "BracketRight")) {
      e.preventDefault(); const pop = $("#kb-new-pop"); if (pop.hidden) openNewPop(); else pop.hidden = true;
    }
    if (!$("#kb-new-pop").hidden && /^[0-9]$/.test(e.key) && !e.ctrlKey && !e.altKey) { e.preventDefault(); pickNum(e.key); }
  });

  // ---------- 카드 상세 ----------
  const kf = $("#kb-form");
  let cur = null, curOrig = null, propRows = [];
  async function openCard(id) {
    let c;
    try { c = await api(`/api/kanban/card?id=${encodeURIComponent(id)}`); } catch (e) { toast(e.message); return; }
    fillCard(c);
  }
  function fillCard(c) {
    cur = c;
    $("#kb-dlg").classList.toggle("is-new", !!c.isNew);
    kf.title.value = c.title;
    const fs = kf.folder; fs.innerHTML = "";
    if (c.folder === null) {   // 보드 밖(보관함) 메모
      fs.append(new Option(c.vaultPath || "보관함", "")); fs.disabled = true;
    } else {
      fs.disabled = false;
      for (const col of board.columns) fs.append(new Option(colLabel(col.key) + (opts.stripPrefix && col.key ? `  (${col.key})` : ""), col.key));
      fs.value = c.folder;
    }
    loadPages();
    propRows = Object.entries(c.props).filter(([k]) => !SYS_KEYS.includes(k)).map(([k, v]) => ({ k, val: v, orig: true }));
    for (const k of board.propKeys) if (!propRows.some((r) => r.k === k)) propRows.push({ k, val: "", orig: false });
    const at = (k) => { const i = board.propKeys.indexOf(k); return i < 0 ? 1e6 : i; };
    propRows.sort((a, b) => at(a.k) - at(b.k));
    renderPropRows();
    $("#kb-meta").textContent = c.isNew ? "새 카드 · 제목을 쓰고 닫으면 만들어져요"
      : `생성일 ${c.created.replace("T", " ").slice(0, 16)} · 수정일 ${c.modified.replace("T", " ").slice(0, 16)}`
        + (c.tags.length ? ` · ${c.tags.map((t) => "#" + t).join(" ")}` : "");
    $("#kb-open-obs").hidden = !!c.isNew;
    const abs = c.isNew ? "" : c.id.startsWith("@vault/")
      ? (vault.vault || board.root).replace(/[\\/]+$/, "") + "\\" + c.id.slice(7).replaceAll("/", "\\")
      : (board.root.replace(/[\\/]+$/, "") + "\\" + c.id.replaceAll("/", "\\"));
    $("#kb-open-obs").href = `obsidian://open?path=${encodeURIComponent(abs)}`;
    $("#kb-err").textContent = "";
    $("#kb-dlg").showModal();
    setBody(c.body);
    curOrig = snapshot();
    setTimeout(() => (c.isNew ? kf.title.focus() : mde ? mde.codemirror.focus() : kf.body.focus()), 30);
  }
  let propDrag = null;
  async function savePropOrder(keys) {
    const all = [...keys.filter((k) => board.propKeys.includes(k)), ...board.propKeys.filter((k) => !keys.includes(k))];
    board.propKeys = all; render();
    try { await api("/api/kanban/proporder", { method: "PUT", body: JSON.stringify({ keys: all }) }); } catch (e) { toast(e.message); }
  }
  const known = (k) => !!k && (board.propKeys.includes(k) || !!board.schema?.[k]);
  const rowType = (r) => { const k = r.k.trim(); return r.type || (known(k) ? typeOf(k) : "text"); };
  function renderPropRows() {
    const box = $("#kb-props"); box.innerHTML = "";
    propRows.forEach((r, i) => {
      if (r.deleted) return;
      const t = rowType(r), row = el("div", "kb-prop-row"); row.dataset.type = t;
      // ⠿ 를 잡고 끌면 속성 순서가 바뀐다 (보드 전체에 적용)
      const grip = el("span", "kb-prop-grip", "⠿"); grip.title = "끌어서 순서 바꾸기"; grip.setAttribute("aria-hidden", "true");
      grip.onmousedown = () => { row.draggable = true; };
      row.ondragstart = (e) => { propDrag = i; row.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", r.k); };
      row.ondragend = () => { row.draggable = false; row.classList.remove("dragging"); propDrag = null; box.querySelectorAll(".over").forEach((x) => x.classList.remove("over")); };
      row.ondragover = (e) => { if (propDrag === null) return; e.preventDefault(); row.classList.add("over"); };
      row.ondragleave = () => row.classList.remove("over");
      row.ondrop = (e) => {
        e.preventDefault(); if (propDrag === null || propDrag === i) return;
        const [m] = propRows.splice(propDrag, 1); propRows.splice(propRows.indexOf(r) + (propDrag < i ? 1 : 0), 0, m);
        propDrag = null; renderPropRows();
        savePropOrder(propRows.filter((x) => !x.deleted && x.k.trim()).map((x) => x.k.trim()));
      };
      row.append(grip);
      const set = (v) => { r.val = v; r.dirty = true; };
      // 종류 단추 (노션의 속성 아이콘처럼 눌러서 바꾸기)
      const tb = el("button", "kb-type-btn", typeInfo(t)[2]); tb.type = "button";
      tb.title = `${typeInfo(t)[1]} · 눌러서 종류 바꾸기`; tb.setAttribute("aria-label", `${r.k || "새 속성"} 종류: ${typeInfo(t)[1]}`);
      tb.onclick = (e) => { e.stopPropagation(); openTypeMenu(tb, r); };
      const k = document.createElement("input"); k.value = r.k; k.className = "k"; k.setAttribute("aria-label", "속성 이름"); k.readOnly = r.orig;
      k.oninput = () => { r.k = k.value; };
      k.onchange = () => { if (!r.type && known(r.k.trim())) renderPropRows(); };
      let v;
      if (t === "checkbox") {
        v = el("label", "v kb-check-v");
        const cb = document.createElement("input"); cb.type = "checkbox"; cb.className = "lp-check"; cb.checked = truthy(r.val);
        const lbl = el("span", null, cb.checked ? "체크됨" : "체크 안 됨");
        cb.onchange = () => { set(cb.checked); lbl.textContent = cb.checked ? "체크됨" : "체크 안 됨"; };
        v.append(cb, lbl);
      } else if (t === "select" || t === "multi") {
        v = el("div", "v kb-opt-v"); v.tabIndex = 0; v.setAttribute("role", "button");
        const draw = () => {
          v.innerHTML = ""; const cur = listOf(r.val);
          if (t === "select" && cur.length > 1) cur.length = 1;
          if (!cur.length) { v.append(el("span", "ph", "비어 있음")); return; }
          for (const x of cur) {
            const ch = optChip(r.k.trim(), x);
            if (t === "multi") {
              const del = el("button", "kb-opt-x"); del.type = "button"; del.innerHTML = svg("i-x");
              del.title = `'${x}' 빼기`; del.setAttribute("aria-label", `'${x}' 빼기`);
              del.onclick = (e) => { e.stopPropagation(); set(listOf(r.val).filter((y) => y !== x)); draw(); const p = $("#kb-dlg-pop"); if (p && !p.hidden) p._redraw?.(); };
              ch.append(del);
            }
            v.append(ch);
          }
        };
        const open = (e) => { e.stopPropagation(); openOptMenu(v, r, t, (val) => { set(val); draw(); }); };
        draw(); v.onclick = open;
        v.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(e); } };
      } else {
        v = document.createElement("input"); v.className = "v";
        if (t === "number") { v.type = "text"; v.inputMode = "decimal"; v.value = propStr(r.val); v.placeholder = "숫자"; }
        else if (t === "date") {
          v.type = "date"; const m = String(r.val ?? "").match(/^\d{4}-\d{2}-\d{2}/); v.value = m ? m[0] : "";
          if (!m && !empty(r.val)) { v.type = "text"; v.value = propStr(r.val); }
        }
        else if (t === "url") { v.type = "url"; v.value = propStr(r.val); v.placeholder = "https://"; }
        else {
          v.value = propStr(r.val); v.placeholder = "비어 있음";
          const vals = [...new Set(board.cards.map((c) => propStr(c.props[r.k])).filter(Boolean))];
          if (vals.length) { const dl = document.createElement("datalist"); dl.id = `kb-dl-${i}`; for (const x of vals) dl.append(new Option(x)); row.append(dl); v.setAttribute("list", dl.id); }
        }
        v.oninput = () => set(v.value);
      }
      v.setAttribute("aria-label", `${r.k || "속성"} 값`);
      const x = el("button", "icon-btn tiny"); x.type = "button"; x.innerHTML = svg("i-x"); x.setAttribute("aria-label", "속성 지우기");
      x.onclick = () => { r.deleted = true; renderPropRows(); };
      row.append(tb, k, v);
      if (t === "url" && /^https?:\/\//i.test(propStr(r.val))) {
        const go = el("a", "icon-btn tiny kb-url-go", "↗"); go.href = propStr(r.val); go.target = "_blank"; go.rel = "noopener"; go.title = "링크 열기";
        row.append(go);
      }
      row.append(x); box.append(row);
    });
  }
  $("#kb-add-prop").onclick = () => { propRows.push({ k: "", val: "", orig: false }); renderPropRows(); $("#kb-props").lastChild?.querySelector(".k").focus(); };

  // 편집 창 안의 작은 메뉴 (모달 위에 보이려면 창 안에 붙인다)
  function dlgPop() {
    let p = $("#kb-dlg-pop");
    if (!p) { p = el("div", "kb-pop kb-dlg-pop"); p.id = "kb-dlg-pop"; p.hidden = true; $("#kb-dlg").append(p); }
    p.innerHTML = ""; return p;
  }
  $("#kb-dlg").addEventListener("click", (e) => { if (!e.composedPath().some((n) => n.id === "kb-dlg-pop")) { const p = $("#kb-dlg-pop"); if (p) p.hidden = true; } });
  function openTypeMenu(anchor, r) {
    const pop = dlgPop(), cur = rowType(r);
    pop.append(el("div", "kb-pop-sub", "속성 종류"));
    for (const [v, t, g] of TYPES) {
      const b = el("button", "kb-pop-item kb-type-item" + (v === cur ? " on" : "")); b.type = "button";
      b.append(el("span", "g", g), el("span", null, t));
      b.onclick = async () => {
        pop.hidden = true;
        const key = r.k.trim();
        if (key && known(key)) { try { await setType(key, v); render(); } catch (err) { toast(err.message); } delete r.type; }
        else r.type = v;
        renderPropRows();
      };
      pop.append(b);
    }
    pop.append(el("p", "hint", "파일에 적힌 값은 그대로예요. 보이는 모양과 고르는 방식만 바뀌어요"));
    placePop(pop, anchor, true);
  }
  // 선택지 지우기: 목록에서 빼고, 그 값을 쓰던 카드에서도 뺀다 (노션처럼)
  async function deleteOption(k, t, name, r) {
    const users = board.cards.filter((c) => listOf(c.props[k]).includes(name) && c.id !== cur?.id);
    if (!confirm(`'${name}' 선택지를 지울까요?` + (users.length ? `\n이 값을 쓰는 카드 ${users.length}개에서도 빠져요 (카드마다 백업이 남아요)` : ""))) return false;
    const strip = (v) => (t === "multi" ? listOf(v).filter((x) => x !== name) : "");
    let fail = 0;
    for (const c of users) {
      try { await api(`/api/kanban/card?id=${encodeURIComponent(c.id)}`, { method: "PATCH", body: JSON.stringify({ props: { [k]: strip(c.props[k]) } }) }); c.props[k] = strip(c.props[k]); }
      catch { fail++; }
    }
    if (r && listOf(r.val).includes(name)) { r.val = strip(r.val); r.dirty = true; }   // 편집 중인 카드는 닫을 때 저장
    const mine = board.cards.find((c) => c.id === cur?.id); if (mine && listOf(mine.props[k]).includes(name)) mine.props[k] = strip(mine.props[k]);
    const sch = board.schema?.[k] || {}, colors = { ...(sch.colors || {}) }; delete colors[name];
    try { await setType(k, t, (sch.options || []).filter((x) => x !== name), colors); } catch (err) { toast(err.message); return false; }
    toast(fail ? `'${name}' 지웠어요 · 카드 ${fail}개는 고치지 못했어요` : `'${name}' 선택지를 지웠어요`);
    return true;
  }
  // 선택 · 다중 선택: 고르기 + 새 선택지 만들기
  function openOptMenu(anchor, r, t, onPick) {
    const pop = dlgPop(), key = r.k.trim();
    const q = document.createElement("input"); q.className = "kb-opt-q"; q.placeholder = "찾거나 새로 만들기"; q.setAttribute("aria-label", "선택지 찾기");
    const list = el("div", "kb-opt-list");
    pop.append(q, list);
    const all = () => { const o = known(key) ? optionsOf(key) : []; for (const x of listOf(r.val)) if (!o.includes(x)) o.push(x); return o; };
    const pick = (name) => {
      let cur = listOf(r.val);
      if (t === "select") cur = cur[0] === name ? [] : [name];
      else cur = cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name];
      onPick(t === "select" ? cur[0] ?? "" : cur);
      if (t === "select") pop.hidden = true; else draw();
    };
    let hi = 0;
    let colorFor = null;   // 색 고르는 중인 선택지
    const draw = () => {
      list.innerHTML = "";
      const s = q.value.trim(), cur = listOf(r.val), sl = s.toLowerCase();
      const names = all();
      // 정확히 같은 이름 → 맨 위. 같은 이름이 없으면 '만들기'가 맨 위 (Enter 로 바로 만든다)
      const exact = names.find((x) => x === s) ?? names.find((x) => x.toLowerCase() === sl);
      const items = names.filter((x) => x.toLowerCase().includes(sl))
        .sort((a, b) => (b === exact) - (a === exact) || cur.includes(b) - cur.includes(a));
      const rows = items.map((x) => ({ name: x, make: false }));
      if (s && exact === undefined) rows.unshift({ name: s, make: true });
      hi = Math.min(hi, Math.max(rows.length - 1, 0));
      rows.forEach((it, i) => {
        const line = el("div", "kb-opt-line");
        const b = el("button", "kb-pop-item kb-opt-item" + (i === hi ? " hi" : "")); b.type = "button";
        if (it.make) b.append(el("span", "mk", "만들기"), optChip(key, it.name));
        else b.append(el("span", "ck", cur.includes(it.name) ? "✓" : ""), optChip(key, it.name));
        b.onclick = () => choose(it);
        line.append(b);
        if (!it.make && key) {
          const del = el("button", "icon-btn tiny kb-opt-del"); del.type = "button"; del.innerHTML = svg("i-x");
          del.title = "선택지 지우기"; del.setAttribute("aria-label", `'${it.name}' 선택지 지우기`);
          del.onclick = async (e) => {
            e.stopPropagation();
            if (await deleteOption(key, t, it.name, r)) { colorFor = null; draw(); renderPropRows(); render(); }
          };
          line.append(del);
          const cb = el("button", "icon-btn tiny kb-opt-color"); cb.type = "button"; cb.title = "색 바꾸기"; cb.setAttribute("aria-label", `'${it.name}' 색 바꾸기`);
          const dot = optChip(key, it.name); dot.textContent = ""; cb.append(dot);
          cb.onclick = (e) => { e.stopPropagation(); colorFor = colorFor === it.name ? null : it.name; draw(); };
          line.append(cb);
        }
        list.append(line);
        if (colorFor === it.name) {
          const sw = el("div", "kb-opt-swatches"), now = colorsOf(key).get(it.name);
          for (const [id, label] of OPT_COLORS) {
            const s2 = el("button", "kb-opt-sw" + (id === now ? " on" : "")); s2.type = "button"; s2.title = label; s2.setAttribute("aria-label", label);
            const c = OPT_COLORS.find((x) => x[0] === id); s2.style.setProperty("--h", c[2]); s2.style.setProperty("--c", c[3]);
            s2.onclick = async (e) => {
              e.stopPropagation();
              const colors = { ...(board.schema?.[key]?.colors || {}), [it.name]: id };
              try { await setType(key, t, optionsOf(key), colors); } catch (err) { toast(err.message); }
              colorFor = null; draw(); renderPropRows(); render();
            };
            sw.append(s2);
          }
          list.append(sw);
        }
      });
      if (!rows.length) list.append(el("p", "hint", "선택지가 없어요. 이름을 쓰고 Enter 로 만들어요"));
      list._rows = rows;
    };
    pop._redraw = draw;
    const choose = async (it) => {
      if (it.make && key) {
        // 새 선택지: 아직 안 쓴 색을 정해서 함께 저장 (나중에 다른 선택지가 생겨도 색이 안 바뀌게)
        const opts2 = [...optionsOf(key), it.name], colors = { ...(board.schema?.[key]?.colors || {}) };
        colorCache.delete(key);
        const used = new Set(Object.values(colors));
        for (const n of optionsOf(key)) used.add(colorsOf(key).get(n));
        colors[it.name] = (OPT_COLORS.find(([id]) => !used.has(id)) || OPT_COLORS[opts2.length % OPT_COLORS.length])[0];
        try { await setType(key, t, opts2, colors); } catch (err) { toast(err.message); }
      }
      q.value = ""; hi = 0; pick(it.name);
    };
    q.oninput = () => { hi = 0; draw(); };
    q.onkeydown = (e) => {
      const rows = list._rows || [];
      if (e.key === "ArrowDown") { e.preventDefault(); hi = Math.min(hi + 1, rows.length - 1); draw(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); hi = Math.max(hi - 1, 0); draw(); }
      else if (e.key === "Enter") { e.preventDefault(); if (rows[hi]) choose(rows[hi]); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); pop.hidden = true; anchor.focus(); }
    };
    pop._anchor = anchor;
    draw(); placePop(pop, anchor, true); q.focus();
  }
  const SYS_KEYS = ["생성일", "수정일"];
  const snapshot = () => JSON.stringify({ t: kf.title.value, f: kf.folder.value, b: bodyValue(), p: propRows.map((r) => [r.k, JSON.stringify(r.val ?? ""), !!r.deleted]) });

  // 본문: 마크다운 편집기 (EasyMDE). 열면 바로 편집, 미리보기는 도구 막대 버튼
  const ico = (path) => `<svg class="ic" viewBox="0 0 24 24">${path}</svg>`;
  let mde = null, suggest = null, savePromise = Promise.resolve();
  let vault = { vault: "", pages: [] };
  async function loadPages() { try { vault = await api("/api/kanban/pages"); } catch {} return vault; }
  function editor() {
    if (mde || typeof EasyMDE === "undefined") return mde;
    const toggleTask = (ed) => {
      const cm = ed.codemirror, from = cm.getCursor("from").line, to = cm.getCursor("to").line;
      cm.operation(() => {
        for (let l = from; l <= to; l++) {
          const t = cm.getLine(l);
          if (/^\s*[-*+]\s+\[( |x|X)\]\s?/.test(t)) cm.replaceRange(t.replace(/^(\s*)[-*+]\s+\[( |x|X)\]\s?/, "$1"), { line: l, ch: 0 }, { line: l, ch: t.length });
          else cm.replaceRange(t.replace(/^(\s*)(?:[-*+]\s+)?/, "$1- [ ] "), { line: l, ch: 0 }, { line: l, ch: t.length });
        }
      });
      cm.focus();
    };
    mde = new EasyMDE({
      element: kf.body, autoDownloadFontAwesome: false, spellChecker: false, status: false, forceSync: true,
      minHeight: "260px", placeholder: "마크다운으로 쓰세요. 체크리스트는 - [ ] 할 일", promptURLs: false,
      shortcuts: { toggleSideBySide: null, toggleFullScreen: null },
      previewRender: (text) => mdToHtml(text),
      toolbar: [
        { name: "heading", action: EasyMDE.toggleHeadingSmaller, title: "제목 (Ctrl+H)", icon: ico('<path d="M6 4v16M18 4v16M6 12h12"/>') },
        { name: "bold", action: EasyMDE.toggleBold, title: "굵게 (Ctrl+B)", icon: ico('<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z"/>') },
        { name: "italic", action: EasyMDE.toggleItalic, title: "기울임 (Ctrl+I)", icon: ico('<path d="M15 4h-5M14 20H9M14 4l-4 16"/>') },
        { name: "strike", action: EasyMDE.toggleStrikethrough, title: "취소선", icon: ico('<path d="M5 12h14M16 6.5A4 4 0 0 0 12 5c-2.5 0-4 1.3-4 3s1.5 2.5 4 3M8 17.5A4 4 0 0 0 12 19c2.5 0 4-1.3 4-3"/>') },
        "|",
        { name: "checklist", action: toggleTask, title: "체크리스트 (- [ ])", icon: ico('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8.5 12 2.5 2.5 4.5-5"/>') },
        { name: "unordered-list", action: EasyMDE.toggleUnorderedList, title: "글머리 목록", icon: ico('<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>') },
        { name: "ordered-list", action: EasyMDE.toggleOrderedList, title: "번호 목록", icon: ico('<path d="M10 6h10M10 12h10M10 18h10M4 5h1v4M4 9h2M4 15h2l-2 3h2"/>') },
        { name: "quote", action: EasyMDE.toggleBlockquote, title: "인용", icon: ico('<path d="M7 7h4v5H6V9a2 2 0 0 1 1-2zM15 7h4v5h-5V9a2 2 0 0 1 1-2zM6 12c0 2.5 1 4 3 5M14 12c0 2.5 1 4 3 5"/>') },
        { name: "code", action: EasyMDE.toggleCodeBlock, title: "코드", icon: ico('<path d="m8 8-4 4 4 4M16 8l4 4-4 4"/>') },
        { name: "link", action: EasyMDE.drawLink, title: "링크", icon: ico('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>') },
        { name: "hr", action: EasyMDE.drawHorizontalRule, title: "구분선", icon: ico('<path d="M4 12h16"/>') },
        "|",
        { name: "preview", action: EasyMDE.togglePreview, title: "미리보기 (Ctrl+P)", icon: ico('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'), noDisable: true },
      ],
    });
    // 실시간 미리보기: 커서 줄만 기호, 나머지는 그려서 보여 준다
    LiveMD.attach(mde.codemirror, { onLink: (t) => openByTitle(t) });
    // [[ 를 치면 제목 검색 목록 (창 안에 붙여야 모달 위에 보인다)
    suggest = LiveMD.wikiSuggest(mde.codemirror, () => vault.pages.filter((pg) => !cur || pg.id !== cur.id), $("#kb-dlg"));
    // 미리보기에서 체크리스트를 누르면 본문 글자도 바뀐다
    mde.codemirror.getWrapperElement().parentElement.addEventListener("click", (e) => {
      const box = e.target.closest(".editor-preview input[type=checkbox]");
      if (!box) return;
      const n = Number(box.dataset.line); if (Number.isNaN(n)) return;
      const lines = mde.value().split("\n");
      lines[n] = lines[n].replace(/\[( |x|X)\]/, box.checked ? "[x]" : "[ ]");
      mde.value(lines.join("\n"));
      if (!mde.isPreviewActive()) return;
      EasyMDE.togglePreview(mde); EasyMDE.togglePreview(mde);
    });
    return mde;
  }
  const bodyValue = () => (mde ? mde.value() : kf.body.value);
  function setBody(v) {
    const ed = editor();
    if (ed) {
      if (ed.isPreviewActive()) EasyMDE.togglePreview(ed);
      ed.value(v); ed.codemirror.clearHistory();
      setTimeout(() => { ed.codemirror.refresh(); }, 0);
    } else kf.body.value = v;
  }

  function esc(s) { return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]); }
  function inline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/__([^_]+)__/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>").replace(/~~([^~]+)~~/g, "<del>$1</del>").replace(/==([^=]+)==/g, "<mark>$1</mark>")
      .replace(/!\[\[([^\]]+)\]\]/g, '<span class="kb-muted">[첨부: $1]</span>')
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '<span class="kb-wiki">$2</span>').replace(/\[\[([^\]]+)\]\]/g, '<span class="kb-wiki">$1</span>')
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|\s)(https?:\/\/[^\s<]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>')
      .replace(/(^|\s)#([0-9A-Za-z가-힣_\-/]*[A-Za-z가-힣_\-/][0-9A-Za-z가-힣_\-/]*)/g, '$1<span class="kb-tag">#$2</span>');
  }
  function mdToHtml(md) {
    const lines = md.split("\n"), out = [];
    let list = null, code = false, codeBuf = [];
    const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
    lines.forEach((ln, i) => {
      if (/^```/.test(ln)) { if (code) { out.push(`<pre><code>${esc(codeBuf.join("\n"))}</code></pre>`); codeBuf = []; code = false; } else { close(); code = true; } return; }
      if (code) { codeBuf.push(ln); return; }
      let m;
      if ((m = ln.match(/^(#{1,6})\s+(.*)/))) { close(); out.push(`<h${Math.min(m[1].length + 2, 6)}>${inline(m[2])}</h${Math.min(m[1].length + 2, 6)}>`); return; }
      if ((m = ln.match(/^\s*[-*+]\s+\[( |x|X)\]\s*(.*)/))) {
        if (list !== "ul") { close(); out.push('<ul class="kb-tasklist">'); list = "ul"; }
        const on = m[1].trim() !== "";
        out.push(`<li class="${on ? "done" : ""}"><label><input type="checkbox" class="box" data-line="${i}" ${on ? "checked" : ""}><span>${inline(m[2])}</span></label></li>`); return;
      }
      if ((m = ln.match(/^\s*[-*+]\s+(.*)/))) { if (list !== "ul") { close(); out.push("<ul>"); list = "ul"; } out.push(`<li>${inline(m[1])}</li>`); return; }
      if ((m = ln.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== "ol") { close(); out.push("<ol>"); list = "ol"; } out.push(`<li>${inline(m[1])}</li>`); return; }
      close();
      if ((m = ln.match(/^>\s?(.*)/))) { out.push(`<blockquote>${inline(m[1])}</blockquote>`); return; }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(ln)) { out.push("<hr>"); return; }
      if (!ln.trim()) { out.push('<div class="kb-gap"></div>'); return; }
      out.push(`<p>${inline(ln)}</p>`);
    });
    close();
    if (code) out.push(`<pre><code>${esc(codeBuf.join("\n"))}</code></pre>`);
    return out.join("");
  }

  const kbDirty = () => cur && snapshot() !== curOrig;
  closableDialog($("#kb-dlg"));                      // Esc·바깥 클릭·X·닫기 → 그냥 닫고, 닫힐 때 저장
  $("#kb-dlg").addEventListener("keydown", (e) => {
    // Ctrl+/ : 마크다운 도움말 열고 닫기
    if ((e.ctrlKey || e.metaKey) && (e.key === "/" || e.code === "Slash")) { e.preventDefault(); e.stopPropagation(); toggleHelp(); return; }
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey) { tabMove(e); return; }
    if (e.key !== "Escape") return;
    e.preventDefault(); e.stopPropagation();
    if (suggest?.isOpen()) { suggest.close(); return; }
    const dp = $("#kb-dlg-pop"); if (dp && !dp.hidden) { dp.hidden = true; return; }
    if (!$("#kb-help").hidden) { toggleHelp(false); return; }
    $("#kb-dlg").close();
  }, true);
  function tabMove(e) {
    if (e.target.closest(".CodeMirror")) return;   // 편집기 안 Tab 은 목록 들여쓰기
    let from = e.target;
    const dp = $("#kb-dlg-pop");
    if (dp && !dp.hidden && dp.contains(from)) { dp.hidden = true; from = dp._anchor || from; }
    const stops = [kf.title, ...[...document.querySelectorAll("#kb-props .kb-prop-row")]
      .map((r) => r.querySelector(".kb-check-v input, .kb-opt-v, input.v")).filter(Boolean)];
    const editorEl = mde ? mde.codemirror : kf.body;
    e.preventDefault(); e.stopPropagation();
    let i = stops.indexOf(from);
    if (i < 0) {   // 다른 곳에 있으면 문서 순서로 다음/앞 칸
      const after = stops.findIndex((x) => from.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING);
      i = after < 0 ? stops.length : e.shiftKey ? after : after - 1;
    }
    const n = i + (e.shiftKey ? -1 : 1);
    if (n >= stops.length) editorEl.focus();
    else stops[Math.max(0, n)].focus();
  }
  function toggleHelp(show) {
    const h = $("#kb-help"), on = show ?? h.hidden;
    h.hidden = !on;
    if (!on) mde?.codemirror.focus();
  }
  $("#kb-help-btn").onclick = () => toggleHelp();
  $("#kb-dlg").addEventListener("close", () => { $("#kb-help").hidden = true; const p = $("#kb-dlg-pop"); if (p) p.hidden = true; });
  $("#kb-x").onclick = () => $("#kb-dlg").close();
  $("#kb-cancel").onclick = () => $("#kb-dlg").close();
  $("#kb-dlg").addEventListener("close", () => { suggest?.close(); if (kbDirty()) savePromise = saveCard(); else cur = null; });

  // [[페이지]] 링크를 누르면: 지금 카드를 저장하고 그 페이지를 연다 (없으면 같은 열에 새로 만든다, 옵시디언처럼)
  async function openByTitle(title) {
    const folder = cur?.folder ?? "";   // 보관함 메모에서 만든 새 페이지는 보드 맨 위 폴더에
    const t = title.split("#")[0].trim();
    $("#kb-dlg").close();
    await savePromise;
    await load();
    await loadPages();
    const byTitle = (x) => vault.pages.filter((pg) => x(pg.title)).sort((a, b) => b.inBoard - a.inBoard)[0];
    let target = byTitle((v) => v === t) || byTitle((v) => v.toLowerCase() === t.toLowerCase());
    if (!target) {
      try {
        const r = await api("/api/kanban/card", { method: "POST", body: JSON.stringify({ folder, title: t, templateKeys: board.propKeys }) });
        toast(`'${t}' 페이지가 없어 새로 만들었어요`); await load(); target = { id: r.id };
      } catch (e) { toast(e.message); return; }
    }
    openCard(target.id);
  }
  KB.openByTitle = openByTitle;
  kf.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $("#kb-dlg").close(); } });
  kf.onsubmit = (e) => { e.preventDefault(); $("#kb-dlg").close(); };

  // 되돌리기 목록 (Ctrl+Z, 할 일 화면에서 입력 칸 밖일 때)
  const undoStack = [];
  async function undoLast() {
    const u = undoStack.pop();
    if (!u) { toast("되돌릴 작업이 없어요"); return; }
    try {
      if (u.type === "restore") await api("/api/kanban/restore", { method: "POST", body: JSON.stringify({ token: u.token }) });
      if (u.type === "move") await api("/api/kanban/move", { method: "POST", body: JSON.stringify({ id: u.id, folder: u.folder }) });
      if (u.type === "created") await api(`/api/kanban/card?id=${encodeURIComponent(u.id)}`, { method: "DELETE" });
      if (u.type === "props") await api(`/api/kanban/card?id=${encodeURIComponent(u.id)}`, { method: "PATCH", body: JSON.stringify({ props: u.props }) });
      toast(`되돌렸어요: ${u.label}`);
    } catch (err) { toast("되돌리지 못했어요: " + err.message); }
    load();
  }
  KB.undoLast = undoLast; KB.pushUndo = (u) => undoStack.push(u);

  async function createCard(c) {
    const text = bodyValue();
    let title = kf.title.value.trim();
    const props = {};
    for (const r of propRows) {
      const key = r.k.trim(); if (!key || r.deleted) continue;
      const t = rowType(r), v = r.dirty ? coerce(t, r.val) : r.val;
      if (r.type && !board.schema?.[key]) { try { await setType(key, r.type); } catch {} }
      if (!empty(v) && v !== false) props[key] = v;
    }
    if (!title && !text.trim()) { toast("제목도 내용도 없어서 만들지 않았어요"); return; }
    if (!title) title = "제목 없음";
    const folder = kf.folder.value;
    const taken = new Set(board.cards.filter((x) => x.folder === folder).map((x) => x.title));
    if (taken.has(title)) { let n = 2; while (taken.has(`${title} (${n})`)) n++; title = `${title} (${n})`; }
    try {
      const r = await api("/api/kanban/card", { method: "POST", body: JSON.stringify({ folder, title, templateKeys: board.propKeys, props, content: text }) });
      undoStack.push({ type: "created", id: r.id, label: `'${title}' 만들기` });
      toast(`'${title}' 카드를 만들었어요 · Ctrl+Z 로 되돌리기`);
    } catch (err) { toast("만들지 못했어요: " + err.message); }
    load();
  }
  async function saveCard() {
    const c = cur; cur = null;
    if (!c) return;
    if (c.isNew) return createCard(c);
    const body = {}, text = bodyValue();
    if (kf.title.value.trim() && kf.title.value.trim() !== c.title) body.title = kf.title.value.trim();
    if (text !== c.body) body.content = c.content.slice(0, c.content.length - c.body.length) + text;
    const props = {};
    const newTypes = [];
    for (const r of propRows) {
      const key = r.k.trim(); if (!key) continue;
      const orig = c.props[key];
      if (r.deleted) { if (r.orig) props[key] = null; continue; }
      const t = rowType(r);
      if (r.type && !board.schema?.[key]) newTypes.push([key, r.type]);
      if (r.dirty) { const val = coerce(t, r.val); if (JSON.stringify(val) !== JSON.stringify(orig ?? "")) props[key] = val; }
      else if (!r.orig && !(key in c.props)) props[key] = "";
    }
    for (const [k, t] of newTypes) { try { await setType(k, t); } catch {} }
    if (Object.keys(props).length) body.props = props;
    const moveTo = c.folder !== null && kf.folder.value !== c.folder ? kf.folder.value : null;
    try {
      let id = c.id;
      if (Object.keys(body).length) {
        const r = await api(`/api/kanban/card?id=${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });
        id = r.id; undoStack.push({ type: "restore", token: r.token, label: `'${c.title}' 수정` });
      }
      if (moveTo !== null) {
        id = (await api("/api/kanban/move", { method: "POST", body: JSON.stringify({ id, folder: moveTo }) })).id;
        undoStack.push({ type: "move", id, folder: c.folder, label: `'${c.title}' 옮기기` });
      }
      toast("저장했어요 · Ctrl+Z 로 되돌리기");
    } catch (err) { toast("저장하지 못했어요: " + err.message); }
    load();
  }
  $("#kb-delete").onclick = async () => {
    if (cur?.isNew) { cur = null; $("#kb-dlg").close(); return; }   // 아직 안 만든 카드: 그냥 버린다
    if (!cur || !confirm(`'${cur.title}' 메모를 지울까요? 바로 뒤에 나오는 '되돌리기'로 살릴 수 있어요`)) return;
    try {
      const r = await api(`/api/kanban/card?id=${encodeURIComponent(cur.id)}`, { method: "DELETE" });
      cur = null; $("#kb-dlg").close(); await load();
      undoStack.push({ type: "restore", token: r.token, label: "메모 삭제" });
      toast("메모를 휴지통으로 옮겼어요 · Ctrl+Z 로 되돌리기", { action: "되돌리기", onAction: async () => { await api("/api/kanban/restore", { method: "POST", body: JSON.stringify({ token: r.token }) }); load(); } });
    } catch (err) { $("#kb-err").textContent = err.message; }
  };

  // 캘린더 ↔ 할 일: \ 키 (엔터 위 ₩ 키, 오른손). 입력 칸 밖에서
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector("dialog[open]")) return;
    if (e.target.closest("input, textarea, select, [contenteditable], .CodeMirror")) return;
    if (e.key === "\\" || e.code === "Backslash" || e.key === "₩") {
      e.preventDefault(); setView(document.body.dataset.view === "kanban" ? "cal" : "kanban");
    }
  });
  KB.setView = setView;
  KB.reload = () => load();
  setView(store.get("appView", "cal"));
})();
