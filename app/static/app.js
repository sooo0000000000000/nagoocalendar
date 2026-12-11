const API_VERSION = 28;   // server.py 의 API_VERSION 과 같아야 한다
const $ = (s) => document.querySelector(s);
// 환경설정 키: 바뀌면 서버(data/settings.json)에도 저장해서 다른 PC 에서 이어 쓴다
const SETTING_KEYS = ["hiddenCals", "calColors", "catSettings", "themeMode", "accent", "paper", "hideDone", "doneLast",
  "notifyNaver", "notifyGoogle", "fullWeeks", "allWeeksOpen", "eventTemplates", "searchCals", "searchCalsOff", "lastCal", "spanMulti", "defaultCal", "dayWidth", "kanban", "kanbanBoards", "kanbanBoard", "appView", "fontPreset", "fontCss", "fontName", "userFonts", "aiTitle", "aiPersonProp", "kbTocOpen", "kbTocW", "mergeDup", "dupColor", "dupTime"];
let saveTimer = null;
function saveSettingsNow() {
  clearTimeout(saveTimer); saveTimer = null;
  const body = {};
  for (const k of SETTING_KEYS) { const v = store.get(k, undefined); if (v !== undefined) body[k] = v; }
  fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => {});
}
function saveSettingsSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSettingsNow, 600);
}
// 새로고침·닫기 직전에 남은 저장을 바로 보낸다 (바꾼 직후 닫아도 잃지 않게)
addEventListener("pagehide", () => { if (saveTimer) saveSettingsNow(); });
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch {}
    if (SETTING_KEYS.includes(k)) saveSettingsSoon();
  },
};

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const md = (d) => `${d.getMonth() + 1}/${d.getDate()}`;
const svg = (id) => `<svg class="ic"><use href="#${id}"/></svg>`;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let view = new Date(); view.setDate(1);
let selected = ymd(new Date());
let events = [];
let byDay = new Map();
let calendars = [];
let categories = [];                              // 네이버 범주 (색 번호)
let holidays = new Map();
let hidden = new Set(store.get("hiddenCals", []));
let calColors = store.get("calColors", {});       // 'source|calendarId' -> '#hex'
let catSettings = store.get("catSettings", {});   // '22' -> {name, color}

const calKey = (ev) => ev.source + "|" + ev.calendarId;

// 네이버 범주 팔레트: 네이버 캘린더의 5×7 팔레트와 같은 순서·색 (색 번호 1~35 = 왼쪽 위부터 가로로)
const NAVER_PALETTE = [
  "#b93b4f", "#e4617a", "#fe90a9", "#fdd6de", "#ffecf1",
  "#af5131", "#e0744e", "#fa9a7a", "#fedac9", "#ffefe1",
  "#a7741c", "#daa12b", "#f5d064", "#f9eeac", "#fcf8cf",
  "#167364", "#26aa85", "#69d4a5", "#cdf4d4", "#ebfae3",
  "#343fa6", "#4058b5", "#7fa9fd", "#cce2ff", "#e8f4ff",
  "#6024b0", "#8d4de2", "#ba8ef4", "#e3d1fa", "#f8eaff",
  "#5e6068", "#777d85", "#a8aeb2", "#d9dbdb", "#efefef"];
const catColor = (n) => catSettings[n]?.color || NAVER_PALETTE[Number(n) - 1] || "#9aa0a6";
const catName = (n) => catSettings[n]?.name || "이름 없는 범주";
// 네이버 캘린더에 정해 둔 범주 이름 (처음 한 번만 채운다. 이후엔 사이드바에서 바꾼 값을 쓴다)
if (!store.get("catSeedV1", false)) {
  const names = { 7: "범주7", 12: "범주5", 16: "마감(구)", 17: "마감", 19: "범주6", 21: "참석(구)", 22: "참석",
    24: "범주9", 29: "범주10", 31: "범주4", 34: "타업무" };
  for (const [n, name] of Object.entries(names)) {
    const cur = catSettings[n] || {};
    catSettings[n] = { name: cur.name || name, added: true };   // 색은 네이버 팔레트를 그대로 쓴다
  }
  for (const v of Object.values(catSettings)) delete v.color;
  store.set("catSettings", catSettings); store.set("catSeedV1", true);
}
// 글씨색: 설정한 색을 그대로 쓴다. 밝은 배경에서 너무 연한 색(범주6, 타업무 등)과
// 어두운 배경에서 너무 어두운 색만 읽히도록 보정한다 (라이트: 잉크와 섞기 / 다크: 밝은 글씨와 섞기)
function luminance(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || ""); if (!m) return null;
  const n = parseInt(m[1], 16), lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}
function inkMixDark(hex) {
  // 다크 모드: 어두운 바탕과의 명암비가 4.5:1 이 안 되는 색만, 밝은 글씨색(#efe9de)을
  // 필요한 만큼만 섞어 올린다. 읽히는 색은 100% 그대로
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || ""); if (!m) return "100%";
  const n = parseInt(m[1], 16), rgb = [n >> 16, (n >> 8) & 255, n & 255], light = [0xef, 0xe9, 0xde];
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const bg = 0.012, need = 4.5;   // 패널 바탕(#1c1c1d 근처)과 일반 글씨 권장 명암비 4.5:1
  for (let p = 100; p >= 20; p -= 5) {
    const mix = rgb.map((v, i) => v * p / 100 + light[i] * (100 - p) / 100);
    if ((lum(mix) + 0.05) / (bg + 0.05) >= need) return `${p}%`;
  }
  return "20%";
}
function paint(elm, color) {
  // 라이트 모드: 사용자가 정한 색을 보정 없이 그대로 (연한 색도 일부러 고른 것)
  elm.style.setProperty("--c", color);
  elm.style.setProperty("--cmix-l", "100%");
  elm.style.setProperty("--cmix-d", inkMixDark(color));   // 다크 모드에서 안 읽히는 색만 보정
}

// 팔레트 (일정 창·범주 추가에서 같이 쓴다)
function paletteGrid(selected, onPick, { pickUnnamed = false } = {}) {
  const grid = el("div", "pal-grid"); grid.setAttribute("role", "listbox");
  NAVER_PALETTE.forEach((color, i) => {
    const n = String(i + 1), named = !!catSettings[n]?.name;
    const b = el("button", "pal-cell" + (n === selected ? " on" : "") + (pickUnnamed && named ? " taken" : "")); b.type = "button";
    b.setAttribute("role", "option"); b.setAttribute("aria-selected", String(n === selected));
    const sw = el("span", "pal-sw"); sw.style.background = color;
    if (n === selected) sw.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>';
    b.append(sw, el("span", "pal-name", named ? catSettings[n].name : ""));
    b.title = named ? catSettings[n].name : "이름 없는 범주";
    b.onclick = () => onPick(n);
    grid.append(b);
  });
  return grid;
}

const colorOf = (ev) => (ev.category ? catColor(ev.category) : ev.eventColor || calColors[calKey(ev)] || ev.color);

// 링크로 열어도 되는 주소만 (javascript: 같은 주소는 막는다)
function safeUrl(u) {
  const s = String(u ?? "").trim();
  return /^(https?:|mailto:|obsidian:)/i.test(s) ? s : null;
}

async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  // 서버를 다시 켜면 접근 토큰이 바뀐다 → 화면을 한 번 새로 열어 새 토큰을 받는다
  if (r.status === 401 && !sessionStorage.getItem("tokenReload")) { sessionStorage.setItem("tokenReload", "1"); location.reload(); }
  if (r.ok) sessionStorage.removeItem("tokenReload");
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.detail || `오류 ${r.status}`);
  if (opts.method && opts.method !== "GET") {
    try { miniChannel?.postMessage({type:"changed"}); } catch {}
  }
  return body;
}

// 알림: 팝업 창(모달)이 열려 있어도 그 위에 보이도록 맨 위층(popover)에 띄운다
function toastShow(t, on) {
  t.hidden = !on;
  if (!t.showPopover) return;
  if (!t.hasAttribute("popover")) t.setAttribute("popover", "manual");
  try { t.hidePopover(); } catch {}
  if (on) try { t.showPopover(); } catch {}
}
function toast(msg, { action, onAction, ms } = {}) {
  const t = $("#toast"), b = $("#toast-act");
  $("#toast-msg").textContent = msg; toastShow(t, true);
  b.hidden = !action;
  if (action) { b.textContent = action; b.onclick = () => { toastShow(t, false); onAction(); }; }
  clearTimeout(toast._t); toast._t = setTimeout(() => toastShow(t, false), ms || (action ? 8000 : 3500));
}

// ---------- 테마 ----------
const ACCENTS = [["하늘", "#6b8fbf"], ["장미", "#c07b7b"], ["세이지", "#7c9a7e"], ["황토", "#b88a4a"], ["먹", "#5b5853"]];
const PAPERS = [
  ["미색 종이", "#f7f4ee", "#161513"], ["흰 종이", "#ffffff", "#141415"], ["회색 종이", "#efefea", "#171716"],
  ["분홍 종이", "#fbf1ef", "#191515"], ["하늘 종이", "#eff3f8", "#13151a"], ["쑥색 종이", "#eff2ec", "#141613"],
];
function applyTheme() {
  const root = document.documentElement;
  const mode = store.get("themeMode", "system");
  const accent = store.get("accent", ACCENTS[0][1]);
  const paper = store.get("paper", { light: PAPERS[1][1], dark: PAPERS[1][2] });   // 처음에는 '흰 종이'
  if (mode === "system") delete root.dataset.theme; else root.dataset.theme = mode;
  root.style.setProperty("--accent", accent);
  root.style.setProperty("--page-light", paper.light);
  root.style.setProperty("--page-dark", paper.dark);
  for (const b of document.querySelectorAll("#mode button")) b.setAttribute("aria-checked", String(b.dataset.mode === mode));
  for (const s of document.querySelectorAll("#swatches .swatch:not(.custom)")) s.setAttribute("aria-checked", String(s.dataset.c === accent));
  for (const s of document.querySelectorAll("#papers .swatch")) s.setAttribute("aria-checked", String(s.dataset.c === paper.light));
  const custom = $("#swatches .swatch.custom");
  if (custom) {
    const isCustom = !ACCENTS.some(([, c]) => c === accent);
    custom.setAttribute("aria-checked", String(isCustom));
    custom.style.background = isCustom ? accent : "";
  }
}
function buildSwatches() {
  const box = $("#swatches");
  for (const [name, c] of ACCENTS) {
    const b = el("button", "swatch"); b.type = "button"; b.dataset.c = c; b.style.setProperty("--c", c);
    b.setAttribute("role", "radio"); b.setAttribute("aria-label", name); b.title = name;
    b.onclick = () => { store.set("accent", c); applyTheme(); };
    box.append(b);
  }
  const custom = el("label", "swatch custom"); custom.title = "직접 고르기";
  custom.innerHTML = `${svg("i-plus")}<input type="color" aria-label="테마 색 직접 고르기">`;
  const input = custom.querySelector("input");
  input.value = store.get("accent", ACCENTS[0][1]);
  input.oninput = () => { store.set("accent", input.value); applyTheme(); };
  box.append(custom);

  const papers = $("#papers");
  for (const [name, light, dark] of PAPERS) {
    const b = el("button", "swatch paper"); b.type = "button"; b.dataset.c = light;
    b.style.setProperty("--c", light); b.style.setProperty("--c2", dark);
    b.setAttribute("role", "radio"); b.setAttribute("aria-label", name); b.title = name;
    b.onclick = () => { store.set("paper", { light, dark }); applyTheme(); };
    papers.append(b);
  }
}
for (const b of document.querySelectorAll("#mode button")) b.onclick = () => { store.set("themeMode", b.dataset.mode); applyTheme(); };

// ---------- 사이드 메뉴 ----------
function setSide(open) {
  $("#side").classList.toggle("open", open);
  $("#scrim").classList.toggle("open", open);
  $("#side").inert = !open;
  $("#open-side").setAttribute("aria-expanded", String(open));
  if (open) $("#close-side").focus(); else $("#open-side").focus({ preventScroll: true });
}
$("#open-side").onclick = () => setSide(true);
$("#close-side").onclick = () => setSide(false);
$("#scrim").onclick = () => setSide(false);
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!$("#picker").hidden) closePicker();
  else if ($("#side").classList.contains("open")) setSide(false);
});

// ---------- 연/월 이동 ----------
let pickerYear = view.getFullYear();
function renderPicker() {
  $("#py-label").textContent = `${pickerYear}년`;
  const box = $("#py-months"); box.innerHTML = "";
  const now = new Date();
  for (let m = 0; m < 12; m++) {
    const b = el("button", "month-pill", `${m + 1}월`); b.type = "button";
    if (pickerYear === view.getFullYear() && m === view.getMonth()) b.setAttribute("aria-current", "true");
    if (pickerYear === now.getFullYear() && m === now.getMonth()) b.classList.add("now");
    b.onclick = () => { view = new Date(pickerYear, m, 1); closePicker(); loadEvents({ fresh: false }); };
    box.append(b);
  }
}
function openPicker() {
  pickerYear = view.getFullYear(); renderPicker();
  $("#picker").hidden = false; $("#month-btn").setAttribute("aria-expanded", "true");
  $("#py-months [aria-current]")?.focus();
}
function closePicker() { $("#picker").hidden = true; $("#month-btn").setAttribute("aria-expanded", "false"); }
$("#month-btn").onclick = (e) => { e.stopPropagation(); $("#picker").hidden ? openPicker() : closePicker(); };
$("#py-prev").onclick = () => { pickerYear--; renderPicker(); };
$("#py-next").onclick = () => { pickerYear++; renderPicker(); };
document.addEventListener("click", (e) => { if (!$("#picker").hidden && !e.target.closest("#picker, #month-btn")) closePicker(); });

// ---------- 데이터 ----------
function gridRange() {
  const start = addDays(view, -view.getDay());
  return [start, addDays(start, 42)];
}

// 달마다 받아 둔 일정 (출처별). 다시 오면 바로 보여 주고 뒤에서 새로 받는다
const miniChannel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("calendar-mini") : null;
miniChannel?.addEventListener("message", (e) => {
  if (e.data?.type === "request" && e.data.range === shownRange && monthCache.has(shownRange)) {
    const c = monthCache.get(shownRange);
    if (c.naver && c.google && c.kanban) miniChannel.postMessage({type:"snapshot", range:shownRange, events:[...c.naver,...c.google,...c.kanban]});
  }
});
const monthCache = new Map();   // range -> {naver, google, holidays}
let loadSeq = 0;
let shownRange = null;   // 지금 화면에 그린 달
function showRange(range) {
  const c = monthCache.get(range) || {};
  events = [...(c.naver || []), ...(c.google || []), ...(c.kanban || [])];
  if (c.holidays) holidays = new Map(c.holidays.map((h) => [h.date, h]));
  indexByDay();
  render();
}
async function fetchRange(range, { fresh = false, show = false, seq = 0, onPart = null } = {}) {
  const c = monthCache.get(range) || {};
  monthCache.set(range, c);
  const stillShowing = () => show && seq === loadSeq;
  const part = (p) => p.then((v) => { try { onPart?.(); } catch {} return v; });   // 미니 창: 한 출처씩 도착하는 대로 그린다
  const jobs = [
    part(api(`/api/events?${range}&sources=naver`).then((r) => { c.naver = r.events; if (stillShowing()) showRange(range); })),
    part(api(`/api/events?${range}&sources=google${fresh ? "&fresh=1" : ""}`).then((r) => {
      c.google = r.events; c.errors = r.errors;
      if (stillShowing()) { showRange(range); if (r.errors.length) toast(r.errors.join(" / ")); }
    })),
    part(api(`/api/events?${range}&sources=kanban`).then((r) => { c.kanban = r.events; if (stillShowing()) showRange(range); })),
    c.holidays ? Promise.resolve() : part(api(`/api/holidays?${range}`).then((r) => { c.holidays = r.days; if (stillShowing()) showRange(range); })),
  ];
  const res = await Promise.allSettled(jobs);
  if (res.every(x => x.status === "fulfilled")) miniChannel?.postMessage({type:"snapshot", range, events:[...(c.naver || []), ...(c.google || []), ...(c.kanban || [])]});
  const fail = res.find((x) => x.status === "rejected");
  if (fail && stillShowing()) toast("일정을 불러오지 못했습니다: " + fail.reason.message);
  if (monthCache.size > 12) monthCache.delete(monthCache.keys().next().value);
  return res;
}
function rangeOf(firstOfMonth) {
  const s = addDays(firstOfMonth, -firstOfMonth.getDay());
  return `start=${ymd(s)}&end=${ymd(addDays(s, 42))}`;
}
async function loadEvents({ fresh = true } = {}) {
  const range = rangeOf(view);
  const seq = ++loadSeq;
  if (monthCache.has(range)) showRange(range);      // 받아 둔 게 있으면 바로
  else if (shownRange !== range) { events = []; indexByDay(); render(); }   // 다른 달로 갈 때만 비운다
  shownRange = range;
  await fetchRange(range, { fresh, show: true, seq });
  if (seq !== loadSeq) return;
  // 앞뒤 달은 미리 받아 둔다
  for (const dm of [1, -1]) {
    const r = rangeOf(new Date(view.getFullYear(), view.getMonth() + dm, 1));
    if (!monthCache.has(r)) fetchRange(r).catch(() => {});
  }
}
// 저장·이동 뒤: 다른 달 저장본은 버리고, 지금 보는 달은 새 값이 올 때까지 그대로 둔다
// (비우면 잠깐 짧아진 화면 때문에 스크롤이 맨 위로 튄다)
const invalidateMonths = () => { for (const k of [...monthCache.keys()]) if (k !== shownRange) monthCache.delete(k); };

