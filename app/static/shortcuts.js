// 단축키 안내 (Ctrl+/). 카드 편집 창 안에서는 원래대로 마크다운 도움말.
// app.js 의 $, el, api 를 쓴다.
(() => {
  const dlg = document.createElement("dialog");
  dlg.className = "sc-dlg"; dlg.id = "sc-dlg"; dlg.setAttribute("aria-label", "단축키 안내");
  document.body.append(dlg);
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });

  const K = (s) => s.split(" / ").map((alt) => alt.split("+").map((k) => `<kbd>${k}</kbd>`).join("<span class=\"p\">+</span>")).join("<span class=\"o\">또는</span>");
  async function render() {
    let hk = null;
    try { hk = await api("/api/app/hotkey"); } catch {}
    const app = hk?.available ? [
      [hk.open?.enabled ? hk.open.keys : "", "큰 창 열기 · 맨 앞이면 트레이로 숨기기 (다른 프로그램을 쓰는 중에도)"],
      [hk.mini?.enabled ? hk.mini.keys : "", "미니 창 열기 · 맨 앞이면 트레이로 숨기기"],
      [hk.quick?.enabled ? hk.quick.keys : "", "할 일 빠른 추가: 정해 둔 폴더에 새 카드 (다른 프로그램을 쓰는 중에도)"],
    ].filter((x) => x[0]) : [];
    const groups = [
      ["어디서든", [
        ["Ctrl+K", "통합 검색: 일정과 할 일 메모를 한 번에 찾기 (↑↓ 고르기 · Enter 열기)"],
        ["₩", "캘린더 ↔ 할 일 화면 바꾸기 (엔터 위의 ₩ · \\ 글쇠, 입력 칸 밖에서)"],
        ["Ctrl+/", "이 안내 열기 · 닫기"],
        ["Ctrl+휠 / Ctrl+＋ / Ctrl+－", "화면 크기 키우기 · 줄이기 (Ctrl+0 원래대로)"],
        ...app,
      ]],
      ["캘린더", [
        ["← / →", "이전 달 · 다음 달"],
        ["T", "오늘로"],
        ["N", "선택한 날짜에 새 일정 (미니 창에서도 ← → T N 이 같아요)"],
        ["끌기", "일정을 다른 날짜로 옮기기"],
        ["Ctrl+끌기", "일정을 그 날짜로 복사"],
        ["Ctrl+S / Ctrl+Enter", "일정 창에서 저장"],
        ["Esc", "창 닫기"],
      ]],
      ["할 일", [
        ["/", "카드 검색 칸으로"],
        ["N", "새 카드"],
        ["]", "속성값을 골라 새 카드 (뒤이어 숫자로 고르기)"],
        ["Ctrl+Z", "방금 한 일 되돌리기 (옮기기 · 지우기 · 고치기)"],
        ["Alt+1~9", "연결한 폴더 바꾸기"],
        ["Ctrl+Alt+T", "글머리 토글(▶) 모두 접기 · 펼치기 (메모 보기와 카드 편집 창에서)"],
        ["Ctrl+\\", "왼쪽 사이드바 보이기 · 숨기기"],
      ]],
      ["카드 편집 창", [
        ["Tab", "제목에서 바로 내용으로"],
        ["Ctrl+Enter / Esc", "닫기 (닫으면 저장)"],
        ["[[", "다른 메모 링크 넣기 (제목 찾기)"],
        ["Ctrl+V", "복사한 이미지 붙여넣기 (끌어 놓기도 돼요)"],
        ["Ctrl+/", "마크다운 도움말 (편집 창 안에서)"],
        ["Shift+클릭", "파일 링크를 탐색기에서 보기"],
      ]],
    ];
    dlg.innerHTML = "";
    const head = el("div", "sc-head");
    head.append(el("h2", null, "단축키"));
    const x = el("button", "icon-btn"); x.type = "button"; x.innerHTML = svg("i-x"); x.setAttribute("aria-label", "닫기"); x.onclick = () => dlg.close();
    head.append(x);
    const body = el("div", "sc-body");
    for (const [title, rows] of groups) {
      const sec = el("section", "sc-sec");
      sec.append(el("h3", null, title));
      for (const [keys, what] of rows) {
        const r = el("div", "sc-row");
        const k = el("span", "sc-keys"); k.innerHTML = K(keys);
        r.append(k, el("span", "sc-what", what));
        sec.append(r);
      }
      body.append(sec);
    }
    dlg.append(head, body, el("p", "sc-foot", "프로그램 단축키(창 열기 · 빠른 추가)는 설정 → 프로그램에서 바꿀 수 있어요"));
  }
  async function toggle() {
    if (dlg.open) { dlg.close(); return; }
    for (const d of document.querySelectorAll("dialog[open]")) if (d !== dlg) return;   // 다른 창이 떠 있으면 그대로
    await render();
    dlg.showModal();
  }
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || !(e.key === "/" || e.code === "Slash")) return;
    if (e.target.closest?.("#kb-dlg")) return;   // 카드 편집 창: 마크다운 도움말
    e.preventDefault(); e.stopPropagation();
    toggle();
  }, true);
  window.openShortcuts = toggle;
})();
