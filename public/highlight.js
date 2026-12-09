'use strict';
// 의존성 없는 경량 구문 강조. highlight(lang, text) → HTML 문자열 (클래스 tk-*)
(() => {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const span = (c, t) => `<span class="tk-${c}">${esc(t)}</span>`;
  const words = (s) => '\\b(?:' + s.trim().split(/\s+/).join('|') + ')\\b';

  // rules: [class, regexSource(non-capturing only), optional formatter]. 앞선 규칙이 우선.
  function compile(rules) {
    return { re: new RegExp(rules.map((r) => '(' + r[1] + ')').join('|'), 'gm'), rules };
  }
  function lex(text, { re, rules }) {
    let out = '', last = 0, m; re.lastIndex = 0;
    while ((m = re.exec(text))) {
      if (!m[0]) { re.lastIndex++; continue; }
      const r = rules[m.findIndex((x, i) => i > 0 && x !== undefined) - 1];
      out += esc(text.slice(last, m.index)) + (r[2] ? r[2](m[0]) : span(r[0], m[0]));
      last = m.index + m[0].length;
    }
    return out + esc(text.slice(last));
  }

  const NUM = String.raw`(?<![\w.])[-+]?(?:0[xX][\da-fA-F_]+|\d[\d_]*\.?\d*(?:[eE][-+]?\d+)?)(?![\w.])`;

  // ── JSON / JSONC / JSONL
  const json = compile([
    ['c', String.raw`//[^\n]*|/\*[\s\S]*?\*/`],
    ['k', String.raw`"(?:\\.|[^"\\\n])*"(?=\s*:)`],
    ['s', String.raw`"(?:\\.|[^"\\\n])*"`],
    ['n', String.raw`-?\d+\.?\d*(?:[eE][+-]?\d+)?`],
    ['b', String.raw`\b(?:true|false|null)\b`],
    ['p', String.raw`[\[\]{},:]`],
  ]);

  // ── YAML: 줄 단위 (키 / 값 / 블록 스칼라)
  const yamlVal = compile([
    ['c', String.raw`(?<!\S)#[^\n]*`],
    ['s', String.raw`"(?:\\.|[^"\\\n])*"|'(?:[^'\n]|'')*'`],
    ['a', String.raw`(?<![\w])[&*][\w-]+|![\w!<>:./-]*`],
    ['b', String.raw`(?<![\w.-])(?:true|false|True|False|TRUE|FALSE|yes|no|Yes|No|on|off|null|Null|NULL|~)(?![\w.-])`],
    ['n', NUM],
    ['p', String.raw`[\[\]{},]|(?<=^|\s)[|>][+-]?\d*(?=\s*$)`],
  ]);
  const KEY_LINE = /^(\s*(?:-\s+)*)("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"\[\]{},&*!|>%@`:-][^#]*?|-[^\s#][^#]*?)(\s*:)(?=\s|$)(.*)$/;
  function yaml(text) {
    const lines = text.split('\n'); let block = -1; const out = [];
    for (const line of lines) {
      const indent = line.length - line.trimStart().length;
      if (block >= 0) {
        if (!line.trim() || indent > block) { out.push(span('s', line)); continue; }
        block = -1;
      }
      if (/^(---|\.\.\.)(\s|$)/.test(line)) { out.push(span('p', line.slice(0, 3)) + lex(line.slice(3), yamlVal)); continue; }
      const m = KEY_LINE.exec(line);
      if (m) {
        out.push(esc(m[1]).replace(/-/g, '<span class="tk-p">-</span>') + span('k', m[2]) + span('p', m[3]) + lex(m[4], yamlVal));
        if (/^\s*[|>][+-]?\d*\s*(#.*)?$/.test(m[4])) block = m[1].length;
      } else {
        const li = /^(\s*)-(\s+)(.*)$/.exec(line);
        if (li) {
          out.push(esc(li[1]) + span('p', '-') + esc(li[2]) + lex(li[3], yamlVal));
          if (/^[|>][+-]?\d*\s*$/.test(li[3])) block = li[1].length;
        } else out.push(lex(line, yamlVal));
      }
    }
    return out.join('\n');
  }

  // ── Python
  const PY_KW = words('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case');
  const PY_BI = words('print len range int str float bool list dict set tuple type isinstance issubclass enumerate zip map filter sorted reversed sum min max abs any all open super property staticmethod classmethod getattr setattr hasattr repr id iter next input format round bytes object Exception ValueError TypeError KeyError RuntimeError');
  const python = compile([
    ['c', String.raw`#[^\n]*`],
    ['s', String.raw`[rRbBuUfF]{0,2}(?:"""[\s\S]*?"""|'''[\s\S]*?''')`],
    ['s', String.raw`[rRbBuUfF]{0,2}(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')`],
    ['d', String.raw`(?<=^\s*)@[\w.]+`],
    ['fn', String.raw`\b(?:def|class)\s+[A-Za-z_]\w*`, (t) => { const i = t.search(/\s/); const name = t.trim().split(/\s+/)[1]; return span('kw', t.slice(0, i)) + esc(t.slice(i, t.length - name.length)) + span('fn', name); }],
    ['b', String.raw`\b(?:True|False|None|self|cls)\b`],
    ['kw', PY_KW],
    ['bi', PY_BI],
    ['fc', String.raw`\b[A-Za-z_$][\w$]*(?=\s*\()`],
    ['n', NUM],
  ]);

  // ── JS / TS
  const js = compile([
    ['c', String.raw`//[^\n]*|/\*[\s\S]*?\*/`],
    ['s', String.raw`` + '`(?:\\\\.|[^`\\\\])*`' + String.raw`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'`],
    ['fn', String.raw`\b(?:function|class)\s+[A-Za-z_$][\w$]*`, (t) => { const n = t.trim().split(/\s+/); return span('kw', n[0]) + ' ' + span('fn', n[1]); }],
    ['b', String.raw`\b(?:true|false|null|undefined|this|NaN)\b`],
    ['kw', words('const let var function return if else for while do switch case break continue new delete typeof instanceof in of class extends super import export from default as async await yield try catch finally throw interface type enum implements public private protected readonly static void')],
    ['fc', String.raw`\b[A-Za-z_$][\w$]*(?=\s*\()`],
    ['ty', String.raw`\b[A-Z][a-z]\w*\b`],
    ['n', NUM],
  ]);

  // ── Java
  const java = compile([
    ['c', String.raw`//[^\n]*|/\*[\s\S]*?\*/`],
    ['s', String.raw`"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'`],
    ['d', String.raw`@[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*`],
    ['fn', String.raw`\b(?:class|interface|enum|record)\s+[A-Za-z_$][\w$]*`, (t) => { const n = t.trim().split(/\s+/); return span('kw', n[0]) + ' ' + span('fn', n[1]); }],
    ['b', String.raw`\b(?:true|false|null|this|super)\b`],
    ['kw', words('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp switch synchronized throw throws transient try var void volatile while record sealed permits yield')],
    ['bi', words('String Object Integer Long Double Boolean List Map Set Optional Exception RuntimeException System Override')],
    ['a', String.raw`\b[A-Z][A-Z0-9_]{2,}\b`],
    ['fc', String.raw`\b[A-Za-z_$][\w$]*(?=\s*\()`],
    ['ty', String.raw`\b[A-Z]\w*\b`],
    ['n', NUM],
  ]);

  // ── Shell
  const sh = compile([
    ['c', String.raw`(?<![\w$])#[^\n]*`],
    ['s', String.raw`"(?:\\.|[^"\\])*"|'[^']*'`],
    ['a', String.raw`\$(?:\{[^}\n]*\}|[A-Za-z_]\w*|[0-9@#?$!*-])`],
    ['kw', words('if then else elif fi for while until do done case esac in function select return exit break continue local export readonly source alias unset set shift trap')],
    ['bi', words('echo cd ls cat grep sed awk find mkdir rm cp mv chmod chown curl wget git docker npm node python pip sudo test read printf')],
    ['n', NUM],
  ]);

  // ── SQL
  const sql = compile([
    ['c', String.raw`--[^\n]*|/\*[\s\S]*?\*/`],
    ['s', String.raw`'(?:[^']|'')*'`],
    ['kw', '(?i:' + words('select from where and or not in is null as join left right inner outer full cross on group by order having limit offset insert into values update set delete create alter drop table index view database primary key foreign references unique default constraint distinct union all case when then else end exists between like ilike asc desc returning with begin commit rollback') + ')'],
    ['bi', '(?i:' + words('count sum avg min max coalesce now cast varchar integer int bigint text boolean timestamp date numeric serial jsonb json uuid') + ')'],
    ['n', NUM],
  ]);

  // ── TOML / INI
  const toml = compile([
    ['c', String.raw`(?<![\w"'])[#;][^\n]*`],
    ['p', String.raw`^\s*\[\[?[^\]\n]+\]\]?`],
    ['k', String.raw`^[ \t]*[\w.\-"']+(?=\s*=)`],
    ['s', String.raw`"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'[^'\n]*'`],
    ['b', String.raw`\b(?:true|false)\b`],
    ['n', NUM],
  ]);

  // ── Markdown (편집기용)
  const mdInline = compile([
    ['s', String.raw`` + '`[^`\\n]+`'],
    ['kw', String.raw`\*\*[^*\n]+\*\*|__[^_\n]+__`],
    ['fn', String.raw`!?\[[^\]\n]*\]\([^)\n]*\)`],
    ['a', String.raw`<[^>\n]+>`],
  ]);
  // 마크다운 코드 펜스: 줄마다 역할 0 보통 / 1 여는 줄 / 2 코드 / 3 닫는 줄. 미리보기(md-fix.js + marked)와 같은 규칙:
  //  · 닫는 줄은 같은 문자(` 또는 ~)로 여는 것 이상 길이, 뒤에 다른 글자 없음 (```js 나 ``` 짧은 줄은 닫지 않는다)
  //  · ```x``` 처럼 같은 줄에 ` 가 더 있으면 인라인 코드
  //  · 목록 항목 줄에서 바로 여는 펜스(- ```)는 닫는 줄이 있을 때만 (없으면 그 항목 안에서 끝난다). openOnly 면 닫는 줄이 없어도 연다(입력 중 판단용)
  const FENCE_OPEN = /^(\s*)((?:[-*+]|\d+[.)])[ \t]+)?(`{3,}|~{3,})(.*?)\r?$/, FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
  function mdFenceRoles(lines, openOnly = false) {
    const role = new Uint8Array(lines.length);
    for (let i = 0; i < lines.length; i++) {
      const m = FENCE_OPEN.exec(lines[i]); if (!m) continue;
      const ch = m[3][0], len = m[3].length;
      if (ch === '`' && m[4].includes('`')) continue;
      let j = i + 1;
      for (; j < lines.length; j++) { const c = FENCE_CLOSE.exec(lines[j]); if (c && c[1][0] === ch && c[1].length >= len) break; }
      if (j >= lines.length && m[2] && !openOnly) continue;
      role[i] = 1; for (let k = i + 1; k < j; k++) role[k] = 2;
      if (j < lines.length) role[j] = 3;
      i = j;
    }
    return role;
  }
  function mdLine(line, r) {
    let m;
    if (r === 2) return span('s', line);
    if (r === 3) return span('c', line);
    if (r === 1) { m = FENCE_OPEN.exec(line); return (m[2] ? span('p', m[1] + m[2]) : esc(m[1])) + span('c', line.slice(m[1].length + (m[2] || '').length)); }
    if (/^#{1,6}\s/.test(line)) return span('h', line);
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return span('p', line);
    if ((m = /^(\s*>+\s?)(.*)$/.exec(line))) return span('p', m[1]) + lex(m[2], mdInline);
    if ((m = /^(\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?)(.*)$/.exec(line))) return span('p', m[1]) + lex(m[2], mdInline);
    return lex(line, mdInline);
  }
  // 줄 a..b 만 색칠 (펜스는 문서 전체로 판단) → 줄별 HTML. 큰 문서에서 화면 근처만 칠할 때 쓴다
  function mdLines(lines, a = 0, b = lines.length) { const role = mdFenceRoles(lines), out = []; for (let i = a; i < b; i++) out.push(mdLine(lines[i], role[i])); return out; }
  function markdown(text) { return mdLines(text.split('\n')).join('\n'); }


  // ── C 계열 (C/C++/C#/Go/Kotlin/Rust/Swift/Scala/Dart/PHP …): 언어별 키워드만 다르고 규칙은 같다
  function cLike(kw, extra = []) {
    return compile([
      ['c', String.raw`//[^\n]*|/\*[\s\S]*?\*/`],
      ...extra,
      ['s', String.raw`"""[\s\S]*?"""|r?"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n]){1,8}'` + '|`[^`]*`'],
      ['d', String.raw`(?<![\w"'])[@#]!?\[?[A-Za-z_][\w.]*`],
      ['b', String.raw`\b(?:true|false|null|nil|None|nullptr|NULL|this|self|Self|super|it)\b`],
      ['kw', words(kw)],
      ['a', String.raw`\b[A-Z][A-Z0-9_]{2,}\b`],
      ['fc', String.raw`\b[A-Za-z_$][\w$]*!?(?=\s*[(<]\s*[\w&*"')])`],
      ['ty', String.raw`\b[A-Z]\w*\b`],
      ['n', NUM],
    ]);
  }
  const C_KW = 'auto break case char const continue default do double else enum extern float for goto if inline int long register return short signed sizeof static struct switch typedef union unsigned void volatile while bool';
  const CL = {
    c: cLike(C_KW, [['d', String.raw`^\s*#\s*\w+[^\n]*`]]),
    cpp: cLike(C_KW + ' class namespace template typename public private protected virtual override new delete using try catch throw operator friend constexpr noexcept nullptr auto final explicit mutable', [['d', String.raw`^\s*#\s*\w+[^\n]*`]]),
    cs: cLike('abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch throw try typeof uint ulong unchecked unsafe ushort using var virtual void volatile while async await get set init record yield'),
    go: cLike('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var string int int64 int32 uint byte rune float64 float32 bool error any'),
    kotlin: cLike('abstract annotation as break by catch class companion const constructor continue crossinline data do else enum external final finally for fun get if import in infix init inline inner interface internal is lateinit noinline object open operator out override package private protected public reified return sealed set super suspend tailrec throw try typealias val var vararg when where while'),
    rust: cLike('as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return static struct trait type unsafe use where while i8 i16 i32 i64 u8 u16 u32 u64 usize isize f32 f64 str bool char'),
    swift: cLike('as associatedtype break case catch class continue default defer deinit do else enum extension fallthrough fileprivate for func guard if import in init inout internal is let open operator private protocol public repeat rethrows return static struct subscript switch throw throws try typealias var where while async await some any'),
    scala: cLike('abstract case catch class def do else extends final finally for forSome if implicit import lazy match new object override package private protected return sealed throw trait try type val var while with yield given using enum then'),
    dart: cLike('abstract as assert async await break case catch class const continue default do dynamic else enum export extends extension external factory final finally for get if implements import in is late library mixin new on operator part required rethrow return set static switch sync throw try typedef var void while with yield int double String bool'),
    php: cLike('abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for foreach function global goto if implements include instanceof insteadof interface isset list match namespace new or print private protected public readonly require return static switch throw trait try unset use var while yield', [['a', String.raw`\$\w+`]]),
  };

  // 언어 없는 코드 블록: 흔한 표지로 대강 추측 (모르면 null → 색 없음)
  function guess(t) {
    const h = t.slice(0, 3000);
    if (/^\s*[{[]/.test(h) && /^\s*[{[][\s\S]*[}\]]\s*$/.test(t.slice(0, 20000))) { try { JSON.parse(t); return 'json'; } catch {} }
    if (/^\s*(?:package\s+[\w.]+;|import\s+[\w.]+(?:\.\*)?;)|\bpublic\s+(?:static\s+)?(?:class|void|final)\b|System\.out\./m.test(h)) return 'java';
    if (/^\s*(?:def\s+\w+\s*\(|from\s+[\w.]+\s+import\b|import\s+\w+\s*$|class\s+\w+(?:\([^)]*\))?:\s*$|if\s+__name__)|\bprint\(|\bself\./m.test(h)) return 'python';
    if (/^\s*(?:package\s+\w+\s*$|func\s+\w*\s*\()/m.test(h) && /\bfunc\b/.test(h)) return 'go';
    if (/^\s*(?:fun\s+\w|val\s+\w+\s*[:=])/m.test(h)) return 'kotlin';
    if (/^\s*(?:fn\s+\w+|let\s+mut\s|use\s+\w+::|impl\b)/m.test(h)) return 'rust';
    if (/^\s*#include\s*[<"]/m.test(h)) return /\b(?:std::|class|namespace|template)\b/.test(h) ? 'cpp' : 'c';
    if (/^\s*(?:select|insert|update|delete|create|with|alter)\s/im.test(h) && /\b(?:from|into|table|set|where)\b/i.test(h)) return 'sql';
    if (/^\s*(?:const|let|var|function|import|export)\s|=>|console\.log/m.test(h)) return 'js';
    if (/^\s*(?:\$\s|#!\/|(?:sudo|cd|ls|git|npm|pip|brew|docker|curl|export|echo|kubectl|ssh)\s)/m.test(h)) return 'sh';
    if (/^\s*[\w.-]+:\s+\S/m.test(h) && /^\s*[\w.-]+:\s*$|^\s*-\s+\S/m.test(h) && !/[;{}]\s*$/m.test(h)) return 'yaml';
    return null;
  }

  const LANGS = { java: (t) => lex(t, java), json: (t) => lex(t, json), yaml, python: (t) => lex(t, python), js: (t) => lex(t, js), sh: (t) => lex(t, sh), sql: (t) => lex(t, sql), toml: (t) => lex(t, toml), markdown };
  for (const k in CL) LANGS[k] = (t) => lex(t, CL[k]);
  const EXT = { json: 'json', jsonc: 'json', jsonl: 'json', ndjson: 'json', geojson: 'json', yml: 'yaml', yaml: 'yaml', py: 'python', pyi: 'python', java: 'java',
    js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', tsx: 'js', sh: 'sh', bash: 'sh', zsh: 'sh', sql: 'sql', toml: 'toml', ini: 'toml', cfg: 'toml', conf: 'toml',
    md: 'markdown', markdown: 'markdown', mdx: 'markdown',
    c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', cs: 'cs', go: 'go', kt: 'kotlin', kts: 'kotlin', rs: 'rust', swift: 'swift', scala: 'scala', sc: 'scala', dart: 'dart', php: 'php', gradle: 'kotlin' };
  const ALIAS = { py: 'python', python3: 'python', yml: 'yaml', jsonc: 'json', javascript: 'js', typescript: 'js', ts: 'js', jsx: 'js', tsx: 'js', bash: 'sh', shell: 'sh', zsh: 'sh', console: 'sh', md: 'markdown', ini: 'toml',
    'c++': 'cpp', cxx: 'cpp', h: 'c', hpp: 'cpp', csharp: 'cs', 'c#': 'cs', golang: 'go', kt: 'kotlin', kts: 'kotlin', rs: 'rust', groovy: 'java', gradle: 'kotlin', sh: 'sh', terminal: 'sh', jsonl: 'json', json5: 'json', mjs: 'js', node: 'js' };

  window.langOf = (path) => EXT[(path.match(/\.([^./]+)$/)?.[1] || '').toLowerCase()] || null;
  window.langByName = (name) => { const n = (name || '').toLowerCase(); return LANGS[n] ? n : ALIAS[n] || null; };
  window.highlight = (lang, text) => (LANGS[lang] ? LANGS[lang](text) : esc(text));
  window.guessLang = guess;
  window.highlightMdLines = mdLines;
  window.highlightMdLine = mdLine;
  window.mdFenceRoles = mdFenceRoles;
})();
