'use strict';
// 코드 이동(⌘/Ctrl+B)에 쓰는 이름 판별. 서버(찾은 줄 분류)와 화면(열린 파일 안의 지역 변수)이 같이 쓴다.
// 언어 서버 없이 줄의 모양과 들여쓰기만 본다: 상시 떠 있는 프로세스가 없고, 빌드 안 되는 코드에서도 바로 된다. 대신 타입 추론은 하지 않는다.
(function (G) {
  const S = (s) => new Set(s.split(' '));
  // exts: 정의를 찾을 확장자 · refs: 쓰인 곳을 더 찾아볼 확장자
  const FAM = {
    java: { exts: 'java kt kts scala sc groovy gradle', refs: 'xml jsp' },   // xml: MyBatis mapper·Spring 설정
    py: { exts: 'py pyi', refs: '' },
    js: { exts: 'js mjs cjs jsx ts tsx mts cts vue svelte', refs: 'html' },
    go: { exts: 'go', refs: '' }, rs: { exts: 'rs', refs: '' },
    c: { exts: 'c h cc cpp cxx hpp hh m mm', refs: '' }, cs: { exts: 'cs', refs: 'xaml cshtml' },
    swift: { exts: 'swift', refs: '' }, dart: { exts: 'dart', refs: '' },
    rb: { exts: 'rb', refs: 'erb' }, php: { exts: 'php', refs: '' }, sh: { exts: 'sh bash zsh', refs: '' }, sql: { exts: 'sql', refs: '' },
  };
  const BY_EXT = {};
  for (const k in FAM) for (const e of FAM[k].exts.split(' ')) BY_EXT[e] = k;
  const famOf = (p) => BY_EXT[(/\.([^./]+)$/.exec(p)?.[1] || '').toLowerCase()] || null;
  const extsOf = (fam) => (FAM[fam].exts + ' ' + FAM[fam].refs).trim().split(' ');

  // 이름이 될 수 없는 낱말 (여러 언어를 합친 것 중 어느 언어에서도 이름으로 잘 안 쓰는 것만)
  const KW0 = S('if else for while return break continue import class try true false null');
  const KW1 = {
    py: S('elif except finally raise from def lambda async await yield and or not in is as with pass None True False global nonlocal del assert self cls'),
    js: S('do switch case new delete typeof instanceof in of catch finally throw from extends super this const let var function async await yield undefined void default export'),
    go: S('func var const type struct interface switch case default go defer range select chan map package nil'), rs: S('fn let mut pub impl trait struct enum use mod match loop in as self Self where move ref const static'),
    rb: S('def end elsif unless module nil self do then yield begin rescue ensure and or not in'), sh: S('then elif fi do done case esac in function local export'), sql: S('select from where and or not in join on group by order insert into values update set delete create table view as limit having'),
  };
  const KWJ = S('do switch case new instanceof in catch finally throw throws from extends implements super this void public private protected static final abstract interface enum package using namespace struct func let var val fun override default nil self const guard sizeof typedef when object');
  const isKeyword = (fam, n) => KW0.has(n) || (KW1[fam] || KWJ).has(n);
  // 이 낱말 뒤의 이름은 '타입 이름' 꼴의 선언이 아니다: `return foo(` · `new Foo(`
  const NOT_TYPE = S('return throw new else await yield case assert do in instanceof typeof delete goto import package is as and or not when default using extends implements throws raise from with if while until unless sizeof co_return co_await where select');
  const MODIFIER = S('public private protected internal static final abstract synchronized native default override virtual inline explicit sealed readonly async partial extern');
  const isTyped = (f) => f === 'java' || f === 'cs' || f === 'c' || f === 'dart';
  const HASH = S('py sh rb');

  // 괄호 여는 자리 i 의 짝 (없으면 -1). 문자열 안의 괄호는 건너뛴다
  function closeOf(s, i) {
    let d = 0, q = '';
    for (; i < s.length; i++) {
      const c = s[i];
      if (q) { if (c === '\\') i++; else if (c === q) q = ''; continue; }
      if (c === '"' || c === "'" || c === '`') q = c;
      else if (c === '(' || c === '[' || c === '{') d++;
      else if ((c === ')' || c === ']' || c === '}') && --d === 0) return i;
    }
    return -1;
  }
  function openParens(s) { let n = 0; for (const c of s) { if (c === '(') n++; else if (c === ')' && n) n--; } return n; }

  const TYPE_KW = {
    java: /(?:^|[^\w.$])(?:class|interface|enum|record|trait|object|typealias)\s+$/, py: /^\s*(?:class|type)\s+$/, js: /(?:^|[^\w.$'"`])(?:class|interface|enum|namespace)\s+$/,
    go: /^\s*type\s+$/, rs: /(?:^|[^\w.])(?:struct|enum|trait|type|union|mod)\s+$/, c: /(?:^|[^\w.])(?:class|struct|enum|union|namespace)\s+(?:class\s+)?$/, cs: /(?:^|[^\w.])(?:class|interface|enum|struct|record|delegate)\s+(?:struct\s+|class\s+)?$/,
    swift: /(?:^|[^\w.])(?:class|struct|enum|protocol|typealias|actor)\s+$/, dart: /(?:^|[^\w.])(?:class|enum|mixin|typedef|extension)\s+$/, rb: /^\s*(?:class|module)\s+(?:\w+::)*$/, php: /(?:^|[^\w.$])(?:class|interface|trait|enum)\s+$/,
  };
  const FN_KW = {
    java: /(?:^|\s)(?:fun\s+(?:<[^>]*>\s*)?(?:[\w<>?,]+\.)?|def\s+)$/, py: /^\s*(?:async\s+)?def\s+$/, js: /(?:^|[^\w.$])function\s*\*?\s*$/, go: /^func\s+(?:\([^)]*\)\s*)?$/, rs: /(?:^|\s)fn\s+$/,
    swift: /(?:^|\s)func\s+$/, rb: /^\s*def\s+(?:self\.)?$/, php: /(?:^|\s)function\s+&?$/, sh: /^\s*function\s+$/,
  };
  const VAR_KW = {
    java: /(?:^|[\s(])(?:val|var)\s+$/, js: /(?:^|[^\w.$])(?:const|let|var)\s+(?:[^;()[\]{}]*,\s*)?$/, go: /(?:^|\s)(?:var|const)\s+$/, rs: /(?:^|[\s(])(?:let|const|static)\s+(?:mut\s+)?$/,
    swift: /(?:^|[\s(])(?:let|var|case)\s+$/, dart: /(?:^|[\s(])(?:var|final|const)\s+$/, php: /(?:^|\s)const\s+$/,
  };
  const MODS = String.raw`(?:(?:static|async|get|set|public|private|protected|readonly|override|abstract|declare|export|default)\s+)*[*#]?`;
  const JS_HEAD = new RegExp('^\\s*' + MODS + '$');
  const FN_VAL = /^\s*[:=]\s*(?:async\s*)?(?:function\b|(?:\([^)]*\)|[\w$]+)\s*(?::[^=]+)?=>)/;
  const ANNOT = /@[\w.]+(?:\((?:[^()]|\([^()]*\))*\))?\s*/g;   // Java·Kotlin annotation
  const SQL_DEF = /\bcreate\s+(?:or\s+replace\s+)?(?:(?:temp|temporary|unlogged|materialized|unique|external|global|local)\s+)*(?:table|view|function|procedure|index|type|trigger|sequence)\s+(?:if\s+not\s+exists\s+)?(?:["`\w]+\.)*["`]?$/i;
  const IMPORT = {
    java: /^\s*(?:import|package)\s/, py: /^\s*(?:from\s+\S+\s+import|import)\s/, js: /^\s*(?:import\b(?!\s*\()|export\s+(?:\*|\{[^}]*\}\s*from))/, go: /^\s*import\s/, rs: /^\s*(?:pub\s+)?use\s/, c: /^\s*#\s*(?:include|import)/,
    cs: /^\s*using\s+[\w.=\s]+;/, swift: /^\s*import\s/, dart: /^\s*(?:import|export|part)\s/, rb: /^\s*require/, php: /^\s*(?:use\s|require|include)/, sh: /^\s*(?:source|\.)\s/,
  };

  const isMember = (fam, b) => (fam === 'py' || fam === 'go' ? /(?<!\.\.)\.\s*$/ : /(?:(?<!\.\.)\.|->|::)\s*$/).test(b);   // `a.이름` (JS 의 ...이름 은 아니다)
  // 줄에서 col 자리에 있는 이름이 무엇인지. k: type·fn·var·prop·ctor·param(정의) | import·comment·call·''(쓰인 곳), weak: 다른 정의가 없을 때만 쓰는 것(선언만 있는 것·객체 key)
  function classify(fam, line, col, name) {
    const b = line.slice(0, col), a = line.slice(col + name.length), R = (k, def = false, weak = false) => ({ k, def, weak });
    const lead = b.trimStart();
    if (HASH.has(fam) ? /(?:^|\s)#/.test(b) : fam === 'sql' ? b.includes('--') : /(?:^|\s)\/\//.test(b) || /^(?:\/?\*|<!--)/.test(lead) || b.lastIndexOf('/*') > b.lastIndexOf('*/')) return R('comment');
    if (IMPORT[fam]?.test(line)) return R('import');
    const call = /^\s*(?:<[^<>()]*>\s*)?\(/.test(a), member = isMember(fam, b);
    if (TYPE_KW[fam]?.test(b) && !(fam === 'c' && !/^\s*(?:[:{]|final\b|$)/.test(a))) return R('type', true);
    if (fam === 'js' && /(?:^|\s)type\s+$/.test(b) && /^\s*[<=]/.test(a)) return R('type', true);
    if (fam === 'go' && /^\s*$/.test(b) && /^\s+(?:struct|interface)\b/.test(a)) return R('type', true);
    if (FN_KW[fam]?.test(b)) return R('fn', true);
    if (fam === 'sql') return SQL_DEF.test(b) ? R('type', true) : R(call ? 'call' : '');
    if (fam === 'sh') return /^\s*$/.test(b) && /^\s*\(\)/.test(a) ? R('fn', true) : /^\s*(?:(?:export|local|readonly|declare|typeset)\s+(?:-\w+\s+)?)?$/.test(b) && /^\+?=/.test(a) ? R('var', true) : R('');
    if (fam === 'c' && /^\s*#\s*define\s+$/.test(b)) return R('var', true);
    if (fam === 'js' && /(?:^|[^\w.$])(?:const|let|var)\s*[{[][^=]*$/.test(b) && /^[^=]*[}\]]\s*=/.test(a) && !/^\s*:/.test(a)) return /=\s*(?:await\s+import|require)\s*\(/.test(a) ? R('import') : R('var', true);
    if (VAR_KW[fam]?.test(b)) return /^\s*=\s*require\s*\(/.test(a) ? R('import') : R(fam === 'js' && FN_VAL.test(a) ? 'fn' : 'var', true);

    if (fam === 'py') {
      const set = /^\s*(?::[^=]+)?=(?!=)/.test(a), o = a.slice(a.indexOf('=')).search(/[([{]/), kwarg = b.length && !/^\s*(?::|\s=)/.test(a) || /,\s*(?:#.*)?$/.test(a) && (o < 0 || closeOf(a, a.indexOf('=') + o) >= 0);   // 여러 줄 호출의 `이름=값,` 은 대입이 아니다
      if (/^\s*$/.test(b) && (set ? !kwarg : /^\s*:\s*[\w"'[]/.test(a) && !/,\s*$/.test(a))) return R('var', true);
      if (/^\s*(?:self|cls)\.$/.test(b) && set) return R('var', true);
      if (/^\s*[(\[]?(?:\*?\w+\s*,\s*)*[(\[]?\*?$/.test(b) && /^(?:\s*,\s*[(\[]?\*?\w+|\s*,\s*(?=[)\]=])|[)\]])*\s*=(?!=)/.test(a) && (!/^\s/.test(line) || /^[^=]*\s=/.test(a)) && /,/.test(b + a.split('=')[0])) return R('var', true);
      if (/\bfor\s+(?!.*\bin\b)[\w\s,(]*$/.test(b) && /^[\w\s,)]*\bin\b/.test(a) || /\bas\s+$/.test(b) || /^\s*:=/.test(a)) return R('var', true);
      if (/^\s*(?:async\s+)?def\s+\w+\s*\(/.test(b) && closeOf(b, b.indexOf('(')) < 0 && openParens(b) === 1 && /[(,*]\s*$/.test(b)) return R('param', true);
      if (/\blambda\s+[^:]*$/.test(b) && /(?:lambda|,)\s*\*{0,2}$/.test(b)) return R('param', true);
      return R(call ? 'call' : '');
    }
    if (fam === 'rb') return /^\s*$/.test(b) && /^\s*=(?![=~>])/.test(a) || /^\s*attr_\w+\s.*:$/.test(b) || /\|[^|]*$/.test(b) && /^[^|]*\|/.test(a) && /(?:do|\{)\s*\|[^|]*$/.test(b) ? R('var', true) : R(call ? 'call' : '');
    if (fam === 'php' && b.endsWith('$')) return /^\s*=(?!=)/.test(a) && /^\s*(?:(?:public|private|protected|static|var|readonly|\??\w+)\s+)*\$$/.test(b) ? R('var', true) : R('');
    if (fam === 'go') {
      if (/^(?:\s*,\s*\w+)*\s*:=/.test(a) && /(?:^|[\s,{])$/.test(b)) return R('var', true);
      if (/^\s+$/.test(b) && /^\s+(?:[*\[\]\w.]+|map\[.*|func\(.*|chan .*)(?:\s+`.*)?\s*(?:\/\/.*)?$/.test(a)) return R('prop', true);   // struct field
      if (/^\s+$/.test(b) && call && !/[;{]\s*$/.test(a) && /\)\s*(?:\(.*\)|[*\[\]\w.]+)\s*$/.test(a)) return R('fn', true, true);    // interface method
    }
    if (fam === 'rs' && /^\s*(?:pub(?:\([^)]*\))?\s+)?$/.test(b) && /^\s*:\s*[^:]/.test(a)) return R('prop', true, !/\bpub\b/.test(b));

    if (fam === 'js') {
      if (JS_HEAD.test(b)) {
        if (call) {   // 메서드: 괄호가 닫힌 바로 뒤가 { (또는 TS 의 `: 타입`)
          const o = a.indexOf('('), c = closeOf(a, o), r = c < 0 ? '' : a.slice(c + 1);
          if (c > 0 && /^\s*(?::[^=;]+)?\{/.test(r)) return R('fn', true);
          if (c > 0 && /^\s*:\s*[^=]+;?\s*$/.test(r)) return R('fn', true, true);
        }
        if (FN_VAL.test(a)) return R('fn', true);
        if (/^\s*=(?![=>])/.test(a) && /\S/.test(b)) return R('var', true);   // class field (static x = 1)
        if (/^[?!]?\s*:\s*\S/.test(a) && /^\s/.test(b)) return R('prop', true, true);
      }
      if (/[{,]\s*$/.test(b) && /^\s*:/.test(a)) return R('prop', true, !FN_VAL.test(a));
      if (/^\s*(?:[\w$]+\.)+$/.test(b) && /^\s*=(?![=>])/.test(a)) return FN_VAL.test(a) ? R('fn', true) : /(?:^|\.)(?:this|exports|window|globalThis|self|prototype)\.$/.test(b.trim()) ? R('var', true) : R('');
    }
    if (isTyped(fam) || fam === 'php') {
      const h = b.replace(ANNOT, ''), last = /([\w$]+)[\s*&]*$/.exec(h)?.[1] || '', cap = /^[A-Z]/.test(name);
      const typed = /(?:[\w$\]*&?]|[^\s=\-]>)[\s*&]*$/.test(h) && /[\s*&]$/.test(h) && !NOT_TYPE.has(last) && !(MODIFIER.has(last) && /\w\s*$/.test(h)) && !(/[*&]\s*$/.test(h) && !/^\s*(?:[\w:]+\s+)*[\w:<>]+\s*[*&]+\s*$/.test(h) && !/[(,]\s*(?:const\s+)?[\w:<>]+\s*[*&]+\s*$/.test(h));
      const headOk = /^[\w$<>\[\],.?&*:~\s]+$/.test(h) && !NOT_TYPE.has(/^\s*([\w$]+)/.exec(h)?.[1]);
      if (call && !member && typed && headOk) {
        const c = closeOf(a, a.indexOf('(')), r = c < 0 ? '' : a.slice(c + 1);
        return R('fn', true, fam === 'c' && /^\s*(?:const\s*)?;/.test(r));   // C 는 선언(.h)보다 본문
      }
      if (fam === 'c' && call && /^[\w:<>*&\s~]+::~?$/.test(b) && !/^\s*(?:return|throw)\b/.test(b) && /^\S/.test(b) && !/;\s*$/.test(a)) return R('fn', true);
      if (call && cap && !/^[A-Z][A-Z0-9_]+$/.test(name) && /^\s*(?:(?:public|protected|private|internal)\s+)?$/.test(h) && /^\s*\([^;]*$/.test(a) && /[{,(]\s*$|\bthrows\b|\)\s*$/.test(a) && fam !== 'c') return R('ctor', true, true);
      if (!member && typed && /^\s*(?:=(?![=>])|;|:(?!:)|,|\)|\[|\s*$)/.test(a) && !(fam === 'cs' && last === 'var' && !/=/.test(a))) {
        if (!openParens(h)) return R('var', true);
        if (/\b(?:for|foreach|try|catch|using)\s*\(/.test(h)) return R('var', true);
        if (/\brecord\s+\w+/.test(h)) return R('prop', true);   // record 의 구성 요소 = 필드
        return R('param', true);
      }
      if (/\binstanceof\s+(?:final\s+)?[\w.<>?]+\s+$/.test(h)) return R('var', true);
      if (fam === 'cs' && typed && headOk && /^\s*(?:\{|=>|$)/.test(a)) return R('var', true);
      if (/^\s*$/.test(h) && /^[A-Z][A-Z0-9_]*$/.test(name) && /^\s*(?:\(.*\)?\s*)?(?:=\s*[^;]+)?(?:[,;{]\s*)?(?:\/[/*].*)?$/.test(a) && !/\);\s*$/.test(a) || /^\s*$/.test(h) && /^[A-Z][A-Z0-9_]+$/.test(name) && /^\s*\(.*\);\s*$/.test(a) && fam === 'java') return R('var', true);   // enum 상수
      if (fam === 'java' && /(?:^|[(,\s])$/.test(b) && /^\s*:\s*[A-Z(]/.test(a) && openParens(b)) return R(/\bclass\s+\w+/.test(b) ? 'prop' : 'param', true);   // Kotlin
    }
    return R(call ? 'call' : '');
  }

  // 줄 안에서 이름이 있는 자리들
  const ID = /[\w$\u00aa-\uffff]/;
  function occurs(line, name) {
    const out = [];
    for (let i = line.indexOf(name); i >= 0; i = line.indexOf(name, i + name.length)) {
      const p = line[i - 1], n = line[i + name.length];
      if (!(p && ID.test(p) && !(p === '$' && !name.startsWith('$'))) && !(n && ID.test(n))) out.push(i);
    }
    return out;
  }
  // pos 자리(또는 바로 앞)의 이름 → { name, col }
  function wordAt(fam, line, col) {
    let s = col, e = col;
    while (s > 0 && ID.test(line[s - 1])) s--;
    while (e < line.length && ID.test(line[e])) e++;
    let name = line.slice(s, e);
    if (fam !== 'js' && fam !== 'java' && name[0] === '$') { s++; name = name.slice(1); }   // php·sh 의 $이름
    return name && !/^\d/.test(name) && !/^\$*$/.test(name) ? { name, col: s } : null;
  }

  const indent = (l) => { let n = 0; for (const c of l) { if (c === ' ') n++; else if (c === '\t') n += 4; else break; } return n; };
  const CTRL = /(?:^|[^\w$.])(?:if|while|switch|for|foreach|elif|else|with|return|until|unless|synchronized|when|match)\s*$/;
  // row(0부터)를 감싸는 줄들을 안쪽부터: { row: 머리글 첫 줄, end: 마지막 줄, text }. `)` 나 `{` 만 있는 줄이면 위로 올라가 진짜 머리글을 찾는다
  function* around(lines, row) {
    let min = indent(lines[row] || '');
    for (let r = row - 1; r >= 0 && min > 0; r--) {
      const l = lines[r]; if (!l.trim()) continue;
      const n = indent(l); if (n >= min) continue;
      min = n; let s = r; const end = r;
      for (let g = 0; g < 60 && s > 0; g++) {
        const tr = lines[s].trim();
        if (tr !== '{' && !/^\)/.test(tr)) break;
        do s--; while (s > 0 && (!lines[s].trim() || indent(lines[s]) > n));
      }
      yield { row: s, end, text: lines[s], ind: n };
      r = s;
    }
  }
  // 머리글(괄호가 닫힐 때까지 이어 붙인 것)에서 매개변수 name 의 자리
  function paramAt(fam, lines, row, name) {
    let text = lines[row] || '', to = row;
    while (openParens(text) && to < lines.length - 1 && to - row < 40) text += '\n' + lines[++to];
    if (/^\s*\{/.test(lines[to + 1] || '')) text += '\n' + lines[to + 1];   // 여는 { 를 다음 줄에 쓰는 코드 (C#·C)
    const at = (i) => { const p = text.slice(0, i).split('\n'); return { row: row + p.length - 1, col: p[p.length - 1].length }; };
    for (const i of occurs(text, name)) {
      const b = text.slice(0, i), a = text.slice(i + name.length);
      if ((fam === 'js' ? /^\s*=>/ : isTyped(fam) ? /^\s*(?:->|=>)/ : /^\b$/).test(a) && !/\.\s*$/.test(b)) return at(i);
      let d = 0, o = i - 1; for (; o >= 0; o--) { if (text[o] === ')') d++; else if (text[o] === '(' && d-- === 0) break; }
      if (o < 0) continue;
      const pre = text.slice(0, o), c = closeOf(text, o), post = c < 0 ? '' : text.slice(c + 1);
      if (CTRL.test(pre)) continue;
      const fnHead = fam === 'py' ? /^\s*(?:async\s+)?def\s+\w+\s*(?:\[[^\]]*\]\s*)?$/.test(pre) : /(?:^|\s)(?:func|fn|fun|function|def)\b[^(]*$/.test(pre) || /^func\s*\([^)]*\)\s*\w+\s*$/.test(pre) || (fam === 'go' && /^func\s*$/.test(pre)) || /^\s*(?:=>|->|\{|throws\b|const\b|noexcept|async\b)/.test(post) || (fam === 'js' && /^\s*:[^;]*(?:\{|=>)\s*$/.test(post.split('\n')[0]));
      if (!fnHead) continue;
      const typed = /[\w$>\]*&?]\s+[*&.]*$/.test(b) && !NOT_TYPE.has(/([\w$]+)\s+[*&.]*$/.exec(b)?.[1]);
      if (!(/[(,{[]\s*(?:\.\.\.|\*{0,2}|&)?$/.test(b) || (typed && fam !== 'js' && fam !== 'py') || (fam === 'php' && b.endsWith('$')))) continue;
      if (/^\s*[.(]/.test(a) || (isTyped(fam) && !typed && !/^\s*(?::|,|\)\s*(?:->|=>))/.test(a))) continue;
      return at(i);
    }
    return null;
  }
  function isParamAt(fam, lines, row, col, name) {
    for (const r of [row, ...[...around(lines, row)].map((h) => h.row)]) { const p = paramAt(fam, lines, r, name); if (p) return p.row === row && p.col === col; }
    return false;
  }
  const isFnHead = (fam, l) => {
    if (/(?:=>|\bfunction\b.*|->)\s*\{?\s*$/.test(l) || /^\s*(?:pub(?:\([^)]*\))?\s+|async\s+|static\s+|export\s+|default\s+|private\s+|public\s+|override\s+|suspend\s+|internal\s+)*(?:def|func|fn|fun|function)\b/.test(l)) return true;
    const m = /([\w$]+)\s*(?:<[^<>()]*>\s*)?\(/.exec(l); if (!m || isKeyword(fam, m[1])) return false;
    const c = classify(fam, l, m.index, m[1]); return c.def && (c.k === 'fn' || c.k === 'ctor');
  };
  // 정의가 들어 있는 type 과, 함수 안의 것인지
  function ownerOf(fam, lines, row) {
    let inFn = false;
    for (const h of around(lines, row)) {
      const t = /(?:^|[^\w.$])(?:class|interface|enum|record|struct|trait|object|protocol|impl(?:<[^>]*>)?(?:\s+[\w:<>]+\s+for)?|module|extension|actor|namespace)\s+([\w$]+)/.exec(h.text.replace(/\benum class\b|\benum struct\b/, 'enum'));
      if (t && !/^\s*(?:\/\/|\*|#)/.test(h.text)) return { owner: t[1], inFn };
      if (isFnHead(fam, h.text)) inFn = true;
    }
    const g = fam === 'go' && /^func\s*\(\s*\w*\s*\*?([\w]+)/.exec(lines[row]) || fam === 'c' && /([\w]+)::~?\w+\s*\(/.exec(lines[row]);
    return { owner: g ? g[1] : '', inFn };
  }

  // 열린 파일 안에서 이 이름이 가리키는 가장 가까운 선언 (지역 변수·매개변수·위쪽의 필드/함수). 없거나 import 한 이름이면 null
  function localDef(fam, lines, row, col, name) {
    const line = lines[row], a = line.slice(col + name.length), call = /^\s*\(/.test(a);
    const pick = (r, wantVar) => {
      let best = null;
      for (const c of occurs(lines[r], name)) {
        if (r === row && c === col) continue;
        const k = classify(fam, lines[r], c, name);
        if (k.k === 'import') return { imp: true };
        if (!k.def || k.weak || k.k === 'ctor' || /(?:self|this|cls)\.$/.test(lines[r].slice(0, c))) continue;
        if (k.k === 'param' && r !== row) continue;   // 감싸는 함수의 매개변수는 paramAt 이 본다 (옆 함수의 것은 아니다)
        if (wantVar && k.k !== 'var' && k.k !== 'param') continue;
        if (r === row && c > col && fam !== 'py') continue;
        if (isTyped(fam) && call !== (k.k === 'fn') && k.k !== 'type') continue;   // Java 는 메서드와 변수의 이름 공간이 따로다
        best = { row: r, col: c, k: k.k };
      }
      return best;
    };
    let hit = pick(row, true) || (!(isTyped(fam) && call) && paramAt(fam, lines, row, name));
    if (hit && hit.row === row && hit.col === col) hit = null;
    if (hit) return hit.imp ? null : hit;
    if (fam === 'py') for (let r = row + 1; r <= row + 6 && r < lines.length && indent(lines[r]) >= indent(line) && lines[r].trim(); r++) { if (!/\bfor\b/.test(lines[r]) || /^\s*(?:async\s+)?for\b.*:\s*$/.test(lines[r])) continue; hit = pick(r, true); if (hit && !hit.imp) return hit; }   // 여러 줄 comprehension: `for x in` 이 아래에 있다
    const heads = new Map(); for (const h of around(lines, row)) heads.set(h.end, h);
    let min = indent(line);
    for (let r = row - 1; r >= 0; r--) {
      if (!lines[r].trim()) continue;
      const h = heads.get(r), n = indent(lines[r]);
      if (n > min && !h) continue;
      hit = pick(r, false); if (hit) return hit.imp ? null : hit;
      if (!h) continue;
      min = h.ind;
      if (!(isTyped(fam) && call)) { hit = paramAt(fam, lines, h.row, name); if (hit && !(hit.row === row && hit.col === col)) return { ...hit, k: 'param' }; }
      if (h.row !== r) { hit = pick(h.row, false); if (hit) return hit.imp ? null : hit; }
      if ((fam === 'py' || fam === 'js' || fam === 'php' || fam === 'rb') && isFnHead(fam, h.text)) {   // 안쪽 블록에서 처음 대입한 변수도 함수 전체에서 보인다
        for (let i = h.row + 1; i < row; i++) { hit = pick(i, true); if (hit && !hit.imp && hit.k === 'var' && (fam !== 'js' || /\bvar\s/.test(lines[i]))) return hit; }
      }
      r = h.row;
    }
    return null;
  }
  // 지역 이름이면 그 이름이 보이는 줄 범위 [처음, 끝], 아니면 null
  function scopeOf(fam, lines, row, k) {
    let head = null;
    if (k === 'param') { let r = row; const l = lines[row]; if (!isFnHead(fam, l) && !/[{(:>]\s*$/.test(l) || /^\s*[\w$*.,\s:=<>"'|[\]?]+,?\s*$/.test(l)) { for (const h of around(lines, row)) { r = h.row; break; } } head = { row: r, ind: indent(lines[r]) }; }
    else for (const h of around(lines, row)) if (isFnHead(fam, h.text)) { head = h; break; } else if (/(?:^|\s)(?:class|interface|enum|record|struct|trait|object)\s+[\w$]+/.test(h.text)) return null;
    if (!head) return null;
    let e = head.row + 1;
    for (; e < lines.length; e++) { const l = lines[e]; if (!l.trim()) continue; if (indent(l) <= head.ind && !/^\s*(?:[)\]{}])/.test(l)) break; if (indent(l) <= head.ind && /^\s*\}/.test(l)) { e++; break; } }
    return [head.row, e - 1];
  }

  const api = { famOf, extsOf, classify, occurs, wordAt, localDef, isParamAt, isMember, ownerOf, scopeOf, isKeyword };
  if (typeof module === 'object' && module.exports) module.exports = api; else G.SYM = api;
})(typeof window === 'undefined' ? globalThis : window);
