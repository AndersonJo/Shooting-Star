// 이름·목록 검색의 매칭 규칙은 모두 여기에 둔다 (화면마다 따로 만들지 않는다). 브라우저는 <script> 로, server.js·queries.js 는 require 로 쓴다.
// 파일·폴더·페이지 이름: matchFile / nameHit. 제목 글: matchText. 그 밖의 목록 거르기: queryWords + hasWords.
'use strict';
const normText = (s) => String(s).normalize('NFC').toLowerCase();
const queryWords = (q) => normText(q).split(/\s+/).filter(Boolean);   // 띄어 쓴 낱말
// 낱말이 순서와 상관없이 모두 texts 어딘가에 있는가. 낱말이 없으면 true
function hasWords(words, ...texts) { const t = texts.map(normText); return words.every((w) => t.some((s) => s.includes(w))); }
// 경로 전체에 글자를 흩뿌린 매칭은 제외. 낱말 순서 일치: 'love me' → 'love haha me' (띄어 쓴 낱말들이 순서대로 들어 있으면)
const rangeOf = (s, n) => Array.from({ length: n }, (_, k) => s + k);
function matchWords(ql, sl, off = 0) { // 띄어 쓴 낱말들이 이 순서로 (사이에 무엇이 있든) 들어 있으면 일치 위치
  const ws = ql.split(/\s+/).filter(Boolean); if (ws.length < 2) return null;
  const pos = []; let p = 0;
  for (const w of ws) { const k = sl.indexOf(w, p); if (k < 0) return null; pos.push(...rangeOf(off + k, w.length)); p = k + w.length; }
  return pos;
}
// md 제목 일치: 낱말 시작에서 이어 맞음(tier 0) > 낱말 중간에서 이어 맞음(1) > 낱말 순서 일치(2) > 순서와 상관없이 낱말이 다 있음(3)
function matchText(q, s) {
  const ql = q.normalize('NFC').toLowerCase().trim(), sl = s.normalize('NFC').toLowerCase(), i = sl.indexOf(ql);
  if (i >= 0) return { tier: i === 0 || /[\s\p{P}\p{S}]/u.test(sl[i - 1]) ? 0 : 1, pos: rangeOf(i, ql.length) };
  const pos = matchWords(ql, sl); if (pos) return { tier: 2, pos };
  const any = matchAnyOrder(ql, s, sl, 0); return any && { tier: 3, pos: any.pos };
}
const isSep = (c) => c === '_' || c === '-' || c === ' ' || c === '.';
const isUp = (c) => c >= 'A' && c <= 'Z', isLowNum = (c) => (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
// 낱말이 시작하는 자리인가: 맨 앞 · 구분자(_ - . 공백) 뒤 · 대문자 시작(UserService 의 S, HTTPServer 의 S)
const wordAt = (b, k) => k === 0 || isSep(b[k - 1]) || (isUp(b[k]) && (isLowNum(b[k - 1]) || (isUp(b[k - 1]) && k + 1 < b.length && b[k + 1] >= 'a' && b[k + 1] <= 'z')));
// 구분자 차이를 무시한 일치: 'user_service' · 'user service' → UserService, 'user-service' → user_service (낱말 시작에서만)
function matchCompact(ql, bl, b) {
  const cq = ql.replace(/[\s_-]+/g, ''); if (cq.length < 3 || cq === ql) return null;
  for (let i = 0; i < bl.length; i++) {
    if (bl[i] !== cq[0] || !wordAt(b, i)) continue;
    const pos = []; let k = i;
    while (k < bl.length && pos.length < cq.length) { if (bl[k] === cq[pos.length]) pos.push(k++); else if (isSep(bl[k]) && bl[k] !== '.') k++; else break; }
    if (pos.length === cq.length) return pos;
  }
  return null;
}
// 띄어 쓴 낱말들을 순서와 상관없이 (겹치지 않게, 긴 낱말부터, 낱말 시작 자리 우선). 이름에 없는 낱말은 폴더에서 찾되 하나는 이름에 있어야 한다
function matchAnyOrder(ql, f, fl, b0) {
  const ws = ql.split(/\s+/).filter(Boolean).sort((x, y) => y.length - x.length); if (ws.length < 2) return null;
  const used = new Set(); let inName = 0, starts = true;
  const put = (w, from, to) => {
    let any = -1;
    for (let k = fl.indexOf(w, from); k >= 0 && k + w.length <= to; k = fl.indexOf(w, k + 1)) {
      if (rangeOf(k, w.length).some((x) => used.has(x))) continue;
      if (k === from || fl[k - 1] === '/' || wordAt(f, k)) { any = -1; rangeOf(k, w.length).forEach((x) => used.add(x)); return true; }
      if (any < 0) any = k;
    }
    if (any < 0) return false;
    starts = false; rangeOf(any, w.length).forEach((x) => used.add(x)); return true;
  };
  for (const w of ws) { if (put(w, b0, fl.length)) inName++; else if (!put(w, 0, b0)) return null; }
  if (!inName) return null;
  return { tier: inName < ws.length ? 14 : starts ? 12 : 13, pos: [...used] };
}
const NAME_TIERS = new Set([0, 1, 2, 3, 4, 11, 12, 13]);   // 이름 안에서 끝난 일치
function matchFile(q, f) {
  const ql = q.toLowerCase(), fl = f.toLowerCase(), b0 = f.lastIndexOf('/') + 1, bl = fl.slice(b0);
  const range = rangeOf;
  if (!ql.includes('/')) {
    const i = bl.indexOf(ql);
    if (i === 0) return { tier: bl.length === ql.length || bl.lastIndexOf('.') === ql.length ? 11 : 0, pos: range(b0, ql.length) };   // 11: 이름(확장자는 빼도 됨)이 똑같음
    const b = f.slice(b0);
    if (i > 0) { // 여러 번 나오면 낱말 시작에 맞은 곳을 고른다
      for (let k = i; k > 0; k = bl.indexOf(ql, k + 1)) if (wordAt(b, k)) return { tier: 1, pos: range(b0 + k, ql.length) };
      return { tier: 2, pos: range(b0 + i, ql.length) };
    }
    const cp = matchCompact(ql, bl, b); if (cp) return { tier: 12, pos: cp.map((k) => k + b0) };
    if (ql.length >= 2) { // 단어 시작 글자 약어 매칭: uc → user_content, UC → UserContent (글자를 흩뿌려 맞추지 않음)
      const pos = []; let p = 0;
      for (const ch of ql) {
        let k = p;
        while (k < b.length && !(bl[k] === ch && ((pos.length && k === pos.at(-1) - b0 + 1) || wordAt(b, k)))) k++;
        if (k >= b.length) { pos.length = 0; break; }
        pos.push(b0 + k); p = k + 1;
      }
      if (pos.length === ql.length) return { tier: 3, pos };
    }
    const any = matchAnyOrder(ql, f, fl, b0); if (any?.tier === 12) return any;
    const wp = matchWords(ql, bl, b0); if (wp) return { tier: 4, pos: wp };
    if (any) return any;
  }
  if (/[^/]\/[^/]/.test(ql)) { // 폴더 경계에서 시작해 파일 이름까지 이어진 경로: 'b/c.java' → a/b/c.java (끝까지 같으면 7, 이름 앞부분까지면 8)
    const j = ('/' + fl).lastIndexOf('/' + ql);
    if (j >= 0 && j + ql.length > b0) return { tier: j + ql.length === fl.length ? 7 : 8, pos: range(j, ql.length) };
  }
  const k = fl.indexOf(ql);
  if (k >= 0) return { tier: 5, pos: range(k, ql.length) };
  const sp = matchSegs(ql, fl, b0); if (sp) return sp;
  const wp = matchWords(ql, fl); return wp && { tier: 6, pos: wp };
}
// 중간 폴더를 건너뛴 경로: 'a/c.java' → a/b/c.java. 마지막 조각은 이름에, 앞 조각들은 그 위 폴더들에 순서대로 (모두 앞부분 일치면 9, 아니면 10)
function matchSegs(ql, fl, b0) {
  const qs = ql.split('/').filter(Boolean), last = qs.at(-1);
  if (qs.length < 2 || !fl.includes(last, b0)) return null;
  const segs = []; let off = 0;
  for (const s of fl.split('/')) { segs.push([s, off]); off += s.length + 1; }
  const tryAll = (at) => { // 뒤에서부터 가까운 폴더에 맞춘다
    const pos = []; let i = segs.length - 1;
    for (let n = qs.length - 1; n >= 0; n--, i--) {
      let k = -1;
      for (; i >= 0; i--) { k = at(segs[i][0], qs[n]); if (k >= 0 || n === qs.length - 1) break; }
      if (k < 0) return null;
      pos.push(...rangeOf(segs[i][1] + k, qs[n].length));
    }
    return pos;
  };
  let pos = tryAll((s, w) => (s.startsWith(w) ? 0 : -1)); if (pos) return { tier: 9, pos };
  pos = tryAll((s, w) => s.indexOf(w)); return pos && { tier: 10, pos };
}
// 이름을 찾는 검색(트리·위키 트리): 이름에서 맞은 것 + 띄어 쓴 낱말이 폴더와 이름에 나뉜 것('api sdp' → api/x/a_sdp.md). 그 밖의 경로 일치는 제외.
// pos 는 NFC 로 맞춘 path 안의 위치
function nameHit(q, path) {
  const m = matchFile(q.normalize('NFC').trim(), path.normalize('NFC'));
  return m && (NAME_TIERS.has(m.tier) || m.tier === 14) ? m : null;
}
if (typeof module !== 'undefined') module.exports = { normText, queryWords, hasWords, matchText, matchFile, nameHit };