function eventDays(ev) {
  const days = [];
  if (ev.allDay) {
    let d = parseYmd(ev.start); const end = parseYmd(ev.end);
    do { days.push(ymd(d)); d = addDays(d, 1); } while (d < end);
    return days;
  }
  const s = new Date(ev.start), e = new Date(new Date(ev.end).getTime() - 1);
  let d = new Date(s.getFullYear(), s.getMonth(), s.getDate());
  do { days.push(ymd(d)); d = addDays(d, 1); } while (d <= e);
  return days;
}

const isHidden = (ev) => hidden.has(calKey(ev));
function visible(ev) {
  if (isHidden(ev)) return false;
  if ($("#hide-done").checked && ev.done) return false;
  return true;
}

function indexByDay() {
  byDay = new Map();
  for (const ev of mergeDups(events.filter(visible))) {
    for (const d of eventDays(ev)) {
      if (!byDay.has(d)) byDay.set(d, []);
      byDay.get(d).push(ev);
    }
  }
}

function colorRow(key, defColor, name, extra, onColor) {
  const li = el("li");
  paint(li, defColor);
  const pick = el("span", "color-pick"); pick.title = "글씨 색 바꾸기";
  const input = document.createElement("input"); input.type = "color"; input.value = defColor; input.setAttribute("aria-label", `${name} 색 바꾸기`);
  input.oninput = () => paint(li, input.value);
  input.onchange = () => onColor(input.value);
  pick.append(input);
  li.append(pick);
  if (extra) li.append(extra);
  return li;
}

const SOURCE_NAME = { naver: "네이버", google: "구글", kanban: "할 일" };
async function loadCalendars() {
  try { calendars = await api("/api/calendars"); } catch { calendars = []; }
  const dsel = $("#default-cal"); dsel.innerHTML = "";
  dsel.append(new Option("마지막에 쓴 캘린더", ""));
  for (const c of calendars.filter((c) => c.writable)) {
    dsel.append(new Option(`${SOURCE_NAME[c.source] || c.source} · ${c.name}`, c.source + "\u0000" + c.id));
  }
  dsel.value = store.get("defaultCal", "") || "";
  dsel.onchange = () => store.set("defaultCal", dsel.value || null);
  for (const src of ["naver", "google", "kanban"]) {
    const ul = $(`#cals-${src}`); if (!ul) continue; ul.innerHTML = "";
    for (const c of calendars.filter((c) => c.source === src)) {
      const key = src + "|" + c.id;
      const label = el("label");
      label.innerHTML = `<span class="name"></span>${c.writable ? "" : '<span class="ro">읽기 전용</span>'}<input type="checkbox" class="box">`;
      label.querySelector(".name").textContent = c.name;
      const cb = label.querySelector("input");
      cb.checked = !hidden.has(key);
      cb.onchange = () => {
        cb.checked ? hidden.delete(key) : hidden.add(key);
        store.set("hiddenCals", [...hidden]); indexByDay(); render();
      };
      ul.append(colorRow(key, calColors[key] || c.color, c.name, label, (v) => {
        calColors[key] = v; store.set("calColors", calColors); render();
      }));
    }
  }
  try { categories = await api("/api/naver/categories"); } catch { categories = []; }
  renderCategories();
}

function allCategories() {
  // 일정에 쓰인 범주 + 사용자가 '범주 추가'로 만든 범주(아직 일정이 없는 것)
  const list = categories.map((c) => ({ color: c.color, count: c.count }));
  for (const [num, v] of Object.entries(catSettings)) {
    if (v.added && !list.some((c) => c.color === num)) list.push({ color: num, count: 0 });
  }
  return list;
}

function renderCategories() {
  const ul = $("#cats"); ul.innerHTML = "";
  for (const cat of allCategories()) {
    const wrap = el("div", "cat-row");
    const name = document.createElement("input");
    name.className = "cat-name"; name.value = catSettings[cat.color]?.name || ""; name.placeholder = "이름 없는 범주";
    name.setAttribute("aria-label", "범주 이름");
    name.onchange = () => {
      catSettings[cat.color] = { ...catSettings[cat.color], name: name.value.trim() };
      store.set("catSettings", catSettings); render();
    };
    if (cat.count) wrap.append(name, el("span", "ro", `${cat.count.toLocaleString()}개`)); else wrap.append(name);
    ul.append(colorRow("cat|" + cat.color, catColor(cat.color), catName(cat.color), wrap, (v) => {
      catSettings[cat.color] = { ...catSettings[cat.color], color: v };
      store.set("catSettings", catSettings); render();
    }));
  }
}

const catForm = $("#cat-form");
let newCatNum = null;
function renderCatFormPalette() {
  const box = $("#cat-form-pal"); box.innerHTML = "";
  box.append(paletteGrid(newCatNum, (n) => {
    if (catSettings[n]?.name) { toast(`이미 '${catSettings[n].name}' 범주가 있는 색이에요`); return; }
    newCatNum = n; renderCatFormPalette(); catForm.name.focus();
  }, { pickUnnamed: true }));
}
$("#add-cat").onclick = () => {
  newCatNum = null; catForm.name.value = "";
  renderCatFormPalette();
  catForm.hidden = false; $("#add-cat").hidden = true;
};
$("#cat-cancel").onclick = () => { catForm.hidden = true; $("#add-cat").hidden = false; };
catForm.onsubmit = (e) => {
  e.preventDefault();
  if (!newCatNum) { toast("팔레트에서 색을 골라 주세요"); return; }
  catSettings[newCatNum] = { ...catSettings[newCatNum], name: catForm.name.value.trim(), added: true };
  store.set("catSettings", catSettings);
  catForm.hidden = true; $("#add-cat").hidden = false;
  renderCategories(); render();
};

// ---------- 그리기 ----------
// 할 일 카드(날짜 속성)는 체크박스 대신 작은 카드 표시 (완료는 할 일 화면에서)
function cardMark() {
  const m = el("span", "card-mark"); m.title = "할 일 카드 · 누르면 카드가 열려요";
  m.innerHTML = '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
  return m;
}
function checkbox(ev) {
  const cb = document.createElement("input");
  cb.type = "checkbox"; cb.className = "box"; cb.checked = ev.done; cb.disabled = !ev.canToggle;
  cb.setAttribute("aria-label", `${ev.title} ${ev.done ? "완료 해제" : "완료"}`);
  if (!ev.canToggle) cb.title = "반복 일정은 달력에서 날짜를 골라 체크해 주세요";
  else if (ev.recurring) cb.title = "반복 일정 완료는 이 프로그램에서만 보여요";
  else if (ev.doneLocal) cb.title = "네이버가 완료 표시를 받지 않는 일정(네이버 예약 등)이라 이 대시보드에서만 완료로 보여요";
  cb.onclick = (e) => e.stopPropagation();
  cb.onchange = async () => {
    const done = cb.checked;
    if (!ev.recurring) { toggleDone(ev, done, cb); return; }
    const scope = await askScope({
      title: `'${ev.title}' 반복 일정을 ${done ? "완료로 표시" : "완료 해제"}할까요?`,
      body: "반복 일정 완료는 이 프로그램에만 기록돼요 (네이버 · 구글 캘린더에는 보이지 않아요)",
      thisLabel: "이 날짜만", allLabel: "반복 전체", danger: false,
    });
    if (!scope) { cb.checked = !done; return; }
    toggleDone(ev, done, cb, scope);
  };
  return cb;
}

// 합친 일정의 체크: 네이버·구글 두 일정을 함께 (한쪽만 완료면 가로줄 표시)
function dupCheckbox(group) {
  const cb = checkbox({ title: group.title, done: group.done, canToggle: group.dup.some((x) => x.canToggle) });
  cb.indeterminate = !group.done && group.dup.some((x) => x.done);
  cb.title = cb.indeterminate ? "한쪽만 완료 · 누르면 둘 다 완료" : "네이버·구글 두 일정을 함께 체크";
  cb.onchange = async () => {
    const done = cb.checked;
    const targets = group.dup.filter((x) => x.canToggle && x.done !== done);
    let scope;
    if (targets.some((x) => x.recurring)) {
      scope = await askScope({
        title: `'${group.title}' 반복 일정을 ${done ? "완료로 표시" : "완료 해제"}할까요?`,
        body: "반복 일정 완료는 이 프로그램에만 기록돼요 (네이버 · 구글 캘린더에는 보이지 않아요)",
        thisLabel: "이 날짜만", allLabel: "반복 전체", danger: false,
      });
      if (!scope) { cb.checked = !done; return; }
    }
    for (const x of targets) await toggleDone(x, done, cb, x.recurring ? scope : undefined);
  };
  return cb;
}

