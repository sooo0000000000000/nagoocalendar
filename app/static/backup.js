// 설정 → 옵시디언 백업 (Git). app.js 의 $, el, api, toast 를 쓴다.
(() => {
  const box = $("#bk");
  if (!box) return;
  let st = null, busy = false;

  const fmtAt = (s) => {   // '2026-11-20 19:40:00' → '11/20 19:40'
    const m = String(s || "").match(/^\d{4}-(\d{2})-(\d{2}) (\d{2}:\d{2})/);
    return m ? `${+m[1]}/${+m[2]} ${m[3]}` : s || "";
  };
  const shortRemote = (u) => String(u || "").replace(/^https:\/\/(www\.)?/, "").replace(/^git@([^:]+):/, "$1/").replace(/\.git$/, "");

  async function load() {
    try { st = await api("/api/backup"); } catch (e) { box.innerHTML = ""; box.append(el("p", "hint", "백업 정보를 읽지 못했어요: " + e.message)); return; }
    render();
  }
  async function save(changes) {
    try { st = await api("/api/backup", { method: "PUT", body: JSON.stringify(changes) }); render(); }
    catch (e) { toast(e.message); load(); }
  }
  async function act(path, label, body) {
    if (busy) return;
    busy = true; render();
    try {
      const r = await api(path, { method: "POST", body: JSON.stringify(body || {}) });
      st = r; toast(`${r.result.ok ? "" : "실패: "}${r.result.text.split("\n")[0]}`, { ms: r.result.ok ? 4000 : 9000 });
    } catch (e) { toast(`${label} 실패: ${e.message}`, { ms: 9000 }); }
    busy = false; load();
  }

  function render() {
    if (!st) return;
    box.innerHTML = "";
    const c = st.cfg;
    // 켜기 / 끄기 (끄면 자동·수동 모두 멈춘다)
    const on = el("label", "row-toggle bk-on"); on.append(el("span", null, "Git 백업 사용"));
    const oi = document.createElement("input"); oi.type = "checkbox"; oi.className = "switch"; oi.checked = !!c.enabled;
    oi.setAttribute("aria-label", "Git 백업 사용");
    oi.onchange = () => save({ enabled: oi.checked });
    on.append(oi); box.append(on);
    if (!c.enabled) {
      box.append(el("p", "hint", "꺼져 있어요. 켜기 전까지는 자동 백업 · 켤 때 받기 · 끌 때 백업 · 수동 백업을 하나도 하지 않아요" +
        (c.folder ? ` (정해 둔 폴더: ${c.folder})` : "")));
      return;
    }
    // 폴더
    box.append(el("p", "hint", "옵시디언 보관함 폴더를 Git 으로 백업해요 (옵시디언의 Obsidian Git 플러그인과 같은 방식). 로그인은 Git 이 띄우는 GitHub 창에서 한 번만 하면 돼요"));
    const fr = el("div", "bk-row");
    const fi = document.createElement("input"); fi.className = "bk-input"; fi.value = c.folder || ""; fi.placeholder = st.suggest || "보관함 폴더 경로";
    fi.setAttribute("aria-label", "백업할 폴더");
    fi.onchange = () => save({ folder: fi.value });
    const pick = el("button", "btn ghost small", "찾아보기"); pick.type = "button";
    pick.onclick = async () => {
      try { const r = await api("/api/backup/pickdir", { method: "POST", body: JSON.stringify({ start: fi.value || st.suggest }) }); if (r.path) save({ folder: r.path }); }
      catch (e) { toast(e.message); }
    };
    fr.append(fi, pick); box.append(fr);
    if (!c.folder && st.suggest) {
      const use = el("button", "text-btn small-link bk-suggest", `할 일 보관함 쓰기: ${st.suggest}`); use.type = "button";
      use.onclick = () => save({ folder: st.suggest });
      box.append(use);
    }
    if (!c.folder) return;
    // 상태
    const stat = el("div", "bk-status");
    if (st.error) stat.append(el("span", "bk-dot bad"), el("span", null, st.error));
    else if (!st.isRepo) {
      stat.append(el("span", "bk-dot warn"), el("span", null, "아직 Git 저장소가 아니에요. 백업할 GitHub 저장소 주소를 넣고 연결하세요"));
    } else {
      stat.append(el("span", "bk-dot " + (st.remote ? "ok" : "warn")),
        el("span", null, [st.remote ? shortRemote(st.remote) : "원격 저장소 없음 (이 PC 에만 커밋)", st.branch, st.changes ? `바뀐 파일 ${st.changes}개` : "바뀐 파일 없음"].filter(Boolean).join(" · ")));
    }
    box.append(stat);
    if (!st.isRepo || !st.remote) {
      const rr = el("div", "bk-row");
      const ri = document.createElement("input"); ri.className = "bk-input"; ri.placeholder = "https://github.com/아이디/저장소";
      ri.value = st.remote || ""; ri.setAttribute("aria-label", "원격 저장소 주소");
      const go = el("button", "btn ghost small", "연결하기"); go.type = "button"; go.disabled = busy;
      go.onclick = () => {
        if (!ri.value.trim()) { ri.focus(); return; }
        if (!st.isRepo && !confirm("이 폴더를 원격 저장소에 연결할까요?\n\n· 이 PC 의 파일은 그대로 두고, 원격에만 있는 파일은 내려받아요\n· 같은 이름의 파일은 이 PC 쪽 내용으로 다음 백업에 올라가요 (원격의 예전 내용은 기록에 남아요)")) return;
        act("/api/backup/connect", "연결", { remote: ri.value.trim() });
      };
      rr.append(ri, go); box.append(rr);
    }
    if (st.isRepo) {
      const btns = el("div", "settings-io");
      const now = el("button", "btn primary small", busy ? "백업하는 중…" : "지금 백업"); now.type = "button"; now.disabled = busy || st.busy;
      now.title = "바뀐 파일을 커밋하고 GitHub 에 올려요";
      now.onclick = () => act("/api/backup/run", "백업");
      btns.append(now);
      if (st.remote) {
        const pull = el("button", "btn ghost small", "최신 받기"); pull.type = "button"; pull.disabled = busy || st.busy;
        pull.title = "다른 PC 에서 올린 내용을 받아와요"; pull.onclick = () => act("/api/backup/pull", "받기");
        btns.append(pull);
      }
      box.append(btns);
    }
    if (st.last?.at) {
      const l = el("p", "hint bk-last" + (st.last.ok ? "" : " bad"), `마지막 백업 ${fmtAt(st.last.at)} · ${st.last.text.split("\n")[0]}`);
      l.title = st.last.text; box.append(l);
    }
    // 자동
    const sel = (label, key, items) => {
      const r = el("label", "row-toggle bk-sel"); r.append(el("span", null, label));
      const s = document.createElement("select"); s.setAttribute("aria-label", label);
      for (const [v, t] of items) s.append(new Option(t, v));
      s.value = String(c[key] || 0);
      if (s.value !== String(c[key] || 0)) { s.append(new Option(`${c[key]}분`, c[key])); s.value = String(c[key]); }
      s.onchange = () => save({ [key]: Number(s.value) });
      r.append(s); box.append(r);
    };
    const tog = (label, key, title) => {
      const r = el("label", "row-toggle"); r.append(el("span", null, label)); if (title) r.title = title;
      const i = document.createElement("input"); i.type = "checkbox"; i.className = "switch"; i.checked = !!c[key];
      i.onchange = () => save({ [key]: i.checked });
      r.append(i); box.append(r);
    };
    sel("자동 백업", "interval", [[0, "끄기"], [10, "10분마다"], [30, "30분마다"], [60, "1시간마다"], [180, "3시간마다"], [1440, "하루마다"]]);
    sel("고친 뒤 백업", "idle", [[0, "끄기"], [1, "1분 쉬면"], [3, "3분 쉬면"], [5, "5분 쉬면"], [10, "10분 쉬면"]]);
    box.append(el("p", "hint", "‘고친 뒤 백업’은 메모를 고치고 그 시간 동안 더 고치지 않으면 백업해요 (옵시디언에서 고친 것도 포함). 바뀐 파일이 없으면 하지 않아요"));
    tog("켤 때 최신 받기", "pullOnStart", "다른 PC 에서 올린 내용을 프로그램을 켤 때 받아요");
    tog("끌 때 백업", "backupOnExit", "프로그램 창을 닫을 때 바뀐 파일이 있으면 백업해요");
    tog("올리기 전에 최신 받아 합치기", "pullBeforePush", "여러 PC 에서 쓸 때 켜 두세요 (충돌이 나면 멈추고 알려줘요)");
    const mr = el("label", "bk-msg"); mr.append(el("span", null, "커밋 메시지"));
    const mi = document.createElement("input"); mi.className = "bk-input"; mi.value = c.message || ""; mi.setAttribute("aria-label", "커밋 메시지");
    mi.onchange = () => save({ message: mi.value });
    mr.append(mi); box.append(mr);
    box.append(el("p", "hint", "{{date}} 는 날짜·시각, {{files}} 는 바뀐 파일 수로 바뀌어요"));
    // 기록
    if (st.log?.length) {
      const d = document.createElement("details"); d.className = "bk-log";
      d.append(el("summary", null, "최근 기록"));
      const KIND = { backup: "백업", auto: "자동 백업", exit: "끌 때 백업", pull: "받기", start: "켤 때 받기", connect: "연결" };
      for (const it of st.log) {
        const li = el("div", "bk-log-i" + (it.ok ? "" : " bad"));
        li.append(el("span", "t", fmtAt(it.at)), el("span", "k", KIND[it.kind] || it.kind), el("span", "x", it.text.split("\n")[0]));
        li.title = it.text; d.append(li);
      }
      box.append(d);
    }
  }

  // 설정 창을 열 때마다 새로 읽는다
  $("#open-side").addEventListener("click", () => load());
  load();
})();
