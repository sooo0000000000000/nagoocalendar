// 마크다운 실시간 미리보기 (옵시디언 '실시간 미리보기'처럼): 커서가 있는 줄만 기호(## - [ ] > ** 등)를 보여 주고,
// 나머지 줄은 체크박스·제목·인용·목록 점·링크로 그려 둔다. CodeMirror 5(EasyMDE 안의 편집기)에 붙인다.
// 그리고 [[ 를 치면 페이지 제목 검색 목록을 띄워 [[페이지명]] 링크를 넣는다.
const LiveMD = (() => {
  // 옵시디언 콜아웃 (> [!important] 제목): 종류 → 색 묶음 · 이름 · 아이콘
  const SVG = (d) => `<svg class="co-ic" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const CO_FAM = {
    note: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    abstract: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M9 12h6M9 16h6"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
    todo: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    tip: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.4-.5-2-1-3-1.1-2.1-.2-4 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.2.4-2.3 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    success: '<path d="M20 6 9 17l-5-5"/>',
    question: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>',
    warning: '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3zM12 9v4M12 17h.01"/>',
    failure: '<path d="M18 6 6 18M6 6l12 12"/>',
    danger: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
    bug: '<rect x="8" y="6" width="8" height="14" rx="4"/><path d="M12 20v-9M8 13H4M20 13h-4M9 6.5 7 4M15 6.5 17 4M8 17l-3 2M16 17l3 2"/>',
    example: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    quote: '<path d="M7 7h4v5H6V9a2 2 0 0 1 1-2zM15 7h4v5h-5V9a2 2 0 0 1 1-2zM6 12c0 2.5 1 4 3 5M14 12c0 2.5 1 4 3 5"/>',
  };
  const CO_ALIAS = { summary: "abstract", tldr: "abstract", hint: "tip", important: "tip", check: "success", done: "success",
    help: "question", faq: "question", caution: "warning", attention: "warning", fail: "failure", missing: "failure", error: "danger", cite: "quote" };
  function callout(type) {
    const t = String(type || "note").toLowerCase(), fam = CO_FAM[t] ? t : CO_ALIAS[t] || "note";
    // 제목이 없으면 옵시디언처럼 종류 이름 (Important 처럼 첫 글자만 크게)
    return { fam, type: t, label: t.charAt(0).toUpperCase() + t.slice(1), icon: SVG(CO_FAM[fam]) };
  }
  const CO_HEAD = /^\[!([\w-]+)\]([+-]?)[ \t]*/;
  const QUOTE = /^([ \t]*)((?:>[ \t]?)+)/;
  const IMG_SIZE = /^\d+(x\d+)?$/;

  function attach(cm, { onLink, onToggle, imgSrc, onFile } = {}) {
    // 줄마다 붙인 표시(marks)와 줄 class 를 그 줄(LineHandle)에 묶어 둔다.
    // 아주 긴 메모(수천 줄)에서 글자 하나 칠 때마다 전체를 다시 그리면 수십 초씩 멈추므로, 바뀐 줄만 다시 그린다.
    let byLine = new Map(), cur = null, raf = 0, dirtyAll = true, dirty = new Set(), prevActive = [];
    const marks = { push: (mk) => cur.marks.push(mk) };
    const widget = (tag, cls, text) => { const e = document.createElement(tag); e.className = cls; if (text != null) e.textContent = text; return e; };
    const hide = (line, a, b) => marks.push(cm.markText({ line, ch: a }, { line, ch: b }, { collapsed: true }));
    const styleRange = (line, a, b, cls) => marks.push(cm.markText({ line, ch: a }, { line, ch: b }, { className: cls }));
    const replace = (line, a, b, el) => marks.push(cm.markText({ line, ch: a }, { line, ch: b }, { replacedWith: el, handleMouseEvents: false }));
    const addCls = (line, cls) => { cm.addLineClass(line, "text", cls); cur.cls.push(cls); };
    function clearLine(h) {
      const e = byLine.get(h); if (!e) return;
      for (const mk of e.marks) mk.clear();
      for (const c of e.cls) cm.removeLineClass(h, "text", c);
      byLine.delete(h);
    }
    function begin(i) {
      const h = cm.getLineHandle(i);
      clearLine(h);
      cur = { marks: [], cls: [] }; byLine.set(h, cur);
    }

    function inline(i, text) {
      const taken = [];
      const free = (a, b) => !taken.some(([x, y]) => a < y && b > x);
      const use = (a, b) => taken.push([a, b]);
      let m;
      // 이미지: ![[그림.png]] · ![[그림.png|300]] · ![설명](주소)
      const img = /!\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]|!\[([^\]\n]*)\]\(([^)\s]+)\)/g;
      while ((m = img.exec(text))) {
        const a = m.index, b = a + m[0].length; if (!free(a, b)) continue;
        const src = m[1] ? m[1].trim() : m[4];
        if (!imgSrc || !/\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(src.split("?")[0]) && !/^https?:/i.test(src)) continue;
        use(a, b);
        const im = widget("img", "lp-img"); im.alt = m[3] || src; im.title = `${src} · 눌러서 고치기`;
        im.src = /^https?:/i.test(src) ? src : imgSrc(src);
        if (m[2] && IMG_SIZE.test(m[2].trim())) im.style.width = `${m[2].trim().split("x")[0]}px`;
        // 그림을 누르면 그 줄로 커서를 옮겨 글자로 고칠 수 있게
        im.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); cm.focus(); cm.setCursor({ line: i, ch: b }); });
        const mk = cm.markText({ line: i, ch: a }, { line: i, ch: b }, { replacedWith: im, handleMouseEvents: false });
        marks.push(mk);
        im.onload = () => mk.changed();   // 그림 크기가 정해지면 줄 높이 다시 재기
      }
      // [[페이지|별칭]] / [[페이지]]  (그림이 아닌 첨부 ![[보고서.hwp]] 도 파일 링크로)
      const wiki = /!?\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g;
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

    // ---------- 토글: 더 들여 쓴 내용이 딸린 글머리 줄 (▶ 누르면 접기 · 펼치기) ----------
    // 접힘은 화면에서만 숨기는 것이라 메모 글자는 그대로다. folds: 머리 줄(LineHandle) → 숨긴 범위 표시
    const folds = new Map();
    const BULLET = /^(\s*)[-*+]\s+(?!\s|\[( |x|X)\])/;
    const width = (s) => s.match(/^\s*/)[0].replace(/\t/g, "    ").length;
    // 글머리 줄 i 에 딸린 마지막 줄 (없으면 -1). 인용·콜아웃 안의 목록은 같은 인용 안에서만 본다
    function foldEnd(i) {
      const text = cm.getLine(i), q = text.match(QUOTE), body = q ? text.slice(q[0].length) : text;
      if (!BULLET.test(body)) return -1;
      const base = width(body);
      let end = -1;
      for (let j = i + 1; j < cm.lineCount(); j++) {
        let t = cm.getLine(j);
        if (q) { const m = t.match(QUOTE); if (!m) break; t = t.slice(m[0].length); }
        if (!t.trim()) continue;
        if (width(t) <= base) break;
        end = j;
      }
      return end;
    }
    function unfold(h) {
      const mk = folds.get(h); if (!mk) return;
      folds.delete(h); mk.clear(); dirty.add(h);
    }
    function fold(h) {
      const i = cm.getLineNumber(h), end = i == null ? -1 : foldEnd(i);
      if (end < 0) return;
      folds.get(h)?.clear();
      folds.set(h, cm.markText({ line: i, ch: cm.getLine(i).length }, { line: end, ch: cm.getLine(end).length }, { collapsed: true }));
      dirty.add(h);
    }
    function toggleFold(h) { cm.operation(() => (folds.has(h) ? unfold(h) : fold(h))); schedule(); }
    // 전체: 하나라도 열려 있으면 모두 접고, 모두 접혀 있으면 모두 펼친다
    function toggleAll(want) {
      const all = []; let fence = false;
      for (let i = 0; i < cm.lineCount(); i++) {
        if (/^\s*```/.test(cm.getLine(i))) { fence = !fence; continue; }
        if (!fence && foldEnd(i) >= 0) all.push(cm.getLineHandle(i));
      }
      const close = want ?? all.some((h) => !folds.has(h));
      cm.operation(() => { for (const h of all) if (close !== folds.has(h)) (close ? fold : unfold)(h); });
      schedule();
      return all.length;
    }
    // 숨은 줄이 보이도록 그 줄을 감싼 토글을 연다
    function reveal(line) {
      cm.operation(() => {
        for (const h of [...folds.keys()]) { const i = cm.getLineNumber(h); if (i != null && line > i && line <= foldEnd(i)) unfold(h); }
      });
      schedule();
    }
    // 접힌 줄 끝에서 Delete · Backspace 하면 안 보이는 내용이 통째로 지워지므로, 지우는 대신 펼친다
    const same = (a, b) => a.line === b.line && a.ch === b.ch;
    cm.on("beforeChange", (_, ch) => {
      if (ch.origin !== "+delete") return;
      for (const [h, mk] of folds) {
        const r = mk.find();
        if (r && same(r.from, ch.from) && same(r.to, ch.to)) { ch.cancel(); setTimeout(() => { if (folds.has(h)) toggleFold(h); }); return; }
      }
    });
    // 접힌 묶음을 건드리면 펼친다. 머리 줄 글자만 고치는 것은 그대로 둔다
    function foldsChanged(ch) {
      if ([...ch.text, ...(ch.removed || [])].some((t) => /^\s*```/.test(t))) { for (const h of [...folds.keys()]) unfold(h); return; }   // 코드 블록 경계가 바뀌면 글머리가 코드가 될 수 있다
      for (const [h, mk] of [...folds]) {
        const i = cm.getLineNumber(h), r = mk.find();
        if (i == null || !r) { unfold(h); continue; }
        const headOnly = ch.from.line === i && ch.to.line === i && ch.text.length === 1;
        if (!headOnly && ch.to.line >= i && ch.from.line <= r.to.line) unfold(h);
        else if (foldEnd(i) !== r.to.line) unfold(h);   // 머리 줄이 더는 글머리가 아니거나 들여쓰기가 바뀜
      }
    }
    function toggleMark(h) {
      const open = !folds.has(h), e = widget("span", "lp-bullet lp-toggle" + (open ? " open" : ""), "•");
      e.title = (open ? "접기" : "펼치기") + " · 전체는 Ctrl+Alt+T";
      e.setAttribute("role", "button"); e.setAttribute("aria-expanded", String(open)); e.setAttribute("aria-label", open ? "접기" : "펼치기");
      e.addEventListener("mousedown", (ev) => { ev.preventDefault(); ev.stopPropagation(); if (ev.button === 0) toggleFold(h); });
      return e;
    }
    const bulletAt = (i, indent) => (foldEnd(i) >= 0 ? toggleMark(cm.getLineHandle(i)) : bullet(indent));

    // 글머리 점: 들여쓴 깊이에 따라 ● ○ ■ (탭 = 4칸, 2칸 들여쓰기도 한 단계)
    function bullet(indent) {
      const depth = Math.floor(indent.replace(/\t/g, "    ").length / 2) % 3;
      const e = widget("span", "lp-bullet" + (depth ? " l" + depth : ""), "•");
      e.setAttribute("aria-hidden", "true");
      return e;
    }
    function taskBox(i, on) {
      const box = document.createElement("input"); box.type = "checkbox"; box.className = "lp-check"; box.checked = on;
      box.addEventListener("mousedown", (e) => {
        e.preventDefault(); e.stopPropagation();
        const line = cm.getLineNumber(h) ?? i, t = cm.getLine(line), idx = t.search(/\[( |x|X)\]/);
        if (idx >= 0) cm.replaceRange(on ? "[ ]" : "[x]", { line, ch: idx }, { line, ch: idx + 3 }, "+lp-toggle");
        onToggle?.();
      });
      const h = cm.getLineHandle(i);
      return box;
    }

    function render() {
      raf = 0;
      const full = dirtyAll, want = new Set();
      if (!full) for (const h of dirty) { const n = cm.getLineNumber(h); if (n != null) want.add(n); }
      dirtyAll = false; dirty = new Set();
      cm.operation(() => {
        if (full) { for (const h of [...byLine.keys()]) clearLine(h); byLine = new Map(); }
        const sels = cm.listSelections();
        const active = new Set();
        for (const s of sels) for (let l = Math.min(s.anchor.line, s.head.line); l <= Math.max(s.anchor.line, s.head.line); l++) active.add(l);
        const focused = cm.hasFocus();
        const caret = sels.length === 1 && sels[0].empty() ? sels[0].head : null;
        let fence = false, co = null, inQuote = false;
        for (let i = 0; i < cm.lineCount(); i++) {
          let text = cm.getLine(i);
          // 앞 줄들의 상태(코드 블록·콜아웃)는 늘 끝까지 따라가고, 표시는 다시 그릴 줄에만 붙인다
          if (full || want.has(i)) begin(i); else cur = null;
          if (/^\s*```/.test(text)) { fence = !fence; if (cur) addCls(i, "lp-fence"); inQuote = false; continue; }
          if (fence) { if (cur) addCls(i, "lp-codeblock"); continue; }
          // 인용 · 콜아웃: 이어진 > 줄을 한 덩어리로 칠한다 (편집 중인 줄도 색은 그대로)
          const q = text.match(QUOTE);
          let p = 0, head = null;
          if (q) {
            head = text.slice(q[0].length).match(CO_HEAD);
            if (head) co = callout(head[1]); else if (!inQuote) co = null;
            if (cur) {
              const lvl = Math.min(4, Math.floor(q[1].replace(/\t/g, "    ").length / 4));
              let cls = co ? `lp-co lp-co-${co.fam}${head ? " lp-co-head" : ""}` : "lp-quote";
              if (co && !(i + 1 < cm.lineCount() && QUOTE.test(cm.getLine(i + 1)))) cls += " lp-co-end";
              addCls(i, cls + (lvl ? ` lp-qi${lvl}` : ""));
            }
            p = q[0].length;
          }
          inQuote = !!q;
          if (!cur) continue;
          if (focused && active.has(i)) {   // 편집 중인 줄은 기호 그대로. 목록 점·체크박스만은 커서가 그 뒤에 있으면 그대로 보인다
            const hm = !q && text.match(/^(#{1,6})\s+/);
            if (hm) addCls(i, `lp-h lp-h${hm[1].length}`);   // 제목 줄은 고치는 동안에도 같은 크기 (줄이 들썩이지 않게)
            const lm = !q && caret && caret.line === i && text.match(/^(\s*)[-*+]\s+(\[( |x|X)\]\s?)?/);
            if (lm && caret.ch > lm[0].length) {
              if (lm[2]) replace(i, lm[1].length, lm[0].length, taskBox(i, lm[3].trim() !== ""));
              else replace(i, lm[1].length, lm[0].length, bulletAt(i, lm[1]));
            }
            continue;
          }
          let m;
          if (q) {
            hide(i, 0, p);
            if (head) {
              const a = p, b = p + head[0].length, rest = text.slice(b).trim();
              const w = widget("span", "lp-co-title"); w.innerHTML = co.icon;
              if (!rest) w.append(co.label);
              replace(i, a, b, w);
              if (rest) styleRange(i, b, text.length, "lp-co-title-text");
              p = b;
            }
            text = " ".repeat(p) + text.slice(p);   // 앞 기호는 아래 규칙이 건드리지 않게 (글자 위치는 그대로)
            if (head) { inline(i, text); continue; }
          }
          const body = text.slice(p);
          if ((m = body.match(/^(#{1,6})\s+/))) { hide(i, p, p + m[0].length); addCls(i, `lp-h lp-h${m[1].length}`); inline(i, text); continue; }
          if ((m = body.match(/^(\s*)[-*+]\s+\[( |x|X)\]\s?/))) {
            const on = m[2].trim() !== "";
            replace(i, p + m[1].length, p + m[0].length, taskBox(i, on));
            if (on) addCls(i, "lp-done");
            addCls(i, "lp-task");
            inline(i, text);
            continue;
          }
          if ((m = body.match(/^(\s*)([-*+])\s+/))) { replace(i, p + m[1].length, p + m[0].length, bulletAt(i, m[1])); addCls(i, "lp-li"); inline(i, text); continue; }
          if (!q && /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(text)) { replace(i, 0, text.length, widget("span", "lp-hr")); continue; }
          inline(i, text);
        }
      });
    }
    const schedule = () => { if (!raf) raf = requestAnimationFrame(render); };
    const mark = (n) => { if (n >= 0 && n < cm.lineCount()) dirty.add(cm.getLineHandle(n)); };
    // 커서가 있던 줄과 새로 온 줄만 (기호를 보였다 숨겼다)
    function activeMoved() {
      const now = [];
      for (const s of cm.listSelections()) for (let l = Math.min(s.anchor.line, s.head.line); l <= Math.max(s.anchor.line, s.head.line); l++) now.push(cm.getLineHandle(l));
      for (const h of [...prevActive, ...now]) dirty.add(h);
      prevActive = now;
      schedule();
    }
    cm.on("cursorActivity", activeMoved);
    cm.on("focus", activeMoved);
    cm.on("blur", activeMoved);
    cm.on("change", (_, ch) => {
      if (folds.size) foldsChanged(ch);
      const added = ch.text.length, from = ch.from.line, to = from + added - 1;
      // 코드 블록 경계가 생기거나 없어지면 아래가 모두 바뀐다. 통째로 바뀌면(불러오기) 전부
      if (dirtyAll || added > 200 || [...ch.text, ...(ch.removed || [])].some((t) => /^\s*```/.test(t))) { dirtyAll = true; schedule(); return; }
      let a = Math.max(0, from - 1), b = Math.min(cm.lineCount() - 1, to + 1);
      while (a > 0 && !cm.getLine(a).replace(/^[\s>]+/, "")) a--;   // 빈 줄 위의 글머리도 (딸린 내용이 생기거나 없어지면 점 ↔ ▶)
      // 인용·콜아웃 덩어리는 머리 줄이 색을 정하고 끝 줄이 모양을 정하므로 덩어리 전체를
      while (a > 0 && QUOTE.test(cm.getLine(a))) a--;
      while (b < cm.lineCount() - 1 && QUOTE.test(cm.getLine(b))) b++;
      for (let n = a; n <= b; n++) mark(n);
      schedule();
    });
    schedule();
    return { refresh: () => { dirtyAll = true; schedule(); }, toggleAll: () => toggleAll(), foldAll: () => toggleAll(true), reveal };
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

  return { attach, wikiSuggest, callout, CO_HEAD, QUOTE, IMG_SIZE };
})();
