'use strict';
// 마크다운 미리보기 변환을 화면(메인 스레드) 밖에서 한다: 문서 전체를 토큰으로 나누고(lexer), 직전 결과와 원문이 다른
// 최상위 블록만 HTML 로 바꿔 돌려준다. 화면은 받은 조각만 정화·후처리해서 바뀐 노드만 고친다 → 입력 중 화면이 멈추지 않는다.
//  요청: { seq, key, base, text, breaks, prime }   base: 화면이 지금 보여 주는 결과의 seq (0 = 처음부터 전부)
//  응답: { seq, key, base, a, b, html[], lines[] }  a·b: 앞·뒤로 그대로인 블록 수 (base=0 이면 a=b=0, html 은 전부)
//         prime 이면 응답 없이 상태만 기억 (화면이 직접 그린 결과를 기준으로 삼게)
importScripts('vendor/marked.js', 'md-fix.js');
const docs = new Map();   // key → { links, hist: Map(seq → 블록 원문[]) } (최근 문서 몇 개, 문서마다 최근 결과 몇 개)
const HIST = 8, DOCS = 16;
self.onmessage = ({ data: q }) => {
  try {
    marked.setOptions({ gfm: true, breaks: q.breaks });
    const toks = mdFixTokens(marked.lexer(mdFixSource(q.text))), links = toks.links || {}, lk = JSON.stringify(links);
    const raws = [], lines = [], tks = []; let line = 0;
    for (const tk of toks) {
      if (tk.type !== 'space') { raws.push(tk.raw); lines.push(line); tks.push(tk); }
      for (let i = tk.raw.indexOf('\n'); i >= 0; i = tk.raw.indexOf('\n', i + 1)) line++;
    }
    let d = docs.get(q.key);
    if (!d || d.links !== lk) { d = { links: lk, hist: new Map() }; }   // 참조 링크 정의가 바뀌면 다른 블록의 링크도 달라진다 → 전부
    docs.delete(q.key); docs.set(q.key, d); while (docs.size > DOCS) docs.delete(docs.keys().next().value);
    const prev = q.base ? d.hist.get(q.base) : null;
    d.hist.set(q.seq, raws); while (d.hist.size > HIST) d.hist.delete(d.hist.keys().next().value);
    if (q.prime) return;
    let a = 0, b = 0;
    if (prev) {
      while (a < prev.length && a < raws.length && prev[a] === raws[a]) a++;
      while (b < prev.length - a && b < raws.length - a && prev[prev.length - 1 - b] === raws[raws.length - 1 - b]) b++;
    }
    const html = [];
    for (let i = a; i < raws.length - b; i++) {
      try { html.push(marked.parser(Object.assign([tks[i]], { links }))); } catch { html.push(null); }   // null → 화면이 원문을 글자로
    }
    self.postMessage({ seq: q.seq, key: q.key, base: prev ? q.base : 0, a, b, html, lines, raws: raws.slice(a, raws.length - b) });
  } catch (e) { self.postMessage({ seq: q.seq, key: q.key, error: String(e && e.message || e) }); }
};
