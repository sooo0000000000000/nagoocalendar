(() => {
  function changes(rows, palette, current) {
    if (!Array.isArray(rows) || rows.length !== 35) throw Error();
    const used = new Set(), diff = [];
    for (const {hex, name} of rows) {
      if (!/^[a-f0-9]{6}$/.test(hex) || typeof name !== "string" || name.length > 10) throw Error();
      // 네이버 웹은 세로 순서로 표시하며 22번 파랑은 앱과 색상 코드가 다르다.
      const number = hex === "506ee2" ? 22 : palette.indexOf("#" + hex) + 1;
      if (!number || used.has(number)) throw Error();
      used.add(number);
      const before = current[number]?.name || "";
      if (before !== name) diff.push({number, before, name});
    }
    return diff.sort((a, b) => a.number - b.number);
  }

  function applyNames(current, selected) {
    const next = {...current};
    for (const {number, name} of selected) {
      next[number] = {...next[number], name, added: !!name};
    }
    return next;
  }

  const button = $("#import-naver"), dialog = $("#naver-preview");
  const list = $("#naver-changes"), apply = $("#naver-apply");
  function enable() { button.hidden = !window.pywebview?.api?.read_naver_categories; }
  addEventListener("pywebviewready", enable);
  enable();
  $("#naver-cancel").onclick = () => dialog.close();
  dialog.onclose = () => {
    list.replaceChildren();
    dialog.querySelector("form").onsubmit = null;
  };
  button.onclick = async () => {
    button.disabled = true;
    try {
      const rows = await window.pywebview.api.read_naver_categories();
      if (rows == null) return;
      const diff = changes(rows, NAVER_PALETTE, catSettings);
      if (!diff.length) return toast("범주 이름이 이미 일치합니다.");
      const selected = () => diff.filter((_, i) => list.children[i].querySelector("input").checked);
      const refresh = () => {
        const count = selected().length;
        apply.disabled = !count;
        apply.textContent = count + "개 적용";
      };
      for (const item of diff) {
        const row = el("label"), box = el("input"), dot = el("i");
        box.type = "checkbox";
        box.checked = !item.before;
        box.onchange = refresh;
        dot.style.backgroundColor = NAVER_PALETTE[item.number - 1];
        row.append(box, dot, el("span", item.name ? "" : "muted",
          (item.before || "이름 없음") + " → " + (item.name || "이름 지우기")));
        list.append(row);
      }
      refresh();
      dialog.querySelector("form").onsubmit = event => {
        event.preventDefault();
        const chosen = selected();
        if (!chosen.length) return;
        catSettings = applyNames(catSettings, chosen);
        store.set("catSettings", catSettings);
        dialog.close();
        renderCategories();
        render();
        toast("범주 이름 " + chosen.length + "개를 적용했습니다.");
      };
      dialog.showModal();
    } catch {
      list.replaceChildren();
      toast("네이버 범주를 확인할 수 없어 이름을 변경하지 않았습니다.");
    } finally {
      button.disabled = false;
    }
  };
})();
