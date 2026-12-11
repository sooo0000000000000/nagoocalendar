"use strict";
const $ = s => document.querySelector(s);
const desktopApi = () => window.parent?.pywebview?.api || window.pywebview?.api;
// 같은 창의 큰 달력이 내보낸 함수들 (색·정렬·같은 일정 묶기·완료 체크를 큰 창과 똑같이)
const calApi = () => (window.parent && window.parent !== window ? window.parent.calApi : null) || null;
const get = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const ymd = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
const addDays = (d,n) => new Date(d.getFullYear(),d.getMonth(),d.getDate()+n);
const parseDay = day => { const [y,m,d]=day.split("-").map(Number); return new Date(y,m-1,d); };
const palette = ["#b93b4f","#e4617a","#fe90a9","#fdd6de","#ffecf1","#af5131","#e0744e","#fa9a7a","#fedac9","#ffefe1","#a7741c","#daa12b","#f5d064","#f9eeac","#fcf8cf","#167364","#26aa85","#69d4a5","#cdf4d4","#ebfae3","#343fa6","#4058b5","#7fa9fd","#cce2ff","#e8f4ff","#6024b0","#8d4de2","#ba8ef4","#e3d1fa","#f8eaff","#5e6068","#777d85","#a8aeb2","#d9dbdb","#efefef"];
let today = ymd(new Date()), selected = today, view = parseDay(today); view.setDate(1);
let events = [], holidays = new Map(), visible = true, seq = 0, lastUpdate = 0, refreshTimer, requestTimer;
let agendaOpen = false, agendaBusy = false;
let share = Math.min(.75, Math.max(.2, Number(get("miniAgendaShare", .42)) || .42));   // 일정 칸이 차지하는 비율
const openDups = new Set();   // 펼쳐 둔 같은 일정 묶음 (id)
const pending = new Set();
let channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("calendar-mini") : null;
function range() { const start=addDays(view,-view.getDay()); return `start=${ymd(start)}&end=${ymd(addDays(start,42))}`; }
function colorOf(ev) {
  const api=calApi(); if(api) return api.colorOf(ev);
  if(ev.source === "google" && ev.eventColor) return ev.eventColor;
  if(ev.category) return get("catSettings",{})[ev.category]?.color || palette[Number(ev.category)-1] || "#9aa0a6";
  return get("calColors",{})[`${ev.source}|${ev.calendarId}`] || ev.color || "#647d69";
}
function occurs(ev, day) {
  // 종일 일정의 종료일은 제외하고, 시간 일정은 해당 날짜와 겹치는지 판단한다.
  if(ev.allDay) return ev.start.slice(0,10) <= day && day < ev.end.slice(0,10);
  const start=parseDay(day), end=addDays(start,1), a=new Date(ev.start), b=new Date(ev.end);
  return a < end && (b > start || (a.getTime()===b.getTime() && a>=start));
}
function filtered() {
  const api=window.parent && window.parent!==window ? window.parent.calApi : null;
  if(api) return api.mergeDups(events.filter(api.visible));
  const hidden=new Set(get("hiddenCals",[]));
  const list=events.filter(e=>!hidden.has(`${e.source}|${e.calendarId}`) && !(get("hideDone",false)&&e.done));
  // 큰 창의 1.0.4 중복 일정 설정과 동일한 묶음·색·시간을 사용한다.
  return window.parent && window.parent!==window && typeof window.parent.mergeDups==="function"
    ? window.parent.mergeDups(list) : list;
}
function node(tag,cls,text) { const n=document.createElement(tag); if(cls)n.className=cls; if(text!=null)n.textContent=text; return n; }
function theme() {
  const root=document.documentElement;
  root.dataset.theme=get("themeMode","system");
  // 같은 창의 큰 달력이 계산한 색을 그대로 사용한다 (사용자 종이색 포함).
  if(window.parent && window.parent!==window) {
    const parentStyle=window.parent.getComputedStyle(window.parent.document.documentElement);
    for(const [target,source] of Object.entries({"--bg":"--page","--text":"--text","--muted":"--muted","--line":"--line","--accent":"--accent","--soft":"--raised"}))
      root.style.setProperty(target,parentStyle.getPropertyValue(source));
    root.style.colorScheme=parentStyle.colorScheme;
    // 설정에서 고른 글꼴도 큰 창과 같게 (직접 넣은 글꼴의 @font-face 까지)
    const font=parentStyle.getPropertyValue("--font-ui");
    if(font) root.style.setProperty("--font-ui",font); else root.style.removeProperty?.("--font-ui");
    const src=window.parent.document.getElementById?.("user-font");
    if(document.getElementById){
      let st=document.getElementById("user-font");
      if(!st&&src){ st=document.createElement("style"); st.id="user-font"; document.head.append(st); }
      if(st&&st.textContent!==(src?.textContent||"")) st.textContent=src?.textContent||"";
    }
  }
}
if(window.parent && window.parent!==window) {
  new MutationObserver(theme).observe(window.parent.document.documentElement,{attributes:true,attributeFilter:["style","data-theme"]});
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change",theme);
}
// 하루 일정 순서: 큰 창의 '완료를 아래로' 설정과 같게 (기본: 완료는 맨 아래)
function sortDay(list) {
  const api=calApi(); if(api) return api.sortDay(list);
  const startMs=ev=>ev.allDay?0:new Date(ev.start).getTime();
  return [...list].sort((a,b)=>(get("doneLast",true)?Number(a.done)-Number(b.done):0)||Number(b.allDay)-Number(a.allDay)||startMs(a)-startMs(b));
}
function whenText(ev) {
  const api=calApi(); if(api) return api.whenText(ev);
  return ev.allDay?"종일":new Date(ev.start).toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit",hour12:false});
}
function render() {
  theme(); $(".agenda").hidden=!agendaOpen; $("#split").hidden=!agendaOpen; applySplit(); const list=filtered();
  $("#month").textContent=`${view.getFullYear()}. ${view.getMonth()+1}.`;
  const start=addDays(view,-view.getDay()), grid=$("#days"); grid.replaceChildren();
  for(let i=0;i<42;i++) {
    const d=addDays(start,i), key=ymd(d), items=list.filter(e=>occurs(e,key)), hol=holidays.get(key);
    const b=node("button","day"+(d.getMonth()!==view.getMonth()?" outside":"")+(key===today?" today":"")+(key===selected?" selected":"")+(d.getDay()===0||hol?.off?" sun":""));
    b.setAttribute("aria-label",`${d.getMonth()+1}월 ${d.getDate()}일${hol?" "+hol.name:""}, 일정 ${items.length}개`);
    if(hol)b.title=hol.name;
    b.setAttribute("aria-pressed",String(key===selected)); if(key===today)b.setAttribute("aria-current","date");
    b.append(node("span","num",d.getDate())); const dots=node("span","dots");
    [...new Set(items.map(colorOf))].slice(0,3).forEach(c=>{const dot=node("i");dot.style.setProperty("--c",c);dots.append(dot);}); b.append(dots);
    b.onclick=()=>selectDay(key);b.ondblclick=()=>{clearTimeout(closeTimer);addEvent(key);};grid.append(b);
  }
  const day=parseDay(selected), hol=holidays.get(selected);
  $("#agenda-title").textContent=(selected===today?"오늘 일정":`${day.getMonth()+1}월 ${day.getDate()}일 일정`)+(hol?` · ${hol.name}`:"");
  const items=sortDay(list.filter(e=>occurs(e,selected)));
  const doneN=items.filter(e=>e.done).length;
  $("#count").textContent=items.length?`${doneN}/${items.length} 완료`:"";
  const box=$("#events");box.replaceChildren();
  if(!items.length)box.append(node("p","empty",lastUpdate?"예정된 일정이 없어요.":"일정을 불러오는 중…"));
  items.forEach(ev=>box.append(eventRow(ev)));
}
// ---------- 오늘 일정 한 줄: 체크 · 색 막대 · (2) 제목 · 시간 · 캘린더 · 메모 ----------
function eventRow(ev, sub=false) {
  const wrap=node("div","event-wrap"), row=node("div","event"+(ev.done?" done":"")+(ev.dup?" dup":"")+(sub?" sub":""));
  row.style.setProperty("--c",colorOf(ev));
  if(ev.source==="kanban") { const m=node("span","card-mark"); m.title="할 일 카드"; row.append(m); }
  else row.append(ev.dup?doneBox(ev,ev.dup):doneBox(ev,[ev]));
  const main=node("button","event-main"); main.type="button";
  const title=node("span","event-title");
  // 큰 달력처럼 '07:30 택배함': 시작 시각을 제목 앞에 (종일 일정은 제목만)
  if(!ev.allDay){ const s=new Date(ev.start); title.append(node("span","event-time",`${String(s.getHours()).padStart(2,"0")}:${String(s.getMinutes()).padStart(2,"0")}`)); }
  if(ev.dup){ const n=node("span","dup-n",String(ev.dup.length)); n.setAttribute("aria-hidden","true"); title.append(n); }
  title.append(ev.title);
  const cal=sub?(ev.source==="naver"?"네이버":"구글")+" · "+ev.calendarName:(ev.dup?ev.dup.map(x=>x.calendarName).join(" + "):ev.calendarName||"");
  main.append(node("span","event-dot"),node("span","event-copy"));
  main.lastChild.append(title,node("span","event-meta",`${whenText(ev)} · ${cal}`));
  const memos=(ev.dup||[ev]).filter((x,i,all)=>x.memo?.trim()&&all.findIndex(y=>y.memo?.trim()===x.memo.trim())===i);
  for(const x of memos) main.lastChild.append(node("span","event-memo",(memos.length>1?(x.source==="naver"?"네이버: ":"구글: "):"")+x.memo.trim().replace(/\s+/g," ")));
  if(ev.dup) {
    const open=openDups.has(ev.id);
    main.setAttribute("aria-expanded",String(open));
    main.title="네이버·구글에 같이 있는 일정 · 눌러서 펼치기";
    main.onclick=()=>{ open?openDups.delete(ev.id):openDups.add(ev.id); render(); };
    wrap.append(row);
    if(open) { const subs=node("div","dup-subs"); ev.dup.forEach(x=>subs.append(eventRow(x,true))); wrap.append(subs); }
  } else {
    main.title=`${ev.title}
${whenText(ev)} · ${ev.calendarName||""}
눌러서 큰 창에서 자세히 보기`;
    main.onclick=()=>openMain(selected, ev.id);
    wrap.append(row);
  }
  row.append(main);
  return wrap;
}
// 완료 체크: 큰 창과 같은 저장 함수를 쓴다 (같은 일정 묶음은 둘 함께, 반복 일정은 이 날짜만/반복 전체)
function doneBox(ev, targets) {
  const cb=node("input","box"); cb.type="checkbox"; cb.checked=!!ev.done;
  const can=targets.filter(x=>x.canToggle);
  cb.disabled=!can.length||!calApi();
  cb.indeterminate=!ev.done&&targets.length>1&&targets.some(x=>x.done);
  cb.title=!can.length?"반복 일정은 달력에서 날짜를 골라 체크해 주세요":cb.indeterminate?"한쪽만 완료 · 누르면 둘 다 완료":targets.length>1?"네이버·구글 두 일정을 함께 체크":ev.done?"완료 해제":"완료";
  cb.setAttribute("aria-label",`${ev.title} ${ev.done?"완료 해제":"완료"}`);
  cb.onchange=async()=>{
    const done=cb.checked, api=calApi(), list=can.filter(x=>x.done!==done);
    let scope;
    if(list.some(x=>x.recurring)) {
      scope=await askScope(`'${ev.title}' 반복 일정을 ${done?"완료로 표시":"완료 해제"}할까요?`);
      if(!scope){ cb.checked=!done; return; }
    }
    cb.disabled=true;
    let failed=false;
    for(const x of list) {
      const box={checked:done,disabled:true};
      await api.toggleDone(x,done,box,x.recurring?scope:undefined);
      if(box.checked!==done){ failed=true; continue; }
      const pre=scope==="all"&&x.recurring?api.seriesPrefix(x):null;
      for(const e of events) if(e.id===x.id||(pre&&e.id.startsWith(pre))) e.done=done;
    }
    if(failed) showStatus("완료 표시를 저장하지 못했어요");
    render();
  };
  return cb;
}
// 반복 일정: 이 날짜만 / 반복 전체 (미니 창 안에서 묻는다)
function askScope(text) {
  const dlg=$("#scope"); $("#scope-text").textContent=text; dlg.hidden=false;
  return new Promise(done=>{
    const finish=v=>{ dlg.hidden=true; document.removeEventListener("keydown",esc); done(v); };
    const esc=e=>{ if(e.key==="Escape") finish(null); };
    document.addEventListener("keydown",esc);
    $("#scope-this").onclick=()=>finish("this"); $("#scope-all").onclick=()=>finish("all"); $("#scope-no").onclick=()=>finish(null);
    $("#scope-this").focus();
  });
}
let statusTimer;
function showStatus(msg) { const s=$("#toast"); s.textContent=msg; s.hidden=false; clearTimeout(statusTimer); statusTimer=setTimeout(()=>{s.hidden=true;},4000); }
async function api(path) { const r=await fetch(path);if(!r.ok)throw Error(`연결 오류 (${r.status})`);return r.json(); }
function syncWarning(message="") {
  const button=$("#sync-warning");
  button.hidden=!message;
  button.title=message ? `${message} · 눌러서 다시 동기화` : "";
  button.setAttribute("aria-label",button.title || "동기화 정상");
  $("#status").textContent=message;
}
// 큰 창과 같은 달별 저장본을 쓴다: 받아 둔 달은 즉시 그리고, 출처별로 도착하는 대로 갱신, 앞뒤 달은 미리 받아 둔다
async function loadShared(fresh) {
  const cal=calApi(), wanted=range(), current=++seq;
  const show=d=>{ if(!d||current!==seq||wanted!==range())return; events=d.events; holidays=new Map((d.holidays||[]).map(h=>[h.date,h])); if(d.events.length||d.complete)lastUpdate=Date.now(); render(); };
  show(cal.monthData(wanted));
  $("#sync-warning").disabled=true;
  try {
    const d=await cal.fetchMonth(wanted,{fresh,onPart:show});
    if(current!==seq||wanted!==range())return;
    lastUpdate=Date.now(); show(d);
    const errs=[...(d.errors||[]),...(d.failed||[])];
    syncWarning(errs.length?(d.failed?.length&&!d.events.length?"일정을 불러오지 못했어요":errs.join(" · ")):"");
  } catch { if(current===seq)syncWarning(lastUpdate?"동기화 실패 · 마지막 일정을 표시 중":"일정을 불러오지 못했어요"); }
  finally { if(current===seq)$("#sync-warning").disabled=false; }
  for(const dm of [1,-1]){ const v=new Date(view.getFullYear(),view.getMonth()+dm,1), s=addDays(v,-v.getDay()); cal.prefetchMonth(`start=${ymd(s)}&end=${ymd(addDays(s,42))}`); }
}
async function load(fresh=false) {
  if(!visible)return;
  if(calApi()?.fetchMonth) return loadShared(fresh);
  const wanted=range();if(pending.has(wanted))return;
  pending.add(wanted);const current=++seq;$("#sync-warning").disabled=true;
  if(holidaysRange!==wanted)loadHolidays(wanted);
  try {
    const data=await api(`/api/events?${wanted}&sources=naver,google,kanban${fresh ? "&fresh=1" : ""}`);
    if(current!==seq || wanted!==range())return;
    events=data.events;lastUpdate=Date.now();render();
    syncWarning(data.errors?.length ? data.errors.join(" · ") : "");
  }catch(e){if(current===seq)syncWarning(lastUpdate?"동기화 실패 · 마지막 일정을 표시 중":"일정을 불러오지 못했어요");}
  finally { pending.delete(wanted); if(current===seq)$("#sync-warning").disabled=false; }
}
let holidaysRange = null;   // 공휴일은 달마다 한 번만 받는다
async function loadHolidays(wanted) {
  holidaysRange=wanted;
  try { const r=await api(`/api/holidays?${wanted}`); if(wanted!==range())return; holidays=new Map((r.days||[]).map(h=>[h.date,h])); if(visible)render(); } catch { holidaysRange=null; }
}
function requestData() { clearTimeout(requestTimer); if(calApi()?.fetchMonth){ load(); return; } channel?.postMessage({type:"request",range:range()});requestTimer=setTimeout(load,300); }
channel?.addEventListener("message",({data})=>{
  if(data?.type==="snapshot" && data.range===range()) {
    // 캐시 화면은 빨리 표시하되 실제 동기화 결과 확인은 계속한다.
    if(pending.has(range()))return;
    events=data.events;lastUpdate=Date.now();if(visible)render();
  }else if(data?.type==="changed" && visible){clearTimeout(refreshTimer);refreshTimer=setTimeout(load,700);}
});
// 큰 창으로: 일정을 눌렀으면 그 일정의 자세히 보기까지 연다 (창을 닫으면 다시 미니로)
async function openMain(day, id) { try { await (id?desktopApi()?.open_main(day,id):desktopApi()?.open_main(day)); } catch { $("#status").textContent="큰 창을 열지 못했어요"; } }
// 새 일정: 큰 창의 일정 등록 창을 그 날짜로 열고, 닫으면 미니로 돌아온다
async function addEvent(day) { try { await desktopApi()?.open_main(day||selected,null,"add"); } catch { $("#status").textContent="일정 등록 창을 열지 못했어요"; } }
$("#add-ev").onclick=()=>addEvent(selected);
// 키보드: 큰 달력과 같게 ←/→ 이전·다음 달, T 오늘, N 새 일정
addEventListener("keydown",e=>{
  if(e.ctrlKey||e.metaKey||e.altKey||!$("#scope").hidden)return;
  if(e.target.closest?.("input, textarea, select, [contenteditable]"))return;
  if(e.key==="ArrowLeft"){e.preventDefault();$("#prev").click();}
  else if(e.key==="ArrowRight"){e.preventDefault();$("#next").click();}
  else if(e.key==="t"||e.key==="T")$("#today").click();
  else if(e.key==="n"||e.key==="N"){e.preventDefault();addEvent(selected);}
});
function pinned(on) { $("#pin").setAttribute("aria-pressed",String(on));$("#pin").setAttribute("aria-label",on?"항상 위 고정 해제":"항상 위에 고정");$("#pin").title=on?"항상 위 켜짐 · 눌러서 해제":"항상 위 꺼짐 · 눌러서 고정"; }
async function bridgeReady() {
  if(!desktopApi())return;
  const state=await desktopApi().ready();visible=state.visible;agendaOpen=state.agenda_open;pinned(state.pinned);render();
  $("#pin").disabled=false;$("#open-main").disabled=false;
  if(visible)requestData();
}
window.setMiniVisible=on=>{visible=on;if(on){render();requestData();}else{clearTimeout(requestTimer);clearTimeout(refreshTimer);}};
$("#pin").onclick=async()=>{try{const s=await desktopApi().pin($("#pin").getAttribute("aria-pressed")!=="true");pinned(s.pinned);}catch{$("#status").textContent="고정 설정을 바꾸지 못했어요";}};
$("#open-main").onclick=()=>openMain(selected);
$("#today").onclick=()=>{today=ymd(new Date());selected=today;view=parseDay(today);view.setDate(1);events=[];lastUpdate=0;render();requestData();};
for(const [id,offset] of [["prev",-1],["next",1]])$("#"+id).onclick=()=>{view=new Date(view.getFullYear(),view.getMonth()+offset,1);selected=ymd(view);events=[];holidays=new Map();lastUpdate=0;++seq;render();requestData();};
$("#sync-warning").onclick=()=>load(true);
addEventListener("storage",()=>{if(visible)render();});
addEventListener("pywebviewready",()=>bridgeReady().catch(()=>{}));
setInterval(()=>{
  if(!visible)return;
  const now=ymd(new Date());
  if(now!==today){if(selected===today){selected=now;view=parseDay(now);view.setDate(1);}today=now;render();requestData();}
  else if(Date.now()-lastUpdate>120000)requestData();
},30000);
render();
// 브라우저 미리보기에서도 같은 서버 데이터를 사용할 수 있다.
if(desktopApi())bridgeReady().catch(()=>{});else requestData();