// 하루 안의 일정: 네이버·구글 가리지 않고 종일 일정 먼저, 그다음 시작 시각 순 (완료를 아래로 두면 완료는 맨 아래)
const startMs = (ev) => (ev.allDay ? 0 : new Date(ev.start).getTime());
function sortDay(list) {
  const doneLast = $("#done-last").checked;
  return [...list].sort((a, b) => (doneLast ? a.done - b.done : 0) || b.allDay - a.allDay || startMs(a) - startMs(b)
    || a.title.localeCompare(b.title, "ko"));
}
// ---------- 네이버·구글에 같이 올린 일정 하나로 ----------
// 같은 날 시작하고 제목이 같은 네이버 일정 1 + 구글 일정 1 을 한 짝으로 (시간은 달라도 된다. 짝이 여럿이면 시간이 가까운 것끼리)
// 합친 것은 { ...색 기준 일정, 시각은 시간 기준 일정, dup: [원래 일정들] }
function mergeDups(list) {
  if (!$("#merge-dup").checked) return list;
  const groups = new Map();
  for (const ev of list) {
    if (ev.source !== "naver" && ev.source !== "google") continue;
    const k = eventDays(ev)[0] + "\n" + ev.title.trim().replace(/\s+/g, " ").toLowerCase();
    if (!groups.has(k)) groups.set(k, { naver: [], google: [] });
    groups.get(k)[ev.source].push(ev);
  }
  const merged = new Map(), skip = new Set();   // 네이버 일정 → 합친 것, 합쳐 들어간 구글 일정
  const gap = (a, b) => (a.allDay === b.allDay ? Math.abs(new Date(a.start) - new Date(b.start)) + Math.abs(new Date(a.end) - new Date(b.end)) : Number.MAX_SAFE_INTEGER);
  for (const g of groups.values()) {
    const pairs = g.naver.flatMap((n) => g.google.map((o) => [n, o])).sort((a, b) => gap(...a) - gap(...b));
    for (const [n, o] of pairs) {
      if (merged.has(n) || skip.has(o)) continue;
      const pick = (id) => ($(id).value === "google" ? o : n);
      const t = pick("#dup-time");
      merged.set(n, { ...pick("#dup-color"), start: t.start, end: t.end, allDay: t.allDay, id: `dup|${n.id}|${o.id}`, dup: [n, o], done: n.done && o.done });
      skip.add(o);
    }
  }
  return list.filter((ev) => !skip.has(ev)).map((ev) => merged.get(ev) || ev);
}
const dupBadge = (n) => { const b = el("span", "dup-n", String(n)); b.setAttribute("aria-hidden", "true"); return b; };
// 합친 일정에 올리거나 누르면 원래 일정들이 펼쳐진다
let dupTimer = null;
function closeDupPop() { clearTimeout(dupTimer); $("#dup-pop").hidden = true; }
function openDupPop(group, key, anchor, focus = false) {
  clearTimeout(dupTimer);
  if (!anchor.isConnected) return;
  const pop = $("#dup-pop"); pop.innerHTML = "";
  for (const ev of group.dup) {
    const row = el("div", "dup-row");
    row.append(el("div", "dup-cal", `${ev.source === "naver" ? "네이버" : "구글"} · ${ev.calendarName}`), makeChip(ev, key));
    pop.append(row);
  }
  pop.hidden = false;
  const r = anchor.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
  const left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
  const top = r.bottom + h + 4 > innerHeight - 8 ? r.top - h - 4 : r.bottom + 4;
  pop.style.left = `${left}px`; pop.style.top = `${Math.max(8, top)}px`;
  if (focus) pop.querySelector(".chip")?.focus();
}
const leaveDup = () => { clearTimeout(dupTimer); dupTimer = setTimeout(closeDupPop, 250); };
function bindDup(elm, group, key) {
  elm.setAttribute("aria-haspopup", "true");
  elm.setAttribute("aria-label", `${group.title}, 같은 일정 ${group.dup.length}개`);
  elm.onmouseenter = () => { clearTimeout(dupTimer); dupTimer = setTimeout(() => openDupPop(group, key, elm), 200); };
  elm.onmouseleave = leaveDup;
  elm.onclick = (e) => { e.stopPropagation(); openDupPop(group, key, elm); };
  elm.onkeydown = (e) => { if (e.target === elm && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openDupPop(group, key, elm, true); } };
}
$("#dup-pop").onmouseenter = () => clearTimeout(dupTimer);
$("#dup-pop").onmouseleave = leaveDup;
document.addEventListener("click", (e) => { if (!$("#dup-pop").hidden && !e.target.closest("#dup-pop")) closeDupPop(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#dup-pop").hidden) closeDupPop(); });
document.addEventListener("scroll", (e) => { if (e.target !== $("#dup-pop")) closeDupPop(); }, true);

// 오늘 칸이 화면 밖(월말 아래쪽 주)이면 스크롤해서 보이게
function revealToday() {
  const c = $("#grid .cell.today");
  if (c) c.scrollIntoView({ block: "nearest" });
}

function render() {
  // 다시 그려도 스크롤 위치는 그대로 (달력·날짜 목록·좁은 화면의 본문)
  const scrollers = [$("#grid"), $(".body"), $("#day-list"), $("main.cal")].filter(Boolean);
  const saved = scrollers.map((x) => [x, x.scrollTop, x.scrollLeft]);
  try { renderInner(); } finally { for (const [x, t, l] of saved) { x.scrollTop = t; x.scrollLeft = l; } }
  syncDow();
}
// 달력에 세로 스크롤바가 생기면 요일 줄도 그만큼 오른쪽을 비워 요일 글자가 날짜 칸 가운데와 맞게
function syncDow() {
  const g = $("#grid"), d = $(".dow");
  if (g && d) d.style.paddingRight = `${g.offsetWidth - g.clientWidth}px`;
}
function renderInner() {
  closeDupPop();
  $("#numeral").textContent = pad(view.getMonth() + 1);
  $("#year").firstChild.textContent = `${view.getFullYear()}년`;
  document.title = `${view.getFullYear()}년 ${view.getMonth() + 1}월`;
  const grid = $("#grid"); grid.innerHTML = "";
  const [start] = gridRange();
  const today = ymd(new Date());
  const weekKeys = [0, 7, 14, 21, 28, 35].map((i) => ymd(addDays(start, i)));
  const allOpen = weekKeys.every((k) => weekOpen(k));
  // 모든 주를 접은 상태: 6주가 화면 높이에 딱 맞게 (스크롤 없이). 칸마다 들어가는 만큼만 보이고 나머지는 'N개 더'
  const fit = !weekKeys.some((k) => weekOpen(k)) && matchMedia("(min-width: 1101px)").matches;
  grid.classList.toggle("fit", fit);
  const rowH = fit ? grid.clientHeight / 6 : 0;
  const wa = $("#wk-all");
  wa.innerHTML = svg(allOpen ? "i-collapse" : "i-expand");
  wa.title = allOpen ? "모든 주 접기" : "모든 주 펼치기"; wa.setAttribute("aria-label", wa.title);
  wa.setAttribute("aria-pressed", String(allOpen));
  // 모든 주 펼치기/접기: 이 달만이 아니라 모든 달에 같이 (주마다 따로 바꾼 것은 지운다)
  wa.onclick = () => {
    allWeeksOpen = !allOpen; fullWeeks.clear();
    store.set("allWeeksOpen", allWeeksOpen); store.set("fullWeeks", []); render();
  };
  // 여러 날 일정 이어서 보기: 주마다 막대를 줄(lane)에 배치
  const spanOn = $("#span-multi").checked;
  const weekLanes = [];
  const isMulti = (ev) => spanOn && eventDays(ev).length > 1;
  if (spanOn) {
    const seen = new Set();
    for (let w = 0; w < 6; w++) {
      const days = [...Array(7)].map((_, j) => ymd(addDays(start, w * 7 + j)));
      const segs = [];
      for (const [j, k] of days.entries()) {
        for (const ev of byDay.get(k) || []) {
          if (!isMulti(ev) || seen.has(ev.id + "|" + w)) continue;
          seen.add(ev.id + "|" + w);
          const evDays = eventDays(ev);
          const c0 = j, c1 = days.reduce((last, dk, jj) => (evDays.includes(dk) ? jj : last), j);
          segs.push({ ev, c0, c1, head: evDays[0] === k, tail: evDays[evDays.length - 1] === days[c1] });
        }
      }
      segs.sort((a, b) => a.c0 - b.c0 || (b.c1 - b.c0) - (a.c1 - a.c0));
      const lanes = [];
      for (const sg of segs) {
        let l = lanes.findIndex((end) => end < sg.c0);
        if (l < 0) { l = lanes.length; lanes.push(-1); }
        lanes[l] = sg.c1; sg.lane = l;
      }
      weekLanes.push({ segs, count: lanes.length });
    }
  }
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i), key = ymd(d);
    const wk = ymd(addDays(start, i - (i % 7)));
    const full = weekOpen(wk);
    const w = Math.floor(i / 7);
    // 화면 맞춤: 칸 높이에 들어가는 만큼만 여러 날 막대 줄을 보이고, 나머지는 그날의 'N개 더'로
    const maxLanes = fit ? Math.max(0, Math.floor((rowH - 12 - 22) / 22)) : Infinity;
    const laneCount = spanOn ? Math.min(weekLanes[w].count, maxLanes) : 0;
    if (i % 7 === 0 && spanOn) {
      for (const sg of weekLanes[w].segs) {
        if (sg.lane >= maxLanes) continue;   // 들어가지 않는 줄
        const bar = el("div", "span-bar" + (sg.ev.done ? " done" : "") + (sg.head ? " head" : "") + (sg.tail ? " tail" : ""));
        bar.style.gridRow = String(w + 1);
        bar.style.gridColumn = `${sg.c0 + 2} / ${sg.c1 + 3}`;
        bar.style.marginTop = `${32 + sg.lane * 22}px`;
        paint(bar, colorOf(sg.ev));
        bar.tabIndex = 0; bar.setAttribute("role", "button");
        if (sg.ev.dup) {
          bar.append(dupCheckbox(sg.ev), dupBadge(sg.ev.dup.length), el("span", "ttl", sg.ev.title));
          bindDup(bar, sg.ev, eventDays(sg.ev)[0]);
        } else {
          bar.title = `${sg.ev.calendarName} · ${sg.ev.title} (${whenText(sg.ev)})`;
          bar.append(checkbox(sg.ev), el("span", "ttl", sg.ev.title));   // 여러 날 일정도 완료 체크
          bar.onclick = (e) => { e.stopPropagation(); openEdit(sg.ev); };
          bar.onkeydown = (e) => { if (e.key === "Enter") openEdit(sg.ev); };
        }
        if (sg.ev.canEdit && !sg.ev.dup) {   // 반복 일정도: 놓으면 이 날짜만 / 반복 전체를 고른다
          bar.draggable = true;
          const from = eventDays(sg.ev)[0];
          bar.ondragstart = (e) => { dragging = { ev: sg.ev, from }; e.dataTransfer.effectAllowed = "copyMove"; e.dataTransfer.setData("text/plain", sg.ev.title); };
          bar.ondragend = () => { dragging = null; document.querySelectorAll(".drop").forEach((c) => c.classList.remove("drop")); };
        }
        grid.append(bar);
      }
    }
    if (i % 7 === 0) {
      const b = el("button", "wk-btn" + (full ? " on" : "")); b.type = "button";
      b.setAttribute("aria-pressed", String(full));
      b.title = full ? "이 주 접기" : "이 주 일정 전체 보기";
      b.setAttribute("aria-label", b.title);
      b.innerHTML = svg(full ? "i-collapse" : "i-expand");
      b.onclick = () => {
        fullWeeks.has(wk) ? fullWeeks.delete(wk) : fullWeeks.add(wk);   // 모든 달 공통 상태와 반대로 둔 주
        store.set("fullWeeks", [...fullWeeks].slice(-60)); render();
      };
      b.style.gridRow = String(w + 1); b.style.gridColumn = "1";
      grid.append(b);
    }
    const hol = holidays.get(key);
    const cell = el("div", "cell" + (full ? " full" : "") + (d.getMonth() !== view.getMonth() ? " other" : "") + (key === today ? " today" : "")
      + (key === selected ? " sel" : "") + (d.getDay() === 0 || hol?.off ? " red" : ""));
    const numRow = el("div", "num-row");
    numRow.append(el("span", "num", d.getDate()));
    if (key === today) numRow.append(el("span", "today-chip", "오늘"));
    if (hol) { const h = el("span", "hol" + (hol.off ? " off" : ""), hol.name); h.title = hol.name; numRow.append(h); }
    cell.append(numRow);
    cell.style.gridRow = String(w + 1); cell.style.gridColumn = String((i % 7) + 2);
    if (laneCount) { const sp = el("div", "lane-space"); sp.style.height = `${laneCount * 22}px`; cell.append(sp); }
    const all = sortDay(byDay.get(key) || []);
    const hiddenBars = spanOn && fit ? weekLanes[w].segs.filter((sg) => sg.lane >= maxLanes && sg.c0 <= i % 7 && i % 7 <= sg.c1).map((sg) => sg.ev) : [];
    const list = [...hiddenBars, ...all.filter((ev) => !isMulti(ev))];
    let cap = Math.max(1, 4 - laneCount), slots = Infinity;
    if (fit) {   // 칸 높이에 들어가는 줄 수 (날짜 줄 · 여러 날 막대 줄을 빼고, 한 줄 22px)
      slots = Math.max(0, Math.floor((rowH - 12 - 22 - laneCount * 22) / 22));
      cap = list.length <= slots ? list.length : Math.max(0, slots - 1);
    }
    for (const ev of full ? list : list.slice(0, cap)) {
      cell.append(makeChip(ev, key));
    }
    if (!full && list.length > cap) {
      const m = el("button", "more", `${list.length - cap}개 더`); m.type = "button";
      m.setAttribute("aria-haspopup", "dialog");
      m.onclick = (e) => { e.stopPropagation(); selected = key; render(); openDayPop(key); };
      // 화면 맞춤에서 칸에 한 줄도 남지 않으면(여러 날 막대가 많을 때) 날짜 줄 오른쪽에 붙인다
      if (fit && slots === 0) { m.classList.add("inline"); numRow.append(m); } else cell.append(m);
    }
    cell.dataset.day = key;
    cell.ondragover = (e) => { if (dragging) { e.preventDefault(); e.dataTransfer.dropEffect = e.ctrlKey ? "copy" : "move"; cell.classList.add("drop"); } };
    cell.ondragleave = (e) => { if (!cell.contains(e.relatedTarget)) cell.classList.remove("drop"); };
    cell.ondrop = (e) => {   // Ctrl 을 누른 채 놓으면 복사, 아니면 옮기기
      e.preventDefault(); cell.classList.remove("drop");
      if (!dragging) return;
      if (e.ctrlKey) copyEvent(dragging.ev, dragging.from, key); else moveEvent(dragging.ev, dragging.from, key);
    };
    cell.onclick = () => { selected = key; render(); };
    cell.ondblclick = (e) => { if (!e.target.closest(".chip, .more")) { selected = key; openAdd(key); } };
    grid.append(cell);
  }
  renderDay();
}

function makeChip(ev, key) {
  const chip = el("div", "chip" + (ev.done ? " done" : ""));
  if (ev.dup) {   // 합친 일정: 체크는 둘 함께, 끌기는 펼친 뒤 각각
    chip.classList.add("dup");
    chip.tabIndex = 0; chip.setAttribute("role", "button");
    paint(chip, colorOf(ev));
    chip.append(dupCheckbox(ev));
    if (!ev.allDay) { chip.classList.add("has-t"); chip.append(el("span", "t", hm(new Date(ev.start)))); }
    chip.append(dupBadge(ev.dup.length), el("span", "ttl", ev.title));
    bindDup(chip, ev, key);
    return chip;
  }
  if (ev.canEdit) {
    chip.draggable = true;
    chip.ondragstart = (e) => {
      dragging = { ev, from: key };
      e.dataTransfer.effectAllowed = "copyMove";
      e.dataTransfer.setData("text/plain", ev.title);
      chip.classList.add("dragging");
      closeDayPop();
      setTimeout(closeDupPop);   // 끌기 시작한 뒤에 닫아야 끌기가 끊기지 않는다
    };
    chip.ondragend = () => { chip.classList.remove("dragging"); dragging = null; document.querySelectorAll(".drop").forEach((c) => c.classList.remove("drop")); };
  }
  chip.tabIndex = 0; chip.setAttribute("role", "button");
  chip.onkeydown = (e) => { if (e.key === "Enter" && e.target === chip) { e.preventDefault(); openEdit(ev); } };
  paint(chip, colorOf(ev));
  chip.title = `${ev.calendarName} · ${ev.title}` + (ev.memo ? `\n\n${ev.memo}` : "");
  chip.append(ev.source === "kanban" ? cardMark() : checkbox(ev));
  if (!ev.allDay) { chip.classList.add("has-t"); chip.append(el("span", "t", hm(new Date(ev.start)))); }
  chip.append(el("span", "ttl", ev.title));
  chip.onclick = (e) => { e.stopPropagation(); closeDayPop(); selected = key; render(); openEdit(ev); };
  return chip;
}

let dragging = null;
function shiftBody(ev, days) {
  if (ev.allDay) {
    const s = addDays(parseYmd(ev.start), days), last = addDays(parseYmd(ev.end), days - 1);
    return { date: ymd(s), endDate: ymd(last), allDay: true };
  }
  const s = new Date(ev.start), e = new Date(ev.end);
  const ns = addDays(s, days), ne = addDays(e, days);
  return { date: ymd(ns), endDate: ymd(ne), allDay: false, startTime: hm(ns), endTime: hm(ne) };
}
async function moveEvent(ev, from, to) {
  const days = Math.round((parseYmd(to) - parseYmd(from)) / 86400000);
  if (!days) return;
  if (ev.recurring) { moveRecurring(ev, to, days); return; }
  try {
    await api(`/api/events?id=${encodeURIComponent(ev.id)}`, { method: "PATCH", body: JSON.stringify(shiftBody(ev, days)) });
    selected = to;
    invalidateMonths();
    await loadEvents();
    toast(`'${ev.title}' 일정을 ${parseYmd(to).getMonth() + 1}월 ${parseYmd(to).getDate()}일로 옮겼습니다`, { action: "되돌리기", onAction: async () => {
      try { await api(`/api/events?id=${encodeURIComponent(ev.id)}`, { method: "PATCH", body: JSON.stringify(shiftBody(ev, 0)) }); selected = from; invalidateMonths(); loadEvents(); }
      catch (err) { toast("되돌리기 실패: " + err.message); }
    } });
  } catch (err) { toast("옮기기 실패: " + err.message); }
}
// 반복 일정 끌어 옮기기: 그 회차만 옮긴다 (반복 전체는 일정 창에서)
async function moveRecurring(ev, to, days) {
  const d = parseYmd(to), when = `${d.getMonth() + 1}월 ${d.getDate()}일`;
  const scope = await askScope({
    title: `'${ev.title}' 이 날짜만 ${when}로 옮길까요?`,
    body: "다른 날의 반복 일정은 그대로예요. 반복 전체를 옮기려면 일정을 눌러 날짜를 바꾸세요",
    thisLabel: "이 날짜만 옮기기", allLabel: null, danger: false,
  });
  if (!scope) return;
  try {
    await api(`/api/events?id=${encodeURIComponent(ev.id)}`, { method: "PATCH", body: JSON.stringify({ ...shiftBody(ev, days), occurrence: true }) });
    selected = to; invalidateMonths(); await loadEvents();
    toast(`'${ev.title}' 이 날짜만 ${when}로 옮겼습니다`);
  } catch (err) { toast("옮기기 실패: " + err.message); }
}

// 'N개 더' → 그 날짜 칸 옆에 붙는 작은 창
let popDay = null;
// 주 펼치기: 기본은 allWeeksOpen(모든 달 공통), fullWeeks 는 그 반대로 바꾼 주 (그 주 일요일 날짜)
let allWeeksOpen = store.get("allWeeksOpen", true);   // 처음에는 모든 주 펼치기
let fullWeeks = new Set(store.get("fullWeeks", []));
const weekOpen = (wk) => allWeeksOpen !== fullWeeks.has(wk);
function openDayPop(key) {
  popDay = key;
  const pop = $("#day-pop");
  const d = parseYmd(key);
  $("#day-pop-title").textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 ${"일월화수목금토"[d.getDay()]}요일`;
  const box = $("#day-pop-list"); box.innerHTML = "";
  for (const ev of sortDay(byDay.get(key) || [])) box.append(makeChip(ev, key));
  pop.hidden = false;
  const cell = [...document.querySelectorAll(".cell")].find((c) => c.dataset.day === key);
  const r = cell.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight;
  let left = r.right + 8;
  if (left + w > innerWidth - 16) left = r.left - w - 8;      // 오른쪽에 자리가 없으면 왼쪽에
  left = Math.max(16, left);
  const top = Math.min(Math.max(16, r.top), innerHeight - h - 16);
  pop.style.left = `${left}px`; pop.style.top = `${Math.max(16, top)}px`;
  box.querySelector(".chip")?.focus();
}
function closeDayPop() { $("#day-pop").hidden = true; popDay = null; }
$("#day-pop-x").onclick = closeDayPop;
document.addEventListener("click", (e) => { if (popDay && !e.target.closest("#day-pop, #dup-pop, .more, dialog")) closeDayPop(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && popDay) closeDayPop(); });
addEventListener("resize", closeDayPop);
// 창 크기가 바뀌면 (화면 맞춤 달력의) 칸마다 들어가는 일정 수를 다시 센다
let resizeT = null, lastGridH = 0;
new ResizeObserver(() => {
  const g = $("#grid");
  syncDow();
  if (!g.classList.contains("fit") || Math.abs(g.clientHeight - lastGridH) < 2) return;   // 화면 맞춤일 때 높이가 바뀌면만
  lastGridH = g.clientHeight;
  clearTimeout(resizeT); resizeT = setTimeout(() => { if (document.body.dataset.view !== "kanban") render(); }, 120);
}).observe($("#grid"));
addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (document.body.dataset.view !== "kanban") render(); }, 150); });

function whenText(ev) {
  if (ev.allDay) {
    const s = parseYmd(ev.start), last = addDays(parseYmd(ev.end), -1);
    return last > s ? `${md(s)}–${md(last)} 종일` : "종일";
  }
  const s = new Date(ev.start), e = new Date(ev.end);
  const lastMoment = new Date(e.getTime() - 1);
  if (ymd(s) === ymd(lastMoment)) return `${hm(s)}–${hm(e)}`;
  return `${md(s)} ${hm(s)} – ${md(e)} ${hm(e)}`;
}

function agendaItem(ev, { showDate = false } = {}) {
  const li = el("li", ev.done ? "done" : "");
  paint(li, colorOf(ev));
  const body = el("button", "item"); body.type = "button";
  const title = el("span", "title");
  if (ev.dup) title.append(dupBadge(ev.dup.length));
  title.append(ev.title);
  body.append(title);
  const meta = el("span", "meta");
  const parts = [];
  if (showDate) parts.push(ev.allDay ? ev.start.replaceAll("-", ".") : ymd(new Date(ev.start)).replaceAll("-", "."));
  parts.push(whenText(ev), ev.dup ? ev.dup.map((x) => x.calendarName).join(" + ") : ev.calendarName);
  if (ev.category) parts.push(catName(ev.category));
  if (ev.location) parts.push(ev.location);
  meta.append(el("span", null, parts.join(" · ")));
  if (!ev.canToggle) meta.insertAdjacentHTML("beforeend", svg("i-repeat"));
  if (ev.attachments?.length) meta.insertAdjacentHTML("beforeend", svg("i-clip"));
  body.append(meta);
  // 합친 일정의 메모: 서로 다르면 둘 다 (어느 쪽인지 붙여서), 같거나 한쪽만 있으면 하나
  const memos = (ev.dup || [ev]).filter((x, i, all) => x.memo?.trim() && all.findIndex((y) => y.memo?.trim() === x.memo.trim()) === i);
  for (const x of memos) {
    if (memos.length > 1) body.append(el("span", "memo-src", x.source === "naver" ? "네이버 메모" : "구글 메모"));
    const memo = el("span", "memo", x.memo); memo.title = "메모 넓게 보기";
    memo.onclick = (e) => { e.stopPropagation(); openMemoFor(x); };
    body.append(memo);
  }
  if (ev.dup) {
    bindDup(body, ev, eventDays(ev)[0]);
    li.append(dupCheckbox(ev), body);
  } else {
    body.onclick = () => openEdit(ev);
    li.append(ev.source === "kanban" ? cardMark() : checkbox(ev), body);
  }
  return li;
}

function renderDay() {
  const d = parseYmd(selected);
  const hol = holidays.get(selected);
  $("#day-title").textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 ${"일월화수목금토"[d.getDay()]}요일` + (hol ? ` · ${hol.name}` : "");
  $("#day-title").classList.toggle("red", d.getDay() === 0 || !!hol?.off);
  const list = sortDay(byDay.get(selected) || []);
  const doneN = list.filter((e) => e.done).length;
  $("#day-count").textContent = list.length ? `${doneN}/${list.length} 완료` : "";
  const ul = $("#day-list"); ul.innerHTML = "";
  if (!list.length) { ul.append(el("li", "empty", "일정 없음")); return; }
  for (const ev of list) ul.append(agendaItem(ev));
}

// 반복 일정 회차 id 의 앞부분 (같은 반복의 다른 회차도 이것으로 시작): 네이버 'naver|href|시작', 구글 'google|캘린더|원본_날짜'
const seriesPrefix = (ev) => ev.id.slice(0, ev.id.lastIndexOf(ev.source === "naver" ? "|" : "_") + 1);
async function toggleDone(ev, done, cb, scope) {
  cb.disabled = true;
  try {
    const r = await api("/api/done", { method: "POST", body: JSON.stringify({ id: ev.id, done, ...(scope ? { scope } : {}) }) });
    const local = !!r.local && done;
    const pre = scope === "all" ? seriesPrefix(ev) : null;
    const hit = (x) => x.id === ev.id || (pre && x.id.startsWith(pre));
    for (const x of events) if (hit(x)) { x.done = done; x.doneLocal = local; }
    for (const c of monthCache.values()) for (const k of ["naver", "google"]) for (const x of c[k] || []) if (hit(x)) { x.done = done; x.doneLocal = local; }
    if (r.local) toast(done ? "네이버 예약 같은 일정은 네이버에 완료 표시를 할 수 없어서, 이 대시보드에서만 완료로 보여요" : "완료를 풀었어요 (대시보드에서만 표시하던 일정)", { ms: 5000 });
    indexByDay(); render();
  } catch (err) {
    cb.checked = !done; cb.disabled = false;
    toast("완료 표시 실패: " + err.message);
  }
}

// ---------- 상태 ----------
async function refreshStatus() {
  let st;
  try { st = await api("/api/status"); } catch { $("#sync").textContent = "서버 연결 끊김"; return; }
  $("#stale").hidden = st.version === API_VERSION;
  window.__appAlarms = !!st.appAlarms;
  const n = st.naver;
  let txt = "";
  if (n.state === "syncing") txt = `네이버 불러오는 중 ${n.done}/${n.total}`;
  else if (n.state === "error") txt = "네이버 오류";
  else if (n.state === "no_credentials") txt = "네이버 계정 없음";
  else if (n.last) txt = `동기화 ${n.last.slice(11, 16)}`;
  $("#sync").textContent = txt;
  $("#sync").title = n.error || "";

  const g = st.google, box = $("#google-connect");
  if (g.state === "connected" && !g.error) box.hidden = true;
  else {
    box.hidden = false;
    const msg = {
      no_credentials: "구글 연결 전",
      disconnected: "구글 계정 연결 전",
      connecting: "브라우저에서 구글 로그인을 마쳐주세요",
      expired: "구글 로그인이 만료됐어요. 다시 연결해 주세요",
      error: "연결 오류: " + (g.error || ""),
      connected: "오류: " + (g.error || ""),
    }[g.state] || g.state;
    box.replaceChildren(el("span", null, msg));
    const b = el("button", "btn ghost", g.state === "connecting" ? "다시 시도" : "구글 연결"); b.type = "button";
    b.onclick = () => window.connectGoogle();
    box.append(b);
  }
  const sig = n.state + g.state;
  if (refreshStatus._prev && refreshStatus._prev !== sig && n.state !== "syncing") { await loadCalendars(); await loadEvents(); }
  refreshStatus._prev = sig;
}

// ---------- 일정 추가 / 수정 ----------
let editing = null;      // 수정 중인 일정 (없으면 추가)
let original = null;     // 열었을 때의 폼 값 (바뀐 것만 보내고, 닫을 때 버릴지 묻는 데 씀)
const f = $("#form");

// 시간 칸: 직접 입력은 24시간제로 해석(09 → 오전 9시, 21 → 오후 9시), 목록에서 고르기, 오전/오후 버튼은 12시간 넘기기
function timeField(root, onCommit) {
  const hidden = root.querySelector("input[type=hidden]");
  const input = root.querySelector(".tf-input");
  const ampm = root.querySelector(".ampm");
  const list = root.querySelector(".tf-list");
  const toMin = (v) => { const [h, m] = v.split(":").map(Number); return h * 60 + m; };
  const fromMin = (n) => { n = ((n % 1440) + 1440) % 1440; return `${pad(Math.floor(n / 60))}:${pad(n % 60)}`; };
  const label = (v) => { const [h, m] = v.split(":").map(Number); return [h < 12 ? "오전" : "오후", `${pad(h % 12 || 12)}:${pad(m)}`]; };

  function set(v, commit = false) {
    hidden.value = v;
    const [ap, t] = label(v);
    ampm.textContent = ap; input.value = t;
    if (commit) onCommit?.(v);
  }
  function parse(text) {
    const s = text.trim();
    let h, m = 0;
    const colon = s.match(/^(\d{1,2})\s*[:.]\s*(\d{1,2})$/);
    if (colon) { h = +colon[1]; m = +colon[2]; }
    else {
      const d = s.replace(/\D/g, "");
      if (!d) return null;
      if (d.length <= 2) h = +d;
      else if (d.length === 3) { h = +d[0]; m = +d.slice(1); }
      else { h = +d.slice(0, 2); m = +d.slice(2, 4); }
    }
    if (/오후|pm/i.test(s) && h < 12) h += 12;
    if (/오전|am/i.test(s) && h === 12) h = 0;
    if (h > 23 || m > 59) return null;
    return `${pad(h)}:${pad(m)}`;
  }
  function buildList() {
    list.innerHTML = "";
    for (let n = 0; n < 1440; n += 60) {
      const v = fromMin(n), [ap, t] = label(v);
      const li = el("li", null, `${ap} ${t}`); li.dataset.v = v; li.setAttribute("role", "option");
      li.onmousedown = (e) => { e.preventDefault(); typed = false; set(v, true); close(); };
      list.append(li);
    }
  }
  function open() {
    if (input.disabled) return;
    if (!list.children.length) buildList();
    list.hidden = false;
    const cur = toMin(hidden.value), near = Math.floor(cur / 60) * 60;
    for (const li of list.children) li.classList.toggle("on", li.dataset.v === hidden.value);
    const target = [...list.children].find((li) => toMin(li.dataset.v) >= near) || list.lastChild;
    list.scrollTop = target.offsetTop - 64;
  }
  function close() { list.hidden = true; }
  let typed = false;   // 사용자가 직접 친 경우에만 24시간제로 다시 해석한다 (보이는 12시간 표시를 다시 읽지 않도록)
  function commitTyped() {
    if (!typed) { set(hidden.value); return; }
    typed = false;
    const v = parse(input.value);
    if (v) set(v, v !== hidden.value); else set(hidden.value);
  }
  input.addEventListener("input", () => { typed = true; });
  input.addEventListener("focus", () => { open(); input.select(); });
  input.addEventListener("click", open);
  input.addEventListener("blur", () => { commitTyped(); close(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); commitTyped(); close(); }
    else if (e.key === "Escape" && !list.hidden) { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const base = typed ? parse(input.value) || hidden.value : hidden.value;
      typed = false;
      set(fromMin(toMin(base) + (e.key === "ArrowUp" ? 15 : -15)), true);
    }
  });
  ampm.onclick = () => { typed = false; set(fromMin(toMin(hidden.value) + 720), true); };
  return { set, get: () => hidden.value, toMin, fromMin };
}

