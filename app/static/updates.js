// 업데이트 알림. GitHub 에 새 판이 있으면 아래에 막대를 띄운다. app.js 의 $, el, api, toast 를 쓴다.
(() => {
  let bar = null;
  const hide = (v) => { sessionStorage.setItem("updDismiss", v); if (bar) bar.hidden = true; };

  async function install(btn) {
    btn.disabled = true; btn.textContent = "내려받는 중…";
    try { await api("/api/update/install", { method: "POST" }); btn.textContent = "곧 다시 열려요"; }
    catch (e) { btn.disabled = false; btn.textContent = "지금 업데이트"; toast(e.message); }
  }

  function show(u) {
    if (!u.available || sessionStorage.getItem("updDismiss") === u.latest) { if (bar) bar.hidden = true; return; }
    if (!bar) { bar = el("div", "upd-bar"); bar.setAttribute("role", "status"); document.body.append(bar); }
    bar.hidden = false; bar.replaceChildren();
    const msg = el("span", "upd-msg", `새 버전 ${u.latest} 이(가) 있어요 (지금 ${u.version})`);
    const top = el("div", "upd-top");
    const go = el("button", "btn primary small", "지금 업데이트"); go.type = "button"; go.onclick = () => install(go);
    const later = el("button", "btn ghost small", "나중에"); later.type = "button"; later.onclick = () => hide(u.latest);
    top.append(msg, go, later);
    bar.append(top);
    if (u.notes) {
      const notes = el("div", "upd-notes");
      notes.append(el("div", "upd-notes-h", "주요 내용"), el("div", "upd-notes-b", u.notes.replace(/^#+\s*/gm, "").replace(/\*\*/g, "")));
      bar.append(notes);
    }
  }

  async function poll(force) {
    try {
      const u = await api(force ? "/api/update/check" : "/api/update", force ? { method: "POST" } : {});
      if (!u.enabled) return u;
      show(u); return u;
    } catch { return null; }
  }

  // 설정 맨 아래: 현재 버전 + 지금 확인
  const side = $("#side");
  if (side) {
    const sec = el("section"); sec.append(el("h3", null, "업데이트"));
    const info = el("p", "hint"); const b = el("button", "btn ghost small", "지금 확인"); b.type = "button";
    sec.append(info, b);
    const grp = side.querySelector('.side-group[data-group="data"]');   // '프로그램 · 데이터' 묶음 맨 위
    if (grp) grp.querySelector("summary").after(sec); else side.append(sec);
    const paint = (u) => {
      if (!u) { info.textContent = "확인하지 못했어요"; return; }
      info.textContent = !u.enabled ? `버전 ${u.version} · 설치 프로그램으로 설치한 경우에만 자동 업데이트돼요`
        : u.available ? `버전 ${u.version} · 새 버전 ${u.latest} 이(가) 있어요` : `버전 ${u.version} · 최신이에요`;
    };
    fetch("/api/update").then((r) => r.json()).then(paint).catch(() => paint(null));
    b.onclick = async () => { b.disabled = true; info.textContent = "확인하는 중…"; const u = await poll(true); paint(u); if (u && u.available) sessionStorage.removeItem("updDismiss"), show(u); b.disabled = false; };
  }
  setTimeout(() => poll(false), 45 * 1000);
  setInterval(() => { if (!document.hidden) poll(false); }, 30 * 60 * 1000);
})();
