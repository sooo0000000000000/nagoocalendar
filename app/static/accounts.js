// 계정 연결 (네이버 · 구글). app.js 의 $, el, api, toast, refreshStatus 를 쓴다.
(() => {
  let st = null;

  async function load() {
    try { st = await api("/api/status"); } catch { return null; }
    return st;
  }

  function rows(box) {
    box.replaceChildren();
    const n = st.naver, g = st.google;
    const naverOn = n.state !== "no_credentials", googleOn = g.state === "connected" || g.state === "expired";
    const row = (name, info, ok, buttons) => {
      const r = el("div", "acct-row");
      const left = el("div", "acct-info");
      const t = el("div", "acct-name", name);
      t.prepend(el("span", "acct-dot" + (ok ? " on" : "")));
      left.append(t, el("div", "acct-sub", info));
      const right = el("div", "acct-btns");
      for (const [label, fn, ghost] of buttons) {
        const b = el("button", "btn small " + (ghost ? "ghost" : "primary"), label); b.type = "button"; b.onclick = fn; right.append(b);
      }
      r.append(left, right);
      return r;
    };
    box.append(
      row("네이버", naverOn ? (st.naverId ? st.naverId + " 로 연결됨" : "연결됨") : "연결 전", naverOn,
        naverOn ? [["계정 바꾸기", openNaver, true], ["연결 해제", disconnectNaver, true]] : [["네이버 연결", openNaver]]),
      row("구글", googleOn ? (g.state === "expired" ? "로그인이 만료됐어요" : "연결됨") : g.state === "connecting" ? "브라우저에서 로그인을 마쳐 주세요" : "연결 전", g.state === "connected",
        googleOn ? [[g.state === "expired" ? "다시 연결" : "다시 로그인", connectGoogle, g.state !== "expired"], ["연결 해제", disconnectGoogle, true]]
                 : g.state === "connecting" ? [["다시 시도", connectGoogle, true]] : [["구글 연결", connectGoogle]]),
    );
    const feeds = st.feeds || [];
    const fr = el("div", "acct-row");
    const fl = el("div", "acct-info");
    const ft = el("div", "acct-name", "주소로 추가한 캘린더"); ft.prepend(el("span", "acct-dot" + (feeds.length ? " on" : "")));
    fl.append(ft, el("div", "acct-sub", feeds.length ? "보기만 돼요 (로그인 필요 없음)" : "구글 공유 링크만 붙여 넣으면 돼요 · 로그인 필요 없음"));
    const fb = el("div", "acct-btns");
    const add = el("button", "btn small " + (googleOn || feeds.length ? "ghost" : "primary"), "주소로 추가"); add.type = "button"; add.onclick = openFeed; fb.append(add);
    fr.append(fl, fb);
    box.append(fr);
    for (const f of feeds) {
      const r = el("div", "acct-row");
      const i = el("div", "acct-info"); i.append(el("div", "acct-name", f.name));
      const b = el("div", "acct-btns");
      const rm = el("button", "btn small ghost", "제거"); rm.type = "button";
      rm.onclick = async () => {
        if (!confirm("'" + f.name + "' 를 목록에서 뺄까요? (구글의 원본 캘린더는 그대로예요)")) return;
        try { await api("/api/google/feeds/" + encodeURIComponent(f.id), { method: "DELETE" }); } catch (x) { toast(x.message); return; }
        await loadCalendars(); await loadEvents(); await refresh();
      };
      b.append(rm); r.append(i, b); box.append(r);
    }
  }

  // ----- 주소로 추가 -----
  function openFeed() { const f = $("#feed-form"); f.reset(); $("#feed-err").textContent = ""; $("#feed-dlg").showModal(); f.url.focus(); }
  $("#feed-x").onclick = $("#feed-cancel").onclick = () => $("#feed-dlg").close();
  $("#feed-form").onsubmit = async (e) => {
    e.preventDefault();
    const go = $("#feed-go"), err = $("#feed-err"); go.disabled = true; go.textContent = "확인하는 중…"; err.textContent = "";
    try {
      const r = await api("/api/google/feeds", { method: "POST", body: JSON.stringify({ url: e.target.url.value }) });
      $("#feed-dlg").close(); toast("'" + r.name + "' 캘린더를 추가했어요");
      await loadCalendars(); await loadEvents(); await refresh();
    } catch (x) { err.textContent = x.message; }
    go.disabled = false; go.textContent = "추가";
  };
  window.openFeed = openFeed;

  async function refresh() {
    if (!await load()) return;
    const list = $("#acct-list"); if (list) rows(list);
    if ($("#welcome-dlg").open) rows($("#welcome-list"));
  }
  window.refreshAccounts = refresh;

  // ----- 네이버 -----
  function openNaver() {
    const f = $("#naver-form"); f.reset(); $("#naver-err").textContent = "";
    if (st && st.naverId) f.id.value = st.naverId;
    $("#naver-dlg").showModal(); (f.id.value ? f.password : f.id).focus();
  }
  $("#naver-x").onclick = $("#naver-cancel").onclick = () => $("#naver-dlg").close();
  $("#naver-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target, go = $("#naver-go"), err = $("#naver-err");
    go.disabled = true; go.textContent = "확인하는 중…"; err.textContent = "";
    try {
      await api("/api/naver/login", { method: "POST", body: JSON.stringify({ id: f.id.value, password: f.password.value }) });
      f.password.value = ""; $("#naver-dlg").close(); toast("네이버가 연결됐어요. 일정을 불러오는 중이에요");
      await refreshStatus(); await refresh();
    } catch (x) { err.textContent = x.message; }
    go.disabled = false; go.textContent = "연결";
  };
  async function disconnectNaver() {
    if (!confirm("이 PC 에서 네이버 연결을 해제할까요?\n(네이버 계정과 일정은 그대로이고, 이 PC 에 저장해 둔 네이버 일정만 지워져요)")) return;
    try { await api("/api/naver/logout", { method: "POST" }); } catch (x) { toast(x.message); return; }
    await refreshStatus(); await loadCalendars(); await loadEvents(); await refresh();
  }

  // ----- 구글 -----
  async function connectGoogle() {
    if (!st) await load();
    if (!st.google.hasClient) { openClient(); return; }
    try { await api("/api/google/connect", { method: "POST" }); } catch (x) { toast(x.message); return; }
    toast("브라우저에서 구글 로그인을 마쳐 주세요", { ms: 6000 });
    refreshStatus(); refresh();
  }
  function openClient() { const f = $("#gclient-form"); f.reset(); $("#gclient-err").textContent = ""; $("#gclient-dlg").showModal(); }
  $("#gclient-x").onclick = $("#gclient-cancel").onclick = () => $("#gclient-dlg").close();
  $("#gclient-form").onsubmit = async (e) => {
    e.preventDefault();
    const file = e.target.file.files[0], err = $("#gclient-err"); err.textContent = "";
    if (!file) return;
    try {
      const text = await file.text();
      await api("/api/google/client", { method: "POST", body: JSON.stringify({ json: text }) });
      $("#gclient-dlg").close();
      await load(); await connectGoogle();
    } catch (x) { err.textContent = x.message; }
  };
  async function disconnectGoogle() {
    if (!confirm("이 PC 에서 구글 로그인을 해제할까요?\n(구글 계정과 일정은 그대로예요)")) return;
    try { await api("/api/google/disconnect", { method: "POST" }); } catch (x) { toast(x.message); return; }
    await refreshStatus(); await loadCalendars(); await loadEvents(); await refresh();
  }
  window.connectGoogle = connectGoogle;

  // ----- AI한테 시키기: 브라우저에 연결된 AI 에게 붙여 넣을 글을 만들어 복사 -----
  function aiPrompt() {
    const s = st || {}, app = location.origin;
    const naverOn = s.naver && s.naver.state !== "no_credentials";
    const g = s.google || {}, googleOn = g.state === "connected";
    const parts = [
      "내 PC 에서 쓰는 '캘린더' 프로그램에 네이버 캘린더와 구글 캘린더를 연결하려고 해. 브라우저에서 아래 순서대로 도와줘.",
      "",
      "[지켜 줄 것]",
      "- 로그인 · 비밀번호 입력 · 2단계 인증 · 구글 '허용' 화면은 내가 직접 할 테니, 그 화면이 나오면 멈추고 나한테 알려 줘. 내 로그인 비밀번호는 묻지도, 대신 입력하지도 마.",
      "- 아래에 적은 일 말고는 하지 마 (설정 바꾸기, 다른 서비스 열기 등 금지). 막히면 추측하지 말고 나한테 물어봐.",
      "- 주소 " + app + " 는 내 PC 에만 있는 캘린더 프로그램 화면이야. 브라우저에서 열 수 있어.",
      "",
    ];
    if (naverOn) parts.push("[네이버] 이미 연결돼 있어. 건너뛰어.", "");
    else parts.push(
      "[네이버] (목표: 네이버 아이디 + 애플리케이션 비밀번호를 프로그램에 넣기)",
      "1. https://nid.naver.com/user2/help/myInfoV2?m=viewSecurity 를 열어. 로그인이 안 돼 있으면 내가 로그인할 때까지 기다려.",
      "2. '기본보안설정' 박스의 '2단계 인증' 오른쪽 '관리'를 눌러. 2단계 인증이 꺼져 있으면 켜야 하는데, 본인 확인은 내가 할 거야.",
      "3. 그 안의 '애플리케이션 비밀번호 관리'에서 이름을 '캘린더'로 하고 비밀번호를 생성해. 비밀번호는 한 번만 보이니까 화면에서 정확히 읽어 둬.",
      "4. " + app + " 를 열고 설정(오른쪽 위 톱니) → 계정 → '네이버 연결'을 눌러, 내 네이버 아이디(@naver.com 앞부분)와 방금 만든 애플리케이션 비밀번호를 넣고 '연결'을 눌러. 아이디를 모르면 나한테 물어봐.",
      "5. '네이버가 연결됐어요'가 나오면 성공이야. 실패 문구가 나오면 그대로 알려 줘.",
      "",
    );
    if (googleOn) parts.push("[구글] 이미 연결돼 있어. 건너뛰어.");
    else if (g.hasClient) parts.push(
      "[구글] (목표: 구글 계정 로그인으로 연결)",
      "1. " + app + " 에서 설정 → 계정 → '구글 연결'을 눌러. 새 탭이나 창에 구글 로그인 화면이 열려.",
      "2. 계정 선택 · 로그인 · '허용'은 내가 직접 할게. 그 화면에서 멈추고 나를 불러 줘.",
      "3. 내가 끝낸 뒤 프로그램의 구글 상태가 '연결됨'이 되었는지 확인해서 알려 줘.");
    else parts.push(
      "[구글] (목표: 내 구글 계정용 연결 파일(JSON)을 만들어 프로그램에 올린 뒤 로그인)",
      "1. https://console.cloud.google.com/projectcreate 에서 새 프로젝트를 만들어 (이름: calendar-dashboard).",
      "2. https://console.cloud.google.com/apis/library/calendar-json.googleapis.com 에서 Google Calendar API 를 '사용'으로 켜.",
      "3. https://console.cloud.google.com/auth/overview 에서 동의 화면(Google 인증 플랫폼)을 설정해. 앱 이름은 '캘린더', 지원 이메일은 내 메일. 사용자 유형이 '외부'면 '테스트 사용자'에 내 구글 메일을 추가해.",
      "4. https://console.cloud.google.com/auth/clients 에서 클라이언트를 만들어. 유형은 '데스크톱 앱'이고, 만든 뒤 JSON 을 내려받아.",
      "5. " + app + " 에서 설정 → 계정 → '구글 연결'을 누르면 파일을 고르는 창이 떠. 내려받은 JSON 을 골라 '저장하고 구글 로그인'을 눌러. 파일 선택을 네가 못 하면 내려받은 파일 위치를 알려 주고 멈춰.",
      "6. 열린 구글 로그인 화면의 로그인 · '허용'은 내가 직접 할게. 끝나면 상태가 '연결됨'인지 확인해 줘.");
    parts.push("", "모두 끝나면 무엇을 했고 어떤 단계가 남았는지 짧게 정리해 줘.");
    return parts.join("\n");
  }
  async function openAi() {
    await load();
    $("#aiask-text").value = aiPrompt(); $("#aiask-err").textContent = ""; $("#aiask-copy").textContent = "복사하기";
    $("#aiask-dlg").showModal();
  }
  $("#aiask-x").onclick = $("#aiask-close").onclick = () => $("#aiask-dlg").close();
  $("#aiask-copy").onclick = async () => {
    const ta = $("#aiask-text"), btn = $("#aiask-copy");
    let ok = false;
    try { await navigator.clipboard.writeText(ta.value); ok = true; } catch {}
    if (!ok) { ta.removeAttribute("readonly"); ta.select(); try { ok = document.execCommand("copy"); } catch {} ta.setAttribute("readonly", ""); }
    if (ok) { btn.textContent = "복사했어요 ✓"; toast("복사했어요. AI 채팅창에 붙여 넣으세요"); }
    else $("#aiask-err").textContent = "자동 복사가 안 됐어요. 위 글을 직접 선택해 Ctrl+C 로 복사해 주세요.";
  };
  $("#aiask-open").onclick = openAi;
  $("#aiask-open-w").onclick = () => { $("#welcome-dlg").close(); openAi(); };

  // ----- 처음 실행: 아무 계정도 연결되지 않았으면 안내 -----
  $("#welcome-close").onclick = () => { localStorage.setItem("welcomed", "1"); $("#welcome-dlg").close(); };
  async function welcome() {
    if (localStorage.getItem("welcomed")) return;
    if (!await load()) return;
    if (st.naver.state !== "no_credentials" || ["connected", "expired", "connecting"].includes(st.google.state)) { localStorage.setItem("welcomed", "1"); return; }
    rows($("#welcome-list")); $("#welcome-dlg").showModal();
  }

  refresh(); setInterval(() => { if (!document.hidden) refresh(); }, 4000);
  setTimeout(welcome, 1200);
})();

// ----- Gemini API 키 (AI 제목 · AI로 일정 추가) -----
(() => {
  const inp = $("#ai-key"), hint = $("#ai-key-hint");
  const show = async () => {
    try {
      const k = await api("/api/ai/key");
      hint.textContent = (k.set ? `저장됨 (${k.hint}). 바꾸려면 새 키를 넣고 Enter, 지우려면 비우고 Enter. ` : "아직 없어요. ")
        + "Google AI Studio(aistudio.google.com/apikey)에서 무료로 만들 수 있어요. 이 PC 에 암호화해 저장해요";
    } catch {}
  };
  inp.onkeydown = async (e) => {
    if (e.key !== "Enter") return;
    try { await api("/api/ai/key", { method: "POST", body: JSON.stringify({ key: inp.value }) }); toast(inp.value.trim() ? "API 키를 저장했어요" : "API 키를 지웠어요"); inp.value = ""; show(); }
    catch (x) { toast(x.message); }
  };
  show();
})();
