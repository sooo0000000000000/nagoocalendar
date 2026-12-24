// 할 일 칸반: 옵시디언 폴더(열) · 메모(카드). app.js 의 $, el, svg, api, store, toast, closableDialog 를 쓴다.
const KB = {};
(() => {
  const KB_DEFAULTS = {
    groupBy: "folder", sorts: [],
    filter: { q: "", props: {}, tags: [], date: "any", hideEmpty: false, folder: "" },
    size: "m", previewLines: 3, colWidth: 280, showProps: null, showTags: true, showTasks: true, showDate: "mtime",
    stripPrefix: true, dimDone: true, doneCol: null, hiddenCols: [], collapsed: [], colColors: {}, wip: {}, colOrder: [],
    views: [], activeView: null, colWidths: {},
  };
  // 정렬은 여러 단계 (위에 있을수록 먼저). 옛 설정 { key, dir } 는 한 단계로 옮긴다
  const sortsFrom = (o) => (Array.isArray(o.sorts) ? o.sorts.map((x) => ({ ...x }))
    : o.sort?.key && o.sort.key !== "manual" ? [{ key: o.sort.key, dir: o.sort.dir || "asc" }] : []);
  // 연결한 폴더(보드)마다 보기 설정을 따로 둔다. 첫 보드(main)는 예전처럼 'kanban' 키
  let boards = [], boardId = store.get("kanbanBoard", null);
  function readOpts(id, view) {
    const raw = id === "main" || !id ? store.get("kanban", {}) : (store.get("kanbanBoards", {})[id] || { groupBy: view && view !== "kanban" ? "none" : "folder" });
    const o = { ...KB_DEFAULTS, ...raw };
    o.filter = { ...KB_DEFAULTS.filter, ...(o.filter || {}) };
    o.colWidths = { ...(o.colWidths || {}) };
    o.sorts = sortsFrom(o); delete o.sort;
    return o;
  }
  let opts = readOpts(boardId, null);
  const isManual = () => !opts.sorts.length;
  let board = null, drag = null, colDrag = null, loading = false;
  // 메모가 아주 많은 폴더: 표는 처음에 이만큼만 그리고 '더 보기'로 늘린다 (한꺼번에 그리면 화면이 멈춘다)
  const ROW_STEP = 300;
  let rowLimit = ROW_STEP;
  // 칸반 열 · 메모 하위 페이지도 같은 식으로: 처음 몇 개만, '더 보기'로 늘린다
  const CARD_STEP = 100, ITEM_STEP = 200;
  let colLimits = {}, memoLimit = ITEM_STEP;
  function moreBtn(cls, shown, total, step, onMore) {
    const b = el("button", "btn ghost small kb-more " + cls); b.type = "button";
    b.textContent = `${Math.min(total - shown, step).toLocaleString()}개 더 보기 (남은 ${(total - shown).toLocaleString()}개)`;
    b.title = "메모가 많아 나눠서 보여 줘요. 검색이나 거르기로 좁히면 바로 찾을 수 있어요";
    b.onclick = (e) => { e.stopPropagation(); onMore(); };
    return b;
  }
  // 속성이 아주 많은 폴더: 보일 속성을 고른 적이 없으면 많이 쓰인 속성 몇 개만 (전부 열로 그리면 멈춘다)
  const MANY_PROPS = 12;
  let topPropsCache = { sig: null, keys: [] };
  function shownProps() {
    if (opts.showProps) return opts.showProps;
    if (!board || board.propKeys.length <= MANY_PROPS) return board?.propKeys || [];
    if (topPropsCache.sig !== board.sig) {
      const n = new Map();
      for (const c of board.cards) for (const k in c.props) n.set(k, (n.get(k) || 0) + 1);
      topPropsCache = { sig: board.sig, keys: board.propKeys.filter((k) => n.has(k)).sort((a, b) => n.get(b) - n.get(a)).slice(0, 6) };
    }
    return topPropsCache.keys;
  }
  const save = () => {
    if (!boardId || boardId === "main") store.set("kanban", opts);
    else store.set("kanbanBoards", { ...store.get("kanbanBoards", {}), [boardId]: opts });
  };
  const isTable = () => board?.view === "table";
  const isMemo = () => board?.view === "memo";
  // 보드별 API: 주소 뒤에 ?board=<id>
  const kapi = (url, o) => api(url + (boardId ? (url.includes("?") ? "&" : "?") + "board=" + encodeURIComponent(boardId) : ""), o);

  // ---------- 보기 전환 (캘린더 / 할 일) ----------
  function setView(v) {
    document.body.dataset.view = v;
    store.set("appView", v);
    for (const b of document.querySelectorAll("#view-switch button")) b.setAttribute("aria-selected", String(b.dataset.view === v));
    $("#kanban").hidden = v !== "kanban";
    if (v === "kanban") load();
    else if (typeof loadEvents === "function" && typeof monthCache !== "undefined") { for (const c of monthCache.values()) delete c.kanban; loadEvents({ fresh: false }); }
  }
  for (const b of document.querySelectorAll("#view-switch button")) b.onclick = () => setView(b.dataset.view);

  // ---------- 데이터 ----------
  async function loadBoards() {
    boards = (await api("/api/kanban/boards")).boards;
    if (!boards.some((b) => b.id === boardId)) boardId = boards[0]?.id ?? null;
    // 보기 형식을 알고 나서 다시 읽는다 (저장한 설정이 없는 표 보드는 '묶지 않음'으로 시작)
    opts = readOpts(boardId, boards.find((b) => b.id === boardId)?.view);
  }
  let loadP = null;   // 지금 받고 있는 것 (겹쳐 부르면 그것을 기다린다)
  async function load({ quiet = false, retry = true } = {}) {
    if (loadP) {   // 받는 중이면 끝나길 기다린다. 그 사이 다른 폴더로 바뀌었으면 아래에서 다시 받는다
      await loadP;
      if (board && board.id === boardId) return;
    }
    loading = true;
    loadP = loadOnce(quiet);
    try { await loadP; } finally { loadP = null; loading = false; }
    if (retry && board && boardId && board.id && board.id !== boardId) await load({ quiet, retry: false });
  }
  async function loadOnce(quiet) {
    try {
      if (!boards.length) await loadBoards();
      loadTree();
      const want = boardId;
      // 저절로 새로 볼 때(15초마다)는 지금 가진 보드의 지문을 보내, 바뀐 게 없으면 큰 목록을 다시 받지 않는다
      const same = quiet && board?.sig && board.id === want;
      const b = await kapi("/api/kanban" + (same ? `?sig=${board.sig}` : ""));
      if (want !== boardId) return;   // 받는 사이 다른 폴더로 바꿨다 → 예전 폴더 것은 버린다
      if (b.unchanged) return;
      const changed = !board || !b.sig || b.sig !== board.sig || JSON.stringify(b) !== JSON.stringify(board);
      board = b;
      // 칸반에는 '묶지 않음'이 없다 (표 → 칸반으로 바꾼 보드)
      if (!isTable() && opts.groupBy === "none") opts.groupBy = "folder";
      if (changed) { colorCache.clear(); render(); }
    } catch (e) {
      if (!quiet) toast("할 일 보드를 읽지 못했습니다: " + e.message);
      if (/찾을 수 없습니다/.test(e.message)) { boards = []; board = null; }
    }
    finally { loading = false; }
  }
  // 다른 연결 폴더로 바꾸기
  async function switchBoard(id) {
    if (id === boardId && board) return;
    await closeCard();
    boardId = id; store.set("kanbanBoard", id);
    opts = readOpts(id, boards.find((b) => b.id === id)?.view);
    board = null; vault = { vault: "", pages: [] }; rowLimit = ROW_STEP; colLimits = {}; memoLimit = ITEM_STEP;
    for (const p of document.querySelectorAll(".kb-pop")) p.hidden = true;
    renderBoards();
    await load();
  }
  setInterval(() => {
    if (document.body.dataset.view === "kanban" && !document.hidden && !window.__trayHidden && !drag && !document.querySelector("dialog[open]")) load({ quiet: true });
  }, 15000);

  const colLabel = (key) => {
    if (!key) return isTable() ? `${board?.name || "맨 위"} (바로 아래)` : "(분류 없음)";
    if (opts.groupBy !== "folder") return key === "\u0000" ? "(비어 있음)" : valLabel(opts.groupBy.slice(5), key);
    return opts.stripPrefix ? key.replace(/^[^\p{L}\p{N}]*\s*\d+\s*[.)]\s*/u, "") || key : key;
  };
  const doneKey = () => {
    if (opts.groupBy !== "folder" || !board) return null;
    if (opts.doneCol === false) return null; // 지정 해제: 이름에 완료가 있어도 완료 열로 보지 않음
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
    const r = await kapi("/api/kanban/schema", { method: "PUT", body: JSON.stringify({ key: k, type, options, colors }) });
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
    if (opts.groupBy === "none") return ["\u0001"];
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
    if (opts.groupBy === "none") return "\u0001";
    if (opts.groupBy === "folder") return c.folder;
    const k = opts.groupBy.slice(5);
    return typeOf(k) === "checkbox" ? valsOf(c, k)[0] : propStr(c.props[k]) || "\u0000";
  };

  // 필터
  function passes(c) {
    const f = opts.filter;
    if (f.folder && c.folder !== f.folder && !String(c.folder ?? "").startsWith(f.folder + "/")) return false;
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
    return Object.values(f.props || {}).filter((v) => v?.length).length + (f.tags?.length ? 1 : 0) + (f.folder ? 1 : 0) + (f.date !== "any" ? 1 : 0) + (f.hideEmpty ? 1 : 0);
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
    const scroll = [host.scrollLeft, host.scrollTop, ...[...host.querySelectorAll(".kb-col-body")].map((x) => x.scrollTop)];
    host.innerHTML = "";
    host.style.setProperty("--kb-col-w", `${opts.colWidth}px`);
    host.dataset.size = opts.size;
    host.classList.toggle("table-mode", isTable());
    host.classList.toggle("memo-mode", isMemo());
    $("#kanban").classList.toggle("memo-board", isMemo());
    renderBoards();
    renderToolbar();
    renderViews();
    if (!board.exists) {
      const box = el("div", "kb-empty kb-connect");
      box.append(el("p", "kb-connect-msg", "할 일을 저장할 폴더를 연결해주세요"));
      if (!board.unlinked) box.append(el("p", "kb-connect-sub", `연결했던 폴더를 찾을 수 없어요: ${board.root}`));
      const go = el("button", "btn primary", "연결하기"); go.type = "button";
      go.onclick = async () => {
        go.disabled = true;
        try {
          const p = await api("/api/kanban/pickdir", { method: "POST", body: JSON.stringify({ start: board.unlinked ? "" : board.root }) });
          if (!p.path) return;
          const r = await api(`/api/kanban/boards/${board.id}`, { method: "PATCH", body: JSON.stringify({ root: p.path, name: p.path.split(/[\\/]/).filter(Boolean).pop() }) });
          boards = r.boards; opts.colOrder = []; opts.hiddenCols = []; opts.collapsed = [];
          save(); board = null; await load();
          toast("폴더를 연결했어요");
        } catch (err) { toast(err.message); }
        finally { go.disabled = false; }
      };
      box.append(go);
      host.append(box);
      return;
    }
    const visible = board.cards.filter(passes);
    if (isMemo()) { renderMemo(host); return; }
    if (isTable()) {
      renderTable(host, visible);
      requestAnimationFrame(() => { host.scrollLeft = scroll[0]; host.scrollTop = scroll[1]; });
      return;
    }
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
      [...host.querySelectorAll(".kb-col-body")].forEach((x, i) => { if (scroll[i + 2]) x.scrollTop = scroll[i + 2]; });
    });
  }

  // ---------- 표 보기 (노션 DB 처럼) ----------
  // 열: 제목 · 폴더 · 속성들 · 태그 · 체크리스트 · 날짜. 머리를 누르면 정렬, 가장자리를 끌면 너비
  // 표에 쓸 수 있는 열 전체. 순서는 사용자가 끌어 정한 순서(tableOrder), 새로 생긴 열은 기본 자리에 끼운다
  function allTableFields() {
    const base = [{ key: "title", label: "제목", glyph: "Aa", w: 280, fixed: true }];
    if (board.columns.length > 1 && opts.groupBy !== "folder") base.push({ key: "folder", label: "폴더", glyph: "▤", w: 160 });
    for (const k of board.propKeys) {
      const t = typeOf(k);
      base.push({ key: `prop:${k}`, prop: k, label: k, glyph: typeInfo(t)[2], w: t === "checkbox" ? 90 : t === "number" ? 110 : 180 });
    }
    base.push({ key: "tags", label: "태그", glyph: "#", w: 160, noSort: true }, { key: "tasks", label: "체크리스트", glyph: "☑", w: 130 },
      { key: "mtime", label: "수정일", glyph: "▦", w: 150 }, { key: "ctime", label: "생성일", glyph: "▦", w: 150 });
    const byKey = new Map(base.map((f) => [f.key, f]));
    const out = (opts.tableOrder || []).filter((k) => byKey.has(k));
    base.forEach((f, i) => {
      if (out.includes(f.key)) return;
      let j = -1;   // 기본 순서에서 바로 앞 열 뒤에
      for (let b = i - 1; b >= 0 && j < 0; b--) j = out.indexOf(base[b].key);
      out.splice(j + 1, 0, f.key);
    });
    return out.map((k) => byKey.get(k));
  }
  function tableShown(key) {
    if (key === "title") return true;
    if (opts.tableHidden) return !opts.tableHidden.includes(key);
    // 아직 표 열을 고른 적이 없으면: 예전 보기 옵션(카드에 보일 속성·태그·날짜)을 따른다
    if (key.startsWith("prop:")) return shownProps().includes(key.slice(5));
    if (key === "tags") return !!opts.showTags;
    if (key === "tasks") return !!opts.showTasks;
    if (key === "mtime" || key === "ctime") return opts.showDate === key;
    return true;
  }
  function tableFields() {
    return allTableFields().filter((f) => tableShown(f.key)).map((x) => ({ ...x, w: opts.colWidths[x.key] || x.w }));
  }
  function setTableShown(key, on) {
    if (!opts.tableHidden) opts.tableHidden = allTableFields().filter((f) => !tableShown(f.key)).map((f) => f.key);
    opts.tableHidden = on ? opts.tableHidden.filter((k) => k !== key) : [...new Set([...opts.tableHidden, key])];
    save(); render();
  }
  // 열 옮기기: key 를 target 앞(또는 뒤)으로
  function moveTableCol(key, target, after) {
    const keys = allTableFields().map((f) => f.key).filter((k) => k !== key);
    const i = keys.indexOf(target);
    if (i < 0) return;
    keys.splice(i + (after ? 1 : 0), 0, key);
    opts.tableOrder = keys; save(); render();
  }
  let tColDrag = null;
  function renderTable(host, visible) {
    const fields = tableFields();
    const groups = opts.groupBy === "none" ? ["\u0001"] : columns().filter((k) => !opts.hiddenCols.includes(k));
    let any = false, budget = rowLimit, more = 0;
    const byGroup = new Map();   // 묶음마다 한 번에 나눠 둔다 (묶음이 천 개 넘는 폴더도 빠르게)
    for (const c of visible) { const g = groupOf(c); let a = byGroup.get(g); if (!a) byGroup.set(g, (a = [])); a.push(c); }
    for (const key of groups) {
      const all = sorted(byGroup.get(key) || [], key);
      if (opts.groupBy !== "none" && opts.filter.hideEmpty && !all.length) continue;
      if (budget <= 0) { more += all.length; continue; }
      const rows = all.length > budget ? all.slice(0, budget) : all;
      more += all.length - rows.length;
      any = true;
      const sec = el("section", "kb-tgroup" + (opts.collapsed.includes(key) ? " collapsed" : ""));
      if (opts.groupBy !== "none") {
        const head = el("button", "kb-tgroup-head"); head.type = "button";
        const color = opts.colColors[key];
        const dot = el("span", "kb-dot" + (color ? "" : " none")); if (color) sec.style.setProperty("--col", color);
        head.append(el("span", "chev", opts.collapsed.includes(key) ? "▸" : "▾"), dot, el("span", "kb-col-name", colLabel(key)), el("span", "kb-col-count", String(all.length)));
        head.title = key || "(분류 없음)";
        head.onclick = () => toggleCollapse(key);
        sec.append(head);
        if (opts.collapsed.includes(key)) { more -= all.length - rows.length; host.append(sec); continue; }
      }
      budget -= rows.length;
      sec.append(renderTableGrid(fields, rows, key));
      host.append(sec);
    }
    if (!any) host.append(el("div", "kb-empty", "조건에 맞는 메모가 없어요"));
    if (more > 0) {
      const b = el("button", "btn ghost kb-table-more"); b.type = "button";
      b.textContent = `${Math.min(more, ROW_STEP)}개 더 보기 (남은 메모 ${more.toLocaleString()}개)`;
      b.title = "메모가 많아 나눠서 보여 줘요. 검색이나 거르기로 좁히면 바로 찾을 수 있어요";
      b.onclick = () => { rowLimit += ROW_STEP; render(); };
      host.append(b);
    }
  }
  function renderTableGrid(fields, rows, groupKey) {
    const wrap = el("div", "kb-table-wrap");
    const tbl = el("table", "kb-table");
    const cg = document.createElement("colgroup");
    for (const f of fields) { const c = document.createElement("col"); c.style.width = `${f.w}px`; cg.append(c); }
    tbl.style.width = `${fields.reduce((s, f) => s + f.w, 0)}px`;
    tbl.append(cg);
    const thead = document.createElement("thead"), hr = document.createElement("tr");
    fields.forEach((f, i) => {
      const th = document.createElement("th");
      const s = opts.sorts.length === 1 && opts.sorts[0].key === f.key ? opts.sorts[0].dir : null;
      const b = el("button", "kb-th" + (s ? " sorted" : "")); b.type = "button";
      b.append(el("span", "g", f.glyph), el("span", "l", f.label));
      if (s) b.append(el("span", "dir", s === "asc" ? "↑" : "↓"));
      if (f.noSort) b.disabled = true;
      else {
        b.title = "눌러서 정렬 (오름 → 내림 → 끄기)";
        b.onclick = () => {
          opts.sorts = s === "asc" ? [{ key: f.key, dir: "desc" }] : s === "desc" ? [] : [{ key: f.key, dir: "asc" }];
          save(); render();
        };
      }
      // 오른쪽 가장자리를 끌어 열 너비 바꾸기
      const rz = el("span", "kb-rz"); rz.title = "끌어서 너비 바꾸기";
      rz.onmousedown = (e) => {
        e.preventDefault(); e.stopPropagation();
        const x0 = e.clientX, w0 = f.w, col = cg.children[i];
        const mv = (ev) => { f.w = Math.max(60, Math.min(800, w0 + ev.clientX - x0)); col.style.width = `${f.w}px`; tbl.style.width = `${fields.reduce((a, x) => a + x.w, 0)}px`; };
        const up = () => { removeEventListener("mousemove", mv); removeEventListener("mouseup", up); opts.colWidths[f.key] = f.w; save(); render(); };
        addEventListener("mousemove", mv); addEventListener("mouseup", up);
      };
      // 머리를 끌어 다른 열 위에 놓으면 그 자리로 옮긴다
      th.draggable = true; th.dataset.key = f.key;
      th.ondragstart = (e) => { tColDrag = f.key; th.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", f.label); };
      th.ondragend = () => { tColDrag = null; document.querySelectorAll(".kb-table th.dragging, .kb-table th.drop-l, .kb-table th.drop-r").forEach((x) => x.classList.remove("dragging", "drop-l", "drop-r")); };
      th.ondragover = (e) => {
        if (!tColDrag || tColDrag === f.key) return;
        e.preventDefault(); e.dataTransfer.dropEffect = "move";
        const r = th.getBoundingClientRect(), right = e.clientX > r.left + r.width / 2;
        th.classList.toggle("drop-r", right); th.classList.toggle("drop-l", !right);
      };
      th.ondragleave = () => th.classList.remove("drop-l", "drop-r");
      th.ondrop = (e) => {
        if (!tColDrag || tColDrag === f.key) return;
        e.preventDefault();
        const k = tColDrag, right = th.classList.contains("drop-r"); tColDrag = null;
        moveTableCol(k, f.key, right);
      };
      if (!f.noSort) b.title = "눌러서 정렬 (오름 → 내림 → 끄기) · 끌어서 열 옮기기";
      th.append(b, rz); hr.append(th);
    });
    thead.append(hr); tbl.append(thead);
    const tb = document.createElement("tbody");
    const done = doneKey();
    for (const c of rows) {
      const tr = document.createElement("tr"); tr.dataset.id = c.id;
      if (isTable() && done && c.folder === done && opts.dimDone) tr.className = "done";
      for (const f of fields) tr.append(tableCell(c, f));
      tb.append(tr);
    }
    tbl.append(tb);
    wrap.append(tbl);
    const add = el("button", "kb-table-add"); add.type = "button";
    add.innerHTML = `${svg("i-plus")}<span>새로 만들기</span>`;
    add.onclick = () => openNew(groupKey === "\u0001" ? null : groupKey);
    wrap.append(add);
    return wrap;
  }
  function tableCell(c, f) {
    const td = document.createElement("td");
    td.className = "kb-td kb-c-" + (f.prop ? typeOf(f.prop) : f.key);
    if (f.key === "title") {
      const b = el("button", "kb-td-title"); b.type = "button";
      b.append(el("span", "doc", "▤"), el("span", "t", c.title));
      b.onclick = () => openCard(c.id);
      td.append(b);
      return td;
    }
    if (f.key === "folder") { td.append(el("span", "kb-td-folder", c.folder ? colLabel(c.folder) : "(맨 위)")); td.title = c.folder || board.root; return td; }
    if (f.key === "tags") { for (const t of c.tags.slice(0, 6)) td.append(el("span", "kb-tag", "#" + t)); return td; }
    if (f.key === "tasks") {
      if (c.tasks.total) {
        const tk = el("span", "kb-tasks" + (c.tasks.done === c.tasks.total ? " all" : ""));
        tk.innerHTML = `<span class="bar"><span style="width:${Math.round((c.tasks.done / c.tasks.total) * 100)}%"></span></span>`;
        tk.append(`${c.tasks.done}/${c.tasks.total}`); td.append(tk);
      }
      return td;
    }
    if (f.key === "mtime" || f.key === "ctime") { td.append(el("span", "kb-muted", fmtDate((f.key === "mtime" ? c.modified : c.created).replace("T", " ")))); return td; }
    const k = f.prop, t = typeOf(k), v = c.props[k];
    if (t === "checkbox") {
      const cb = document.createElement("input"); cb.type = "checkbox"; cb.className = "lp-check"; cb.checked = truthy(v);
      cb.setAttribute("aria-label", `${c.title} ${k}`);
      cb.onchange = () => toggleCheck(c, k);
      td.append(cb); return td;
    }
    if (t === "select" || t === "multi") {
      for (const x of listOf(v)) td.append(optChip(k, x));
      td.classList.add("click"); td.title = "눌러서 고치기";
      td.onclick = () => openCard(c.id);
      return td;
    }
    if (t === "url" && safeUrl(v)) {
      const a = el("a", "kb-td-url", String(v).replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, ""));
      a.href = safeUrl(v); a.target = "_blank"; a.rel = "noopener"; a.onclick = (e) => e.stopPropagation();
      td.append(a);
    } else td.append(el("span", "kb-td-v", t === "date" ? fmtDate(v) : propStr(v)));
    // 텍스트·숫자·날짜·링크: 칸을 눌러 바로 고치기
    td.classList.add("click"); td.title = "눌러서 고치기";
    td.onclick = (e) => { if (e.target.closest("a") || td.querySelector("input")) return; editCell(td, c, k, t); };
    return td;
  }
  // ---------- 날짜 입력: 숫자만 쳐도 YYYY-MM-DD 로 ----------
  // 브라우저 날짜 칸은 연도에 6자리까지 받아서 20261101 을 치면 연도가 202611 이 된다 → 글자 칸으로 직접 맞춘다
  function typedDate(str) {
    const d = String(str).replace(/\D/g, "").slice(0, 8);
    return d.slice(0, 4) + (d.length > 4 ? "-" + d.slice(4, 6) : "") + (d.length > 6 ? "-" + d.slice(6, 8) : "");
  }
  // 숫자를 이어서 칠 때만 자동으로 - 를 넣는다 (2026.3.5 · 11/9 처럼 직접 구분해 치면 그대로 두고, 칸을 나갈 때 정리)
  const AUTO_DATE = /^(\d{1,8}|\d{4}-\d{1,3}|\d{4}-\d{2}-\d{1,3})$/;
  function autoDate(input, e) {
    if (e && e.inputType && e.inputType !== "insertText") return false;
    if (!AUTO_DATE.test(input.value)) return false;
    const v = typedDate(input.value);
    if (v !== input.value) input.value = v;
    return true;
  }
  function normDate(str) {   // 2026.11.1 · 2026-11-1 · 11/1(올해) → 2026-11-01. 알 수 없는 글은 그대로
    const s0 = String(str || "").trim();
    if (!s0) return "";
    let m = s0.match(/^(\d{4})(\d{2})(\d{2})$/);                                   // 20261101
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = s0.match(/^(\d{4})[.\-/ ]+(\d{1,2})[.\-/ ]+(\d{1,2})(?:[ T]+(\d{1,2}:\d{2}))?$/);   // 2026.11.1 · 2026-11-1 10:00
    if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}${m[4] ? " " + m[4] : ""}`;
    m = s0.match(/^(\d{1,2})[./\-](\d{1,2})$/);                                      // 11/1 → 올해
    if (m) return `${new Date().getFullYear()}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
    return s0;
  }
  function dateField(value, onSet) {
    const wrap = el("span", "kb-date-field");
    const input = document.createElement("input"); input.type = "text"; input.inputMode = "numeric";
    input.placeholder = "YYYY-MM-DD · 숫자만 쳐도 돼요"; input.value = value || "";
    input.addEventListener("input", (e) => { autoDate(input, e); onSet(input.value); });
    input.addEventListener("blur", () => { const n = normDate(input.value); if (n !== input.value) { input.value = n; onSet(n); } });
    // 달력에서 고르기 (숨은 날짜 칸의 고르기 창)
    const pick = document.createElement("input"); pick.type = "date"; pick.className = "kb-date-pick"; pick.tabIndex = -1; pick.setAttribute("aria-hidden", "true");
    pick.onchange = () => { if (pick.value) { input.value = pick.value; onSet(pick.value); } };
    const cal = el("button", "icon-btn tiny kb-date-btn"); cal.type = "button"; cal.title = "달력에서 고르기"; cal.setAttribute("aria-label", "달력에서 날짜 고르기");
    cal.innerHTML = '<svg class="ic" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
    cal.onclick = () => { const m = input.value.match(/^\d{4}-\d{2}-\d{2}/); pick.value = m ? m[0] : ""; try { pick.showPicker(); } catch { pick.click(); } };
    const clr = el("button", "icon-btn tiny kb-date-btn"); clr.type = "button"; clr.title = "날짜 지우기"; clr.setAttribute("aria-label", "날짜 지우기");
    clr.innerHTML = '<svg class="ic" viewBox="0 0 24 24"><path d="M7 21h10"/><path d="m5.5 13.5 7-7a2 2 0 0 1 2.8 0l3.2 3.2a2 2 0 0 1 0 2.8L12 19H8.5l-3-3a1.8 1.8 0 0 1 0-2.5z"/><path d="m9 10 5 5"/></svg>';   // 지우개
    clr.onclick = () => { input.value = ""; onSet(""); input.focus(); };
    wrap.append(input, pick, cal, clr);
    return { wrap, input };
  }

  function editCell(td, c, k, t) {
    const v = c.props[k], i = document.createElement("input");
    i.className = "kb-td-input";
    if (t === "date") {   // 숫자만 쳐도 2026-11-01 로 (지우고 Enter 면 비우기)
      i.type = "text"; i.inputMode = "numeric"; i.placeholder = "YYYY-MM-DD"; i.value = propStr(v);
      i.addEventListener("input", (e) => autoDate(i, e));
      i.addEventListener("blur", () => { i.value = normDate(i.value); }, true);
    }
    else { i.type = "text"; i.value = propStr(v); if (t === "number") i.inputMode = "decimal"; }
    td.innerHTML = ""; td.append(i); i.focus(); i.select?.();
    let done = false;
    const finish = async (ok) => {
      if (done) return; done = true;
      const val = coerce(t, i.value);
      if (!ok || JSON.stringify(val) === JSON.stringify(v ?? "")) { render(); return; }
      try {
        await kapi(`/api/kanban/card?id=${encodeURIComponent(c.id)}`, { method: "PATCH", body: JSON.stringify({ props: { [k]: val } }) });
        undoStack.push({ type: "props", id: c.id, props: { [k]: v ?? "" }, label: `'${c.title}' ${k}` });
        c.props[k] = val;
      } catch (err) { toast("저장하지 못했어요: " + err.message); }
      load();
    };
    i.onkeydown = (e) => {
      if (e.key === "Enter") { e.preventDefault(); finish(true); }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); }
    };
    i.onblur = () => finish(true);
  }

  // ---------- 연결한 폴더 탭 ----------
  const VIEW_NAMES = { kanban: ["칸반", "▥"], table: ["표", "▤"], memo: ["메모", "▣"] };
  function renderBoards() {
    const box = $("#kb-boards"); if (!box) return;
    box.innerHTML = "";
    const show = el("button", "icon-btn tiny kb-tree-show"); show.type = "button"; show.innerHTML = svg("i-panel");
    show.title = "사이드바 보이기 ( Ctrl+\\ )"; show.setAttribute("aria-label", "사이드바 보이기");
    show.onclick = () => setTree(true);
    box.append(show);
    boards.forEach((b, i) => {
      const on = b.id === boardId;
      const t = el("div", "kb-btab" + (on ? " on" : "") + (b.exists ? "" : " missing"));
      const go = el("button", "kb-btab-go"); go.type = "button"; go.title = `${b.root}\n${VIEW_NAMES[b.view]?.[0] || ""} 보기` + (i < 9 ? ` · Alt+${i + 1}` : "");
      go.append(el("span", "g", VIEW_NAMES[b.view]?.[1] || "▥"), el("span", "n", b.name));
      go.onclick = () => switchBoard(b.id);
      t.append(go);
      if (on) {
        const m = el("button", "icon-btn tiny kb-btab-menu"); m.type = "button"; m.innerHTML = svg("i-more");
        m.setAttribute("aria-label", `'${b.name}' 설정`); m.title = "이름 · 보기 형식 · 폴더 경로";
        m.onclick = (e) => { e.stopPropagation(); openBoardPop(b, m); };
        t.append(m);
      }
      box.append(t);
    });
    const add = el("button", "kb-btab add"); add.type = "button";
    add.innerHTML = `${svg("i-plus")}<span>폴더 연결</span>`;
    add.title = "다른 옵시디언 폴더를 연결해서 칸반이나 표로 보기";
    add.onclick = (e) => { e.stopPropagation(); openBoardPop(null, add); };
    box.append(add);
  }
  // 폴더 연결·설정 창. b 가 없으면 새로 연결
  function openBoardPop(b, anchor) {
    const pop = $("#kb-board-pop"); pop.innerHTML = "";
    pop.append(el("div", "kb-pop-title", b ? "연결한 폴더 설정" : "옵시디언 폴더 연결"));
    let view = b?.view || "table", openM = b?.open || (view === "memo" ? "page" : "popup"), openTouched = !!b;
    pop.append(el("div", "kb-pop-sub", "보기 형식"));
    const seg = el("div", "seg kb-seg kb-seg3");
    const segBtns = [];
    for (const [v, [name, g]] of Object.entries(VIEW_NAMES)) {
      const x = el("button", null, `${g} ${name}`); x.type = "button"; x.setAttribute("aria-checked", String(view === v));
      x.onclick = () => {
        view = v; for (const [vv, bb] of segBtns) bb.setAttribute("aria-checked", String(vv === v)); hint.textContent = HINT[v];
        if (!openTouched) setOpen(v === "memo" ? "page" : "popup");
      };
      segBtns.push([v, x]); seg.append(x);
    }
    pop.append(seg);
    const HINT = { kanban: "바로 아래 폴더들이 열, 그 안의 메모가 카드가 돼요", table: "안쪽 폴더까지 모든 메모가 한 줄씩 보여요 (노션 DB 처럼)",
      memo: "폴더가 노션 페이지처럼 보여요. 폴더와 같은 이름의 메모가 대시보드가 되고, 아래에 하위 페이지가 나와요" };
    const hint = el("p", "hint", HINT[view]); pop.append(hint);
    pop.append(el("div", "kb-pop-sub", "메모 여는 방식"));
    const oseg = el("div", "seg kb-seg kb-seg2"), oBtns = [];
    const setOpen = (v) => { openM = v; for (const [vv, bb] of oBtns) bb.setAttribute("aria-checked", String(vv === v)); };
    for (const [v, t] of [["page", "전체 페이지"], ["popup", "팝업 창"]]) {
      const x = el("button", null, t); x.type = "button"; x.setAttribute("aria-checked", String(openM === v));
      x.onclick = () => { openTouched = true; setOpen(v); };
      oBtns.push([v, x]); oseg.append(x);
    }
    pop.append(oseg);
    pop.append(el("div", "kb-pop-sub", "폴더 경로"));
    const pr = el("div", "kb-root-row");
    const pi = document.createElement("input"); pi.value = b?.root || ""; pi.placeholder = "예: C:\\Users\\...\\옵시디언\\회의록"; pi.setAttribute("aria-label", "폴더 경로");
    const pick = el("button", "btn ghost small", "찾아보기"); pick.type = "button";
    pick.onclick = async () => {
      pick.disabled = true;
      try { const r = await api("/api/kanban/pickdir", { method: "POST", body: JSON.stringify({ start: pi.value }) }); if (r.path) { pi.value = r.path; if (!ni.value.trim()) ni.value = r.path.split(/[\\/]/).filter(Boolean).pop(); } }
      catch (err) { toast(err.message); }
      finally { pick.disabled = false; }
    };
    pr.append(pi, pick); pop.append(pr);
    pop.append(el("div", "kb-pop-sub", "탭 이름"));
    const ni = document.createElement("input"); ni.className = "kb-pop-input"; ni.value = b?.name || ""; ni.placeholder = "비우면 폴더 이름"; ni.setAttribute("aria-label", "탭 이름");
    pop.append(ni);
    const foot = el("div", "kb-sort-foot");
    const ok = el("button", "btn primary small", b ? "저장" : "연결"); ok.type = "button";
    ok.onclick = async () => {
      try {
        if (b) {
          const r = await api(`/api/kanban/boards/${b.id}`, { method: "PATCH", body: JSON.stringify({ name: ni.value, root: pi.value, view, open: openM }) });
          const viewChanged = view !== b.view, rootChanged = pi.value.trim() && pi.value.trim() !== b.root;
          boards = r.boards;
          if (viewChanged) { opts.groupBy = view === "kanban" ? "folder" : "none"; opts.colOrder = []; opts.filter.folder = ""; }
          if (b.id === boardId) await closeCard();
          if (rootChanged) { opts.colOrder = []; opts.hiddenCols = []; opts.collapsed = []; }
          save(); pop.hidden = true; board = null; await load();
        } else {
          const r = await api("/api/kanban/boards", { method: "POST", body: JSON.stringify({ name: ni.value, root: pi.value, view, open: openM }) });
          boards = r.boards; pop.hidden = true;
          await switchBoard(r.id);
          toast(`'${boards.find((x) => x.id === r.id)?.name}' 폴더를 연결했어요`);
        }
      } catch (err) { toast(err.message); }
    };
    foot.append(ok);
    if (b) {
      if (boards.length > 1) {
        const del = el("button", "text-btn small-link kb-danger-link", "연결 끊기"); del.type = "button";
        del.title = "탭만 없애요. 폴더와 메모 파일은 그대로예요";
        del.onclick = async () => {
          if (!confirm(`'${b.name}' 연결을 끊을까요?\n폴더와 메모 파일은 지우지 않아요`)) return;
          try {
            boards = (await api(`/api/kanban/boards/${b.id}`, { method: "DELETE" })).boards;
            const all = store.get("kanbanBoards", {}); delete all[b.id]; store.set("kanbanBoards", all);
            pop.hidden = true; await switchBoard(boards[0].id);
          } catch (err) { toast(err.message); }
        };
        foot.append(del);
      }
    }
    pop.append(foot);
    pi.onkeydown = ni.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); ok.click(); } };
    pop.append(el("p", "hint", b ? "사이드바에서 폴더를 끌어 순서를 바꿀 수 있어요" : "연결한 순서대로 사이드바에 놓여요. 나중에 끌어서 순서를 바꿀 수 있어요"));
    placePop(pop, anchor, true);
    pop.style.top = ""; pop.style.left = "";   // 가운데 (CSS)
    (b ? ni : pi).focus();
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
    const lim = colLimits[key] || CARD_STEP;
    for (const c of cards.length > lim ? cards.slice(0, lim) : cards) body.append(renderCard(c));
    // 안 그린 카드: 직접 정렬로 끌어 놓을 때 순서를 잃지 않게 뒤에 붙인다
    body._rest = cards.length > lim ? cards.slice(lim).map((c) => c.id) : [];
    if (cards.length > lim) body.append(moreBtn("kb-col-more", lim, cards.length, CARD_STEP, () => { colLimits[key] = lim + CARD_STEP; render(); }));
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
    if (t === "url" && safeUrl(v)) {
      const a = el("a", "v", String(v).replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, ""));
      a.href = safeUrl(v); a.target = "_blank"; a.rel = "noopener"; a.onclick = (e) => e.stopPropagation();
      p.append(a); return p;
    }
    p.append(el("span", "v", t === "date" ? fmtDate(v) : propStr(v)));
    return p;
  }
  async function toggleCheck(c, k) {
    const before = k in c.props ? c.props[k] : null, now = !truthy(before);
    try {
      await kapi(`/api/kanban/card?id=${encodeURIComponent(c.id)}`, { method: "PATCH", body: JSON.stringify({ props: { [k]: now } }) });
      undoStack.push({ type: "props", id: c.id, props: { [k]: before ?? "" }, label: `'${c.title}' ${k}` });
    } catch (err) { toast(err.message); }
    load();
  }

  function renderCard(c) {
    const card = el("article", "kb-card"); card.tabIndex = 0; card.draggable = true; card.dataset.id = c.id;
    card.append(el("div", "kb-card-title", c.title));
    const keys = shownProps().filter((k) => (typeOf(k) === "checkbox" ? k in c.props : !empty(c.props[k])));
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
          const ids = [...body.querySelectorAll(".kb-card"), ...(body._rest || []).map((id) => ({ dataset: { id } }))].map((x) => x.dataset.id).filter((x) => x !== d.id);
          ids.splice(idx, 0, d.id);
          board.order[key] = ids; render();
          await kapi("/api/kanban/order", { method: "POST", body: JSON.stringify({ folder: key, ids }) });
        } else {
          const from = card.folder;
          const r = await kapi("/api/kanban/move", { method: "POST", body: JSON.stringify({ id: d.id, folder: key, index: isManual() ? idx : null }) });
          undoStack.push({ type: "move", id: r.id, folder: from, label: `'${card.title}' 옮기기` });
          toast(`'${card.title}'을(를) ${colLabel(key)}(으)로 옮겼어요`, { action: "되돌리기", onAction: async () => {
            await kapi("/api/kanban/move", { method: "POST", body: JSON.stringify({ id: r.id, folder: from }) }); load();
          } });
        }
      } else {
        if (key === d.from) return;
        const prop = opts.groupBy.slice(5), before = card.props[prop] ?? null;
        const value = key === "\u0000" ? "" : coerce(typeOf(prop), key);
        await kapi(`/api/kanban/card?id=${encodeURIComponent(d.id)}`, { method: "PATCH", body: JSON.stringify({ props: { [prop]: value } }) });
        undoStack.push({ type: "props", id: d.id, props: { [prop]: before ?? "" }, label: `'${card.title}' ${prop}` });
        toast(`${prop}: ${colLabel(key)}`, { action: "되돌리기", onAction: async () => {
          await kapi(`/api/kanban/card?id=${encodeURIComponent(d.id)}`, { method: "PATCH", body: JSON.stringify({ props: { [prop]: before ?? "" } }) }); load();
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
    if (opts.groupBy === "folder" && key) act("이름 바꾸기", () => renameColumn(key));
    act(opts.collapsed.includes(key) ? "펼치기" : "접기", () => toggleCollapse(key));
    act("숨기기", () => { opts.hiddenCols.push(key); save(); render(); toast(`'${colLabel(key)}' 열을 숨겼어요. 보기 옵션에서 다시 보이게 할 수 있어요`); });
    if (opts.groupBy === "folder") {
      if (doneKey() === key) act("완료 열 지정 해제", () => { opts.doneCol = false; save(); render(); });
      else act("완료 열로 지정", () => { opts.doneCol = key; opts.dimDone = true; save(); render(); });
    }
    placePop(pop, anchor);
  }
  function moveCol(key, d) {
    const cols = columns(), i = cols.indexOf(key);
    cols.splice(i, 1); cols.splice(i + d, 0, key);
    opts.colOrder = cols; save(); render();
  }
  async function renameColumn(key) {
    const name = prompt("열(폴더) 새 이름", key);
    if (name == null || !name.trim() || name.trim() === key) return;
    let nk;
    try { nk = (await kapi("/api/kanban/column/rename", { method: "POST", body: JSON.stringify({ old: key, new: name.trim() }) })).name; }
    catch (e) { toast(e.message); return; }
    // 열에 붙여 둔 색·한도·접기·숨김·순서·완료 열 지정을 새 이름으로 옮긴다
    const swap = (k) => (k === key ? nk : k);
    if (key in opts.colColors) { opts.colColors[nk] = opts.colColors[key]; delete opts.colColors[key]; }
    if (key in opts.wip) { opts.wip[nk] = opts.wip[key]; delete opts.wip[key]; }
    opts.collapsed = opts.collapsed.map(swap); opts.hiddenCols = opts.hiddenCols.map(swap); opts.colOrder = opts.colOrder.map(swap);
    if (opts.doneCol === key) opts.doneCol = nk;
    else if (opts.doneCol == null && doneKey() === key && !/완료|done/i.test(nk)) opts.doneCol = nk;   // 이름으로 자동 지정됐던 완료 열은 이름이 바뀌어도 유지
    const f = opts.filter.folder || "";
    if (f === key || f.startsWith(key + "/")) opts.filter.folder = nk + f.slice(key.length);
    save(); await load();
  }
  async function addColumn() {
    const name = prompt("새 열(폴더) 이름");
    if (!name) return;
    try { await kapi("/api/kanban/column", { method: "POST", body: JSON.stringify({ name }) }); await load(); }
    catch (e) { toast(e.message); }
  }
  // 새 카드: 누르자마자 세부 창 (제목·속성값·내용). 제목을 쓰고 닫으면 그때 파일이 만들어진다
  const presetKeys = () => (board?.propKeys || []).filter((k) => ["select", "multi"].includes(typeOf(k)));
  const defaultFolder = () => (opts.groupBy === "folder" ? document.querySelector(".kb-col:not(.collapsed)")?.dataset.key : null) ?? board.columns[0]?.key ?? "";
  function openNew(folder, preset = {}, { raw = false } = {}) {
    if (!board) return;
    const pre = { ...preset };
    if (!raw && opts.groupBy !== "folder" && folder !== undefined && folder !== null && !board.columns.some((c) => c.key === folder)) {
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
    $("#kb-group-lbl").textContent = isTable() ? "묶기" : "열 기준";
    $("#kb-new .lbl").textContent = isTable() || isMemo() ? "새 페이지" : "카드 추가";
    $("#kb-q").placeholder = isMemo() ? "하위 페이지 검색  ( / )" : isTable() ? "메모 검색  ( / )" : "카드 검색  ( / )";
    if (isTable()) gs.append(new Option("묶지 않음", "none"));
    gs.append(new Option("폴더별", "folder"));
    for (const k of board?.propKeys || []) gs.append(new Option(`${k}별`, `prop:${k}`));
    gs.value = opts.groupBy;
    const sb = $("#kb-sort-btn"), first = opts.sorts[0];
    sb.classList.toggle("on", !isManual());
    sb.querySelector(".lbl").textContent = isManual() ? "직접 정렬" : `${sortLabel(first.key)} ${first.dir === "desc" ? "↓" : "↑"}`;
    sb.querySelector(".badge").textContent = opts.sorts.length > 1 ? `+${opts.sorts.length - 1}` : "";
    if ($("#kb-q") !== document.activeElement) $("#kb-q").value = opts.filter.q;
    let chip = $("#kb-folder-chip");
    if (!chip) { chip = el("button", "kb-folder-chip"); chip.id = "kb-folder-chip"; chip.type = "button"; $("#kb-filter-btn").before(chip); }
    chip.hidden = !opts.filter.folder;
    chip.innerHTML = ""; chip.title = "폴더 거르기 끄기";
    if (opts.filter.folder) { chip.append(el("span", null, "▸ " + opts.filter.folder.split("/").map(colLabel).join(" › "))); chip.insertAdjacentHTML("beforeend", svg("i-x")); }
    chip.onclick = () => { opts.filter.folder = ""; save(); render(); renderTree(); };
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
  $("#kb-new").onclick = () => (isMemo() ? openNew(opts.filter.folder || "", {}, { raw: true }) : openNew(null));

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
    if (!isTable()) {
      segRow("카드 크기", "size", [["s", "작게"], ["m", "보통"], ["l", "크게"]]);
      range("미리보기 줄 수", "previewLines", 0, 10, 1, "줄");
      range("열 너비", "colWidth", 220, 440, 10, "px");
    }
    if (isTable()) {
      pop.append(el("div", "kb-pop-sub", "표에 보일 열 · ⠿ 를 끌어 순서 바꾸기"));
      const list = el("div", "kb-tcol-list");
      let dragC = null;
      for (const f of allTableFields()) {
        const shown = tableShown(f.key);
        const r = el("label", "kb-pop-row kb-tcol-row" + (shown ? "" : " off")); r.draggable = true;
        r.ondragstart = (e) => { dragC = f.key; r.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", f.label); };
        r.ondragend = () => { dragC = null; r.classList.remove("dragging"); };
        r.ondragover = (e) => { if (!dragC || dragC === f.key) return; e.preventDefault(); r.classList.add("over"); };
        r.ondragleave = () => r.classList.remove("over");
        r.ondrop = (e) => {
          e.preventDefault(); r.classList.remove("over"); if (!dragC || dragC === f.key) return;
          const keys = allTableFields().map((x) => x.key);
          moveTableCol(dragC, f.key, keys.indexOf(dragC) < keys.indexOf(f.key)); $("#kb-opt-btn").click();
        };
        const grip = el("span", "grip", "⠿"); grip.title = "끌어서 순서 바꾸기"; grip.setAttribute("aria-hidden", "true");
        const cb = document.createElement("input"); cb.type = "checkbox"; cb.className = "lp-check"; cb.checked = shown; cb.disabled = !!f.fixed;
        cb.setAttribute("aria-label", `${f.label} 열 보이기`);
        cb.onchange = () => { setTableShown(f.key, cb.checked); $("#kb-opt-btn").click(); };
        r.append(grip, cb, el("span", "g", f.glyph), el("span", "n", f.label));
        if (f.fixed) r.title = "제목 열은 늘 보여요";
        list.append(r);
      }
      pop.append(list);
      const all = el("div", "kb-tcol-acts");
      const showAll = el("button", "text-btn small-link", "모두 보이기"); showAll.type = "button";
      showAll.onclick = () => { opts.tableHidden = []; save(); render(); $("#kb-opt-btn").click(); };
      const resetO = el("button", "text-btn small-link", "순서 처음대로"); resetO.type = "button";
      resetO.onclick = () => { delete opts.tableOrder; save(); render(); $("#kb-opt-btn").click(); };
      all.append(showAll, resetO); pop.append(all);
    }
    // 속성 목록은 지금 보고 있는 폴더(와 그 하위 폴더)의 메모가 쓰는 것만 (보관함 전체의 속성이 다 깔리지 않게)
    const scopeKeys = (() => {
      const fo = opts.filter.folder || ""; if (!fo && !isMemo()) return board.propKeys;
      const used = new Set();
      // 메모 보기는 이 폴더 바로 안의 메모만 (하위 폴더까지 넣으면 보관함 대부분이 된다)
      const inScope = (f) => f === fo || (!isMemo() && f?.startsWith(fo + "/"));
      for (const c of board.cards) if (inScope(c.folder)) for (const k in c.props) used.add(k);
      return board.propKeys.filter((k) => used.has(k) || shownProps().includes(k));
    })();
    const cardProps = !isTable() && !isMemo();   // 메모 보기의 하위 페이지 칸에는 속성이 안 보이므로 고를 것도 없다
    if (cardProps) pop.append(el("div", "kb-pop-sub", "카드에 보일 속성"));
    const pr = el("div", "kb-chips");
    for (const k of scopeKeys) {
      const shown = shownProps().includes(k);
      const b = el("button", "kb-chip" + (shown ? " on" : ""), k); b.type = "button";
      b.onclick = () => {
        const cur = new Set(shownProps()); shown ? cur.delete(k) : cur.add(k);
        opts.showProps = [...cur]; save(); render(); $("#kb-opt-btn").click();
      };
      pr.append(b);
    }
    if (cardProps) pop.append(pr);   // 표는 위 '표에 보일 열' 에서
    if (scopeKeys.length) {
      pop.append(el("div", "kb-pop-sub", "속성 종류 · ⠿ 를 끌어 순서 바꾸기"));
      let dragK = null;
      for (const k of scopeKeys) {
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
    if (!isTable()) {   // 표에서는 위 '표에 보일 열'에서 고른다
      toggle("태그 보이기", "showTags");
      toggle("체크리스트 진행률 보이기", "showTasks");
      segRow("날짜", "showDate", [["mtime", "수정한 날"], ["ctime", "만든 날"], ["none", "숨김"]]);
    }
    toggle("폴더 이름 앞 번호·기호 숨기기", "stripPrefix");
    if (!isTable()) toggle("완료 열 카드 흐리게", "dimDone");
    if (isTable() && Object.keys(opts.colWidths).length) {
      const rw = el("button", "btn ghost small", "표 열 너비 처음대로"); rw.type = "button";
      rw.onclick = () => { opts.colWidths = {}; save(); render(); pop.hidden = true; };
      pop.append(rw);
    }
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
    pop.append(el("p", "hint", "폴더 경로 · 보기 형식(칸반·표·메모) · 메모 여는 방식은 사이드바 폴더의 ⋯ 에서 바꿔요"));
    pop.append(el("div", "kb-pop-sub", "옵시디언 보관함 ([[링크]] 검색 범위)"));
    const vRow = el("div", "kb-root-row");
    const vi = document.createElement("input"); vi.placeholder = "비우면 자동 (.obsidian 이 있는 폴더)"; vi.setAttribute("aria-label", "보관함 폴더 경로");
    loadPages().then((v) => { vi.value = v.vault || ""; });
    const vb = el("button", "btn ghost small", "적용"); vb.type = "button";
    vb.onclick = async () => {
      try { const r = await kapi("/api/kanban/vault", { method: "PUT", body: JSON.stringify({ vault: vi.value }) }); vi.value = r.vault; await loadPages(); toast(`보관함: 메모 ${vault.pages.length}개`); }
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
        if (idx === null) { opts.filter = { ...KB_DEFAULTS.filter }; opts.sorts = []; opts.groupBy = isTable() ? "none" : "folder"; }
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

  // ---------- 왼쪽 사이드바: 연결한 폴더 · 하위 폴더 · 메모 (노션 사이드바처럼) ----------
  let tree = [], openId = null, boardDrag = null;
  const treeExp = new Set(store.get("kbTreeOpen", []));
  const treeShown = () => store.get("kbTree", true);
  function setTree(on) { store.set("kbTree", on); $("#kanban").classList.toggle("tree-off", !on); renderBoards(); }
  $("#kanban").classList.toggle("tree-off", !treeShown());
  $("#kb-tree-hide").onclick = () => setTree(false);
  const TREE_W = 240, setTreeW = (w) => $("#kanban").style.setProperty("--kb-tree-w", `${Math.max(180, Math.min(480, w))}px`);
  setTreeW(Number(store.get("kbTreeW", TREE_W)) || TREE_W);
  {
    const rz = $("#kb-tree-rz");
    rz.onmousedown = (e) => {
      e.preventDefault();
      const x0 = e.clientX, w0 = $("#kb-tree").getBoundingClientRect().width;
      document.body.classList.add("kb-resizing");
      const mv = (ev) => setTreeW(w0 + ev.clientX - x0);
      const up = () => {
        removeEventListener("mousemove", mv); removeEventListener("mouseup", up); document.body.classList.remove("kb-resizing");
        const w = Math.round($("#kb-tree").getBoundingClientRect().width);
        if (w > 0) store.set("kbTreeW", w);   // 사이드바가 숨어 있을 때는 저장하지 않는다
      };
      addEventListener("mousemove", mv); addEventListener("mouseup", up);
    };
    rz.ondblclick = () => { setTreeW(TREE_W); store.set("kbTreeW", TREE_W); };
    rz.onkeydown = (e) => {   // 키보드: ← → 로 10px 씩
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const w = $("#kb-tree").getBoundingClientRect().width + (e.key === "ArrowRight" ? 10 : -10);
      setTreeW(w); store.set("kbTreeW", Math.max(180, Math.min(480, Math.round(w))));
    };
  }
  $("#kb-tree-add").onclick = (e) => { e.stopPropagation(); openBoardPop(null, $("#kb-tree-add")); };
  async function loadTree() {
    try { tree = (await api("/api/kanban/tree")).boards; } catch { return; }
    if (!store.get("kbTreeOpen", null) && boardId) treeExp.add(boardId + ":");   // 처음에는 지금 보드만 펼침
    renderTree();
  }
  const saveExp = () => store.set("kbTreeOpen", [...treeExp]);
  const ICON_FOLDER = '<svg class="ic" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
  const ICON_PAGE = '<svg class="ic" viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
  function renderTree() {
    const box = $("#kb-tree-body"); if (!box) return;
    const st = box.scrollTop; box.innerHTML = "";
    for (const b of tree) {
      const key = b.id + ":", open = treeExp.has(key), on = b.id === boardId && !opts.filter.folder && !openId;
      const row = treeRow(0, open, !!(b.folders.length || b.pages.length), VIEW_NAMES[b.view]?.[1] || "▥", b.name, "kb-tn-board" + (on ? " on" : "") + (b.exists ? "" : " missing"));
      row.title = `${b.name} · ${VIEW_NAMES[b.view]?.[0]} 보기`;
      row.querySelector(".tw").onclick = (e) => { e.stopPropagation(); toggleExp(key); };
      row.onclick = () => selectBoard(b.id);
      const m = el("button", "icon-btn tiny kb-tn-menu"); m.type = "button"; m.innerHTML = svg("i-more"); m.setAttribute("aria-label", `'${b.name}' 설정`);
      m.title = "이름 · 보기 형식 · 폴더 경로";
      m.onclick = (e) => { e.stopPropagation(); const bb = boards.find((x) => x.id === b.id); if (bb) openBoardPop(bb, m); };
      row.append(addBtn(b.id, "", b.name), m);
      // 끌어서 순서 바꾸기 (연결한 폴더끼리)
      row.draggable = true;
      row.ondragstart = (e) => { boardDrag = b.id; row.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", b.name); };
      row.ondragend = () => { boardDrag = null; box.querySelectorAll(".drop-before, .drop-after, .dragging").forEach((x) => x.classList.remove("drop-before", "drop-after", "dragging")); };
      row.ondragover = (e) => {
        if (!boardDrag || boardDrag === b.id) return;
        e.preventDefault();
        const r = row.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
        row.classList.toggle("drop-after", after); row.classList.toggle("drop-before", !after);
      };
      row.ondragleave = () => row.classList.remove("drop-before", "drop-after");
      row.ondrop = async (e) => {
        if (!boardDrag || boardDrag === b.id) return;
        e.preventDefault();
        const after = row.classList.contains("drop-after"), from = boards.findIndex((x) => x.id === boardDrag);
        let to = boards.findIndex((x) => x.id === b.id) + (after ? 1 : 0);
        if (from < to) to--;
        const id = boardDrag; boardDrag = null;
        try { boards = (await api(`/api/kanban/boards/${id}/move`, { method: "POST", body: JSON.stringify({ index: to }) })).boards; await loadTree(); renderBoards(); }
        catch (err) { toast(err.message); }
      };
      box.append(row);
      if (newFolderAt === key) box.append(newFolderRow(b.id, "", 1));
      if (open) treeKids(box, b.id, b, 1, b.view === "memo" ? rootName(b.id) : null);
    }
    box.scrollTop = st;
  }
  function treeRow(depth, open, hasKids, glyph, label, cls) {
    const r = el("div", "kb-tn " + cls); r.setAttribute("role", "treeitem"); r.tabIndex = 0;
    r.style.setProperty("--d", depth);
    const tw = el("span", "tw" + (hasKids ? "" : " none"), hasKids ? (open ? "▾" : "▸") : "");
    const g = el("span", "g"); g.innerHTML = glyph;
    r.append(tw, g, el("span", "n", label));
    if (hasKids) r.setAttribute("aria-expanded", String(open));
    r.onkeydown = (e) => {
      if (e.key === "Enter") { e.preventDefault(); r.click(); }
      if ((e.key === "ArrowRight" && !open) || (e.key === "ArrowLeft" && open)) { if (hasKids) { e.preventDefault(); tw.click(); } }
    };
    return r;
  }
  function treeKids(box, bid, node, depth, hideTitle = null) {
    const memoBoard = tree.find((x) => x.id === bid)?.view === "memo";
    for (const f of node.folders) {
      const key = `${bid}:${f.path}`, open = treeExp.has(key);
      const on = bid === boardId && opts.filter.folder === f.path && !openId;
      const r = treeRow(depth, open, !!(f.folders.length || f.pages.length), ICON_FOLDER, colLabel(f.name), "kb-tn-folder" + (on ? " on" : ""));
      r.title = f.path;
      r.querySelector(".tw").onclick = (e) => { e.stopPropagation(); toggleExp(key); };
      r.onclick = () => selectFolder(bid, f.path, key);
      r.append(addBtn(bid, f.path, colLabel(f.name)));
      box.append(r);
      if (newFolderAt === key) box.append(newFolderRow(bid, f.path, depth + 1));
      if (open) treeKids(box, bid, f, depth + 1, memoBoard ? f.name : null);
    }
    for (const pg of node.pages) {
      if (hideTitle !== null && pg.title === hideTitle) continue;   // 메모 보기: 폴더 페이지는 폴더 줄이 대신한다
      const r = treeRow(depth, false, false, ICON_PAGE, pg.title, "kb-tn-page" + (bid === boardId && openId === pg.id ? " on" : ""));
      r.onclick = () => openPage(bid, pg.id);
      box.append(r);
    }
  }
  // 사이드바 + : 이 폴더 안에 페이지 · 폴더 추가
  let newFolderAt = null;
  const rootName = (bid) => (boards.find((x) => x.id === bid)?.root || "").split(/[\\/]/).filter(Boolean).pop() || "";
  function addBtn(bid, path, label) {
    const a = el("button", "icon-btn tiny kb-tn-add"); a.type = "button"; a.innerHTML = svg("i-plus");
    a.title = `'${label}' 안에 페이지·폴더 추가`; a.setAttribute("aria-label", a.title);
    a.onclick = (e) => {
      e.stopPropagation();
      const pop = $("#kb-tree-pop"); pop.innerHTML = "";
      const item = (ic, t, fn) => { const b = el("button", "kb-pop-item kb-tree-pop-item"); b.type = "button"; b.innerHTML = ic; b.append(el("span", null, t)); b.onclick = () => { pop.hidden = true; fn(); }; pop.append(b); };
      item(ICON_PAGE, "페이지 추가", () => addPage(bid, path));
      item(ICON_FOLDER, "폴더 추가", () => { newFolderAt = `${bid}:${path}`; treeExp.add(newFolderAt); saveExp(); renderTree(); });
      placePop(pop, a, true);
    };
    return a;
  }
  function newFolderRow(bid, parent, depth) {
    const r = el("div", "kb-tn kb-tn-new"); r.style.setProperty("--d", depth);
    const g = el("span", "g"); g.innerHTML = ICON_FOLDER;
    const i = document.createElement("input"); i.className = "kb-tn-input"; i.placeholder = "새 폴더 이름 · Enter"; i.setAttribute("aria-label", "새 폴더 이름");
    r.append(el("span", "tw none"), g, i);
    let busy = false;
    const finish = async (ok) => {
      if (busy) return; busy = true;
      const name = i.value.trim(); newFolderAt = null;
      if (ok && name) {
        try {
          const r2 = await api(`/api/kanban/column?board=${encodeURIComponent(bid)}`, { method: "POST", body: JSON.stringify({ name, parent }) });
          treeExp.add(`${bid}:${r2.name}`); saveExp();
          if (bid === boardId) await load();
          await loadTree(); toast(`'${name}' 폴더를 만들었어요`);
          return;
        } catch (err) { toast(err.message); }
      }
      renderTree();
    };
    i.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); finish(true); } if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); } };
    i.onblur = () => finish(true);
    setTimeout(() => i.focus(), 0);
    return r;
  }
  async function addPage(bid, path) {
    await closeCard();
    if (bid !== boardId) await switchBoard(bid);
    treeExp.add(`${bid}:${path}`); saveExp();
    openNew(path, {}, { raw: true });
  }

  function toggleExp(key) { treeExp.has(key) ? treeExp.delete(key) : treeExp.add(key); saveExp(); renderTree(); }
  async function selectBoard(bid) {
    await closeCard();
    await switchBoard(bid);
    if (opts.filter.folder) { opts.filter.folder = ""; save(); }
    render(); renderTree();
  }
  // 폴더를 누르면: 표는 그 폴더(와 안쪽)만 보이게, 칸반은 그 열로 이동
  async function selectFolder(bid, path, key) {
    await closeCard();
    await switchBoard(bid);
    const top = path.split("/")[0];
    if (!isTable() && !isMemo() && opts.groupBy === "folder" && !path.includes("/")) {
      if (opts.filter.folder) { opts.filter.folder = ""; save(); render(); }
      const col = [...document.querySelectorAll(".kb-col")].find((c) => c.dataset.key === top);
      if (col) { col.scrollIntoView({ behavior: "smooth", inline: "start", block: "nearest" }); col.classList.add("flash"); setTimeout(() => col.classList.remove("flash"), 900); }
    } else { opts.filter.folder = path; save(); render(); }
    renderTree();
  }
  async function openPage(bid, id) {
    if (bid !== boardId) await switchBoard(bid);
    await openCard(id);
  }
  // 열려 있는 메모를 닫고(저장까지) 기다린다
  async function closeCard() {
    const d = $("#kb-dlg");
    if (d.open) { const closed = new Promise((r) => d.addEventListener("close", r, { once: true })); d.close(); await closed; }
    await savePromise;
  }
  // 메모: 노션처럼 전체 페이지(기본) 또는 팝업
  // 팝업 폴더에서도 '전체 페이지로 보기'를 누르면 그 메모만 전체 페이지로 (닫으면 다시 팝업)
  let forcePage = false;
  const pageMode = () => forcePage || (board?.open || "popup") === "page";   // 연결한 폴더마다 정한다
  $("#kb-main").append($("#kb-dlg"));
  function renderCrumb(c) {
    const nav = $("#kb-crumb"); nav.innerHTML = "";
    const b = boards.find((x) => x.id === boardId);
    const seg = (label, fn) => { const x = el("button", "kb-crumb-i", label); x.type = "button"; x.onclick = fn; nav.append(x); };
    const sep = () => nav.append(el("span", "sep", "/"));
    seg(b?.name || "보드", () => selectBoard(boardId));
    if (c.folder === null) { sep(); nav.append(el("span", "kb-crumb-i plain", c.vaultPath || "보관함")); }
    else if (c.folder) {
      const parts = c.folder.split("/");
      parts.forEach((p, i) => { sep(); const path = parts.slice(0, i + 1).join("/"); seg(colLabel(p), () => selectFolder(boardId, path, `${boardId}:${path}`)); });
    }
    sep(); nav.append(el("span", "kb-crumb-i plain cur", c.title || "새 메모"));
  }

  // ---------- 메모 보기: 폴더를 노션 페이지처럼 ----------
  // 폴더와 같은 이름의 메모(폴더 페이지)가 대시보드. 그 아래에 하위 폴더 · 페이지
  const ICON_EDIT = '<svg class="ic" viewBox="0 0 24 24"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg>';
  const noteCache = new Map();   // id → 전체 내용 (수정 시각이 같으면 다시 읽지 않는다)
  function folderNoteId(folder) {
    const base = folder ? folder.split("/").pop() : rootName(boardId);
    return (folder ? folder + "/" : "") + base + ".md";
  }
  function memoGo(path) { opts.filter.folder = path; memoLimit = ITEM_STEP; save(); render(); renderTree(); $("#kb-board").scrollTop = 0; }
  function renderMemo(host) {
    const folder = opts.filter.folder || "";
    const b = boards.find((x) => x.id === boardId);
    const page = el("article", "kb-memo");
    // 경로
    const crumb = el("nav", "kb-memo-crumb"); crumb.setAttribute("aria-label", "위치");
    const go = (label, path, cur) => { const x = el("button", "kb-crumb-i" + (cur ? " cur" : ""), label); x.type = "button"; x.onclick = () => memoGo(path); crumb.append(x); };
    go(b?.name || "보드", "", !folder);
    if (folder) {
      const parts = folder.split("/");
      parts.forEach((p, i) => { crumb.append(el("span", "sep", "/")); go(colLabel(p), parts.slice(0, i + 1).join("/"), i === parts.length - 1); });
    }
    // 맨 위 줄: 경로 | 찾기 · 목차 · 편집 (스크롤해도 위에 붙어 있고, 오른쪽 목차의 '목차' 머리와 같은 줄)
    const bar = el("div", "kb-memo-bar");
    bar.append(crumb);
    page.append(bar);
    // 제목 + 편집
    const noteId = folderNoteId(folder), note = board.cards.find((c) => c.id === noteId);
    const head = el("div", "kb-memo-head");
    head.append(el("h1", "kb-memo-title", folder ? colLabel(folder.split("/").pop()) : (b?.name || rootName(boardId))));
    if (note) {
      const fb = el("button", "btn ghost small kb-vfind-btn"); fb.type = "button"; fb.innerHTML = `${svg("i-search")}<span>찾기</span>`;
      fb.title = "이 페이지 내용에서 찾기 (Ctrl+F)"; fb.onclick = () => viewFindOpen();
      const ed = el("button", "btn ghost small"); ed.type = "button"; ed.innerHTML = `${ICON_EDIT}<span>편집</span>`;
      ed.title = "이 폴더 페이지 고치기 (본문을 두 번 눌러도 돼요)"; ed.onclick = () => openCard(noteId);
      const tb = el("button", "btn ghost small kb-vtoc-btn"); tb.type = "button"; tb.hidden = true;   // 제목 줄이 있을 때만
      tb.innerHTML = '<svg class="ic" viewBox="0 0 24 24"><path d="M5 7h14M5 12h9M5 17h14"/></svg><span>목차</span>';
      tb.onclick = () => tocToggle(!toc.open);
      const acts = el("div", "kb-memo-acts"); acts.append(fb, tb, ed);
      bar.append(acts);
    }
    page.append(head);
    const bodyBox = el("div", "kb-memo-body");
    page.append(bodyBox);
    if (vf.bar && !vf.bar.hidden) { bar.after(vf.bar); vf.root = null; }   // 페이지를 새로 그려도 찾기 칸은 그대로 (Enter 로 다시 찾기)
    if (note) fillNote(bodyBox, note);
    else {
      const empty = el("div", "kb-memo-empty");
      empty.append(el("p", null, "이 폴더의 페이지가 아직 없어요. 자주 여는 링크, 할 일, 메모를 모아 두는 대시보드로 써 보세요"));
      const mk = el("button", "btn ghost small"); mk.type = "button"; mk.innerHTML = `${svg("i-plus")}<span>폴더 페이지 만들기</span>`;
      mk.onclick = async () => {
        try {
          const base = noteId.split("/").pop().replace(/\.md$/, "");
          const r = await kapi("/api/kanban/card", { method: "POST", body: JSON.stringify({ folder, title: base, templateKeys: [], content: "" }) });
          await load(); openCard(r.id);
        } catch (err) { toast(err.message); }
      };
      empty.append(mk);
      bodyBox.append(empty);
    }
    // 하위 폴더 · 페이지
    const subs = board.columns.map((c) => c.key).filter((k) => k && (folder ? k.startsWith(folder + "/") && !k.slice(folder.length + 1).includes("/") : !k.includes("/")));
    const pages = board.cards.filter((c) => c.folder === folder && c.id !== noteId && passes(c))
      .sort((x, y) => x.title.localeCompare(y.title, "ko", { numeric: true }));
    const sec = el("section", "kb-memo-subs");
    const closed = (opts.subsClosed || []).includes(folder);
    const sh = el("div", "kb-memo-subs-head");
    const tg = el("button", "kb-memo-subs-toggle"); tg.type = "button"; tg.setAttribute("aria-expanded", String(!closed));
    tg.title = closed ? "하위 페이지 펼치기" : "하위 페이지 접기";
    tg.append(el("span", "chev", closed ? "▸" : "▾"), el("h2", null, "하위 페이지"), el("span", "kb-col-count", String(subs.length + pages.length)));
    tg.onclick = () => { const set = new Set(opts.subsClosed || []); closed ? set.delete(folder) : set.add(folder); opts.subsClosed = [...set]; save(); render(); };
    sh.append(tg);
    sec.classList.toggle("closed", closed);
    const addP = el("button", "text-btn small-link"); addP.type = "button"; addP.textContent = "+ 페이지"; addP.onclick = () => openNew(folder, {}, { raw: true });
    const addF = el("button", "text-btn small-link"); addF.type = "button"; addF.textContent = "+ 폴더";
    addF.onclick = () => { newFolderAt = `${boardId}:${folder}`; treeExp.add(newFolderAt); saveExp(); if (!treeShown()) setTree(true); renderTree(); };
    sh.append(addP, addF);
    sec.append(sh);
    const grid = el("div", "kb-memo-grid");
    // 하위 폴더마다 메모 수: 카드를 한 번만 훑어 센다 (메모가 수천 개인 폴더)
    const counts = new Map(), pre = folder ? folder + "/" : "";
    for (const c of board.cards) {
      if (!c.folder || (pre && !c.folder.startsWith(pre))) continue;
      const rest = c.folder.slice(pre.length), top = pre + rest.split("/")[0];
      counts.set(top, (counts.get(top) || 0) + 1);
    }
    let left = memoLimit;
    const shownSubs = subs.slice(0, left); left -= shownSubs.length;
    const shownPages = left > 0 ? pages.slice(0, left) : [];
    for (const k of shownSubs) {
      const n = counts.get(k) || 0;
      const it = el("button", "kb-memo-item folder"); it.type = "button";
      const g = el("span", "g"); g.innerHTML = ICON_FOLDER;
      it.append(g, el("span", "t", colLabel(k.split("/").pop())), el("span", "m", `메모 ${n}개`));
      it.onclick = () => memoGo(k);
      grid.append(it);
    }
    for (const c of shownPages) {
      const it = el("button", "kb-memo-item"); it.type = "button";
      const g = el("span", "g"); g.innerHTML = ICON_PAGE;
      it.append(g, el("span", "t", c.title));
      const pv = previewText(c.preview); if (pv) it.append(el("span", "p", pv));
      it.append(el("span", "m", `${fmtDate(c.modified.replace("T", " "))} 수정`));
      it.onclick = () => openCard(c.id);
      grid.append(it);
    }
    if (!subs.length && !pages.length) grid.append(el("p", "hint", opts.filter.q ? "검색에 맞는 페이지가 없어요" : "아직 하위 페이지가 없어요"));
    sec.append(grid);
    const total = subs.length + pages.length, shown = shownSubs.length + shownPages.length;
    if (shown < total) sec.append(moreBtn("kb-memo-more", shown, total, ITEM_STEP, () => { memoLimit += ITEM_STEP; render(); }));
    page.append(sec);
    // 본문 | 목차 (목차는 제목 줄이 있을 때만, fillNote 가 채운다)
    const wrap = el("div", "kb-memo-wrap");
    const aside = el("aside", "kb-toc kb-vtoc"); aside.setAttribute("aria-label", "목차"); aside.hidden = true;
    const rz = el("div", "kb-toc-rz"); rz.setAttribute("role", "separator"); rz.setAttribute("aria-label", "목차 너비 조절"); rz.tabIndex = 0; rz.title = "끌어서 너비 조절";
    const th = el("div", "kb-toc-head"); th.append(el("span", null, "목차"));
    const tx = el("button", "icon-btn"); tx.type = "button"; tx.title = "목차 숨기기"; tx.setAttribute("aria-label", "목차 숨기기"); tx.innerHTML = svg("i-x");
    tx.onclick = () => tocToggle(false);
    th.append(tx);
    aside.append(rz, th, el("nav", "kb-toc-list"));
    tocResizer(rz);
    wrap.append(page, aside);
    host.append(wrap);
    tocApply();
  }
  let noteShown = { id: null, md: null };   // 지금 보고 있는 폴더 페이지와 그 본문
  async function fillNote(box, note) {
    let full = noteCache.get(note.id);
    if (!full || full.mtime !== note.mtime) {
      box.append(el("p", "kb-muted", "불러오는 중…"));
      try { full = { ...(await kapi(`/api/kanban/card?id=${encodeURIComponent(note.id)}`)), mtime: note.mtime }; noteCache.set(note.id, full); }
      catch (err) { box.innerHTML = ""; box.append(el("p", "err", err.message)); return; }
      if (!box.isConnected) return;
    }
    // 같은 페이지를 다시 그릴 때(체크 · 새로고침)는 펼쳐 둔 토글을 그대로 둔다. 다른 페이지로 갔다 오면 모두 접힘
    const keep = noteShown.id === note.id && noteShown.md ? tgOpened(noteShown.md) : new Set();
    box.innerHTML = "";
    const props = Object.entries(full.props).filter(([k, v]) => !SYS_KEYS.includes(k) && !empty(v));
    if (props.length) {
      const pt = el("div", "kb-memo-props");
      for (const [k, v] of props) {
        const t = typeOf(k), val = el("span", "v");
        if (t === "select" || t === "multi") for (const x of listOf(v)) val.append(optChip(k, x));
        else if (t === "checkbox") val.textContent = truthy(v) ? "✓" : "—";
        else if (t === "url" && safeUrl(v)) { const a = el("a", null, String(v)); a.href = safeUrl(v); a.target = "_blank"; a.rel = "noopener"; val.append(a); }
        else val.textContent = t === "date" ? fmtDate(v) : propStr(v);
        pt.append(el("span", "k", k), val);
      }
      box.append(pt);
    }
    const md = el("div", "kb-memo-md kb-body-view");
    md.innerHTML = full.body.trim() ? mdToHtml(full.body, full.folder) : '<p class="kb-muted">비어 있어요. 편집을 눌러 써 보세요</p>';
    tgRestore(md, keep);
    noteShown = { id: note.id, md };
    md.title = "두 번 누르면 편집";
    md.ondblclick = (e) => { if (!e.target.closest("a, input, button, .kb-wiki, .kb-file")) openCard(note.id); };
    md.onclick = (e) => {
      const fl = e.target.closest(".kb-file");
      if (fl) { e.preventDefault(); openFile(fileOf(fl), full.folder, e.shiftKey); return; }
      const w = e.target.closest(".kb-wiki"); if (w) { e.preventDefault(); openByTitle(w.dataset.t || w.textContent); }
    };
    // 체크리스트: 눌러서 바로 체크 (파일에 저장)
    md.onchange = async (e) => {
      const box2 = e.target.closest("input[type=checkbox][data-line]"); if (!box2) return;
      const lines = full.body.split("\n"), n = Number(box2.dataset.line);
      lines[n] = lines[n].replace(/\[( |x|X)\]/, box2.checked ? "[x]" : "[ ]");
      const body = lines.join("\n"), content = full.content.slice(0, full.content.length - full.body.length) + body;
      try {
        const r = await kapi(`/api/kanban/card?id=${encodeURIComponent(note.id)}`, { method: "PATCH", body: JSON.stringify({ content }) });
        undoStack.push({ type: "restore", token: r.token, label: "체크리스트" });
        full.body = body; full.content = content;
      } catch (err) { toast(err.message); box2.checked = !box2.checked; }
      load({ quiet: true });
    };
    box.append(md);
    requestAnimationFrame(() => vtocBuild(md));   // 저장본이 있으면 이 함수가 페이지(목차 칸)가 붙기 전에 끝나므로 한 박자 뒤에
  }

  // ---------- 보기 화면에서 찾기 (Ctrl+F): 편집기를 열지 않고 보이는 글에서 ----------
  // 글자에 <mark> 를 끼워 넣지 않고 CSS Highlight(범위만 칠하기)로 칠한다 → 긴 메모도 화면을 다시 그리지 않아 빠르다
  const vf = { bar: null, q: null, n: null, hits: [], i: -1, root: null, sig: "", t: 0 };
  const canHL = typeof Highlight === "function" && !!globalThis.CSS?.highlights;
  const viewRoot = () => { const m = document.querySelector("#kanban .kb-memo-md"); return m && m.isConnected && m.getClientRects().length ? m : null; };
  function viewFindBar() {
    if (vf.bar) return vf.bar;
    const bar = el("div", "kb-find kb-vfind"); bar.setAttribute("role", "search"); bar.setAttribute("aria-label", "페이지에서 찾기");
    const q = el("input"); q.type = "text"; q.placeholder = "이 페이지에서 찾기"; q.autocomplete = "off"; q.setAttribute("aria-label", "찾을 글자");
    const n = el("span", "kb-find-count"); n.setAttribute("aria-live", "polite");
    const btn = (label, title, fn) => { const b = el("button", "icon-btn", label); b.type = "button"; b.title = title; b.setAttribute("aria-label", title); b.onclick = fn; return b; };
    const x = btn("", "닫기 (Esc)", () => viewFindClose()); x.innerHTML = svg("i-x");
    bar.append(q, n, btn("▲", "이전 (Shift+Enter)", () => viewFindGo(-1)), btn("▼", "다음 (Enter)", () => viewFindGo(1)), x);
    q.addEventListener("input", () => { clearTimeout(vf.t); vf.t = setTimeout(() => { vf.t = 0; viewFindRun(); }, 150); });
    q.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); viewFindClose(); return; }
      if (e.key !== "Enter") return;
      e.preventDefault();
      if (vf.t || vf.root !== viewRoot()) { clearTimeout(vf.t); vf.t = 0; viewFindRun(); if (e.shiftKey) viewFindGo(-1); return; }
      viewFindGo(e.shiftKey ? -1 : 1);
    });
    vf.bar = bar; vf.q = q; vf.n = n;
    return bar;
  }
  function viewFindOpen() {
    const root = viewRoot(); if (!root) return;
    const bar = viewFindBar(), page = root.closest(".kb-memo");
    if (bar.parentElement !== page) page.querySelector(".kb-memo-bar").after(bar);   // 맨 위 줄 바로 아래에 붙어 있게 (스크롤해도 보임)
    bar.hidden = false;
    const sel = String(getSelection() || "").trim();
    if (sel && !sel.includes("\n") && sel.length < 80) vf.q.value = sel;
    vf.q.focus(); vf.q.select();
    viewFindRun();
  }
  function viewFindClear() {
    if (canHL) { CSS.highlights.delete("kb-find-hit"); CSS.highlights.delete("kb-find-cur"); }
    vf.hits = []; vf.i = -1; vf.n.textContent = "";
  }
  function viewFindClose() { if (vf.bar) { vf.bar.hidden = true; viewFindClear(); vf.root = null; } }
  function viewFindRun() {
    viewFindClear();
    const root = viewRoot(), q = vf.q.value.trim().toLowerCase();
    vf.root = root;
    if (!root || !q) return;
    // 보이는 글자 조각을 한 줄로 이어 붙여서 찾고, 찾은 위치를 다시 조각(글자 노드) 위치로 바꾼다
    const nodes = [], starts = [];
    let text = "";
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let nd = w.nextNode(); nd; nd = w.nextNode()) { starts.push(text.length); nodes.push(nd); text += nd.nodeValue; }
    text = text.toLowerCase();
    const at = (pos) => {   // pos 가 들어 있는 글자 노드 (이분 탐색)
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; }
      return [nodes[lo], pos - starts[lo]];
    };
    for (let p = text.indexOf(q); p >= 0; p = text.indexOf(q, p + q.length)) {
      const r = document.createRange();
      const [sn, so] = at(p), [en, eo] = at(p + q.length - 1);
      r.setStart(sn, so); r.setEnd(en, eo + 1);
      vf.hits.push(r);
    }
    if (!vf.hits.length) { vf.n.textContent = "없음"; return; }
    if (canHL) CSS.highlights.set("kb-find-hit", new Highlight(...vf.hits));
    // 지금 보이는 곳 아래의 첫 번째부터
    const top = root.closest(".kb-board")?.getBoundingClientRect().top ?? 0;
    const first = vf.hits.findIndex((r) => r.getBoundingClientRect().bottom > top + 80);
    vf.i = (first < 0 ? 0 : first) - 1;
    viewFindGo(1);
  }
  function viewFindGo(step) {
    if (!vf.hits.length) return;
    if (vf.root !== viewRoot()) { viewFindRun(); return; }   // 페이지가 새로 그려졌으면 다시 찾기
    vf.i = (vf.i + step + vf.hits.length) % vf.hits.length;
    const r = vf.hits[vf.i];
    // 접힌 콜아웃(<details>) 안이면 펼친다
    for (let d = r.startContainer.parentElement?.closest("details"); d; d = d.parentElement?.closest("details")) d.open = true;
    tgReveal(r.startContainer.parentElement);
    if (canHL) CSS.highlights.set("kb-find-cur", new Highlight(r));
    r.startContainer.parentElement?.scrollIntoView({ block: "center" });
    vf.n.textContent = `${vf.i + 1} / ${vf.hits.length}`;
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
    if (document.body.dataset.view === "kanban" && (e.ctrlKey || e.metaKey) && (e.key === "\\" || e.code === "Backslash")) { e.preventDefault(); setTree(!treeShown()); return; }
    if (document.body.dataset.view !== "kanban" || document.querySelector("dialog[open]")) return;
    // Ctrl+F: 메모 보기(페이지)에서는 그 내용에서 찾기
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === "f" || e.key === "F") && viewRoot()) { e.preventDefault(); viewFindOpen(); return; }
    if (e.target.closest("input, textarea, select")) return;
    if (e.key === "/") { e.preventDefault(); $("#kb-q").focus(); }
    // Alt+1 … Alt+9: 연결한 폴더 탭 바꾸기
    if (e.altKey && !e.ctrlKey && /^Digit[1-9]$/.test(e.code)) { const b = boards[Number(e.code.slice(5)) - 1]; if (b) { e.preventDefault(); switchBoard(b.id); } }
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
    await closeCard();
    let c;
    try { c = await kapi(`/api/kanban/card?id=${encodeURIComponent(id)}`); } catch (e) { toast(e.message); return; }
    fillCard(c);
  }
  function fillCard(c) {
    if (typeof findBox !== "undefined" && !findBox.hidden) { findBox.hidden = true; findQ.value = ""; findClear(); }
    cur = c;
    $("#kb-dlg").classList.toggle("is-new", !!c.isNew);
    kf.title.value = c.title;
    const fs = kf.folder; fs.innerHTML = "";
    if (c.folder === null) {   // 보드 밖(보관함) 메모
      fs.append(new Option(c.vaultPath || "보관함", "")); fs.disabled = true;
    } else {
      fs.disabled = false;
      for (const col of board.columns) fs.append(new Option(colLabel(col.key) + (opts.stripPrefix && col.key && colLabel(col.key) !== col.key ? `  (${col.key})` : ""), col.key));
      if (!board.columns.some((x) => x.key === c.folder)) fs.append(new Option(c.folder ? c.folder.split("/").map(colLabel).join(" / ") : "(맨 위)", c.folder));
      fs.value = c.folder;
    }
    loadPages();
    propRows = Object.entries(c.props).filter(([k]) => !SYS_KEYS.includes(k)).map(([k, v]) => ({ k, val: v, orig: true }));
    // 같은 폴더 메모들의 속성을 빈칸으로 보여 주기만 한다 (auto). 값을 넣지 않으면 파일에 쓰지 않는다
    for (const k of folderKeys(c.folder)) if (!propRows.some((r) => r.k === k)) propRows.push({ k, val: "", orig: false, auto: true });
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
    const dlg = $("#kb-dlg");
    dlg.classList.toggle("page", pageMode());
    // 전체 페이지: 위 머리줄(경로·단추)이 늘 붙어 있으므로 편집 도구 막대는 그 바로 아래에 붙인다 (머리줄 높이는 경로 길이에 따라 바뀜)
    if (!dlg._headObs) {
      const head = dlg.querySelector(".dlg-head");
      dlg._headObs = new ResizeObserver(() => dlg.style.setProperty("--kb-head-h", `${head.offsetHeight}px`));
      dlg._headObs.observe(head);
    }
    dlg.querySelector(".hint-inline").textContent = pageMode() ? "뒤로·Esc 로 닫거나 다른 메모를 열면 저장돼요" : "Esc·바깥 클릭으로 닫으면 저장돼요";
    if (!dlg.open) { if (pageMode()) dlg.show(); else dlg.showModal(); }
    dlg.scrollTop = 0;
    openId = c.id; renderCrumb(c); renderTree();
    setBody(c.body);
    curOrig = snapshot();
    $("#kb-expand").hidden = pageMode() || !!c.isNew;
    tocBuild();
    setTimeout(() => (c.isNew ? kf.title.focus() : mde ? mde.codemirror.focus() : kf.body.focus()), 30);
  }
  let propDrag = null;
  async function savePropOrder(keys) {
    const all = [...keys.filter((k) => board.propKeys.includes(k)), ...board.propKeys.filter((k) => !keys.includes(k))];
    board.propKeys = all; render();
    try { await kapi("/api/kanban/proporder", { method: "PUT", body: JSON.stringify({ keys: all }) }); } catch (e) { toast(e.message); }
  }
  const known = (k) => !!k && (board.propKeys.includes(k) || !!board.schema?.[k]);
  // 같은 폴더의 메모들이 쓰는 속성만 (성격이 다른 폴더의 속성까지 빈칸으로 깔리지 않게). 순서는 보드의 속성 순서
  function folderKeys(folder) {
    const used = new Set();
    for (const cd of board.cards) if (cd.folder === folder) for (const k of Object.keys(cd.props || {})) used.add(k);
    return board.propKeys.filter((k) => used.has(k));
  }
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
      const k = document.createElement("input"); k.value = r.k; k.className = "k"; k.setAttribute("aria-label", "속성 이름");
      // 이미 있는 속성(이 메모나 보드에 있는 것): 이름을 바꾸면 보드의 모든 메모에서 바꾼다 (노션처럼). 새로 추가한 줄은 그냥 이름 입력
      const boardKey = r.orig || (r.k && board.propKeys.includes(r.k)) ? r.k : null;
      if (boardKey) k.title = "이름을 바꾸면 이 보드의 모든 메모에서 바뀌어요";
      k.oninput = () => { if (!boardKey) r.k = k.value; };
      k.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); k.blur(); } else if (e.key === "Escape" && boardKey && k.value !== boardKey) { e.preventDefault(); e.stopPropagation(); k.value = boardKey; k.blur(); } };
      k.onchange = async () => {
        if (!boardKey) { if (!r.type && known(r.k.trim())) renderPropRows(); return; }
        const nk = k.value.trim();
        if (!nk || nk === boardKey) { k.value = boardKey; return; }
        try {
          const res = await kapi("/api/kanban/prop/rename", { method: "POST", body: JSON.stringify({ old: boardKey, new: nk }) });
          r.k = nk;
          // 열려 있는 메모도 새 이름 기준으로 (닫을 때 예전 이름으로 되돌려 저장하지 않게)
          if (cur && !cur.isNew && cur.props && boardKey in cur.props) {
            try { const fresh = await kapi(`/api/kanban/card?id=${encodeURIComponent(cur.id)}`); cur.content = fresh.content; cur.props = fresh.props; cur.body = fresh.body; } catch {}
          }
          board.propKeys = board.propKeys.map((x) => (x === boardKey ? nk : x));
          if (board.schema?.[boardKey]) { board.schema[nk] = board.schema[boardKey]; delete board.schema[boardKey]; }
          for (const row of propRows) if (row !== r && row.k === boardKey) row.k = nk;
          toast(`'${boardKey}' → '${nk}' 이름을 바꿨어요 (메모 ${res.count}개)`);
          renderPropRows(); load();
        } catch (err) { toast(err.message); k.value = boardKey; }
      };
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
        else if (t === "date") {   // 숫자만 쳐도 2026-11-01 로 · 달력에서 고르기 · 한 번에 지우기
          const f = dateField(propStr(r.val), (val) => set(val));
          v = f.input; v.classList.add("v");
          v.setAttribute("aria-label", `${r.k || "속성"} 값`);
          row.append(tb, k, f.wrap);
          const x0 = el("button", "icon-btn tiny"); x0.type = "button"; x0.innerHTML = svg("i-x"); x0.setAttribute("aria-label", "속성 지우기"); x0.title = "속성 지우기";
          x0.onclick = () => { r.deleted = true; renderPropRows(); };
          row.append(x0); box.append(row);
          return;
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
    p.className = "kb-pop kb-dlg-pop"; p.innerHTML = ""; return p;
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
      try { await kapi(`/api/kanban/card?id=${encodeURIComponent(c.id)}`, { method: "PATCH", body: JSON.stringify({ props: { [k]: strip(c.props[k]) } }) }); c.props[k] = strip(c.props[k]); }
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
  async function loadPages() { try { vault = await kapi("/api/kanban/pages"); } catch {} return vault; }
  // ---------- 형광펜 (==글자==) ----------
  function toggleMark(ed, mk = "==") {
    const cm = ed.codemirror, from = cm.getCursor("from"), to = cm.getCursor("to"), sel = cm.getSelection(), k = mk.length;
    const before = cm.getRange({ line: from.line, ch: Math.max(0, from.ch - k) }, from), after = cm.getRange(to, { line: to.line, ch: to.ch + k });
    if (sel.length > 2 * k && sel.startsWith(mk) && sel.endsWith(mk)) cm.replaceSelection(sel.slice(k, -k), "around");
    else if (before === mk && after === mk) cm.operation(() => {
      cm.replaceRange("", to, { line: to.line, ch: to.ch + k });
      cm.replaceRange("", { line: from.line, ch: from.ch - k }, from);
    });
    else if (!sel) { cm.replaceSelection(mk + mk); const c = cm.getCursor(); cm.setCursor({ line: c.line, ch: c.ch - k }); }
    else { cm.replaceSelection(mk + sel + mk); cm.setSelection({ line: from.line, ch: from.ch + k }, from.line === to.line ? { line: to.line, ch: to.ch + k } : to); }
    cm.focus();
  }
  // ---------- 콜아웃 (> [!important]) : 넣기 · 종류 바꾸기 · 접기 · 풀기 ----------
  const CO_TYPES = [["note", "노트"], ["info", "정보"], ["important", "중요"], ["tip", "팁"], ["success", "완료"], ["question", "질문"],
    ["warning", "주의"], ["danger", "위험"], ["bug", "버그"], ["example", "예시"], ["quote", "인용"], ["abstract", "요약"], ["todo", "할 일"]];
  // 커서가 있는 인용 덩어리 (이어진 > 줄). 첫 줄이 [!종류] 면 콜아웃
  function quoteBlockAt(cm) {
    const { QUOTE, CO_HEAD } = LiveMD, isQ = (l) => QUOTE.test(cm.getLine(l));
    const isHead = (l) => { const q = cm.getLine(l).match(QUOTE); return !!q && CO_HEAD.test(cm.getLine(l).slice(q[0].length)); };
    const c = cm.getCursor().line; if (!isQ(c)) return null;
    let a = c; while (!isHead(a) && a > 0 && isQ(a - 1)) a--;
    let b = c; while (b + 1 < cm.lineCount() && isQ(b + 1) && !isHead(b + 1)) b++;
    const t = cm.getLine(a), q = t.match(QUOTE), hd = t.slice(q[0].length).match(CO_HEAD);
    return { a, b, q, hd, hdAt: q[0].length };
  }
  function calloutMenu(ed) {
    const cm = ed.codemirror, blk = quoteBlockAt(cm), pop = dlgPop();
    const curType = blk?.hd ? blk.hd[1].toLowerCase() : null;
    pop.classList.add("kb-co-pop");
    pop.append(el("div", "kb-pop-sub", blk?.hd ? "콜아웃 종류 바꾸기" : "콜아웃 넣기"));
    const grid = el("div", "kb-co-grid");
    for (const [type, ko] of CO_TYPES) {
      const c = LiveMD.callout(type), b = el("button", `kb-pop-item kb-co-item co-${c.fam}` + (type === curType ? " on" : "")); b.type = "button";
      b.innerHTML = c.icon; b.append(el("span", null, ko));
      b.title = `[!${type}]`;
      b.onclick = () => { pop.hidden = true; setCallout(cm, type); };
      grid.append(b);
    }
    pop.append(grid);
    if (blk?.hd) {
      const fold = el("button", "kb-pop-item", blk.hd[2] === "-" ? "처음부터 펼쳐 두기" : "처음엔 접어 두기 (제목만 보이게)"); fold.type = "button";
      fold.onclick = () => { pop.hidden = true; editHead(cm, blk, (hd) => `[!${hd[1]}]${hd[2] === "-" ? "" : "-"} `); };
      const un = el("button", "kb-pop-item", "콜아웃 풀기 (보통 글로)"); un.type = "button";
      un.onclick = () => { pop.hidden = true; unCallout(cm, blk); };
      pop.append(fold, un);
    }
    pop.append(el("p", "hint", "제목은 [!종류] 뒤에 쓰면 돼요. 내용은 > 로 시작하는 줄이에요"));
    placePop(pop, ed.toolbarElements?.callout || cm.getWrapperElement(), true);
  }
  function editHead(cm, blk, fn) {
    const t = cm.getLine(blk.a), rest = t.slice(blk.hdAt + blk.hd[0].length);
    cm.replaceRange(rest ? fn(blk.hd) + rest : fn(blk.hd).trimEnd(), { line: blk.a, ch: blk.hdAt }, { line: blk.a, ch: t.length });
    cm.focus();
  }
  function setCallout(cm, type) {
    const blk = quoteBlockAt(cm);
    if (blk?.hd) { editHead(cm, blk, (hd) => `[!${type}]${hd[2]} `); return; }
    if (blk) {   // 그냥 인용 → 맨 위에 [!종류] 줄을 얹는다
      cm.replaceRange(`${blk.q[1]}> [!${type}]\n`, { line: blk.a, ch: 0 });
      cm.setCursor({ line: blk.a, ch: cm.getLine(blk.a).length }); cm.focus(); return;
    }
    // 고른 줄들을 콜아웃으로 감싼다 (들여쓰기는 첫 줄에 맞춘다)
    const from = cm.getCursor("from").line, to = cm.getCursor("to").line, lines = [];
    for (let l = from; l <= to; l++) lines.push(cm.getLine(l));
    const filled = lines.filter((x) => x.trim()), ind = filled.length ? Math.min(...filled.map((x) => x.length - x.trimStart().length)) : 0, pad = " ".repeat(ind);
    const body = filled.length ? lines.map((x) => (x.trim() ? `${pad}> ${x.slice(ind)}` : `${pad}>`)) : [`${pad}> `];
    cm.replaceRange([`${pad}> [!${type}]`, ...body].join("\n"), { line: from, ch: 0 }, { line: to, ch: cm.getLine(to).length });
    const last = from + body.length; cm.setCursor({ line: last, ch: cm.getLine(last).length }); cm.focus();
  }
  function unCallout(cm, blk) {
    const out = [];
    for (let l = blk.a; l <= blk.b; l++) {
      const t = cm.getLine(l);
      if (l === blk.a) { const title = t.slice(blk.hdAt + blk.hd[0].length).trim(); if (title) out.push(`${blk.q[1]}**${title}**`); continue; }
      out.push(t.replace(/^([ \t]*)> ?/, "$1"));
    }
    cm.replaceRange(out.join("\n"), { line: blk.a, ch: 0 }, { line: blk.b, ch: cm.getLine(blk.b).length });
    if (!out.length) cm.replaceRange("", { line: blk.a, ch: 0 }, { line: blk.a + 1, ch: 0 });
    cm.setCursor({ line: blk.a, ch: 0 }); cm.focus();
  }
  let live = null;   // 편집기의 실시간 미리보기 (토글 접기 · 펼치기)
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
        { name: "highlight", action: (ed) => toggleMark(ed), title: "형광펜 (==글자==, Ctrl+Shift+H)", icon: ico('<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>') },
        "|",
        { name: "checklist", action: toggleTask, title: "체크리스트 (- [ ])", icon: ico('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8.5 12 2.5 2.5 4.5-5"/>') },
        { name: "unordered-list", action: EasyMDE.toggleUnorderedList, title: "글머리 목록", icon: ico('<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>') },
        { name: "ordered-list", action: EasyMDE.toggleOrderedList, title: "번호 목록", icon: ico('<path d="M10 6h10M10 12h10M10 18h10M4 5h1v4M4 9h2M4 15h2l-2 3h2"/>') },
        { name: "quote", action: EasyMDE.toggleBlockquote, title: "인용", icon: ico('<path d="M7 7h4v5H6V9a2 2 0 0 1 1-2zM15 7h4v5h-5V9a2 2 0 0 1 1-2zM6 12c0 2.5 1 4 3 5M14 12c0 2.5 1 4 3 5"/>') },
        { name: "callout", action: (ed) => calloutMenu(ed), title: "콜아웃 (중요·노트·주의 상자) 넣기 · 종류 바꾸기", icon: ico('<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 4v16M11 9h6M11 13h4"/>') },
        { name: "code", action: EasyMDE.toggleCodeBlock, title: "코드", icon: ico('<path d="m8 8-4 4 4 4M16 8l4 4-4 4"/>') },
        { name: "image", action: () => pickImages(), title: "이미지 넣기 (붙여넣기·끌어 놓기도 돼요)", icon: ico('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>') },
        { name: "file-link", action: () => pickFileLinks(), title: "PC 파일 링크 넣기 (한글·엑셀 등, 누르면 바로 열려요)", icon: ico('<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>') },
        { name: "link", action: EasyMDE.drawLink, title: "링크", icon: ico('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>') },
        { name: "hr", action: EasyMDE.drawHorizontalRule, title: "구분선", icon: ico('<path d="M4 12h16"/>') },
        "|",
        { name: "preview", action: EasyMDE.togglePreview, title: "미리보기 (Ctrl+P)", icon: ico('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'), noDisable: true },
      ],
    });
    // 실시간 미리보기: 커서 줄만 기호, 나머지는 그려서 보여 준다
    mde.codemirror.addKeyMap({ "Shift-Ctrl-H": () => toggleMark(mde) });
    mde.codemirror.on("changes", () => tocSoon());   // 목차는 손을 멈추면 다시
    live = LiveMD.attach(mde.codemirror, { onLink: (t) => openByTitle(t), imgSrc: (n) => imgUrl(n, cur?.folder), onFile: (f, reveal) => openFile(f, cur?.folder, reveal) });
    // 이미지 붙여넣기 · 끌어 놓기 → 옵시디언 첨부 위치에 저장하고 ![[이름]] 넣기
    const imgFiles = (dt) => [...(dt?.files || [])].filter((f) => f.type.startsWith("image/"));
    mde.codemirror.on("paste", (cm, e) => { const fs = imgFiles(e.clipboardData); if (fs.length) { e.preventDefault(); insertImages(fs, true); } });
    mde.codemirror.on("drop", (cm, e) => {
      const fs = imgFiles(e.dataTransfer); if (!fs.length) return;
      e.preventDefault();
      const pos = cm.coordsChar({ left: e.clientX, top: e.clientY }); cm.setCursor(pos);
      insertImages(fs, false);
    });
    // [[ 를 치면 제목 검색 목록 (창 안에 붙여야 모달 위에 보인다)
    suggest = LiveMD.wikiSuggest(mde.codemirror, () => vault.pages.filter((pg) => !cur || pg.id !== cur.id), $("#kb-dlg"));
    // 미리보기에서 체크리스트를 누르면 본문 글자도 바뀐다
    mde.codemirror.getWrapperElement().parentElement.addEventListener("click", (e) => {
      const fl = e.target.closest(".editor-preview .kb-file");
      if (fl) { e.preventDefault(); openFile(fileOf(fl), cur?.folder, e.shiftKey); return; }
      const box = e.target.closest(".editor-preview input[type=checkbox]");
      if (!box) return;
      const n = Number(box.dataset.line); if (Number.isNaN(n)) return;
      const cm = mde.codemirror, old = cm.getLine(n), opened = tgOpened(box.closest(".editor-preview"));
      cm.replaceRange(old.replace(/\[( |x|X)\]/, box.checked ? "[x]" : "[ ]"), { line: n, ch: 0 }, { line: n, ch: old.length });   // 그 줄만 바꿔야 편집기의 다른 토글이 그대로다
      if (!mde.isPreviewActive()) return;
      EasyMDE.togglePreview(mde); EasyMDE.togglePreview(mde);
      tgRestore(previewRoot(), opened);
    });
    return mde;
  }
  const previewRoot = () => mde?.codemirror.getWrapperElement().querySelector(".editor-preview");
  const bodyValue = () => (mde ? mde.value() : kf.body.value);
  // 이미지 주소: 서버가 보관함에서 찾아 준다 (메모가 있는 폴더 기준)
  const imgUrl = (name, folder) => `/api/kanban/image?board=${encodeURIComponent(boardId || "")}&folder=${encodeURIComponent(folder ?? "@vault")}&name=${encodeURIComponent(name)}`;
  // ---------- PC 파일 링크: [이름](file:///C:/…) · [[보고서.hwpx]] ----------
  const fileOf = (elx) => (elx.dataset.path ? { path: elx.dataset.path } : { name: elx.dataset.name });
  async function openFile(f, folder, reveal = false) {
    try {
      const r = await kapi("/api/files/open", { method: "POST", body: JSON.stringify({ ...f, folder: folder ?? "@vault", reveal }) });
      toast(`${reveal ? "폴더에서 보여 줬어요" : "열었어요"}: ${r.path.split(/[\\/]/).pop()}`);
    } catch (err) { toast(err.message); }
  }
  // file:/// 주소로 (괄호·빈칸은 % 로 바꿔야 마크다운 링크가 끊기지 않는다)
  const fileUrl = (path) => "file:///" + path.replace(/\\/g, "/").split("/")
    .map((seg, i) => (i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg).replace(/[()]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())))
    .join("/");
  async function pickFileLinks() {
    const cm = mde?.codemirror; if (!cm) return;
    let paths;
    try { paths = (await api("/api/files/pick", { method: "POST", body: JSON.stringify({ start: store.get("kbLastFileDir", "") }) })).paths; }
    catch (err) { toast(err.message); return; }
    if (!paths.length) return;
    store.set("kbLastFileDir", paths[0].replace(/[\\/][^\\/]*$/, ""));
    const links = paths.map((pth) => `[${pth.split(/[\\/]/).pop().replace(/[[\]]/g, "")}](${fileUrl(pth)})`);
    cm.replaceSelection(links.join(paths.length > 1 ? "\n" : " "));
    cm.focus();
    toast(paths.length > 1 ? `파일 링크 ${paths.length}개를 넣었어요` : "파일 링크를 넣었어요 · 누르면 기본 프로그램으로 열려요");
  }

  function pickImages() {
    const i = document.createElement("input"); i.type = "file"; i.accept = "image/*"; i.multiple = true;
    i.onchange = () => { if (i.files.length) insertImages([...i.files], false); };
    i.click();
  }
  async function insertImages(files, pasted) {
    const cm = mde?.codemirror; if (!cm || !cur) return;
    const stamp = () => { const d = new Date(), z = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; };
    const out = [];
    for (const f of files) {
      const ext = (f.name.match(/\.[a-z0-9]+$/i)?.[0] || "." + (f.type.split("/")[1] || "png").replace("jpeg", "jpg").replace("svg+xml", "svg")).toLowerCase();
      const name = pasted || !f.name || /^image\.\w+$/i.test(f.name) ? `Pasted image ${stamp()}${ext}` : f.name;
      try {
        const r = await fetch(`/api/kanban/image?board=${encodeURIComponent(boardId || "")}&folder=${encodeURIComponent(cur.folder ?? "@vault")}&name=${encodeURIComponent(name)}`,
          { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: f });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.detail || `오류 ${r.status}`);
        out.push(`![[${body.name}]]`);
      } catch (err) { toast(`'${f.name || "이미지"}'를 넣지 못했어요: ${err.message}`); }
    }
    if (!out.length) return;
    const pos = cm.getCursor(), line = cm.getLine(pos.line);
    const pre = pos.ch > 0 && line.slice(0, pos.ch).trim() ? "\n" : "";
    cm.replaceSelection(pre + out.join("\n") + "\n");
    cm.focus();
    toast(out.length > 1 ? `이미지 ${out.length}개를 넣었어요` : "이미지를 넣었어요");
  }
  function setBody(v) {
    const ed = editor();
    if (ed) {
      if (ed.isPreviewActive()) EasyMDE.togglePreview(ed);
      ed.value(v); ed.codemirror.clearHistory();
      live?.foldAll();   // 메모를 열면 토글은 모두 접힌 채로
      setTimeout(() => { ed.codemirror.refresh(); }, 0);
    } else kf.body.value = v;
  }

  function esc(s) { return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]); }
  let mdFolder = null;   // mdToHtml 이 그리는 메모의 폴더 (이미지 찾기용)
  const IMG_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
  function inline(s) {
    return esc(s)
      .replace(/!\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (m, n, w) => IMG_RE.test(n.trim()) ? `<img class="kb-img" src="${esc(imgUrl(n.trim().replace(/&amp;/g, "&"), mdFolder))}" alt="${n}"${w && LiveMD.IMG_SIZE.test(w.trim()) ? ` style="width:${w.trim().split("x")[0]}px"` : ""}>` : m.slice(1))
      .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, u) => /^https?:/i.test(u) || IMG_RE.test(u) ? `<img class="kb-img" src="${/^https?:/i.test(u) ? u : esc(imgUrl(u.replace(/&amp;/g, "&"), mdFolder))}" alt="${alt}">` : m)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/__([^_]+)__/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>").replace(/~~([^~]+)~~/g, "<del>$1</del>").replace(/==([^=]+)==/g, "<mark>$1</mark>")
      .replace(/\[([^\]]+)\]\((file:[^)\s]+)\)/g, '<a class="kb-file" href="#" data-path="$2" title="열기 · Shift+클릭: 폴더에서 보기">$1</a>')
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, t, label) => (/\.[A-Za-z0-9]{1,8}$/.test(t.trim()) && !/\.md$/i.test(t.trim())
        ? `<a class="kb-file" href="#" data-name="${t.trim()}" title="열기 · Shift+클릭: 폴더에서 보기">${label || t}</a>`
        : `<span class="kb-wiki" data-t="${t}">${label || t}</span>`))
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|\s)(https?:\/\/[^\s<]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>')
      .replace(/(^|\s)#([0-9A-Za-z가-힣_\-/]*[A-Za-z가-힣_\-/][0-9A-Za-z가-힣_\-/]*)/g, '$1<span class="kb-tag">#$2</span>');
  }
  // ---------- 토글: 하위 내용이 딸린 글머리 (노션처럼 ▶ 로 접고 펼치기, 처음엔 모두 접힘) ----------
  let tgSeen = new Map();   // 같은 글의 글머리가 여럿이면 몇 번째인지로 구별
  function tgKey(text) { const n = (tgSeen.get(text) || 0) + 1; tgSeen.set(text, n); return `${n}:${text}`; }
  function tgSet(li, open) {
    li.classList.toggle("closed", !open);
    const b = li.querySelector(":scope > .kb-tg-btn");
    b.setAttribute("aria-expanded", String(open)); b.setAttribute("aria-label", open ? "접기" : "펼치기");
  }
  // 접힌 토글 안에 있으면 (머리 글 말고) 바깥까지 펼친다
  function tgReveal(node) { for (let b = node?.closest(".kb-tg-body"); b; b = b.parentElement.closest(".kb-tg-body")) tgSet(b.parentElement, true); }
  const tgOpened = (root) => new Set([...(root?.querySelectorAll(".kb-tg:not(.closed)") || [])].map((li) => li.dataset.tg));
  function tgRestore(root, opened) { if (opened.size) for (const li of root?.querySelectorAll(".kb-tg") || []) if (opened.has(li.dataset.tg)) tgSet(li, true); }
  // 하나라도 열려 있으면 모두 접고, 모두 접혀 있으면 모두 펼친다
  function tgAll(root) {
    const all = [...root.querySelectorAll(".kb-tg")], open = !all.some((li) => !li.classList.contains("closed"));
    for (const li of all) tgSet(li, open);
    return all.length;
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.(".kb-tg-btn"); if (!b) return;
    e.preventDefault(); const li = b.parentElement; tgSet(li, li.classList.contains("closed"));
  });
  // Ctrl+Alt+T: 전체 접기 · 펼치기 (메모 보기 · 카드 편집 창 · 미리보기). 한글 입력 중에도 되게 글쇠 자리(code)로 본다
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || !e.altKey || e.shiftKey || e.code !== "KeyT" || document.body.dataset.view !== "kanban") return;
    const dlgs = [...document.querySelectorAll("dialog[open]")], card = $("#kb-dlg");
    if (dlgs.some((d) => d !== card)) return;
    const root = dlgs.length ? null : viewRoot();
    if (!dlgs.length && !root) return;
    e.preventDefault(); e.stopPropagation();
    if (e.repeat) return;
    const n = root ? tgAll(root) : mde?.isPreviewActive() ? tgAll(previewRoot()) : live?.toggleAll();
    if (!n) toast("접을 수 있는 글머리가 없어요");
  }, true);
  // 마크다운 → HTML. 옵시디언·노션에서 내보낸 메모처럼 목록 안에 들여 쓴 인용·콜아웃·표·그림도 그린다.
  // 줄마다 원래 줄 번호(n)를 들고 다녀서, 어디에 있든 체크리스트를 누르면 그 줄이 바뀐다.
  function mdToHtml(md, folder) {
    mdFolder = folder === undefined ? (cur?.folder ?? null) : folder;
    tgSeen = new Map();
    return mdBlocks(md.replace(/\r/g, "").split("\n").map((s, n) => ({ s: s.replace(/\t/g, "    "), n })));
  }
  const indentOf = (s) => s.length - s.trimStart().length;
  const LIST_RE = /^( *)([-*+]|\d+[.)])\s+(.*)$/;
  const isOl = (mk) => /\d/.test(mk);
  const dedent = (L) => { const k = Math.min(...L.filter((x) => x.s.trim()).map((x) => indentOf(x.s))); return L.map((x) => ({ s: x.s.slice(Math.min(k, indentOf(x.s))), n: x.n })); };
  function mdBlocks(L) {
    const out = []; let i = 0, gap = false;
    const emit = (h) => { if (gap && out.length) out.push('<div class="kb-gap"></div>'); gap = false; out.push(h); };
    while (i < L.length) {
      const s = L[i].s, t = s.trim();
      if (!t) { gap = true; i++; continue; }
      let m;
      if (/^```/.test(t)) {
        const ind = indentOf(s), buf = []; i++;
        while (i < L.length && !/^```/.test(L[i].s.trim())) { buf.push(L[i].s.slice(Math.min(ind, indentOf(L[i].s)))); i++; }
        i++; emit(`<pre><code>${esc(buf.join("\n"))}</code></pre>`); continue;
      }
      if (t.startsWith(">")) {
        const inner = [];
        while (i < L.length && L[i].s.trimStart().startsWith(">")) { inner.push({ s: L[i].s.trimStart().replace(/^> ?/, ""), n: L[i].n }); i++; }
        emit(mdQuote(inner)); continue;
      }
      if ((m = t.match(/^(#{1,6})\s+(.*)/))) { const h = Math.min(m[1].length + 2, 6); emit(`<h${h}>${inline(m[2])}</h${h}>`); i++; continue; }
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) { emit("<hr>"); i++; continue; }
      if (LIST_RE.test(s)) { const r = mdList(L, i); emit(r.html); i = r.i; continue; }
      if (t.startsWith("|") && i + 1 < L.length && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(L[i + 1].s.trim())) {
        const rows = [];
        while (i < L.length && L[i].s.trim().startsWith("|")) rows.push(L[i++].s.trim());
        emit(mdTable(rows)); continue;
      }
      emit(`<p>${inline(t)}</p>`); i++;
    }
    return out.join("");
  }
  function mdList(L, i) {
    const first = L[i].s.match(LIST_RE), ind = first[1].length, ol = isOl(first[2]), items = [];
    while (i < L.length) {
      const m = L[i].s.match(LIST_RE);
      if (!m || m[1].length !== ind || isOl(m[2]) !== ol) break;
      const head = L[i++], kids = [];
      while (i < L.length && (!L[i].s.trim() || indentOf(L[i].s) > ind)) kids.push(L[i++]);
      while (kids.length && !kids[kids.length - 1].s.trim()) { kids.pop(); i--; }
      items.push({ m, head, kids });
      let j = i; while (j < L.length && !L[j].s.trim()) j++;   // 빈 줄을 건너 같은 목록이 이어지면 계속
      const nm = j < L.length && L[j].s.match(LIST_RE);
      if (nm && nm[1].length === ind && isOl(nm[2]) === ol) i = j; else break;
    }
    const allTask = items.every((it) => /^\[( |x|X)\]/.test(it.m[3]));
    const start = ol ? parseInt(first[2], 10) : 1, tag = ol ? "ol" : "ul";
    let h = `<${tag}${start !== 1 ? ` start="${start}"` : ""}${allTask ? ' class="kb-tasklist"' : ""}>`;
    for (const { m, head, kids } of items) {
      const sub = kids.length ? mdBlocks(dedent(kids)) : "", tk = m[3].match(/^\[( |x|X)\]\s*(.*)/);
      if (tk) {
        const on = tk[1].trim() !== "";
        h += `<li class="kb-task${on ? " done" : ""}"><label><input type="checkbox" class="box" data-line="${head.n}" ${on ? "checked" : ""}><span>${inline(tk[2])}</span></label>${sub}</li>`;
      } else if (sub && !ol) {
        h += `<li class="kb-tg closed" data-tg="${esc(tgKey(m[3]))}"><button type="button" class="kb-tg-btn" aria-expanded="false" aria-label="펼치기" title="접기 · 펼치기 (전체는 Ctrl+Alt+T)"></button>${inline(m[3])}<div class="kb-tg-body">${sub}</div></li>`;
      } else h += `<li>${inline(m[3])}${sub}</li>`;
    }
    return { html: h + `</${tag}>`, i };
  }
  function mdQuote(inner) {
    const hd = inner[0].s.match(LiveMD.CO_HEAD);
    if (!hd) return `<blockquote>${mdBlocks(inner)}</blockquote>`;
    const c = LiveMD.callout(hd[1]), rest = inner[0].s.slice(hd[0].length).trim();
    const title = `${c.icon}<span>${rest ? inline(rest) : esc(c.label)}</span>`;
    const body = mdBlocks(inner.slice(1)), bodyHtml = body ? `<div class="co-body">${body}</div>` : "";
    if (hd[2]) return `<details class="co co-${c.fam}"${hd[2] === "+" ? " open" : ""}><summary class="co-title">${title}</summary>${bodyHtml}</details>`;
    return `<div class="co co-${c.fam}"><div class="co-title">${title}</div>${bodyHtml}</div>`;
  }
  function mdTable(rows) {
    const cells = (r) => r.replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
    const al = cells(rows[1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : ""));
    const td = (tg, c, k) => `<${tg}${al[k] ? ` style="text-align:${al[k]}"` : ""}>${inline(c)}</${tg}>`;
    return `<div class="kb-mdt-wrap"><table class="kb-mdt"><thead><tr>${cells(rows[0]).map((c, k) => td("th", c, k)).join("")}</tr></thead><tbody>${
      rows.slice(2).map((r) => `<tr>${cells(r).map((c, k) => td("td", c, k)).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  const kbDirty = () => cur && snapshot() !== curOrig;
  closableDialog($("#kb-dlg"));                      // Esc·바깥 클릭·X·닫기 → 그냥 닫고, 닫힐 때 저장
  $("#kb-dlg").addEventListener("keydown", (e) => {
    // Ctrl+/ : 마크다운 도움말 열고 닫기
    if ((e.ctrlKey || e.metaKey) && (e.key === "/" || e.code === "Slash")) { e.preventDefault(); e.stopPropagation(); toggleHelp(); return; }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === "f" || e.key === "F")) { e.preventDefault(); e.stopPropagation(); findOpen(); return; }
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey) { tabMove(e); return; }
    if (e.key !== "Escape") return;
    e.preventDefault(); e.stopPropagation();
    if (suggest?.isOpen()) { suggest.close(); return; }
    if (!findBox.hidden) { findClose(); return; }
    const dp = $("#kb-dlg-pop"); if (dp && !dp.hidden) { dp.hidden = true; return; }
    if (!$("#kb-help").hidden) { toggleHelp(false); return; }
    $("#kb-dlg").close();
  }, true);
  // ---------- 내용에서 찾기 (Ctrl+F) ----------
  const fd = { marks: [], hits: [], i: -1 };
  const findBox = $("#kb-find"), findQ = $("#kb-find-q"), findN = $("#kb-find-n");
  function findClear() {
    const cm = mde?.codemirror, clear = () => { fd.marks.forEach((m) => m.clear()); fd.cur?.clear(); };
    if (cm) cm.operation(clear); else clear();
    fd.marks = []; fd.cur = null; fd.hits = []; fd.i = -1; findN.textContent = "";
  }
  // 긴 메모(수천 줄)에서 한 글자로 찾으면 맞는 곳이 수천 개: 노란 칠은 FIND_MARKS 개까지만 하고, 지금 위치는 늘 칠한다.
  // 칠하기는 한 번에(cm.operation) 해야 편집기가 한 번만 다시 그린다 (하나씩 칠하면 그때마다 다시 그려서 멈춘다)
  const FIND_MARKS = 1000;
  function findGo(step) {
    const cm = mde?.codemirror; if (!cm || !fd.hits.length) return;
    cm.operation(() => {
      if (fd.cur) { fd.cur.clear(); fd.cur = null; }
      fd.i = (fd.i + step + fd.hits.length) % fd.hits.length;
      const [f, t] = fd.hits[fd.i];
      live?.reveal(f.line);
      fd.cur = cm.markText(f, t, { className: "cm-find-cur" });
      cm.scrollIntoView({ from: f, to: t }, 80);
    });
    findN.textContent = `${fd.i + 1} / ${fd.hits.length}`;
  }
  function findRun(keepIdx = false) {
    const cm = mde?.codemirror, q = findQ.value, prev = fd.i;
    findClear();
    if (!cm || !q) return;
    const text = cm.getValue().toLowerCase(), needle = q.toLowerCase();
    for (let p = text.indexOf(needle); p >= 0; p = text.indexOf(needle, p + needle.length)) fd.hits.push(p);
    if (!fd.hits.length) { findN.textContent = "없음"; return; }
    cm.operation(() => {
      fd.hits = fd.hits.map((p) => [cm.posFromIndex(p), cm.posFromIndex(p + needle.length)]);
      for (const [f, t] of fd.hits.slice(0, FIND_MARKS)) fd.marks.push(cm.markText(f, t, { className: "cm-find-hit" }));
    });
    fd.i = -1; findGo(1);
    if (keepIdx && prev > 0 && prev < fd.hits.length) { fd.i = prev - 1; findGo(1); }
  }
  function findOpen() {
    if (!mde) return;
    if (mde.isPreviewActive()) EasyMDE.togglePreview(mde);
    const sel = mde.codemirror.getSelection();
    findBox.hidden = false; findSize();
    if (sel && !sel.includes("\n")) findQ.value = sel;
    findQ.focus(); findQ.select(); findRun();
  }
  function findClose() { findBox.hidden = true; findSize(); findClear(); mde?.codemirror.focus(); }
  // 찾기 칸 높이를 알려 줘서 도구 막대가 그 바로 아래에 붙게 한다
  function findSize() { findBox.closest(".kb-dlg")?.style.setProperty("--kb-find-h", findBox.hidden ? "0px" : `${findBox.offsetHeight}px`); }
  // 칠 때마다 바로 찾지 않고, 손을 멈추면 찾는다 (긴 메모에서 글자마다 멈추지 않게)
  let findT = 0;
  findQ.addEventListener("input", () => { clearTimeout(findT); findT = setTimeout(() => { findT = 0; findRun(); }, 150); });
  findQ.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault(); e.stopPropagation();
      if (findT) { clearTimeout(findT); findT = 0; findRun(); if (e.shiftKey) findGo(-1); return; }
      findGo(e.shiftKey ? -1 : 1);
    }
  });
  $("#kb-find-next").onclick = () => findGo(1);
  $("#kb-find-prev").onclick = () => findGo(-1);
  $("#kb-find-x").onclick = findClose;
  $("#kb-find-btn").onclick = findOpen;
  function tabMove(e) {
    if (e.target.closest(".CodeMirror")) return;   // 편집기 안 Tab 은 목록 들여쓰기
    let from = e.target;
    const dp = $("#kb-dlg-pop");
    if (dp && !dp.hidden && dp.contains(from)) { dp.hidden = true; from = dp._anchor || from; }
    const stops = [kf.title, ...[...document.querySelectorAll("#kb-props .kb-prop-row")]
      .map((r) => r.querySelector(".kb-check-v input, .kb-opt-v, input.v")).filter(Boolean)];
    const editorEl = mde ? mde.codemirror : kf.body;
    e.preventDefault(); e.stopPropagation();
    if (from === kf.title && !e.shiftKey) { editorEl.focus(); return; }   // 제목 → 바로 내용 (속성은 건너뜀)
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
  $("#kb-dlg").addEventListener("close", () => { suggest?.close(); openId = null; renderTree(); if (kbDirty()) savePromise = saveCard(); else cur = null; });
  $("#kb-back").onclick = () => $("#kb-dlg").close();
  $("#kb-dlg").addEventListener("close", () => { forcePage = false; });
  $("#kb-expand").onclick = async () => {
    if (!cur || cur.isNew) return;
    const id = cur.id;
    await closeCard();   // 고친 내용은 저장하고
    forcePage = true;
    await openCard(id);
  };

  // ---------- 목차 (전체 페이지에서만): # ~ #### 제목 줄 ----------
  const toc = { open: store.get("kbTocOpen", true), w: store.get("kbTocW", 240), items: [], t: 0, raf: 0 };
  const tocBox = $("#kb-toc"), tocList = $("#kb-toc-list");
  function tocApply() {
    for (const x of [$("#kb-dlg"), ...document.querySelectorAll(".kb-memo-wrap")]) {
      x.classList.toggle("toc-off", !toc.open);
      x.style.setProperty("--toc-w", `${toc.w}px`);
    }
    for (const b of [$("#kb-toc-btn"), ...document.querySelectorAll(".kb-vtoc-btn")]) {
      b.setAttribute("aria-pressed", String(toc.open));
      b.title = toc.open ? "목차 숨기기" : "목차 보이기"; b.setAttribute("aria-label", b.title);
    }
  }
  const tocText = (s) => s.replace(/\s+#+\s*$/, "").replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b || a)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/(\*\*|__|==|~~|`)/g, "").trim();
  function tocBuild() {
    toc.t = 0;
    const cm = mde?.codemirror;
    tocList.innerHTML = ""; toc.items = [];
    if (!cm || !pageMode()) return;
    let fence = false;
    for (let i = 0, n = cm.lineCount(); i < n; i++) {
      const t = cm.getLine(i);
      if (/^\s*```/.test(t)) { fence = !fence; continue; }
      if (fence) continue;
      const m = t.match(/^(#{1,4})\s+(.+)/);
      if (!m) continue;
      const b = el("button", `kb-toc-i lv${m[1].length}`, tocText(m[2]) || "(제목 없음)"); b.type = "button";
      b.title = b.textContent;
      const line = i;
      b.onclick = () => tocGo(line);
      tocList.append(b); toc.items.push({ line, b });
    }
    if (!toc.items.length) tocList.append(el("p", "kb-toc-empty", "# 으로 시작하는 제목 줄이 없어요"));
    tocActive();
  }
  const tocSoon = () => { clearTimeout(toc.t); toc.t = setTimeout(tocBuild, 300); };
  // 제목 줄로: 페이지(#kb-form)를 그 줄이 머리줄·도구 막대 바로 아래 오게 스크롤
  function tocTop() { const tb = kf.querySelector(".editor-toolbar"); return (tb ? tb.getBoundingClientRect().bottom : kf.getBoundingClientRect().top) + 8; }
  function tocGo(line) {
    const cm = mde?.codemirror; if (!cm) return;
    // 커서를 먼저 옮기고(편집기가 커서 쪽으로 스크롤하는 것까지 끝난 뒤) 그 줄을 위로 맞춘다
    cm.setCursor({ line, ch: cm.getLine(line).length });
    const fit = () => { kf.scrollTop += cm.charCoords({ line, ch: 0 }, "window").top - tocTop(); };
    fit(); requestAnimationFrame(() => { fit(); tocActive(); });
  }
  function tocActive() {
    toc.raf = 0;
    const cm = mde?.codemirror; if (!cm || !toc.items.length) return;
    const lim = tocTop() + 4;
    let on = toc.items[0];
    for (const it of toc.items) { if (cm.charCoords({ line: it.line, ch: 0 }, "window").top <= lim) on = it; else break; }
    for (const it of toc.items) it.b.classList.toggle("on", it === on);
  }
  kf.addEventListener("scroll", () => { if (toc.items.length && !toc.raf) toc.raf = requestAnimationFrame(tocActive); }, { passive: true });
  const tocToggle = (on) => { toc.open = on; store.set("kbTocOpen", on); tocApply(); };
  $("#kb-toc-btn").onclick = () => tocToggle(!toc.open);
  $("#kb-toc-x").onclick = () => tocToggle(false);
  // 너비 조절: 왼쪽 끝을 끌기 (← → 키로 20px 씩). 전체 페이지·보기 화면이 같은 너비를 쓴다
  const tocSetW = (w) => { toc.w = Math.round(Math.max(160, Math.min(w, 520))); tocApply(); };
  function tocResizer(h) {
    h.addEventListener("pointerdown", (e) => {
      e.preventDefault(); h.setPointerCapture(e.pointerId);
      const x0 = e.clientX, w0 = toc.w;
      const move = (ev) => tocSetW(w0 + (x0 - ev.clientX));
      h.addEventListener("pointermove", move);
      h.addEventListener("pointerup", () => { h.removeEventListener("pointermove", move); store.set("kbTocW", toc.w); }, { once: true });
    });
    h.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault(); tocSetW(toc.w + (e.key === "ArrowLeft" ? 20 : -20)); store.set("kbTocW", toc.w);
    });
  }
  tocResizer($("#kb-toc-rz"));
  tocApply();

  // 보기 화면(메모 보기)의 목차: 그려진 본문의 h1~h4
  const vt = { heads: [], raf: 0 };
  function vtocBuild(md) {
    const wrap = md.closest(".kb-memo-wrap"); if (!wrap) return;
    const aside = wrap.querySelector(".kb-vtoc"), list = aside.querySelector(".kb-toc-list"), btn = wrap.querySelector(".kb-vtoc-btn");
    list.innerHTML = ""; vt.heads = [];
    // 본문 그리기가 # → h3 … #### → h6 로 낮춰 그리므로 (페이지 제목이 h1)
    for (const h of md.querySelectorAll("h3, h4, h5, h6")) {
      const b = el("button", `kb-toc-i lv${Number(h.tagName[1]) - 2}`, h.textContent.trim() || "(제목 없음)"); b.type = "button"; b.title = b.textContent;
      b.onclick = () => { tgReveal(h); h.scrollIntoView({ block: "start" }); };
      list.append(b); vt.heads.push({ h, b });
    }
    aside.hidden = !vt.heads.length;
    if (btn) btn.hidden = !vt.heads.length;
    vtocFit(); vtocActive();
  }
  // 목차 높이 = 보이는 화면 높이 (위에 붙어 따라 내려오고, 길면 목차 안에서 스크롤)
  function vtocFit() { const a = document.querySelector(".kb-vtoc"); if (a) a.style.maxHeight = `${$("#kb-board").clientHeight}px`; }
  function vtocActive() {
    vt.raf = 0;
    if (!vt.heads.length || !vt.heads[0].h.isConnected) return;
    const lim = $("#kb-board").getBoundingClientRect().top + 24;
    let on = vt.heads[0];
    for (const it of vt.heads) { if (!it.h.getClientRects().length) continue; if (it.h.getBoundingClientRect().top <= lim) on = it; else break; }
    for (const it of vt.heads) it.b.classList.toggle("on", it === on);
  }
  $("#kb-board").addEventListener("scroll", () => { if (vt.heads.length && !vt.raf) vt.raf = requestAnimationFrame(vtocActive); }, { passive: true });
  addEventListener("resize", vtocFit);

  // ---------- 이전 버전 (고칠 때마다 남긴 백업 · 30일) ----------
  $("#kb-history").onclick = async (e) => {
    e.stopPropagation();
    if (!cur || cur.isNew) return;
    const anchor = $("#kb-history"), id = cur.id, title = cur.title;
    let list;
    try { list = (await kapi(`/api/kanban/versions?id=${encodeURIComponent(id)}`)).versions; } catch (err) { toast(err.message); return; }
    const fmt = (at) => { const m = at.match(/^\d{4}-(\d{2})-(\d{2}) (\d{2}:\d{2})/); return m ? `${+m[1]}월 ${+m[2]}일 ${m[3]}` : at; };
    const showList = () => {
      const pop = dlgPop(); pop.classList.add("kb-ver-pop");
      pop.append(el("div", "kb-pop-title", "이전 버전"), el("p", "hint", "고쳐서 저장할 때마다 바로 전 내용이 30일 동안 남아요. 눌러서 보고 되돌릴 수 있어요"));
      if (!list.length) pop.append(el("p", "hint", "아직 남은 이전 버전이 없어요"));
      for (const v of list) {
        const b = el("button", "kb-pop-item kb-ver-item"); b.type = "button";
        b.append(el("span", "at", `${fmt(v.at)} 저장 전`), el("span", "pv", v.preview || "(내용 없음)"));
        b.onclick = () => showOne(v);
        pop.append(b);
      }
      placePop(pop, anchor);
    };
    const showOne = async (v) => {
      let data;
      try { data = await kapi(`/api/kanban/version?token=${encodeURIComponent(v.token)}`); } catch (err) { toast(err.message); return; }
      const pop = dlgPop(); pop.classList.add("kb-ver-pop");
      const head = el("div", "kb-ver-head");
      const back = el("button", "text-btn small-link", "← 목록"); back.type = "button"; back.onclick = showList;
      head.append(back, el("span", "kb-pop-title", `${fmt(v.at)} 저장 전`));
      const pre = el("div", "kb-ver-body kb-body-view"); pre.innerHTML = data.body.trim() ? mdToHtml(data.body) : '<p class="kb-muted">(내용 없음)</p>';
      const go = el("button", "btn primary small", "이 버전으로 되돌리기"); go.type = "button";
      go.onclick = async () => {
        if (!confirm(`'${title}' 메모를 ${fmt(v.at)} 저장 전 내용으로 되돌릴까요?\n지금 내용은 이전 버전에 남아서 다시 되돌릴 수 있어요`)) return;
        pop.hidden = true;
        await closeCard();   // 고치던 내용이 있으면 먼저 저장
        try {
          const r = await kapi(`/api/kanban/version/restore?id=${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify({ token: v.token }) });
          undoStack.push({ type: "restore", token: r.backup, label: `'${title}' 버전 되돌리기` });
          toast("이전 버전으로 되돌렸어요 · Ctrl+Z 로 다시 되돌리기");
          await load(); openCard(id);
        } catch (err) { toast(err.message); }
      };
      pop.append(head, pre, go);
      placePop(pop, anchor);
    };
    showList();
  };

  // [[페이지]] 링크를 누르면: 지금 카드를 저장하고 그 페이지를 연다 (없으면 같은 열에 새로 만든다, 옵시디언처럼)
  async function openByTitle(title) {
    const folder = cur?.folder ?? "";   // 보관함 메모에서 만든 새 페이지는 보드 맨 위 폴더에
    const t = title.split("#")[0].trim();
    await closeCard();
    await load();
    await loadPages();
    const byTitle = (x) => vault.pages.filter((pg) => x(pg.title)).sort((a, b) => b.inBoard - a.inBoard)[0];
    let target = byTitle((v) => v === t) || byTitle((v) => v.toLowerCase() === t.toLowerCase());
    if (!target) {
      try {
        const r = await kapi("/api/kanban/card", { method: "POST", body: JSON.stringify({ folder, title: t, templateKeys: folderKeys(folder) }) });
        toast(`'${t}' 페이지가 없어 새로 만들었어요`); await load(); target = { id: r.id };
      } catch (e) { toast(e.message); return; }
    }
    openCard(target.id);
  }
  kf.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $("#kb-dlg").close(); } });
  kf.onsubmit = (e) => { e.preventDefault(); $("#kb-dlg").close(); };

  // ---------- AI 제목: 제목을 비우고 닫으면 내용을 요약해 제목을 붙인다 (설정 · 카드 화면에서 켜고 끄기) ----------
  const aiOn = () => store.get("aiTitle", true) !== false;
  function syncAi() {
    const on = aiOn();
    $("#kb-ai").setAttribute("aria-pressed", String(on));
    kf.title.placeholder = on ? "제목 (비워 두면 AI가 내용을 요약해 붙여요)" : "제목";
    if ($("#ai-title")) $("#ai-title").checked = on;
  }
  $("#kb-ai").onclick = () => { store.set("aiTitle", !aiOn()); syncAi(); toast(aiOn() ? "AI 제목을 켰어요" : "AI 제목을 껐어요"); };
  $("#ai-title").onchange = () => { store.set("aiTitle", $("#ai-title").checked); syncAi(); };
  // 통화 · 면담 상대를 넣을 속성 (보드마다 속성이 달라도 이름이 같으면 들어간다). 기본: 담당자
  const personProp = () => (store.get("aiPersonProp", "담당자") || "").trim();
  $("#ai-person-prop").onchange = () => store.set("aiPersonProp", $("#ai-person-prop").value.trim());
  $("#open-side")?.addEventListener("click", async () => {
    syncAi();
    $("#ai-person-prop").value = personProp();
    const dl = $("#ai-person-props"); dl.innerHTML = "";
    for (const k of board?.propKeys || []) if (!["date", "number", "checkbox", "url"].includes(typeOf(k))) dl.append(new Option(k));
    try {
      const s = await kapi("/api/ai/title/status");
      $("#ai-title-hint").textContent = s.hasKey
        ? `제목을 비우고 닫으면 내용을 요약해 제목(용건)을 붙이고, 통화 · 면담 상대는 위 속성에 넣어요 (비어 있을 때만). 오늘 ${s.usedToday}/${s.perDay}회 사용 · 무료 한도 안에서만 쓰고, 넘으면 첫 줄을 제목으로`
        : ".env 에 GEMINI_API_KEY 가 없어서 AI 대신 내용 첫 줄을 제목으로 써요";
    } catch {}
  });
  syncAi();
  // 내용 첫 줄 (AI 제목이 오기 전 임시 제목)
  function firstLine(text) {
    for (let l of text.split("\n")) {
      l = l.replace(/^\s*(#+|[-*+]\s+\[[ xX]\]|[-*+]|\d+[.)]|>)\s*/, "").replace(/[\\/:*?"<>|#\[\]^`]/g, " ").replace(/\s+/g, " ").trim();
      if (l) return l.length > 40 ? l.slice(0, 40).trim() + "…" : l;
    }
    return "";
  }
  const freeTitle = (t, folder, selfId) => {
    const taken = new Set(board.cards.filter((x) => x.folder === folder && x.id !== selfId).map((x) => x.title));
    if (!taken.has(t)) return t;
    let n = 2; while (taken.has(`${t} (${n})`)) n++; return `${t} (${n})`;
  };
  // 카드는 바로 저장해 두고, AI 제목이 오면 (그 카드를 편집 중이 아닐 때) 이름을 바꾼다. 실패하면 임시 제목 그대로
  async function aiRename(id, text, now) {
    let r;
    try { r = await kapi("/api/ai/title", { method: "POST", body: JSON.stringify({ text }) }); } catch { return; }
    const t = (r.title || "").trim();
    if (r.via !== "gemini" && r.via !== "cache") return;   // 한도 · 오류: 첫 줄 제목 그대로
    await load();
    const card = board.cards.find((x) => x.id === id);
    if (!t || !card || card.title !== now) return;          // 그사이 사용자가 제목을 바꿨으면 두기
    if (cur?.id === id) { toast(`AI 제목: '${t}' (카드를 편집 중이라 바꾸지 않았어요)`); return; }
    const nt = freeTitle(t, card.folder, id);
    // 상대는 사용자가 정한 속성에 (그 속성이 비어 있을 때만. 날짜 · 숫자 · 체크 속성이면 넣지 않는다)
    const pk = personProp(), who = (r.person || "").trim(), body = { title: nt };
    const pt = pk ? typeOf(pk) : null;
    if (pk && who && empty(card.props[pk]) && !["date", "number", "checkbox", "url"].includes(pt)) body.props = { [pk]: pt === "multi" ? [who] : who };
    try {
      const res = await kapi(`/api/kanban/card?id=${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });
      undoStack.push({ type: "restore", token: res.token, label: "AI 제목" });
      toast(`AI가 제목을 붙였어요: '${nt}'` + (body.props ? ` · ${pk}: ${who}` : "") + " · Ctrl+Z 로 되돌리기");
    } catch (err) { toast("AI 제목을 붙이지 못했어요: " + err.message); }
    load();
  }

  // 되돌리기 목록 (Ctrl+Z, 할 일 화면에서 입력 칸 밖일 때)
  const undoStack = [];
  async function undoLast() {
    const u = undoStack.pop();
    if (!u) { toast("되돌릴 작업이 없어요"); return; }
    try {
      if (u.type === "restore") await kapi("/api/kanban/restore", { method: "POST", body: JSON.stringify({ token: u.token }) });
      if (u.type === "move") await kapi("/api/kanban/move", { method: "POST", body: JSON.stringify({ id: u.id, folder: u.folder }) });
      if (u.type === "created") await kapi(`/api/kanban/card?id=${encodeURIComponent(u.id)}`, { method: "DELETE" });
      if (u.type === "props") await kapi(`/api/kanban/card?id=${encodeURIComponent(u.id)}`, { method: "PATCH", body: JSON.stringify({ props: u.props }) });
      toast(`되돌렸어요: ${u.label}`);
    } catch (err) { toast("되돌리지 못했어요: " + err.message); }
    load();
  }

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
    const wantAi = !title && aiOn() && text.trim();
    if (!title) title = firstLine(text) || "제목 없음";
    const folder = kf.folder.value;
    const taken = new Set(board.cards.filter((x) => x.folder === folder).map((x) => x.title));
    if (taken.has(title)) { let n = 2; while (taken.has(`${title} (${n})`)) n++; title = `${title} (${n})`; }
    try {
      const r = await kapi("/api/kanban/card", { method: "POST", body: JSON.stringify({ folder, title, templateKeys: folderKeys(folder), props, content: text }) });
      undoStack.push({ type: "created", id: r.id, label: `'${title}' 만들기` });
      toast(wantAi ? `카드를 만들었어요 · AI가 제목을 짓는 중…` : `'${title}' 카드를 만들었어요 · Ctrl+Z 로 되돌리기`);
      if (wantAi) aiRename(r.id, text, title);
    } catch (err) { toast("만들지 못했어요: " + err.message); }
    load();
  }
  async function saveCard() {
    const c = cur; cur = null;
    if (!c) return;
    if (c.isNew) return createCard(c);
    const body = {}, text = bodyValue();
    if (kf.title.value.trim() && kf.title.value.trim() !== c.title) body.title = kf.title.value.trim();
    const wantAi = !kf.title.value.trim() && aiOn() && text.trim();   // 제목을 지우고 닫으면: 내용으로 새 제목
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
      else if (!r.orig && !r.auto && !(key in c.props)) props[key] = "";   // '+ 속성 추가'로 직접 넣은 빈 속성만
    }
    for (const [k, t] of newTypes) { try { await setType(k, t); } catch {} }
    if (Object.keys(props).length) body.props = props;
    const moveTo = c.folder !== null && kf.folder.value !== c.folder ? kf.folder.value : null;
    try {
      let id = c.id;
      if (Object.keys(body).length) {
        const r = await kapi(`/api/kanban/card?id=${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });
        id = r.id; undoStack.push({ type: "restore", token: r.token, label: `'${c.title}' 수정` });
      }
      if (moveTo !== null) {
        id = (await kapi("/api/kanban/move", { method: "POST", body: JSON.stringify({ id, folder: moveTo }) })).id;
        undoStack.push({ type: "move", id, folder: c.folder, label: `'${c.title}' 옮기기` });
      }
      toast(wantAi ? "저장했어요 · AI가 제목을 짓는 중…" : "저장했어요 · Ctrl+Z 로 되돌리기");
      if (wantAi) aiRename(id, text, c.title);
    } catch (err) { toast("저장하지 못했어요: " + err.message); }
    load();
  }
  $("#kb-delete").onclick = async () => {
    if (cur?.isNew) { cur = null; $("#kb-dlg").close(); return; }   // 아직 안 만든 카드: 그냥 버린다
    if (!cur || !confirm(`'${cur.title}' 메모를 지울까요? 바로 뒤에 나오는 '되돌리기'로 살릴 수 있어요`)) return;
    try {
      const r = await kapi(`/api/kanban/card?id=${encodeURIComponent(cur.id)}`, { method: "DELETE" });
      cur = null; $("#kb-dlg").close(); await load();
      undoStack.push({ type: "restore", token: r.token, label: "메모 삭제" });
      toast("메모를 휴지통으로 옮겼어요 · Ctrl+Z 로 되돌리기", { action: "되돌리기", onAction: async () => { await kapi("/api/kanban/restore", { method: "POST", body: JSON.stringify({ token: r.token }) }); load(); } });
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
  // 통합 검색(Ctrl+K)에서: 할 일 화면 → 그 연결 폴더 → 메모 열기
  KB.openCardIn = async (bid, id) => {
    setView("kanban");
    await closeCard();
    if (bid && !boards.some((b) => b.id === bid)) await loadBoards();   // 다른 창에서 새로 연결한 폴더
    if (bid && bid !== boardId && boards.some((b) => b.id === bid)) await switchBoard(bid);
    for (let i = 0; i < 40 && (!board || loading); i++) { if (!board && !loading) await load(); else await new Promise((r) => setTimeout(r, 50)); }
    if (board) await openCard(id);
  };
  // 단축키 '할 일 빠른 추가': 할 일 화면 → 정해 둔 폴더(보드 · 하위 폴더) → 새 카드 편집 창
  KB.quickAdd = async (bid, folder) => {
    setView("kanban");
    await closeCard();
    if (bid && !boards.some((b) => b.id === bid)) await loadBoards();   // 다른 창에서 새로 연결한 폴더
    if (bid && boards.some((b) => b.id === bid) && bid !== boardId) await switchBoard(bid);
    for (let i = 0; i < 40 && (!board || loading); i++) { if (!board && !loading) await load(); else await new Promise((r) => setTimeout(r, 50)); }
    if (!board) return;
    const f = folder == null || folder === "" && !board.columns.some((c) => c.key === "") && !isTable() && !isMemo() ? defaultFolder() : folder;
    openNew(f, {}, { raw: true });
  };
  KB.reload = () => load();
  setView(store.get("appView", "cal"));
})();
