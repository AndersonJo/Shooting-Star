'use strict';
// 편집기 = CodeMirror 6. 화면에 보이는 줄만 DOM 에 두므로 문서 크기·창 너비와 관계없이 키 하나에 드는 일이 일정하다
// (예전: 문서 전체를 담은 textarea + 그 위에 겹친 색칠·줄번호·찾기 레이어 → 키마다 문서 전체 분량을 다시 배치).
// 앱의 나머지 코드는 편집기를 textarea 처럼 다룬다 (value · selectionStart · setSelectionRange · execCommand('insertText') …):
// cmEditor() 가 돌려주는 어댑터가 그 모양을 CodeMirror 로 옮긴다. 실행 취소 기록은 CodeMirror 의 것을 쓴다.
(function () {
  const { EditorState, EditorSelection, StateField, StateEffect, Prec, EditorView, ViewPlugin, Decoration, keymap, lineNumbers, history, historyKeymap, defaultKeymap } = CM;

  // 색칠 HTML(highlight.js: <span class="tk-…"> 와 &amp; &lt; &gt; 만 씀) → 글자 위치 범위의 표시(mark)
  const MARKS = new Map();
  const mark = (c) => MARKS.get(c) || MARKS.set(c, Decoration.mark({ class: c })).get(c);
  function htmlMarks(html, base, out, lo = -1, hi = Infinity) {
    const re = /<span class="([^"]*)">|<\/span>|&(?:amp|lt|gt|quot|#39);/g, stack = [];
    let pos = base, p = 0, m;
    while ((m = re.exec(html))) {
      pos += m.index - p; p = re.lastIndex;
      if (m[0][0] === '&') pos++;
      else if (m[1] != null) stack.push([pos, m[1]]);
      else { const o = stack.pop(); if (o && pos > o[0] && pos > lo && o[0] < hi) out.push(mark(o[1]).range(Math.max(o[0], lo), Math.min(pos, hi))); }
    }
  }
  // 코드 펜스(```·~~~)는 문서 전체로 판단하므로 줄마다 역할을 기억해 두고, 펜스 글자가 있는 줄이 바뀌었거나 줄 수가 바뀔 때만 다시 센다
  const FENCE_CH = /```|~~~/;
  function fenceTouched(u) {
    if (u.startState.doc.lines !== u.state.doc.lines) return true;
    let hit = false;
    u.changes.iterChangedRanges((fA, tA, fB, tB) => {
      if (hit) return;
      const o = u.startState.doc, n = u.state.doc;
      hit = FENCE_CH.test(o.sliceString(o.lineAt(fA).from, o.lineAt(tA).to)) || FENCE_CH.test(n.sliceString(n.lineAt(fB).from, n.lineAt(tB).to));
    });
    return hit;
  }
  // 보이는 줄만 색칠한다. 마크다운은 줄 단위, 그 밖의 언어는 화면 위쪽 몇백 줄부터 이어서 칠한다 (여러 줄 주석·문자열의 시작을 잡게)
  const ABOVE = 300;
  const hlPlugin = (lang) => ViewPlugin.fromClass(class {
    constructor(view) { this.roles = null; this.deco = this.build(view, null); }
    update(u) { if (u.docChanged || u.viewportChanged) this.deco = this.build(u.view, u); }
    build(view, u) {
      const doc = view.state.doc, out = [];
      if (lang === 'markdown') {
        if (!this.roles || (u && u.docChanged && fenceTouched(u))) this.roles = mdFenceRoles(doc.toJSON());
        for (const { from, to } of view.visibleRanges) {
          for (let pos = from; pos <= to;) { const l = doc.lineAt(pos); htmlMarks(highlightMdLine(l.text, this.roles[l.number - 1]), l.from, out); pos = l.to + 1; }
        }
      } else {
        for (const { from, to } of view.visibleRanges) {
          const a = doc.line(Math.max(1, doc.lineAt(from).number - ABOVE)).from, b = doc.lineAt(to).to;
          htmlMarks(highlight(lang, doc.sliceString(a, b)), a, out, from, to);
        }
      }
      return Decoration.set(out, true);
    }
  }, { decorations: (p) => p.deco });

  // 문서 안 찾기: 모든 일치(+현재 일치)를 칠한다. 편집하면 위치를 따라 옮긴다
  const setFind = StateEffect.define();
  const FM = Decoration.mark({ class: 'cm-fm' }), FMC = Decoration.mark({ class: 'cm-fm cur' });
  const findField = StateField.define({
    create: () => Decoration.none,
    update(d, tr) { d = d.map(tr.changes); for (const e of tr.effects) if (e.is(setFind)) d = e.value; return d; },
    provide: (f) => EditorView.decorations.from(f),
  });

  const theme = EditorView.theme({
    '&': { height: '100%', backgroundColor: 'var(--bg)', color: 'var(--fg)', fontSize: 'calc(13px * var(--cz, 1))' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.55', overflow: 'auto' },
    '.cm-content': { padding: '12px 0', caretColor: 'var(--fg)' },
    '.cm-line': { padding: '0 16px 0 12px' },
    '.cm-gutters': { backgroundColor: 'var(--bg2)', color: 'var(--fg2)', borderRight: '1px solid var(--bd)' },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px 0 10px' },
    '.cm-content ::selection': { backgroundColor: 'var(--sel-a)' },
    '.cm-fm': { backgroundColor: 'var(--mark-bg)', borderRadius: '2px' },
    '.cm-fm.cur': { backgroundColor: 'var(--accent)', color: 'var(--bg)' },
  });

  class CmTa {   // textarea 모양의 어댑터
    constructor(view, handlers) { this.cm = true; this.view = view; this.handlers = handlers; this.tagName = 'TEXTAREA'; this._doc = null; this._str = ''; }
    get value() { const d = this.view.state.doc; if (d !== this._doc) { this._doc = d; this._str = d.toString(); } return this._str; }
    set value(v) { this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: v } }); }
    get selectionStart() { return this.view.state.selection.main.from; }
    get selectionEnd() { return this.view.state.selection.main.to; }
    get selectionDirection() { const r = this.view.state.selection.main; return r.head < r.anchor ? 'backward' : 'forward'; }
    clamp(p) { return Math.max(0, Math.min(p | 0, this.view.state.doc.length)); }
    setSelectionRange(a, b = a, dir) {
      a = this.clamp(a); b = this.clamp(Math.max(a, b));
      this.view.dispatch({ selection: dir === 'backward' ? EditorSelection.single(b, a) : EditorSelection.single(a, b) });
    }
    select() { this.setSelectionRange(0, this.view.state.doc.length); }
    focus() { this.view.focus(); }
    blur() { this.view.contentDOM.blur(); }
    get hasFocus() { return this.view.hasFocus; }
    // 선택 영역을 글자로 바꾼다 (실행 취소 한 번에 되돌릴 수 있다). 커서는 넣은 글자 뒤
    insert(text, a = this.selectionStart, b = this.selectionEnd) {
      this.view.dispatch({ changes: { from: a, to: b, insert: text }, selection: { anchor: a + text.length }, userEvent: 'input', scrollIntoView: true });
    }
    setRangeText(text, s = this.selectionStart, e = this.selectionEnd, mode = 'preserve') {
      const sel = this.view.state.selection.main, n = text.length, d = n - (e - s);
      const map = (p) => (p <= s ? p : p >= e ? p + d : s);
      const range = mode === 'select' ? [s, s + n] : mode === 'start' ? [s, s] : mode === 'end' ? [s + n, s + n] : [map(sel.from), map(sel.to)];
      this.view.dispatch({ changes: { from: s, to: e, insert: text }, selection: EditorSelection.single(range[0], range[1]), userEvent: 'input' });
    }
    exec(cmd, val) {   // document.execCommand 가 편집기에 왔을 때
      if (cmd === 'insertText') { this.insert(String(val ?? '')); return true; }
      if (cmd === 'delete') { if (this.selectionStart !== this.selectionEnd) this.insert(''); return true; }
      if (cmd === 'selectAll') { this.select(); return true; }
      return null;   // copy·cut·paste 는 브라우저 기본 동작
    }
    // 스크롤·크기는 스크롤 영역 기준
    get scroller() { return this.view.scrollDOM; }
    get scrollTop() { return this.view.scrollDOM.scrollTop; } set scrollTop(v) { this.view.scrollDOM.scrollTop = v; }
    get scrollLeft() { return this.view.scrollDOM.scrollLeft; } set scrollLeft(v) { this.view.scrollDOM.scrollLeft = v; }
    get scrollHeight() { return this.view.scrollDOM.scrollHeight; }
    get clientHeight() { return this.view.scrollDOM.clientHeight; }
    get clientWidth() { return this.view.scrollDOM.clientWidth; }
    get offsetWidth() { return this.view.scrollDOM.offsetWidth; }
    get clientTop() { return this.view.scrollDOM.clientTop; }
    get clientLeft() { return this.view.scrollDOM.clientLeft; }
    getBoundingClientRect() { return this.view.scrollDOM.getBoundingClientRect(); }
    get classList() { return this.view.dom.classList; }
    get parentElement() { return this.view.dom.parentElement; }
    get isConnected() { return this.view.dom.isConnected; }
    closest(sel) { return this.view.dom.closest(sel); }
    addEventListener(type, fn, opt) {
      if (this.handlers[type]) this.handlers[type].push(fn);   // 편집기 자신의 처리보다 먼저 (preventDefault 하면 편집기는 처리하지 않는다)
      else (type === 'scroll' || type === 'wheel' ? this.view.scrollDOM : this.view.contentDOM).addEventListener(type, fn, opt);
    }
    dispatchEvent(ev) {   // 예전 코드가 보내던 input·scroll 신호: input 은 편집기가 이미 알리므로 무시, scroll 은 다시 붙인 뒤 크기 재기
      if (ev.type === 'scroll') { this.view.requestMeasure(); this.view.scrollDOM.dispatchEvent(new Event('scroll')); }
      return true;
    }
    // 줄(1부터)·칸 위치가 화면 가운데쯤 오도록 스크롤 (선택은 그대로)
    scrollToLine(line, col = 0) {
      const d = this.view.state.doc, l = d.line(Math.max(1, Math.min(line, d.lines)));
      this.view.dispatch({ effects: EditorView.scrollIntoView(Math.min(l.to, l.from + col), { y: 'center', x: 'nearest' }) });
    }
    scrollToPos(pos) { this.view.dispatch({ effects: EditorView.scrollIntoView(this.clamp(pos), { y: 'center', x: 'nearest' }) }); }
    lineOf(pos) { return this.view.state.doc.lineAt(this.clamp(pos)).number; }
    // 분할 보기 스크롤 맞추기: 화면 맨 위의 줄(0부터, 소수) ↔ 그 줄이 맨 위에 오는 scrollTop
    topLine() {
      const v = this.view, y = v.scrollDOM.getBoundingClientRect().top - v.documentTop, b = v.lineBlockAtHeight(Math.max(0, y));
      return v.state.doc.lineAt(b.from).number - 1 + Math.min(1, Math.max(0, (y - b.top) / Math.max(1, b.height)));
    }
    lineTop(L) {
      const v = this.view, d = v.state.doc, n = Math.max(0, Math.min(Math.floor(L), d.lines - 1)), b = v.lineBlockAt(d.line(n + 1).from);
      return b.top + (L - n) * b.height + v.documentTop - v.scrollDOM.getBoundingClientRect().top + v.scrollDOM.scrollTop;
    }
    // 찾기 표시
    setFind(ms, cur) {
      const len = this.view.state.doc.length, rs = [];
      ms.forEach((m, i) => { if (m.e <= len && m.e > m.s) rs.push((i === cur ? FMC : FM).range(m.s, m.e)); });
      this.view.dispatch({ effects: setFind.of(Decoration.set(rs)) });
    }
    findYs(ms) {   // 일치 위치의 문서 높이 비율 (스크롤바 위 표시용)
      const v = this.view, H = Math.max(1, v.contentHeight);
      return ms.map((m) => v.lineBlockAt(this.clamp(m.s)).top / H);
    }
    destroy() { this.view.destroy(); }
  }

  // doc: 처음 내용 · lang: highlight.js 언어 · wrap: 자동 줄바꿈 · prev: 같은 탭의 이전 편집기(내용이 같으면 실행 취소 기록·선택을 이어받는다)
  // onChange(): 내용이 바뀜 · onSelect(): 커서·선택이 바뀜
  window.cmEditor = function ({ doc, lang, wrap, prev, onChange, onSelect }) {
    const handlers = { keydown: [], paste: [], drop: [], dragover: [] };
    const run = (type) => (e) => { for (const f of handlers[type]) { f(e); if (e.defaultPrevented) return true; } return false; };
    const exts = [
      history(), lineNumbers(), EditorState.tabSize.of(2), theme, findField,
      Prec.highest(EditorView.domEventHandlers({ keydown: run('keydown'), paste: run('paste'), drop: run('drop'), dragover: run('dragover') })),
      keymap.of([...defaultKeymap.filter((k) => k.key !== 'Mod-[' && k.key !== 'Mod-]'), ...historyKeymap]),   // ⌘[ ⌘] 는 앱의 뒤로/앞으로: 같이 두면 이동하면서 그 줄의 들여쓰기까지 바뀌었다 (들여쓰기는 Tab / Shift+Tab)
      EditorView.editorAttributes.of({ class: wrap ? 'editor wrap' : 'editor' }),   // (dom 의 class 를 직접 바꾸면 편집기가 다시 써서 지워진다)
      EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off', translate: 'no' }),
      EditorView.updateListener.of((u) => { if (u.docChanged) onChange?.(u); if (u.selectionSet || u.docChanged) onSelect?.(u); }),
      ...(wrap ? [EditorView.lineWrapping] : []),
      ...(lang ? [hlPlugin(lang)] : []),
    ];
    const old = prev?.view?.state;
    const state = old && old.doc.toString() === doc ? old.update({ effects: StateEffect.reconfigure.of(exts) }).state : EditorState.create({ doc, extensions: exts });
    prev?.destroy();
    const view = new EditorView({ state });
    const ta = new CmTa(view, handlers);
    view.dom.cmTa = ta;
    return ta;
  };
  // 이벤트 대상(편집기 안의 아무 요소) → 어댑터. 진짜 textarea 면 그대로
  window.taOf = (n) => (n?.tagName === 'TEXTAREA' ? n : n?.closest?.('.cm-editor')?.cmTa || null);
  // 기존 코드의 document.execCommand('insertText' | 'delete') 가 편집기에 포커스가 있을 때는 CodeMirror 로 간다
  const native = document.execCommand.bind(document);
  document.execCommand = function (cmd, ui, val) {
    const ta = window.taOf(document.activeElement);
    if (ta?.cm) { const r = ta.exec(cmd, val); if (r !== null) return r; }
    return native(cmd, ui, val);
  };
})();
