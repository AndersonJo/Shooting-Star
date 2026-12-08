'use strict';
// 마크다운 미리보기 보정 (화면·워커가 같이 쓴다). 쓴 사람의 뜻대로 코드 블록이 보이게, 표준(CommonMark)이 엄격한 두 가지를 너그럽게:
//  1) 목록 항목 줄에서 바로 연 코드 블록(- ``` …)의 내용·닫는 줄을 항목만큼 들여 쓰지 않아도 그 항목의 코드로 본다.
//     표준대로면 들여 쓰지 않은 줄은 목록 밖으로 나가 코드 블록은 비고, 닫는 ``` 가 새 코드 블록을 열어 문서 아래쪽 전체를 삼켰다.
//     → 닫는 줄이 있을 때만, 미리보기용 원문에 들여쓰기만 보충한다 (줄 수는 그대로 → 줄 번호·스크롤 동기화 유지, 파일은 그대로)
//  2) ``` 뒤의 글자가 언어 이름일 수 없으면(``` { 처럼) 숨기지 않고 코드의 첫 줄로 보인다. ```{r} 같은 형식은 언어로 둔다.
// 펜스 판단 규칙은 편집기 색칠(highlight.js 의 mdFenceRoles)과 같다.
(function (g) {
  const OPEN = /^(\s*)((?:[-*+]|\d+[.)])[ \t]+)?(`{3,}|~{3,})(.*?)\r?$/, CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
  const indent = (s) => /^[ \t]*/.exec(s)[0].length;
  function closeOf(L, i, ch, len) { for (let j = i + 1; j < L.length; j++) { const c = CLOSE.exec(L[j]); if (c && c[1][0] === ch && c[1].length >= len) return j; } return -1; }
  // → { text: 보정한 원문, pads: 줄마다 앞에 더한 공백 수 (바뀐 것이 없으면 null) }
  function fixSource(text) {
    if (!/```|~~~/.test(text)) return { text, pads: null };
    const L = text.split('\n'); let pads = null;
    for (let i = 0; i < L.length; i++) {
      const m = OPEN.exec(L[i]); if (!m) continue;
      const ch = m[3][0], len = m[3].length;
      if (ch === '`' && m[4].includes('`')) continue;   // ```x``` 는 인라인 코드
      const j = closeOf(L, i, ch, len);
      if (j < 0) { if (m[2]) continue; break; }          // 닫히지 않은 목록 펜스는 표준대로 / 닫히지 않은 펜스는 문서 끝까지 코드
      if (m[2]) {
        const col = m[1].length + m[2].length;
        let under = indent(L[j]) < col;
        for (let k = i + 1; k < j && !under; k++) if (L[k].trim() && indent(L[k]) < col) under = true;
        if (under) {
          pads ||= new Array(L.length).fill(0);
          const pad = ' '.repeat(col);
          for (let k = i + 1; k < j; k++) if (L[k].trim()) { L[k] = pad + L[k]; pads[k] = col; }
          const t = L[j].trimStart(); pads[j] = col - (L[j].length - t.length); L[j] = pad + t;   // 닫는 줄은 정확히 col 칸 (음수 = 공백을 뺐다)
        }
      }
      i = j;   // 코드 안의 줄은 펜스로 보지 않는다
    }
    return pads ? { text: L.join('\n'), pads } : { text, pads: null };
  }
  g.mdFixSource = (text) => fixSource(text).text;
  const LANGISH = /^([\w#+.-]|\{[^}]*\})/;
  g.mdFixTokens = function fix(tokens) {
    for (const tk of tokens || []) {
      if (tk.type === 'code' && tk.codeBlockStyle !== 'indented') {
        const info = (/^[ \t]*(?:`{3,}|~{3,})([^\n]*)/.exec(tk.raw) || [])[1]?.trim() || '';
        if (info && !LANGISH.test(info)) { tk.text = info + (tk.text ? '\n' + tk.text : ''); tk.lang = ''; }
        else if (/^\{/.test(info)) tk.lang = /^\{\s*\.?([\w#+-]*)/.exec(info)[1];   // ```{r} / ```{.python} → r / python
      }
      if (tk.tokens) fix(tk.tokens);
      if (tk.items) fix(tk.items);
    }
    return tokens;
  };
  // 보정한 원문으로 토큰을 만든다. withSrc 이면 src: 토큰마다 '파일의 원래 글자'(보정 전) — 스마트 편집처럼 원문을 다시 이어 붙이는 곳용
  g.mdLex = function (text, withSrc = false) {   // withSrc: 토큰마다 원래 글자(src)가 필요할 때 (스마트 편집)
    const { text: fixed, pads } = fixSource(text), toks = g.mdFixTokens(marked.lexer(fixed));
    if (!pads || !withSrc) { for (const tk of toks) tk.src = tk.raw; return toks; }
    // 보정은 줄 앞 공백만 바꾸므로, 보정한 글의 위치 → 원래 글의 위치로 되돌릴 수 있다 (줄 시작 위치 + 줄 안 위치 - 더한 공백)
    const fs = [0], os = [0];
    for (let i = fixed.indexOf('\n'); i >= 0; i = fixed.indexOf('\n', i + 1)) fs.push(i + 1);
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) os.push(i + 1);
    let k = 0;
    const back = (p) => { while (k + 1 < fs.length && fs[k + 1] <= p) k++; const off = p - fs[k]; return os[k] + Math.max(0, off - Math.max(0, pads[k])) + (pads[k] < 0 && off > 0 ? -pads[k] : 0); };
    let pos = 0, from = 0, all = '';
    for (const tk of toks) { pos += tk.raw.length; const to = back(pos); tk.src = text.slice(from, to); all += tk.src; from = to; }
    if (all === text) return toks;
    const plain = g.mdFixTokens(marked.lexer(text)); for (const tk of plain) tk.src = tk.raw; return plain;   // 맞지 않으면 보정 없이 (원문을 망가뜨리지 않게)
  };
})(typeof self !== 'undefined' ? self : window);
