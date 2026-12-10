"use strict";
const $ = s => document.querySelector(s);
const desktopApi = () => window.parent?.pywebview?.api || window.pywebview?.api;
const get = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const ymd = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
const addDays = (d,n) => new Date(d.getFullYear(),d.getMonth(),d.getDate()+n);
const parseDay = day => { const [y,m,d]=day.split("-").map(Number); return new Date(y,m-1,d); };
const palette = ["#b93b4f","#e4617a","#fe90a9","#fdd6de","#ffecf1","#af5131","#e0744e","#fa9a7a","#fedac9","#ffefe1","#a7741c","#daa12b","#f5d064","#f9eeac","#fcf8cf","#167364","#26aa85","#69d4a5","#cdf4d4","#ebfae3","#343fa6","#4058b5","#7fa9fd","#cce2ff","#e8f4ff","#6024b0","#8d4de2","#ba8ef4","#e3d1fa","#f8eaff","#5e6068","#777d85","#a8aeb2","#d9dbdb","#efefef"];
let today = ymd(new Date()), selected = today, view = parseDay(today); view.setDate(1);
let events = [], visible = true, seq = 0, lastUpdate = 0, refreshTimer, requestTimer;
let agendaOpen = false, agendaBusy = false;
const pending = new Set();
let channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("calendar-mini") : null;
function range() { const start=addDays(view,-view.getDay()); return `start=${ymd(start)}&end=${ymd(addDays(start,42))}`; }
function colorOf(ev) {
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
  }
}
if(window.parent && window.parent!==window) {
  new MutationObserver(theme).observe(window.parent.document.documentElement,{attributes:true,attributeFilter:["style","data-theme"]});
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change",theme);
}
function render() {
  theme(); $(".agenda").hidden=!agendaOpen; const list=filtered();
  $("#month").textContent=`${view.getFullYear()}.${String(view.getMonth()+1).padStart(2,"0")}`;
  const start=addDays(view,-view.getDay()), grid=$("#days"); grid.replaceChildren();
  for(let i=0;i<42;i++) {
    const d=addDays(start,i), key=ymd(d), items=list.filter(e=>occurs(e,key));
    const b=node("button","day"+(d.getMonth()!==view.getMonth()?" outside":"")+(key===today?" today":"")+(key===selected?" selected":"")+(d.getDay()===0?" sun":""));
    b.setAttribute("aria-label",`${d.getMonth()+1}월 ${d.getDate()}일, 일정 ${items.length}개`);
    b.setAttribute("aria-pressed",String(key===selected)); if(key===today)b.setAttribute("aria-current","date");
    b.append(node("span","num",d.getDate())); const dots=node("span","dots");
    [...new Set(items.map(colorOf))].slice(0,3).forEach(c=>{const dot=node("i");dot.style.setProperty("--c",c);dots.append(dot);}); b.append(dots);
    b.onclick=()=>selectDay(key);grid.append(b);
  }
  const day=parseDay(selected);
  $("#agenda-title").textContent=selected===today?"오늘 일정":`${day.getMonth()+1}월 ${day.getDate()}일 일정`;
  const items=list.filter(e=>occurs(e,selected)).sort((a,b)=>(get("doneLast",false)?Number(a.done)-Number(b.done):0)||Number(b.allDay)-Number(a.allDay)||a.start.localeCompare(b.start));
  $("#count").textContent=`${items.length}개`; const box=$("#events");box.replaceChildren();
  if(!items.length)box.append(node("p","empty",lastUpdate?"예정된 일정이 없어요.":"일정을 불러오는 중…"));
  items.forEach(ev=>{
    const row=node("button","event"+(ev.done?" done":"")), dot=node("span","event-dot"), copy=node("span","event-copy");dot.style.setProperty("--c",colorOf(ev));
    const time=ev.allDay?"종일":new Date(ev.start).toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit",hour12:false});
    row.title=`${time} · ${ev.title}\n${ev.calendarName || ""}`;copy.append(node("span","event-title",ev.title),node("span","event-meta",`${time} · ${ev.calendarName || ""}`));row.append(dot,copy);row.onclick=()=>openMain(selected);box.append(row);
  });
}
async function api(path) { const r=await fetch(path);if(!r.ok)throw Error(`연결 오류 (${r.status})`);return r.json(); }
function syncWarning(message="") {
  const button=$("#sync-warning");
  button.hidden=!message;
  button.title=message ? `${message} · 눌러서 다시 동기화` : "";
  button.setAttribute("aria-label",button.title || "동기화 정상");
  $("#status").textContent=message;
}
async function load(fresh=false) {
  if(!visible)return;
  const wanted=range();if(pending.has(wanted))return;
  pending.add(wanted);const current=++seq;$("#sync-warning").disabled=true;
  try {
    const data=await api(`/api/events?${wanted}&sources=naver,google,kanban${fresh ? "&fresh=1" : ""}`);
    if(current!==seq || wanted!==range())return;
    events=data.events;lastUpdate=Date.now();render();
    syncWarning(data.errors?.length ? data.errors.join(" · ") : "");
  }catch(e){if(current===seq)syncWarning(lastUpdate?"동기화 실패 · 마지막 일정을 표시 중":"일정을 불러오지 못했어요");}
  finally { pending.delete(wanted); if(current===seq)$("#sync-warning").disabled=false; }

}
function requestData() { clearTimeout(requestTimer);channel?.postMessage({type:"request",range:range()});requestTimer=setTimeout(load,300); }
channel?.addEventListener("message",({data})=>{
  if(data?.type==="snapshot" && data.range===range()) {
    // 캐시 화면은 빨리 표시하되 실제 동기화 결과 확인은 계속한다.
    if(pending.has(range()))return;
    events=data.events;lastUpdate=Date.now();if(visible)render();
  }else if(data?.type==="changed" && visible){clearTimeout(refreshTimer);refreshTimer=setTimeout(load,700);}
});
async function openMain(day) { try { await desktopApi()?.open_main(day); } catch { $("#status").textContent="큰 창을 열지 못했어요"; } }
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
for(const [id,offset] of [["prev",-1],["next",1]])$("#"+id).onclick=()=>{view=new Date(view.getFullYear(),view.getMonth()+offset,1);selected=ymd(view);events=[];lastUpdate=0;++seq;render();requestData();};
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

async function selectDay(day) {
  if(agendaBusy)return;
  const opened=!(agendaOpen && selected===day);
  selected=day;
  agendaBusy=true;
  try {
    if(opened!==agendaOpen)await desktopApi()?.mini_agenda(opened);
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