// ---------- 달력 ↔ 일정 사이 크기 조절 ----------
// 일정 칸이 차지하는 비율을 기억한다 → 창을 키우면 달력과 일정이 같이 커진다
function applySplit() {
  const days=$("#days"), ag=$(".agenda");
  days.style.setProperty("flex-grow",String(agendaOpen?1-share:1));
  ag.style.setProperty("flex-grow",String(share));
}
$("#split").onpointerdown=e=>{
  if(e.button!==0)return;
  e.preventDefault();
  const el=e.currentTarget; el.setPointerCapture(e.pointerId); el.classList.add("on");
  const dh=$("#days").getBoundingClientRect().height, ah=$(".agenda").getBoundingClientRect().height, sy=e.clientY, total=dh+ah;
  const minDays=parseFloat(getComputedStyle($("#days")).minHeight)||198;
  let raf=0, y=sy;
  const apply=()=>{ raf=0; const a=Math.min(total-minDays,Math.max(90,ah-(y-sy))); share=a/total; applySplit(); };
  el.onpointermove=ev=>{ y=ev.clientY; if(!raf)raf=requestAnimationFrame(apply); };
  el.onpointerup=el.onpointercancel=()=>{ el.onpointermove=null; el.classList.remove("on"); try{localStorage.setItem("miniAgendaShare",JSON.stringify(share));}catch{} };
};
$("#split").ondblclick=()=>{ share=.42; applySplit(); try{localStorage.setItem("miniAgendaShare",JSON.stringify(share));}catch{} };