const tfStart = timeField($("#tf-start"), (v) => {
  // 시작을 옮기면 종료도 같은 길이만큼 따라간다
  const dur = Math.max(30, tfStart.toMin(lastStart.end) - tfStart.toMin(lastStart.start));
  tfEnd.set(tfStart.fromMin(tfStart.toMin(v) + dur));
  if (tfStart.toMin(v) + dur >= 1440 && f.endDate.value === f.date.value) f.endDate.value = ymd(addDays(parseYmd(f.date.value), 1));
  rememberTimes();
});
const tfEnd = timeField($("#tf-end"), () => rememberTimes());
let lastStart = { start: "09:00", end: "10:00" };
const rememberTimes = () => { lastStart = { start: tfStart.get(), end: tfEnd.get() }; };

// 시작 날짜를 바꾸면 종료 날짜도 같은 간격만큼 따라간다
let lastDate = null;
f.date.addEventListener("focus", () => { lastDate = f.date.value; });
f.date.addEventListener("change", () => {
  if (!f.date.value) return;
  const prev = lastDate || f.date.value;
  const gap = f.endDate.value ? Math.round((parseYmd(f.endDate.value) - parseYmd(prev)) / 86400000) : 0;
  f.endDate.value = ymd(addDays(parseYmd(f.date.value), Math.max(0, gap)));
  lastDate = f.date.value;
});
f.endDate.addEventListener("change", () => {
  if (f.endDate.value && f.date.value && f.endDate.value < f.date.value) f.endDate.value = f.date.value;
});

function fillCalendarSelect(ev) {
  const sel = f.cal; sel.innerHTML = "";
  const last = store.get("defaultCal", null) || store.get("lastCal", null);
  for (const [src, label] of [["naver", "네이버"], ["google", "구글"]]) {
    const cals = calendars.filter((c) => c.source === src && (c.writable || (ev && c.id === ev.calendarId)));
    if (!cals.length) continue;
    const og = document.createElement("optgroup"); og.label = label;
    for (const c of cals) {
      const o = el("option", null, c.name); o.value = src + "\u0000" + c.id;
      if (ev ? (src === ev.source && c.id === ev.calendarId) : last === o.value) o.selected = true;
      og.append(o);
    }
    sel.append(og);
  }
}

// 구글 일정 색 (API 의 colorId · 색은 구글 캘린더 화면과 같게)
const GOOGLE_COLORS = [["11", "토마토", "#d50000"], ["4", "연분홍", "#e67c73"], ["6", "귤색", "#f4511e"], ["5", "바나나", "#f6bf26"],
  ["2", "세이지", "#33b679"], ["10", "바질", "#0b8043"], ["7", "공작", "#039be5"], ["9", "블루베리", "#3f51b5"],
  ["1", "라벤더", "#7986cb"], ["3", "포도", "#8e24aa"], ["8", "흑연", "#616161"]];
let formColor = "";
const googleColor = (id) => GOOGLE_COLORS.find((c) => c[0] === id);
const formSource = () => (f.cal.value || "").split(String.fromCharCode(0))[0];
// 범주: 제목 왼쪽 동그라미를 누르면 네이버와 같은 팔레트가 열린다 (구글 캘린더면 구글 일정 색)
let formCat = "";
const catValue = () => formCat;
function calColorOfForm() {
  const [src, id] = (f.cal.value || "").split("\u0000");
  const c = calendars.find((x) => x.source === src && x.id === id);
  return c ? calColors[src + "|" + id] || c.color : "var(--muted)";
}
function fillCategoryChips(current) {   // (이름은 예전 그대로) 범주 값과 동그라미를 맞춘다
  formCat = current || "";
  paintDot();
}
function paintDot() {
  const dot = $("#cat-dot"), g = formSource() === "google", gc = g ? googleColor(formColor) : null;
  dot.style.setProperty("--c", gc ? gc[2] : !g && formCat ? catColor(formCat) : calColorOfForm());
  dot.classList.toggle("none", g ? !gc : !formCat);
  dot.title = g ? (gc ? `일정 색: ${gc[1]}` : "일정 색: 기본 (캘린더 색)") : formCat ? `범주: ${catName(formCat)}` : "범주 없음 (캘린더 색)";
  dot.setAttribute("aria-label", dot.title + " · 바꾸기");
  $("#cat-pop").hidden = true;
}
function fillGoogleColor(id) { formColor = id || ""; paintDot(); }
function googlePalette() {
  const box = el("div", "gpal");
  for (const [id, name, hex] of GOOGLE_COLORS) {
    const b = el("button", "gpal-cell" + (formColor === id ? " on" : "")); b.type = "button";
    b.style.setProperty("--c", hex); b.title = name; b.setAttribute("aria-label", name); b.setAttribute("aria-pressed", String(formColor === id));
    b.onclick = () => fillGoogleColor(id);
    box.append(b);
  }
  return box;
}
function openCatPop() {
  if ($("#cat-dot").disabled) return;
  const pop = $("#cat-pop"); pop.innerHTML = "";
  const g = formSource() === "google";
  pop.classList.toggle("google", g);
  if (g) {
    const base = el("button", "pal-none" + (formColor ? "" : " on"), "기본 (캘린더 색)"); base.type = "button";
    base.onclick = () => fillGoogleColor("");
    pop.append(googlePalette(), base);
    pop.hidden = false;
    pop.querySelector(".gpal-cell.on, .pal-none")?.focus();
    return;
  }
  const none = el("button", "pal-none" + (formCat ? "" : " on"), "범주 없음 (캘린더 색)"); none.type = "button";
  none.onclick = () => fillCategoryChips("");
  pop.append(none, paletteGrid(formCat, (n) => fillCategoryChips(n)));
  pop.hidden = false;
  pop.querySelector(".pal-cell.on, .pal-none")?.focus();
}
$("#cat-dot").onclick = (e) => { e.stopPropagation(); $("#cat-pop").hidden ? openCatPop() : ($("#cat-pop").hidden = true); };
document.addEventListener("click", (e) => { if (!$("#cat-pop").hidden && !e.target.closest("#cat-pop, #cat-dot")) $("#cat-pop").hidden = true; });
$("#cat-pop").addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); $("#cat-pop").hidden = true; $("#cat-dot").focus(); } });

// 알림: 줄마다 프리셋 하나, '직접 입력'이면 날짜·시간을 정한다. 등록·수정 모두에서 편집
const ALARM_PRESETS = [[0, "정시"], [5, "5분 전"], [10, "10분 전"], [15, "15분 전"], [30, "30분 전"], [60, "1시간 전"],
  [120, "2시간 전"], [180, "3시간 전"], [720, "12시간 전"], [1440, "1일(24시간) 전"], [2880, "2일(48시간) 전"],
  [10080, "1주일(168시간) 전"]];
let alarmRows = [];   // [{min}] 또는 [{custom:true, date:'YYYY-MM-DD', time:'HH:MM'}]
function alarmLabel(m) {
  const p = ALARM_PRESETS.find(([v]) => v === m);
  if (p) return p[1];
  if (m % 1440 === 0) return `${m / 1440}일 전`;
  if (m % 60 === 0) return `${m / 60}시간 전`;
  return `${m}분 전`;
}
function eventStart() {   // 폼에 적힌 시작 시각 (종일이면 그날 0시)
  const d = parseYmd(f.date.value || selected);
  if (!f.allDay.checked) { const [h, m] = tfStart.get().split(":").map(Number); d.setHours(h, m); }
  return d;
}
function rowMinutes(r) {
  if (!r.custom) return r.min;
  const [y, mo, d] = r.date.split("-").map(Number), [h, mi] = r.time.split(":").map(Number);
  return Math.round((eventStart() - new Date(y, mo - 1, d, h, mi)) / 60000);
}
const alarmMinutes = () => [...new Set(alarmRows.map(rowMinutes))].sort((a, b) => a - b);
function setAlarmRows(mins) {
  const start = eventStart();
  alarmRows = mins.map((m) => {
    if (ALARM_PRESETS.some(([v]) => v === m)) return { min: m };
    const at = new Date(start.getTime() - m * 60000);
    return { custom: true, date: ymd(at), time: hm(at) };
  });
  renderAlarms();
}
function renderAlarms() {
  const ul = $("#alarm-list"); ul.innerHTML = "";
  alarmRows.forEach((r, i) => {
    const li = el("li", "alarm-row");
    const sel = document.createElement("select"); sel.setAttribute("aria-label", "알림 시각");
    sel.append(new Option("직접 입력", "custom"));
    for (const [v, label] of ALARM_PRESETS) sel.append(new Option(label, String(v)));
    sel.value = r.custom ? "custom" : String(r.min);
    sel.onchange = () => {
      if (sel.value === "custom") {
        const at = new Date(eventStart().getTime() - (r.min || 0) * 60000);
        alarmRows[i] = { custom: true, date: ymd(at), time: hm(at) };
      } else alarmRows[i] = { min: Number(sel.value) };
      renderAlarms();
    };
    li.append(sel);
    if (r.custom) {
      const d = document.createElement("input"); d.type = "date"; d.value = r.date; d.setAttribute("aria-label", "알림 날짜");
      d.onchange = () => { r.date = d.value; };
      const tf = el("div", "tf tf-small");
      tf.innerHTML = `<button type="button" class="ampm">오전</button><input class="tf-input" inputmode="numeric" autocomplete="off" aria-label="알림 시간"><input type="hidden"><ul class="tf-list" role="listbox" hidden></ul>`;
      const field = timeField(tf, (v) => { r.time = v; });
      field.set(r.time);
      li.append(d, tf);
    }
    const x = el("button", "icon-btn alarm-del"); x.type = "button";
    x.innerHTML = svg("i-x"); x.setAttribute("aria-label", "이 알림 삭제"); x.title = "삭제";
    x.onclick = () => { alarmRows.splice(i, 1); renderAlarms(); };
    li.append(x);
    ul.append(li);
  });
  if (!alarmRows.length) ul.append(el("li", "alarm-none", "알림 없음"));
}
$("#alarm-add").onclick = () => {
  if (editing?.source === "google" && alarmRows.length >= 5) { toast("구글 일정은 알림을 5개까지 둘 수 있어요"); return; }
  const used = new Set(alarmRows.filter((r) => !r.custom).map((r) => r.min));
  const next = ALARM_PRESETS.find(([v]) => !used.has(v));
  alarmRows.push({ min: next ? next[0] : 0 });
  renderAlarms();
  $("#alarm-list").lastChild.querySelector("select")?.focus();
};

