// 마크다운 실시간 미리보기 (옵시디언 '실시간 미리보기'처럼): 커서가 있는 줄만 기호(## - [ ] > ** 등)를 보여 주고,
// 나머지 줄은 체크박스·제목·인용·목록 점·링크로 그려 둔다. CodeMirror 5(EasyMDE 안의 편집기)에 붙인다.
// 그리고 [[ 를 치면 페이지 제목 검색 목록을 띄워 [[페이지명]] 링크를 넣는다.
const LiveMD = (() => {
  function attach(cm, { onLink, onToggle, imgSrc, onFile } = {}) {
    let marks = [], lineCls = [], raf = 0;
    const widget = (tag, cls, text) => { const e = document.createElement(tag); e.className = cls; if (text != null) e.textContent = text; return e; };
    const hide = (line, a, b) => marks.push(cm.markText({ line, ch: a }, { line, ch: b }, { collapsed: true }));
    const styleRange = (line, a, b, cls) => marks.push(cm.markText({ line, ch: a }, { line, ch: b }, { className: cls }));
    const replace = (line, a, b, el) => marks.push(cm.markText({ line, ch: a }, { line, ch: b }, { replacedWith: el, handleMouseEvents: false }));
    const addCls = (line, cls) => { cm.addLineClass(line, "text", cls); lineCls.push([line, cls]); };

    function inline(i, text) {
      const taken = [];
      const free = (a, b) => !taken.some(([x, y]) => a < y && b > x);
      const use = (a, b) => taken.push([a, b]);
      let m;
      // 이미지: ![[그림.png]] · ![[그림.png|300]] · ![설명](주소)
      const img = /!\[\[([^\]|\n]+)(?:\|(\d+))?\]\]|!\[([^\]\n]*)\]\(([^)\s]+)\)/g;
      while ((m = img.exec(text))) {
        const a = m.index, b = a + m[0].length; if (!free(a, b)) continue;
        const src = m[1] ? m[1].trim() : m[4];
        if (!imgSrc || !/\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(src.split("?")[0]) && !/^https?:/i.test(src)) continue;
        use(a, b);
        const im = widget("img", "lp-img"); im.alt = m[3] || src; im.title = `${src} · 눌러서 고치기`;
        im.src = /^https?:/i.test(src) ? src : imgSrc(src);
        if (m[2]) im.style.width = `${m[2]}px`;
        // 그림을 누르면 그 줄로 커서를 옮겨 글자로 고칠 수 있게
        im.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); cm.focus(); cm.setCursor({ line: i, ch: b }); });
        const mk = cm.markText({ line: i, ch: a }, { line: i, ch: b }, { replacedWith: im, handleMouseEvents: false });
        marks.push(mk);
        im.onload = () => mk.changed();   // 그림 크기가 정해지면 줄 높이 다시 재기
      }
      // [[페이지|별칭]] / [[페이지]]
      const wiki = /\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g;
      while ((m = wiki.exec(text))) {
        const a = m.index, b = a + m[0].length; if (!free(a, b)) continue; use(a, b);
        const target = m[1].trim();
        // [[보고서.hwpx]] 처럼 확장자가 있으면(메모 말고) PC 파일: 기본 프로그램으로 연다
        const isFile = /\.[A-Za-z0-9]{1,8}$/.test(target) && !/\.md$/i.test(target);
        const link = widget("span", isFile ? "lp-file" : "lp-wiki", (m[2] || m[1]).trim());
        link.title = isFile ? `${target} 열기 · Shift+클릭: 폴더에서 보기` : `${target} 열기`;
        link.addEventListener("mousedown", (e) => {
          e.preventDefault(); e.stopPropagation();
          if (isFile) onFile?.({ name: target }, e.shiftKey); else onLink?.(target);
        });
        replace(i, a, b, link);
      }
      // [글자](file:///C:/…) : PC 안의 파일
      const fl = /\[([^\]\n]+)\]\((file:[^)\s]+)\)/g;
      while ((m = fl.exec(text))) {
        const a = m.index, b = a + m[0].length; if (!free(a, b)) continue; use(a, b);
        const path = m[2], link = widget("span", "lp-file", m[1]);
        let shown = path; try { shown = decodeURI(path); } catch {}
        link.title = `${shown.replace(/^file:\/+/i, "")} 열기 · Shift+클릭: 폴더에서 보기`;
        link.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); onFile?.({ path }, e.shiftKey); });
        replace(i, a, b, link);
      }
      // [글자](주소)
      const md = /\[([^\]\n]+)\]\((https?:[^)\s]+)\)/g;
      while ((m = md.exec(text))) {
        const a = m.index, b = a + m[0].length; if (!free(a, b)) continue; use(a, b);
        const link = widget("a", "lp-link", m[1]); link.href = m[2]; link.target = "_blank"; link.rel = "noopener";
        link.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); window.open(m[2], "_blank", "noopener"); });
        replace(i, a, b, link);
      }
      // `코드`
      const code = /`([^`\n]+)`/g;
      while ((m = code.exec(text))) {
        const a = m.index, b = a + m[0].length; if (!free(a, b)) continue; use(a, b);
        hide(i, a, a + 1); hide(i, b - 1, b); styleRange(i, a + 1, b - 1, "lp-code");
      }
      // **굵게** __굵게__ ~~취소~~ ==강조== *기울임* _기울임_
      for (const [re, d, cls] of [[/\*\*([^*\n]+)\*\*/g, 2, "lp-strong"], [/__([^_\n]+)__/g, 2, "lp-strong"], [/~~([^~\n]+)~~/g, 2, "lp-del"],
        [/==([^=\n]+)==/g, 2, "lp-mark"], [/(?<![*\w])\*([^*\n]+)\*(?!\*)/g, 1, "lp-em"], [/(?<![_\w])_([^_\n]+)_(?![_\w])/g, 1, "lp-em"]]) {
        re.lastIndex = 0;
        while ((m = re.exec(text))) {
          const a = m.index, b = a + m[0].length; if (!free(a, b)) continue; use(a, b);
          hide(i, a, a + d); hide(i, b - d, b); styleRange(i, a + d, b - d, cls);
        }
      }
      // #태그
      const tag = /(^|\s)(#[0-9A-Za-z가-힣_\-/]*[A-Za-z가-힣_\-/][0-9A-Za-z가-힣_\-/]*)/g;
      while ((m = tag.exec(text))) {
        const a = m.index + m[1].length, b = a + m[2].length; if (!free(a, b)) continue; use(a, b);
        styleRange(i, a, b, "lp-tag");
      }
    }

    function render() {
      raf = 0;
      cm.operation(() => {
        for (const mk of marks) mk.clear();
        for (const [l, c] of lineCls) cm.removeLineClass(l, "text", c);
        marks = []; lineCls = [];
        const sels = cm.listSelections();
        const active = new Set();
        for (const s of sels) for (let l = Math.min(s.anchor.line, s.head.line); l <= Math.max(s.anchor.line, s.head.line); l++) active.add(l);
        const focused = cm.hasFocus();
        let fence = false;
        for (let i = 0; i < cm.lineCount(); i++) {
          const text = cm.getLine(i);
          if (/^\s*```/.test(text)) { fence = !fence; addCls(i, "lp-fence"); continue; }
          if (fence) { addCls(i, "lp-codeblock"); continue; }
          if (focused && active.has(i)) continue;   // 편집 중인 줄은 기호 그대로
          let m;
          if ((m = text.match(/^(#{1,6})\s+/))) { hide(i, 0, m[0].length); addCls(i, `lp-h lp-h${m[1].length}`); inline(i, text); continue; }
          if ((m = text.match(/^(\s*)[-*+]\s+\[( |x|X)\]\s?/))) {
            const on = m[2].trim() !== "";
            const box = document.createElement("input"); box.type = "checkbox"; box.className = "lp-check"; box.checked = on;
            box.addEventListener("mousedown", (e) => {
              e.preventDefault(); e.stopPropagation();
              const t = cm.getLine(i), idx = t.search(/\[( |x|X)\]/);
              if (idx >= 0) cm.replaceRange(on ? "[ ]" : "[x]", { line: i, ch: idx }, { line: i, ch: idx + 3 }, "+lp-toggle");
              onToggle?.();
            });
            replace(i, m[1].length, m[0].length, box);
            if (on) addCls(i, "lp-done");
            addCls(i, "lp-task");
            inline(i, text);
            continue;
          }
          if ((m = text.match(/^(\s*)([-*+])\s+/))) { replace(i, m[1].length, m[0].length, widget("span", "lp-bullet", "•")); addCls(i, "lp-li"); inline(i, text); continue; }
          if ((m = text.match(/^>\s?/))) { hide(i, 0, m[0].length); addCls(i, "lp-quote"); inline(i, text); continue; }
          if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(text)) { replace(i, 0, text.length, widget("span", "lp-hr")); continue; }
          inline(i, text);
        }
      });
    }
    const schedule = () => { if (!raf) raf = requestAnimationFrame(render); };
    cm.on("cursorActivity", schedule);
    cm.on("change", schedule);
    cm.on("focus", schedule);
    cm.on("blur", schedule);
    cm.on("refresh", schedule);
    schedule();
    return { refresh: schedule };
  }

  // [[ 페이지 링크 넣기: 제목 검색 목록
  function wikiSuggest(cm, getPages, host) {
    const box = document.createElement("div"); box.className = "lp-suggest"; box.hidden = true; box.setAttribute("role", "listbox");
    (host || document.body).append(box);
    let items = [], sel = 0, start = null, open = false;
    const close = () => { box.hidden = true; open = false; start = null; };
    function query() {
      const cur = cm.getCursor(), before = cm.getLine(cur.line).slice(0, cur.ch);
      const m = before.match(/\[\[([^\]\n|]*)$/);
      return m ? { q: m[1], from: { line: cur.line, ch: cur.ch - m[1].length - 2 } } : null;
    }
    function show() {
      const qq = query();
      if (!qq) { close(); return; }
      start = qq.from;
      const q = qq.q.trim().toLowerCase();
      const pages = getPages();
      items = pages
        .map((p) => ({ ...p, score: !q ? 1 : p.title.toLowerCase().startsWith(q) ? 3 : p.title.toLowerCase().includes(q) ? 2 : p.path.toLowerCase().includes(q) ? 1 : 0 }))
        .filter((p) => p.score > 0).sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, "ko")).slice(0, 8);
      box.innerHTML = "";
      if (!items.length) {
        const e = document.createElement("div"); e.className = "lp-suggest-empty"; e.textContent = q ? `'${qq.q}' 제목으로 링크 (새 페이지)` : "제목을 입력하세요"; box.append(e);
      }
      sel = Math.min(sel, Math.max(0, items.length - 1));
      items.forEach((p, i) => {
        const r = document.createElement("div"); r.className = "lp-suggest-item" + (i === sel ? " on" : ""); r.setAttribute("role", "option");
        const t = document.createElement("div"); t.className = "t"; t.textContent = p.title;
        const s = document.createElement("div"); s.className = "s"; s.textContent = p.path;
        r.append(t, s);
        r.addEventListener("mousedown", (e) => { e.preventDefault(); pick(i); });
        box.append(r);
      });
      const tip = document.createElement("div"); tip.className = "lp-suggest-tip"; tip.textContent = "↑↓ 고르기 · Enter 넣기 · Esc 닫기"; box.append(tip);
      const c = cm.cursorCoords(true, "window");
      box.hidden = false; open = true;
      const w = box.offsetWidth, h = box.offsetHeight;
      box.style.left = `${Math.min(c.left, innerWidth - w - 12)}px`;
      box.style.top = `${c.bottom + h + 8 > innerHeight ? c.top - h - 6 : c.bottom + 6}px`;
    }
    function pick(i) {
      const qq = query(); if (!qq) { close(); return; }
      const title = items[i]?.title ?? qq.q.trim();
      if (!title) { close(); return; }
      const cur = cm.getCursor(), after = cm.getLine(cur.line).slice(cur.ch);
      const endCh = after.startsWith("]]") ? cur.ch + 2 : cur.ch;
      cm.replaceRange(`[[${title}]]`, qq.from, { line: cur.line, ch: endCh });
      close(); cm.focus();
    }
    cm.on("inputRead", () => { sel = 0; show(); });
    cm.on("cursorActivity", () => { if (open) show(); });
    cm.on("blur", () => setTimeout(close, 120));
    cm.addKeyMap({
      Up: (c) => { if (!open) return c.constructor.Pass; sel = (sel - 1 + items.length) % Math.max(1, items.length); show(); },
      Down: (c) => { if (!open) return c.constructor.Pass; sel = (sel + 1) % Math.max(1, items.length); show(); },
      Enter: (c) => { if (!open) return c.constructor.Pass; pick(sel); },
      Tab: (c) => { if (!open) return c.constructor.Pass; pick(sel); },
    });
    return { isOpen: () => open, close };
  }

  return { attach, wikiSuggest };
})();