let closeTimer=0;
async function selectDay(day, now=false) {
  if(agendaBusy)return;
  const opened=!(agendaOpen && selected===day);
  // 펼친 날짜를 다시 누르면 접는데, 더블클릭(일정 등록)일 수 있으니 잠깐 기다린다
  if(!opened && !now){ clearTimeout(closeTimer); closeTimer=setTimeout(()=>selectDay(day,true),260); return; }
  selected=day;
  agendaBusy=true;
  try {
    // 창 크기는 사용자가 정한 그대로 둔다 (일정 칸은 창 안에서 달력과 나눠 쓴다). 창이 너무 작을 때만 최소한으로 늘린다
    if(opened!==agendaOpen) await desktopApi()?.mini_agenda(opened);
    agendaOpen=opened;render();
  } finally {agendaBusy=false;}
}
$("#minimize").onclick=()=>desktopApi()?.mini_frame("minimize");
$("#close-mini").onclick=()=>desktopApi()?.mini_frame("close");

function dragHandle(element, action) {
  element.onpointerdown=e=>{
    if(e.button!==0)return;
    e.preventDefault();element.setPointerCapture(e.pointerId);
    const sx=e.screenX, sy=e.screenY, scale=window.devicePixelRatio || 1;
    let latest=null, busy=false, ended=false;
    const initial=desktopApi()?.mini_drag(action);
    async function flush() {
      if(busy || !latest)return;
      busy=true;
      try {
        const bounds=await initial;
        while(latest && bounds) {
          const point=latest;latest=null;
          await desktopApi().mini_drag(action,Math.round((point.x-sx)*scale),Math.round((point.y-sy)*scale),bounds);
        }
      } finally {busy=false;}
    }
    element.onpointermove=ev=>{if(!ended){latest={x:ev.screenX,y:ev.screenY};flush();}};
    element.onpointerup=ev=>{ended=true;latest={x:ev.screenX,y:ev.screenY};flush();element.releasePointerCapture(ev.pointerId);};
    element.onpointercancel=()=>{ended=true;};
  };
}
dragHandle($("#drag-area"),"move");
for(const edge of document.querySelectorAll(".resize-edge"))dragHandle(edge,edge.dataset.edge);