// 반복 (새 일정에서만): 네이버 캘린더 반복 설정과 같은 항목
const WD_KEYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"], WD_KO = "일월화수목금토";
function repeatStart() { return parseYmd(f.date.value || selected); }
function resetRepeat() {
  f.repeat.value = ""; f.repeatInterval.value = 1;
  f.querySelector("input[name=repeatEnd][value=never]").checked = true;
  f.repeatUntil.value = ""; f.repeatCount.value = 10;
  f.querySelector("input[name=repeatMode][value=date]").checked = true;
  for (const cb of f.querySelectorAll("input[name=repeatDay]")) cb.checked = false;
  syncRepeat();
}
function syncRepeat() {
  const kind = f.repeat.value, d = repeatStart();
  $("#repeat-more").hidden = !kind;
  $("#repeat-unit").textContent = { DAILY: "일", WEEKLY: "주", MONTHLY: "개월", YEARLY: "년" }[kind] || "";
  $("#repeat-interval-row").hidden = kind === "YEARLY";
  $("#repeat-days").hidden = kind !== "WEEKLY";
  if (kind === "WEEKLY" && ![...f.querySelectorAll("input[name=repeatDay]")].some((c) => c.checked)) {
    f.querySelector(`input[name=repeatDay][value=${WD_KEYS[d.getDay()]}]`).checked = true;
  }
  const nth = Math.floor((d.getDate() - 1) / 7) + 1;
  $("#repeat-modes").hidden = !(kind === "MONTHLY" || kind === "YEARLY");
  const pre = kind === "YEARLY" ? `${d.getMonth() + 1}월 ` : "";
  $("#mode-date").textContent = `${pre}${d.getDate()}일`;
  $("#mode-nth").textContent = `${pre}${nth}번째 ${WD_KO[d.getDay()]}요일`;
  const end = f.querySelector("input[name=repeatEnd]:checked").value;
  f.repeatUntil.disabled = end !== "until"; f.repeatCount.disabled = end !== "count";
  if (end === "until" && !f.repeatUntil.value) f.repeatUntil.value = ymd(addDays(d, kind === "DAILY" ? 30 : 365));
  $("#repeat-summary").textContent = kind ? repeatSummary() : "";
}
function repeatSummary() {
  const kind = f.repeat.value, d = repeatStart(), n = Number(f.repeatInterval.value) || 1;
  const mode = f.querySelector("input[name=repeatMode]:checked").value;
  let what = "";
  if (kind === "DAILY") what = n > 1 ? `${n}일마다` : "매일";
  if (kind === "WEEKLY") {
    const days = [...f.querySelectorAll("input[name=repeatDay]:checked")].map((c) => WD_KO[WD_KEYS.indexOf(c.value)]);
    what = `${n > 1 ? `${n}주마다` : "매주"} ${days.join(", ")}요일`;
  }
  if (kind === "MONTHLY") what = `${n > 1 ? `${n}개월마다` : "매월"} ${mode === "nth" ? $("#mode-nth").textContent : $("#mode-date").textContent}`;
  if (kind === "YEARLY") what = `매년 ${mode === "nth" ? $("#mode-nth").textContent : $("#mode-date").textContent}`;
  const time = f.allDay.checked ? "종일" : (() => {
    const [a, b] = [tfStart.get(), tfEnd.get()].map((v) => v.split(":").map(Number));
    const lab = ([h, m]) => `${h < 12 ? "오전" : "오후"} ${pad(h % 12 || 12)}:${pad(m)}`;
    const mins = (b[0] * 60 + b[1]) - (a[0] * 60 + a[1]);
    return `${lab(a)} - ${lab(b)}` + (mins > 0 ? ` (${mins % 60 ? `${Math.floor(mins / 60) ? Math.floor(mins / 60) + "시간 " : ""}${mins % 60}분` : `${mins / 60}시간`})` : "");
  })();
  const end = f.querySelector("input[name=repeatEnd]:checked").value;
  const from = ymd(d).replaceAll("-", ".");
  const until = end === "until" && f.repeatUntil.value ? `${f.repeatUntil.value.replaceAll("-", ".")}까지`
    : end === "count" ? `${f.repeatCount.value}회` : "무한반복";
  return `${what} | ${time}\n${from} - ${until}`;
}
function fillRepeatFromRule(rule) {
  const p = Object.fromEntries(rule.split(";").map((x) => x.split("=")));
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(p.FREQ)) return;
  f.repeat.value = p.FREQ;
  f.repeatInterval.value = p.INTERVAL || 1;
  for (const cb of f.querySelectorAll("input[name=repeatDay]")) cb.checked = false;
  if (p.FREQ === "WEEKLY" && p.BYDAY) {
    for (const d of p.BYDAY.split(",")) { const cb = f.querySelector(`input[name=repeatDay][value=${d.slice(-2)}]`); if (cb) cb.checked = true; }
  }
  const nth = p.BYDAY && /^-?\d/.test(p.BYDAY);
  f.querySelector(`input[name=repeatMode][value=${(p.FREQ === "MONTHLY" || p.FREQ === "YEARLY") && nth ? "nth" : "date"}]`).checked = true;
  let end = "never";
  if (p.UNTIL) {
    const u = p.UNTIL;
    const dt = u.length === 8 ? new Date(+u.slice(0, 4), +u.slice(4, 6) - 1, +u.slice(6, 8))
      : new Date(Date.UTC(+u.slice(0, 4), +u.slice(4, 6) - 1, +u.slice(6, 8), +u.slice(9, 11), +u.slice(11, 13)));
    f.repeatUntil.value = ymd(dt); end = "until";
  } else if (p.COUNT) { f.repeatCount.value = p.COUNT; end = "count"; }
  f.querySelector(`input[name=repeatEnd][value=${end}]`).checked = true;
  syncRepeat();
}
const repeatValue = () => (f.repeat.value ? repeatSummary() : "");
function repeatBody() {
  if (!f.repeat.value) return {};
  const b = { repeat: f.repeat.value, repeatInterval: f.repeat.value === "YEARLY" ? 1 : Number(f.repeatInterval.value) || 1,
    repeatMode: f.querySelector("input[name=repeatMode]:checked").value,
    repeatDays: [...f.querySelectorAll("input[name=repeatDay]:checked")].map((c) => c.value) };
  const end = f.querySelector("input[name=repeatEnd]:checked").value;
  if (end === "until" && f.repeatUntil.value) b.repeatUntil = f.repeatUntil.value;
  if (end === "count") b.repeatCount = Number(f.repeatCount.value) || 1;
  return b;
}
$("#repeat-field").addEventListener("change", syncRepeat);
$("#repeat-field").addEventListener("input", () => { $("#repeat-summary").textContent = f.repeat.value ? repeatSummary() : ""; });
for (const x of [f.date, f.allDay]) x.addEventListener("change", () => { if (f.repeat.value) syncRepeat(); });

function syncFormKind() {
  const src = f.cal.value.split("\u0000")[0];
  // 동그라미: 네이버는 범주, 구글은 일정 색
  $("#cat-dot").disabled = !!(editing && !editing.canEdit);
  if (src !== "naver") formCat = "";
  if (src !== "google") formColor = "";
  fillCategoryChips(formCat);
  $("#attach-box").hidden = src !== "naver" && !(editing?.attachments?.length);
  $("#attach-hint").hidden = src !== "naver";
  $(".times").style.display = f.allDay.checked ? "none" : "";
}

function renderAttachments() {
  const ul = $("#attach-list"); ul.innerHTML = "";
  for (const a of editing?.attachments || []) {
    const li = el("li");
    li.insertAdjacentHTML("beforeend", svg("i-file"));
    if (editing.source === "google" && a.url) {
      const link = el("a", null, a.name); if (safeUrl(a.url)) link.href = safeUrl(a.url); link.target = "_blank"; link.rel = "noopener";
      li.append(link);
    } else {
      li.append(el("span", "fname", a.name));   // 네이버 첨부 주소는 네이버에 로그인한 화면에서만 열린다
    }
    if (a.size) li.append(el("span", "size", fmtSize(a.size)));
    ul.append(li);
  }
  const naverAtt = editing?.source === "naver" && editing.attachments?.length;
  $("#attach-open").hidden = !naverAtt;
}
const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);

function formValues() {
  return {
    title: f.title.value, date: f.date.value, endDate: f.endDate.value, allDay: f.allDay.checked,
    startTime: tfStart.get(), endTime: tfEnd.get(), location: f.location.value, memo: f.memo.value,
    cat: catValue(), color: formColor, cal: f.cal.value, alarms: alarmMinutes().join(","), repeat: repeatValue(),
    rule: JSON.stringify(repeatBody()),   // 반복 규칙만 (날짜·시간이 바뀌어도 그대로인 값)
  };
}
const isDirty = () => original && JSON.stringify(formValues()) !== JSON.stringify(original);

function openAdd(day) {
  editing = null;
  f.reset();
  $("#dlg-kicker").textContent = "새 일정";
  $("#dlg-note").hidden = true;
  $("#open-origin").hidden = true;
  alarmRows = [{ min: 0 }]; renderAlarms();
  resetRepeat(); $("#repeat-field").hidden = false;
  $("#delete").hidden = true;
  f.date.value = day || selected; f.endDate.value = f.date.value;
  // 오늘이면 다음 정시, 아니면 오전 9시
  const now = new Date();
  const startH = f.date.value === ymd(now) ? Math.min(now.getHours() + 1, 23) : 9;
  tfStart.set(`${pad(startH)}:00`); tfEnd.set(`${pad(Math.min(startH + 1, 23))}:${startH === 23 ? "59" : "00"}`);
  rememberTimes();
  formColor = "";
  fillCalendarSelect(null); fillCategoryChips("");
  setFormEnabled(true);
  syncFormKind(); renderAttachments();
  original = formValues();
  $("#form-err").textContent = "";
  $("#dup-btn").hidden = true; $("#tpl-btn").hidden = false; $("#gcopy-btn").hidden = true;
  $("#dlg").showModal();
  f.title.focus();
}

// ---------- 일정 복제 ----------
// 보고 있는 일정 내용 그대로 '새 일정'으로 바꾼다 (날짜만 고쳐서 저장하면 추가)
$("#dup-btn").onclick = () => {
  const cal = f.cal.value, cat = catValue(), color = formColor, alarms = alarmMinutes();
  editing = null;
  fillCalendarSelect(null);
  if ([...f.cal.options].some((o) => o.value === cal && !o.disabled)) f.cal.value = cal;
  formColor = color;
  fillCategoryChips(cat || "");
  setAlarmRows(alarms);
  $("#dlg-kicker").textContent = "새 일정 (복제)";
  $("#dlg-note").hidden = true; $("#open-origin").hidden = true; $("#delete").hidden = true;
  setFormEnabled(true); syncFormKind(); renderAttachments();
  original = null;
  $("#dup-btn").hidden = true; $("#tpl-btn").hidden = false; $("#gcopy-btn").hidden = true;
  toast("복제했어요 · 날짜를 바꾸고 저장하면 새 일정으로 추가돼요");
  f.date.focus();
};
// ---------- 네이버 일정 → 구글 캘린더에 복제 ----------
// 창에 보이는 내용 그대로 구글에 새 일정으로 만든다 (네이버 일정은 그대로). 반복 일정이면 반복 규칙도 같이
const googleTargets = () => calendars.filter((c) => c.source === "google" && c.writable);
const gcopyPop = $("#gcopy-pop");
$("#gcopy-btn").onclick = (e) => {
  e.stopPropagation();
  if (!gcopyPop.hidden) { gcopyPop.hidden = true; return; }
  tplPop.hidden = true;
  gcopyPop.innerHTML = "";
  gcopyPop.append(el("div", "tpl-title", "구글 캘린더에 복제"));
  for (const c of googleTargets()) {
    const b = el("button", "tpl-item gcopy-item"); b.type = "button";
    const dot = el("span", "gcopy-dot"); dot.style.background = calColors["google|" + c.id] || c.color;
    b.append(dot, el("span", "n", c.name));
    b.onclick = () => copyToGoogle(c);
    gcopyPop.append(b);
  }
  gcopyPop.hidden = false;
};
document.addEventListener("click", (e) => { if (!gcopyPop.hidden && !e.target.closest("#gcopy-pop, #gcopy-btn")) gcopyPop.hidden = true; });
$("#dlg").addEventListener("close", () => { gcopyPop.hidden = true; });
async function copyToGoogle(cal) {
  gcopyPop.hidden = true;
  const v = formValues(), rep = !!(editing?.series && f.repeat.value);
  if (!v.allDay && (v.endDate || v.date) === v.date && tfStart.toMin(v.endTime) <= tfStart.toMin(v.startTime)) {
    $("#form-err").textContent = "종료 시간이 시작 시간보다 늦어야 합니다"; return;
  }
  const body = {
    source: "google", calendarId: cal.id, title: v.title, date: v.date, endDate: v.endDate || null, allDay: v.allDay,
    startTime: v.startTime, endTime: v.endTime, location: v.location, memo: v.memo, alarms: alarmMinutes(),
    ...(rep ? { ...repeatBody(), ...seriesDates(editing, v) } : {}),   // 반복이면 첫 일정 날짜부터
  };
  $("#gcopy-btn").disabled = true;
  try {
    await api("/api/events", { method: "POST", body: JSON.stringify(body) });
    toast(`구글 '${cal.name}'에 복제했어요${rep ? " (반복 일정 전체)" : ""}`);
    invalidateMonths(); loadEvents();
  } catch (err) { $("#form-err").textContent = "구글에 복제하지 못했어요: " + err.message; }
  finally { $("#gcopy-btn").disabled = false; }
}

// 달력에서 Ctrl 을 누른 채 끌어 놓으면: 그 날짜로 복사
async function copyEvent(ev, from, to) {
  const days = Math.round((parseYmd(to) - parseYmd(from)) / 86400000);
  const cal = calendars.find((c) => c.source === ev.source && c.id === ev.calendarId);
  if (!cal?.writable) { toast("읽기 전용 캘린더의 일정은 복제 단추로 다른 캘린더에 복사해 주세요"); return; }
  try {
    await api("/api/events", { method: "POST", body: JSON.stringify({
      source: ev.source, calendarId: ev.calendarId, title: ev.title, ...shiftBody(ev, days),
      location: ev.location || "", memo: ev.memo || "", alarms: ev.alarms || [],
      category: ev.source === "naver" && ev.category ? { color: ev.category } : null,
      colorId: ev.source === "google" ? ev.colorId || null : null,
    }) });
    selected = to; invalidateMonths(); await loadEvents();
    toast(`'${ev.title}' 일정을 ${parseYmd(to).getMonth() + 1}월 ${parseYmd(to).getDate()}일에 복사했어요`);
  } catch (err) { toast("복사 실패: " + err.message); }
}

// ---------- 일정 템플릿 (자주 쓰는 모양: 시간 · 길이 · 캘린더 · 장소 · 메모 · 범주 · 알림) ----------
const tplPop = $("#tpl-pop");
function renderTplPop() {
  tplPop.innerHTML = "";
  const list = store.get("eventTemplates", []);
  tplPop.append(el("div", "tpl-title", "템플릿"));
  if (!list.length) tplPop.append(el("p", "hint", "아직 없어요. 일정 내용을 채운 뒤 아래에서 저장해 두면, 다음부터 한 번에 채워져요"));
  list.forEach((t, i) => {
    const row = el("div", "tpl-row");
    const b = el("button", "tpl-item"); b.type = "button";
    b.append(el("span", "n", t.name), el("span", "d", [t.allDay ? "종일" : `${t.startTime}~${t.endTime}`, t.days ? `${t.days + 1}일` : "", t.location].filter(Boolean).join(" · ")));
    b.onclick = () => { applyTemplate(t); tplPop.hidden = true; };
    const x = el("button", "icon-btn tiny"); x.type = "button"; x.innerHTML = svg("i-x"); x.title = "이 템플릿 지우기"; x.setAttribute("aria-label", `'${t.name}' 템플릿 지우기`);
    x.onclick = (e) => { e.stopPropagation(); if (!confirm(`'${t.name}' 템플릿을 지울까요?`)) return; const l = store.get("eventTemplates", []); l.splice(i, 1); store.set("eventTemplates", l); renderTplPop(); };
    row.append(b, x); tplPop.append(row);
  });
  const save = el("button", "btn ghost small tpl-save", "+ 지금 내용을 템플릿으로 저장"); save.type = "button";
  save.onclick = () => {
    const name = prompt("템플릿 이름 (예: 주간 회의, 출장)", f.title.value.trim());
    if (!name?.trim()) return;
    const v = formValues();
    const days = v.endDate && v.date ? Math.max(0, Math.round((parseYmd(v.endDate) - parseYmd(v.date)) / 86400000)) : 0;
    const list2 = store.get("eventTemplates", []).filter((t) => t.name !== name.trim());
    list2.push({ name: name.trim(), title: v.title, allDay: v.allDay, startTime: v.startTime, endTime: v.endTime, days,
      location: v.location, memo: v.memo, cal: v.cal, cat: v.cat || "", color: v.color || "", alarms: alarmMinutes() });
    store.set("eventTemplates", list2); renderTplPop();
    toast(`'${name.trim()}' 템플릿을 저장했어요`);
  };
  tplPop.append(save);
}
function applyTemplate(t) {
  if (t.title) f.title.value = t.title;
  f.allDay.checked = !!t.allDay;
  if (!t.allDay) { tfStart.set(t.startTime); tfEnd.set(t.endTime); }
  f.endDate.value = ymd(addDays(parseYmd(f.date.value), t.days || 0));
  rememberTimes();
  f.location.value = t.location || ""; f.memo.value = t.memo || "";
  if (t.cal && [...f.cal.options].some((o) => o.value === t.cal && !o.disabled)) f.cal.value = t.cal;
  formColor = t.color || "";
  fillCategoryChips(t.cat || "");
  setAlarmRows(t.alarms || []);
  syncFormKind();
  toast(`'${t.name}' 템플릿을 적용했어요 · 날짜는 그대로예요`);
}
$("#tpl-btn").onclick = (e) => { e.stopPropagation(); if (tplPop.hidden) { renderTplPop(); tplPop.hidden = false; } else tplPop.hidden = true; };
$("#dlg").addEventListener("click", (e) => { if (!tplPop.hidden && !e.composedPath().includes(tplPop) && e.target !== $("#tpl-btn")) tplPop.hidden = true; });
$("#dlg").addEventListener("close", () => { tplPop.hidden = true; });

// 일정 시각 → 창의 날짜·시간 칸 값 (종일 일정의 끝은 마지막 날로)
function formDates(w) {
  if (w.allDay) return { allDay: true, date: w.start.slice(0, 10), endDate: ymd(addDays(parseYmd(w.end.slice(0, 10)), -1)), s: "09:00", e: "10:00" };
  const s = new Date(w.start), e = new Date(w.end);
  return { allDay: false, date: ymd(s), endDate: ymd(e), s: hm(s), e: hm(e) };
}
// 반복 일정 창에서 고친 날짜(그 회차 기준) → 원본(첫 일정)에 적용할 날짜: 같은 날 수만큼 옮긴다
function seriesDates(ed, v) {
  const o = ed.occForm, s = ed.serForm;
  if (!o || !s) return {};
  const dd = (a, b) => Math.round((parseYmd(a) - parseYmd(b)) / 86400000);
  return { date: ymd(addDays(parseYmd(s.date), dd(v.date, o.date))), endDate: ymd(addDays(parseYmd(s.endDate), dd(v.endDate || v.date, o.endDate))) };
}
async function openEdit(ev) {
  if (ev.source === "kanban") { KB.openCardIn(ev.kanban.board, ev.kanban.id); return; }   // 할 일 카드 → 그 카드
  editing = ev;
  f.reset();
  let series = null;
  if (ev.recurring) {
    try { series = await api(`/api/series?id=${encodeURIComponent(ev.id)}`); }
    catch (err) { toast("반복 일정 정보를 못 받았습니다: " + err.message); }
  }
  editing.series = series;
  $("#dlg-kicker").textContent = `${ev.source === "naver" ? "네이버" : "구글"} · ${ev.calendarName}`;
  f.title.value = ev.title;
  fillCalendarSelect(ev);
  formColor = ev.colorId || "";
  fillCategoryChips(ev.category || "");
  // 반복 일정도 누른 그 날짜로 보여 준다. '반복 전체'로 바꾸면 원본(첫 일정)을 같은 만큼 옮긴다
  const occ = formDates(ev);
  editing.occForm = occ; editing.serForm = series ? formDates(series) : null;
  f.allDay.checked = occ.allDay; f.date.value = occ.date; f.endDate.value = occ.endDate;
  tfStart.set(occ.s); tfEnd.set(occ.e);
  rememberTimes();
  f.location.value = ev.location || "";
  f.memo.value = ev.memo || "";
  setAlarmRows(ev.alarms || []);
  $("#repeat-field").hidden = false;
  resetRepeat();
  if (series?.rrule) fillRepeatFromRule(series.rrule);
  $("#delete").hidden = !ev.canDelete;
  const note = $("#dlg-note");
  if (!ev.canEdit) {
    note.hidden = false;
    note.textContent = ev.source === "naver" ? "반복 일정은 네이버 캘린더에서 바꿔 주세요. 여기서는 보기만 됩니다" : "읽기 전용 캘린더라 보기만 됩니다";
  } else if (series) {
    note.hidden = false;
    note.textContent = `반복 일정입니다 (첫 일정 ${editing.serForm.date.replaceAll("-", ".")}). 날짜·시간을 바꾸면 '이 날짜만'과 '반복 전체' 중에 고를 수 있어요. 다른 항목만 고치면 반복 전체가 바뀝니다`;
  } else if (ev.source === "google" && ev.memo) {
    note.hidden = false;
    note.textContent = "구글 메모를 고치면 굵은 글씨 같은 서식은 사라지고 글자만 저장됩니다";
  } else note.hidden = true;
  const origin = $("#open-origin");
  origin.hidden = !safeUrl(ev.link); if (safeUrl(ev.link)) origin.href = safeUrl(ev.link);
  setFormEnabled(ev.canEdit);
  syncFormKind(); renderAttachments();
  original = formValues();
  $("#form-err").textContent = "";
  $("#dup-btn").hidden = false; $("#tpl-btn").hidden = true;
  $("#gcopy-btn").hidden = !(ev.source === "naver" && googleTargets().length);
  $("#dlg").showModal();
}

function setFormEnabled(on) {
  for (const x of f.querySelectorAll("input, select, textarea, .ampm, #alarm-list button, #alarm-add, #memo-wide")) if (x.name !== "cal") x.disabled = !on;
  $("#save-top").hidden = !on;
  f.cal.disabled = !on;
  $("#save").hidden = !on;
}

f.allDay.onchange = syncFormKind;
f.cal.onchange = syncFormKind;

// 닫기: 닫기 버튼, X, Esc, 바깥 클릭. 고친 내용이 있으면 버릴지 묻는다
function requestClose(dlg, dirty) {
  if (dirty && !confirm("고친 내용을 저장하지 않고 닫을까요?")) return false;
  dlg.close();
  return true;
}
function closableDialog(dlg, dirtyFn = () => false) {
  dlg._dirty = dirtyFn;   // 미니 창으로 바꿀 때도 같은 기준으로 묻는다
  let downOnBackdrop = false;
  dlg.addEventListener("mousedown", (e) => { downOnBackdrop = e.target === dlg; });
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg && downOnBackdrop) requestClose(dlg, dirtyFn());
  });
  dlg.addEventListener("cancel", (e) => {   // Esc
    e.preventDefault();
    requestClose(dlg, dirtyFn());
  });
}
closableDialog($("#dlg"), isDirty);
closableDialog($("#search-dlg"));
$("#cancel").onclick = () => requestClose($("#dlg"), isDirty());
$("#save-top").onclick = () => f.requestSubmit();
$("#toast-x").onclick = () => { toastShow($("#toast"), false); clearTimeout(toast._t); };
$("#cancel-x").onclick = () => requestClose($("#dlg"), isDirty());
// 삭제: 확인 창(반복 일정이면 '이 날짜만' / '반복 전체'), 지우기 전 백업 → 되돌리기
function askDelete(ev) {
  return askScope({
    title: `'${ev.title}' 일정을 삭제할까요?`,
    body: (ev.source === "naver" ? "네이버" : "구글") + " 캘린더에서도 지워집니다. 바로 뒤에 나오는 '되돌리기'로 복구할 수 있어요",
    thisLabel: ev.recurring ? "이 날짜만 삭제" : "삭제", allLabel: ev.recurring ? "반복 전체 삭제" : null, danger: true,
  });
}
// 확인 창: 'this' / 'all' / null(취소). allLabel 이 없으면 버튼 하나
function askScope({ title, body, thisLabel, allLabel, danger }) {
  const d = $("#confirm-dlg");
  $("#confirm-title").textContent = title;
  $("#confirm-body").textContent = body;
  $("#confirm-this").textContent = thisLabel;
  $("#confirm-all").textContent = allLabel || "";
  $("#confirm-all").hidden = !allLabel;
  $("#confirm-all").style.display = allLabel ? "" : "none";   // .btn 의 display 가 hidden 을 이기지 않게
  for (const b of [$("#confirm-this"), $("#confirm-all")]) { b.classList.toggle("danger-fill", danger); b.classList.toggle("primary", !danger); }
  return new Promise((resolve) => {
    const done = (v) => { d.close(); resolve(v); };
    $("#confirm-this").onclick = () => done("this");
    $("#confirm-all").onclick = () => done("all");
    $("#confirm-cancel").onclick = () => done(null);
    d.oncancel = (e) => { e.preventDefault(); done(null); };
    d.onclick = (e) => { if (e.target === d) done(null); };
    d.showModal();
    $("#confirm-cancel").focus();
  });
}
$("#delete").onclick = async () => {
  if (!editing) return;
  const scope = await askDelete(editing);
  if (!scope) return;
  try {
    const r = await api(`/api/events?id=${encodeURIComponent(editing.id)}&scope=${scope}`, { method: "DELETE" });
    original = null; $("#dlg").close();
    invalidateMonths();
    await loadEvents();
    toast("삭제했습니다", { action: "되돌리기", onAction: async () => {
      try { await api("/api/events/restore", { method: "POST", body: JSON.stringify({ token: r.token }) }); toast("되돌렸습니다"); invalidateMonths(); loadEvents(); }
      catch (err) { toast("되돌리기 실패: " + err.message); }
    } });
  } catch (err) { $("#form-err").textContent = "삭제 실패: " + err.message; }
};

// 메모 넓게 보기: 큰 창에서 보고 고친 뒤 '적용'
$("#memo-wide").onclick = () => {
  const d = $("#memo-dlg"), ta = $("#memo-big");
  ta.value = f.memo.value; ta.readOnly = f.memo.disabled;
  $("#memo-apply").hidden = f.memo.disabled;
  $("#memo-title").textContent = f.title.value || "메모";
  d.showModal(); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
};
// 오른쪽 목록에서 메모를 누르면: 메모 창만 열고, 고치면 그 일정에 바로 저장
let memoEvent = null;
function openMemoFor(ev) {
  memoEvent = ev;
  const d = $("#memo-dlg"), ta = $("#memo-big");
  ta.value = ev.memo || ""; ta.readOnly = !ev.canEdit;
  $("#memo-apply").hidden = !ev.canEdit; $("#memo-apply").textContent = "저장";
  $("#memo-title").textContent = ev.title;
  d.showModal(); ta.focus(); ta.setSelectionRange(0, 0); ta.scrollTop = 0;
}
$("#memo-dlg").addEventListener("close", () => { memoEvent = null; $("#memo-apply").textContent = "적용"; });
$("#memo-apply").onclick = async () => {
  if (!memoEvent) { f.memo.value = $("#memo-big").value; $("#memo-dlg").close(); return; }
  const ev = memoEvent, memo = $("#memo-big").value;
  if (memo === (ev.memo || "")) { $("#memo-dlg").close(); return; }
  if (ev.source === "google" && !confirm("구글 메모를 고치면 굵은 글씨 같은 서식은 사라지고 글자만 저장됩니다. 저장할까요?")) return;
  $("#memo-apply").disabled = true;
  try {
    await api(`/api/events?id=${encodeURIComponent(ev.id)}`, { method: "PATCH", body: JSON.stringify({ memo, ...(ev.recurring ? { series: true } : {}) }) });
    $("#memo-dlg").close(); toast("메모를 저장했습니다");
    invalidateMonths(); loadEvents();
  } catch (err) { toast("메모 저장 실패: " + err.message); }
  finally { $("#memo-apply").disabled = false; }
};
$("#memo-close").onclick = () => $("#memo-dlg").close();
closableDialog($("#memo-dlg"), () => !$("#memo-big").readOnly && $("#memo-big").value !== (memoEvent ? memoEvent.memo || "" : f.memo.value));
$("#memo-big").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $("#memo-apply").click(); } });

$("#attach-open").onclick = () => window.open("https://calendar.naver.com/", "_blank", "noopener");
// 제목이나 메모에서 Ctrl+Enter 로 저장
// 저장 단축키: 지금 쓰던 칸(시간 · 날짜 등)을 먼저 확정한 뒤 저장한다 (칸을 나갈 때 확정되는 시간 칸 때문에)
function saveForm() {
  const a = document.activeElement;
  if (a && f.contains(a) && a.matches("input, select, textarea")) a.blur();
  f.requestSubmit();
}
f.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!e.repeat) saveForm(); } });
// 일정 등록·수정 창 어디서든 Ctrl+S 로 저장 (한글 입력 중에도: 글쇠 위치 KeyS 로 본다)
$("#dlg").addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.code === "KeyS" || e.key.toLowerCase() === "s")) {
    e.preventDefault(); e.stopPropagation();
    if (!$("#dlg").open || e.repeat) return;   // 누르고 있을 때 반복은 무시 (두 번 들어와도 저장은 한 번: saving)
    saveForm();
  }
});

let saving = false;   // 저장 중이면 또 저장하지 않는다 (Ctrl+S 를 두 번 받아도 일정이 하나만 생기게)
f.onsubmit = async (e) => {
  e.preventDefault();
  if (saving) return;
  const v = formValues();
  if (!v.allDay && (v.endDate || v.date) === v.date && tfStart.toMin(v.endTime) <= tfStart.toMin(v.startTime)) {
    $("#form-err").textContent = "종료 시간이 시작 시간보다 늦어야 합니다";
    return;
  }
  if (alarmRows.some((r) => rowMinutes(r) < 0)) {
    $("#form-err").textContent = "직접 입력한 알림 시각이 일정 시작보다 늦어요";
    return;
  }
  const [source, calendarId] = f.cal.value.split("\u0000");
  const cat = v.cat ? { color: v.cat } : null;   // 범주 ID 는 서버가 그 캘린더에서 찾아 넣는다
  const timeChanged = !!editing && ["date", "endDate", "allDay", "startTime", "endTime"].some((k) => v[k] !== original[k]);
  // 반복 일정의 날짜·시간을 바꾸면: 이 날짜만 / 반복 전체
  let scope = null;
  // repeat(요약 글)은 날짜가 바뀌면 같이 바뀌므로, 규칙을 바꿨는지는 rule 로 본다
  if (editing?.series && timeChanged && v.rule === original.rule && v.cal === original.cal) {
    scope = await askScope({
      title: `'${v.title}' 반복 일정의 날짜·시간을 바꿀까요?`,
      body: "'이 날짜만'을 고르면 다른 날의 반복 일정은 그대로예요",
      thisLabel: "이 날짜만", allLabel: "반복 전체", danger: false,
    });
    if (!scope) return;
  }
  $("#save").disabled = true;
  saving = true;
  try {
    if (!editing) {
      await api("/api/events", { method: "POST", body: JSON.stringify({
        source, calendarId, title: v.title, date: v.date, endDate: v.endDate || null, allDay: v.allDay,
        startTime: v.startTime, endTime: v.endTime, location: v.location, memo: v.memo,
        alarms: alarmMinutes(), ...repeatBody(),
        category: source === "naver" ? cat : null,
        colorId: source === "google" ? v.color || null : null,
      }) });
      store.set("lastCal", f.cal.value);
      toast(`${source === "naver" ? "네이버" : "구글"}에 추가했습니다`);
    } else if (scope === "this") {
      // 이 날짜만: 그 회차만 옮기고(제목·장소·메모·알림을 같이 고쳤으면 그것도 그 회차만), 범주는 반복 전체에
      const ob = { occurrence: true, date: v.date, endDate: v.endDate || null, allDay: v.allDay, startTime: v.startTime, endTime: v.endTime };
      if (v.title !== original.title) ob.title = v.title;
      if (v.location !== original.location) ob.location = v.location;
      if (v.memo !== original.memo) ob.memo = v.memo;
      if (v.alarms !== original.alarms) ob.alarms = alarmMinutes();
      if (source === "google" && v.color !== original.color) { ob.setColor = true; ob.colorId = v.color || null; }
      await api(`/api/events?id=${encodeURIComponent(editing.id)}`, { method: "PATCH", body: JSON.stringify(ob) });
      if (v.cat !== original.cat) await api(`/api/events?id=${encodeURIComponent(editing.id)}`, { method: "PATCH", body: JSON.stringify({ setCategory: true, category: cat, series: true }) });
      toast("이 날짜만 바꿨습니다");
    } else {
      const body = {};
      if (v.title !== original.title) body.title = v.title;
      if (v.location !== original.location) body.location = v.location;
      if (v.memo !== original.memo) body.memo = v.memo;
      if (["date", "endDate", "allDay", "startTime", "endTime"].some((k) => v[k] !== original[k])) {
        Object.assign(body, { date: v.date, endDate: v.endDate || null, allDay: v.allDay, startTime: v.startTime, endTime: v.endTime });
      }
      if (v.cat !== original.cat) { body.setCategory = true; body.category = cat; }
      if (editing.source === "google" && source === "google" && v.color !== original.color) { body.setColor = true; body.colorId = v.color || null; }
      if (v.alarms !== original.alarms) body.alarms = alarmMinutes();
      if (editing.series) body.series = true;
      if (v.repeat !== original.repeat) {   // (반복 전체: 날짜를 옮기면 규칙도 그 날짜에 맞추어 다시 정한다)
        body.setRepeat = true;
        Object.assign(body, repeatBody(), { date: v.date, endDate: v.endDate || null, allDay: v.allDay, startTime: v.startTime, endTime: v.endTime });
        if (!f.repeat.value) body.repeat = null;
      }
      if (editing.series && body.date) {   // 창의 날짜는 이 회차 기준 → 원본(첫 일정)을 같은 날 수만큼
        Object.assign(body, seriesDates(editing, v));
        // 매주 반복을 요일까지 그대로 둔 채 옮기면, 요일도 같은 만큼 옮긴다 (화→수)
        const shift = Math.round((parseYmd(v.date) - parseYmd(editing.occForm.date)) / 86400000);
        if (body.repeat === "WEEKLY" && v.rule === original.rule && shift % 7) {
          body.repeatDays = body.repeatDays.map((d) => WD_KEYS[(((WD_KEYS.indexOf(d) + shift) % 7) + 7) % 7]);
        }
      }
      if (v.cal !== original.cal) {
        // 다른 캘린더로 옮기기. 네이버↔구글이면 새로 만들어야 해서 내용을 모두 보낸다
        body.moveTo = `${source}|${calendarId}`;
        if (source !== editing.source) Object.assign(body, {
          title: v.title, date: v.date, endDate: v.endDate || null, allDay: v.allDay, startTime: v.startTime,
          endTime: v.endTime, location: v.location, memo: v.memo, alarms: alarmMinutes(), category: source === "naver" ? cat : null,
          colorId: source === "google" ? v.color || null : null,
        });
      }
      if (!Object.keys(body).length) { $("#dlg").close(); return; }
      if (body.moveTo && source !== editing.source && !confirm(`${source === "naver" ? "네이버" : "구글"} 캘린더로 옮기면 새 일정으로 만들고 원래 일정은 지웁니다. 완료 표시·첨부처럼 옮겨지지 않는 정보가 있을 수 있어요. 옮길까요?`)) return;
      await api(`/api/events?id=${encodeURIComponent(editing.id)}`, { method: "PATCH", body: JSON.stringify(body) });
      toast(body.moveTo ? "다른 캘린더로 옮겼습니다" : "저장했습니다");
    }
    original = null;
    $("#dlg").close();
    selected = v.date;
    const nd = parseYmd(v.date);
    if (nd.getMonth() !== view.getMonth() || nd.getFullYear() !== view.getFullYear()) { view = nd; view.setDate(1); }
    invalidateMonths();
    await loadEvents();
    if (cat && !categories.some((c) => c.color === cat.color)) loadCalendars();
  } catch (err) { $("#form-err").textContent = err.message; }
  finally { $("#save").disabled = false; saving = false; }
};

// ---------- 행사 개요로 일정 추가 (제미나이) ----------
const af = $("#ai-form");
$("#ai-add").onclick = () => {
  af.reset(); $("#ai-err").textContent = "";
  const sel = af.cal; sel.innerHTML = "";
  const def = store.get("defaultCal", null) || store.get("lastCal", null);
  for (const [src, label] of [["naver", "네이버"], ["google", "구글"]]) {
    const cals = calendars.filter((c) => c.source === src && c.writable);
    if (!cals.length) continue;
    const og = document.createElement("optgroup"); og.label = label;
    for (const c of cals) { const o = el("option", null, c.name); o.value = src + "\u0000" + c.id; if (o.value === def) o.selected = true; og.append(o); }
    sel.append(og);
  }
  $("#ai-dlg").showModal(); af.text.focus();
};
$("#ai-cancel").onclick = () => $("#ai-dlg").close();
$("#ai-x").onclick = () => $("#ai-dlg").close();
closableDialog($("#ai-dlg"), () => !!af.text.value.trim() && !af.classList.contains("busy"));
af.text.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); af.requestSubmit(); } });
af.onsubmit = async (e) => {
  e.preventDefault();
  const text = af.text.value.trim();
  if (!text) return;
  const [source, calendarId] = af.cal.value.split("\u0000");
  const go = $("#ai-go");
  go.disabled = true; go.textContent = "읽는 중"; af.classList.add("busy"); $("#ai-err").textContent = "";
  try {
    const r = await api("/api/ai/event", { method: "POST", body: JSON.stringify({ text, source, calendarId }) });
    store.set("lastCal", af.cal.value);
    $("#ai-dlg").close();
    const d = parseYmd(r.parsed.date);
    view = new Date(d.getFullYear(), d.getMonth(), 1); selected = r.parsed.date;
    invalidateMonths(); monthCache.delete(rangeOf(view));
    await loadEvents();
    const ev = events.find((x) => x.id === r.id) || events.find((x) => x.title === r.parsed.title && (x.start || "").startsWith(r.parsed.date));
    toast(r.parsed.via === "gemini" ? "등록했어요. 필요한 부분만 고치세요" : "제미나이 대신 기본 해석기로 읽어 등록했어요. 확인해 주세요");
    if (ev) openEdit(ev);
  } catch (err) {
    $("#ai-err").textContent = err.message;
  } finally { go.disabled = false; go.textContent = "등록"; af.classList.remove("busy"); }
};

// ---------- 검색 ----------
const sf = $("#search-form");
function buildSearchCals() {
  const box = $("#search-cals"); box.innerHTML = "";
  // 뺀 캘린더만 기억한다: 처음이거나 새로 생긴 캘린더는 고른 채로
  const off = new Set(store.get("searchCalsOff", []));
  for (const c of calendars) {
    const key = c.source + "|" + c.id;
    const l = el("label", "chip-check"); l.style.setProperty("--c", calColors[key] || c.color);
    const cb = document.createElement("input"); cb.type = "checkbox"; cb.name = "cal"; cb.value = key; cb.checked = !off.has(key);
    l.append(cb, `${SOURCE_NAME[c.source] || c.source} ${c.name}`);
    box.append(l);
  }
}
$("#open-search").onclick = () => {
  buildSearchCals();
  $("#search-dlg").showModal();
  sf.q.focus(); sf.q.select();
};
$("#search-x").onclick = () => $("#search-dlg").close();
const checkAllCals = (on) => sf.querySelectorAll("input[name=cal]").forEach((cb) => { cb.checked = on; });
$("#search-cals-all").onclick = () => checkAllCals(true);
$("#search-cals-none").onclick = () => checkAllCals(false);
sf.onsubmit = async (e) => {
  e.preventDefault();
  const fields = [...sf.querySelectorAll("input[name=f]:checked")].map((x) => x.value);
  const cals = [...sf.querySelectorAll("input[name=cal]:checked")].map((x) => x.value);
  if (!cals.length) { $("#search-meta").textContent = "캘린더를 하나 이상 고르세요"; return; }
  store.set("searchCalsOff", [...sf.querySelectorAll("input[name=cal]:not(:checked)")].map((x) => x.value));
  const q = sf.q.value.trim();
  if (!q && !sf.from.value && !sf.to.value) { $("#search-meta").textContent = "검색어나 기간을 넣어 주세요"; return; }
  if (q && !fields.length) { $("#search-meta").textContent = "찾을 곳을 하나 이상 고르세요"; return; }
  const params = new URLSearchParams({ q, fields: fields.join(","), cals: cals.join(",") });
  if (sf.from.value) params.set("start", sf.from.value);
  if (sf.to.value) params.set("end", sf.to.value);
  const my = ++searchSeq;
  $("#search-meta").textContent = "찾는 중";
  $("#results").innerHTML = "";
  // 받아 둔 기록에서 찾은 것을 먼저 보여 주고, 구글에 물어본 결과가 오면 그것으로 다시 채운다
  const full = api(`/api/search?${params}`);
  let shown = null;
  try {
    const r = await api(`/api/search?${params}&local=1`);
    if (my !== searchSeq) return;
    if (!shown) { shown = r; showResults(r, true); }
  } catch { /* 받아 둔 기록에서 못 찾아도 구글 결과를 기다린다 */ }
  try {
    const r = await full;
    if (my !== searchSeq) return;
    shown = r; showResults(r, false);
  } catch (err) {
    if (my !== searchSeq) return;
    $("#search-meta").textContent = shown ? `${shown.events.length}건 (받아 둔 기록에서만) · 구글 검색 실패: ${err.message}` : "검색 실패: " + err.message;
  }
};
let searchSeq = 0;
function showResults(r, more) {
  const list = r.events;
  $("#search-meta").textContent = `${list.length}건` + (list.length >= 400 ? " (최근 400건까지)" : "")
    + (more ? " · 구글에서 더 찾는 중…" : "") + (r.errors.length ? ` · ${r.errors.join(" / ")}` : "");
  $("#results").innerHTML = "";
  for (const ev of list) {
    const li = agendaItem(ev, { showDate: true });
    li.querySelector(".item").onclick = () => {
      const d = ev.allDay ? parseYmd(ev.start) : new Date(ev.start);
      view = new Date(d.getFullYear(), d.getMonth(), 1); selected = ymd(d);
      $("#search-dlg").close();
      loadEvents().then(() => openEdit(ev));
    };
    $("#results").append(li);
  }
}

// ---------- 알림: 일정마다 정해 둔 알림 시각에, 브라우저 팝업 창으로 ----------
// 팝업 창(alarm.html)과는 localStorage 로 주고받는다: alarmQueue(띄울 알림), snoozes(10분 뒤 다시)
const notified = new Set(store.get("notified", []));
const alarmText = (a) => `${a.allDay ? "종일" : a.time + " 시작"} · ${a.calendar}`;

function fireAlarm(a) {
  const queue = store.get("alarmQueue", []).filter((x) => x.key !== a.key);
  queue.push(a);
  store.set("alarmQueue", queue);
  const w = 400, h = Math.min(520, 180 + queue.length * 96);
  // 프로그램 창(캘린더.exe)에서는: 화면 오른쪽 아래 '항상 위' 알림 창 (트레이에 있어도 뜬다)
  if (window.pywebview?.api?.open_alarm) { window.pywebview.api.open_alarm(w, h); return; }
  const win = window.open("/static/alarm.html", "calendar-alarm",
    `popup=yes,width=${w},height=${h},left=${screen.availWidth - w - 24},top=${screen.availHeight - h - 48}`);
  if (win) { win.focus?.(); return; }
  // 팝업이 막혀 있으면: 이 화면 안 카드 + 윈도우 알림
  renderAlarmCards();
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification(a.title, { body: alarmText(a), tag: a.key, requireInteraction: true });
  }
  if (!store.get("popupHintShown", false)) {
    toast("알림 팝업이 막혀 있어요. 주소창 오른쪽의 팝업 차단 표시를 눌러 이 사이트를 허용해 주세요", { ms: 10000 });
    store.set("popupHintShown", true);
  }
}

function renderAlarmCards() {
  const box = $("#alarm-cards"); box.innerHTML = "";
  for (const a of store.get("alarmQueue", [])) {
    const card = el("div", "alarm-card");
    card.style.setProperty("--c", a.color || "var(--accent)");
    card.append(el("div", "alarm-title", a.title), el("div", "alarm-meta", alarmText(a)));
    const row = el("div", "alarm-actions");
    const snooze = el("button", "btn ghost small", "10분 뒤 다시 알림"); snooze.type = "button";
    const ok = el("button", "btn primary small", "확인"); ok.type = "button";
    // 마우스로 누를 때만 끈다 (엔터·스페이스로 눌린 클릭은 detail 이 0)
    snooze.onclick = (e) => { if (e.detail) snoozeAlarm(a.key, 10); };
    ok.onclick = (e) => { if (e.detail) dismissAlarm(a.key); };
    row.append(snooze, ok); card.append(row);
    box.append(card);
  }
}
function dismissAlarm(key) {
  store.set("alarmQueue", store.get("alarmQueue", []).filter((x) => x.key !== key));
  renderAlarmCards();
}
function snoozeAlarm(key, min) {
  const a = store.get("alarmQueue", []).find((x) => x.key === key);
  if (a) store.set("snoozes", [...store.get("snoozes", []), { ...a, key: `${a.key}|z${Date.now()}`, at: Date.now() + min * 60000 }]);
  dismissAlarm(key);
}
addEventListener("storage", (e) => { if (e.key === "alarmQueue") renderAlarmCards(); });

// 프로그램 창이 트레이에 숨으면 화면은 '보이는 중'으로 남아 있어서, 프로그램이 따로 알려 준다
window.__trayHidden = false;
const pageHidden = () => document.hidden || window.__trayHidden;
window.setTrayHidden = (h) => {
  const was = window.__trayHidden;
  window.__trayHidden = !!h;
  if (was && !h) { refreshStatus(); loadEvents({ fresh: false }); }   // 다시 보이면 바로 새로
};
// 알림에 쓸 앞으로 열흘 일정: 5분마다(또는 달력을 새로 받을 때) 받아 두고, 30초마다는 시각만 비교한다
const alarmList = { at: 0, list: [] };
async function upcoming() {
  const now = Date.now();
  if (now - alarmList.at < 5 * 60 * 1000) return alarmList.list;
  const d = new Date();
  try { alarmList.list = (await api(`/api/events?start=${ymd(addDays(d, -1))}&end=${ymd(addDays(d, 9))}`)).events; alarmList.at = now; }
  catch { /* 받지 못하면 받아 둔 것으로 */ }
  return alarmList.list;
}
async function checkNotify() {
  if (window.__appAlarms) return;   // 프로그램(캘린더.exe)이 알림을 맡는다 (트레이에 숨어 있어도)
  const want = { naver: $("#notify-naver").checked, google: $("#notify-google").checked };
  const now = new Date();
  // 다시 알림
  const snoozes = store.get("snoozes", []);
  const due = snoozes.filter((s) => s.at <= now.getTime());
  if (due.length) {
    store.set("snoozes", snoozes.filter((s) => s.at > now.getTime()));
    for (const a of due) fireAlarm(a);
  }
  if (!want.naver && !want.google) return;
  let list;
  list = await upcoming();
  for (const ev of list) {
    if (!want[ev.source] || ev.done || !ev.alarms?.length) continue;   // 달력에서 숨긴 캘린더도 알린다
    const start = ev.allDay ? parseYmd(ev.start) : new Date(ev.start);
    for (const m of ev.alarms) {
      const at = start.getTime() - m * 60000;
      const late = now.getTime() - at;
      const key = `${ev.id}|${ev.start}|${m}`;
      if (late >= 0 && late < 5 * 60000 && !notified.has(key)) {
        notified.add(key);
        fireAlarm({
          key, title: ev.title, time: hm(start), allDay: ev.allDay, calendar: ev.calendarName, color: colorOf(ev),
          when: m === 0 ? "지금" : alarmLabel(m), date: ymd(start),
        });
      }
    }
  }
  store.set("notified", [...notified].slice(-500));
}
function notifyToggle(input, key) {
  store.set(key, input.checked);
  if (input.checked && !window.pywebview) {
    // 팝업 허용을 미리 확인: 사용자가 누른 순간에는 팝업이 열린다
    const test = window.open("", "calendar-alarm", "popup=yes,width=10,height=10");
    if (test) test.close(); else toast("알림 팝업이 막혀 있어요. 주소창 오른쪽의 팝업 차단 표시를 눌러 이 사이트를 허용해 주세요", { ms: 10000 });
    if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
  }
  checkNotify();
}
$("#notify-naver").checked = store.get("notifyNaver", false);
$("#notify-google").checked = store.get("notifyGoogle", store.get("notify", false));
$("#notify-naver").onchange = () => notifyToggle($("#notify-naver"), "notifyNaver");
$("#notify-google").onchange = () => notifyToggle($("#notify-google"), "notifyGoogle");
renderAlarmCards();

// ---------- 시작 ----------
$("#hide-done").checked = store.get("hideDone", false);
$("#hide-done").onchange = () => { store.set("hideDone", $("#hide-done").checked); indexByDay(); render(); };
$("#done-last").checked = store.get("doneLast", true);
$("#span-multi").checked = store.get("spanMulti", false);
$("#merge-dup").checked = store.get("mergeDup", true);
$("#dup-color").value = store.get("dupColor", "naver");
$("#dup-time").value = store.get("dupTime", "naver");
const syncDupFields = () => { for (const id of ["#dup-color-field", "#dup-time-field"]) $(id).hidden = !$("#merge-dup").checked; };
syncDupFields();
$("#merge-dup").onchange = () => { store.set("mergeDup", $("#merge-dup").checked); syncDupFields(); indexByDay(); render(); };
$("#dup-color").onchange = () => { store.set("dupColor", $("#dup-color").value); indexByDay(); render(); };
$("#dup-time").onchange = () => { store.set("dupTime", $("#dup-time").value); indexByDay(); render(); };
$("#span-multi").onchange = () => { store.set("spanMulti", $("#span-multi").checked); render(); };
$("#done-last").onchange = () => { store.set("doneLast", $("#done-last").checked); render(); };
$("#prev").onclick = () => { view.setMonth(view.getMonth() - 1); loadEvents({ fresh: false }); };
$("#next").onclick = () => { view.setMonth(view.getMonth() + 1); loadEvents({ fresh: false }); };
$("#today").onclick = async () => { view = new Date(); view.setDate(1); selected = ymd(new Date()); revealToday(); await loadEvents({ fresh: false }); revealToday(); };
$("#add").onclick = () => openAdd();
$("#day-add").onclick = () => openAdd(selected);
// 키보드: 달력에서 ←/→ 이전·다음 달, T 오늘, N 새 일정 (입력 칸·창이 열려 있지 않을 때)
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector("dialog[open]")) return;
  if (document.body.dataset.view === "kanban") return;   // 할 일 화면에서는 캘린더 단축키를 쓰지 않는다
  if (e.target.closest("input, textarea, select, [contenteditable]")) return;
  if (e.key === "ArrowLeft") $("#prev").click();
  else if (e.key === "ArrowRight") $("#next").click();
  else if (e.key === "t" || e.key === "T") $("#today").click();
  else if (e.key === "n" || e.key === "N") { e.preventDefault(); openAdd(selected); }
});
$("#resync").onclick = async () => { await api("/api/naver/sync", { method: "POST" }); refreshStatus(); };
document.addEventListener("visibilitychange", () => { if (!document.hidden) loadEvents(); });

$("#settings-export").onclick = () => {
  const body = {};
  for (const k of SETTING_KEYS) { const v = store.get(k, undefined); if (v !== undefined) body[k] = v; }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(body, null, 1)], { type: "application/json" }));
  a.download = `캘린더-설정-${ymd(new Date())}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$("#settings-import").onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = "";
  if (!file) return;
  try {
    const body = JSON.parse(await file.text());
    for (const k of SETTING_KEYS) if (k in body) localStorage.setItem(k, JSON.stringify(body[k]));
    saveSettingsSoon();
    toast("설정을 가져왔습니다. 화면을 새로 고칩니다");
    setTimeout(() => location.reload(), 900);
  } catch { toast("설정 파일을 읽지 못했습니다"); }
};

// 오른쪽 날짜 패널 폭: 왼쪽 가장자리를 끌어서 조절 (두 번 누르면 기본값), 환경설정에 저장
const DAY_W = { min: 220, max: 640, def: 264 };
function setDayWidth(w, save = true) {
  w = Math.round(Math.min(DAY_W.max, Math.max(DAY_W.min, w)));
  document.documentElement.style.setProperty("--day-w", `${w}px`);
  $("#day-resize").setAttribute("aria-valuenow", String(w));
  if (save) store.set("dayWidth", w);
}
setDayWidth(store.get("dayWidth", DAY_W.def), false);
(() => {
  const h = $("#day-resize");
  h.addEventListener("pointerdown", (e) => {
    e.preventDefault(); h.setPointerCapture(e.pointerId); document.body.classList.add("resizing");
    const startX = e.clientX, startW = $(".day").getBoundingClientRect().width;
    const move = (ev) => setDayWidth(startW + (startX - ev.clientX), false);
    const up = () => {
      h.removeEventListener("pointermove", move); h.removeEventListener("pointerup", up);
      document.body.classList.remove("resizing");
      setDayWidth($(".day").getBoundingClientRect().width);
    };
    h.addEventListener("pointermove", move); h.addEventListener("pointerup", up);
  });
  h.addEventListener("dblclick", () => setDayWidth(DAY_W.def));
  h.addEventListener("keydown", (e) => {
    const cur = $(".day").getBoundingClientRect().width;
    if (e.key === "ArrowLeft") { e.preventDefault(); setDayWidth(cur + 16); }
    if (e.key === "ArrowRight") { e.preventDefault(); setDayWidth(cur - 16); }
  });
})();

buildSwatches();
applyTheme();
saveSettingsSoon();   // 이 PC 의 현재 설정을 서버에도 한 번 남긴다
(async () => {
  render();
  // 캘린더 목록 · 상태 · 일정을 한꺼번에 받는다 (차례로 기다리지 않게). 하나가 실패해도 아래 주기 작업은 꼭 등록한다
  const calsP = loadCalendars(), statusP = refreshStatus();
  try { await loadEvents(); await calsP; await statusP; } catch (e) { console.warn(e); }
  render();
  revealToday();
  // 트레이에 숨었거나 다른 창에 가려 안 보일 때는 쉰다 (다시 보이면 바로 새로)
  setInterval(() => { if (!pageHidden()) refreshStatus(); }, 3000);
  setInterval(() => { if (!pageHidden()) { alarmList.at = 0; loadEvents(); } }, 2 * 60 * 1000);   // 구글은 2분마다 새로
  // 서버에 '보고 있음' 알리기: 탭을 닫으면 서버가 스스로 꺼진다 ('캘린더 켜기.pyw' 로 켰을 때)
  const beat = () => fetch("/api/heartbeat", { method: "POST" }).catch(() => {});
  // 브라우저로 켰을 때만: 탭을 닫으면 서버가 스스로 꺼지도록 (프로그램 창에서는 필요 없음)
  const beatIfBrowser = () => { if (!window.pywebview) beat(); };
  beatIfBrowser(); setInterval(beatIfBrowser, 20 * 1000);
  addEventListener("pagehide", () => navigator.sendBeacon("/api/bye"));
  setInterval(checkNotify, 30 * 1000);
  checkNotify();
})();


// ---------- 휴지통 (캘린더·할 일) ----------
let trashKind = "calendar";
async function openTrash(kind) {
  trashKind = kind || trashKind;
  if (!$("#trash-dlg").open) $("#trash-dlg").showModal();
  for (const b of document.querySelectorAll("#trash-tabs button")) b.setAttribute("aria-checked", String(b.dataset.kind === trashKind));
  const ul = $("#trash-list"); ul.innerHTML = '<li class="trash-empty">불러오는 중</li>';
  let data;
  try { data = await api("/api/trash"); } catch (e) { ul.innerHTML = ""; ul.append(el("li", "trash-empty", "불러오지 못했어요: " + e.message)); return; }
  const items = data[trashKind] || [];
  ul.innerHTML = "";
  if (!items.length) { ul.append(el("li", "trash-empty", "비어 있어요")); return; }
  for (const it of items) {
    const li = el("li", "trash-item");
    const left = Math.max(0, data.keepDays - Math.floor((Date.now() - new Date(it.deletedAt)) / 86400000));
    const info = el("div", "trash-info");
    info.append(el("div", "trash-title", it.title));
    const meta = trashKind === "calendar"
      ? `${it.source === "naver" ? "네이버" : "구글"} · ${it.when || ""}`
      : `${it.folder.replace(/^[^\p{L}\p{N}]*\s*\d+\s*[.)]\s*/u, "")}`;
    info.append(el("div", "trash-meta", `${meta} · ${it.deletedAt.replace("T", " ")} 삭제 · ${left}일 뒤 비워짐`));
    if (it.preview) info.append(el("div", "trash-preview", it.preview));
    const restore = el("button", "btn ghost small", "되살리기"); restore.type = "button";
    restore.onclick = async () => {
      restore.disabled = true;
      try {
        if (trashKind === "calendar") { await api("/api/events/restore", { method: "POST", body: JSON.stringify({ token: it.token }) }); invalidateMonths(); loadEvents(); }
        else { await api("/api/kanban/restore", { method: "POST", body: JSON.stringify({ token: it.token }) }); if (typeof KB !== "undefined" && KB.reload) KB.reload(); }
        toast(`'${it.title}'을(를) 되살렸어요`); openTrash();
      } catch (e) { toast("되살리지 못했어요: " + e.message); restore.disabled = false; }
    };
    const forget = el("button", "text-btn trash-forget", "영구 삭제"); forget.type = "button";
    forget.onclick = async () => {
      if (!confirm(`'${it.title}'을(를) 휴지통에서 영구 삭제할까요? 되돌릴 수 없어요`)) return;
      await api(`/api/trash?kind=${trashKind}&token=${encodeURIComponent(it.token)}`, { method: "DELETE" }); openTrash();
    };
    const acts = el("div", "trash-acts"); acts.append(restore, forget);
    li.append(info, acts); ul.append(li);
  }
}
for (const b of document.querySelectorAll("#trash-tabs button")) b.onclick = () => openTrash(b.dataset.kind);
$("#trash-x").onclick = () => $("#trash-dlg").close();
closableDialog($("#trash-dlg"));
$("#open-trash").onclick = () => { setSide(false); openTrash(document.body.dataset.view === "kanban" ? "kanban" : "calendar"); };


// ---------- 글꼴 (웹폰트 @font-face 코드를 붙여넣어 대시보드 전체 글꼴 바꾸기) ----------
const FONT_PRESETS = {
  default: { css: "", name: "" },
  joseon: {
    name: "JoseonGulim",
    css: "@font-face {\n    font-family: 'JoseonGulim';\n    src: url('https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_20-04@1.0/ChosunGu.woff') format('woff');\n    font-weight: normal;\n    font-display: swap;\n}",
  },
  jeonnam: {
    name: "PureJeonnam",
    css: "@font-face {\n    font-family: 'PureJeonnam';\n    src: url('https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_two@1.0/PureunJeonnam.woff') format('woff');\n    font-weight: normal;\n    font-display: swap;\n}",
  },
  ilsan: {
    name: "GoyangIlsan",
    css: "@font-face {\n    font-family: 'GoyangIlsan';\n    src: url('https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_one@1.0/GoyangIlsan.woff') format('woff');\n    font-weight: normal;\n    font-display: swap;\n}",
  },
};
const fontNameFromCss = (css) => (css.match(/font-family\s*:\s*['"]?([^'";]+)['"]?/i) || [])[1]?.trim() || "";
function applyFont(css, name) {
  let st = document.getElementById("user-font");
  if (!st) { st = document.createElement("style"); st.id = "user-font"; document.head.append(st); }
  st.textContent = css || "";
  const root = document.documentElement;
  if (name) root.style.setProperty("--font-ui", `"${name.replace(/"/g, "")}"`); else root.style.removeProperty("--font-ui");
  document.querySelectorAll(".CodeMirror").forEach((x) => x.CodeMirror?.refresh());
}
// 내 글꼴: 직접 넣은 글꼴은 { label: 목록 이름, family: 실제 글꼴 이름, css } 로 남겨 두고 언제든 다시 고른다
// (목록 이름을 따로 붙여도 적용은 코드 속 font-family 로 해야 글꼴이 바뀐다)
const userFonts = () => store.get("userFonts", []);
(() => {   // 예전 '직접 넣기' 설정 → 내 글꼴로 옮기기
  if (store.get("fontPreset", "default") !== "custom" || !store.get("fontCss", "")) return;
  const css = store.get("fontCss", ""), family = fontNameFromCss(css) || store.get("fontName", "");
  const label = store.get("fontName", "") || family;
  if (!family) return;
  store.set("userFonts", [...userFonts().filter((f) => f.label !== label), { label, family, css }]);
  store.set("fontPreset", "user:" + label); store.set("fontName", family);
  applyFont(css, family);
})();
(() => {   // '내 글꼴'로 넣어 둔 것이 기본 글꼴이 되었으면 목록에서 빼고, 쓰던 중이면 기본 쪽을 고른 것으로
  const builtin = Object.fromEntries(["jeonnam", "ilsan"].map((k) => [FONT_PRESETS[k].name, k]));
  const dup = userFonts().filter((f) => builtin[f.family]);
  if (!dup.length) return;
  const used = dup.find((f) => "user:" + f.label === store.get("fontPreset", "default"));
  store.set("userFonts", userFonts().filter((f) => !builtin[f.family]));
  if (used) store.set("fontPreset", builtin[used.family]);
})();
function fillFontSelect() {
  const s = $("#font-preset"); s.innerHTML = "";
  s.append(new Option("기본 (Pretendard)", "default"), new Option("조선굴림", "joseon"), new Option("푸른전남체", "jeonnam"), new Option("고양일산체", "ilsan"));
  const mine = userFonts();
  if (mine.length) {
    const g = document.createElement("optgroup"); g.label = "내 글꼴";
    for (const f of mine) g.append(new Option(f.label, "user:" + f.label));
    s.append(g);
  }
  s.append(new Option("+ 새 글꼴 넣기", "custom"));
}
function syncFontUi() {
  fillFontSelect();
  let preset = store.get("fontPreset", "default");
  if (preset.startsWith("user:") && !userFonts().some((f) => "user:" + f.label === preset)) preset = "default";
  $("#font-preset").value = preset;
  $("#font-custom").hidden = preset !== "custom";
  $("#font-del").hidden = !preset.startsWith("user:");
}
$("#font-preset").onchange = () => {
  const v = $("#font-preset").value;
  if (v === "custom") {
    $("#font-custom").hidden = false; $("#font-del").hidden = true;
    $("#font-css").value = ""; $("#font-name").value = ""; $("#font-name").placeholder = ""; $("#font-css").focus();
    return;
  }
  store.set("fontPreset", v);
  const f = v.startsWith("user:") ? userFonts().find((x) => "user:" + x.label === v) : null;
  const p = f ? { css: f.css, name: f.family } : FONT_PRESETS[v] || FONT_PRESETS.default;
  store.set("fontCss", p.css); store.set("fontName", p.name);
  applyFont(p.css, p.name); syncFontUi();
};
$("#font-css").addEventListener("input", () => { $("#font-name").placeholder = fontNameFromCss($("#font-css").value); });
$("#font-apply").onclick = () => {
  const css = $("#font-css").value.trim(), typed = $("#font-name").value.trim();
  const family = fontNameFromCss(css) || typed;   // 코드가 없으면 설치된 글꼴 이름으로
  if (!family) { toast("@font-face 코드를 붙여 넣거나, 설치된 글꼴 이름을 써 주세요"); return; }
  const label = typed || family;
  store.set("userFonts", [...userFonts().filter((f) => f.label !== label), { label, family, css }]);
  store.set("fontPreset", "user:" + label); store.set("fontCss", css); store.set("fontName", family);
  applyFont(css, family); syncFontUi();
  toast(`'${label}' 글꼴을 내 글꼴에 넣고 적용했어요`);
};
$("#font-del").onclick = () => {
  const v = store.get("fontPreset", "default"), label = v.replace(/^user:/, "");
  if (!confirm(`'${label}' 글꼴을 내 글꼴 목록에서 지울까요? 기본 글꼴로 돌아가요`)) return;
  store.set("userFonts", userFonts().filter((f) => f.label !== label));
  store.set("fontPreset", "default"); store.set("fontCss", ""); store.set("fontName", "");
  applyFont("", ""); syncFontUi();
};
syncFontUi();

// 미니 창에서 선택한 날짜를 큰 달력으로 연결한다.
// 일정을 눌러 왔으면(id) 그 일정의 자세히 보기(수정 창)까지 연다.
// action "add": 그 날짜로 새 일정 등록 창. 미니 창에서 연 등록·상세 창을 닫으면 다시 미니 창으로 돌아간다.
let backToMini = false;
window.openMiniDay = async (day, id, action) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
  document.querySelector('[data-view="cal"]')?.click();
  selected = day; const d = parseYmd(day); view = new Date(d.getFullYear(), d.getMonth(), 1);
  const shown = loadEvents({fresh:false});
  if (action === "add") { backToMini = true; openAdd(day); return; }
  if (!id) { await shown; return; }
  let ev = events.find((x) => x.id === id);
  if (!ev) { await shown; ev = events.find((x) => x.id === id); }
  if (ev) { backToMini = true; openEdit(ev); } else toast("일정을 찾지 못했어요. 달력에서 다시 골라 주세요");
};
// 일정 창 · 할 일 카드 창이 닫히면 (저장·취소 모두) 미니로. 'close' 는 거품이 안 올라와서 잡기 단계에서 듣는다
document.addEventListener("close", (e) => {
  if (!backToMini || !["dlg", "kb-dlg"].includes(e.target?.id)) return;
  backToMini = false;
  setTimeout(() => { if (!document.querySelector("#dlg[open], #kb-dlg[open]")) window.pywebview?.api?.open_mini?.(); }, 150);
}, true);
// 미니 창(같은 창 안의 iframe)이 큰 창과 똑같이 그리고 체크하도록 쓰는 함수들
// 미니 창도 큰 창의 달별 저장본(monthCache)을 같이 쓴다 → 받아 둔 달은 바로, 새 달은 출처별로 나눠 빠르게, 앞뒤 달은 미리
const monthData = (range) => {
  const c = monthCache.get(range);
  if (!c) return null;
  return { events: [...(c.naver || []), ...(c.google || []), ...(c.kanban || [])], holidays: c.holidays || [], errors: c.errors || [],
    complete: !!(c.naver && c.google && c.kanban) };
};
async function fetchMonth(range, { fresh = false, onPart = null } = {}) {
  const res = await fetchRange(range, { fresh, onPart: onPart && (() => onPart(monthData(range))) });
  const d = monthData(range) || { events: [], holidays: [], errors: [] };
  d.failed = res.filter((x) => x.status === "rejected").map((x) => x.reason?.message || "연결 오류");
  return d;
}
function prefetchMonth(range) { if (!monthCache.has(range)) fetchRange(range).catch(() => {}); }
window.calApi = { colorOf, sortDay, mergeDups, visible, whenText, toggleDone, seriesPrefix, monthData, fetchMonth, prefetchMonth };
function enableMiniButton() {
  if (!window.pywebview?.api?.open_mini) return;
  const button = document.getElementById("open-mini");
  button.hidden = false;
  button.onclick = () => window.pywebview.api.open_mini().catch(e => toast("미니 버전으로 전환하지 못했어요: " + e));
  if (!enableMiniButton.started) {
    enableMiniButton.started = true;
    window.pywebview.api.window_ready().then(start => { if (start) button.click(); });
  }
}
addEventListener("pywebviewready", enableMiniButton);
enableMiniButton();

// 기본 화면은 그대로 두고 같은 창 안의 미니 화면만 표시한다.
window.setMiniVisible = on => {
  document.getElementById("mini-frame")?.contentWindow?.setMiniVisible?.(on);
};
// 큰 창 ↔ 미니 전환 직후: iOS 처럼 살짝 작게 시작해 커지며 자리 잡는다 (transform·opacity 만 → GPU 합성, 가볍다)
// 설정 묶음: 펼침 상태 기억 (처음엔 '캘린더 연결'만 펼침)
document.querySelectorAll(".side-group, .sub-group").forEach((g) => {
  const key = "sideGroup:" + g.dataset.group;
  const saved = localStorage.getItem(key);
  if (saved !== null) g.open = saved === "1";
  g.addEventListener("toggle", () => localStorage.setItem(key, g.open ? "1" : "0"));
});
// 미니 창으로 바꾸기 전: 큰 창에 떠 있는 창(할 일 카드 · 일정 등)을 닫는다. 떠 있으면 미니 창이 눌리지 않는다 (모달 창).
// 할 일 카드는 닫으면 저장된다. 고친 일정이 있으면 버릴지 묻고, '취소'면 큰 창 그대로 (false).
window.prepareMini = () => {
  backToMini = false;
  for (const d of [...document.querySelectorAll("dialog[open]")].reverse()) {
    if (d._dirty?.() && !confirm("고친 내용을 저장하지 않고 미니 창으로 바꿀까요?")) return false;
    d.close();
  }
  return true;
};
window.playEnter = (mode) => {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const t = mode === "mini" ? document.getElementById("mini-frame") : document.querySelector(".app");
  t?.animate([{ transform: "scale(.96)", opacity: 0.55 }, { transform: "none", opacity: 1 }],
    { duration: 240, easing: "cubic-bezier(.32,.72,0,1)" });
};
window.setMiniMode = on => {
  const frame = document.getElementById("mini-frame");
  document.body.classList.toggle("mini-mode", on);
  frame.hidden = !on;
  if (on && !frame.getAttribute("src")) frame.src = "/mini";
  window.setTrayHidden?.(on);
  window.setMiniVisible(on);
};
