'use strict';
const $ = (s, r = document) => r.querySelector(s);
const EMPTY = document.getElementById('empty');
// 검색/경로 입력창에서 macOS 의 자동 수정 말풍선(예: 'Odi ×')이 방향키를 가로채지 않도록 자동 수정·맞춤법·자동 대문자를 끈다
const plainInput = (e) => { e.setAttribute('autocorrect', 'off'); e.setAttribute('autocapitalize', 'off'); e.setAttribute('autocomplete', 'off'); e.spellcheck = false; return e; };
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  if (tag === 'input' && (!e.type || e.type === 'text' || e.type === 'search')) plainInput(e);
  for (const k of kids) e.append(k);
  return e;
};
document.querySelectorAll('input:not([type]), input[type=text]').forEach(plainInput);   // index.html 의 정적 입력창
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('ss.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ss.' + k, JSON.stringify(v)); } catch {} },
};

const ROOT_Q = new URLSearchParams(location.search).get('root');
async function api(method, route, { pass, ...params } = {}, body, signal) {
  let rootDir = ROOT_Q;
  const pw = pass ?? (isEnc(params.path) ? tabOf(params.path)?.pass : null);   // 암호는 탭별로 들고 다닌다 (문서마다 암호가 달라도 다른 암호로 덮어쓰지 않도록)
  if (typeof params.path === 'string' && params.path.startsWith('@memo/')) { // 메모는 ~/.shooting-star/memos 를 루트로 접근
    rootDir = state.memoDir; params = { ...params, path: params.path.slice(6) };
    if (body && typeof body.to === 'string') body = { ...body, to: body.to.replace(/^@memo\//, '') };
  }
  if (typeof params.path === 'string' && isExt(params.path)) { // 워크스페이스 밖 파일(⌘O)은 / 를 루트로 접근
    rootDir = '/'; params = { ...params, path: params.path.slice(5) };
    if (body && typeof body.to === 'string') body = { ...body, to: body.to.replace(/^@ext\//, '') };
  }
  const qs = new URLSearchParams(Object.entries(params).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x]) : [[k, v]]))).toString();   // 배열 값은 같은 이름으로 여러 번
  const res = await fetch(`/api/${route}${qs ? '?' + qs : ''}`, {
    method,
    headers: { 'X-SS': '1', ...(rootDir ? { 'X-SS-Root': encodeURIComponent(rootDir) } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(pw ? { 'X-SS-Pass': encodeURIComponent(pw) } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
  return data;
}

// 경로 종류: '@memo/x' = 메모 폴더, '@ext/Users/a/b.md' = 워크스페이스 밖의 파일(절대경로), '@gal/Users/a' = 이미지 갤러리, 그 외 = 워크스페이스 기준 상대경로
function isExt(p) { return typeof p === 'string' && p.startsWith('@ext/'); }
function isGal(p) { return typeof p === 'string' && p.startsWith('@gal/'); }   // '@gal/abs/dir' = 폴더 이미지 갤러리 탭
function isDrop(p) { return typeof p === 'string' && p.startsWith('@drop/'); }   // '@drop/<n>/이름' = 경로를 모르는 채 끌어놓은 이미지 (메모리/웹 주소로 보여 줌, 저장 안 함)
function isEnc(p) { return typeof p === 'string' && p.endsWith('.enc'); }   // 암호화 문서: <원래 이름>.enc
function rootRel(p) { return isMemo(p) ? { root: state.memoDir, rel: p.slice(6) } : isExt(p) ? { root: '/', rel: p.slice(5) } : { root: state.root, rel: p }; }
const absOf = (p) => (isExt(p) || isGal(p) ? p.slice(4) || '/' : isMemo(p) ? state.memoDir + '/' + p.slice(6) : state.root + '/' + p);

let toastTimer;
function toast(msg, ms = 1800) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  if (t.dataset.login) { delete t.dataset.login; t.onclick = null; t.style.cursor = ''; }   // 로그인 안내(클릭하면 열림)였던 것을 보통 알림으로 되돌린다
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), ms);
}
async function copy(text, label = '복사됨') {
  try { await navigator.clipboard.writeText(text); }
  catch { // http 비-localhost 등 fallback
    const ta = el('textarea', { value: text }); document.body.append(ta); ta.select();
    document.execCommand('copy'); ta.remove();
  }
  toast(`${label} (${text.length.toLocaleString()}자)`);
  clipCheck();   // 글자를 복사했으니 파일 복사 표시는 지운다 (macOS)
}
// ───────── 앱 안 대화상자 (confirm / prompt / alert 대신) ─────────
// 네이티브 prompt()/confirm() 은 화면을 멈춰서(앱에서는 NSAlert 모달) 그 전에 떠 있던 메뉴·툴팁이 지워지지 않고 남는다.
// 그래서 페이지 안에 그리고 Promise 로 답을 돌려준다. 열려 있는 동안 키 입력은 맨 위 대화상자만 받는다 (단축키가 뒤에서 동작하지 않게).
const dlgStack = [];
// 전체화면 이미지 뷰어가 화면에서 떼어지면(탭 닫기 등) 우리가 켠 창 전체화면도 같이 끈다
let fsOwner = null;
const fsCheck = () => { if (fsOwner && !fsOwner.box.isConnected) { const f = fsOwner; fsOwner = null; try { f.exitFs(); } catch {} } };
window.addEventListener('keydown', (e) => {
  const d = dlgStack[dlgStack.length - 1]; if (!d) return;
  e.stopPropagation();
  if (e.isComposing || e.keyCode === 229) return;   // 한글 조합 중의 Enter/Esc 는 조합을 끝내는 키다
  if (e.key === 'Escape') { e.preventDefault(); d.done(d.cancelValue); }
  else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); d.submit(); }
  else if (e.key === 'Tab') {   // 포커스가 대화상자 밖으로 나가지 않게
    const els = [...d.box.querySelectorAll('input, button')], i = els.indexOf(document.activeElement);
    e.preventDefault(); els[(i + (e.shiftKey ? -1 : 1) + els.length) % els.length].focus();
  }
}, true);
function uiDialog(msg, { input = null, ok = '확인', cancel = '취소', danger = false, placeholder = '', select = null } = {}) {
  closeMenus?.();
  const prev = document.activeElement, [head, ...rest] = String(msg).split('\n');
  const field = input === null ? null : el('input', { type: 'text', value: input, placeholder, autocomplete: 'off', spellcheck: false });
  if (field) { field.setAttribute('autocorrect', 'off'); field.setAttribute('autocapitalize', 'off'); }
  const okBtn = el('button', { className: 'go' + (danger ? ' danger' : ''), textContent: ok }), noBtn = cancel ? el('button', { textContent: cancel }) : null;
  const box = el('div', { className: 'dlg ask' }, el('h3', { textContent: head }), ...(rest.join('\n').trim() ? [el('div', { className: 'ask-body', textContent: rest.join('\n').replace(/^\n+/, '') })] : []), ...(field ? [field] : []),
    el('div', { className: 'btns' }, el('span', { className: 'sp' }), ...(noBtn ? [noBtn] : []), okBtn));
  const bg = el('div', { className: 'dlg-bg' }, box);
  return new Promise((resolve) => {
    const cancelValue = field ? null : false;
    const d = { box, cancelValue, done(v) { const i = dlgStack.indexOf(d); if (i < 0) return; dlgStack.splice(i, 1); bg.remove(); if (prev && prev.isConnected && prev !== document.body) { try { prev.focus({ preventScroll: true }); } catch {} } resolve(v); }, submit() { d.done(field ? field.value : true); } };
    okBtn.onclick = d.submit; if (noBtn) noBtn.onclick = () => d.done(cancelValue);
    bg.onmousedown = (e) => { if (e.target === bg) { e.preventDefault(); if (!field) d.done(cancelValue); } };   // 입력 중에는 바깥을 잘못 눌러도 닫히지 않는다
    dlgStack.push(d); document.body.append(bg);
    if (field) { field.focus(); if (select) field.setSelectionRange(select[0], select[1]); else field.select(); } else okBtn.focus();
  });
}
const uiConfirm = (msg, opt) => uiDialog(msg, opt);                                   // → true / false
const uiPrompt = (msg, def = '', opt) => uiDialog(msg, { ...opt, input: def ?? '' });   // → 입력한 글자 / 취소하면 null
const uiAlert = (msg) => uiDialog(msg, { cancel: '' });
const setStatus = (msg, cls = '') => { const s = $('#st-msg'); s.textContent = msg || ''; s.className = cls; };

// ───────── 파일 종류 ─────────
const extOf = (p) => (p.match(/\.([^./]+)$/)?.[1] || '').toLowerCase();
const IMG_EXT = new Set('png jpg jpeg gif webp avif svg bmp ico tif tiff heic heif'.split(' '));
// 첨부 파일: 앱 안에서 볼 수 있는 것(PDF·영상·음악)과 기본 앱으로 여는 것(문서·압축 …). 글자 파일이 아니라 편집기로 열지 않는다
const MEDIA_EXT = { pdf: 'pdf', mp4: 'video', m4v: 'video', mov: 'video', webm: 'video', ogv: 'video', mp3: 'audio', m4a: 'audio', aac: 'audio', wav: 'audio', flac: 'audio', ogg: 'audio', oga: 'audio', opus: 'audio' };
const BIN_EXT = new Set(('zip gz tgz bz2 xz 7z rar tar jar war dmg pkg exe msi deb rpm apk iso img doc docx xls xlsx ppt pptx hwp hwpx key pages numbers odt ods odp rtf epub mobi ' +
  'psd ai sketch fig xd mkv avi wmv flv mpg mpeg 3gp aiff ttf otf woff woff2 eot sqlite sqlite3 db mdb parquet feather pkl npy npz h5 hdf5 onnx pt pth safetensors gguf ckpt bin dll so dylib class pyc wasm icns blend fbx glb obj stl').split(' '));
function kindOf(p) {
  if (isDrop(p)) return 'image';
  const e = extOf(isEnc(p) ? p.slice(0, -4) : p);
  if (IMG_EXT.has(e)) return 'image';
  if (!isEnc(p) && (MEDIA_EXT[e] || BIN_EXT.has(e))) return 'file';
  if (['md', 'markdown', 'mdx'].includes(e)) return 'md';
  if (e === 'json' || e === 'jsonc' || e === 'geojson') return 'json';
  if (e === 'jsonl' || e === 'ndjson') return 'jsonl';
  if (['yml', 'yaml'].includes(e)) return 'yaml';
  if (['csv', 'tsv'].includes(e)) return 'csv';
  return 'text';
}
const ICON = { md: 'M↓', json: '{}', jsonl: '{}', yaml: 'Y', csv: '▦', text: '≡', image: '▣', file: '📎' };
const iconOf = (p) => (isEnc(p) ? '🔒' : ICON[kindOf(p)]);
const MODES = {
  md: [['view', '보기'], ['split', '분할'], ['edit', '편집'], ['smart', '스마트 편집']],
  json: [['edit', '편집'], ['tree', '트리']],
  yaml: [['edit', '편집'], ['tree', '트리']],
  csv: [['table', '테이블'], ['edit', '편집']],
  jsonl: [['edit', '편집']],
  text: [['edit', '편집']],
  image: [['view', '보기']],
  file: [['view', '보기']],
  diff: [['unified', '통합'], ['split', '나란히']],
};
const DEFAULT_MODE = { image: 'view', file: 'view', md: 'view', json: 'edit', yaml: 'edit', csv: 'table', jsonl: 'edit', text: 'edit' };

// ───────── CSV ─────────
function detectDelim(text, path) {
  if (extOf(path) === 'tsv') return '\t';
  const head = text.slice(0, 2000).split('\n')[0] || '';
  const c = (ch) => head.split(ch).length;
  return [',', ';', '\t', '|'].reduce((a, b) => (c(b) > c(a) ? b : a));
}
function parseCSV(text, d) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === d) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const stringifyCSV = (rows, d) => rows.map((r) => r.map((c) =>
  (c.includes(d) || /["\n\r]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c)).join(d)).join('\n') + '\n';

// ───────── prettify ─────────
const PRETTIFY = {
  json(t) { return JSON.stringify(JSON.parse(stripJsonc(t)), null, 2) + '\n'; },
  jsonl(t) { return t.split('\n').filter((l) => l.trim()).map((l) => JSON.stringify(JSON.parse(l))).join('\n') + '\n'; },
  yaml(t) { return jsyaml.dump(jsyaml.load(t), { indent: 2, lineWidth: 120, noRefs: true }); },
  csv(t, p) { // 컬럼 정렬 (공백 패딩 없이 구조만 정규화: 따옴표 규칙 통일, 후행 공백 제거)
    const d = detectDelim(t, p); return stringifyCSV(parseCSV(t, d).filter((r) => r.length > 1 || r[0] !== ''), d);
  },
  md(t) { return t.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '\n'); },
  text(t) { return t.replace(/[ \t]+$/gm, '').replace(/\s*$/, '\n'); },
};
function stripJsonc(t) { // // 와 /* */ 주석 제거 (문자열 내부 보존)
  return t.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : ''));
}

// ───────── 상태 ─────────
const state = {
  tabs: [],            // {path, content, orig, mtime, mode, kind}
  active: null,
  expanded: new Set(),
  root: '',
  view: store.get('view', 'files'),   // 사이드바 보기: files | memo | git
  memoDir: '',
  filter: store.get('treeFilter', false),   // 트리 필터 on/off
  filterDirs: null,
  selected: '',
  wrap: store.get('wrap', false),
};
const tabOf = (p) => state.tabs.find((t) => t.path === p);
const cur = () => tabOf(state.active);
const dirty = (t) => t.content !== t.orig;
// ───────── 트리 필터 (설정의 '검색 대상 파일 형식' 기준) ─────────
const fileMatchesFilter = (name) => {
  const e = searchExts(); if (!e) return true;
  return e.split(',').includes((name.match(/\.([^./]+)$/)?.[1] || '').toLowerCase());
};
async function fetchFilterDirs() {
  try { state.filterDirs = new Set(await api('GET', 'matchdirs', { exts: searchExts() })); } catch { state.filterDirs = null; }
}
async function refreshFilter() { // 필터가 켜져 있으면 폴더 목록을 다시 계산해 트리를 갱신
  drawFilterBtn();
  if (!state.filter) return renderTree();   // 끌 때도 트리를 다시 그려야 전체 목록으로 돌아온다
  await fetchFilterDirs(); renderTree();
}
function drawFilterBtn() {
  $('#btn-filter').classList.toggle('on', !!state.filter);
  const info = $('#filter-info');
  info.textContent = state.filter ? scopeLabel() + ' 파일이 있는 폴더만' : '';
  info.title = '클릭: 대상 파일 형식 설정';
}
$('#btn-filter').onclick = async () => { state.filter = !state.filter; store.set('treeFilter', state.filter); await refreshFilter(); };
$('#filter-info').onclick = () => openSettings();
const wsKey = (k) => `ws:${state.root}:${k}`; // 폴더(워크스페이스)별 탭/펼침 상태
const persistTabs = () => {
  if (!state.root) return;
  store.set(wsKey('tabs'), state.tabs.filter((t) => t.kind !== 'diff' && t.kind !== 'history' && t.kind !== 'run' && t.kind !== 'sql' && t.kind !== 'sqlview' && t.kind !== 'wikidir' && !isDrop(t.path)).map((t) => ({ path: t.path, mode: t.mode, ...(t.preview ? { preview: true } : {}) })));
  store.set(wsKey('active'), state.active);
  store.set(wsKey('expanded'), [...state.expanded]);
};

// ───────── 트리 ─────────
const childrenCache = new Map();
async function loadDir(p) {
  const list = await api('GET', 'tree', { path: p });
  childrenCache.set(p, list); return list;
}
let treeSeq = 0;
// 트리 필터가 켜져 있어도 지금 보고 있는 것은 보인다: 활성 탭의 파일 / 갤러리로 보는 폴더와 그 이미지 (워크스페이스 안일 때)
function treePins() {
  const t = cur(); if (!t) return null;
  if (t.kind === 'gallery') { const d = t.dir; return d === state.root ? { dir: '' } : d.startsWith(state.root + '/') ? { dir: d.slice(state.root.length + 1) } : null; }
  if (['diff', 'history', 'run', 'sql', 'wikidir'].includes(t.kind) || isMemo(t.path) || isExt(t.path) || isDrop(t.path)) return null;
  return { file: t.path };
}
// 트리는 행 요소를 경로별로 기억해 두고 다시 쓴다: 구조(깊이·펼침·git 표시)가 같은 행은 그대로 두고 선택·dirty 표시만 바꾸며,
// 보이는 행 순서가 같으면 DOM 을 건드리지 않는다 (파일 열기·탭 전환마다 트리 전체를 다시 만들지 않게)
let treeRows = new Map();   // 경로 → 행 요소
function treeRow(p, e, depth, open, gm) {
  const row = el('div', { className: 'row' + (gm ? ' g-' + gm + (e.dir ? ' g-dir' : '') : '') },
    el('span', { className: 'arrow', textContent: e.dir ? (open ? '▼' : '▶') : '' }),
    e.dir ? el('span', { className: 'ico dir' }) : el('span', { className: 'ico k-' + kindOf(e.name), textContent: iconOf(e.name) }),
    el('span', { className: 'nm', textContent: e.name }));
  row.style.paddingLeft = 6 + depth * 14 + 'px';
  row.dataset.path = p; row.dataset.dir = e.dir ? '1' : ''; dragOut(row, p);
  if (gm) row.dataset.g = e.dir ? '●' : gm === 'A' ? 'N' : gm;
  row.title = p + (gm ? (e.dir ? '\n(안에 git 변경 있음)' : gm === 'A' ? '\ngit: 새 파일' : gm === 'U' ? '\ngit: 충돌' : '\ngit: 수정됨') : '');
  return row;
}
// 끌어서 내보내기 (macOS 앱): 파일을 나타내는 줄·탭을 끌면 실제 파일로 나간다 → 웹 업로드 칸·Slack·Finder 등 (Finder 에서 끄는 것과 같음).
// 누르는 순간 경로를 셸에 알려 두면 끌기는 셸이 시작한다 (셸이 없는 파일은 거른다). 갤러리 이미지는 여러 장을 함께 끌 수 있어 따로 한다.
const dragOut = (row, p) => { row._drag = p; return row; };
document.addEventListener('mousedown', (e) => {
  const arm = window.webkit?.messageHandlers?.dragArm;
  if (!arm || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.target.closest('button, input, .arrow, .x')) return;
  for (let n = e.target; n && n !== document; n = n.parentNode) if (n._drag) { arm.postMessage([absOf(n._drag)]); return; }
}, true);
async function renderTree() {
  drawRecent();   // 최신 문서의 '열린 문서' 표시도 함께
  const seq = ++treeSeq;   // 연달아 호출되면 마지막 호출의 결과만 화면에 반영한다
  const root = $('#tree'), base = treeBase(), pins = state.filter ? treePins() : null, rows = [], next = new Map();
  const dirtyPaths = new Set(state.tabs.filter(dirty).map((t) => t.path));
  async function walk(dir, depth) {
    let list = childrenCache.get(dir);
    if (!list) { try { list = await loadDir(dir); } catch { return; } }
    for (const e of list) {
      const p = dir ? dir + '/' + e.name : e.name;
      if (state.filter && state.filterDirs) { // 필터: 설정된 형식의 파일이 있는 폴더 / 그 형식의 파일만 (지금 보고 있는 것은 예외)
        const pinned = e.dir ? (pins?.dir != null && (pins.dir === p || pins.dir.startsWith(p + '/'))) || !!pins?.file?.startsWith(p + '/')
          : p === pins?.file || (pins?.dir === dir && IMG_EXT.has(extOf(e.name)));
        if (!pinned && (e.dir ? !state.filterDirs.has(p) : !fileMatchesFilter(e.name))) continue;
      }
      const open = e.dir && state.expanded.has(p);
      const gm = e.dir ? gitMarks.dirs.get(p) : gitMarks.files.get(p);   // git 변경 표시 (M 수정 / A 새 파일 / U 충돌)
      const key = `${depth}|${e.dir ? 1 : 0}|${open ? 1 : 0}|${gm || ''}`;
      let row = treeRows.get(p);
      if (!row || row._key !== key) { row = treeRow(p, e, depth, open, gm); row._key = key; }
      row.classList.toggle('sel', state.selected === p); row.classList.toggle('dirty', dirtyPaths.has(p));
      next.set(p, row); rows.push(row);
      if (open) await walk(p, depth + 1);
    }
  }
  await walk(base, 0);
  if (seq !== treeSeq) return;
  treeRows = next;
  if (state.filter && state.filterDirs && !rows.length) rows.push(el('div', { className: 'tree-empty', textContent: '설정된 파일 형식이 있는 폴더가 없습니다' }));
  const kids = root.children; let same = kids.length === rows.length;
  for (let i = 0; same && i < rows.length; i++) same = kids[i] === rows[i];
  if (!same) { const scroll = root.scrollTop; root.replaceChildren(...rows); root.scrollTop = scroll; }
  paintTreeHits();
}
async function refreshDir(p) { // 변경 후 해당 폴더 재로딩
  const parent = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
  try { await loadDir(parent); } catch { childrenCache.delete(parent); }
  await renderTree();
}
function toggleDir(p) { state.expanded.has(p) ? state.expanded.delete(p) : state.expanded.add(p); persistTabs(); return renderTree(); }
// 폴더: 클릭 = 선택 + 메인 화면에 이미지 갤러리 / 더블클릭 = 펼치기·접기 (화살표 클릭도), 파일: 클릭 = 열기
// 더블클릭은 클릭 간격(0.4초)으로 직접 판정한다 (첫 클릭에 트리를 다시 그려도 두 번째 클릭을 놓치지 않는다)
let lastDirClick = { p: '', t: 0 };
$('#tree').addEventListener('click', async (ev) => {
  const row = ev.target.closest('.row'); if (!row) return;
  const p = row.dataset.path; state.selected = p;
  if (!row.dataset.dir) { await openFile(p); return; }
  if (ev.target.closest('.arrow')) return toggleDir(p);
  const now = Date.now(), dbl = lastDirClick.p === p && now - lastDirClick.t < 400;
  lastDirClick = { p, t: dbl ? 0 : now };
  if (dbl) return toggleDir(p);   // 더블클릭: 펼치기·접기
  document.querySelectorAll('#tree .row.sel').forEach((r) => r.classList.remove('sel')); row.classList.add('sel');
  dirGallery(p);
});
// 트리에서 연 갤러리는 '미리보기 탭' 하나를 계속 쓴다 (다른 폴더를 누르면 그 탭에서 폴더만 바뀜, 탭 이름은 기울임).
// 따로 연 갤러리 탭(우클릭 → 갤러리로 보기, ⌘O, 끌어놓기 등)은 건드리지 않는다. 그 폴더가 이미 탭으로 열려 있으면 그 탭으로 간다.
function dirGallery(p) {
  const abs = state.root + '/' + p, open = tabOf('@gal' + abs);
  flushAll();
  if (open) { state.active = open.path; state.selected = p; persistTabs(); renderAll(); return; }
  const pv = state.tabs.find((x) => x.kind === 'gallery' && x.preview);
  if (pv) galGo(pv, abs); else openGallery(abs, p, true);
}
$('#tree').addEventListener('keydown', (ev) => { // 키보드: ↑↓ 이동, → 펼치기, ← 접기, Enter 폴더 접기·펼치기/파일 열기, 글자 입력 = 이름 검색
  if (!ev.metaKey && !ev.ctrlKey && !ev.altKey && ((ev.key.length === 1 && ev.key !== ' ') || ev.key === 'Process')) { startTreeSearch(ev); return; }   // 한글(IME)은 'Process' 로 들어온다
  if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Backspace' && !ev.shiftKey && !ev.altKey && !ev.isComposing) {   // ⌘/Ctrl+⌫: 고른 파일·폴더 삭제 (확인 후)
    const rows = [...document.querySelectorAll('#tree .row')], i = rows.findIndex((r) => r.dataset.path === state.selected), row = rows[i], p = row?.dataset.path;
    if (!p || isMemo(p) || isExt(p) || isGal(p)) return;
    ev.preventDefault();
    const next = rows.slice(i + 1).find((r) => r.dataset.path !== p && !r.dataset.path.startsWith(p + '/')) || rows[i - 1];   // 지운 뒤 다음 줄을 고른다
    deleteEntry(p, !!row.dataset.dir).then((ok) => { if (!ok) return; state.selected = next?.dataset.path || ''; renderTree(); $('#tree').focus({ preventScroll: true }); });
    return;
  }
  if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
  const rows = [...document.querySelectorAll('#tree .row')]; if (!rows.length) return;
  let i = rows.findIndex((r) => r.dataset.path === state.selected); const row = rows[i], isDir = !!row?.dataset.dir, p = row?.dataset.path;
  const select = (k) => { const r = rows[Math.max(0, Math.min(rows.length - 1, k))]; state.selected = r.dataset.path; rows.forEach((x) => x.classList.toggle('sel', x === r)); r.scrollIntoView({ block: 'nearest' }); };
  if (ev.key === 'ArrowDown') { ev.preventDefault(); select(i + 1); }
  else if (ev.key === 'ArrowUp') { ev.preventDefault(); select(i < 0 ? 0 : i - 1); }
  else if (ev.key === 'ArrowRight' && isDir && !state.expanded.has(p)) { ev.preventDefault(); toggleDir(p); }
  else if (ev.key === 'ArrowLeft' && isDir && state.expanded.has(p)) { ev.preventDefault(); toggleDir(p); }
  else if (ev.key === 'Enter' && row) { ev.preventDefault(); isDir ? toggleDir(p) : openFile(p); }
});
$('#btn-collapse').onclick = () => {   // 프로젝트 탭에서는 보이는 프로젝트 안쪽만 접는다
  const base = treeBase();
  for (const p of state.expanded) if (!base || p.startsWith(base + '/')) state.expanded.delete(p);
  persistTabs(); renderTree();
};

// ───────── 트리 이름 검색 (speed search) ─────────
// 트리에서 글자를 치면, 선택한 위치(폴더면 그 폴더, 파일이면 그 파일이 있는 폴더) 안의 하위 전체에서 이름이 일치하는 곳을
// 트리 위에 하이라이트한다 (그 안에 없으면 상위 폴더로 넓혀 찾는다). Enter/Shift+Enter · ↓/↑(Ctrl+N/P) 로 다음/이전 일치로 이동(접힌 폴더는 자동으로 펼침), ⌘/Ctrl+Enter 열기, Esc 닫기(고른 위치 유지).
const ts = { on: false, scope: '', anchor: '', files: [], hits: [], map: new Map(), idx: -1 };
const dirOfSel = () => { const s = state.selected || '', base = treeBase(); if (!s || isMemo(s) || isExt(s) || isGal(s) || (base && !s.startsWith(base + '/'))) return base; const row = [...document.querySelectorAll('#tree .row')].find((r) => r.dataset.path === s); return row?.dataset.dir ? s : dirOf(s); };
// 검색의 '선택한 폴더': 트리에서 고른 곳, 고른 게 없으면 지금 보는 문서의 폴더 (위키 탭에서는 보는 문서가 먼저)
const searchDir = () => {
  const a = state.active || '';
  const doc = !a || isMemo(a) || isExt(a) || isDrop(a) || isGal(a) ? '' : a.startsWith('@wiki/') ? a.slice(6) : a.startsWith('@') ? '' : dirOf(a);
  return state.view === 'wiki' ? doc || dirOfSel() : dirOfSel() || doc;
};
const depthOf = (p) => p.split('/').length;
const treeCmp = (a, b) => {   // 트리에 보이는 순서 (같은 폴더 안에서는 폴더가 먼저)
  const x = a.split('/'), y = b.split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    const xd = i < x.length - 1, yd = i < y.length - 1;
    return xd !== yd ? (xd ? -1 : 1) : x[i].localeCompare(y[i]);
  }
  return x.length - y.length;
};
const tsScopeLabel = (scope, widened) => {
  const sc = $('#tsearch .ts-scope');
  sc.replaceChildren(el('bdi', { textContent: (scope ? scope + '/' : '전체') + ' ›' })); sc.classList.toggle('wide', !!widened);
  sc.title = '검색 범위: ' + (scope || '작업 폴더 전체') + ' (하위 폴더 포함)' + (widened ? ` — ${ts.scope}/ 안에 일치가 없어 범위를 넓혔습니다` : '');
};
async function startTreeSearch(ev) {
  if (ts.on) return;
  const inp = $('#ts-input'), bar = $('#tsearch');
  ts.on = true; ts.scope = dirOfSel(); ts.anchor = state.selected || ''; ts.hits = []; ts.map = new Map(); ts.idx = -1;
  tsScopeLabel(ts.scope);
  bar.hidden = false; inp.value = ''; inp.classList.remove('none'); $('.ts-count', bar).textContent = '';
  inp.focus();
  if (ev.key.length === 1) { ev.preventDefault(); inp.value = ev.key; }   // 한글은 입력창으로 포커스가 옮겨진 뒤 IME 가 이어서 입력한다
  try { ts.files = await api('GET', 'files'); } catch { ts.files = []; }
  runTreeSearch(inp.value);
}
function tsHitsIn(q, scope) {   // scope 폴더 하위 전체에서 이름이 q 와 일치하는 파일·폴더
  const prefix = scope ? scope + '/' : '', cand = new Set(), dirs = new Set(), hits = [];
  for (const f of ts.files) {
    if (prefix && !f.startsWith(prefix)) continue;
    cand.add(f);
    for (let i = f.indexOf('/', prefix.length); i > 0; i = f.indexOf('/', i + 1)) dirs.add(f.slice(0, i));   // 폴더 이름도 검색 대상 (범위 폴더 자신은 제외)
  }
  for (const d of dirs) cand.add(d + '/');
  for (const c of cand) {
    const isDir = c.endsWith('/'), path = isDir ? c.slice(0, -1) : c, m = matchFile(q, path);
    if (!m || !NAME_TIERS.has(m.tier)) continue;   // 이름에서 일치한 것만 (경로 일치는 제외)
    const b0 = path.lastIndexOf('/') + 1;
    hits.push({ p: path, dir: isDir, pos: m.pos.map((k) => k - b0) });
  }
  return hits.sort((a, b) => depthOf(a.p) - depthOf(b.p) || treeCmp(a.p, b.p));   // 얕은 곳(상위)부터
}
function runTreeSearch(q) {
  if (!ts.on) return;
  q = q.trim(); let hits = [], scope = ts.scope;
  if (q) {
    // 선택한 폴더 안에 일치가 없으면 상위 폴더로 한 단계씩 넓혀 찾는다 (끝은 작업 폴더 전체) — 깊은 폴더를 고른 채 다른 곳의 이름을 쳐도 찾는다
    for (;;) { hits = tsHitsIn(q, scope); if (hits.length || scope === treeBase() || !scope) break; scope = dirOf(scope); }
    if (!hits.length) scope = ts.scope;
  }
  tsScopeLabel(scope, scope !== ts.scope);
  ts.hits = hits; ts.map = new Map(hits.map((h) => [h.p, h]));
  tsGo(hits.length ? 0 : -1);   // 항상 가장 상위의 일치부터
}
async function tsGo(i) {
  const n = ts.hits.length, inp = $('#ts-input'), cnt = $('#tsearch .ts-count');
  inp.classList.toggle('none', !n && !!inp.value.trim());
  if (!n) { ts.idx = -1; cnt.textContent = inp.value.trim() ? '일치 없음' : ''; stripTreeHits(); return; }
  ts.idx = (i + n) % n; const h = ts.hits[ts.idx];
  cnt.textContent = `${ts.idx + 1}/${n}`;
  let changed = false;
  for (let k = h.p.indexOf('/'); k > 0; k = h.p.indexOf('/', k + 1)) { const d = h.p.slice(0, k); if (!state.expanded.has(d)) { state.expanded.add(d); changed = true; } }   // 가려진 일치는 상위 폴더를 펼쳐 보여 준다
  state.selected = h.p;
  if (changed) { persistTabs(); await renderTree(); } else { document.querySelectorAll('#tree .row').forEach((r) => r.classList.toggle('sel', r.dataset.path === h.p)); paintTreeHits(); }
  [...document.querySelectorAll('#tree .row')].find((r) => r.dataset.path === h.p)?.scrollIntoView({ block: 'nearest' });
}
function stripTreeHits() {
  for (const r of document.querySelectorAll('#tree .row.hit')) { r.classList.remove('hit', 'cur'); const nm = r.querySelector('.nm'); if (nm) nm.textContent = r.dataset.path.split('/').pop(); }
}
function paintTreeHits() {   // 일치한 글자에 <mark>, 현재 일치 행은 강조
  if (!ts.on) return; stripTreeHits();
  const cur = ts.hits[ts.idx]?.p;
  for (const r of document.querySelectorAll('#tree .row')) {
    const h = ts.map.get(r.dataset.path); if (!h) continue;
    const nm = r.querySelector('.nm'), name = r.dataset.path.split('/').pop(), on = new Set(h.pos), f = document.createDocumentFragment(); let run = '', mark = false;
    const flush = () => { if (run) f.append(mark ? el('mark', { textContent: run }) : run); run = ''; };
    [...name].forEach((ch, k) => { const m = on.has(k); if (m !== mark) { flush(); mark = m; } run += ch; }); flush();
    nm.replaceChildren(f); r.classList.add('hit'); r.classList.toggle('cur', r.dataset.path === cur);
  }
}
function endTreeSearch(focusTree) {
  if (!ts.on) return; ts.on = false; $('#tsearch').hidden = true; stripTreeHits(); ts.hits = []; ts.map = new Map(); ts.files = [];
  if (focusTree) $('#tree').focus();
}
$('#ts-input').oninput = (e) => runTreeSearch(e.target.value);
$('#ts-input').onblur = () => endTreeSearch(false);
$('#ts-input').onkeydown = (e) => {
  if (e.isComposing || e.keyCode === 229) return;   // 한글 조합 중에는 키를 가로채지 않는다 (WebKit 은 조합을 끝내는 Enter 가 229 만 온다)
  const k = e.key.toLowerCase();
  if (e.key === 'Escape') { e.preventDefault(); endTreeSearch(true); }
  else if (e.key === 'ArrowDown' || (e.ctrlKey && k === 'n')) { e.preventDefault(); e.stopPropagation(); tsGo(ts.idx + 1); }   // stopPropagation: Ctrl+P 가 전역 단축키(팔레트 열기)로 넘어가지 않게
  else if (e.key === 'ArrowUp' || (e.ctrlKey && k === 'p')) { e.preventDefault(); e.stopPropagation(); tsGo(ts.idx - 1); }
  else if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); e.stopPropagation(); tsGo(ts.idx + (e.shiftKey ? -1 : 1)); }
  else if (e.key === 'Enter') {
    e.preventDefault(); e.stopPropagation(); const h = ts.hits[ts.idx]; endTreeSearch(true);
    if (h) { state.selected = h.p; if (h.dir) { state.expanded.add(h.p); persistTabs(); renderTree(); } else openFile(h.p); }
  } else if (e.key === 'Backspace' && !e.target.value) { e.preventDefault(); endTreeSearch(true); }
};


// ───────── 파일 열기/저장 ─────────
let openSeq = 0;
// HTML 은 편집기 탭 대신 기본 브라우저로 연다. 편집은 트리 우클릭 '편집기로 열기' (mode 를 주거나 줄 위치(at)로 가는 경우·이미 열린 탭은 편집기)
const isHtml = (p) => typeof p === 'string' && /\.html?$/i.test(p) && !isMemo(p);
async function openFile(p, mode, at) {
  if (!mode && !at && isHtml(p) && !tabOf(p)) { state.selected = p; return revealPath(p, 'open'); }
  flushAll();   // 다른 파일로 넘어가기 전에 마지막 편집까지 저장
  const seq = ++openSeq;
  let t = tabOf(p);
  if (!t && (kindOf(p) === 'image' || kindOf(p) === 'file')) { t = { path: p, content: '', orig: '', mtime: 0, kind: kindOf(p), mode: 'view' }; state.tabs.push(t); }   // 이미지·첨부 파일은 뷰어가 직접 불러온다
  if (!t) {
    try {
      const f = isEnc(p) ? await readEnc(p) : await api('GET', 'file', { path: p });
      if (!f) return;   // 암호 입력을 취소함
      const kind = kindOf(p);
      t = tabOf(p);   // 불러오는 사이에 같은 파일이 이미 열렸으면 (더블클릭) 탭을 또 만들지 않는다
      if (!t) { t = { path: p, content: f.content, orig: f.content, mtime: f.mtime, kind, mode: mode || DEFAULT_MODE[kind], pass: f.pass }; state.tabs.push(t); }
    } catch (e) {
      if (e.message === 'not a file') return palOpenDir(p.replace(/\/+$/, ''));   // 폴더를 가리키는 링크
      if (e.status !== 415) { toast(/ENOENT/.test(e.message) ? `파일이 없습니다: ${p}` : `열 수 없음: ${e.message}`); return; }
      t = tabOf(p); if (!t) { t = { path: p, content: '', orig: '', mtime: 0, kind: 'file', mode: 'view' }; state.tabs.push(t); }   // 글자 파일이 아님 → 첨부 파일 뷰어
    }
    if (seq !== openSeq) { persistTabs(); renderTabs(); return; }   // 그사이 다른 파일을 열었다: 탭만 만들고 화면은 빼앗지 않는다
  }
  state.active = p; state.selected = p;
  if (!isMemo(p) && !isExt(p)) rememberOpen(p);
  if (at && MODES[t.kind].some((m) => m[0] === 'edit')) t.mode = 'edit'; // 줄로 이동하려면 편집기가 필요
  persistTabs(); renderAll();
  if (at) requestAnimationFrame(() => revealAt(at));
}
// 지금 화면의 편집기 (cm-editor.js 의 textarea 모양 어댑터)
const edTa = () => $('.cm-editor.editor')?.cmTa || $('textarea.editor');   // SQL 화면은 아직 textarea
const paneTa = (pane) => pane.querySelector('.cm-editor')?.cmTa || null;
function revealAt({ line, col = 0, len = 0 }) { // 해당 줄/열을 선택하고 화면 가운데쯤으로 스크롤
  const ta = edTa(); if (!ta?.cm) return;
  const d = ta.view.state.doc, l = d.line(Math.max(1, Math.min(line, d.lines))), a = Math.min(l.to, l.from + col);
  ta.focus(); ta.setSelectionRange(a, a + len); ta.scrollToPos(a);
}
// 한 탭의 저장은 차례로: 앞 저장이 끝나기 전에 또 보내면 같은(옛) mtime 이 가서 서버가 409 → '외부에서도 수정됨' 으로 잘못 표시되고 자동 저장이 멈춘다
async function save(t = cur(), silent = false, auto = false) {
  if (!t) return;
  const prev = t._saving, run = (async () => { if (prev) await prev.catch(() => {}); return saveNow(t, silent, auto); })();
  t._saving = run;
  try { return await run; } finally { if (t._saving === run) t._saving = null; }
}
async function saveNow(t, silent, auto) {
  if (!dirty(t)) return;
  try {
    const sent = t.content; t._savedAt = Date.now();
    const r = await api('PUT', 'file', { path: t.path }, { content: sent, mtime: t.mtime });
    t.orig = sent; t.mtime = r.mtime; t.conflict = false; t.missing = false; t._savedAt = Date.now(); if (!silent) toast('저장됨');
    t._uiKey = null; syncDirtyUi(t); validate(); if (auto && !isMemo(t.path)) showSaved();   // 트리 전체를 다시 그리지 않는다 (dirty 표시만; 새로 생긴 파일은 감시 이벤트가 트리를 갱신)
  } catch (e) {
    if (e.status === 409 && auto) { // 자동 저장은 외부에서 바뀐 파일을 덮어쓰지 않는다
      if (!t.conflict) toast('⚠ 외부에서도 수정되어 자동 저장을 건너뜁니다 (⌘S 로 저장하면 덮어쓰기 확인)');
      t.conflict = true; renderTabs(); return;
    }
    if (e.status === 409 && await uiConfirm('디스크에서 파일이 변경되었습니다. 덮어쓸까요?', { ok: '덮어쓰기', danger: true })) {
      t._savedAt = Date.now();
      const r = await api('PUT', 'file', { path: t.path }, { content: t.content });
      t.orig = t.content; t.mtime = r.mtime; t.conflict = false; t.missing = false; t._savedAt = Date.now(); toast('덮어씀'); renderChrome();
    } else if (e.status !== 409) toast('저장 실패: ' + e.message);
  }
}
// ───────── 자동 저장 ─────────
// 입력을 멈추면 저장 (메모는 항상 0.8초, 그 외 파일은 설정). 창/탭을 벗어나거나 탭을 닫거나 앱을 닫을 때도 마지막 편집까지 저장한다.
// 외부에서 먼저 수정된 파일은 덮어쓰지 않는다 (충돌 표시만). 문법 오류 중인 JSON/YAML 은 입력 중에는 건너뛰고, 창/탭을 벗어날 때 저장한다.
const autoSaveSecs = (t) => (isMemo(t.path) ? 0.8 : settings.autoSave === 'off' ? 0 : Number(settings.autoSave) || 1);
const syntaxOk = (t) => {
  try {
    if (t.kind === 'json') JSON.parse(stripJsonc(t.content)); else if (t.kind === 'yaml') jsyaml.loadAll(t.content);
    else if (t.kind === 'jsonl') t.content.split('\n').forEach((l) => l.trim() && JSON.parse(l));
    return true;
  } catch { return false; }
};
function autosave(t) {
  const secs = t && t.kind !== 'image' ? autoSaveSecs(t) : 0; if (!secs) return;
  clearTimeout(t._as);
  t._as = setTimeout(() => { if (dirty(t) && !t.conflict && !t.missing && syntaxOk(t)) save(t, true, true).then(refreshMemos); }, secs * 1000);
}
function flushAll() { // 지금 바로 저장 (대기 중인 타이머는 취소). 모든 저장이 끝나면 resolve
  const jobs = [];
  for (const t of state.tabs) {
    if (t.kind === 'image' || !dirty(t) || t.conflict || t.missing || !autoSaveSecs(t)) continue;
    clearTimeout(t._as); jobs.push(save(t, true, true));
  }
  return Promise.allSettled(jobs);
}
let savedFlash;
function showSaved() {
  const z = $('#st-save'), d = new Date(), p2 = (n) => String(n).padStart(2, '0');
  z.textContent = `✓ 자동 저장 ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`; z.hidden = false;
  clearTimeout(savedFlash); savedFlash = setTimeout(() => { z.hidden = true; }, 3500);
}
function beaconSave(t) { // 페이지를 닫는 중에도 전달되도록 keepalive 로 저장 (용량이 작은 파일만)
  const { root, rel: p } = rootRel(t.path);
  fetch('/api/file?path=' + encodeURIComponent(p), { method: 'PUT', keepalive: true, headers: { 'X-SS': '1', 'X-SS-Root': encodeURIComponent(root), 'Content-Type': 'application/json', ...(t.pass ? { 'X-SS-Pass': encodeURIComponent(t.pass) } : {}) }, body: JSON.stringify({ content: t.content, mtime: t.mtime }) }).catch(() => {});
}
window.addEventListener('blur', flushAll);
document.addEventListener('visibilitychange', () => { if (document.hidden) flushAll(); });
// 새로고침·작업 폴더 전환 전에: 저장할 수 있는 것은 저장하고, 남은 변경(자동 저장 끔·충돌 등)은 버릴지 묻는다.
// 앱(WKWebView)은 beforeunload 확인창을 띄우지 않아서, 떠나기 전에 페이지 안에서 직접 묻는다.
let leaving = false;
async function leaveOk(what) {
  await flushAll();
  const d = state.tabs.filter(dirty);
  if (d.length && !await uiConfirm(`저장하지 않은 변경이 있습니다 (탭 ${d.length}개)\n${d.slice(0, 5).map((t) => ' · ' + t.path).join('\n')}\n\n${what}`, { ok: '버리고 계속', danger: true })) return false;
  leaving = true; setTimeout(() => { leaving = false; }, 3000); return true;
}
window.ssReload = async () => { if (Date.now() - fb.rAt < 800) return; if (await leaveOk('그래도 새로고침할까요?')) location.reload(); };   // 앱 메뉴의 새로고침(⌘R)이 부른다
window.addEventListener('beforeunload', (e) => {
  if (leaving) return;   // 이미 물어봤다
  const d = state.tabs.filter(dirty); if (!d.length) return;
  let unsafe = false;
  for (const t of d) { if (t.kind === 'image' || t.conflict || t.missing || !autoSaveSecs(t) || t.content.length > 40000) unsafe = true; else beaconSave(t); }
  if (unsafe) e.preventDefault();   // 자동으로 저장하지 못하는 변경이 남아 있을 때만 확인창
});

async function closeTab(p, saved) { // 닫았으면 true, 취소(저장 안 한 변경을 유지)하면 false
  const t = tabOf(p); if (!t) return true;
  if (dirty(t) && !saved && t.kind !== 'image' && !t.conflict && !t.missing && autoSaveSecs(t)) { clearTimeout(t._as); await save(t, true, true); return closeTab(p, true); }   // 자동 저장이 켜져 있으면 저장하고 닫는다
  if (dirty(t)) {   // 묻는 동안 같은 탭을 또 닫으려 하면 (⌘W 연타 등) 같은 답을 기다린다
    const ok = await (t._closing ||= uiConfirm(`${p}\n저장하지 않은 변경이 있습니다. 닫을까요?`, { ok: '저장하지 않고 닫기', danger: true }).finally(() => { t._closing = null; }));
    if (!ok) return false;
    if (!state.tabs.includes(t)) return true;   // 기다리는 사이에 이미 닫혔다
  }
  if (t.kind === 'sql' && t.pend?.size && !await uiConfirm(`${t.connName}\n적용하지 않은 셀 변경 ${t.pend.size}건이 있습니다. 버리고 닫을까요?`, { ok: '버리고 닫기', danger: true })) return false;
  const i = state.tabs.indexOf(t); if (i < 0) return true;   // 기다리는 사이에 이미 닫혔다 (splice(-1) 은 마지막 탭을 지운다)
  state.tabs.splice(i, 1); (t.closeAc?.(), t.closePick?.());
  if (t.kind === 'gallery') galDispose(t);
  if (isMemo(p) && !t.content.replace(/#/g, '').trim()) api('DELETE', 'file', { path: p }).then(refreshMemos).catch(() => {}); // 비어 있는 메모는 닫을 때 삭제
  if (state.active === p) { state.active = (state.tabs[i] || state.tabs[i - 1])?.path || null; nav.replaceNext = true; }   // 닫아서 옆 탭으로 가는 것은 뒤로/앞으로 기록을 늘리지 않는다
  persistTabs(); renderAll(); return true;
}
async function closeTabs(paths) { // 여러 탭을 순서대로 닫는다. 저장 안 한 탭에서 취소하면 거기서 멈춘다
  for (const p of paths) if (!(await closeTab(p))) return;
}
async function reload(t = cur()) {
  if (!t) return;
  if (t.kind === 'image') { imgv.ver.set(t.path, Date.now()); return renderContent(); }
  if (t.kind === 'file') { t.ver = Date.now(); return renderContent(); }
  if (dirty(t) && !await uiConfirm('저장하지 않은 변경을 버리고 다시 불러올까요?', { ok: '버리고 다시 불러오기', danger: true })) return;
  const f = await api('GET', 'file', { path: t.path });
  Object.assign(t, { content: f.content, orig: f.content, mtime: f.mtime }); renderAll();
}
// 창 포커스 시 외부 변경 감지

// ───────── 외부 변경 동기화 ─────────
// 다른 에디터/터미널/git 이 파일을 바꾸면 서버가 감시(fs.watch)해서 SSE 로 알려 준다.
//  · 트리: 바뀐 폴더만 다시 읽기   · 열린 탭: 저장 안 한 변경이 없으면 자동 반영, 있으면 ⚠ 충돌 표시(저장 시 덮어쓰기 확인)
let pendingPvScroll = null;
async function syncTab(t) {
  if (!t || t.kind === 'image' || t.kind === 'file' || t.kind === 'diff' || t.kind === 'history' || t.kind === 'run' || t.kind === 'sql' || t.kind === 'sqlview' || t.kind === 'gallery' || t.kind === 'wikidir' || (isMemo(t.path) || isExt(t.path)) && t.path !== state.active) return;
  if (Date.now() - (t._savedAt || 0) < 1500) return;   // 방금 우리가 저장한 파일의 변경 이벤트는 무시
  try {
    const f = await api('GET', 'file', { path: t.path });
    t.missing = false;
    if (f.mtime === t.mtime) { if (t.conflict && !dirty(t)) t.conflict = false; return renderTabs(); }
    if (f.content === t.content) { Object.assign(t, { orig: f.content, mtime: f.mtime, conflict: false }); return renderChrome(); }   // 내용은 같고 시간만 바뀜
    if (!dirty(t)) {
      const active = t.path === state.active, ta = active ? edTa() : null, pv = active ? $('#preview') : null;
      const keep = ta && { top: ta.scrollTop, left: ta.scrollLeft, a: ta.selectionStart, b: ta.selectionEnd, focus: !!ta.hasFocus };
      if (pv) pendingPvScroll = pv.scrollTop;
      Object.assign(t, { content: f.content, orig: f.content, mtime: f.mtime, conflict: false });
      if (active) {
        renderAll();
        const n = edTa();
        if (n && keep) { n.scrollTop = keep.top; n.scrollLeft = keep.left; try { n.setSelectionRange(keep.a, keep.b); } catch {} if (keep.focus) n.focus({ preventScroll: true }); }   // 치던 중이었으면 계속 칠 수 있게
      } else renderChrome();
      toast(`외부 변경 반영됨: ${isMemo(t.path) ? '메모' : t.path.split('/').pop()}`);
    } else {
      t.conflict = true; renderTabs();
      toast('⚠ 외부에서도 수정되었습니다 — 저장하면 덮어쓰기 확인');
      if (t.path === state.active) setStatus('⚠ 디스크의 파일이 변경됨 (저장 시 덮어쓰기 확인)', 'err');
    }
  } catch (e) {
    if (e.status === 404) { t.missing = true; renderTabs(); if (t.path === state.active) setStatus('⚠ 파일이 삭제되었거나 이동되었습니다', 'err'); }
  }
}
function imgReload(t) { imgv.ver.set(t.path, Date.now()); t._sig = null; if (t.path === state.active) renderContent(); }
async function imgCheck(t) { // 크기·수정 시각이 달라졌을 때만 다시 불러온다 (매번 다시 그리면 깜빡이고 전체화면도 풀린다)
  if (isDrop(t.path)) return;
  const p = t.path; let sig;
  try { const i = await api('GET', 'imginfo', { path: p }); sig = `${p}|${i.size}|${i.mtime}`; } catch { return; }
  const prev = t._sig; t._sig = sig;
  if (prev && prev.startsWith(p + '|') && prev !== sig && t.path === p) imgReload(t);
}
// 입력 중에는 화면을 다시 그리는 백그라운드 일(파일 감시 반영·git 상태·최신 문서)을 미룬다: 마지막 입력 뒤 잠깐 조용할 때 한 번에
let lastInputAt = 0;
document.addEventListener('input', () => { lastInputAt = performance.now(); }, true);
function afterTyping(fn, quiet = 1000) {
  const wait = lastInputAt + quiet - performance.now();
  if (wait > 0) return setTimeout(() => afterTyping(fn, quiet), wait);
  fn();
}
// ───────── 입력 지연 측정 (설정 → 진단) ─────────
// 키를 누른 순간(이벤트 시각) → 그 입력이 화면에 그려질 때까지를 잰다. 그사이 메인 스레드를 막은 일은 단계별로 모으고,
// 70ms 넘게 멈춘 구간은 그때 돈 단계와 함께 남긴다. 상태줄의 ⌨ 를 누르면 리포트를 복사 (다른 기기에서 원인을 찾을 때)
const perf = { on: false, keys: [], phases: new Map(), recent: [], gaps: [], tick: 0, timer: 0, wrapped: null };
function perfAdd(name, t0) {
  if (!perf.on) return;
  const now = performance.now(), d = now - t0, p = perf.phases.get(name) || { n: 0, sum: 0, max: 0 };
  p.n++; p.sum += d; p.max = Math.max(p.max, d); perf.phases.set(name, p);
  perf.recent.push({ name, end: now, d }); if (perf.recent.length > 400) perf.recent.splice(0, 200);
}
const PERF_FNS = { renderTree: '트리', drawGit: 'git 목록', computeGitMarks: 'git 표시', drawRecent: '최신 문서', renderTabs: '탭', renderToolbar: '툴바', validate: '상태줄 검사',
  mdApply: '미리보기 반영', mdRenderFull: '미리보기 전체', runFileFind: '찾기 표시', syncTab: '외부 변경 확인', renderContent: '화면 다시 만들기', onFsFlush: '파일 감시 반영', saveNow: '저장(동기 부분)', updatePreview: '미리보기 예약' };
function perfSet(on) {
  perf.on = on; const b = $('#st-perf'); b.hidden = !on; clearInterval(perf.timer);
  if (on) {
    Object.assign(perf, { keys: [], phases: new Map(), recent: [], gaps: [], tick: performance.now() });
    perf.wrapped ||= Object.fromEntries(Object.keys(PERF_FNS).filter((n) => typeof window[n] === 'function').map((n) => [n, window[n]]));
    for (const [n, f] of Object.entries(perf.wrapped)) window[n] = function (...a) { const t0 = performance.now(); try { return f.apply(this, a); } finally { perfAdd(PERF_FNS[n], t0); } };
    perf.timer = setInterval(() => {   // 메인 스레드가 멈춘 구간 찾기 (WebKit 에는 longtask 관찰이 없어 직접)
      const now = performance.now(), gap = now - perf.tick; perf.tick = now;
      if (gap > 70) perf.gaps.push({ at: now, d: gap, what: perf.recent.filter((x) => x.end > now - gap && x.d > 3).map((x) => `${x.name} ${Math.round(x.d)}`) });
      if (perf.gaps.length > 50) perf.gaps.shift();
    }, 20);
    b.textContent = '⌨ 측정 중'; b.title = '입력 지연 측정 중 — 클릭: 리포트 복사';
  } else if (perf.wrapped) for (const [n, f] of Object.entries(perf.wrapped)) window[n] = f;
}
document.addEventListener('keydown', (e) => {
  if (!perf.on || e.metaKey || e.ctrlKey) return;
  const start = performance.now(), t0 = e.timeStamp > 0 && e.timeStamp <= start ? e.timeStamp : start;
  requestAnimationFrame(() => setTimeout(() => {   // 다음 프레임이 그려진 직후
    const k = { total: performance.now() - t0, wait: start - t0, ime: e.isComposing || e.keyCode === 229 };
    perf.keys.push(k); if (perf.keys.length > 2000) perf.keys.shift();
    const b = $('#st-perf'), ms = Math.round(k.total); b.textContent = `⌨ ${ms}ms`; b.classList.toggle('slow', ms > 50);
  }, 0));
}, true);
function perfReport() {
  const q = (arr, p) => { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]); };
  const tot = perf.keys.map((k) => k.total), wait = perf.keys.map((k) => k.wait), t = cur(), ta = edTa();
  const lines = [
    `shooting-star 입력 지연 측정 — 키 ${perf.keys.length}개 (한글 조합 중 ${perf.keys.filter((k) => k.ime).length})`,
    `환경: ${navigator.userAgent.replace(/^Mozilla\/5\.0 /, '')} · 코어 ${navigator.hardwareConcurrency || '?'} · 워커 ${mdWorker ? '사용' : mdWorker === false ? '실패' : '아직'} · md-fix ${typeof mdFixSource === 'function' ? 'O' : 'X'}`,
    t ? `문서: ${t.path.split('/').pop()} ${(t.content.length / 1024).toFixed(0)}KB ${t.content.split('\n').length}줄 · 모드 ${t.mode} · 줄바꿈 ${state.wrap ? '켬' : '끔'} · 편집기 ${ta ? ta.clientWidth + '×' + ta.clientHeight : '-'} · 작업 폴더 트리 ${$('#tree')?.childElementCount || 0}행` : '문서 없음',
    `키 → 화면: 중앙 ${q(tot, 0.5)}ms · 90% ${q(tot, 0.9)}ms · 최대 ${q(tot, 1)}ms   (키 이벤트가 처리되기까지 기다린 시간: 중앙 ${q(wait, 0.5)}ms · 최대 ${q(wait, 1)}ms)`,
    '단계별 (횟수 · 합계 · 최대):',
    ...[...perf.phases].sort((a, b) => b[1].sum - a[1].sum).map(([n, p]) => `  ${n}: ${p.n}회 · ${Math.round(p.sum)}ms · 최대 ${Math.round(p.max)}ms`),
    `70ms 넘게 멈춤: ${perf.gaps.length}회`,
    ...perf.gaps.slice().sort((a, b) => b.d - a.d).slice(0, 10).map((g) => `  ${Math.round(g.d)}ms ← ${g.what.join(', ') || '(우리 코드 밖: 브라우저 배치·그리기 / 다른 일)'}`),
  ];
  return lines.join('\n');
}
$('#st-perf').onclick = () => { const r = perfReport(); copy(r, '입력 지연 리포트 복사됨'); uiAlert(r); };   // 화면에서 바로 읽을 수 있게 창으로도
let fsTimer, fsPend = null;
function onFsEvent(d0) { // d0: { paths, all } — 미루는 동안 들어온 이벤트는 합친다
  fsPend ||= { all: false, paths: new Set() };
  if (d0.all) fsPend.all = true; else for (const p of d0.paths) fsPend.paths.add(p);
  clearTimeout(fsTimer);
  fsTimer = setTimeout(() => afterTyping(() => { if (fsPend) onFsFlush(); }), 150);
}
function onFsFlush() {
  const d = { all: fsPend.all, paths: [...fsPend.paths] }; fsPend = null;
  (async () => {
    if (d.all) childrenCache.clear(); else for (const p of d.paths) { childrenCache.delete(dirOf(p)); childrenCache.delete(p); }
    if (state.filter) await fetchFilterDirs();
    renderTree();
    const set = d.all ? null : new Set(d.paths);
    for (const t of state.tabs) {
      if (t.kind === 'run' || t.kind === 'sql' || t.kind === 'sqlview' || t.kind === 'history' || t.kind === 'wikidir') continue;
      if (t.kind === 'gallery') { if (d.all && t.path === state.active) galRefresh(t); continue; }   // 갤러리는 따로 감시한다 (창으로 돌아오면 다시 읽기)
      if (t.kind === 'diff') { t.stale = true; if (t.path === state.active) renderContent(); continue; }   // 열려 있는 diff 는 다시 계산
      if (t.kind === 'image') { if (set) { if (set.has(t.path)) imgReload(t); } else imgCheck(t); continue; }
      if (t.kind === 'file') { if (set?.has(t.path)) { t.ver = Date.now(); if (t.path === state.active) renderContent(); } continue; }   // 이미지가 바뀌면 다시 불러온다 (창으로 돌아올 때는 정말 바뀌었을 때만)
      if (!isMemo(t.path) && !isExt(t.path) && (!set || set.has(t.path))) syncTab(t);
    }
    if (isMemo(state.active) || isExt(state.active)) syncTab(cur());
    refreshMemos(); refreshGit(); loadRecentSoon();
    if (d.all || d.paths.some((p) => wikiTouched(p))) loadWikiSoon();
  })();
}
function connectEvents() {
  if (typeof EventSource === 'undefined') return;
  const es = new EventSource('/api/events?root=' + encodeURIComponent(state.root)); let first = true;
  es.onmessage = (e) => { try { onFsEvent(JSON.parse(e.data)); } catch {} };
  es.addEventListener('dblogin', (e) => { try { dbLoginNotice(JSON.parse(e.data)); } catch {} });
  es.onopen = () => { if (!first) onFsEvent({ all: true, paths: [] }); first = false; };   // 서버가 재시작되어 다시 연결되면 전체 동기화
}
// 다른 앱을 쓰다 돌아오면 파일을 다시 읽는다 (감시가 놓친 변경 대비). 여러 신호가 한꺼번에 와도 한 번만 실행.
let lastActivate = 0;
function onActivate() {
  if (document.hidden || Date.now() - lastActivate < 400) return;
  lastActivate = Date.now(); onFsEvent({ all: true, paths: [] }); clipCheck();   // git 상태는 서버 캐시 (감시가 .git 변경까지 본다)   // 다른 앱에서 복사했으면 복사 표시를 지운다
  if (runUi.dir) loadRun();   // Run 폴더 감시가 놓친 변경 대비
}
window.addEventListener('focus', onActivate);
document.addEventListener('visibilitychange', onActivate);
window.addEventListener('pageshow', onActivate);
window.onNativeActivate = onActivate;   // macOS 앱 껍데기에서 호출

// ───────── 렌더링 ─────────
function renderAll() { renderTabs(); renderToolbar(); renderContent(); renderTree(); validate(); drawConsoles(); }
function renderChrome() { renderTabs(); renderToolbar(); renderTree(); validate(); drawConsoles(); }

function renderTabs() {
  const box = $('#tabs');
  for (const t of state.tabs) t._uiKey = undefined;   // 다시 그렸으니 syncDirtyUi 가 다음 입력에서 한 번 더 확인하게
  box.replaceChildren(...state.tabs.map((t) => {
    const x = el('span', { className: 'x', title: '닫기 (⌘W)' });
    x.onclick = (e) => { e.stopPropagation(); closeTab(t.path); };
    const tab = el('div', { className: 'tab' + (t.path === state.active ? ' active' : '') + (dirty(t) ? ' dirty' : '') + (t.conflict ? ' conflict' : '') + (t.missing ? ' missing' : '') + (t.preview ? ' preview' : ''), title: (t.kind === 'gallery' ? `이미지: ${t.dir}` + (t.preview ? '\n트리에서 연 미리보기 탭 — 트리에서 다른 폴더를 누르면 이 탭에서 바뀝니다' : '') : t.kind === 'diff' ? `${t.repoName}: ${t.file} — 변경 내용` : t.kind === 'history' ? histTitle(t) : t.kind === 'run' ? `Run: ${t.name}` : t.kind === 'sql' ? `SQL: ${t.connName}` : t.kind === 'sqlview' ? `저장된 쿼리: ${t.q.path}` : t.kind === 'wikidir' ? t.key || state.root : t.path) + (t.conflict ? '  — 외부에서도 수정됨' : '') + (t.missing ? '  — 삭제/이동됨' : '') },
      el('span', { textContent: t.kind === 'gallery' ? '🖼 ' + (t.dir.split('/').pop() || '/') : isMemo(t.path) ? (memoTitle(t.content) || '새 메모') : t.kind === 'diff' ? t.file.split('/').slice(state.tabs.some((o) => o !== t && o.kind === 'diff' && o.file.split('/').pop() === t.file.split('/').pop()) ? -2 : -1).join('/') + ' (diff)' : t.kind === 'history' ? histLabel(t) : t.kind === 'run' ? '▶ ' + t.name : t.kind === 'sql' ? '🗄 ' + t.connName + (t.n > 1 ? ' #' + t.n : '') : t.kind === 'sqlview' ? '★ ' + t.q.name : wikiTitle(t) || t.path.split('/').pop() }), x);
    tab.onclick = () => { flushAll(); state.active = t.path; state.selected = t.kind === 'gallery' ? '' : t.path; persistTabs(); renderAll(); };
    if (!isDrop(t.path) && !['diff', 'history', 'run', 'sql', 'sqlview', 'wikidir'].includes(t.kind)) dragOut(tab, t.path);   // 파일이 아닌 탭은 뺀다
    tab.onauxclick = (e) => e.button === 1 && closeTab(t.path);
    tab.oncontextmenu = (e) => { // 탭 우클릭: 닫기 / 다른 탭 모두 닫기 / 오른쪽 탭 모두 닫기 / 모두 닫기
      e.preventDefault();
      const idx = state.tabs.indexOf(t), others = state.tabs.filter((x) => x !== t).map((x) => x.path), right = state.tabs.slice(idx + 1).map((x) => x.path);
      const FM = state.platform === 'darwin' ? 'Finder' : '파일 관리자';
      showMenu(e.clientX, e.clientY, [
        ['닫기', () => closeTab(t.path)],
        ['다른 탭 모두 닫기', () => closeTabs(others), others.length ? '' : 'disabled'],
        ['오른쪽 탭 모두 닫기', () => closeTabs(right), right.length ? '' : 'disabled'],
        ['모두 닫기', () => closeTabs(state.tabs.map((x) => x.path))],
        '-',
        ...(isDrop(t.path) || t.kind === 'wikidir' ? [] : [['경로 복사', () => copy(absOf(t.path), '전체 경로 복사됨')]]),
        ...(isMemo(t.path) || isExt(t.path) || isDrop(t.path) || t.kind === 'wikidir' ? [] : isGal(t.path) ? [[`${FM}에서 열기`, () => revealPath('@ext' + t.dir, 'reveal')]] : [[`${FM}에서 보기`, () => revealPath(t.path, 'reveal')]]),
        ...(gitable(t) ? ['-', ['Git', null, '', gitMenu({ path: t.path, isDir: false })]] : t.kind === 'history' ? ['-', ['Git 히스토리 새로고침', () => histReload(t)]] : []),
      ].map((it) => (it === '-' ? ['-'] : it)));
    };
    return tab;
  }));
  box.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  navSync();   // 뒤로/앞으로 기록
  document.title = (cur() ? (cur().kind === 'history' ? histLabel(cur()) : cur().kind === 'diff' ? cur().file.split('/').pop() + ' (diff)' : cur().kind === 'sqlview' ? cur().q.name : cur().kind === 'sql' ? cur().connName : wikiTitle(cur()) || cur().path.split('/').pop()) + (dirty(cur()) ? ' ●' : '') + ' — ' : '') + 'shooting-star';
}

function btn(label, title, onclick, cls = '') {
  return el('button', { textContent: label, title, onclick, className: cls });
}
function renderToolbar() {
  const bar = $('#toolbar'); const t = cur();
  drawPath(t);   // 전체 경로는 하단 상태바에 표시
  drawWikiBar(); markWiki();
  if (!t) { bar.replaceChildren(); return; }
  if (t.kind === 'wikidir') { bar.replaceChildren(); return; }
  if (t.kind === 'run' || t.kind === 'sql' || t.kind === 'sqlview') { bar.replaceChildren(el('span', { className: 'path' })); return; }
  if (t.kind === 'gallery') {
    const d = t.g?.data, FM = state.platform === 'darwin' ? 'Finder' : '파일 관리자', sort = galSort(), names = store.get('galNames', true);
    const up = btn('↑ 상위', '상위 폴더 (Backspace)', () => d?.parent && galGo(t, d.parent)); up.disabled = !d?.parent;
    const size = el('input', { type: 'range', min: 100, max: 480, step: 10, value: store.get('galH', 220), title: '썸네일 크기', className: 'gal-size' });
    size.oninput = () => { store.set('galH', +size.value); galRelayout(t); };
    bar.replaceChildren(el('span', { className: 'path' }), up,
      el('span', { className: 'seg' }, ...[['name', '이름', ['이름순 (ㄱ→ㅎ)', '이름 거꾸로 (ㅎ→ㄱ)'], '↑↓'], ['new', '최신', ['최신 먼저', '오래된 것 먼저'], '↓↑']].map(([m, label, tips, arrows]) => { // 켜진 것을 다시 누르면 방향이 바뀐다
        const on = sort.by === m, r = +sort.rev;
        return btn(on ? `${label} ${arrows[r]}` : label, on ? `폴더·파일: ${tips[r]} — 다시 누르면 ${tips[1 - r]}` : `폴더·파일: ${tips[0]}`, () => { store.set('galSort', m); store.set('galSortRev', on && !sort.rev); galBuild(t); renderToolbar(); }, on ? 'on' : '');
      })),
      el('span', { className: 'sep' }), size,
      btn('파일 이름', '파일 이름 표시', () => { store.set('galNames', !names); t.g?.dom.classList.toggle('nonames', names); renderToolbar(); }, names ? 'on' : ''),
      el('span', { className: 'sep' }),
      btn('경로', '폴더 경로 복사', () => copy(t.dir, '전체 경로 복사됨')),
      btn(FM, `${FM}에서 열기`, () => revealPath('@ext' + t.dir, 'reveal')),
      btn('↻', '다시 불러오기', () => galLoad(t)));
    return;
  }
  if (t.kind === 'history') return histToolbar(t, bar);
  if (t.kind === 'diff') {
    const seg = el('span', { className: 'seg' }, ...MODES.diff.map(([m, label]) => btn(label, '', () => { t.mode = m; store.set('diffMode', m); renderToolbar(); renderContent(); }, t.mode === m ? 'on' : '')));
    bar.replaceChildren(el('span', { className: 'path' }), seg, diffWrapBtn(renderContent), el('span', { className: 'sep' }),
      ...(t.rel && !t.gone ? [btn('파일 열기', '이 파일을 편집기로 열기', () => openFile(t.rel, isHtml(t.rel) ? 'edit' : undefined))] : []),
      btn('새로고침', '변경 내용 다시 계산', () => loadDiff(t)));
    return;
  }
  if (t.kind === 'file') {
    const FM = state.platform === 'darwin' ? 'Finder' : '파일 관리자', canOpen = !isDrop(t.path);
    bar.replaceChildren(el('span', { className: 'path' }),
      btn('경로', '경로 복사 (Shift: 절대경로)', (e) => copy(isMemo(t.path) || isExt(t.path) || e.shiftKey ? absOf(t.path) : t.path, '경로 복사됨')),
      ...(canOpen ? [btn('기본 앱으로 열기', '이 파일을 기본 앱으로 열기 (엑셀·워드 등에서 편집)', () => revealPath(t.path, 'open')), btn(`${FM}에서 보기`, `${FM}에서 이 파일 위치 보기`, () => revealPath(t.path, 'reveal'))] : []),
      btn('↻', '다시 불러오기', () => reload()));
    return;
  }
  if (t.kind === 'image') {
    bar.replaceChildren(el('span', { className: 'path' }),
      ...(isDrop(t.path) ? [] : [btn('경로', '경로 복사 (Shift: 절대경로)', (e) => copy(isExt(t.path) || e.shiftKey ? absOf(t.path) : t.path, '경로 복사됨'))]),
      btn('맞춤', '화면에 맞춤 (0)', () => imgCmd('fit')), btn('100%', '원본 크기 (1)', () => imgCmd('actual')), btn('전체화면', '전체화면 (F)', () => imgCmd('fs')));
    return;
  }
  const items = [el('span', { className: 'path' })];
  const modes = MODES[t.kind];
  if (modes.length > 1) {
    const seg = el('span', { className: 'seg' }, ...modes.map(([m, label]) =>
      btn(label, '', () => { t.mode = m; t.blame = null; persistTabs(); renderToolbar(); renderContent(); }, t.mode === m && !t.blame ? 'on' : '')));
    items.push(seg, el('span', { className: 'sep' }));
  }
  if (t.blame) items.push(btn('Blame ✕', 'Blame 끄기 (Esc) — 줄마다 마지막으로 바꾼 커밋', () => toggleBlame(t.path), 'on'), el('span', { className: 'sep' }));
  items.push(
    btn('복사', '전체 내용 복사', () => copy(t.content, '전체 복사됨')),
    btn('경로', '경로 복사 (Shift: 절대경로)', (e) => copy(isMemo(t.path) || isExt(t.path) || e.shiftKey ? absOf(t.path) : t.path, '경로 복사됨')),
    ...(t.kind === 'md' && (t.mode === 'edit' || t.mode === 'split' || t.mode === 'smart') ? [btn('📎 첨부', '이미지·파일 첨부 — 붙여넣기·끌어놓기도 됩니다 (문서가 속한 git repo 의 .ss/assets/images · files 날짜 폴더에 저장)', pickFiles)] : []),
    btn('✨ Prettify', '정리/포맷 (⌘⌥L)', prettify),
  );
  if (t.kind === 'json') items.push(btn('Minify', 'JSON 압축', minify));
  items.push(
    el('span', { className: 'sep' }),
    btn('줄바꿈', '자동 줄바꿈', () => { state.wrap = !state.wrap; store.set('wrap', state.wrap); renderToolbar(); renderContent(); }, state.wrap ? 'on' : ''),
    btn('↻', '다시 불러오기', () => reload()),
    btn(dirty(t) ? '저장 ●' : '저장', '저장 (⌘S)', () => save(), dirty(t) ? 'on' : ''),
  );
  bar.replaceChildren(...items);
}

// textarea 내용을 undo 가능하게 교체
function replaceEditor(text) {
  const ta = edTa(); const t = cur();
  if (ta) {
    ta.focus(); ta.select();
    if (!document.execCommand('insertText', false, text)) { ta.value = text; ta.dispatchEvent(new Event('input')); }
    t.content = ta.value;
  } else t.content = text;
}
function prettify() {
  const t = cur(); if (!t || !PRETTIFY[t.kind]) return;
  try {
    const out = PRETTIFY[t.kind](t.content, t.path);
    if (out === t.content) return toast('이미 정리됨');
    replaceEditor(out);
    if (t.kind === 'yaml') toast('정리됨 (YAML 주석은 제거될 수 있음, ⌘Z로 되돌리기)');
    else toast('정리됨');
    renderChrome(); if (t.mode !== 'edit' && t.mode !== 'split') renderContent();
  } catch (e) { setStatus('Prettify 실패: ' + e.message, 'err'); toast('Prettify 실패'); }
}
function minify() {
  const t = cur();
  try { replaceEditor(JSON.stringify(JSON.parse(stripJsonc(t.content))) + '\n'); renderChrome(); toast('압축됨'); }
  catch (e) { setStatus('Minify 실패: ' + e.message, 'err'); }
}

function validate() {
  const t = cur(); const pos = $('#st-pos'); pos.textContent = '';
  if (t && (t.kind === 'run' || t.kind === 'sql' || t.kind === 'sqlview' || t.kind === 'wikidir')) return setStatus('');
  if (t && t.kind === 'gallery') {
    const d = t.g?.data, s = t.g?.tileList[t.g.sel]?._it, many = t.g?.picked.size > 1 ? galPicked(t) : null;
    const selTxt = many ? `${many.length}장 선택 · ${fmtSize(many.reduce((a, x) => a + x._it.size, 0))}` : s && t.g.picked.has(s.name) ? `${s.name}${s.w ? `  ${s.w}×${s.h}` : ''}  ${fmtSize(s.size)}` : '';
    return setStatus(d ? [`이미지 ${d.total.toLocaleString()}장`, d.dirs.length ? `폴더 ${d.dirs.length}` : '', d.others ? `기타 파일 ${d.others}` : '', selTxt].filter(Boolean).join(' · ') : '');
  }
  if (t && t.kind === 'diff') return setStatus(t.stat || '');
  if (t && t.kind === 'history') return setStatus(histStatus(t));
  if (t?.kind === 'file' && SHEET_EXT.has(extOf(t.path))) return;   // 엑셀 뷰어가 상태줄을 채운다
  if (!t || t.kind === 'image' || t.kind === 'file') return setStatus('');
  let msg = '', cls = 'ok';
  try {
    if (t.kind === 'json') { JSON.parse(stripJsonc(t.content)); msg = '✓ valid JSON'; }
    else if (t.kind === 'yaml') { jsyaml.loadAll(t.content); msg = '✓ valid YAML'; }
    else if (t.kind === 'jsonl') {
      t.content.split('\n').forEach((l, i) => { if (l.trim()) try { JSON.parse(l); } catch (e) { throw new Error(`line ${i + 1}: ${e.message}`); } });
      msg = '✓ valid JSONL';
    } else if (t.kind === 'csv') {
      const rows = parseCSV(t.content, detectDelim(t.content, t.path)); msg = `${rows.length.toLocaleString()} rows × ${rows[0]?.length || 0} cols`; cls = '';
    } else { msg = ''; cls = ''; }   // 일반 텍스트/마크다운은 줄 수 표시 안 함 (경로를 하단에 표시)
  } catch (e) { msg = '✗ ' + e.message.split('\n')[0]; cls = 'err'; }
  setStatus(msg, cls);
  pos.textContent = `${(new Blob([t.content]).size / 1024).toFixed(1)} KB`;
}

// 편집기/미리보기 화면은 탭마다 메모리에 두고 다시 붙인다: 탭을 오갈 때 다시 그리지 않고, 스크롤·커서·실행 취소 기록도 그대로
function viewKey(t) { return `${t.kind}|${t.mode}|${state.wrap ? 1 : 0}`; }
function viewSave(box) {   // 화면에서 떼기 전에 스크롤·선택 위치를 기억
  const v = box._owner?._view; if (!v || box.firstChild !== v.panes[0]) return;
  const ta = paneTa(v.panes[0]), pv = v.panes.find((x) => x.id === 'preview');
  v.pos = { ta: ta && { top: ta.scrollTop, left: ta.scrollLeft, a: ta.selectionStart, b: ta.selectionEnd, focus: !!ta.hasFocus }, pv: pv?.scrollTop };
}
function viewRestore(v) {
  const p = v.pos; if (!p) return;
  const ta = paneTa(v.panes[0]), pv = v.panes.find((x) => x.id === 'preview');
  if (ta && p.ta) { ta.scrollTop = p.ta.top; ta.scrollLeft = p.ta.left; try { ta.setSelectionRange(p.ta.a, p.ta.b); } catch {} if (p.ta.focus) ta.focus({ preventScroll: true }); }
  if (pv && p.pv != null) pv.scrollTop = p.pv;
}
// 화면을 들고 있는 탭은 최근 VIEW_KEEP 개까지 (그보다 오래된 탭은 다시 열 때 새로 그린다)
const VIEW_KEEP = 10; let viewLru = [];
function viewTouch(t) {
  viewLru = [t, ...viewLru.filter((x) => x !== t && state.tabs.includes(x))];
  for (const x of viewLru.splice(VIEW_KEEP)) { x._view = null; if (x.kind === 'gallery') galDispose(x); }
}
function renderContent() {
  const box = $('#content'); const t = cur();
  for (const x of state.tabs) if (x !== t) x.closeAc?.();
  setTimeout(fsCheck, 0);
  viewSave(box); box._owner = t;
  if (t?.kind !== 'gallery') galUnwatch();   // 갤러리 폴더 감시는 보이는 동안만
  if (!t) { box.replaceChildren(EMPTY); return; }
  if (t.kind === 'gallery') { viewTouch(t); const v = galleryView(t); if (box.firstChild !== v || box.childNodes.length !== 1) box.replaceChildren(v); validate(); return; }   // 같은 화면이면 다시 붙이지 않는다 (스크롤 유지)
  if (t.kind === 'image') { box.replaceChildren(imageViewer(t)); validate(); return; }
  if (t.kind === 'file') { box.replaceChildren(fileViewer(t)); validate(); return; }
  if (t.kind === 'run') { const fresh = !t.dom; box.replaceChildren(runView(t)); if (!fresh) t.refreshWhere?.(); validate(); if (fb.open) { placeFindBar(); runFileFind(true); } return; }
  if (t.kind === 'sql') { lastSql = t.path; box.replaceChildren(sqlView(t)); validate(); return; }
  if (t.kind === 'sqlview') { box.replaceChildren(savedView(t)); validate(); return; }
  if (t.kind === 'wikidir') { box.replaceChildren(wikiDirView(t)); validate(); return; }
  if (t.kind === 'history') { const v = historyView(t); if (box.firstChild !== v || box.childNodes.length !== 1) { box.replaceChildren(v); histRestoreScroll(t); } validate(); if (fb.open) { placeFindBar(); runFileFind(true); } return; }
  if (t.blame) { box.replaceChildren(blameView(t)); validate(); if (fb.open) { placeFindBar(); runFileFind(true); } return; }
  if (t.kind === 'diff') { box.replaceChildren(diffView(t)); validate(); if (fb.open) { placeFindBar(); runFileFind(true); } return; }
  viewTouch(t);
  const v0 = t._view;
  if (v0 && t.mode !== 'smart' && v0.key === viewKey(t) && v0.content === t.content) {   // 그대로 다시 붙인다
    if (box.firstChild !== v0.panes[0] || box.childNodes.length !== v0.panes.length) {   // 이미 붙어 있으면 건드리지 않는다
      box.replaceChildren(...v0.panes); viewRestore(v0);
      edTa()?.dispatchEvent(new Event('scroll'));   // 줄번호·강조 레이어 스크롤 맞추기
    }
    validate();
    if (fb.open) { placeFindBar(); runFileFind(true); }
    return;
  }
  t._view = null;
  const panes = [];
  const editor = () => {
    // CodeMirror 편집기 (cm-editor.js): 보이는 줄만 그린다. 같은 탭의 이전 편집기가 있으면 실행 취소 기록·선택을 이어받는다
    const lang = langOf(t.path);
    const upd = () => {   // 줄·칸 위치
      const st = ta.view.state, p = st.selection.main.head, l = st.doc.lineAt(p);
      $('#st-pos').textContent = `Ln ${l.number}, Col ${p - l.from + 1}`;
    };
    const ta = cmEditor({
      doc: t.content, lang: t.content.length < 5e6 ? lang : null, wrap: state.wrap, prev: t._cm,
      onChange: () => {
        const t0 = performance.now();
        t.content = ta.value; if (t._view) t._view.content = t.content;
        syncDirtyUi(t); validateSoon(); updatePreview();
        if (fb.open) { clearTimeout(fb.timer); fb.timer = setTimeout(() => runFileFind(false), 120); }
        autosave(t);   // 입력을 멈추면 자동 저장 (설정)
        perfAdd('입력 처리', t0);
      },
      onSelect: () => { if (ta.hasFocus) upd(); },
    });
    t._cm = ta;
    ta.addEventListener('keydown', (e) => {
      if (t.kind === 'md' && listEnter(e, ta)) return;
      if (indentKey(e, ta, t.kind === 'md')) return;
      if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); ta.insert('  '); }
      else if (e.key === 'Escape' && fb.open) { e.preventDefault(); closeFileFind(); }
    });
    ta.view.contentDOM.addEventListener('focus', upd);
    ta.addEventListener('click', (e) => {   // ⌘+클릭 (Windows/Linux 는 Ctrl+클릭) = 코드 이동
      if (e.button || !(IS_MAC ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey || !codeFam(t)) return;
      const p = ta.view.posAtCoords({ x: e.clientX, y: e.clientY }); if (p != null) { e.preventDefault(); goSymbol(ta, p); }
    });
    if (t.kind === 'md') { // 이미지·파일 붙여넣기 / 끌어놓기 → 첨부
      ta.addEventListener('paste', (e) => {
        if (pasteLink(e, ta)) return;
        const files = clipFiles(e); if (!files.length) return;
        e.preventDefault(); attachFiles(files);
      });
      ta.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
      ta.addEventListener('drop', (e) => {
        const all = dropFiles(e); if (!all.length) return;   // 선택한 텍스트를 끌어놓는 경우는 기본 동작
        e.preventDefault(); attachFiles(all);
      });
    }
    return el('div', { className: 'pane' }, el('div', { className: 'ed' }, ta.view.dom));
  };
  if (t.mode === 'edit') panes.push(editor());
  else if (t.mode === 'smart' && t.kind === 'md') panes.push(smartEditor(t));
  else if (t.mode === 'split') panes.push(editor(), el('div', { className: 'pane', id: 'preview' }));
  else panes.push(el('div', { className: 'pane', id: 'preview' }));
  box.replaceChildren(...panes);
  if (t.mode !== 'smart') t._view = { key: viewKey(t), content: t.content, panes };
  const ed = edTa(); if (ed) { ed.parentElement.style.overflow = 'hidden'; ed.view.requestMeasure(); }
  if (t.mode === 'split' && t.kind === 'md' && ed) splitSync(ed, $('#preview'));
  updatePreview();
  validate();
  if (fb.open) { placeFindBar(); runFileFind(true); }   // 탭/모드가 바뀌어도 검색 유지
}
// 키 입력마다 탭·툴바를 통째로 다시 만들지 않는다: '저장 안 됨' 상태(메모는 제목도)가 바뀔 때만
function syncDirtyUi(t) {
  const d = dirty(t), key = d + '|' + (isMemo(t.path) ? memoTitle(t.content) : '');
  if (t._uiKey === key) return;
  renderTabs(); renderToolbar();
  t._uiKey = key;   // renderTabs 가 모든 탭의 _uiKey 를 지우므로 그린 뒤에 기억한다 (먼저 기억하면 키마다 탭·툴바를 통째로 다시 만들었다)
  $('#tree')?.querySelector(`.row[data-path="${CSS.escape(t.path)}"]`)?.classList.toggle('dirty', d);
}
let validateT;
const validateSoon = () => { clearTimeout(validateT); validateT = setTimeout(validate, 150); };   // JSON/YAML 검사·크기 계산은 입력이 잠깐 멈추면

// ───────── 마크다운 분할 보기: 스크롤 동기화 + 편집 중인 곳 따라가기 ─────────
function splitSync(ta, pv) {
  if (!pv) return;
  const nLines = () => ta.view.state.doc.lines + 1;
  const maxScroll = (n) => Math.max(1, n.scrollHeight - n.clientHeight);
  const yOf = (a) => a.e.getBoundingClientRect().top - pv.getBoundingClientRect().top + pv.scrollTop;
  const lineToY = (L) => {   // 원문 줄(소수 가능) → 미리보기 y
    const an = pv._anchors; if (!an?.length) return null;
    const ys = an.map(yOf); ys[0] = 0; let i = an.length - 1; while (i > 0 && an[i].line > L) i--;   // 첫 요소 = 스크롤 0 (위쪽 여백 포함)
    const l0 = an[i].line, l1 = i + 1 < an.length ? an[i + 1].line : nLines(), y0 = ys[i], y1 = i + 1 < an.length ? ys[i + 1] : pv.scrollHeight;
    return y0 + Math.min(1, Math.max(0, (L - l0) / Math.max(1, l1 - l0))) * (y1 - y0);
  };
  const yToLine = (y) => {
    const an = pv._anchors; if (!an?.length) return null;
    const ys = an.map(yOf); ys[0] = 0; let i = an.length - 1; while (i > 0 && ys[i] > y) i--;
    const l0 = an[i].line, l1 = i + 1 < an.length ? an[i + 1].line : nLines(), y0 = ys[i], y1 = i + 1 < an.length ? ys[i + 1] : pv.scrollHeight;
    return l0 + Math.min(1, Math.max(0, (y - y0) / Math.max(1, y1 - y0))) * (l1 - l0);
  };
  const taLine = () => ta.topLine();   // 편집기 맨 위 줄 (줄바꿈으로 접힌 줄 높이까지 반영)
  const mute = new Map();   // 프로그램이 스크롤을 바꾼 직후, 그쪽에서 생기는 scroll 이벤트는 무시 (되먹임 방지)
  const put = (node, v) => { v = Math.max(0, v); if (Math.abs(node.scrollTop - v) < 1) return; mute.set(node, performance.now() + 90); node.scrollTop = v; };
  const muted = (node) => performance.now() < (mute.get(node) || 0);
  ta.addEventListener('scroll', () => {
    if (muted(ta)) return;
    const y = lineToY(taLine());
    put(pv, ta.scrollTop >= maxScroll(ta) - 1 ? maxScroll(pv) : y != null ? y : (ta.scrollTop / maxScroll(ta)) * maxScroll(pv));
  });
  pv.addEventListener('scroll', () => {
    if (muted(pv)) return;
    const L = pv.scrollTop >= maxScroll(pv) - 1 ? null : yToLine(pv.scrollTop);
    if (L == null) return put(ta, (pv.scrollTop / maxScroll(pv)) * maxScroll(ta));
    put(ta, ta.lineTop(L));
  });
  // 커서가 있는 줄이 미리보기에서 안 보이면 그 위치로 스크롤
  const follow = () => {
    if (!ta.hasFocus) return;
    const L = ta.lineOf(ta.selectionStart) - 1, y = lineToY(L); if (y == null) return;
    const m = 40; if (y < pv.scrollTop + m || y > pv.scrollTop + pv.clientHeight - m) put(pv, y - pv.clientHeight / 3);
  };
  pv._sync = { follow };
  ta.addEventListener('keyup', (e) => { if (e.key.startsWith('Arrow') || e.key === 'PageUp' || e.key === 'PageDown' || e.key === 'Home' || e.key === 'End') follow(); });
  ta.addEventListener('click', follow);
}
// 미리보기를 다시 그릴 때 같은 주소의 <img> 는 이전 요소를 그대로 옮겨 쓴다 (다시 요청·디코딩하지 않아 깜빡이지 않는다)
function reuseImgs(oldRoot, doc) {
  const pool = new Map();
  for (const img of oldRoot.querySelectorAll('img')) { const k = img.getAttribute('src'); if (k) (pool.get(k) || pool.set(k, []).get(k)).push(img); }
  if (!pool.size) return;
  for (const img of doc.querySelectorAll('img')) {
    const old = pool.get(img.getAttribute('src'))?.shift(); if (!old) continue;
    for (const a of [...old.attributes]) if (!img.hasAttribute(a.name)) old.removeAttribute(a.name);
    for (const a of img.attributes) if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value);
    img.replaceWith(old);
  }
}
let previewTimer;
function updatePreview() {
  const t = cur(); const pv = $('#preview'); if (!t || !pv) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    try {
      if (t.mode === 'table') pv.replaceChildren(renderCSV(t));
      else if (t.kind === 'md') return renderMarkdownInto(pv, t, () => previewDone(t, pv));   // 워커가 변환하면 그 뒤에 마무리
      else if (t.mode === 'tree') pv.replaceChildren(renderObjTree(t));
    } catch (e) { pv.replaceChildren(el('pre', { className: 'tree', textContent: e.message, style: 'color:var(--err)' })); }
    previewDone(t, pv);
  }, t.mode === 'split' ? 120 : 0);
}
function previewDone(t, pv) {
  if (t.mode === 'split' && t.kind === 'md') { pv._anchors = pv.firstElementChild?._md?.anchors || null; }
  if (!pv.isConnected || cur() !== t) return;   // 그사이 다른 탭으로 갔으면 스크롤·찾기 표시는 건드리지 않는다
  if (pendingPvScroll != null) { pv.scrollTop = pendingPvScroll; pendingPvScroll = null; }   // 외부 변경으로 다시 그려도 보던 위치 유지
  else if (t.mode === 'split' && t.kind === 'md' && pv._sync) pv._sync.follow();           // 편집 중인 곳이 미리보기에서 보이게
  if (fb.open) runFileFind(false);   // 미리보기가 다시 그려지면 표시도 다시
}

// ───────── Markdown 뷰 ─────────
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
function resolveRel(base, href) {
  const parts = (base ? base.split('/') : []);
  for (const seg of href.split('/')) {
    if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}
const MD_ID = 'user-content-';
// 문서 안의 HTML 이 앱 화면을 건드리지 못하게: <style> 은 버리고, class 는 코드 언어 표시(language-*)만 남긴다
// (문서에 <div class="dlg-bg"> 나 <style>#sidebar{display:none}</style> 가 있으면 앱 전체가 가려지거나 깨졌다)
function mdSanitize(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ['style'] });
  tpl.content.querySelectorAll('[class]').forEach((n) => { const keep = [...n.classList].filter((c) => /^(language-|lang-)/.test(c)); if (keep.length) n.className = keep.join(' '); else n.removeAttribute('class'); });
  return tpl.innerHTML;
}
// ───────── 마크다운 미리보기: 입력 중에도 화면이 멈추지 않게 ─────────
// 문서 전체를 토큰으로 나누고 HTML 로 바꾸는 일은 워커(md-worker.js)가 한다. 화면은 워커가 돌려준 '바뀐 블록'의 HTML 만
// 정화·후처리하고, 기존 DOM 과 비교해 실제로 달라진 노드만 고친다 (목록 하나가 길어도 바뀐 항목만, 이미지는 그대로).
// 처음 그릴 때(탭을 열 때)는 빈 화면이 보이지 않게 직접 전부 그리고, 그 결과를 워커에도 알려 다음부터 비교 기준으로 쓰게 한다.
let mdWorker = null, mdSeq = 0;
const mdJobs = new Map();   // seq → { pv, t, key, done }
function mdWorkerGet() {
  if (mdWorker === null) {
    try {
      mdWorker = new Worker('md-worker.js');
      mdWorker.onmessage = (e) => mdApply(e.data);
      mdWorker.onerror = () => { mdWorker = false; const jobs = [...mdJobs.values()]; mdJobs.clear(); for (const j of jobs) { mdRenderFull(j.pv, j.t); j.done(); } };   // 워커를 못 쓰면 예전처럼 화면에서
    } catch { mdWorker = false; }
  }
  return mdWorker || null;
}
const mdKey = (t) => `${t.path}|${settings.mdBreaks !== false}`;
function mdState(pv, key) { const root = pv.firstElementChild, st = root?._md; return st && st.key === key && root.parentNode === pv && pv.childElementCount === 1 ? st : null; }
function renderMarkdownInto(pv, t, done = () => {}) {
  const key = mdKey(t), st = mdState(pv, key), w = mdWorkerGet();
  if (!w || !st) { mdRenderFull(pv, t); return done(); }
  for (const [s, j] of mdJobs) if (j.pv === pv) { mdJobs.delete(s); }   // 아직 안 온 이전 요청은 버린다 (최신 것만 반영)
  const seq = ++mdSeq; mdJobs.set(seq, { pv, t, key, done });
  w.postMessage({ seq, key, base: st.seq, text: t.content, breaks: settings.mdBreaks !== false });
}
// 화면에서 직접 전부 그린다 (처음 / 워커 없음). 워커에는 같은 원문을 알려 다음 비교의 기준으로 삼게 한다
function mdRenderFull(pv, t) {
  const breaks = settings.mdBreaks !== false; marked.setOptions({ gfm: true, breaks });
  const toks = mdFixTokens(marked.lexer(mdFixSource(t.content))), html = [], lines = [], raws = []; let line = 0;   // md-fix.js: 목록 안 코드 블록 등 보정
  for (const tk of toks) {
    if (tk.type !== 'space') { lines.push(line); raws.push(tk.raw); try { html.push(marked.parser(Object.assign([tk], { links: toks.links || {} }))); } catch { html.push(null); } }
    line += tk.raw.split('\n').length - 1;
  }
  const seq = ++mdSeq, key = mdKey(t), old = pv.firstElementChild, root = el('div', { className: 'md' }), atts = [];
  const blocks = html.map((h, i) => ({ line: lines[i], n: mdRawLines(raws[i]), nodes: mdBlockNodes(h, t, atts, raws[i]) }));
  for (const b of blocks) root.append(...b.nodes);
  if (old) reuseImgs(old, root);
  pv.replaceChildren(root); mdFinish(root, key, seq, blocks);
  if (atts.length) fillAttSizes(atts);
  if (mdWorker) mdWorker.postMessage({ seq, key, base: 0, text: t.content, breaks, prime: true });
}
function mdBlockNodes(h, t, atts, raw = '') {   // 워커/화면이 만든 블록 HTML → 정화·후처리한 노드들
  const box = el('div');
  if (h == null) box.textContent = raw; else { box.innerHTML = mdSanitize(h); mdPost(box, t, atts); }
  return [...box.childNodes];
}
const mdRawLines = (raw) => (raw || '').replace(/\s+$/, '').split('\n').length;   // 블록이 차지하는 원문 줄 수 (뒤의 빈 줄 제외)
function mdFinish(root, key, seq, blocks) {   // 블록 목록·스크롤 동기화용 위치(블록의 첫 요소 ↔ 원문 시작 줄)를 기억
  const anchors = [];
  blocks.forEach((b, i) => {
    const e = b.nodes.find((n) => n.nodeType === 1); if (!e) return; anchors.push({ e, line: b.line });
    // 빈 줄은 스마트 편집과 같게: 블록 사이 간격 = 파일의 빈 줄 수 (하나 = 한 줄 높이 = CSS 기본, 없으면 바로 붙이고 더 있으면 그 수만큼. 문서 맨 앞의 빈 줄도)
    const p = blocks[i - 1], blank = Math.max(0, p ? b.line - p.line - (p.n || 1) : b.line);
    if (blank !== (p ? 1 : 0)) e.style.marginTop = blank ? `calc(var(--lh) * ${blank})` : '0'; else e.style.removeProperty('margin-top');
    if (!e.getAttribute('style')) e.removeAttribute('style');
  });
  root._md = { key, seq, blocks, anchors };
}
function mdApply(r) {
  const j = mdJobs.get(r.seq); if (!j) return; mdJobs.delete(r.seq);
  const { pv, t, key, done } = j;
  try {
    if (r.error) throw new Error(r.error);
    const st = mdState(pv, key);
    if (!r.base || !st || st.seq !== r.base) { mdRenderFull(pv, t); return done(); }   // 기준이 어긋났으면 (그사이 다시 그림 등) 전부
    const root = pv.firstElementChild, prev = st.blocks, { a, b } = r, atts = [];
    const fresh = r.html.map((h, i) => mdBlockNodes(h, t, atts, r.raws[i]));
    if (atts.length) fillAttSizes(atts);   // 크기를 이미 알면 여기서 바로 채워진다 → 아래 비교에서 같은 노드로 남는다
    const old = prev.slice(a, prev.length - b), kept = [];
    if (old.length === fresh.length) { // 블록 수가 같으면 블록끼리 노드 단위로 비교해 달라진 곳만 고친다
      for (let i = 0; i < old.length; i++) kept.push(mdMorphList(root, old[i].nodes, fresh[i], mdNextNode(prev, a + i + 1)));
    } else {
      const ref = mdNextNode(prev, prev.length - b), gone = old.flatMap((x) => x.nodes);
      const tmp = el('div'); tmp.append(...fresh.flat()); const was = el('div'); was.append(...gone); reuseImgs(was, tmp);
      const kids = [...tmp.childNodes]; let k = 0; for (const f of fresh) kept.push(f.map(() => kids[k++]));
      const frag = document.createDocumentFragment(); frag.append(...kids); root.insertBefore(frag, ref);
    }
    const pb = (i) => (i < a ? prev[i] : i >= r.lines.length - b ? prev[prev.length - (r.lines.length - i)] : null);
    const blocks = r.lines.map((line, i) => ({ line, n: pb(i) ? pb(i).n : mdRawLines(r.raws[i - a]), nodes: pb(i) ? pb(i).nodes : kept[i - a] }));
    mdFinish(root, key, r.seq, blocks);
  } catch (e) { pv.replaceChildren(el('pre', { className: 'tree', textContent: e.message, style: 'color:var(--err)' })); }
  done();
}
const mdNextNode = (blocks, i) => { for (; i < blocks.length; i++) { const n = blocks[i].nodes.find((x) => x.parentNode); if (n) return n; } return null; };
// 노드 비교로 고치기: 같은 노드는 그대로 두고(이미지 다시 불러오지 않음), 태그가 같으면 속성·자식만 맞춘다
function mdMorph(o, n) {
  if (o.isEqualNode(n)) return o;
  if (o.nodeType === 3 && n.nodeType === 3) { o.data = n.data; return o; }
  if (o.nodeType !== 1 || o.nodeName !== n.nodeName || o.nodeName === 'IMG' || o.nodeName === 'INPUT') { o.replaceWith(n); return n; }
  for (const at of [...o.attributes]) if (!n.hasAttribute(at.name)) o.removeAttribute(at.name);
  for (const at of n.attributes) if (o.getAttribute(at.name) !== at.value) o.setAttribute(at.name, at.value);
  o.onclick = n.onclick;   // 후처리가 단 클릭 동작(링크 열기·복사)
  mdMorphKids(o, [...o.childNodes], [...n.childNodes], null);
  return o;
}
function mdMorphKids(parent, o, n, ref) {   // o: parent 안의 기존 노드들(연속), n: 새 노드들 → 앞뒤로 같은 것은 두고 가운데만 비교/교체
  let i = 0; while (i < o.length && i < n.length && o[i].isEqualNode(n[i])) i++;
  let k = 0; while (k < o.length - i && k < n.length - i && o[o.length - 1 - k].isEqualNode(n[n.length - 1 - k])) k++;
  const om = o.slice(i, o.length - k), nm = n.slice(i, n.length - k), out = [...o.slice(0, i)];
  if (om.length === nm.length) out.push(...om.map((x, m) => mdMorph(x, nm[m])));
  else {
    const at = o[o.length - k] || ref; for (const x of om) x.remove();
    for (const x of nm) parent.insertBefore(x, at); out.push(...nm);
  }
  out.push(...o.slice(o.length - k)); return out;
}
const mdMorphList = (root, o, n, ref) => mdMorphKids(root, o, n, ref);
function scrollToAnchor(key, id, tries = 20) {   // 문서가 그려질 때까지 잠깐 기다렸다가 그 제목으로
  if (state.active !== key) return;
  try { id = decodeURIComponent(id); } catch {}
  const hit = document.querySelector('#content .md [id="' + CSS.escape(MD_ID + id) + '"]');
  if (hit) hit.scrollIntoView(); else if (tries) setTimeout(() => scrollToAnchor(key, id, tries - 1), 50);
}
function renderMarkdown(t, htmlOverride) { // htmlOverride: 이미 변환/정화된 HTML 조각(스마트 편집의 블록)
  marked.setOptions({ gfm: true, breaks: settings.mdBreaks !== false });   // 문단 안의 줄바꿈을 그대로 줄바꿈으로 (설정에서 끄면 표준 마크다운처럼 한 줄로 이어 붙임)
  const html = htmlOverride ?? mdSanitize(marked.parser(mdLex(t.content)));
  const doc = el('div', { className: 'md' }); doc.innerHTML = html;
  const atts = []; mdPost(doc, t, atts);
  if (atts.length) fillAttSizes(atts);
  return doc;
}
// 본문(인라인 코드 포함)에 그냥 적힌 '/a/b/c.md', 'a/b/c.json' 같은 경로를 링크로: 누르면 새 탭으로 연다 (코드 블록·이미 링크인 곳은 제외)
const MD_PATH_RE = /(?<![\w.\/~@:-])(\/?(?:[^\s\/`'"<>()\[\]|*]+\/)+[^\s\/`'"<>()\[\]|*]+\.(?:md|markdown|txt|json|jsonl|yaml|yml|toml|csv|tsv|sql|log))(?![\w\/])/g;
function mdPathLinks(doc, t, base) {
  if (!/\/[^\s\/]*\.(md|markdown|txt|json|jsonl|yaml|yml|toml|csv|tsv|sql|log)/.test(doc.textContent)) return;
  const nodes = [], w = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) if (!n.parentElement.closest('a, pre') && /\.(md|markdown|txt|json|jsonl|yaml|yml|toml|csv|tsv|sql|log)/.test(n.nodeValue)) nodes.push(n);
  for (const n of nodes) {
    const s = n.nodeValue, frag = document.createDocumentFragment(); let last = 0, hit = false;
    for (const m of s.matchAll(MD_PATH_RE)) {
      hit = true; frag.append(s.slice(last, m.index));
      const a = el('a', { textContent: m[1], href: '#' }); a.onclick = (e) => { e.preventDefault(); openPathText(m[1], t, base); };
      frag.append(a); last = m.index + m[0].length;
    }
    if (hit) { frag.append(s.slice(last)); n.replaceWith(frag); }
  }
}
// 적힌 경로가 어느 파일인지 후보를 차례로 확인해 처음 있는 것을 연다: 절대경로면 워크스페이스 안 → 워크스페이스 밖(@ext) → 워크스페이스 루트 기준, 아니면 문서 기준 → 루트 기준
async function openPathText(p, t, base) {
  const memo = isMemo(t.path) ? '@memo/' : '', root = state.root;
  const c = p.startsWith('/')
    ? [root && p.startsWith(root + '/') ? p.slice(root.length + 1) : null, '@ext' + p, p.slice(1)]
    : [memo + resolveRel(base, p), p];
  for (const key of [...new Set(c.filter(Boolean))]) {
    try { await api('GET', 'file', { path: key }); } catch { continue; }
    return openFile(key);
  }
  toast('파일을 찾을 수 없음: ' + p);
}
// 변환된 마크다운 DOM 후처리: 이미지 주소, 링크(앱에서 열기·첨부 카드), 코드 색칠·복사 버튼, 제목 id. atts 에 첨부 카드를 모은다
function mdPost(doc, t, atts) {
  const base = dirOf(t.path);
  doc.querySelectorAll('img').forEach((img) => {
    const s = img.getAttribute('src');
    if (s && !/^([a-z]+:|\/\/|data:)/i.test(s)) {
      let ds = s; try { ds = decodeURI(s); } catch {}   // '50%-off.png' 처럼 % 가 그대로 있는 주소
      const rp = resolveRel(base, ds);
      const rr = rootRel(rp.startsWith('@') ? rp : (isMemo(t.path) ? '@memo/' : '') + rp); img.src = '/raw?root=' + encodeURIComponent(rr.root) + '&path=' + encodeURIComponent(rr.rel);   // 메모는 ~/.shooting-star/memos 기준
    }
  });
  doc.querySelectorAll('a').forEach((a) => {
    const h = a.getAttribute('href') || '';
    if (/^[a-z]+:|^\/\//i.test(h)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    else if (h.startsWith('#')) { a.onclick = (e) => { e.preventDefault(); let id = h.slice(1); try { id = decodeURIComponent(id); } catch {} (a.closest('.md') || doc).querySelector('[id="' + CSS.escape(MD_ID + id) + '"]')?.scrollIntoView(); }; }
    else { // 상대 링크 → 앱에서 열기
      let rp = h.split(/[?#]/)[0]; try { rp = decodeURI(rp); } catch {}
      rp = resolveRel(base, rp);
      const key = rp.startsWith('@') ? rp : (isMemo(t.path) ? '@memo/' : '') + rp;
      const isAtt = kindOf(key) === 'file' || /(^|\/)assets\/files\//.test(rp) || (isMemo(key) && /^@memo\/files\//.test(key));   // assets/files/ 안이면 글자 파일도 카드로
      if (isAtt && !a.querySelector('img')) attachCard(a, key, atts);
      else a.onclick = async (e) => { e.preventDefault(); await openFile(key); if (h.includes('#')) scrollToAnchor(key, h.slice(h.indexOf('#') + 1)); };
    }
  });
  mdPathLinks(doc, t, base);
  doc.querySelectorAll('pre > code').forEach((code) => {   // 언어 표시가 없으면 내용으로 추측
    const name = code.className.match(/language-([\w+#-]+)/)?.[1], body = code.textContent;
    const lang = langByName(name) || (!name && body.length < 100000 ? guessLang(body) : null);
    if (lang && body.length < 100000) code.innerHTML = highlight(lang, body);
    if (name || lang) code.parentElement.dataset.lang = name || lang;
  });
  doc.querySelectorAll('pre').forEach((pre) => {
    const b = el('button', { className: 'cp', textContent: '복사' });
    b.onclick = () => copy(pre.querySelector('code')?.textContent ?? pre.textContent, '코드 복사됨');
    // 가로 스크롤해도 버튼이 따라 움직이지 않도록 스크롤 안 되는 래퍼에 붙인다
    const w = el('div', { className: 'pre-wrap' }); pre.replaceWith(w); w.append(pre, b);
    if (pre.dataset.lang) w.append(el('span', { className: 'lang', textContent: pre.dataset.lang }));
  });
  // heading id (anchor 링크용). 문서 안의 모든 id 에 접두어를 붙인다 — '## status' 가 id="status" 가 되면
  // 앱의 #status(상태바)·#menu·#toast 등과 겹쳐 그 CSS 가 제목에 먹고, $('#menu') 같은 조회가 제목을 집어 버린다 (GitHub 의 user-content- 와 같은 방식)
  doc.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((h) => {
    h.id ||= h.textContent.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');
  });
  doc.querySelectorAll('[id]').forEach((n) => { if (!n.id.startsWith(MD_ID)) n.id = MD_ID + n.id; });
  doc.querySelectorAll('input[type=checkbox]').forEach((c) => { c.disabled = true; });
}

// ───────── 첨부 파일: 링크 카드 / 뷰어 ─────────
const rawUrl = (p, ver) => { const rr = rootRel(p); return '/raw?root=' + encodeURIComponent(rr.root) + '&path=' + encodeURIComponent(rr.rel) + (ver ? '&v=' + ver : ''); };
const ATT_COLOR = { pdf: '#e5534b', doc: '#4a8bf5', docx: '#4a8bf5', hwp: '#2f9fd8', hwpx: '#2f9fd8', pages: '#f0a030', rtf: '#4a8bf5', odt: '#4a8bf5',
  xls: '#2ea44f', xlsx: '#2ea44f', numbers: '#2ea44f', ods: '#2ea44f', ppt: '#e8743b', pptx: '#e8743b', key: '#3b8ee8', odp: '#e8743b',
  zip: '#a07a3c', gz: '#a07a3c', tgz: '#a07a3c', '7z': '#a07a3c', rar: '#a07a3c', tar: '#a07a3c', xz: '#a07a3c', bz2: '#a07a3c', dmg: '#888', pkg: '#888' };
const attColor = (p) => { const e = extOf(p); return ATT_COLOR[e] || (MEDIA_EXT[e] === 'video' ? '#9b59d0' : MEDIA_EXT[e] === 'audio' ? '#d0459b' : '#7a8290'); };
const attBadge = (p, big) => el('span', { className: 'att-ic' + (big ? ' big' : ''), textContent: (extOf(p) || 'file').slice(0, 4).toUpperCase(), style: `--att:${attColor(p)}` });
const attStat = new Map();   // 경로 → { size, mtime } | null (잠깐 기억)
async function fileStats(keys) { // 경로들 → { 경로: {size, mtime} | null } (메모/워크스페이스 밖 파일은 루트별로 묻는다)
  const groups = new Map();
  for (const k of keys) { const { root, rel } = rootRel(k); if (!groups.has(root)) groups.set(root, []); groups.get(root).push([k, rel]); }
  const out = {};
  await Promise.all([...groups].map(async ([root, list]) => {
    try {
      const r = await fetch('/api/stats', { method: 'POST', headers: { 'X-SS': '1', 'X-SS-Root': encodeURIComponent(root), 'Content-Type': 'application/json' }, body: JSON.stringify({ paths: list.map((x) => x[1]) }) });
      const j = await r.json(); for (const [k, rel] of list) out[k] = j[rel] ?? null;
    } catch { for (const [k] of list) out[k] = null; }
  }));
  for (const k of keys) attStat.set(k, { v: out[k], at: Date.now() });
  return out;
}
function attachCard(a, key, atts) { // 파일 링크 → [아이콘 | 이름 · 크기 | 미리보기] 카드. 클릭=앱에서 보기, ⌘/Ctrl+클릭=기본 앱으로 열기
  const name = a.textContent.trim() || key.split('/').pop(), kind = MEDIA_EXT[extOf(key)];
  const meta = el('span', { className: 'att-meta' });
  a.classList.add('att'); a.title = `${key.replace(/^@memo\//, '')}\n클릭: 앱에서 보기 · ${modKey()}+클릭: 기본 앱으로 열기`;
  a.replaceChildren(attBadge(key), el('span', { className: 'att-body' }, el('span', { className: 'att-name', textContent: name }), meta));
  a.onclick = (e) => { e.preventDefault(); if (e.metaKey || e.ctrlKey) revealPath(key, 'open'); else openFile(key); };
  atts.push({ key, meta, a });
  if (SHEET_EXT.has(extOf(key))) return sheetCardPreview(a, key);
  if (!kind) return;
  // 미리보기: 영상·음악은 바로 재생기, PDF 는 펼쳐 보기 버튼
  const holder = el('span', { className: 'att-pv' });
  if (kind === 'video') holder.append(el('video', { controls: true, preload: 'metadata', src: rawUrl(key) }));
  else if (kind === 'audio') holder.append(el('audio', { controls: true, preload: 'metadata', src: rawUrl(key) }));
  else {
    const tg = el('button', { className: 'att-tg', textContent: '미리보기 ▾', title: 'PDF 를 문서 안에서 펼쳐 보기' });
    tg.onclick = (e) => { e.preventDefault(); e.stopPropagation(); const f = holder.querySelector('iframe'); if (f) { f.remove(); tg.textContent = '미리보기 ▾'; } else { holder.append(el('iframe', { src: rawUrl(key), className: 'att-pdf' })); tg.textContent = '접기 ▴'; } };
    a.after(tg);
  }
  (a.nextSibling?.classList?.contains('att-tg') ? a.nextSibling : a).after(holder);
}
function sheetCardPreview(a, key) { // 엑셀 카드: 미리보기 ▾ → 첫 시트의 앞부분을 표로
  const holder = el('span', { className: 'att-pv' });
  const tg = el('button', { className: 'att-tg', textContent: '미리보기 ▾', title: '첫 시트의 앞부분을 문서 안에서 보기' });
  tg.onclick = async (e) => {
    e.preventDefault(); e.stopPropagation();
    if (holder.firstChild) { holder.replaceChildren(); tg.textContent = '미리보기 ▾'; return; }
    tg.textContent = '읽는 중…';
    try {
      const wb = await loadWorkbook(key), ws = wb.Sheets[wb.SheetNames[0]];
      const { table, rows } = sheetTable(ws, 50);
      holder.replaceChildren(el('div', { className: 'att-sheet' }, table), el('div', { className: 'att-sheet-note', textContent: `${wb.SheetNames[0]}${wb.SheetNames.length > 1 ? ` (시트 ${wb.SheetNames.length}개 중 첫 번째)` : ''} · ${rows.toLocaleString()}행${rows > 50 ? ' 중 50행' : ''} — 카드를 누르면 전체 보기` }));
      tg.textContent = '접기 ▴';
    } catch (err) { tg.textContent = '미리보기 ▾'; toast('엑셀을 읽을 수 없음: ' + err.message); }
  };
  a.after(tg); tg.after(holder);
}
// ───────── 엑셀 (읽기 전용) ─────────
// SheetJS(vendor/xlsx.full.min.js, 약 900KB)는 엑셀 파일을 처음 열 때만 불러온다. 값은 엑셀에 보이는 형식 그대로(날짜·숫자 서식 적용), 수식은 저장된 결과값.
const SHEET_EXT = new Set(['xlsx', 'xlsm', 'xlsb', 'xls', 'ods', 'numbers']);
let xlsxLib = null;
function loadXLSX() {
  return (xlsxLib ||= new Promise((ok, no) => {
    if (window.XLSX) return ok(window.XLSX);
    const sc = el('script', { src: 'vendor/xlsx.full.min.js' });
    sc.onload = () => ok(window.XLSX); sc.onerror = () => { xlsxLib = null; no(new Error('엑셀 라이브러리를 불러오지 못했습니다')); };
    document.head.append(sc);
  }));
}
const wbCache = new Map();   // 경로|ver → 통합 문서 (같은 파일을 다시 그릴 때 다시 파싱하지 않게)
async function loadWorkbook(key, ver) {
  const ck = key + '|' + (ver || ''); if (wbCache.has(ck)) return wbCache.get(ck);
  const [X, buf] = await Promise.all([loadXLSX(), fetch(rawUrl(key, ver || Date.now())).then((r) => { if (!r.ok) throw new Error(r.status === 404 ? '파일이 없습니다' : r.statusText); return r.arrayBuffer(); })]);
  const wb = X.read(buf, { type: 'array', cellDates: true, dense: true });
  if (wbCache.size > 4) wbCache.delete(wbCache.keys().next().value);
  wbCache.set(ck, wb); return wb;
}
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
function sheetTable(ws, limit) { // 시트 → 표 (A,B,C… 머리글 + 행 번호). → { table, rows, cols }
  const X = window.XLSX, ref = ws['!ref'];
  if (!ref) return { table: el('div', { className: 'meta', style: 'padding:12px', textContent: '빈 시트' }), rows: 0, cols: 0 };
  const rg = X.utils.decode_range(ref), rows = rg.e.r - rg.s.r + 1, cols = Math.min(rg.e.c - rg.s.c + 1, 500);
  const data = X.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '', blankrows: true });
  const table = el('table', { className: 'csv sheet' });
  table.append(el('thead', {}, el('tr', {}, el('th', { className: 'n' }), ...Array.from({ length: cols }, (_, c) => el('th', { textContent: colName(rg.s.c + c) })))));
  const tb = el('tbody');
  data.slice(0, limit).forEach((r, i) => tb.append(el('tr', {}, el('td', { className: 'n', textContent: rg.s.r + i + 1 }), ...Array.from({ length: cols }, (_, c) => { const v = String(r[c] ?? ''); return el('td', { textContent: v, title: v, className: /^-?[\d,.]+%?$/.test(v) ? 'num' : '' }); }))));
  table.append(tb);
  table.onclick = (e) => { const td = e.target.closest('td:not(.n)'); if (td) copy(td.textContent, '셀 복사됨'); };
  return { table, rows, cols };
}
function sheetViewer(t, box) { // 엑셀 탭: 표 + 아래쪽 시트 탭 (기본 앱으로 열기 / Finder 는 위 툴바)
  box.className = 'filev sheetv';
  const body = el('div', { className: 'sheet-body' }), tabs = el('div', { className: 'sheet-tabs' });
  box.append(body, tabs);
  body.append(el('div', { className: 'meta', style: 'padding:16px', textContent: '엑셀 파일을 읽는 중…' }));
  const LIMIT = 5000;
  loadWorkbook(t.path, t.ver).then((wb) => {
    const show = (name) => {
      t.sheet = name;
      const { table, rows, cols } = sheetTable(wb.Sheets[name], LIMIT);
      body.replaceChildren(table, ...(rows > LIMIT ? [el('p', { className: 'meta', style: 'padding:8px', textContent: `… ${LIMIT.toLocaleString()}행까지만 표시 (전체 ${rows.toLocaleString()}행) — 전체는 기본 앱으로 여세요` })] : []));
      body.scrollTop = body.scrollLeft = 0;
      tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.name === name));
      setStatus(`${name} · ${rows.toLocaleString()}행 × ${cols}열 · 읽기 전용`);
    };
    tabs.replaceChildren(...wb.SheetNames.map((n) => { const b = el('button', { textContent: n, title: n }); b.dataset.name = n; b.onclick = () => show(n); return b; }));
    show(wb.SheetNames.includes(t.sheet) ? t.sheet : wb.SheetNames[0]);
  }).catch((e) => body.replaceChildren(el('div', { className: 'fv-card' }, attBadge(t.path, true), el('div', { className: 'fv-name', textContent: t.path.split('/').pop() }), el('div', { className: 'fv-note', textContent: '엑셀을 읽을 수 없습니다: ' + e.message }))));
  return box;
}
async function fillAttSizes(atts) {
  const fresh = (k) => { const c = attStat.get(k); return c && Date.now() - c.at < 15000 ? c : null; };
  const need = [...new Set(atts.filter((x) => !fresh(x.key)).map((x) => x.key))];
  if (need.length) await fileStats(need);
  for (const { key, meta, a } of atts) {
    const v = attStat.get(key)?.v;
    if (!v) { a.classList.add('missing'); meta.textContent = '파일 없음'; continue; }
    meta.textContent = fmtSize(v.size);
  }
}
function fileViewer(t) { // 첨부 파일 탭: PDF·영상·음악은 바로 보기, 그 밖은 카드 + 기본 앱으로 열기
  const kind = MEDIA_EXT[extOf(t.path)], src = rawUrl(t.path, t.ver), name = t.path.split('/').pop();
  const box = el('div', { className: 'filev' + (kind === 'pdf' ? ' pdf' : '') });
  if (kind === 'pdf') { box.append(el('iframe', { src, className: 'fv-pdf', title: name })); return box; }
  if (SHEET_EXT.has(extOf(t.path))) return sheetViewer(t, box);
  const info = el('div', { className: 'fv-meta' });
  const card = el('div', { className: 'fv-card' }, attBadge(t.path, true), el('div', { className: 'fv-name', textContent: name }), info);
  if (kind === 'video') box.append(el('video', { controls: true, src, className: 'fv-video' }), card);
  else if (kind === 'audio') { card.append(el('audio', { controls: true, src, className: 'fv-audio' })); box.append(card); }
  else {
    const acts = el('div', { className: 'fv-acts' });
    if (!isDrop(t.path)) {
      const o = el('button', { className: 'primary', textContent: '기본 앱으로 열기' }); o.onclick = () => revealPath(t.path, 'open');
      const r = el('button', { textContent: (state.platform === 'darwin' ? 'Finder' : '파일 관리자') + '에서 보기' }); r.onclick = () => revealPath(t.path, 'reveal');
      acts.append(o, r);
    }
    card.append(el('div', { className: 'fv-note', textContent: '이 형식은 앱 안에서 미리 볼 수 없습니다' }), acts);
    box.append(card);
  }
  fileStats([t.path]).then((r) => { const v = r[t.path]; info.textContent = v ? `${fmtSize(v.size)} · ${new Date(v.mtime).toLocaleString()}` : '파일이 없습니다'; });
  return box;
}
// ───────── CSV 테이블 ─────────
function renderCSV(t) {
  const rows = parseCSV(t.content, detectDelim(t.content, t.path));
  const LIMIT = 3000; const head = rows[0] || [];
  const table = el('table', { className: 'csv' });
  const thead = el('tr', {}, el('th', { className: 'n' }), ...head.map((h) => el('th', { textContent: h, title: h })));
  table.append(el('thead', {}, thead));
  const tb = el('tbody');
  rows.slice(1, LIMIT + 1).forEach((r, i) => {
    tb.append(el('tr', {}, el('td', { className: 'n', textContent: i + 1 }), ...head.map((_, c) => el('td', { textContent: r[c] ?? '', title: r[c] ?? '' }))));
  });
  table.append(tb);
  table.onclick = (e) => { const td = e.target.closest('td:not(.n)'); if (td) copy(td.textContent, '셀 복사됨'); };
  const wrap = el('div', {}, table);
  if (rows.length > LIMIT + 1) wrap.append(el('p', { className: 'meta', style: 'padding:8px', textContent: `… ${LIMIT.toLocaleString()}행까지만 표시 (전체 ${(rows.length - 1).toLocaleString()}행)` }));
  return wrap;
}

// ───────── JSON/YAML 트리 ─────────
function renderObjTree(t) {
  const data = t.kind === 'json' ? JSON.parse(stripJsonc(t.content)) : jsyaml.load(t.content);
  const root = el('div', { className: 'tree' });
  const isObj = (v) => v && typeof v === 'object';
  const valNode = (v) => {
    const cls = v === null || v === undefined ? 'z' : typeof v === 'string' ? 's' : typeof v === 'number' ? 'n' : 'b';
    const txt = typeof v === 'string' ? JSON.stringify(v) : v === undefined ? 'null' : String(v);
    const n = el('span', { className: 'v ' + cls, textContent: txt.length > 300 ? txt.slice(0, 300) + '…' : txt, title: '클릭: 값 복사' });
    n.onclick = () => copy(typeof v === 'string' ? v : txt, '값 복사됨');
    return n;
  };
  const build = (key, v, path, depth) => {
    const label = key === null ? [] : [el('span', { className: 'k', textContent: String(key), title: '클릭: 경로 복사' }), ': '];
    if (label[0]) label[0].onclick = (e) => { e.stopPropagation(); e.preventDefault(); copy(path || '.', '경로 복사됨'); };
    if (!isObj(v)) return el('div', { className: 'leaf' }, ...label, valNode(v));
    const entries = Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v);
    const d = el('details', { open: depth < 2 });
    d.append(el('summary', {}, ...label, el('span', { className: 'meta', textContent: Array.isArray(v) ? `[${entries.length}]` : `{${entries.length}}` })));
    let filled = false;
    const fill = () => { // 큰 트리는 펼칠 때 lazy 생성
      if (filled) return; filled = true;
      for (const [k, x] of entries) d.append(build(k, x, path + (Array.isArray(v) ? `[${k}]` : /^[A-Za-z_]\w*$/.test(k) ? '.' + k : `["${k}"]`), depth + 1));
    };
    if (d.open) fill(); else d.addEventListener('toggle', fill, { once: true });
    return d;
  };
  const top = build(null, data, '', 0);
  top.style.marginLeft = '0'; root.append(top);
  return root;
}

// ───────── 컨텍스트 메뉴 / CRUD ─────────
// items: [label, fn, cls, sub] — sub(배열)가 있으면 '▸' 하위 메뉴. '-' 는 구분선
const subMenu = el('div', { id: 'menu-sub', hidden: true }); document.body.append(subMenu);
const closeMenus = () => { $('#menu').hidden = true; subMenu.hidden = true; };
function fillMenu(m, items, isSub) {
  m.replaceChildren(...items.map(([label, fn, cls, sub]) => {
    if (label === '-') return el('hr');   // 구분선
    const [txt, key] = label.split('\t');   // '이름\t⌘C' → 오른쪽에 단축키
    const d = el('div', { className: (cls || '') + (sub ? ' has-sub' : '') + (key ? ' has-key' : '') }, txt, ...(key ? [el('span', { className: 'mk', textContent: key })] : []));
    if (sub) { const open = () => showSubMenu(d, sub); d.onmouseenter = open; d.onclick = (e) => { e.stopPropagation(); open(); }; }
    else { if (!isSub) d.onmouseenter = () => { subMenu.hidden = true; $('#menu').querySelector('.sub-open')?.classList.remove('sub-open'); }; d.onclick = () => { closeMenus(); fn(); }; }
    return d;
  }));
}
function showSubMenu(item, items) {
  $('#menu').querySelector('.sub-open')?.classList.remove('sub-open'); item.classList.add('sub-open');
  fillMenu(subMenu, items, true); subMenu.hidden = false;
  const r = item.getBoundingClientRect(), w = subMenu.offsetWidth, h = subMenu.offsetHeight;
  subMenu.style.left = (r.right + w + 4 > innerWidth ? Math.max(4, r.left - w + 2) : r.right - 2) + 'px';
  subMenu.style.top = Math.max(4, Math.min(r.top - 5, innerHeight - h - 4)) + 'px';
}
function showMenu(x, y, items) {
  const m = $('#menu'); subMenu.hidden = true;
  fillMenu(m, items, false);
  m.hidden = false;
  m.style.left = Math.min(x, innerWidth - m.offsetWidth - 4) + 'px';
  m.style.top = Math.min(y, innerHeight - m.offsetHeight - 4) + 'px';
}
document.addEventListener('click', closeMenus);
for (const m of [$('#menu'), subMenu]) m.addEventListener('mousedown', (e) => e.preventDefault());   // 메뉴를 눌러도 편집기의 포커스·선택이 그대로 남게
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#menu').hidden) { e.preventDefault(); e.stopPropagation(); closeMenus(); } }, true);
window.addEventListener('blur', closeMenus);
$('#tree').addEventListener('contextmenu', (ev) => {
  ev.preventDefault();
  const row = ev.target.closest('.row');
  const p = row?.dataset.path ?? treeBase(); const isDir = row ? !!row.dataset.dir : true;
  const baseDir = isDir ? p : dirOf(p);
  const FM = state.platform === 'darwin' ? 'Finder' : '파일 관리자';
  const items = [
    ['새 파일…', () => createEntry(baseDir, false)],
    ['새 폴더…', () => createEntry(baseDir, true)],
    ...(clip || state.platform === 'darwin' ? (() => { const dest = baseDir ? state.root + '/' + baseDir : state.root, M = modKey(); return [['붙여넣기\t' + M + 'V', () => clipPaste(dest)], ['여기로 이동\t' + M + '⌥V', () => clipPaste(dest, true)]]; })() : []),
    ...(row ? [[favs.includes(favKey(p, isDir)) ? '즐겨찾기에서 제거' : '★ 즐겨찾기에 추가', () => toggleFavDir(favKey(p, isDir))]] : []),
    ...(row ? [['★ collection 에 넣기', null, '', favColMenu(favKey(p, isDir), favColOf(favKey(p, isDir)))]] : []),
    ...(row && isDir ? [['📚 위키로 지정', () => designateWiki(state.root + '/' + p)], ['🔎 검색 범위에 추가', null, '', scopeMenu(p)]] : []),
    ...(row && !isMemo(p) && !isExt(p) ? projTreeMenu(p) : []),
    [isDir ? `${FM}에서 열기` : `${FM}에서 보기`, () => revealPath(p, 'reveal')],
    ...(isDir ? [['🖼 이미지 갤러리로 보기', () => openGallery(p ? state.root + '/' + p : state.root)]] : []),
  ];
  if (!isDir) items.push(...(isHtml(p) ? [['편집기로 열기', () => openFile(p, 'edit')], ['브라우저로 열기', () => revealPath(p, 'open')]] : [['기본 앱으로 열기', () => revealPath(p, 'open')]]));
  if (state.platform === 'darwin') items.push(['터미널에서 열기', () => revealPath(p, 'terminal')]);
  if (row && !isDir && isEnc(p)) items.push(['🔓 암호 해제 (평문으로 되돌리기)…', () => decryptEntry(p)], ['지금 잠그기', lockAll]);
  else if (row && !isDir && kindOf(p) !== 'image') items.push(['🔒 암호화…', () => encryptEntry(p)]);
  if (row && !isDir && gitMarks.files.has(p)) items.push(['± 변경 내용 보기 (커밋 전)', () => openChange(p)]);
  items.push(['Git', null, '', gitMenu({ path: p, isDir })]);
  if (row) items.push(
    ['이름 변경…', () => renameEntry(p)],
    ['경로 복사', () => copy(p, '경로 복사됨')],
    ['절대경로 복사', () => copy(state.root + '/' + p, '절대경로 복사됨')],
    ['삭제\t' + modKey() + '⌫', () => deleteEntry(p, isDir), 'danger']);
  showMenu(ev.clientX, ev.clientY, items);
});
// ───────── 암호화 문서 ─────────
// 암호는 이 페이지의 메모리에만 둔다 (디스크/localStorage 에 저장하지 않음). 앱을 닫거나 새로고침하면, 또는 한동안 쓰지 않으면 잊는다.
const VAULT_IDLE_MS = 30 * 60 * 1000, PASS_MIN = 5;
const vault = { pass: null, used: Date.now() };
for (const ev of ['keydown', 'mousedown']) document.addEventListener(ev, () => { vault.used = Date.now(); }, true);
function askPassword(title, { confirm: twice = false, note = '' } = {}) { // 입력한 암호, 취소하면 null
  const box = $('#pw'), a = $('#pw-1'), b = $('#pw-2'), msg = $('#pw-msg');
  $('#pw-title').textContent = title; a.value = b.value = ''; b.hidden = !twice; msg.textContent = note; box.hidden = false; a.focus();
  return new Promise((resolve) => {
    const done = (v) => { a.value = b.value = ''; box.hidden = true; $('#pw-form').onsubmit = box.onkeydown = $('#pw-cancel').onclick = null; resolve(v); };
    $('#pw-form').onsubmit = (e) => {
      e.preventDefault();
      if (!a.value) return;
      if (twice && a.value.length < PASS_MIN) { msg.textContent = `암호는 ${PASS_MIN}자 이상으로 정하세요`; return; }
      if (twice && a.value !== b.value) { msg.textContent = '두 암호가 다릅니다'; return; }
      done(a.value);
    };
    box.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Escape') done(null); };
    $('#pw-cancel').onclick = () => done(null);
  });
}
async function readEnc(p) { // 기억한 암호로 먼저 열어 보고, 안 되면 묻는다. 취소하면 null
  const name = p.split('/').pop(); let pw = vault.pass;
  for (;;) {
    try {
      const f = await api('GET', 'file', { path: p, pass: pw });
      if (!f.size && !pw) { pw = await askPassword(`${name} 의 새 암호`, { confirm: true }); if (pw === null) return null; }   // 새로 만든 빈 문서
      vault.pass = pw; return { ...f, pass: pw };
    } catch (e) {
      if (e.status !== 401 && e.status !== 423) throw e;
      pw = await askPassword(`${name} 암호`, { note: e.status === 401 ? '암호가 맞지 않습니다' : '' });
      if (pw === null) return null;
    }
  }
}
async function settleTab(t) { // 저장이 끝나지 않은 탭이면 false
  if (t && dirty(t)) await save(t, true, true);
  return !t || !dirty(t);
}
function retargetTab(t, from, r, pass) { // 경로가 바뀐 문서를 탭/트리에 반영
  if (t) { t.path = r.path; t.mtime = r.mtime; t.pass = pass; t._savedAt = Date.now(); if (state.active === from) state.active = r.path; }
  if (state.selected === from) state.selected = r.path;
  childrenCache.clear(); persistTabs(); renderAll();
}
async function encryptEntry(p) {
  const t = tabOf(p); if (!await settleTab(t)) return toast('저장되지 않은 변경이 있어 암호화하지 않았습니다');
  const pass = await askPassword(`${p.split('/').pop()} 암호화`, { confirm: true, note: '암호를 잊으면 복구할 수 없습니다' }); if (pass === null) return;
  try {
    retargetTab(t, p, await api('POST', 'crypt/lock', { path: p, pass }), pass); vault.pass = pass;
    toast('암호화됨 — 이미 커밋된 평문은 git 기록에 그대로 남습니다');
  } catch (e) { toast('암호화 실패: ' + e.message); }
}
async function decryptEntry(p) {
  if (!await uiConfirm(`평문으로 되돌릴까요?\n${p}\n커밋하면 내용이 git 에 그대로 올라갑니다.`)) return;
  const t = tabOf(p); if (!await settleTab(t)) return toast('저장되지 않은 변경이 있어 해제하지 않았습니다');
  const pass = t?.pass ?? (await readEnc(p))?.pass; if (!pass) return;
  try { retargetTab(t, p, await api('POST', 'crypt/unlock', { path: p, pass }), undefined); toast('암호 해제됨'); }
  catch (e) { toast('암호 해제 실패: ' + e.message); }
}
async function lockAll() { // 암호를 잊고 열린 암호화 문서를 닫는다
  vault.pass = null;
  for (const t of state.tabs.filter((x) => x.pass)) { await settleTab(t); await closeTab(t.path); }
  toast('🔒 잠금');
}
setInterval(() => { if ((vault.pass || state.tabs.some((t) => t.pass)) && Date.now() - vault.used > VAULT_IDLE_MS) lockAll(); }, 60000);

const focusEditor = () => requestAnimationFrame(() => { const t = cur(); if (t && (t.mode === 'edit' || t.mode === 'split')) edTa()?.focus(); else document.activeElement?.blur?.(); });
async function revealPath(rel, action) { // Finder / 파일 관리자 / 터미널 / 기본 앱
  try { await api('POST', 'reveal', { path: rel }, { action }); } catch (e) { toast('열 수 없음: ' + e.message); }
}
async function createEntry(dir, isDir) {
  const name = ((await uiPrompt((isDir ? '새 폴더' : '새 파일') + '\n위치: ' + (dir || '(작업 폴더)') + '/', '', { placeholder: isDir ? '폴더 이름' : '예: notes/todo.md', ok: '만들기' })) || '').trim().replace(/^\/+|\/+$/g, '');
  if (!name) return;
  const p = dir ? dir + '/' + name : name;
  try {
    await api('POST', 'create', { path: p }, { dir: isDir });
    for (let d = dirOf(p); d; d = dirOf(d)) state.expanded.add(d);
    if (dir) state.expanded.add(dir);
    childrenCache.clear();
    if (!isDir) { await openFile(p); focusEditor(); } else { state.selected = p; await renderTree(); $('#tree .row.sel, #tree .row.selected')?.scrollIntoView({ block: 'nearest' }); }
  } catch (e) { toast(e.message); }
}
async function renameEntry(p) {
  const base = p.lastIndexOf('/') + 1, dot = p.lastIndexOf('.');
  const to = ((await uiPrompt('이름 변경 / 이동\n경로를 바꾸면 그 폴더로 옮깁니다', p, { ok: '변경', select: [base, dot > base ? dot : p.length] })) || '').trim(); if (!to || to === p) return;
  try {
    await api('POST', 'rename', { path: p }, { to });
    state.tabs.forEach((t) => { // 열린 탭 경로 갱신
      if (t.kind === 'gallery') { const old = state.root + '/' + p; if (t.dir === old || t.dir.startsWith(old + '/')) { const was = t.path; t.dir = state.root + '/' + to + t.dir.slice(old.length); t.path = '@gal' + t.dir; t.g = null; if (state.active === was) state.active = t.path; } return; }
      if (t.kind === 'wikidir' && (t.key === p || t.key.startsWith(p + '/'))) { const was = t.path; t.key = to + t.key.slice(p.length); t.path = '@wiki/' + t.key; if (state.active === was) state.active = t.path; return; }
      if (t.path === p || t.path.startsWith(p + '/')) {
        if (state.active === t.path) state.active = to + t.path.slice(p.length);
        t.path = to + t.path.slice(p.length); t.kind = kindOf(t.path);
        if (!MODES[t.kind]?.some((m) => m[0] === t.mode)) t.mode = DEFAULT_MODE[t.kind];   // a.md(보기) → a.txt 처럼 그 형식에 없는 보기 방식이면 기본으로
        t._view = null;
      }
    });
    const moved = (x) => (x === p || x.startsWith(p + '/') ? to + x.slice(p.length) : x);   // 펼친 폴더·선택도 새 경로로
    state.expanded = new Set([...state.expanded].map(moved)); if (state.selected) state.selected = moved(state.selected);
    childrenCache.clear(); persistTabs(); renderAll();
    await moveFavs(p, to);
    await loadWiki();   // 위키 트리·즐겨찾기가 새 경로를 바로 알도록
  } catch (e) { toast(e.message); }
}
// 이름이 바뀐(to) 또는 지워진(to 없음) 경로를 즐겨찾기·collection 에도 반영
async function moveFavs(p, to) {
  const abs = state.root + '/' + p, next = (key) => {
    const f = favIsFile(key) ? 'f:' : '', a = key.slice(f.length);
    return a !== abs && !a.startsWith(abs + '/') ? key : to ? f + state.root + '/' + to + a.slice(abs.length) : null;
  };
  if (favs.every((k) => next(k) === k)) return;
  favCols.where = Object.fromEntries(Object.entries(favCols.where).map(([k, v]) => [next(k), v]).filter(([k]) => k));
  favs = favs.map(next).filter(Boolean);
  await saveFavs(); await saveFavCols();
}
async function deleteEntry(p, isDir) {
  if (!await uiConfirm(`삭제할까요? (되돌릴 수 없음)\n${p}${isDir ? '/ (하위 전체)' : ''}`, { ok: '삭제', danger: true })) return;
  try {
    await api('DELETE', 'file', { path: p });
    const gone = state.root + '/' + p;
    state.tabs.filter((t) => t.path === p || t.path.startsWith(p + '/') || (t.kind === 'gallery' && (t.dir === gone || t.dir.startsWith(gone + '/')))).forEach((t) => { t.content = t.orig; closeTab(t.path); });
    childrenCache.clear(); renderAll();
    await moveFavs(p);
    return true;
  } catch (e) { toast(e.message); }
}
// 새 파일·폴더가 들어갈 곳: 펼쳐 놓은 폴더를 골랐으면 그 안, 아니면 고른 것의 폴더 (보이는 트리 밖이면 트리의 맨 위)
const newEntryDir = () => {
  const s = state.selected || '', base = treeBase();
  if (base && !s.startsWith(base + '/')) return base;
  return s && !tabOf(s) && state.expanded.has(s) ? s : dirOf(s);
};
$('#btn-new-file').onclick = () => createEntry(newEntryDir(), false);
$('#btn-new-dir').onclick = () => createEntry(newEntryDir(), true);

// ───────── 검색 범위 (위키 · 프로젝트 · 그 밖에 이름 붙인 폴더 묶음) ─────────
// 서버의 search-scopes.json: [{ name, dirs: [절대 경로] }]. 빠른 열기(Shift×2)·내용 검색(⌘⇧F)의 범위 버튼으로 고르고,
// '전체' 로 찾아도 이 폴더들의 결과가 먼저 나온다. 서버는 이 폴더들을 먼저 인덱싱한다
let scopes = [];
const loadScopes = async () => { try { scopes = await api('GET', 'search-scopes'); } catch { scopes = []; } };
const saveScopes = async () => { scopes = await api('PUT', 'search-scopes', {}, scopes.filter((x) => x.dirs.length)); loadWiki(); };
// 이 워크스페이스에서 쓸 수 있는 범위: [{ name, rels }] (워크스페이스 안의 폴더만, 상대 경로)
const liveScopes = () => scopes.map((x) => ({ name: x.name, rels: x.dirs.filter((d) => d.startsWith(state.root + '/')).map((d) => d.slice(state.root.length + 1)) })).filter((x) => x.rels.length);
const prioRels = () => liveScopes().flatMap((x) => x.rels);
const scopeIcon = (name) => (/위키|wiki/i.test(name) ? '📚' : /프로젝트|project/i.test(name) ? '💼' : '🔎');
const relsIn = (rels) => { const pre = rels.map((r) => r + '/'); return (f) => pre.some((p) => f.startsWith(p)); };
// 범위 상태 하나: '' 전체 · '@dir' 트리에서 선택한 폴더 · 그 밖에는 범위 이름. → { rels: [...] | null(전체), label }
function scopeSel(key, dir) {
  if (key === '@mine' && projRels().length) return { key, rels: projRels(), label: '내 프로젝트' };
  if (key?.startsWith('@proj:') && key.length > 6) return { key, rels: [key.slice(6)], label: key.split('/').pop().replace('@proj:', '') };
  if (key === '@dir' && dir) return { key, rels: [dir], label: dir };
  const sc = key && key !== '@dir' && liveScopes().find((x) => x.name === key);
  return sc ? { key, rels: sc.rels, label: sc.name } : { key: '', rels: null, label: '' };
}
// 범위 버튼 줄: 전체 | 📁 선택한 폴더 | 📚 위키 | 💼 프로젝트 … (Tab 으로 차례로)
function drawScopeBtns(box, cur, dir, pick) {
  const b = (key, text, title, disabled) => { const x = el('button', { textContent: text, title, className: cur === key ? 'on' : '', disabled: !!disabled }); x.onclick = () => pick(key); return x; };
  box.replaceChildren(b('', '전체', '작업 폴더 전체 (검색 범위 폴더의 결과가 먼저)'), b('@dir', '📁 ' + (dir ? dir.split('/').pop() : '선택한 폴더'), dir || '트리에서 폴더를 선택하세요', !dir),
    ...(cur.startsWith('@proj:') && cur.length > 6 ? [b(cur, '📦 ' + cur.slice(6).split('/').pop(), cur.slice(6))] : []),
    ...(projRels().length ? [b('@mine', '📦 내 프로젝트', projRels().join('\n'))] : []),
    ...liveScopes().map((x) => b(x.name, scopeIcon(x.name) + ' ' + x.name, x.rels.join('\n') + '\n(트리 우클릭 → 검색 범위에 추가 · 설정에서 관리)')));
}
const scopeKeys = (dir) => ['', ...(dir ? ['@dir'] : []), ...(projRels().length ? ['@mine'] : []), ...liveScopes().map((x) => x.name)];
const nextScope = (cur, dir, back) => { const k = scopeKeys(dir), i = k.indexOf(cur); return k[(i + (back ? -1 : 1) + k.length) % k.length]; };
// 위키 탭에서 Shift×2 / Ctrl+Shift+F 를 열면 위키 범위로 시작 (고른 범위로 기억하지는 않는다. Tab 으로 바꿀 수 있음)
const wikiTabScope = () => (state.view === 'wiki' && liveScopes().find((x) => /위키|wiki/i.test(x.name))?.name) || '';
// 프로젝트 탭에서는 선택한 프로젝트 범위로 시작 (선택이 없으면 지금 보는 문서의 프로젝트)
let pjSel = '';
function projScope(picked) {   // picked: 카드를 눌러 고른 것만
  if (state.view !== 'projects') return '';
  const path = state.tabs.find((t) => t.path === state.active)?.path || '';
  const r = proj.list.find((x) => x.abs === pjSel) || (!picked && (proj.list.filter((x) => projRel(x) && path.startsWith(projRel(x) + '/')).sort((a, b) => b.rel.length - a.rel.length)[0] || treeProject()));
  return r && projRel(r) ? '@proj:' + projRel(r) : '';
}
const tabScope = () => wikiTabScope() || projScope();
// 트리 우클릭 메뉴: 이 폴더를 검색 범위에 추가 / 빼기
function scopeMenu(rel) {
  const abs = rel ? state.root + '/' + rel : state.root;
  const add = async (name) => {
    let sc = scopes.find((x) => x.name === name); if (!sc) scopes.push((sc = { name, dirs: [] }));
    if (!sc.dirs.includes(abs)) sc.dirs.push(abs);
    await saveScopes(); toast(`검색 범위 '${name}' 에 추가됨`);
  };
  return [
    ...scopes.map((x) => x.dirs.includes(abs)
      ? ['✓ ' + x.name + ' 에서 빼기', async () => { x.dirs = x.dirs.filter((d) => d !== abs); await saveScopes(); toast(`검색 범위 '${x.name}' 에서 뺌`); }]
      : [scopeIcon(x.name) + ' ' + x.name, () => add(x.name)]),
    ...['위키', '프로젝트'].filter((n) => !scopes.some((x) => x.name === n)).map((n) => [scopeIcon(n) + ' ' + n + ' (새로)', () => add(n)]),
    ['＋ 새 범위…', async () => { const n = (await uiPrompt('새 검색 범위 이름', '', { placeholder: '예: 위키, 프로젝트, 회사 문서' }))?.trim(); if (n) add(n); }],
  ];
}

// ───────── 빠른 열기 (⌘P) ─────────
const pal = { files: null, fset: new Set(), dset: new Set(), trees: [], at: null, dirs: [], ts: 0, heads: null, headsTs: 0, withHeads: store.get('palHeads', true), loading: null, items: [], sel: 0, dir: '', scope: '', rels: null };
// 떠 있는 패널(빠른 열기·내용 검색·열기 창)을 열기 전의 포커스: Esc 로 닫으면 되돌린다
let panelBack = null;
const keepFocus = () => { const a = document.activeElement; if (a && !a.closest('#palette, #find, #picker')) panelBack = a; };
const backFocus = () => { if (panelBack?.isConnected) panelBack.focus(); };
function openPalette() {
  keepFocus();
  closePicker(); if ($('#find') && !$('#find').hidden) closeFind();   // 떠 있는 패널은 하나만 (겹치면 뒤의 것이 키를 받는다)
  $('#palette').hidden = false; const inp = $('#pal-input'); inp.value = ''; inp.focus();
  pal.dir = searchDir(); setPalHeads(pal.withHeads, true); setPalScope(tabScope() || store.get('palScope', store.get('palInDir', false) ? '@dir' : ''));
  loadPalFiles();
}
// 받아 둔 파일 목록으로 바로 보여 주고, 서버 인덱스가 바뀌었을 때만 뒤에서 다시 받는다 (감시 불가면 항상: /api/files 가 재스캔을 일으킴)
// md 제목은 파일 목록과 따로 받는다 (처음엔 md 파일을 다 읽어야 해서 느릴 수 있으니 파일 목록부터 보여 준다)
function loadPalFiles() {
  return pal.loading ||= (async () => {
    const s = await api('GET', 'index');
    const redraw = () => { if (!$('#palette').hidden) filterPalette($('#pal-input').value, true); };
    const jobs = [];
    if (!(pal.files && s.ts === pal.ts && s.watching)) jobs.push(api('GET', 'files').then((r) => { setPalFiles(r); pal.ts = s.ts; redraw(); }),
      api('GET', 'worktrees').then((r) => { setPalTrees(r); redraw(); }).catch(() => {}));
    if (pal.withHeads && !(pal.heads && s.ts === pal.headsTs && s.watching)) {
      jobs.push(api('GET', 'headings').then((r) => { pal.heads = r.map(([f, line, lv, t]) => ({ f, line, lv, t, tl: t.toLowerCase() })); pal.headsTs = s.ts; redraw(); }));
    }
    await Promise.all(jobs);
  })().catch(() => {}).finally(() => { pal.loading = null; });
}
function setPalFiles(files) {
  pal.files = files; pal.dirs = dirsOf(files); pal.fset = new Set(files); pal.dset = new Set(pal.dirs); traitCache.clear();
  unityRoots = files.filter((f) => ('/' + f).endsWith('/ProjectSettings/ProjectVersion.txt')).map((f) => f.slice(0, -'ProjectSettings/ProjectVersion.txt'.length));
}
const dirsOf = (files) => { // 파일이 (하위 포함) 들어 있는 폴더들 (인덱스는 파일만 담는다)
  const set = new Set();
  for (const f of files) for (let d = f.lastIndexOf('/'); d > 0; d = f.lastIndexOf('/', d - 1)) { const dir = f.slice(0, d); if (set.has(dir)) break; set.add(dir); }
  return [...set];
};
// 찾을 대상: 이름만(파일·폴더) | 이름 + md 파일 안의 # 제목 (기억해 둔다)
function setPalHeads(on, quiet) {
  pal.withHeads = on;
  $('#pal-fonly').classList.toggle('on', !on); $('#pal-heads').classList.toggle('on', on);
  setPalPlaceholder();
  if (!quiet) { store.set('palHeads', on); if (on) loadPalFiles(); filterPalette($('#pal-input').value); $('#pal-input').focus(); }
}
$('#pal-fonly').onclick = () => setPalHeads(false); $('#pal-heads').onclick = () => setPalHeads(true);
const setPalPlaceholder = () => { $('#pal-input').placeholder = (pal.rels ? scopeSel(pal.scope, pal.dir).label + ' 안에서 ' : '') + (pal.withHeads ? '파일·폴더 이름 · md 제목 검색…' : '파일·폴더 이름 검색…'); };
// 최근에 연 파일 (최신순, 폴더별 저장). 검색 순위에 쓴다
const PAL_HISTORY_MAX = 100;
const palHistory = () => store.get(wsKey('palHistory'), []);
const rememberOpen = (p) => store.set(wsKey('palHistory'), [p, ...palHistory().filter((x) => x !== p)].slice(0, PAL_HISTORY_MAX));
// 가까운 순위 (작을수록 위): 최근 연 파일 / 열린 탭 > 선택한 폴더 안 > 최근 연 파일의 폴더 > 트리에서 펼친 폴더 > 나머지
const PAL_HERE = 1e3, PAL_DIR = 2e3, PAL_PRIO = 2.5e3, PAL_EXPANDED = 3e3, PAL_OTHER = 4e3;
function palRanker(recent) {
  const files = new Map(recent.map((p, i) => [p, i])), dirs = new Map(), here = pal.dir && !pal.rels ? pal.dir + '/' : '', prio = relsIn(prioRels());
  recent.forEach((p, i) => { const d = dirOf(p); if (!dirs.has(d)) dirs.set(d, i); });
  return (f) => {
    const i = files.get(f); if (i !== undefined) return i;
    if (here && f.startsWith(here)) return PAL_HERE;
    const d = dirOf(f), k = dirs.get(d);
    return k !== undefined ? PAL_DIR + k : prio(f) ? PAL_PRIO : state.expanded.has(d) ? PAL_EXPANDED : PAL_OTHER;   // 검색 범위 폴더는 펼친 폴더보다 먼저
  };
}
// 검색 범위: 전체 | 트리에서 선택한 폴더 | 검색 범위들 (고를 수 없으면 전체). 내용 검색의 범위 버튼과 같은 동작
function setPalScope(key) {
  const s = scopeSel(key, pal.dir); pal.scope = s.key; pal.rels = s.rels;
  drawScopeBtns($('#pal-where'), pal.scope, pal.dir, pickPalScope); setPalPlaceholder();
  filterPalette($('#pal-input').value);
}
const pickPalScope = (key) => { store.set('palScope', key); setPalScope(key); $('#pal-input').focus(); };
// 파일 이름 중심 검색 (PyCharm 의 Search Everywhere 와 비슷):
// 이름 접두 > 이름 내 부분일치(단어 경계 우선) > 이름 내 단어 첫 글자 일치 > 이름 내 낱말 순서 일치 > 경로 부분일치 > 폴더를 건너뛴 경로 > 경로 낱말 순서 일치.
// '/' 를 넣어 치면 폴더 경계부터 이름까지 이어진 경로가 맨 위.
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
// 경로로 친(붙여넣은) 검색어 정리: 앞뒤 공백·따옴표, 맨 앞 ./ ../ /, 끝의 줄 번호(:12, :12:3, #L12), 역슬래시. 경로가 아니면 그대로
function palPathQuery(q) {
  if (!/[/\\]/.test(q)) return q;
  const s = cleanPath(q).replace(/\\/g, '/').replace(/^(\.{1,2}\/)+/, '').replace(/(:\d+){1,2}:?$|#L\d+(-L?\d+)?$/i, '');
  return /^\/[^/]+\/./.test(s) ? s.slice(1) : s;
}
// 검색어에서 찾을 이름과 갈 줄을 나눈다: 'a.py:12' · 'a.py:12:3' · 'a.py#L12' · Java 'at com.x.Foo.run(Foo.java:12)' · Python 'File "a.py", line 12' · Java 'import com.x.Foo;'
function parsePalQuery(raw) {
  let q = raw.trim(), m;
  if ((m = q.match(/^File "(.+?)", line (\d+)/))) return { q: palPathQuery(m[1]), at: { line: +m[2] } };
  if ((m = q.match(/\(([^()\s]+:\d+)\)$/))) q = m[1];
  else if ((m = q.match(/^import\s+(?:static\s+)?([\w$.]+);?$/))) q = m[1];
  if ((m = q.match(/^(.*?[^:\s]):(\d+)(?::(\d+))?:?$/) || q.match(/^(.*\S)#L(\d+)(?:-L?\d+)?$/i))) return { q: palPathQuery(cleanPath(m[1])), at: { line: Math.max(1, +m[2]), col: m[3] ? Math.max(0, m[3] - 1) : 0 } };
  return { q: palPathQuery(q), at: null };
}
// 열어 둔 폴더(또는 검색 범위)의 이름부터 적은 경로에서 그 부분을 뗀 나머지: ~/projects 를 열고 'projects/a/b.java' → 'a/b.java'. 없으면 null
function restUnder(base, q) {
  const b = '/' + base.toLowerCase().split('/').filter(Boolean).join('/'), ql = q.toLowerCase();
  for (let k = ql.lastIndexOf('/'); k > 0; k = ql.lastIndexOf('/', k - 1)) if (b.endsWith('/' + ql.slice(0, k))) return q.slice(k + 1) || null;
  return null;
}
// 테스트 파일인가 (이름: test_x · x_test · x.test · x.spec · XTest, 폴더: tests/ 등)
const TEST_DIRS = new Set(['test', 'tests', '__tests__', 'spec', 'specs']), TEST_NAMES = new Set(['test', 'tests', 'conftest']);
const CAMEL_TESTS = ['Test', 'Tests', 'Spec', 'TestCase', 'IT'];
const TEST_HEADS = ['test_', 'test-', 'test.'], TEST_TAILS = ['_test', '-test', '.test', '_tests', '-tests', '.tests', '_spec', '-spec', '.spec'];
function isTestPath(f) {
  const dirs = f.split('/'), name = dirs.pop(), dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, sl = stem.toLowerCase();
  return TEST_NAMES.has(sl) || (stem.startsWith('Test') && isUp(stem[4] || '')) || TEST_HEADS.some((x) => sl.startsWith(x)) || TEST_TAILS.some((x) => sl.endsWith(x))
    || CAMEL_TESTS.some((x) => stem.endsWith(x)) || dirs.some((d) => TEST_DIRS.has(d.toLowerCase()) || d.endsWith('Test') || d.endsWith('_tests'));
}
// 빌드·생성·외부 결과물인가 → 그 폴더 이름의 위치 [시작, 끝), 확장자로만 알 수 있으면 [], 아니면 null. (build·target 은 서버가 이미 뺐고, src 아래의 것은 소스 package)
const GEN_DIRS = new Set(['generated', 'generated-sources', 'generated-test-sources', 'generated-src', '.pnpm-store', '.yarn', 'bower_components']);
const OUT_DIRS = new Set(['build', 'target', 'dist', 'out', 'vendor']);
const GEN_PAIRS = { bin: ['main', 'test', 'debug', 'release', 'generated-sources', 'generated-test-sources'], obj: ['debug', 'release'], 'web-inf': ['classes', 'lib'] };   // Eclipse·VS Code 의 Java 출력 bin/main 등 (bin/ 만으로는 스크립트 폴더일 수 있다)
const GEN_EXT = new Set('class jar war ear pyc pyo o obj a so dylib dll pdb map meta bc gbc bhc'.split(' '));
const GEN_TAILS = ['.min.js', '.min.css', '.g.dart', '.freezed.dart', '.pb.go', '_pb2.py', '_pb2_grpc.py', '_pb2.pyi'];
let unityRoots = [];
function genOf(f) {
  for (const u of unityRoots) if (['Library/', 'Temp/', 'Builds/'].some((d) => f.startsWith(u + d))) return [u.length, f.indexOf('/', u.length)];   // Unity 가 만드는 폴더
  const a = f.toLowerCase().split('/'), name = a.pop(); let off = 0, src = false;
  for (let i = 0; i < a.length; i++) {
    const d = a[i];
    if (GEN_DIRS.has(d) || d.endsWith('.app') || (OUT_DIRS.has(d) && !src) || (Object.hasOwn(GEN_PAIRS, d) && !src && GEN_PAIRS[d].includes(a[i + 1]))) return [off, off + d.length];
    if (d === 'src') src = true; off += d.length + 1;
  }
  return GEN_EXT.has(name.slice(name.lastIndexOf('.') + 1)) || GEN_TAILS.some((x) => name.endsWith(x)) ? [] : null;
}
const traitCache = new Map();   // 경로 → { test, gen, hidden: 숨은 폴더·파일 } (파일 목록을 새로 받으면 비운다)
function traitsOf(f) { let t = traitCache.get(f); if (!t) traitCache.set(f, (t = { test: isTestPath(f), gen: genOf(f), hidden: f.startsWith('.') || f.includes('/.') })); return t; }
// worktree: 같은 repo 를 여러 폴더에 펼쳐 둔 것. 지금 보는 쪽(없으면 본래 repo)에 같은 파일이 있으면 나머지는 사본으로 본다
function setPalTrees(list) {
  pal.trees = list.flatMap((x) => { const fam = { main: x.main, all: [...new Set([...(x.main === null ? [] : [x.main]), ...x.trees])] }; return fam.all.map((dir) => ({ dir, pre: dir && dir + '/', fam })); }).sort((a, b) => b.pre.length - a.pre.length);
}
function copyFinder(has, rels, dir) { // → (경로) => 사본이면 worktree 폴더의 위치 [시작, 끝), 아니면 null
  if (!pal.trees.length) return () => null;
  const treeOf = (p) => pal.trees.find((t) => p.startsWith(t.pre)), prime = new Map();
  for (const p of [...(rels || []), state.active, dir]) { const t = p && treeOf(p + '/'); if (t && !prime.has(t.fam)) prime.set(t.fam, t.dir); }
  return (f) => {
    const t = treeOf(f); if (!t) return null;
    const main = prime.get(t.fam) ?? t.fam.main ?? t.fam.all[0]; if (main === t.dir) return null;
    return has((main && main + '/') + f.slice(t.pre.length)) ? [0, t.dir.length] : null;
  };
}
function filterPalette(q, keepSel) {
  const pres = pal.rels ? pal.rels.map((r) => r + '/') : [''], preOf = (f) => pres.find((p) => f.startsWith(p)), inScope = (f) => preOf(f) !== undefined;
  const tabs = state.tabs.map((t) => t.path).filter((p) => !isMemo(p) && inScope(p));
  const rank = palRanker([...new Set([...palHistory(), ...tabs])]);
  const files = (pal.files || []).filter(inScope);
  const { q: pq, at } = parsePalQuery(q.normalize('NFC')), dotted = /^[\w$]+(\.[\w$]+){2,}$/.test(pq) ? pq.replace(/\./g, '/') : '', rests = new Map(pres.map((p) => [p, restUnder(state.root + '/' + p, pq)]));
  const match = (f) => { // 범위 폴더 이름 자체가 경로 일치로 잡히지 않도록 범위 아래 경로로만 비교
    const pre = preOf(f) || '', n = pre.normalize('NFC').length, sub = f.slice(pre.length).normalize('NFC'), rest = rests.get(pre);
    let m = matchFile(pq, sub);
    if (!m && rest) { // 열어 둔 폴더 이름부터 적은 경로: 바로 그 자리면 정확한 일치, 아니면 건너뛴 일치로
      if (sub.toLowerCase().startsWith(rest.toLowerCase()) && !sub.includes('/', rest.length)) m = { tier: sub.length === rest.length ? 7 : 8, pos: rangeOf(0, rest.length) };
      else if ((m = matchFile(rest, sub))) m = { ...m, tier: 10 };
    }
    if (!m && dotted) m = matchFile(dotted, sub);   // com.x.Foo → com/x/Foo.java
    return m && (n ? { ...m, pos: m.pos.map((p) => p + n) } : m);
  };
  const nameLen = (x) => x.f.length - x.f.lastIndexOf('/');
  const byName = (a, b) => nameLen(a) - nameLen(b) || a.f.length - b.f.length || (a.f < b.f ? -1 : a.f > b.f ? 1 : 0) || (a.h?.line ?? 0) - (b.h?.line ?? 0);
  const copyOf = copyFinder((p) => (pal.fset.has(p) || pal.dset.has(p)) && inScope(p), pal.rels, pal.dir), open = new Set(tabs);
  // 뒤로 보낼 것: 결과물은 맨 아래, worktree 사본은 그 위. 경로로 그 폴더를 짚어 찾았거나(사본은 탭에 열려 있어도) 그대로 둔다
  const sink = (f, pos) => {
    const named = (r) => pq.includes('/') && r.length && pos.some((p) => p >= r[0] && p < r[1]);
    const gen = traitsOf(f).gen; if (gen && !named(gen)) return 20;
    const c = open.has(f) ? null : copyOf(f.endsWith('/') ? f.slice(0, -1) : f); return c && !named(c) ? 10 : 0;
  };
  let res;
  if (pq) { // 일치 그룹 > 테스트·숨은 폴더(.x/)가 아닌 것 > 가까운 파일 순. 검색어에 test·spec 이 있으면 테스트 파일을, '.' 이 있으면 숨은 폴더를 내리지 않는다
    const ql = pq.toLowerCase(), demote = !ql.includes('test') && !ql.includes('spec'), test = (f) => ((demote && traitsOf(f).test) || (!ql.includes('.') && traitsOf(f).hidden) ? 1 : 0);
    // 그룹 (작을수록 위): 이름이 똑같음 -1 · 이름 접두 0 · 이름 단어 시작 0.3 · 구분자·순서만 다른 낱말들 0.4 · (이름에 낱말이 다 있음 4.3 · 이름+폴더에 나뉘어 있음 4.6) · md 제목 낱말 시작 1 · 이름 부분 2 · 이름 약어 3 · md 제목 부분 3.5 · 이름 낱말 순서 4 · md 제목 낱말 순서 5 · 경로 6 · 경로 낱말 순서 7
    // '/' 로 친 경로: 끝까지 같음 0 · 이름 앞부분까지 0.5 · 폴더를 건너뜀 0.7 · (경로 부분 6) · 건너뛰고 조각 중간 6.6
    const FILE_G = [0, 0.3, 2, 3, 4, 6, 7, 0, 0.5, 0.7, 6.6, -1, 0.4, 4.3, 4.6], HEAD_G = [1, 3.5, 5, 5.5];
    res = files.map((f) => ({ f, m: match(f) })).filter((x) => x.m).map((x) => ({ ...x, g: FILE_G[x.m.tier] + sink(x.f, x.m.pos), t: test(x.f), r: rank(x.f) }));
    for (const d of pal.dirs) { // 폴더 이름: 같은 일치 단계의 파일 바로 뒤. 이름이 똑같은 맨 위 폴더(repo 등)는 맨 앞
      if (!inScope(d)) continue;
      const m = match(d); if (m) res.push({ f: d, d: true, m, g: (m.tier === 11 && !d.includes('/') ? -1.1 : Math.max(FILE_G[m.tier], 0) + 0.1) + sink(d + '/', m.pos), t: test(d + '/'), r: rank(d) });
    }
    if (pal.withHeads && pal.heads && q.trim().length >= 2) { // 한 글자로는 제목이 쏟아지므로 두 글자부터
      for (const h of pal.heads) {
        if (!inScope(h.f)) continue;
        const m = matchText(q, h.t); if (m) res.push({ f: h.f, h, m, g: HEAD_G[m.tier] + sink(h.f, []), t: test(h.f), r: rank(h.f) });
      }
    }
    // 이름이 맞은 것(똑같음·접두·단어 시작)은 한 묶음으로 보고 얕은 곳(상위)부터. 뒤로 보낸 것(10·20)은 그대로 뒤에
    const grp = (g) => { const sunk = g >= 18 ? 20 : g >= 8.5 ? 10 : 0; return g - sunk < 1 ? sunk : g; };
    res = res.sort((a, b) => grp(a.g) - grp(b.g) || a.t - b.t || depthOf(a.f) - depthOf(b.f) || a.g - b.g || a.r - b.r || a.m.tier - b.m.tier || byName(a, b)).slice(0, 80);
  } else { // 검색어가 없으면 가까운 파일부터, 남는 자리는 나머지 파일로. 지금 보는 파일은 뺀다 → 열고 바로 Enter 면 직전 파일
    const low = (x) => (x.r >= PAL_HERE && traitsOf(x.f).gen ? 1 : 0);
    const near = [...new Set([...tabs, ...files.filter((f) => rank(f) < PAL_OTHER)])].filter((f) => f !== state.active).map((f) => ({ f, r: rank(f), m: { pos: [] } }))
      .sort((a, b) => low(a) - low(b) || a.r - b.r || byName(a, b)).slice(0, 80);
    const seen = new Set(near.map((x) => x.f)); res = near;
    for (const f of files) { if (res.length >= 80) break; if (!seen.has(f) && f !== state.active && !traitsOf(f).gen) res.push({ f, m: { pos: [] } }); }
  }
  const key = (x) => (x.h ? x.f + '#' + x.h.line : x.d ? x.f + '/' : x.f);
  const cur = keepSel && pal.items[pal.sel] && key(pal.items[pal.sel]);   // 목록이 뒤에서 갱신돼도 고르던 항목은 유지
  pal.at = at; pal.items = res; pal.sel = cur ? Math.max(0, res.findIndex((x) => key(x) === cur)) : 0; drawPalette();
}
function palOpen(x) { closePalette(); x.h ? openHeading(x.f, x.h) : x.d ? palOpenDir(x.f) : openFile(x.f, undefined, pal.at || undefined).then(focusEditor); }
// 폴더: 파일 화면에서는 트리에서 누른 것과 같게 (갤러리 미리보기 탭 + 트리에서 펼쳐 선택). 다른 화면에서는 화면을 바꾸지 않는다 (위키는 그 페이지, 프로젝트는 그 트리 안이면 펼쳐 선택)
function palOpenDir(f) {
  if (state.view === 'wiki' && wiki.map.get(f)) return openWikiNode(wiki.map.get(f));
  dirGallery(f);
  if (state.view === 'files') return revealInTree(f, true);
  const base = treeBase();
  if (state.view === 'projects' && base && f.startsWith(base + '/')) revealInTree(f, true, true);
}
// md 제목으로 이동: 편집/분할이면 그 줄로, 보기/스마트 편집이면 그려진 제목으로 스크롤
async function openHeading(f, h) {
  await openFile(f);
  const t = tabOf(f); if (!t || state.active !== f) return;
  if (t.mode === 'edit' || t.mode === 'split') { requestAnimationFrame(() => revealAt({ line: h.line })); return; }
  setTimeout(() => { // 미리보기는 setTimeout 0 뒤에 그려진다
    const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''), want = norm(h.t);
    const nth = (pal.heads || []).filter((x) => x.f === f && x.line < h.line && norm(x.t) === want).length;   // 같은 제목이 여러 번이면 몇 번째인지
    const el_ = [...document.querySelectorAll('#content .md :is(h1,h2,h3,h4,h5,h6)')].filter((e) => norm(e.textContent) === want)[nth];
    if (!el_) return;
    el_.scrollIntoView({ block: 'start' });
    el_.classList.remove('pal-flash'); void el_.offsetWidth; el_.classList.add('pal-flash');
  }, 0);
}
function drawPalette() {
  $('#pal-list').replaceChildren(...pal.items.map(({ f: path, m, h, d }, i) => {
    const f = path.normalize('NFC');   // 일치 위치는 NFC 기준
    const b0 = f.lastIndexOf('/') + 1, hl = new Set(m.pos);
    const part = (s, off) => { // 일치한 글자를 하이라이트
      const span = document.createDocumentFragment(); let run = '', on = false;
      const flush = () => { if (run) span.append(on ? el('mark', { textContent: run }) : run); run = ''; };
      [...s].forEach((ch, k) => { const h = hl.has(off + k); if (h !== on) { flush(); on = h; } run += ch; });
      flush(); return span;
    };
    const kind = kindOf(f);
    const li = d
      ? el('li', { className: 'dir' + (i === pal.sel ? ' sel' : ''), title: f + '/' },
        el('span', { className: 'ico', textContent: '📁' }),
        el('span', { className: 'pn' }, part(f.slice(b0), b0), '/'),
        el('span', { className: 'pd' }, part(f.slice(0, Math.max(b0 - 1, 0)), 0)))
      : h
      ? el('li', { className: 'hd' + (i === pal.sel ? ' sel' : ''), title: `${f}:${h.line}` },
        el('span', { className: 'ico k-md', textContent: '#'.repeat(Math.min(h.lv, 3)) }),
        el('span', { className: 'pn' }, part(h.t, 0)),
        el('span', { className: 'pd', textContent: f }))
      : el('li', { className: i === pal.sel ? 'sel' : '', title: f },
        el('span', { className: 'ico k-' + kind, textContent: iconOf(f) }),
        el('span', { className: 'pn' }, part(f.slice(b0), b0), pal.at ? el('span', { className: 'pal-ln', textContent: ':' + pal.at.line }) : ''),
        el('span', { className: 'pd' }, part(f.slice(0, Math.max(b0 - 1, 0)), 0)));
    li.onclick = () => palOpen(pal.items[i]);
    return dragOut(li, path);
  }));
  $('#pal-list .sel')?.scrollIntoView({ block: 'nearest' });
}
const closePalette = () => { $('#palette').hidden = true; };
$('#pal-input').oninput = (e) => {
  const inRoot = parsePalQuery(e.target.value).at && cleanPath(e.target.value).startsWith(state.root + '/');   // 작업 폴더 안의 '경로:줄' 은 여기서 찾아 그 줄로
  if (looksAbsPath(e.target.value) && !inRoot) { const v = e.target.value; closePalette(); openPicker('file', v, e.inputType === 'insertFromPaste'); return; }   // 절대경로·file:// → 경로로 열기 (폴더를 붙여넣었으면 갤러리)
  filterPalette(e.target.value);
};
$('#pal-input').onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;   // 한글 조합을 끝내는 Enter/화살표는 건너뛴다
  if (e.key === 'Escape') { closePalette(); backFocus(); }
  else if (e.key === 'Tab') { e.preventDefault(); pickPalScope(nextScope(pal.scope, pal.dir, e.shiftKey)); }   // 전체 → 선택한 폴더 → 위키 → 프로젝트 … (Shift: 거꾸로)
  else if (e.key === 'ArrowDown' || (e.ctrlKey && e.key.toLowerCase() === 'n')) { e.preventDefault(); pal.sel = Math.min(pal.sel + 1, pal.items.length - 1); drawPalette(); }
  else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key.toLowerCase() === 'p')) { e.preventDefault(); pal.sel = Math.max(pal.sel - 1, 0); drawPalette(); }
  else if (e.key === 'PageDown') { e.preventDefault(); pal.sel = Math.min(pal.sel + 8, pal.items.length - 1); drawPalette(); }
  else if (e.key === 'PageUp') { e.preventDefault(); pal.sel = Math.max(pal.sel - 8, 0); drawPalette(); }
  else if (e.key === 'Enter' && pal.items[pal.sel]) palOpen(pal.items[pal.sel]);
};
document.addEventListener('mousedown', (e) => { if (!$('#palette').hidden && !e.target.closest('#palette')) closePalette(); });

// 마크다운 서식 단축키 (편집기에서): ⌘/Ctrl+B 굵게, +I 기울임, +Shift+X 취소선, +Shift+C 인라인 코드, +K 링크. 같은 단축키를 다시 누르면 해제
function wrapSel(ta, mk) {
  const v = ta.value; let a = ta.selectionStart, b = ta.selectionEnd; const n = mk.length;
  let out, na, nb;
  if (mk[0] === '*') {   // 별표는 굵게(**)+기울임(*)이 겹칠 수 있어 바깥의 별표 개수로 판단: 홀수면 기울임, 2 이상이면 굵게
    while (b - a >= 2 && v[a] === '*' && v[b - 1] === '*') { a++; b--; }   // 마커까지 선택된 경우 안쪽만 대상으로
    let L = 0, R = 0; while (v[a - 1 - L] === '*') L++; while (v[b + R] === '*') R++;
    const m = Math.min(L, R), has = n === 1 ? m % 2 === 1 : m >= 2;
    if (has) { a -= n; b += n; out = v.slice(a + n, b - n); na = a; nb = a + out.length; }
    else { out = mk + v.slice(a, b) + mk; na = a + n; nb = na + (b - a); }
  } else {
    const sel = v.slice(a, b);
    if (sel.length >= 2 * n && sel.startsWith(mk) && sel.endsWith(mk)) { out = sel.slice(n, -n); na = a; nb = a + out.length; }   // 마커까지 선택됨
    else if (a >= n && v.slice(a - n, a) === mk && v.slice(b, b + n) === mk) { a -= n; b += n; out = sel; na = a; nb = a + sel.length; }   // 마커 바로 안쪽 선택
    else { out = mk + sel + mk; na = a + n; nb = na + sel.length; }
  }
  ta.setSelectionRange(a, b); document.execCommand('insertText', false, out); ta.setSelectionRange(na, nb);
}
function linkSel(ta) {
  const a = ta.selectionStart, b = ta.selectionEnd, sel = ta.value.slice(a, b);
  const isUrl = /^(https?:\/\/|mailto:)\S+$/i.test(sel.trim());
  const text = isUrl ? '' : sel, url = isUrl ? sel.trim() : 'url';
  document.execCommand('insertText', false, `[${text}](${url})`);
  if (isUrl || !sel) ta.setSelectionRange(a + 1, a + 1 + text.length);                       // 글자를 쓰게 [] 안에 커서
  else ta.setSelectionRange(a + text.length + 3, a + text.length + 3 + url.length);          // 'url' 을 바로 덮어쓰게 선택
}
document.addEventListener('keydown', (e) => {
  const ta = taOf(e.target); if (!ta || !(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing) return;
  if (!(ta.classList.contains('sb-ta') || (ta.classList.contains('editor') && cur()?.kind === 'md'))) return;
  const k = e.key.toLowerCase(); let fn = null;
  if (!e.shiftKey && k === 'b') fn = () => wrapSel(ta, '**');
  else if (!e.shiftKey && k === 'i') fn = () => wrapSel(ta, '*');
  else if (e.shiftKey && k === 'x') fn = () => wrapSel(ta, '~~');
  else if (e.shiftKey && k === 'c') fn = () => wrapSel(ta, '`');
  else if (!e.shiftKey && k === 'k') fn = () => linkSel(ta);
  if (!fn) return;
  e.preventDefault(); e.stopImmediatePropagation(); fn();   // ⌘B(사이드바 토글) 등 전역 단축키보다 우선
}, true);

// 줄 주석 토글 (⌘/Ctrl+/, IntelliJ·PyCharm 처럼): 선택한 줄들(선택이 없으면 커서 줄)을 주석 처리/해제.
// 빈 줄을 뺀 모든 줄이 이미 주석이면 해제, 아니면 가장 얕은 들여쓰기 위치에 'prefix ' 를 붙인다. 선택이 없으면 커서는 다음 줄로
const CMT = (() => {
  const m = {};
  const add = (c, exts) => exts.split(' ').forEach((x) => { m[x] = c; });
  add(['//'], 'js mjs cjs jsx ts tsx mts cts java kt kts scala groovy gradle go rs c h cc cpp cxx hpp hh cs swift dart php jsonc json5 proto scss less sass zig v sol');
  add(['#'], 'py pyi pyw sh bash zsh fish yml yaml toml rb pl pm r jl tf tfvars hcl nix conf cfg properties env cmake mk dockerfile makefile gitignore dockerignore gitattributes editorconfig bashrc zshrc profile bash_profile ps1 coffee cr ex exs nim');
  add(['--'], 'sql lua hs elm ada');
  add([';'], 'ini clj cljs edn el lisp scm asm s');
  add(['%'], 'tex sty erl m');
  add(['<!--', '-->'], 'md markdown mdx html htm xml svg vue xhtml plist');
  add(['/*', '*/'], 'css');
  return m;
})();
// 여러 줄을 선택(끌기·Shift+↑↓·⌘A·주석 토글)할 때 브라우저가 선택 끝(긴 줄의 오른쪽)을 보이려고 가로 스크롤을 오른쪽으로 옮겨
// 줄 앞부분이 안 보이게 되는 것을 막는다: 선택이 여러 줄에 걸쳐 있는 동안 가로 위치는 선택을 시작할 때의 위치로 고정.
// 트랙패드·휠로 직접 가로 스크롤한 것은 그대로 둔다
function keepLeftOnMultiSel(ta) {
  let left = ta.scrollLeft, userAt = 0;
  const multi = () => ta.selectionStart !== ta.selectionEnd && ta.value.lastIndexOf('\n', ta.selectionEnd - 1) >= ta.selectionStart;
  ta.addEventListener('wheel', (e) => { if (e.deltaX || e.shiftKey) userAt = Date.now(); }, { passive: true });
  ta.addEventListener('scroll', () => {
    if (!multi() || Date.now() - userAt < 300) { left = ta.scrollLeft; return; }
    if (ta.scrollLeft !== left) ta.scrollLeft = left;   // 다시 scroll 이벤트가 나 강조·줄번호 레이어도 맞춰진다
  });
}
function cmtOf(path) {
  const name = (path || '').split('/').pop().toLowerCase();
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name;   // Makefile, Dockerfile, .gitignore 같은 이름도 그대로
  return CMT[ext] || (/^(dockerfile|makefile|\.env)/.test(name) ? ['#'] : null);
}
function toggleComment(ta, [open, close = '']) {
  const v = ta.value, a = ta.selectionStart, ranged = a !== ta.selectionEnd; let b = ta.selectionEnd;
  if (ranged && v[b - 1] === '\n' && b - 1 > a) b--;   // 다음 줄 맨 앞까지 선택된 경우 그 줄은 제외
  const ls0 = v.lastIndexOf('\n', a - 1) + 1, le = v.indexOf('\n', b), end = le < 0 ? v.length : le;
  const lines = v.slice(ls0, end).split('\n'), body = lines.filter((l) => l.trim());
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('^(\\s*)' + esc(open) + ' ?(.*?)' + (close ? ' ?' + esc(close) + '\\s*$' : '$'));
  const isCmt = (l) => re.test(l) && (!close || l.trimEnd().endsWith(close));
  const un = body.length > 0 && body.every(isCmt);
  const ind = Math.min(...(body.length ? body : lines).map((l) => l.match(/^\s*/)[0].length));
  const out = lines.map((l) => {
    if (un) return isCmt(l) ? l.replace(re, '$1$2') : l;
    if (!l.trim() && body.length) return l;   // 빈 줄은 그대로 (한 줄짜리 빈 줄이면 주석만 넣는다)
    return l.slice(0, ind) + open + ' ' + l.slice(ind) + (close ? ' ' + close : '');
  });
  const text = out.join('\n'); if (text === lines.join('\n')) return;
  ta.focus(); ta.setSelectionRange(ls0, end);
  document.execCommand('insertText', false, text);   // ⌘Z 로 되돌릴 수 있게
  if (ranged) return ta.setSelectionRange(ls0, ls0 + text.length);
  const nl = ta.value.indexOf('\n', ls0);   // 선택이 없으면 다음 줄로 (같은 열 근처) → 연달아 누르면 아래 줄들이 차례로
  if (nl < 0) { const c = ls0 + Math.max(0, a - ls0 + (out[0].length - lines[0].length)); ta.setSelectionRange(c, c); return; }
  const nEnd = ta.value.indexOf('\n', nl + 1), c = Math.min(nl + 1 + (a - ls0), nEnd < 0 ? ta.value.length : nEnd);
  ta.setSelectionRange(c, c);
}
document.addEventListener('keydown', (e) => {
  const ta = taOf(e.target); if (!ta || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.isComposing || e.code !== 'Slash') return;
  if (!ta.classList.contains('editor') && !ta.classList.contains('sb-ta')) return;
  const t = cur(); if (!t) return;
  const c = t.kind === 'sql' || t.kind === 'sqlview' ? ['--'] : ta.classList.contains('sb-ta') ? CMT.md : cmtOf(t.scriptPath || t.path);
  if (!c) return;
  e.preventDefault(); e.stopImmediatePropagation(); toggleComment(ta, c);
}, true);
// Home / End: 페이지 처음·끝이 아니라 현재 줄의 처음·끝으로 (macOS 기본 동작 대체 — 편집기·SQL·커밋 메시지 같은 textarea 와
// 필터·검색·폼 같은 한 줄 입력칸 모두. ⌘/Ctrl 조합은 기본 동작 유지)
const LINE_INPUT = /^(text|search|url|tel|email|password|)$/;
document.addEventListener('keydown', (e) => {
  const ta = e.target;
  if ((e.key !== 'Home' && e.key !== 'End') || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  if (ta?.tagName !== 'TEXTAREA' && !(ta?.tagName === 'INPUT' && LINE_INPUT.test(ta.getAttribute('type') || ''))) return;
  e.preventDefault();
  const v = ta.value, from = ta.selectionDirection === 'backward' ? ta.selectionStart : ta.selectionEnd;   // 움직이는 쪽 끝
  const anchor = ta.selectionDirection === 'backward' ? ta.selectionEnd : ta.selectionStart;
  const pos = e.key === 'Home' ? v.lastIndexOf('\n', from - 1) + 1 : (v.indexOf('\n', from) < 0 ? v.length : v.indexOf('\n', from));
  if (e.shiftKey) ta.setSelectionRange(Math.min(anchor, pos), Math.max(anchor, pos), pos < anchor ? 'backward' : 'forward');
  else ta.setSelectionRange(pos, pos);
  ta.blur(); ta.focus();   // 긴 줄에서 커서가 보이도록 가로 스크롤 (선택은 유지됨)
}, true);
// ───────── 트리에서 ⌘/Ctrl+C → 선택한 파일/폴더의 전체 경로 복사 (Shift 를 같이 누르면 프로젝트 기준 상대 경로) ─────────
function selectedPath(relative) {
  const sel = state.selected || '';
  if (isMemo(sel) || isExt(sel) || isGal(sel)) return absOf(sel);
  return relative ? (sel || '.') : (sel ? state.root + '/' + sel : state.root);
}
const inTree = () => !!document.activeElement?.closest('#tree');
// 위키에서는 위키 트리나 위쪽 탭을 고른 상태(글자 선택·입력칸이 아닐 때)의 ⌘C 가 보고 있는 문서의 경로 (본문 없는 폴더 페이지는 폴더)
function wikiCopyPath(relative) {
  const t = cur(), a = document.activeElement;
  if (state.view !== 'wiki' || !t || t.kind === 'gallery' || String(getSelection())) return null;
  if (a && a !== document.body && !a.closest('#wiki-tree, #tabs, #activity')) return null;
  const n = wikiNodeOf(t), rel = t.kind === 'wikidir' ? t.key : n?.file || t.path;
  if (isMemo(rel) || isExt(rel) || isDrop(rel) || rel.startsWith('@')) return null;
  return relative ? rel || '.' : rel ? state.root + '/' + rel : state.root;
}
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== 'c') return;
  const p = inTree() ? selectedPath(e.shiftKey) : wikiCopyPath(e.shiftKey); if (p === null) return;
  e.preventDefault(); copy(p, e.shiftKey ? '상대 경로 복사됨' : '전체 경로 복사됨');
}, true);
document.addEventListener('copy', (e) => { // 메뉴(네이티브 앱의 편집 > 복사하기)로 들어온 복사 요청
  if (String(getSelection())) return;
  const p = inTree() ? selectedPath(false) : wikiCopyPath(false); if (p === null) return;
  e.preventDefault(); e.clipboardData.setData('text/plain', p); toast('전체 경로 복사됨');
});

// ───────── 단축키 ─────────
document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey; if (!mod) return;
  const k = e.key.toLowerCase();
  if (k === 's') { e.preventDefault(); save(); }
  else if (k === 'p' && !e.shiftKey) { e.preventDefault(); openPalette(); }
  else if (k === 'o' && !e.altKey) { e.preventDefault(); openPicker(e.shiftKey ? 'dir' : 'file'); }   // ⌘/Ctrl+O: 파일 열기, +Shift: 폴더(워크스페이스) 전환
  else if ((e.code === 'BracketLeft' || e.code === 'BracketRight') && !e.shiftKey && !e.altKey) { e.preventDefault(); navStep(e.code === 'BracketLeft' ? -1 : 1); }   // ⌘[ 뒤로 / ⌘] 앞으로
  else if (k === 'b') { e.preventDefault(); document.body.classList.toggle('no-side'); store.set('noSide', document.body.classList.contains('no-side')); }
  else if (k === 'w' && ['#palette', '#find', '#picker'].some((s) => $(s) && !$(s).hidden)) { e.preventDefault(); closePalette(); closeFind(); closePicker(); backFocus(); }
  else if (k === 'w' && cur()) { e.preventDefault(); closeTab(state.active); }
  else if (e.code === 'KeyN' && e.altKey) { e.preventDefault(); newMemo(); }
  else if (k === ',') { e.preventDefault(); $('#settings') && !$('#settings').hidden ? ($('#settings').hidden = true) : openSettings(); }
  else if (e.code === 'KeyF' && e.shiftKey && !e.altKey) { e.preventDefault(); openFind(); }   // code: 한글 입력 상태에서도
  else if (k === 'f' && !e.shiftKey && !e.altKey) { e.preventDefault(); openFileFind(); }
  else if (((k === 'r' && !e.altKey) || (e.code === 'KeyF' && e.altKey && IS_MAC) || (k === 'h' && !IS_MAC && !e.altKey)) && !e.shiftKey && canReplace()) { // 바꾸기: ⌘R / Ctrl+R (PyCharm), ⌥⌘F · Ctrl+H (VS Code). 편집할 수 없는 화면에선 ⌘R 은 새로고침 그대로
    e.preventDefault(); fb.rAt = Date.now(); openFileReplace();
  }
  else if (k === 'g' && fb.open) { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
  else if (e.code === 'KeyL' && e.altKey) { e.preventDefault(); prettify(); }
  else if (k === 'e' && cur() && MODES[cur().kind]) { // 보기 ↔ 편집
    e.preventDefault(); const t = cur(); const ms = MODES[t.kind].map((m) => m[0]);
    if (t.blame) { t.blame = null; renderToolbar(); renderContent(); return; }   // Blame 화면 → 원래 보기로
    t.mode = ms[(ms.indexOf(t.mode) + 1) % ms.length]; persistTabs(); renderToolbar(); renderContent();
  }
});

// ───────── 코드 이동: ⌘/Ctrl+B · ⌘(Ctrl)+클릭 (IntelliJ 처럼) ─────────
// 쓰인 곳에서 누르면 정의로, 정의에서 누르면 쓰인 곳 목록. 지역 변수·매개변수는 열린 파일 안에서(symbols.js), 나머지는 서버가 그 파일의 repo 에서 찾는다.
// 타입 추론은 하지 않으므로 후보가 여럿이면 import·변수의 타입·같은 파일로 좁혀 보고, 그래도 하나로 안 정해지면 목록을 보여 준다.
const codeFam = (t) => (t && t.kind === 'text' && !t.blame && (!t.path.startsWith('@') || isExt(t.path)) ? SYM.famOf(t.path) : null);
const relOf = (abs) => (abs.startsWith(state.root + '/') ? abs.slice(state.root.length + 1) : '@ext' + abs);
let symSeq = 0;
async function goSymbol(ta, at) {
  const t = cur(), fam = codeFam(t); if (!fam) return;
  const doc = ta.view.state.doc, pos = at ?? ta.selectionStart, l = doc.lineAt(pos), w = SYM.wordAt(fam, l.text, pos - l.from);
  if (!w || SYM.isKeyword(fam, w.name)) { toast('이름 위에 커서를 두고 눌러 주세요'); return; }
  const lines = doc.toString().split('\n'), row = l.number - 1, { name, col } = w, here = { line: row + 1, col, len: name.length };
  const b = l.text.slice(0, col), a = l.text.slice(col + name.length), c = SYM.classify(fam, l.text, col, name);
  const member = SYM.isMember(fam, b), key = fam === 'js' && /^\s*:/.test(a) && /(?:^|[{,])\s*$/.test(b) || fam === 'py' && /^\s*=(?!=)/.test(a) && /[(,]\s*$/.test(b);   // 객체 key · 이름=값 인자는 지역 변수가 아니다
  const local = c.def || c.k === 'comment' ? null : !member && !key ? SYM.localDef(fam, lines, row, col, name) : null;
  if (local) { symJump(t.path, here, { path: t.path, line: local.row + 1, col: local.col, len: name.length }); return; }
  const self = !c.def && !member && SYM.isParamAt(fam, lines, row, col, name);   // 커서가 매개변수 자리 자체인지 (그 줄 모양만으로는 모를 때)
  if ((c.def && !(c.k === 'var' && /(?:self|this|cls)\.$/.test(b))) || self) {
    const sc = c.k === 'var' || c.k === 'param' || self ? SYM.scopeOf(fam, lines, row, self ? 'param' : c.k) : null;
    if (sc) {   // 지역 이름: 그 함수 안에서만
      const refs = [];
      for (let r = sc[0]; r <= sc[1]; r++) for (const k of SYM.occurs(lines[r], name)) { const x = SYM.classify(fam, lines[r], k, name); if (!(r === row && k === col) && !SYM.isMember(fam, lines[r].slice(0, k))) refs.push({ path: t.path, line: r + 1, col: k, len: name.length, text: lines[r], k: x.k, def: x.def }); }
      showSyms({ name, from: here, path: t.path, mode: 'refs', items: refs, where: '이 함수' }); return;
    }
    return symRefs(t, name, here, 'repo');
  }
  const seq = ++symSeq, imp = importOf(fam, lines, name, b, t.path), want = imp.name || name;
  await flushAll();
  let r; try { r = await api('GET', 'symbol', { path: t.path, name: want, defs: 1 }); } catch (e) { toast('찾지 못함: ' + e.message); return; }
  if (seq !== symSeq || cur() !== t) return;   // 그사이 다른 곳으로 갔다
  const defs = rankDefs(r.defs, { fam, t, lines, row, name: want, b, a, imp });
  if (!defs.length) { toast(`'${want}' 의 정의를 찾지 못해 쓰인 곳을 보여 드립니다`, 2600); return symRefs(t, want, here, 'repo'); }
  const far = r.scope === 'all' && r.canWiden && defs[0].score < 90;   // 다른 repo 에서 이름만 같은 것: 바로 가지 않고 보여 준다
  if (!far && (defs.length === 1 || defs[0].score - defs[1].score >= 40)) { symJump(t.path, here, defs[0]); return; }
  showSyms({ name: want, from: here, path: t.path, mode: 'defs', items: defs, where: far ? `${r.repo} 에는 없어서 다른 repo 에서` : r.scope === 'all' ? '작업 폴더 전체' : r.repo });
}
async function symRefs(t, name, from, scope) {
  const seq = ++symSeq; await flushAll();
  let r; try { r = await api('GET', 'symbol', { path: t.path, name, scope }); } catch (e) { toast('찾지 못함: ' + e.message); return; }
  if (seq !== symSeq || cur() !== t) return;
  const dir = dirOf(t.path), order = (x) => { const tr = traitsOf(x.path); return (x.path === t.path ? 0 : dirOf(x.path) === dir ? 1 : 2) + (x.k === 'import' ? 4 : 0) + (tr.test ? 8 : 0) + (tr.gen ? 16 : 0) + (x.k === 'comment' ? 32 : 0); };
  const items = r.refs.map((x) => ({ ...x, path: relOf(x.path) })).filter((x) => !(x.path === t.path && x.line === from.line && x.col === from.col)).map((x) => [order(x), x]).sort((p, q) => p[0] - q[0] || p[1].path.localeCompare(q[1].path) || p[1].line - q[1].line).map((x) => x[1]);
  showSyms({ name, from, path: t.path, mode: 'refs', items, total: r.truncated ? r.refCount : 0, where: r.scope === 'all' ? '작업 폴더 전체' : r.repo, scope: r.scope, canWiden: r.canWiden });
}
// 이 이름(또는 앞의 `이름.`)을 어디서 import 했는지 → { name: 별명이면 본래 이름, hints: 경로 끝부분들, q: 앞의 이름 }
function importOf(fam, lines, name, b, path) {
  const out = { hints: [], q: /([\w$]+)\s*(?:\(\s*\))?\s*(?:\?\.|\.|->|::)\s*$/.exec(b)?.[1] || '' }, src = lines.join('\n'), esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), who = out.q || name;
  let m;
  if (fam === 'java') {
    const re = new RegExp(`^\\s*import\\s+(static\\s+)?([\\w.]+)\\.${esc(who)}\\s*;?\\s*$`, 'gm');
    while ((m = re.exec(src))) out.hints.push(m[2].replace(/\./g, '/') + (m[1] ? '' : '/' + who));
  } else if (fam === 'py') {
    const re = /^[ \t]*from[ \t]+([\w.]+)[ \t]+import[ \t]+(\([^)]*\)|[^\n#]*)/gm;
    while ((m = re.exec(src))) for (const part of m[2].replace(/[()]/g, '').split(',')) {
      const [n, as] = part.trim().split(/\s+as\s+/); if ((as || n) !== who) continue;
      const mod = m[1].replace(/^\.+/, '').replace(/\./g, '/');
      if (out.q) out.hints.push((mod ? mod + '/' : '') + n, mod); else { out.name = n; out.hints.push(mod || dirOf(path)); }
    }
    const im = /^[ \t]*import[ \t]+([^\n#]+)/gm;
    while (out.q && (m = im.exec(src))) for (const part of m[1].split(',')) { const [n, as] = part.trim().split(/\s+as\s+/); if ((as || n.split('.').pop()) === who) out.hints.push(n.replace(/\./g, '/')); }
  } else if (fam === 'js') {
    const re = /(?:import|export)\s+([^;'"]*?)\s*from\s*['"]([^'"]+)['"]|(?:const|let|var)\s+([^=;]+?)\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*['"]([^'"]+)['"]/g;
    while ((m = re.exec(src))) {
      const names = m[1] || m[3] || '', spec = m[2] || m[4], hit = new RegExp(`(?:([\\w$]+)\\s*(?:\\bas\\b|:)\\s*)?(?<![\\w$])${esc(who)}(?![\\w$])(?!\\s*(?:\\bas\\b|:))`).exec(names); if (!hit) continue;
      if (hit[1] && !out.q && hit[1] !== 'default') out.name = hit[1];
      if (/^\./.test(spec)) { const parts = dirOf(path).split('/'); for (const s of spec.split('/')) { if (s === '..') parts.pop(); else if (s !== '.') parts.push(s); } out.hints.push(parts.filter(Boolean).join('/').replace(/\.[cm]?[jt]sx?$/, '')); }
      else out.hints.push(spec.replace(/^@\w*\//, ''));
    }
  } else if (fam === 'go' && out.q && (m = new RegExp(`"([^"\\n]*\\b${esc(out.q)})"`).exec(src))) out.hints.push(m[1].split('/').slice(-2).join('/'));
  return out;
}
function rankDefs(defs, { fam, t, lines, row, name, b, a, imp }) {
  const { q } = imp, mine = SYM.ownerOf(fam, lines, row).owner, self = /^(?:this|self|cls|super)$/.test(q), call = /^\s*\(/.test(a);
  let type = '';   // 앞의 이름이 가리키는 타입: 대문자면 그 자체, 아니면 이 파일에서 선언한 타입
  if (q && !self) {
    if (/^[A-Z]/.test(q) && !/^[A-Z0-9_]+$/.test(q)) type = q;
    else { const s = lines.join('\n'), e = q.replace(/\$/g, '\\$'); type = (new RegExp(`(?<![\\w$.])([A-Z][\\w$]*)(?:<[^;=(){}\\n]*>)?[ \\t*&]+${e}\\b`).exec(s) || new RegExp(`(?<![\\w$])${e}\\s*:\\s*(?:[\\w]+\\.)*([A-Z]\\w*)`).exec(s) || new RegExp(`(?<![\\w$])${e}\\s*(?::=|=)\\s*(?:new\\s+|await\\s+|&)?(?:\\w+\\.)*([A-Z]\\w*)\\s*[({]`).exec(s) || [])[1] || ''; }
  }
  const cur_ = traitsOf(t.path), snake = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  const at = (p, h) => { const x = '/' + p.replace(/\.\w+$/, ''); return !!h && (x.endsWith('/' + h) || x.endsWith('/' + h + '/index') || x.endsWith('/' + h + '/__init__') || (fam === 'go' && ('/' + dirOf(p)).endsWith('/' + h))); };
  let list = defs.map((d) => ({ ...d, path: relOf(d.path) }));
  const strong = list.filter((d) => !d.weak && !(d.inFn && d.k === 'var')); if (strong.length) list = strong;   // 다른 함수의 지역 변수·선언뿐인 것은 달리 없을 때만
  for (const d of list) {
    const tr = traitsOf(d.path), base = d.path.slice(d.path.lastIndexOf('/') + 1).replace(/\.\w+$/, ''), same = d.path === t.path;
    let s = 0;
    if (imp.hints.some((h) => at(d.path, h))) s += 100;
    if (type) { if (d.owner === type || (!d.owner && (base === type || base === snake(type)))) s += 100; else if (d.owner === type + 'Impl') s += 95; }
    else if (q && !self && (snake(base) === snake(q) || snake(d.owner || '') === snake(q))) s += 45;
    if (same) s += self || !q ? 50 : 10;
    if ((self || !q) && mine && d.owner === mine && same) s += 45;
    if (dirOf(d.path) === dirOf(t.path)) s += 15;
    if (tr.test && !cur_.test) s -= 45;
    if (tr.gen && !cur_.gen) s -= 60;
    if (call ? d.k === 'fn' || d.k === 'type' : d.k !== 'fn') s += 6;
    d.score = s;
  }
  return list.sort((x, y) => y.score - x.score || x.path.localeCompare(y.path) || x.line - y.line);
}
async function symJump(path, from, to) {
  const i0 = nav.i;
  await openFile(to.path, undefined, { line: to.line, col: to.col, len: to.len });
  if (state.active !== to.path) return;
  marks.fwd = []; marks.back = marks.back.filter((m) => m.i <= nav.i);
  if (to.path === path) { marks.back.push({ i: nav.i, p: path, from, to }); if (marks.back.length > 200) marks.back.shift(); }
  else if (nav.i === i0 + 1) marks.hop.set(i0, { p: path, from, q: to.path, to });   // 다른 파일로: 탭 기록이 돌아가고, 커서는 여기 적어 둔 자리로
}
// 같은 파일 안에서 옮긴 것도 ⌘[ / ⌘] 로 오가게: 탭 기록(nav)의 몇 번째 화면에서 옮겼는지와 함께 기억한다
const marks = { back: [], fwd: [], hop: new Map() };
function hopTo(d) {   // 탭 기록으로 파일을 오간 뒤: 떠난 자리 / 갔던 자리로 커서를
  const m = marks.hop.get(d < 0 ? nav.i : nav.i - 1), p = state.active; if (!m || p !== (d < 0 ? m.p : m.q)) return;
  requestAnimationFrame(() => { if (state.active === p) revealAt(d < 0 ? m.from : m.to); });
}
function markStep(d) {
  const src = d < 0 ? marks.back : marks.fwd, m = src[src.length - 1];
  if (!m || m.i !== nav.i || m.p !== state.active || !edTa()?.cm) return false;
  src.pop(); (d < 0 ? marks.fwd : marks.back).push(m); revealAt(d < 0 ? m.from : m.to); return true;
}

// 목록 팝업: 위 = 고르기(글자를 치면 거르기), 아래 = 고른 곳의 앞뒤 코드
const syms = { all: [], items: [], sel: 0, o: null, cache: new Map() };
const symBox = el('div', { id: 'syms', hidden: true }); document.body.append(symBox);
const SYM_TAG = { type: '타입', fn: '함수', var: '변수', prop: '필드', ctor: '생성자', param: '인자', import: 'import', comment: '주석' };
const closeSyms = (focus) => { if (symBox.hidden) return; symBox.hidden = true; syms.cache.clear(); if (focus) edTa()?.focus(); };
function showSyms(o) {
  if (!o.items.length && !(o.canWiden && o.scope === 'repo')) { closeSyms(true); toast(`'${o.name}' 이(가) 쓰인 곳이 없습니다 (${o.where})`, 2600); return; }
  const refs = o.items.filter((x) => x.k !== 'comment');
  if (o.mode === 'refs' && refs.length === 1 && o.items.length === 1 && o.scope !== 'all') { closeSyms(); symJump(o.path, o.from, refs[0]); return; }   // 한 곳뿐이면 바로
  syms.o = o; syms.all = o.items; syms.cache.clear();
  const q = plainInput(el('input', { placeholder: '걸러 보기 (파일 이름·코드)…' })), files = new Set(o.items.map((x) => x.path)).size;
  const wide = o.canWiden ? el('button', { className: 'btn', title: 'Tab', textContent: o.scope === 'all' ? '이 repo 만' : '작업 폴더 전체' }) : '';
  const widen = () => { if (o.canWiden) symRefs(cur(), o.name, o.from, o.scope === 'all' ? 'repo' : 'all'); };
  if (wide) wide.onclick = widen;
  symBox.replaceChildren(
    el('div', { className: 'sy-h' }, el('b', { textContent: o.name }), el('span', { textContent: `${o.mode === 'defs' ? '정의' : '쓰인 곳'} ${(o.total || o.items.length).toLocaleString()}개${files > 1 ? ` · ${files}개 파일` : ''} · ${o.where}${o.total ? ` (처음 ${o.items.length.toLocaleString()}개)` : ''}` }), q, wide),
    el('div', { className: 'sy-l' }), el('div', { className: 'sy-p' }));
  q.oninput = () => { const ws = q.value.toLowerCase().split(/\s+/).filter(Boolean); syms.items = syms.all.filter((x) => { const s = (x.path + ' ' + x.text).toLowerCase(); return ws.every((w) => s.includes(w)); }); syms.sel = 0; drawSyms(); };
  q.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const k = e.key, go = (d) => { e.preventDefault(); e.stopPropagation(); syms.sel = Math.max(0, Math.min(syms.items.length - 1, syms.sel + d)); pickSym(); };
    if (k === 'Escape' || (e.code === 'KeyB' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); e.stopPropagation(); closeSyms(true); }
    else if (k === 'ArrowDown' || (e.ctrlKey && e.code === 'KeyN')) go(1);
    else if (k === 'ArrowUp' || (e.ctrlKey && e.code === 'KeyP')) go(-1);
    else if (k === 'PageDown') go(10); else if (k === 'PageUp') go(-10);
    else if (k === 'Tab') { e.preventDefault(); widen(); }
    else if (k === 'Enter') { e.preventDefault(); openSym(syms.items[syms.sel]); }
  };
  symBox.hidden = false; syms.items = syms.all; syms.sel = 0; drawSyms(); q.focus();
}
function openSym(x) { if (!x) return; const o = syms.o; closeSyms(); symJump(o.path, o.from, x); }
const SYM_ROWS = 1000;
function drawSyms() {
  const box = symBox.querySelector('.sy-l');
  box.replaceChildren(...syms.items.slice(0, SYM_ROWS).map((x, i) => {
    const cut = Math.max(0, Math.min(x.text.length - x.text.trimStart().length, x.col)), from = x.col - cut > 90 ? x.col - 60 : cut, b0 = x.path.lastIndexOf('/') + 1;
    const r = el('div', { className: 'sy-r' + (x.k === 'comment' ? ' cm' : ''), title: `${x.path}:${x.line}` },
      el('span', { className: 'f' }, x.path.slice(b0), el('i', { textContent: ':' + x.line })),
      el('span', { className: 'c' }, (from > cut ? '…' : '') + x.text.slice(from, x.col), el('mark', { textContent: x.text.slice(x.col, x.col + x.len) }), x.text.slice(x.col + x.len, x.col + x.len + 200)),
      SYM_TAG[x.k] ? el('span', { className: 'g' + (x.def ? ' d' : ''), textContent: (x.owner ? x.owner + ' · ' : '') + SYM_TAG[x.k] }) : '',
      el('span', { className: 'd', textContent: x.path.slice(0, Math.max(0, b0 - 1)) }));
    r.onclick = () => openSym(x); return r;
  }));
  if (!syms.items.length) box.append(el('div', { className: 'sy-0', textContent: syms.all.length ? '맞는 것이 없습니다' : `${syms.o.where} 안에는 쓰인 곳이 없습니다 — Tab: 작업 폴더 전체에서 찾기` }));
  pickSym();
}
async function pickSym() {
  const rows = symBox.querySelectorAll('.sy-r'), x = syms.items[syms.sel], pv = symBox.querySelector('.sy-p');
  symBox.querySelector('.sy-r.sel')?.classList.remove('sel'); rows[syms.sel]?.classList.add('sel'); rows[syms.sel]?.scrollIntoView({ block: 'nearest' });
  if (!x) { pv.replaceChildren(); return; }
  try {
    if (!syms.cache.has(x.path)) syms.cache.set(x.path, tabOf(x.path)?.content ?? (await api('GET', 'file', { path: x.path })).content);
    if (syms.items[syms.sel] !== x || symBox.hidden) return;
    pv.replaceChildren(el('div', { className: 'ff-pv-h', textContent: x.path }), codePeek(syms.cache.get(x.path), x.path, x.line, 6, 14));
    pv.querySelector('.cur')?.scrollIntoView({ block: 'nearest' });
  } catch { pv.replaceChildren(el('div', { className: 'ff-pv-h', textContent: '미리보기를 불러올 수 없습니다' })); }
}
document.addEventListener('mousedown', (e) => { if (!symBox.hidden && !symBox.contains(e.target)) closeSyms(); }, true);
document.addEventListener('keydown', (e) => {
  if (e.code !== 'KeyB' || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.isComposing) return;
  const ta = taOf(e.target); if (!ta?.cm || !ta.classList.contains('editor') || !codeFam(cur())) return;   // 코드 편집기 밖에서는 ⌘B = 사이드바 그대로
  e.preventDefault(); e.stopImmediatePropagation(); goSymbol(ta);
}, true);

// ───────── 뒤로/앞으로 (트랙패드 두 손가락 좌우 스와이프 · ⌘[ ⌘] · 마우스 뒤로/앞으로 버튼) ─────────
// 보던 탭(파일·갤러리 폴더·이미지 등)을 기록한다. 이미지 뷰어에서 ←/→ 로 넘기는 것과 탭을 닫아 옆 탭으로 가는 것은 기록을 늘리지 않고 지금 항목만 바꾼다.
// 기록 맨 앞에서 더 뒤로 가면, 다른 워크스페이스에서 넘어온 경우(go) 그 화면으로 돌아간다 (브라우저 기록 사용, 앞으로도 마찬가지).
const nav = { stack: [], i: -1, ready: false, restoring: false, replaceNext: false, from: null, fwd: null };
const NAV_MAX = 100;
function navSave() { try { sessionStorage.setItem('ss:nav:' + state.root, JSON.stringify({ s: nav.stack, i: nav.i, from: nav.from, fwd: nav.fwd })); } catch {} }
function navLoad() { // 워크스페이스별로 이 창(세션)에 기록을 둔다
  try {
    const r = JSON.parse(sessionStorage.getItem('ss:nav:' + state.root) || 'null');
    if (r && Array.isArray(r.s)) Object.assign(nav, { stack: r.s.filter((x) => typeof x === 'string'), i: Math.min(r.i, r.s.length - 1), from: r.from || null, fwd: r.fwd || null });
    const from = sessionStorage.getItem('ss:navFrom'), fwd = sessionStorage.getItem('ss:navFwd');
    sessionStorage.removeItem('ss:navFrom'); sessionStorage.removeItem('ss:navFwd');
    if (from && from !== state.root) { nav.from = from; nav.fwd = null; nav.i = nav.stack.length - 1; }   // 다른 워크스페이스에서 넘어옴 (새 기록은 끝에 이어 붙인다)
    if (fwd && fwd !== state.root) nav.fwd = fwd;   // 뒤로 가기로 돌아옴 → 기록 끝에서 앞으로 가면 그 워크스페이스
  } catch {}
  nav.ready = true;
}
function navSync() { // 화면을 그릴 때마다: 활성 탭이 바뀌었으면 기록
  const p = state.active; if (!nav.ready || nav.restoring || !p) return;
  const prev = nav.stack[nav.i]; if (p === prev) return;
  const step = prev && !isGal(prev) && !tabOf(prev) && kindOf(prev) === 'image' && tabOf(p)?.kind === 'image';   // 이미지 뷰어에서 넘김 (같은 탭의 경로가 바뀜)
  if ((nav.replaceNext || step) && nav.i >= 0) {
    nav.stack[nav.i] = p;
    if (nav.i > 0 && nav.stack[nav.i - 1] === p) { nav.stack.splice(nav.i, 1); nav.i--; }
  } else {
    nav.stack = nav.stack.slice(0, nav.i + 1); nav.stack.push(p);
    if (nav.stack.length > NAV_MAX) nav.stack.shift();
    nav.i = nav.stack.length - 1; nav.fwd = null; marks.fwd = []; marks.back = marks.back.filter((m) => m.i < nav.i); for (const i of marks.hop.keys()) if (i >= nav.i - 1) marks.hop.delete(i);
  }
  nav.replaceNext = false; navSave();
}
const markCan = (l) => { const m = l[l.length - 1]; return !!m && m.i === nav.i && m.p === state.active; };
const navCan = (d) => markCan(d < 0 ? marks.back : marks.fwd) || (d < 0 ? nav.i > 0 || !!nav.from || !!cur()?.h?.back?.length : nav.i < nav.stack.length - 1 || !!nav.fwd);
async function navOpen(p) { // 기록의 항목을 다시 보여 준다 (닫힌 탭이면 다시 연다). 못 열면 false
  if (tabOf(p)) { flushAll(); state.active = p; state.selected = tabOf(p).kind === 'gallery' ? '' : p; persistTabs(); renderAll(); return true; }
  if (isGal(p)) { const t = cur(), abs = p.slice(4) || '/'; if (t?.kind === 'gallery') galGo(t, abs); else openGallery(abs); return true; }   // 갤러리는 같은 탭에서 폴더를 옮긴다
  if (isDrop(p)) { if (!dropped.has(p)) return false; openImageList([p]); return true; }
  if (p.startsWith('@hist/')) { // 닫은 히스토리 탭은 다시 연다 (줄 범위 히스토리는 그때의 줄 위치라 제외)
    const [abs, scope, rel, range] = p.slice(6).split('|'); if (range) return false;
    const a = abs + (rel ? '/' + rel : ''), src = a === state.root ? '' : a.startsWith(state.root + '/') ? a.slice(state.root.length + 1) : '@ext' + a;
    await openHistory({ path: src, scope }); return state.active === p;
  }
  if (p.startsWith('@wiki/')) { if (!wiki.map.has(p.slice(6))) return false; openWikiDir(p.slice(6)); return true; }
  if (/^@(run|sql|diff)\//.test(p) || p === '@q') return false;   // 닫은 실행/SQL/diff 탭은 다시 열 수 없다
  await openFile(p, isHtml(p) ? 'edit' : undefined); return state.active === p;   // 닫은 HTML 탭은 편집기 탭이었다
}
let navBusy = false;
async function navStep(d) { // d: -1 뒤로, +1 앞으로
  if (navBusy) return; navBusy = true;
  try {
    if (markStep(d)) return;   // 같은 파일 안에서 코드 이동(⌘B)한 것 먼저
    if (d < 0 && cur()?.kind === 'history' && histBack(cur())) return;   // 커밋 전체 diff 등 → 파일 히스토리로
    for (;;) {
      const j = nav.i + d; if (j < 0 || j >= nav.stack.length) break;
      nav.restoring = true; let ok = false;
      try { ok = await navOpen(nav.stack[j]); } catch {} finally { nav.restoring = false; }
      if (ok) { nav.i = j; if (state.active) nav.stack[j] = state.active; navSave(); hopTo(d); return; }
      nav.stack.splice(j, 1); if (d < 0) nav.i--;   // 지워진 파일 등 열 수 없는 항목은 빼고 계속
      navSave();
    }
    if (d < 0 && nav.from) { try { sessionStorage.setItem('ss:navFwd', state.root); } catch {} history.back(); }   // 기록 맨 앞: 넘어오기 전 워크스페이스로
    else if (d > 0 && nav.fwd) history.forward();
  } finally { navBusy = false; }
}
// 트랙패드: 두 손가락을 오른쪽으로 쓸면 뒤로, 왼쪽으로 쓸면 앞으로 (Safari/Chrome 과 같은 방향).
// 휠 이벤트의 가로 이동을 모아 일정 거리를 넘으면 한 번만 넘긴다. 가로로 스크롤되는 곳에서 시작한 제스처와
// 이미 처리된 휠(이미지 뷰어의 좌우 스와이프 = 이전/다음 이미지, 핀치 확대)은 건드리지 않는다.
const SWIPE_DIST = 150;
const swipe = { dx: 0, dy: 0, t: 0, lock: null, done: false, hideT: 0 };
const swipeHint = el('div', { id: 'swipe-hint', hidden: true });
document.body.append(swipeHint);
// 가로로 넘치는 곳(SQL 결과·넓은 표·코드·CSV)에서 시작한 제스처는 끝에 닿아 있어도 넘기지 않는다 — 표를 밀다가 뒤로 가 버렸다. SQL 콘솔은 통째로 제외
function inScrollX(node) {
  if (node?.closest?.('.sq')) return true;
  for (let n = node; n && n.nodeType === 1 && n !== document.body; n = n.parentElement) {
    if (n.scrollWidth <= n.clientWidth + 1) continue;
    const ox = getComputedStyle(n).overflowX; if (ox === 'auto' || ox === 'scroll' || n.tagName === 'TEXTAREA') return true;
  }
  return false;
}
function drawSwipe(d, k) {
  swipeHint.hidden = false; swipeHint.className = (d < 0 ? 'l' : 'r') + (k >= 1 ? ' go' : '');
  swipeHint.textContent = d < 0 ? '←' : '→';
  swipeHint.style.opacity = String(0.2 + k * 0.8);
  swipeHint.style.transform = `translateX(${d * (1 - k) * 48}px)`;
  clearTimeout(swipe.hideT); swipe.hideT = setTimeout(() => { swipeHint.hidden = true; }, k >= 1 ? 380 : 220);
}
window.addEventListener('wheel', (e) => {
  if (e.ctrlKey || e.defaultPrevented) return;
  const now = performance.now();
  if (now - swipe.t > 250) Object.assign(swipe, { dx: 0, dy: 0, lock: null, done: false });   // 잠깐 끊기면 새 제스처
  swipe.t = now;
  if (swipe.done || swipe.lock === 'no') return;   // 이미 넘긴 제스처의 관성 이벤트 / 세로 스크롤
  swipe.dx += e.deltaX; swipe.dy += e.deltaY;
  if (!swipe.lock) {
    if (Math.abs(swipe.dx) + Math.abs(swipe.dy) < 10) return;
    swipe.lock = Math.abs(swipe.dx) > Math.abs(swipe.dy) * 2 && !inScrollX(e.target) ? 'x' : 'no';
    if (swipe.lock === 'no') return;
  }
  const d = swipe.dx < 0 ? -1 : 1;
  if (!navCan(d)) { swipeHint.hidden = true; return; }
  const k = Math.min(1, Math.abs(swipe.dx) / SWIPE_DIST);
  drawSwipe(d, k);
  if (k >= 1) { swipe.done = true; navStep(d); }
}, { passive: true });
window.addEventListener('mouseup', (e) => { // 마우스 옆 버튼 (뒤로 3 / 앞으로 4)
  if (e.button === 3 || e.button === 4) { e.preventDefault(); navStep(e.button === 3 ? -1 : 1); }
});

// ───────── 파일 인덱스 상태 (서버가 백그라운드로 인덱싱) ─────────
async function watchIndex() {
  const box = $('#st-idx'); let lastTs = 0;
  for (let i = 0; i < 600; i++) {
    try {
      const s = await api('GET', 'index');
      if (s.ts !== lastTs) { lastTs = s.ts; if (state.filter && s.ready) fetchFilterDirs().then(renderTree); } // 파일이 생기거나 사라지면 필터 갱신
      if (s.ready && !pal.files) loadPalFiles();   // 첫 검색도 기다리지 않도록 미리 받아 둔다
      box.textContent = s.ready && !s.building ? `⚡ ${s.count.toLocaleString()} files indexed${s.truncated ? '+' : ''}` : `⏳ indexing… ${s.count ? s.count.toLocaleString() : ''}`;
      box.title = s.watching ? '파일 변경을 실시간으로 감시 중' : '변경 감시 불가: 10초 간격으로 갱신';
    } catch { return; }
    await new Promise((r) => setTimeout(r, s_wait(i)));
  }
}
const s_wait = (i) => (i < 20 ? 700 : 5000); // 초반엔 빠르게, 이후엔 느리게 상태 갱신

// ───────── 설정 (서버의 ~/.config/shooting-star/settings.json) ─────────
// 내용 검색(Find in Files)에서 훑을 파일 형식. 기본은 YAML / JSON / Python / Markdown / Java.
const SEARCH_CATS = [
  { id: 'yaml', label: 'YAML', exts: 'yml,yaml' },
  { id: 'json', label: 'JSON', exts: 'json,jsonc,jsonl,ndjson,geojson' },
  { id: 'python', label: 'Python', exts: 'py,pyi' },
  { id: 'java', label: 'Java', exts: 'java' },
  { id: 'markdown', label: 'Markdown', exts: 'md,markdown,mdx' },
  { id: 'csv', label: 'CSV / TSV', exts: 'csv,tsv' },
  { id: 'js', label: 'JavaScript / TypeScript', exts: 'js,mjs,cjs,jsx,ts,tsx' },
  { id: 'sh', label: 'Shell', exts: 'sh,bash,zsh' },
  { id: 'sql', label: 'SQL', exts: 'sql' },
  { id: 'toml', label: 'TOML / INI', exts: 'toml,ini,cfg,conf' },
  { id: 'web', label: 'HTML / CSS / XML', exts: 'html,htm,css,scss,xml,svg' },
  { id: 'text', label: '텍스트 / 로그', exts: 'txt,log,rst' },
];
// ───────── 테마 ─────────
// colors: [배경, 사이드바, 강조, 글자] — 설정 화면의 미리보기 카드용. system 은 다크/라이트 반반.
const THEMES = [
  { id: 'system', label: '시스템 설정 따르기', colors: ["#14161a", "#ffffff", "#7aa2ff", "#0969da"] },
  { id: 'dark', label: '다크', colors: ["#14161a", "#1a1d22", "#7aa2ff", "#d4d8de"] },
  { id: 'midnight', label: '미드나잇', colors: ["#000000", "#0a0a0c", "#6ea0ff", "#d8dbe0"] },
  { id: 'nord', label: 'Nord', colors: ["#2e3440", "#292e39", "#88c0d0", "#d8dee9"] },
  { id: 'solarized', label: 'Solarized Dark', colors: ["#002b36", "#00232c", "#268bd2", "#93a1a1"] },
  { id: 'dracula', label: 'Dracula', colors: ["#282a36", "#21222c", "#bd93f9", "#f8f8f2"] },
  { id: 'light', label: '라이트', colors: ["#ffffff", "#f6f8fa", "#0969da", "#1f2328"] },
  { id: 'solarized-light', label: 'Solarized Light', colors: ["#fdf6e3", "#eee8d5", "#1a6aa0", "#34464c"] },
  { id: 'gruvbox-light', label: 'Gruvbox Light', colors: ["#fbf1c7", "#f2e5bc", "#076678", "#3c3836"] },
  { id: 'paper', label: '페이퍼 (세피아)', colors: ["#f4ecd8", "#ebe2cb", "#94531a", "#433422"] },
  { id: 'snow', label: 'Snow', colors: ["#eceff4", "#e5e9f0", "#436793", "#2e3440"] },
  { id: 'rose', label: 'Rosé', colors: ["#fdf6f6", "#f7ebeb", "#b83a5f", "#3d2f33"] },
];
const THEME_BY_ID = Object.fromEntries(THEMES.map((t) => [t.id, t]));
const lightMQ = matchMedia('(prefers-color-scheme: light)');
function applyTheme(name) {
  if (!THEME_BY_ID[name]) name = 'dark';
  const resolved = name === 'system' ? (lightMQ.matches ? 'light' : 'dark') : name;
  document.documentElement.dataset.theme = resolved;
  store.set('theme', name);
  const cs = getComputedStyle(document.documentElement);
  // 네이티브 앱(WKWebView)에는 창 모양(밝기/배경)을 알려 준다
  try { window.webkit?.messageHandlers?.theme?.postMessage(`${cs.colorScheme.includes('light') ? 'light' : 'dark'},${cs.getPropertyValue('--bg').trim()}`); } catch {}
}
lightMQ.addEventListener?.('change', () => { if (store.get('theme', 'dark') === 'system') applyTheme('system'); });

const SETTINGS_DEFAULT = { searchTypes: ['yaml', 'json', 'python', 'markdown', 'java'], searchAll: false, customExts: '', theme: 'dark', checkUpdates: true, gitMarks: true, mdBreaks: true, imageFit: 'fill', autoSave: '1', recentDocs: 5 };

// ───────── 업데이트 확인 (서버가 GitHub Releases 의 최신 버전과 비교) ─────────
let updateInfo = null;
async function checkUpdates(force) {
  try { updateInfo = await api('GET', 'update', force ? { force: 1 } : {}); } catch { return null; }
  const z = $('#st-update'); z.hidden = !updateInfo.available;
  if (updateInfo.available) {
    z.textContent = updateInfo.kind === 'git' ? `⬆ 업데이트 ${updateInfo.behind}` : `⬆ v${updateInfo.latest}`;
    z.title = updateInfo.kind === 'git' ? `main 에 새 커밋 ${updateInfo.behind}개 — 클릭해서 업데이트` : `새 버전 v${updateInfo.latest} 사용 가능 (현재 v${updateInfo.current}) — 클릭해서 업데이트`;
  }
  return updateInfo;
}
$('#st-update').onclick = () => openSettings();
const UPD_LABEL = { git: 'git pull', brew: 'Homebrew', app: '릴리스 zip 으로 앱 교체', deb: '.deb 수동 설치', unknown: '수동 설치' };
async function applyUpdate(msg) { // 서버가 설치 방식에 맞게 업데이트하고(git pull / brew / zip 교체), 끝나면 앱을 다시 시작한다
  const u = updateInfo; if (!u?.available) return;
  if (state.tabs.some(dirty)) { await uiAlert('저장하지 않은 변경이 있는 탭이 있습니다. 저장한 뒤 다시 시도하세요.'); return; }
  const target = u.kind === 'git' ? `main 의 새 커밋 ${u.behind}개` : `v${u.latest}`;
  if (!await uiConfirm(`업데이트합니다 (${UPD_LABEL[u.kind] || u.kind}).\n현재 v${u.current} → ${target}\n\n완료되면 앱이 다시 시작됩니다. 계속할까요?`)) return;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const oldBuild = (await api('GET', 'info').catch(() => ({}))).build;
  try { await api('POST', 'update/apply', {}, {}); } catch (e) { msg.textContent = '시작하지 못했습니다: ' + e.message; return; }
  for (;;) { // 진행 상황
    await sleep(800);
    let j; try { j = await api('GET', 'update/status'); } catch { break; }   // 서버가 내려갔다 = 재시작 중
    msg.textContent = j.log?.at(-1) || '진행 중…';
    if (j.state === 'error') { msg.textContent = '실패: ' + j.error; return; }
    if (j.state === 'manual') { msg.textContent = '이 설치 방식은 자동 업데이트를 지원하지 않습니다: ' + j.manual; return; }
    if (j.state === 'done' || j.state === 'idle') { msg.textContent = '완료 — 다시 시작하는 중…'; break; }   // idle = 서버가 이미 새 코드로 교체되어 작업 기록이 사라짐
  }
  for (let i = 0; i < 90; i++) { // 새 서버가 뜰 때까지 기다렸다가 새로고침 (앱 교체/brew 는 앱 자체가 다시 열린다)
    await sleep(1000);
    try { const d = await api('GET', 'info'); if (d.build !== oldBuild || (u.kind === 'git' && i >= 3)) { location.reload(); return; } } catch {}
  }
  msg.textContent = '완료 — 앱을 한 번 종료했다가 다시 열어 주세요.';
}
let settings = { ...SETTINGS_DEFAULT };
async function loadSettings() {
  try { settings = { ...SETTINGS_DEFAULT, ...(await api('GET', 'settings')) }; } catch {}
  applyTheme(settings.theme); updateScope();
  if (settings.checkUpdates !== false) checkUpdates(false);
}
const saveSettings = () => api('PUT', 'settings', {}, { settings }).catch(() => toast('설정 저장 실패'));
function searchExts() { // 서버로 보낼 확장자 목록 (빈 문자열 = 제한 없음)
  if (settings.searchAll) return '';
  const fromCats = SEARCH_CATS.filter((c) => settings.searchTypes.includes(c.id)).flatMap((c) => c.exts.split(','));
  const custom = settings.customExts.split(/[\s,]+/).map((e) => e.replace(/^[.*]+/, '')).filter(Boolean);
  return [...new Set([...fromCats, ...custom])].join(',');
}
function scopeLabel() {
  if (settings.searchAll) return '모든 파일';
  const names = SEARCH_CATS.filter((c) => settings.searchTypes.includes(c.id)).map((c) => c.label.split(' ')[0]);
  const extra = settings.customExts.split(/[\s,]+/).filter(Boolean).map((e) => '.' + e.replace(/^[.*]+/, ''));
  const all = [...names, ...extra];
  return all.length ? all.join(' · ') : '모든 파일';
}
function updateScope() {
  const b = $('#ff-scope'); if (!b) return;
  b.textContent = '대상: ' + scopeLabel() + ' ⚙';
  b.title = ($('#ff-glob').value ? '파일 마스크가 입력되어 있어 마스크가 우선 적용됩니다. ' : '') + '검색 대상 파일 형식 설정';
}
function scopeBox() {
  const box = el('div', { className: 'st-scopes' });
  const draw = () => box.replaceChildren(...(scopes.length ? scopes.map((sc) => {
    const ren = el('button', { textContent: '이름 바꾸기' }), del = el('button', { textContent: '삭제' });
    ren.onclick = async () => { const n = (await uiPrompt('검색 범위 이름', sc.name))?.trim(); if (n && n !== sc.name) { sc.name = n; await saveScopes(); draw(); } };
    del.onclick = async () => { if (!(await uiConfirm(`검색 범위 '${sc.name}' 을(를) 지울까요?\n폴더와 파일은 그대로입니다.`))) return; scopes = scopes.filter((x) => x !== sc); await saveScopes(); draw(); };
    return el('div', { className: 'st-scope' },
      el('div', { className: 'st-scope-h' }, el('b', { textContent: scopeIcon(sc.name) + ' ' + sc.name }), el('span', { className: 'sp' }), ren, del),
      ...sc.dirs.map((d) => { const x = el('button', { textContent: '✕', title: '이 폴더 빼기' }); x.onclick = async () => { sc.dirs = sc.dirs.filter((y) => y !== d); await saveScopes(); draw(); };
        return el('div', { className: 'st-scope-d' }, el('span', { textContent: d.replace(state.home || '\u0000', '~'), title: d }), x); }));
  }) : [el('div', { className: 'st-note', textContent: '아직 없습니다.' })]));
  draw(); return box;
}
// 확장자별 기본 앱 (macOS 앱 전용). 고른 확장자만 바꾸고, 끄면 바꾸기 전에 쓰던 앱으로 되돌린다.
// 같은 형식으로 묶이는 확장자(md·markdown, yaml·yml)는 macOS 가 함께 바꾼다. html 은 뺀다: 앱이 html 을 '기본 앱(브라우저)으로 열기' 로 열기 때문.
const OPEN_EXTS = [['md', 'markdown'], ['txt'], ['json'], ['jsonl'], ['yaml', 'yml'], ['toml'], ['csv'], ['tsv'], ['sql'], ['log']];
function defaultAppBox() {
  const native = window.webkit?.messageHandlers?.defaultApps;
  if (!native) return [el('div', { className: 'st-note', textContent: window.webkit?.messageHandlers?.theme ? '앱을 새 버전으로 다시 설치하고 다시 열면 여기에서 고를 수 있습니다.' : 'macOS 앱에서만 바꿀 수 있습니다.' })];
  const grid = el('div', { className: 'st-grid' });
  const groups = () => {
    const known = new Set(OPEN_EXTS.flat());
    const extra = [...new Set((settings.openExts || '').toLowerCase().split(/[\s,]+/).map((e) => e.replace(/^[.*]+/, '')))].filter((e) => /^[\w+-]+$/.test(e) && !known.has(e) && !/^x?html?$/.test(e));
    return [...OPEN_EXTS, ...extra.map((e) => [e])];
  };
  const draw = async () => {
    const gs = groups(); let infos; try { infos = await native.postMessage({ op: 'get', exts: gs.map((g) => g[0]) }); } catch { return; }
    grid.replaceChildren(...gs.map((g, i) => {
      const it = infos[i], name = g.map((e) => '.' + e).join(' ');
      const cb = el('input', { type: 'checkbox', checked: it.mine }), sub = el('span', { className: 'st-s', textContent: it.app || '지정된 앱 없음' });
      cb.onchange = async () => {
        const on = cb.checked; cb.disabled = true; sub.textContent = 'macOS 확인 창에서 선택하세요…';
        let r = null; try { r = await native.postMessage({ op: 'set', ext: g[0], on }); } catch {}
        toast(r && r.mine === on ? `${name} → ${r.app}` : `${name}: 바뀌지 않았습니다`);
        draw();
      };
      return el('label', { className: 'st-row', title: `${name} 을(를) 더블클릭하면 열리는 앱: ${it.app || '없음'}` }, cb, el('span', { className: 'st-l', textContent: name }), sub);
    }));
  };
  const more = el('input', { className: 'st-custom', placeholder: '목록에 확장자 추가 (예: env, py, sh)', value: settings.openExts || '', spellcheck: false });
  more.oninput = () => { settings.openExts = more.value; clearTimeout(more._t); more._t = setTimeout(() => { saveSettings(); draw(); }, 300); };
  draw();
  return [grid, more];
}
function openSettings() {
  let box = $('#settings');
  if (!box) { box = el('div', { id: 'settings' }); document.body.append(box); }
  const row = (checked, label, sub, onchange) => {
    const cb = el('input', { type: 'checkbox', checked }); cb.onchange = () => onchange(cb.checked);
    return el('label', { className: 'st-row' }, cb, el('span', { className: 'st-l', textContent: label }), el('span', { className: 'st-s', textContent: sub || '' }));
  };
  const mk0 = (txt, fn) => { const b = el('button', { textContent: txt }); b.onclick = fn; return b; };
  const verBox = () => { // 현재 버전 + 수동 확인 + 업데이트
    const msg = el('span', { className: 'st-vmsg' });
    const upd = mk0('지금 업데이트', () => applyUpdate(msg)); upd.classList.add('st-upd'); upd.hidden = true;
    const show = (u) => {
      upd.hidden = !u?.available;
      if (!u || (u.latest == null && u.behind == null)) msg.textContent = '확인하지 못했습니다 (네트워크?)';
      else if (u.available) msg.textContent = (u.kind === 'git' ? `main 에 새 커밋 ${u.behind}개` : `새 버전 v${u.latest}`) + ` — 업데이트 방식: ${UPD_LABEL[u.kind] || u.kind}` + (u.dirty ? ' (로컬 변경이 있어 자동 업데이트 불가)' : '');
      else msg.textContent = '최신 버전입니다';
    };
    if (updateInfo) show(updateInfo);
    const chk = el('button', { textContent: '업데이트 확인' }); chk.onclick = async () => { msg.textContent = '확인 중…'; show(await checkUpdates(true)); };
    const rel = el('button', { textContent: '릴리스 페이지' }); rel.onclick = () => window.open(updateInfo?.url || 'https://github.com/AndersonJo/Shooting-Star/releases', '_blank');
    return el('div', { className: 'st-ver' }, el('span', { textContent: `shooting-star v${state.version || '?'}` }), chk, rel, upd, msg);
  };
  const apply = () => { saveSettings(); updateScope(); refreshFilter(); if (ff.built && !$('#find').hidden) runFind(); };
  const draw = () => {
    const all = row(settings.searchAll, '모든 파일', '아래 선택을 무시하고 전체 텍스트 파일 검색', (v) => { settings.searchAll = v; apply(); draw(); });
    const cats = SEARCH_CATS.map((c) => {
      const r = row(settings.searchTypes.includes(c.id), c.label, '.' + c.exts.split(',').join(' .'), (v) => {
        settings.searchTypes = v ? [...new Set([...settings.searchTypes, c.id])] : settings.searchTypes.filter((x) => x !== c.id); apply();
      });
      if (settings.searchAll) r.classList.add('off'); return r;
    });
    const themeGrid = el('div', { className: 'st-themes' }, ...THEMES.map((t) => {
      const [bg, bg2, ac, fg] = t.colors;
      const sw = el('div', { className: 'th-sw' }, el('i'), el('i'), el('i'), el('i'));
      const dots = sw.children;
      if (t.id === 'system') { dots[0].style.background = `linear-gradient(90deg, ${THEME_BY_ID.dark.colors[0]} 50%, ${THEME_BY_ID.light.colors[0]} 50%)`; dots[1].style.background = `linear-gradient(90deg, ${THEME_BY_ID.dark.colors[1]} 50%, ${THEME_BY_ID.light.colors[1]} 50%)`; dots[2].style.background = ac; dots[3].style.background = `linear-gradient(90deg, ${THEME_BY_ID.dark.colors[3]} 50%, ${THEME_BY_ID.light.colors[3]} 50%)`; }
      else { dots[0].style.background = bg; dots[1].style.background = bg2; dots[2].style.background = ac; dots[3].style.background = fg; }
      const card = el('button', { className: 'th-card' + ((settings.theme || 'dark') === t.id ? ' on' : ''), title: t.label }, sw, el('span', { textContent: t.label }));
      card.onclick = () => { settings.theme = t.id; applyTheme(t.id); saveSettings(); draw(); };
      return card;
    }));
    const imgFit = el('div', { className: 'st-radios' }, ...[
      ['fill', '화면에 꽉 채우기 (기본)', '작은 이미지도 창 크기에 맞춰 확대해서 보여줍니다'],
      ['actual', '원본 크기 우선', '이미지가 작으면 그대로, 창보다 크면 줄여서 보여줍니다'],
    ].map(([id, label, sub]) => {
      const r = el('input', { type: 'radio', name: 'imgfit', checked: (settings.imageFit || 'fill') === id });
      r.onchange = () => { settings.imageFit = id; saveSettings(); imgv.cur?.refit(); };   // 열려 있는 이미지에도 바로 적용
      return el('label', { className: 'st-row' }, r, el('span', { className: 'st-l', textContent: label }), el('span', { className: 'st-s', textContent: sub }));
    }));
    const autoOpts = el('div', { className: 'st-radios' }, ...[
      ['1', '입력 멈추고 1초 뒤 저장 (기본)', '창이나 탭을 벗어날 때, 탭을 닫을 때도 저장합니다'],
      ['3', '입력 멈추고 3초 뒤 저장', '조금 더 느긋하게 (파일 변경 감시 도구가 자주 반응하는 경우)'],
      ['off', '끄기', '⌘/Ctrl+S 로만 저장합니다'],
    ].map(([id, label, sub]) => {
      const r = el('input', { type: 'radio', name: 'autosave', checked: (settings.autoSave || '1') === id });
      r.onchange = () => { settings.autoSave = id; saveSettings(); if (id !== 'off') flushAll(); };
      return el('label', { className: 'st-row' }, r, el('span', { className: 'st-l', textContent: label }), el('span', { className: 'st-s', textContent: sub }));
    }));
    const root = el('input', { className: 'st-custom', placeholder: '~/projects', value: settings.defaultRoot || '', spellcheck: false });
    root.oninput = () => { settings.defaultRoot = root.value.trim(); clearTimeout(root._t); root._t = setTimeout(saveSettings, 400); };
    const rcN = el('input', { className: 'st-custom st-num', type: 'number', min: 1, max: 50, value: recentN() });
    rcN.oninput = () => { const v = Math.round(Number(rcN.value)); if (!(v >= 1 && v <= 50)) return; settings.recentDocs = v; clearTimeout(rcN._t); rcN._t = setTimeout(() => { saveSettings(); loadRecent(); }, 300); };
    const custom = el('input', { className: 'st-custom', placeholder: '추가 확장자 (예: env, proto, tf)', value: settings.customExts, spellcheck: false });
    custom.oninput = () => { settings.customExts = custom.value; clearTimeout(custom._t); custom._t = setTimeout(apply, 300); };
    const close = el('button', { textContent: '닫기', className: 'st-close' }); close.onclick = () => { box.hidden = true; };
    const reset = el('button', { textContent: '기본값 (' + SEARCH_CATS.filter((c) => SETTINGS_DEFAULT.searchTypes.includes(c.id)).map((c) => c.label.split(' ')[0]).join(' · ') + ')', className: 'st-reset' });
    reset.onclick = () => { const { searchTypes, searchAll, customExts } = SETTINGS_DEFAULT; settings = { ...settings, searchTypes: [...searchTypes], searchAll, customExts }; apply(); draw(); };   // 검색 형식만 기본값으로 (테마·자동 저장 등은 그대로)
    box.replaceChildren(
      el('div', { className: 'st-h', textContent: '설정' }),
      el('div', { className: 'st-sec', textContent: '테마' }), themeGrid,
      el('div', { className: 'st-sec', textContent: '이미지 보기 (⌘/Ctrl +/- 는 이미지 확대/축소)' }), imgFit,
      el('div', { className: 'st-sec', textContent: '자동 저장 (외부에서 수정된 파일은 덮어쓰지 않습니다 · 메모는 항상 자동 저장)' }), autoOpts,
      el('div', { className: 'st-sec', textContent: '사이드바 최신 문서 개수 (최근 수정한 마크다운 문서, 1~50)' }), rcN,
      el('div', { className: 'st-sec', textContent: '기본 프로젝트 위치 (마지막으로 연 폴더가 없을 때 여기서 시작, 비우면 ~/projects)' }), root,
      ...(state.platform === 'darwin' ? [el('div', { className: 'st-sec', textContent: '기본 앱: 체크한 확장자는 Finder 에서 더블클릭하면 shooting-star 로 열기 (끄면 원래 앱으로)' }), ...defaultAppBox()] : []),
      el('div', { className: 'st-sec', textContent: '내용 검색 (⌘/Ctrl+Shift+F) 대상 파일 형식' }),
      all, el('div', { className: 'st-grid' }, ...cats), custom,
      el('div', { className: 'st-note', textContent: '파일 마스크를 직접 입력하면 마스크가 우선합니다. 파일 이름 검색(Shift×2)은 항상 모든 파일을 대상으로 합니다.' }),
      el('div', { className: 'st-sec', textContent: '검색 범위 (위키 · 프로젝트 …) — Shift×2·⌘⇧F 에서 범위로 고르고(Tab), 전체 검색에서도 먼저 나오며 먼저 인덱싱. 추가: 트리에서 폴더 우클릭 → 🔎 검색 범위에 추가' }), scopeBox(),
      el('div', { className: 'st-sec', textContent: '버전 / 업데이트' }), verBox(),
      el('div', { className: 'st-sec', textContent: 'Git' }),
      row(settings.mdBreaks !== false, '마크다운: 줄바꿈을 그대로 보이기', '문단 안에서 Enter(스마트 편집은 Shift+Enter)로 바꾼 줄이 보기에서도 줄바꿈으로 보입니다. 끄면 GitHub 처럼 한 줄로 이어 붙입니다 (파일 내용은 바뀌지 않음)', (v) => { settings.mdBreaks = v; saveSettings(); for (const x of state.tabs) x._view = null; renderContent(); }),
      row(settings.gitMarks !== false, '트리에 git 변경 표시', '변경된 파일/폴더에 색과 표시 (끄면 git 상태를 미리 읽지 않음)', (v) => { settings.gitMarks = v; saveSettings(); if (v) loadGit(); else computeGitMarks(); }),
      row(perf.on, '입력 지연 측정 (진단)', '켜면 상태줄에 키 하나가 화면에 나오기까지 걸린 시간(⌨)이 보입니다. ⌨ 를 누르면 원인 분석용 리포트가 복사됩니다 (앱을 다시 열면 꺼짐)', (v) => perfSet(v)),
      row(settings.checkUpdates !== false, '시작할 때 업데이트 자동 확인', 'GitHub 에 최신 버전 조회 요청 1건 (끄면 요청 없음)', (v) => { settings.checkUpdates = v; saveSettings(); if (!v) $('#st-update').hidden = true; }),
      el('div', { className: 'st-foot' }, reset, close));
  };
  draw(); box.hidden = false;
}
document.addEventListener('mousedown', (e) => { const s = $('#settings'); if (s && !s.hidden && !e.target.closest('#settings') && !e.target.closest('#btn-settings') && !e.target.closest('#ff-scope')) s.hidden = true; });
document.addEventListener('keydown', (e) => { const st = $('#settings'); if (e.key === 'Escape' && st && !st.hidden && !e.isComposing) { e.preventDefault(); st.hidden = true; } });   // 설정 창도 Esc 로 닫힌다
$('#btn-settings').onclick = () => { const s = $('#settings'); s && !s.hidden ? (s.hidden = true) : openSettings(); };

// ───────── Find in Files (⌘/Ctrl+Shift+F) ─────────
const ff = { items: [], sel: -1, ctl: null, timer: 0, built: false, opts: store.get('ffopts', { case: false, word: false, regex: false }), cache: { path: '', text: '' } };
function buildFind() {
  if (ff.built) return; ff.built = true;
  const tg = (key, label, title) => { // 옵션 토글 버튼
    const b = el('button', { textContent: label, title, className: 'tg' + (ff.opts[key] ? ' on' : '') });
    b.onclick = () => { ff.opts[key] = !ff.opts[key]; b.classList.toggle('on', ff.opts[key]); store.set('ffopts', ff.opts); runFind(); $('#ff-q').focus(); };
    return b;
  };
  const close = el('button', { textContent: '✕', title: '닫기 (Esc)', className: 'ff-x' }); close.onclick = closeFind;
  const panel = el('div', { id: 'find', hidden: true },
    el('div', { className: 'ff-head' },
      el('input', { id: 'ff-q', placeholder: '전체 파일에서 찾기…', autocomplete: 'off', spellcheck: false }),
      tg('case', 'Cc', '대소문자 구분'), tg('word', 'W', '단어 단위'), tg('regex', '.*', '정규식'),
      el('input', { id: 'ff-glob', placeholder: '파일 마스크 (*.py, *.md)', autocomplete: 'off', spellcheck: false }),
      el('button', { id: 'ff-scope', onclick: openSettings }),
      el('div', { id: 'ff-where', title: '검색 범위: 전체 | 트리에서 선택한 폴더 | 검색 범위 (Tab)' }), close),
    el('div', { id: 'ff-sum' }),
    el('div', { className: 'ff-body' }, el('div', { id: 'ff-list' }), el('div', { id: 'ff-prev' })));
  document.body.append(panel);
  const q = $('#ff-q'), g = $('#ff-glob');
  g.value = store.get('ffglob', ''); updateScope();
  q.oninput = () => { clearTimeout(ff.timer); ff.timer = setTimeout(runFind, 200); };
  g.oninput = () => { store.set('ffglob', g.value); updateScope(); clearTimeout(ff.timer); ff.timer = setTimeout(runFind, 300); };
  const keys = (e) => {
    if (e.isComposing || e.keyCode === 229) return;   // 한글 조합을 끝내는 Enter/화살표는 건너뛴다
    if (e.key === 'Escape') { closeFind(); backFocus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); selectHit(Math.min(ff.sel + 1, ff.items.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); selectHit(Math.max(ff.sel - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (ff.sel >= 0) openHit(ff.sel); else { clearTimeout(ff.timer); runFind(); } }
  };
  q.onkeydown = g.onkeydown = keys;
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape' && e.target !== q && e.target !== g) { e.preventDefault(); closeFind(); backFocus(); } });   // 결과 줄을 눌러 포커스가 입력창 밖에 있어도 Esc 로 닫힌다
  q.addEventListener('keydown', (e) => { if (e.key === 'Tab' && !e.isComposing) { e.preventDefault(); pickFindScope(nextScope(ff.scope, ff.dir, e.shiftKey)); } });
  document.addEventListener('mousedown', (e) => { if (!panel.hidden && !e.target.closest('#find') && !e.target.closest('#settings')) closeFind(); });
}
// 검색 범위: 전체 | 선택한 폴더 | 검색 범위들 (고를 수 없으면 전체)
function setFindScope(key, run = true) {
  const s = scopeSel(key, ff.dir); ff.scope = s.key; ff.rels = s.rels;
  drawScopeBtns($('#ff-where'), ff.scope, ff.dir, pickFindScope);
  $('#ff-q').placeholder = ff.rels ? s.label + ' 안에서 찾기…' : '전체 파일에서 찾기…';
  if (run) { runFind(); $('#ff-q').focus(); }
}
const pickFindScope = (key) => { store.set('ffScope', key); setFindScope(key); };
function openFind() {
  keepFocus();
  closePalette(); closePicker();
  buildFind();
  ff.dir = searchDir(); setFindScope(tabScope() || store.get('ffScope', store.get('ffInDir', false) ? '@dir' : ''), false);
  const ta = edTa(); let sel = '';
  if (ta && ta.selectionEnd > ta.selectionStart) sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
  else sel = String(getSelection());
  const q = $('#ff-q');
  if (sel && !sel.includes('\n') && sel.length < 200) q.value = sel; else if (!q.value) q.value = store.get('ffq', '');
  $('#find').hidden = false; q.focus(); q.select();
  if (q.value) runFind();
}
const closeFind = () => { if (ff.built) { $('#find').hidden = true; ff.ctl?.abort(); } };
async function runFind() {
  const q = $('#ff-q').value; store.set('ffq', q);
  ff.ctl?.abort(); const ctl = (ff.ctl = new AbortController());
  const sum = $('#ff-sum');
  if (!q) { $('#ff-list').replaceChildren(); $('#ff-prev').replaceChildren(); ff.items = []; ff.sel = -1; sum.textContent = ''; return; }
  sum.className = ''; sum.textContent = '검색 중…'; const t0 = performance.now();
  try {
    const r = await api('GET', 'search', { q, dir: ff.rels || [], glob: $('#ff-glob').value, exts: searchExts(), case: +ff.opts.case, word: +ff.opts.word, regex: +ff.opts.regex }, null, ctl.signal);
    renderFind(r, performance.now() - t0);
  } catch (e) {
    if (e.name === 'AbortError') return;
    ff.items = []; $('#ff-list').replaceChildren(); sum.className = 'err'; sum.textContent = e.message;
  }
}
function marked_(text, ranges, shift = 0) { // 일치 구간을 <mark> 로 감싼 DocumentFragment
  const f = document.createDocumentFragment(); let p = 0;
  for (const [s0, e0] of ranges) {
    const s = Math.max(s0 - shift, p), e = e0 - shift; if (e <= s) continue;
    f.append(text.slice(p, s), el('mark', { textContent: text.slice(s, e) })); p = e;
  }
  f.append(text.slice(p)); return f;
}
// 내용 검색 결과 순서: 검색 범위 폴더 > 나머지 > worktree 사본 > 결과물, 각각 안에서 테스트는 뒤로 (그다음은 서버가 준 경로 순)
function orderFound(results) {
  const paths = new Set(results.map((x) => x.path)), copyOf = copyFinder((p) => paths.has(p), ff.rels, ff.dir), prio = ff.rels ? () => true : relsIn(prioRels());
  const key = new Map(results.map((x) => { const t = traitsOf(x.path); return [x, (t.gen ? 8 : copyOf(x.path) ? 4 : 0) + (prio(x.path) ? 0 : 2) + (t.test ? 1 : 0)]; }));
  return [...results].sort((a, b) => key.get(a) - key.get(b));
}
function renderFind(r, ms) {
  r.results = orderFound(r.results);
  ff.items = []; ff.sel = -1; const list = $('#ff-list'); const frag = document.createDocumentFragment();
  for (const file of r.results) {
    const b0 = file.path.lastIndexOf('/') + 1, kind = kindOf(file.path);
    frag.append(dragOut(el('div', { className: 'ff-file' },
      el('span', { className: 'ico k-' + kind, textContent: ICON[kind] }),
      el('span', { className: 'pn', textContent: file.path.slice(b0) }),
      el('span', { className: 'pd', textContent: file.path.slice(0, Math.max(b0 - 1, 0)) }),
      el('span', { className: 'cnt', textContent: file.matches.length })), file.path));
    for (const h of file.matches) {
      if (!h.ranges.length) continue;
      const idx = ff.items.push({ path: file.path, line: h.line, col: h.ranges[0][0] + (h.off || 0), len: h.ranges[0][1] - h.ranges[0][0] }) - 1;
      const lead = h.text.length - h.text.trimStart().length; // 앞 공백 제거해서 보여줌
      const row = el('div', { className: 'ff-hit' }, el('span', { className: 'ln', textContent: h.line }),
        el('span', { className: 'tx' }, marked_(h.text.slice(lead), h.ranges, lead)));
      row.dataset.i = idx; row.onclick = () => { selectHit(idx); $('#ff-q').focus(); }; row.ondblclick = () => openHit(idx);
      frag.append(row);
    }
  }
  list.replaceChildren(frag);
  const sum = $('#ff-sum'); sum.className = '';
  sum.textContent = r.matches ? `${r.matches.toLocaleString()}개 일치 · ${r.files.toLocaleString()}개 파일${r.truncated ? ' (처음 일부만 표시 — 검색어를 좁혀 보세요)' : ''} · ${Math.round(ms)}ms` : '결과 없음';
  $('#ff-prev').replaceChildren();
  if (ff.items.length) selectHit(0);
}
// 색칠된 HTML 을 줄 단위로 나눈다. 여러 줄에 걸친 <span>(문자열 등)은 줄마다 닫고 다시 열어 짝을 맞춘다.
function splitHtmlLines(html) {
  const out = []; let cur = ''; const open = [];
  for (const m of html.match(/<span class="[^"]*">|<\/span>|\n|[^<\n]+/g) || []) {
    if (m === '\n') { out.push(cur + '</span>'.repeat(open.length)); cur = open.join(''); }
    else if (m.startsWith('<span')) { open.push(m); cur += m; }
    else if (m === '</span>') { open.pop(); cur += m; }
    else cur += m;
  }
  out.push(cur + '</span>'.repeat(open.length));
  return out;
}
// line 줄의 앞뒤 코드 (색칠, 그 줄 강조)
function codePeek(content, path, line, before, after) {
  const lines = content.split('\n'), from = Math.max(0, line - 1 - before), to = Math.min(lines.length, line - 1 + after);
  const slice = lines.slice(from, to).join('\n'), lang = langOf(path);
  const html = lang ? highlight(lang, slice) : slice.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const pv = el('div', { className: 'ff-pv' });
  splitHtmlLines(html).forEach((h, k) => { // 한 줄 = (번호 + 줄바꿈되는 내용): 긴 줄도 잘리지 않고 번호/강조가 어긋나지 않는다
    const n = from + k + 1, text = el('span', { className: 'pt' }); text.innerHTML = h || ' ';
    pv.append(el('div', { className: 'pl' + (n === line ? ' cur' : '') }, el('span', { className: 'pnum', textContent: n }), text));
  });
  return pv;
}
// md 는 보기 모드로. 최상위 블록마다 원문 줄 위치를 알고 있어야 일치한 줄의 블록을 강조할 수 있다
function mdPeek(content, path, line, term) {
  marked.setOptions({ gfm: true, breaks: settings.mdBreaks !== false });
  const t = { path, content }, toks = mdFixTokens(marked.lexer(mdFixSource(content))), doc = el('div', { className: 'md' }), atts = [];
  let at = 1;   // 1부터
  for (const tk of toks) {
    const start = at; at += tk.raw.split('\n').length - 1;
    if (tk.type === 'space') continue;
    const box = el('div', { className: line >= start && line < start + mdRawLines(tk.raw) ? 'cur' : '' });
    let h = null; try { h = marked.parser(Object.assign([tk], { links: toks.links || {} })); } catch {}
    box.append(...mdBlockNodes(h, t, atts, tk.raw)); doc.append(box);
  }
  if (atts.length) fillAttSizes(atts);
  if (term) markTerm(doc, term.toLowerCase());
  return el('div', { className: 'ff-pv ff-md' }, doc);
}
function markTerm(root, term) {   // 일치한 글자에 <mark>
  const nodes = [], w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) if (n.nodeValue.toLowerCase().includes(term)) nodes.push(n);
  for (const n of nodes) {
    const s = n.nodeValue, low = s.toLowerCase(), frag = document.createDocumentFragment(); let last = 0;
    for (let i = low.indexOf(term); i >= 0; i = low.indexOf(term, last)) { frag.append(s.slice(last, i), el('mark', { textContent: s.slice(i, i + term.length) })); last = i + term.length; }
    frag.append(s.slice(last)); n.replaceWith(frag);
  }
}
async function selectHit(i) {
  if (i < 0 || !ff.items[i]) return; ff.sel = i; const it = ff.items[i];
  document.querySelectorAll('#ff-list .ff-hit.sel').forEach((n) => n.classList.remove('sel'));
  const row = $(`#ff-list .ff-hit[data-i="${i}"]`); row?.classList.add('sel'); row?.scrollIntoView({ block: 'nearest' });
  // 미리보기: 일치 줄 주변 ±N줄
  try {
    if (ff.cache.path !== it.path) ff.cache = { path: it.path, text: (await api('GET', 'file', { path: it.path })).content };
    if (ff.sel !== i) return;
    const md = kindOf(it.path) === 'md', term = (ff.cache.text.split('\n')[it.line - 1] || '').substr(it.col, it.len);
    const pv = md ? mdPeek(ff.cache.text, it.path, it.line, term) : codePeek(ff.cache.text, it.path, it.line, 10, 16);
    $('#ff-prev').replaceChildren(el('div', { className: 'ff-pv-h', textContent: it.path }), pv);
    (pv.querySelector('.cur mark') || pv.querySelector('.cur'))?.scrollIntoView({ block: 'center' });
  } catch { $('#ff-prev').replaceChildren(el('div', { className: 'ff-pv-h', textContent: '미리보기를 불러올 수 없습니다' })); }
}
function openHit(i) {
  const it = ff.items[i]; if (!it) return;
  closeFind(); openFile(it.path, undefined, { line: it.line, col: it.col, len: it.len });
}

// ───────── 메모 (~/.shooting-star/memos/*.md) ─────────
const isMemo = (p) => typeof p === 'string' && p.startsWith('@memo/');
const mdPlain = (t) => t.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();   // 이미지/링크 문법은 제목에서 제외
const memoTitle = (text) => mdPlain(((text || '').split('\n').map((l) => l.trim()).find(Boolean) || '').replace(/^#+\s*/, ''));
const pad2 = (n) => String(n).padStart(2, '0');
let memoTimer;
const refreshMemos = () => { if (state.view !== 'memo') return; clearTimeout(memoTimer); memoTimer = setTimeout(loadMemos, 150); };
async function loadMemos() {
  const q = $('#memo-q').value.trim(); let list = [];
  try { list = await api('GET', 'memos', { q }); } catch {}
  const box = $('#memo-list');
  if (!list.length) { box.replaceChildren(el('div', { className: 'memo-empty', textContent: q ? '일치하는 메모가 없습니다' : '＋ 를 눌러 첫 메모를 만드세요' })); return; }
  box.replaceChildren(...list.map((m) => {
    const p = '@memo/' + m.name, open = tabOf(p), d = new Date(m.mtime);
    const x = el('span', { className: 'mx', textContent: '✕', title: '메모 삭제' });
    x.onclick = (e) => { e.stopPropagation(); deleteMemo(m.name, open ? memoTitle(open.content) : m.title); };
    const when = `${d.getMonth() + 1}월 ${d.getDate()}일 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    const row = el('div', { className: 'memo' + (state.active === p ? ' sel' : ''), title: m.name },
      el('div', { className: 'mt', textContent: (open ? memoTitle(open.content) : m.title) || '제목 없음' }),   // 열려 있으면 저장 전 제목도 반영
      el('div', { className: 'mm', textContent: when + (m.snippet ? ' · ' + m.snippet : '') }), x);
    row.onclick = () => openFile(p);
    return row;
  }));
}
async function newMemo() {
  setView('memo', true);
  const d = new Date(), name = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}.md`, p = '@memo/' + name;
  try {
    await api('POST', 'create', { path: p }, { dir: false });
    await api('PUT', 'file', { path: p }, { content: '# \n\n' });
    await openFile(p, 'edit', { line: 1, col: 2, len: 0 });   // 제목 줄 끝에 커서
    loadMemos();
  } catch (e) { toast('메모 생성 실패: ' + e.message); }
}
async function deleteMemo(name, title) {
  if (!await uiConfirm(`메모를 삭제할까요? (되돌릴 수 없음)\n${title || name}`, { ok: '삭제', danger: true })) return;
  const p = '@memo/' + name;
  try {
    await api('DELETE', 'file', { path: p });
    const t = tabOf(p); if (t) { t.content = t.orig; closeTab(p); }
    loadMemos();
  } catch (e) { toast(e.message); }
}
$('#btn-memo-new').onclick = newMemo;
$('#memo-q').oninput = refreshMemos;


// ───────── Git: 작업 폴더 안의 repo 별 변경 파일 → 커밋 / 푸시 ─────────
const gitUi = { repos: [], expanded: new Set(), off: new Map(), msg: new Map(), busy: new Set(), err: new Map(), loaded: false };   // off: repo → 체크 해제한 파일들
let gitTimer, gitSeq = 0;
const gitWanted = () => state.view === 'git' || settings.gitMarks !== false;   // 트리 색 표시가 켜져 있으면 git 보기가 아니어도 상태를 읽는다
// 파일 변경 이벤트로 부를 때는 서버 캐시(바뀐 repo 만 다시 읽음), 창으로 돌아올 때 등은 fresh (전부 다시)
let gitFresh = false;
const refreshGit = (fresh = false) => { if (state.view === 'projects') { refreshProjects(fresh); fresh = false; }   // 프로젝트 탭에서는 트리 표시용 전체 repo 는 바뀐 것만 읽는다
  if (!gitWanted()) return; gitFresh ||= fresh; clearTimeout(gitTimer); gitTimer = setTimeout(() => afterTyping(() => { const f = gitFresh; gitFresh = false; loadGit(f); }), 600); };
// 트리 표시용: 변경된 파일(경로 → M/A/U) 과 변경이 들어 있는 폴더
let gitMarks = { files: new Map(), dirs: new Map(), sig: '' };
function computeGitMarks() {
  const files = new Map(), dirs = new Map();
  if (settings.gitMarks !== false) for (const r of gitUi.repos) for (const f of r.files) {
    if (!f.rp) continue;
    const k = gitKind(f); if (k === 'D') continue;   // 삭제된 파일은 트리에 없다
    files.set(f.rp, k === 'U' ? 'U' : k === '?' || k === 'A' ? 'A' : 'M');
    for (let i = f.rp.indexOf('/'); i > 0; i = f.rp.indexOf('/', i + 1)) { const d = f.rp.slice(0, i); const cur = dirs.get(d); dirs.set(d, cur === 'U' || files.get(f.rp) === 'U' ? 'U' : 'M'); }
  }
  const sig = JSON.stringify([...files, ...dirs]);
  if (sig === gitMarks.sig) return;
  gitMarks = { files, dirs, sig }; renderTree();
}
async function loadGit(fresh = true) {   // 버튼 onclick 처럼 인자가 이벤트여도 fresh
  const seq = ++gitSeq; let r;
  try { r = await api('GET', 'git/repos', fresh === false ? {} : { fresh: 1 }); } catch (e) { if (seq === gitSeq && state.view === 'git') $('#git-list').replaceChildren(el('div', { className: 'git-empty', textContent: 'Git 정보를 읽지 못했습니다: ' + e.message })); return; }
  if (seq !== gitSeq) return;
  if (performance.now() - lastInputAt < 1000) await new Promise((res) => afterTyping(res));   // 큰 repo 는 응답이 늦다: 그사이 다시 치고 있으면 결과 반영(트리·목록 다시 그리기)도 입력이 멈춘 뒤에
  if (seq !== gitSeq) return;
  const sig = JSON.stringify([r.repos, [...gitUi.busy], [...gitUi.err]]), same = sig === gitUi.sig; gitUi.sig = sig;   // 진행 중·오류 표시가 바뀌어도 다시 그린다
  gitUi.repos = r.repos; gitUi.loaded = true; if (state.view === 'git' && !(same && $('#git-list').childElementCount)) drawGit(); computeGitMarks();   // 바뀐 게 없으면 다시 그리지 않는다 (커밋 메시지를 치는 중에 커서가 튀고 한글 조합이 끊긴다)
}
const GIT_LABEL = { M: '수정', A: '추가', D: '삭제', R: '이름 변경', '?': '새 파일', U: '충돌' };
function gitKind(f) {   // 한 글자로 요약: M A D R ? U
  if (f.x === '?' ) return '?';
  if (f.x === 'U' || f.y === 'U' || (f.x === 'A' && f.y === 'A') || (f.x === 'D' && f.y === 'D')) return 'U';
  if (f.x === 'R' || f.x === 'C') return 'R';
  if (f.x === 'D' || f.y === 'D') return 'D';
  if (f.x === 'A') return 'A';
  return 'M';
}
function drawGit() {
  const box = $('#git-list'), repos = gitUi.repos;
  if (!repos.length) { box.replaceChildren(el('div', { className: 'git-empty', textContent: '이 작업 폴더 안에서 git repo 를 찾지 못했습니다.' })); return; }
  const keep = box.scrollTop, focusId = document.activeElement?.dataset?.repo;
  box.replaceChildren(...repos.map((r) => gitRepoView(r)));   // map 의 index 가 proj 로 들어가면 안 된다
  box.scrollTop = keep;
  if (focusId) box.querySelector(`textarea[data-repo="${CSS.escape(focusId)}"]`)?.focus();
}
function gitRepoView(r, proj = false) {   // proj: 프로젝트 탭의 카드 (변경이 없어도 펼칠 수 있고 작업 버튼이 붙는다)
  const n = r.files.length, key = r.abs, openable = proj || n > 0 || r.ahead > 0 || r.behind > 0 || r.error, open = gitUi.expanded.has(key) && openable;   // 처음에는 모두 접힌 상태
  const head = el('div', { className: 'gr-head', title: r.abs },
    el('span', { className: 'gr-arrow', textContent: openable ? (open ? '▾' : '▸') : '' }),
    el('span', { className: 'gr-name', textContent: r.rel === '' ? r.name + ' (작업 폴더)' : proj || r.rel.startsWith('..') ? r.name : r.rel }),
    el('span', { className: 'gr-br', textContent: r.branch || '' }),
    el('span', { className: 'gr-sp' }),
    r.ahead || r.behind ? el('span', { className: 'gr-sync', title: `원격보다 ${r.ahead} 앞섬 / ${r.behind} 뒤처짐`, textContent: (r.ahead ? '↑' + r.ahead : '') + (r.behind ? ' ↓' + r.behind : '') }) : '',
    n ? el('span', { className: 'gr-badge', textContent: String(n) }) : '');
  head.onclick = () => {   // 프로젝트 탭: 펼쳐진 것을 처음 누르면 선택만, 선택된 것을 다시 누르면 접고 선택도 푼다
    if (proj && pjSel !== key && gitUi.expanded.has(key)) pjSel = key;
    else { if (gitUi.expanded.has(key)) gitUi.expanded.delete(key); else gitUi.expanded.add(key); if (proj) pjSel = gitUi.expanded.has(key) ? key : ''; }
    drawRepos();
  };
  if (proj) head.oncontextmenu = (e) => { e.preventDefault(); showMenu(e.clientX, e.clientY, projMenu(r)); };
  const wrap = el('div', { className: 'gr' + (n ? '' : ' clean') + (proj && pjSel === key ? ' sel' : '') }, head);
  if (proj) wrap.addEventListener('click', (e) => { if (head.contains(e.target)) return; pjSel = key; for (const x of wrap.parentNode?.children || []) x.classList.toggle('sel', x === wrap); syncProjTree(); }, true);
  if (!open) return wrap;
  const body = el('div', { className: 'gr-body' }); wrap.append(body);
  const busy = gitUi.busy.has(key), off = gitUi.off.get(key) || new Set(); gitUi.off.set(key, off);
  if (proj) body.append(projActions(r));
  if (r.error) body.append(el('div', { className: 'gr-err', textContent: r.error }));
  const liveOff = new Set([...off].filter((p) => r.files.some((f) => f.path === p))), picked = r.files.filter((f) => !liveOff.has(f.path));
  if (n) {
    body.append(el('div', { className: 'gr-sel' },
      Object.assign(el('a', { textContent: '모두 선택' }), { onclick: () => { off.clear(); drawRepos(); } }),
      Object.assign(el('a', { textContent: '모두 해제' }), { onclick: () => { r.files.forEach((f) => off.add(f.path)); drawRepos(); } }),
      el('span', { textContent: `${picked.length}/${n} 선택` })));
    for (const f of r.files) {
      const k = gitKind(f), cb = el('input', { type: 'checkbox', checked: !off.has(f.path) });
      cb.onclick = (e) => e.stopPropagation();
      cb.onchange = () => { if (cb.checked) off.delete(f.path); else off.add(f.path); drawRepos(); };
      const row = el('div', { className: 'gf s-' + k, title: `${GIT_LABEL[k]} — ${f.path}${f.from ? ` (← ${f.from})` : ''}\n클릭: 변경 내용 보기` },
        cb, el('span', { className: 'gf-s', textContent: k }), el('span', { className: 'gf-n' }, el('span', { textContent: f.path.replace(/\/$/, '').split('/').pop() }), dirOf(f.path.replace(/\/$/, '')) ? el('small', { textContent: dirOf(f.path.replace(/\/$/, '')) }) : ''));   // 파일명이 먼저: 길면 폴더 쪽이 잘린다
      row.onclick = () => showGitDiff(r, f);
      body.append(row);
    }
    const ta = el('textarea', { className: 'gr-msg', placeholder: '커밋 메시지  (⌘/Ctrl+Enter: 커밋 & 푸시)', value: gitUi.msg.get(key) || '', spellcheck: false });
    ta.dataset.repo = key; plainInput(ta);
    ta.oninput = () => { gitUi.msg.set(key, ta.value); updBtns(); };
    ta.onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !busy) { e.preventDefault(); gitCommit(r, true); } };
    const mk = (txt, fn, cls = '') => Object.assign(el('button', { textContent: txt, className: cls }), { onclick: fn });
    const bCommit = mk('커밋', () => gitCommit(r, false)), bBoth = mk('커밋 & 푸시', () => gitCommit(r, true), 'pri');
    const updBtns = () => { const ok = !busy && picked.length > 0 && ta.value.trim().length > 0; bCommit.disabled = bBoth.disabled = !ok; };
    updBtns();
    body.append(ta, el('div', { className: 'gr-btns' }, bCommit, bBoth));
  }
  if (!n && (r.ahead > 0 || (!r.upstream && r.hasRemote && !r.error))) {   // 커밋은 끝났고 푸시만 남은 경우
    body.append(el('div', { className: 'gr-note', textContent: r.ahead ? `푸시하지 않은 커밋 ${r.ahead}개` : '원격(upstream)이 아직 없는 브랜치' }),
      el('div', { className: 'gr-btns', style: 'margin-top:6px' }, Object.assign(el('button', { textContent: busy ? '푸시 중…' : '푸시', className: 'pri', disabled: busy }), { onclick: () => gitRun(r, 'push') })));
  }
  if (r.behind > 0) body.append(el('div', { className: 'gr-btns', style: 'margin-top:6px' }, Object.assign(el('button', { textContent: `풀 (↓${r.behind}, fast-forward)`, disabled: busy }), { onclick: () => gitRun(r, 'pull') })));
  if (gitUi.err.get(key)) body.append(el('div', { className: 'gr-err', textContent: gitUi.err.get(key) }));
  return wrap;
}
async function gitRun(r, what) {   // push | pull
  const key = r.abs; gitUi.busy.add(key); gitUi.err.delete(key); drawRepos(); setStatus(`${r.name}: ${what === 'push' ? '푸시' : '풀'} 중…`);
  try { await api('POST', 'git/' + what, {}, { repo: r.abs }); toast(`${r.name}: ${what === 'push' ? '푸시 완료' : '풀 완료'}`); setStatus(''); }
  catch (e) { gitUi.err.set(key, e.message); setStatus(`${r.name}: ${what} 실패`, 'err'); }
  gitUi.busy.delete(key); await reloadRepos();
}
async function gitCommit(r, push) {
  const key = r.abs, off = gitUi.off.get(key) || new Set(), picks = r.files.filter((f) => !off.has(f.path)), files = picks.map((f) => f.path), froms = picks.filter((f) => f.from && gitKind(f) === 'R').map((f) => f.from), message = (gitUi.msg.get(key) || '').trim();
  if (!files.length || !message) return;
  if (r.files.some((f) => gitKind(f) === 'U')) { if (!await uiConfirm('충돌 상태의 파일이 있습니다. 그래도 커밋할까요?')) return; }
  await flushAll();   // 편집 중인 내용이 먼저 디스크에 저장되도록
  gitUi.busy.add(key); gitUi.err.delete(key); drawRepos(); setStatus(`${r.name}: ${push ? '커밋 & 푸시' : '커밋'} 중…`);
  try {
    const res = await api('POST', 'git/commit', {}, { repo: r.abs, files, froms, message, push });
    gitUi.msg.delete(key); gitUi.off.delete(key); setStatus('');
    if (push && !res.pushed) { gitUi.err.set(key, '커밋은 완료, 푸시 실패:\n' + res.pushErr); setStatus(`${r.name}: 푸시 실패`, 'err'); }
    else toast(push ? `${r.name}: 커밋 & 푸시 완료` : `${r.name}: 커밋 완료`);
  } catch (e) { gitUi.err.set(key, e.message); setStatus(`${r.name}: 커밋 실패`, 'err'); }
  gitUi.busy.delete(key); await reloadRepos();
}
// 트리·편집기에서 고른 파일의 커밋 전 변경을 diff 탭으로 (git 상태를 아직 안 읽었으면 읽고 나서)
async function openChange(p) {
  const find = () => { for (const r of gitUi.repos) for (const f of r.files) if (f.rp === p) return [r, f]; return null; };
  let hit = find();
  if (!hit) { await loadGit(true); hit = find(); }
  if (!hit) return toast('커밋 전 변경이 없습니다 (또는 git repo 밖의 파일)');
  await flushAll();   // 편집 중인 내용이 디스크에 저장된 뒤의 diff 를 보도록
  showGitDiff(...hit);
}
async function showGitDiff(r, f) {   // 본문 영역에 diff 탭으로 연다 (팝업 아님)
  const p = `@diff/${r.abs}/${f.path}`; let t = tabOf(p);
  if (!t) {
    const rel = r.rel.startsWith('..') ? null : (r.rel ? r.rel + '/' : '') + f.path;   // 작업 폴더 기준 경로 (밖이면 null)
    t = { path: p, kind: 'diff', content: '', orig: '', mtime: 0, mode: store.get('diffMode', 'unified'), repo: r.abs, repoName: r.name, file: f.path, from: gitKind(f) === 'R' ? f.from : '', rel, diff: null, gone: gitKind(f) === 'D' };
    state.tabs.push(t);
  }
  state.active = p; renderAll();
}
async function loadDiff(t) {
  if (t.loading) return; t.loading = true; t.stale = false;
  try { t.diff = (await api('GET', 'git/diff', { repo: t.repo, file: t.file, ...(t.from ? { from: t.from } : {}) })).diff; t.err = ''; } catch (e) { t.err = e.message; t.diff = t.diff ?? ''; }
  t.loading = false;
  if (state.tabs.includes(t) && state.active === t.path) { renderToolbar(); renderContent(); }
}
function parseDiff(text) {
  const hunks = []; let h = null, o = 0, n = 0, bin = false, add = 0, del = 0;
  for (const l of text.split('\n')) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(l);
    if (m) { h = { head: l, rows: [] }; hunks.push(h); o = +m[1]; n = +m[2]; continue; }
    if (!h) { if (/^(Binary files|GIT binary patch)/.test(l)) bin = true; continue; }
    if (l[0] === '+') { h.rows.push({ k: 'add', n: n++, s: l.slice(1) }); add++; }
    else if (l[0] === '-') { h.rows.push({ k: 'del', o: o++, s: l.slice(1) }); del++; }
    else if (l[0] === ' ') h.rows.push({ k: 'ctx', o: o++, n: n++, s: l.slice(1) });   // '\ No newline…' 줄은 무시
  }
  return { hunks, bin, add, del };
}
function diffView(t) {
  const box = el('div', { className: 'dvbox' });
  if (t.diff === null || t.stale) { loadDiff(t); if (t.diff === null) { box.append(el('div', { className: 'dv-msg', textContent: '불러오는 중…' })); return box; } }
  if (t.err) { box.append(el('div', { className: 'dv-msg err', textContent: t.err })); return box; }
  const d = parseDiff(t.diff); t.stat = d.add || d.del ? `+${d.add} −${d.del}` : '';
  if (!d.hunks.length) { box.append(el('div', { className: 'dv-msg', textContent: d.bin ? '바이너리 파일이라 변경 내용을 표시할 수 없습니다.' : '변경 내용이 없습니다. (이미 커밋되었거나 되돌려졌을 수 있습니다)' })); return box; }
  box.append(diffTable(d, t.mode)); return box;
}
// diff 의 긴 줄: 자동 줄바꿈(기본) | 한 줄 그대로 두고 가로 스크롤. 히스토리·diff 탭 툴바의 '줄바꿈' 버튼으로 전환 (기억)
let diffWrap = store.get('diffWrap', true);
const diffWrapBtn = (redraw) => btn('줄바꿈', diffWrap ? '긴 줄 자동 줄바꿈 켜짐 — 누르면 한 줄로 두고 가로 스크롤' : '긴 줄을 한 줄로 (가로 스크롤) — 누르면 자동 줄바꿈', () => { diffWrap = !diffWrap; store.set('diffWrap', diffWrap); renderToolbar(); redraw(); }, diffWrap ? 'on' : '');
function diffTable(d, mode) {   // parseDiff 결과 → 표 (통합 / 나란히)
  const split = mode === 'split', td = (cls, text) => el('td', { className: cls, textContent: text ?? '' });
  const tbl = el('table', { className: 'dv ' + (split ? 'sp' : 'un') + (diffWrap ? '' : ' nowrap') });
  tbl.append(el('colgroup', {}, ...(split ? ['ln', 'cd', 'ln', 'cd'] : ['ln', 'ln', 'sg', 'cd']).map((c) => el('col', { className: c }))));
  for (const h of d.hunks) {
    tbl.append(el('tr', { className: 'hh' }, Object.assign(td('', h.head), { colSpan: 4 })));
    if (!split) {
      for (const r of h.rows) tbl.append(el('tr', { className: r.k }, td('ln', r.o), td('ln', r.n), td('sg', r.k === 'add' ? '+' : r.k === 'del' ? '−' : ''), td('cd', r.s || ' ')));
      continue;
    }
    for (let i = 0; i < h.rows.length;) {   // 나란히: 연속된 삭제/추가 묶음을 같은 줄에 짝지어 놓는다
      const r = h.rows[i];
      if (r.k === 'ctx') { tbl.append(el('tr', { className: 'ctx' }, td('ln', r.o), td('cd', r.s || ' '), td('ln', r.n), td('cd', r.s || ' '))); i++; continue; }
      const dels = [], adds = [];
      while (h.rows[i]?.k === 'del') dels.push(h.rows[i++]);
      while (h.rows[i]?.k === 'add') adds.push(h.rows[i++]);
      for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
        const a = dels[k], b = adds[k];
        tbl.append(el('tr', {}, td('ln' + (a ? ' del' : ' none'), a?.o), td('cd' + (a ? ' del' : ' none'), a ? a.s || ' ' : ''), td('ln' + (b ? ' add' : ' none'), b?.n), td('cd' + (b ? ' add' : ' none'), b ? b.s || ' ' : '')));
      }
    }
  }
  return tbl;
}
$('#btn-git-refresh').onclick = loadGit;

// ───────── 프로젝트: 골라 담은 git repo 만 모아 보기 (커밋 · 검색 · 기록) ─────────
// 작업 폴더의 모든 repo 를 읽는 Git 보기와 달리 담은 repo 만 읽어서 빠르다. 카드(파일 선택·커밋·푸시)는 Git 보기와 같은 것
const proj = { list: [], loaded: false, sig: '', seq: 0, timer: 0, fresh: false, q: '' };
function drawRepos() {   // 저장소 카드가 있는 두 보기 중 보이는 쪽만 그린다 (안 보이는 쪽은 비워 두고 열 때 다시 그림)
  if (state.view === 'projects') { $('#git-list').replaceChildren(); drawProjects(); } else { $('#proj-list').replaceChildren(); drawGit(); }
}
async function reloadRepos() {
  if (state.view !== 'projects') return loadGit();
  await loadProjects(); refreshGit();   // 트리의 색 표시는 뒤에서 (기다리지 않는다)
}
const refreshProjects = (fresh = false) => { proj.fresh ||= fresh; clearTimeout(proj.timer); proj.timer = setTimeout(() => afterTyping(() => { const f = proj.fresh; proj.fresh = false; loadProjects(f); }), 600); };
async function loadProjects(fresh = false) {
  const seq = ++proj.seq; let r;
  try { r = await api('GET', 'projects', fresh === true ? { fresh: 1 } : {}); } catch (e) { if (seq === proj.seq) $('#proj-list').replaceChildren(el('div', { className: 'git-empty', textContent: '프로젝트를 읽지 못했습니다: ' + e.message })); return; }
  if (seq !== proj.seq) return;
  if (performance.now() - lastInputAt < 1000) await new Promise((res) => afterTyping(res));
  if (seq !== proj.seq) return;
  const sig = JSON.stringify([r.repos, [...gitUi.busy], [...gitUi.err]]), same = sig === proj.sig; proj.sig = sig;
  proj.list = r.repos; proj.loaded = true;
  if (state.view === 'projects' && !(same && $('#proj-list').childElementCount)) drawProjects();
}
async function loadProjectPaths() {   // 검색 범위(⭐ 내 프로젝트)와 트리 우클릭에 쓸 경로만 먼저
  try { const r = await api('GET', 'projects', { status: 0 }); if (!proj.loaded) proj.list = r.repos; } catch {}
}
function drawProjects() {
  syncProjTree();
  const box = $('#proj-list'), q = proj.q.trim().toLowerCase();
  if (!proj.list.length) {
    const b = el('button', { textContent: '＋ 프로젝트 고르기' }); b.onclick = pickProjects;
    box.replaceChildren(el('div', { className: 'git-empty' }, '담은 프로젝트가 없습니다. 아래 버튼으로 고르거나, 파일 트리에서 우클릭 → 프로젝트에 추가.', el('div', { className: 'pj-empty' }, b)));
    return;
  }
  const keep = box.scrollTop, focusId = document.activeElement?.dataset?.repo;
  // 이름 · 브랜치 · 바뀐 파일 이름으로 거른다
  const shown = proj.list.filter((r) => !q || [r.name, r.rel, r.branch || '', ...r.files.map((f) => f.path)].some((x) => x.toLowerCase().includes(q)));
  box.replaceChildren(...(shown.length ? shown.map((r) => gitRepoView(r, true)) : [el('div', { className: 'git-empty', textContent: '일치하는 프로젝트가 없습니다.' })]));
  box.scrollTop = keep;
  if (focusId) box.querySelector(`textarea[data-repo="${CSS.escape(focusId)}"]`)?.focus();
}
// ── 파일 섹션: 파일 탭의 트리(#tree · 필터 줄 · 이름 검색)를 그대로 옮겨 와서 고른 프로젝트 안만 보여 준다
const canShow = (r) => !r.rel.startsWith('..') || (state.root + '/').startsWith(r.abs + '/');   // 트리에 보일 수 있는 프로젝트
function treeProject() {   // 고른 것 → 마지막으로 골랐던 것 → 첫 번째
  const list = proj.list.filter(canShow), last = store.get(wsKey('pjTree'), '');
  return list.find((r) => r.abs === pjSel) || list.find((r) => r.abs === last) || list[0];
}
const treeBase = () => { if (state.view !== 'projects') return ''; const r = treeProject(); return r ? projRel(r) : ''; };
let shownBase = '';
function syncProjTree() {
  const r = treeProject(); $('#pj-files').hidden = $('#pj-split').hidden = !r;
  if (pjSel && r?.abs === pjSel) store.set(wsKey('pjTree'), pjSel);
  if (!r) return;
  $('#pj-files-name').textContent = r.name; $('#pj-files-name').title = r.abs;
  const moved = shownBase !== treeBase(); shownBase = treeBase();
  if (moved) endTreeSearch(false);
  renderTree().then(() => { if (moved) $('#tree').scrollTop = 0; });
}
function placeTree(v) {   // 파일 탭 ↔ 프로젝트 탭
  const box = $('#pj-files'), parts = [$('#tree-bar'), $('#tsearch'), $('#tree')];
  if (v === 'projects') box.append(...parts);
  else if (box.contains(parts[2])) { for (const x of parts) $('#sidebar').insertBefore(x, $('#memo-view')); }
  else return;
  endTreeSearch(false); shownBase = '';
  if (v === 'projects') syncProjTree(); else renderTree();
}
$('#btn-pj-new-file').onclick = () => $('#btn-new-file').click();
$('#btn-pj-new-dir').onclick = () => $('#btn-new-dir').click();
$('#btn-pj-collapse').onclick = () => $('#btn-collapse').click();
(() => {   // 카드 목록과 파일 섹션의 경계: 끌어서 높이 조절
  const list = $('#proj-list'), set = (h) => { list.style.maxHeight = h ? h + 'px' : ''; };
  set(store.get('pjListH', 0));
  $('#pj-split').onmousedown = (e) => {
    e.preventDefault();
    const y0 = e.clientY, h0 = list.offsetHeight; let h = h0;
    const move = (ev) => { h = Math.max(60, Math.min(h0 + ev.clientY - y0, $('#proj-view').offsetHeight - 260)); set(h); };
    const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); store.set('pjListH', h); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  };
})();
// 프로젝트의 작업 폴더 기준 위치. 작업 폴더 자신이거나 그것을 품은 repo 면 '' (= 전체)
const projRel = (r) => (r.rel.startsWith('..') ? '' : r.rel);
const projRels = () => proj.list.map(projRel).filter(Boolean);
function projSearch(key, what) {   // key: '@mine' (담은 것 전부) | '@proj:<경로>'. 고른 범위는 기억하지 않는다 (다음에 Shift×2 로 열면 평소 범위)
  if (what === 'file') { openPalette(); setPalScope(key); } else { openFind(); setFindScope(key); }
}
function projMenu(r) {
  const rel = projRel(r), inside = !r.rel.startsWith('..');
  return [
    ['파일 검색', () => projSearch('@proj:' + rel, 'file')],
    ['내용 검색', () => projSearch('@proj:' + rel, 'find')],
    ...(inside ? [['파일 트리에서 보기', () => revealInTree(r.rel, true)], ['Git 히스토리', () => openHistory({ path: r.rel, scope: 'repo' })],
      ...(state.platform === 'darwin' ? [['터미널에서 열기', () => revealPath(r.rel, 'terminal')]] : [])] : []),
    ['-'],
    ['프로젝트에서 빼기', () => removeProject(r), 'danger'],
  ].map((x) => (x[0] === '-' ? ['-'] : x));
}
function projActions(r) {
  const b = (text, title, fn) => Object.assign(el('button', { textContent: text, title }), { onclick: fn });
  const items = projMenu(r), pick = (label) => items.find((x) => x[0] === label)?.[1];
  return el('div', { className: 'pj-acts' },
    b('파일', '이 프로젝트에서 파일 검색', pick('파일 검색')), b('내용', '이 프로젝트에서 내용 검색', pick('내용 검색')),
    ...(pick('파일 트리에서 보기') ? [b('트리', '파일 트리에서 보기', pick('파일 트리에서 보기')), b('기록', 'Git 히스토리', pick('Git 히스토리'))] : []),
    b('빼기', '프로젝트에서 빼기 (파일은 그대로)', pick('프로젝트에서 빼기')));
}
async function changeProjects(body) {
  let r;
  try { r = await api('POST', 'projects', {}, body); } catch (e) { toast(e.message); return null; }
  proj.sig = ''; proj.loaded = false; await loadProjectPaths();   // 경로부터 바로 반영하고 상태는 이어서
  if (state.view === 'projects') { drawProjects(); await loadProjects(); }
  return r;
}
async function removeProject(r) { if (await changeProjects({ remove: [r.abs] })) toast(`${r.name}: 프로젝트에서 뺌`); }
// 트리 우클릭: 이 파일·폴더가 든 repo 를 담기 / 빼기
function projTreeMenu(p) {
  const hit = proj.list.filter((r) => r.rel && !r.rel.startsWith('..') && (p === r.rel || p.startsWith(r.rel + '/'))).sort((a, b) => b.rel.length - a.rel.length)[0];
  const add = ['📦 프로젝트에 추가', async () => { const r = await changeProjects({ addPath: p }); if (r) toast(`${r.added[0].split('/').pop()}: 프로젝트에 추가됨`); }];
  if (!hit) return [add];
  const out = [[`📦 프로젝트에서 빼기 (${hit.name})`, () => removeProject(hit)]];
  if (p !== hit.rel) out.push(['📦 안쪽 repo 를 프로젝트에 추가', add[1]]);
  return out;
}
// ＋: 작업 폴더의 repo 를 체크해서 담는다
async function pickProjects() {
  closeMenus();
  const filter = el('input', { type: 'text', placeholder: '이름·경로로 거르기', autocomplete: 'off', spellcheck: false });
  const list = el('div', { className: 'pj-pick' }, el('div', { className: 'git-empty', textContent: 'git repo 찾는 중…' }));
  const count = el('span', { className: 'pj-count' });
  const okBtn = el('button', { className: 'go', textContent: '담기', disabled: true }), noBtn = el('button', { textContent: '취소' }), again = el('button', { textContent: '다시 찾기' });
  const box = el('div', { className: 'dlg ask pj-dlg' }, el('h3', { textContent: '프로젝트 고르기' }), filter, list, el('div', { className: 'btns' }, again, count, el('span', { className: 'sp' }), noBtn, okBtn));
  const bg = el('div', { className: 'dlg-bg' }, box);
  let repos = [], was = new Set(), on = new Set();
  const d = { box, cancelValue: false,
    done() { const i = dlgStack.indexOf(d); if (i < 0) return; dlgStack.splice(i, 1); bg.remove(); },
    async submit() {
      if (okBtn.disabled) return; d.done();
      const add = [...on].filter((x) => !was.has(x)), remove = [...was].filter((x) => !on.has(x));
      if (add.length || remove.length) await changeProjects({ add, remove });
    } };
  const tally = () => { count.textContent = `${on.size}개 선택 / ${repos.length}개`; };
  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    const shown = repos.filter((r) => !q || (r.name + ' ' + r.rel).toLowerCase().includes(q));
    list.replaceChildren(...(shown.length ? shown.map((r) => {
      const cb = el('input', { type: 'checkbox', checked: on.has(r.abs) });
      cb.onchange = () => { if (cb.checked) on.add(r.abs); else on.delete(r.abs); tally(); };
      return el('label', { title: r.abs }, cb, el('span', { className: 'pj-name', textContent: r.name }), el('span', { className: 'pj-path', textContent: r.rel || '(작업 폴더)' }));
    }) : [el('div', { className: 'git-empty', textContent: repos.length ? '일치하는 repo 가 없습니다.' : 'git repo 를 찾지 못했습니다.' })]));
    tally();
  };
  const load = async (fresh) => {
    okBtn.disabled = true;
    try {
      const [c, mine] = await Promise.all([api('GET', 'projects/candidates', fresh ? { fresh: 1 } : {}), api('GET', 'projects', { status: 0 })]);
      was = new Set(mine.repos.map((r) => r.abs)); on = new Set(was);
      repos = c.repos.sort((a, b) => was.has(b.abs) - was.has(a.abs) || a.abs.localeCompare(b.abs));   // 이미 담은 것이 위
      okBtn.disabled = false; draw();
    } catch (e) { list.replaceChildren(el('div', { className: 'git-empty', textContent: e.message })); }
  };
  filter.oninput = draw; okBtn.onclick = () => d.submit(); noBtn.onclick = () => d.done(); again.onclick = () => load(true);
  dlgStack.push(d); document.body.append(bg); filter.focus();
  await load(false);
}
$('#btn-proj-add').onclick = pickProjects;
$('#btn-proj-refresh').onclick = () => loadProjects(true);
$('#btn-proj-files').onclick = () => projSearch('@mine', 'file');
$('#btn-proj-find').onclick = () => projSearch('@mine', 'find');
$('#proj-q').oninput = (e) => { proj.q = e.target.value; drawProjects(); };

// ───────── Git 히스토리 · Blame · 원격(GitHub) 링크 ─────────
// 우클릭 → Git ▸ : 저장소 전체 / 이 파일·폴더 / 선택한 줄 히스토리, Blame, GitHub 에서 열기·링크 복사
const HIST_PAGE = 100;
const TEXT_KINDS = ['md', 'json', 'yaml', 'csv', 'jsonl', 'text'];
const gitable = (t) => !!t && (TEXT_KINDS.includes(t.kind) || t.kind === 'image') && !isMemo(t.path) && !isDrop(t.path) && !isGal(t.path);
const webByRepo = new Map();   // repo 절대경로 → 원격 웹 정보 (메뉴에 GitHub/GitLab 이름 표시용)
const rememberWeb = (repo) => { if (repo?.abs) webByRepo.set(repo.abs, repo.web || null); };
function webOfPath(p) {
  const abs = p ? absOf(p) : state.root; let best = null, len = -1;
  for (const [r, w] of webByRepo) if ((abs === r || abs.startsWith(r + '/')) && r.length > len) { best = w; len = r.length; }
  return best;
}
const webName = (w) => ({ gitlab: 'GitLab', bitbucket: 'Bitbucket' })[w?.kind] || 'GitHub';
function webUrl(w, what, o = {}) { // 원격 웹 주소 (GitHub 기본, GitLab · Bitbucket)
  if (!w) return '';
  const b = w.base, gl = w.kind === 'gitlab', bb = w.kind === 'bitbucket', enc = (s) => String(s).split('/').map(encodeURIComponent).join('/');
  const ref = o.ref ? enc(o.ref) : '';
  switch (what) {
    case 'commit': return gl ? `${b}/-/commit/${o.sha}` : bb ? `${b}/commits/${o.sha}` : `${b}/commit/${o.sha}`;
    case 'pr': return gl ? `${b}/-/merge_requests/${o.n}` : bb ? `${b}/pull-requests/${o.n}` : `${b}/pull/${o.n}`;
    case 'branch': return gl ? `${b}/-/tree/${enc(o.name)}` : bb ? `${b}/branch/${enc(o.name)}` : `${b}/tree/${enc(o.name)}`;
    case 'tag': return gl ? `${b}/-/tags/${enc(o.name)}` : bb ? `${b}/src/${enc(o.name)}` : `${b}/releases/tag/${enc(o.name)}`;
    case 'history': return gl ? `${b}/-/commits/${ref}${o.path ? '/' + enc(o.path) : ''}` : bb ? `${b}/commits/branch/${ref}` : `${b}/commits/${ref}${o.path ? '/' + enc(o.path) : ''}`;
    case 'tree': return (gl ? `${b}/-/tree/${ref}` : bb ? `${b}/src/${ref}` : `${b}/tree/${ref}`) + (o.path ? '/' + enc(o.path) : '');
    case 'blob': {
      let u = (gl ? `${b}/-/blob/${ref}/` : bb ? `${b}/src/${ref}/` : `${b}/blob/${ref}/`) + enc(o.path);
      if (o.a) {
        const two = o.b && o.b !== o.a;
        if (!bb && /\.(md|markdown|mdx|rst|adoc|org|ipynb|csv|tsv|svg|geojson)$/i.test(o.path)) u += '?plain=1';   // 렌더링되는 파일은 원문 보기여야 줄 위치로 간다
        u += gl ? `#L${o.a}${two ? '-' + o.b : ''}` : bb ? `#lines-${o.a}${two ? ':' + o.b : ''}` : `#L${o.a}${two ? '-L' + o.b : ''}`;
      }
      return u;
    }
  }
  return b;
}
const openUrl = (url) => api('POST', 'open-url', {}, { url }).catch(() => window.open(url, '_blank'));   // 응답을 기다린 뒤 여는 경우 (팝업 차단을 피해 서버가 기본 브라우저로 연다)
const aLink = (label, url, cls = '') => el('a', { className: 'hv-a ' + cls, href: url, target: '_blank', rel: 'noopener noreferrer', textContent: label, title: url });
const chipBtn = (label, title, fn, cls = '') => Object.assign(el('button', { className: 'hv-chip ' + cls, textContent: label, title }), { onclick: fn });
async function copyLater(job, label) { // 클릭 직후 클립보드 쓰기를 예약한다 (Safari/WKWebView 는 await 뒤의 복사를 막는다)
  try {
    if (window.ClipboardItem && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': job.then((s) => new Blob([s], { type: 'text/plain' })) })]);
      toast(label); return;
    }
  } catch {}
  try { copy(await job, label); } catch (e) { toast(e.message); }
}
function ago(sec) {
  const d = Date.now() / 1000 - sec;
  if (d < 60) return '방금'; if (d < 3600) return `${Math.floor(d / 60)}분 전`; if (d < 86400) return `${Math.floor(d / 3600)}시간 전`;
  if (d < 172800) return '어제'; if (d < 86400 * 30) return `${Math.floor(d / 86400)}일 전`;
  if (d < 86400 * 365) return `${Math.floor(d / 86400 / 30)}달 전`; return `${Math.floor(d / 86400 / 365)}년 전`;
}
const fmtDate = (sec) => new Date(sec * 1000).toLocaleString([], { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

// ── 우클릭 메뉴 ──
function gitMenu({ path: p, isDir, range: r }) {
  const file = !isDir, w = webName(webOfPath(p)), t = tabOf(p), text = file && kindOf(p) !== 'image' && !isEnc(p);
  if (!text) r = null;
  const lr = r && (r.a === r.b ? `${r.a}줄` : `${r.a}–${r.b}줄`);
  const items = [
    ['저장소 전체 히스토리', () => openHistory({ path: p, scope: 'repo' })],
    file ? ['이 파일 히스토리', () => openHistory({ path: p, scope: 'file' })] : p ? ['이 폴더 히스토리', () => openHistory({ path: p, scope: 'dir' })] : null,
    r ? [`${r.sel ? '선택한 부분' : r.a === r.b ? '이 줄' : '이 블록'} 히스토리 (${lr})`, () => openHistory({ path: p, scope: 'lines', a: r.a, b: r.b })] : null,
  ];
  if (file) items.push('-', ['변경 내용 보기 (커밋 전, git diff)', () => openChange(p)]);
  if (text) items.push('-', [t?.blame ? 'Blame 끄기' : 'Blame 보기 (줄마다 마지막 커밋)', () => toggleBlame(p)]);
  items.push('-', [`${w}에서 ${file ? '파일' : '폴더'} 열기`, () => openRemote(p, { isDir })]);
  if (r) items.push([`${w}에서 이 줄 열기 (${lr})`, () => openRemote(p, { a: r.a, b: r.b })]);
  items.push([`${w} 링크 복사${r ? ` (${lr})` : ''}`, () => openRemote(p, { isDir, a: r?.a, b: r?.b, copy: true })]);
  return items.filter(Boolean).map((x) => (x === '-' ? ['-'] : x));
}
async function openRemote(p, { isDir, a, b, copy: cp } = {}) { // 원격 웹에서 파일/폴더/줄 열기 (HEAD 가 올라가 있으면 커밋 고정 주소)
  const t = tabOf(p), content = a && t && TEXT_KINDS.includes(t.kind) ? t.content : undefined;
  const job = api('POST', 'git/permalink', { path: p }, { a, b, content })
    .then((r) => ({ url: webUrl(r.web, r.isDir ? 'tree' : 'blob', { ref: r.ref, path: r.rel, a: r.a, b: r.b }), note: r.note }));
  if (cp) return copyLater(job.then((x) => { if (x.note) setTimeout(() => toast(x.note), 1600); return x.url; }), '링크 복사됨');
  try { const x = await job; openUrl(x.url); toast(x.note || `${webName(webOfPath(p))} 에서 엽니다`); } catch (e) { toast(e.message); }
}
// 편집기에서 실행할 잘라내기/복사/붙여넣기/전체 선택 (앱에서는 네이티브 편집 명령으로)
function editCmd(ta, cmd) {
  ta.focus();
  const native = window.webkit?.messageHandlers?.edit;
  if (cmd === 'selectAll') { ta.select(); return; }
  if (cmd === 'paste') {
    if (native) { native.postMessage('paste'); return; }
    navigator.clipboard?.readText?.().then((s) => { if (s) { ta.focus(); document.execCommand('insertText', false, s); } }, () => toast('붙여넣기는 ⌘/Ctrl+V 를 쓰세요 (클립보드 읽기가 막혀 있음)'));
    return;
  }
  if (!document.execCommand(cmd) && native) native.postMessage(cmd);
}
// 줄 범위 (1부터): 편집기 선택 / 마크다운 보기의 블록·선택 / 스마트 편집 블록 / Blame 화면
function taRange(ta) {
  const v = ta.value, a = ta.selectionStart, b = ta.selectionEnd, line = (i) => v.slice(0, i).split('\n').length;
  const la = line(a); let lb = line(b);
  if (b > a && v[b - 1] === '\n') lb--;   // 줄 전체를 선택하면 다음 줄 첫 칸까지 잡힌다
  return { a: la, b: Math.max(la, lb), sel: b > a && v.slice(a, b).includes('\n') };
}
function mdBlockLines(text) { // 마크다운 최상위 블록(공백 제외) → 원문 줄 범위. 미리보기의 최상위 요소와 순서가 같다
  let line = 1; const out = [];
  for (const tk of marked.lexer(text.replace(/\r\n/g, '\n'))) {
    if (tk.type !== 'space') out.push({ a: line, b: line + tk.raw.replace(/\s+$/, '').split('\n').length - 1 });
    line += tk.raw.split('\n').length - 1;
  }
  return out;
}
const selNodes = (root, target) => { const s = getSelection(); return s.rangeCount && !s.isCollapsed && root.contains(s.anchorNode) && root.contains(s.focusNode) ? { nodes: [s.anchorNode, s.focusNode], sel: true } : { nodes: [target], sel: false }; };
function previewRange(pv, t, target) {
  const root = pv.querySelector(':scope > .md'); if (!root || t.kind !== 'md') return null;
  const blocks = mdBlockLines(t.content), kids = [...root.children]; if (blocks.length !== kids.length) return null;   // 원시 HTML 등으로 블록과 요소가 맞지 않음
  const { nodes, sel } = selNodes(root, target);
  const ix = nodes.map((n) => { while (n && n.parentNode !== root) n = n.parentNode; return kids.indexOf(n); }).filter((i) => i >= 0);
  if (!ix.length) return null;
  const a = blocks[Math.min(...ix)].a, b = blocks[Math.max(...ix)].b;
  return { a, b, sel };
}
function smartRange(doc, target) {
  const L = doc?._blockLines?.(); if (!L) return null;
  const ta = target.closest?.('.sb-ta');
  if (ta) { const base = L[+ta.closest('.sb')?.dataset.i]; if (!base) return null; const r = taRange(ta), o = doc._subOff?.() || 0; return { a: base.a + o + r.a - 1, b: base.a + o + r.b - 1, sel: r.sel }; }
  const { nodes, sel } = selNodes(doc, target);
  const ix = nodes.map((n) => (n.nodeType === 1 ? n : n.parentElement)?.closest('.sb')).filter(Boolean).map((e) => +e.dataset.i).filter((i) => L[i]);
  if (!ix.length) return null;
  return { a: L[Math.min(...ix)].a, b: L[Math.max(...ix)].b, sel };
}
function preLine(pre, node, off) { const r = document.createRange(); r.setStart(pre, 0); r.setEnd(node, off); return r.toString().split('\n').length; }
function blameRange(box, e) {
  const pre = box.querySelector('.bl-code'); if (!pre) return null;
  const s = getSelection();
  if (s.rangeCount && !s.isCollapsed && pre.contains(s.anchorNode) && pre.contains(s.focusNode)) {
    const x = preLine(pre, s.anchorNode, s.anchorOffset), y = preLine(pre, s.focusNode, s.focusOffset);
    return { a: Math.min(x, y), b: Math.max(x, y), sel: x !== y };
  }
  const L = blameLineAt(pre, e.clientY); return L ? { a: L, b: L, sel: false } : null;
}
$('#content').addEventListener('contextmenu', (e) => {
  const t = cur(); if (!t || !TEXT_KINDS.includes(t.kind)) return;   // 이미지·diff·히스토리·갤러리·실행·SQL 은 각자 처리
  const g = (range) => (gitable(t) ? [['-'], ['Git', null, '', gitMenu({ path: t.path, isDir: false, range })]] : []);
  const ta = taOf(e.target);
  if (ta) {
    e.preventDefault();
    const has = ta.selectionEnd > ta.selectionStart, r = ta.classList.contains('sb-ta') ? smartRange(ta.closest('.smart-doc'), e.target) : taRange(ta);
    showMenu(e.clientX, e.clientY, [
      ['잘라내기', () => editCmd(ta, 'cut'), has ? '' : 'disabled'],
      ['복사', () => editCmd(ta, 'copy'), has ? '' : 'disabled'],
      ['붙여넣기', () => editCmd(ta, 'paste')],
      ['전체 선택', () => editCmd(ta, 'selectAll')],
      ...g(r),
    ]);
    return;
  }
  if (e.target.closest('.bl-gut')) return;   // Blame 줄 정보는 따로
  const blv = e.target.closest('.blv'), smart = e.target.closest('.smart-doc'), pv = e.target.closest('#preview');
  if (!blv && !smart && !pv) return;
  e.preventDefault();
  const r = blv ? blameRange(blv, e) : smart ? smartRange(smart, e.target) : previewRange(pv, t, e.target);
  const sel = String(getSelection()), a = e.target.closest('a[href]');
  showMenu(e.clientX, e.clientY, [
    ...(sel ? [['복사', () => { if (!document.execCommand('copy')) copy(sel); }]] : []),
    ...(a ? [['링크 주소 복사', () => copy(a.href, '링크 복사됨')]] : []),
    ['경로 복사', () => copy(isMemo(t.path) || isExt(t.path) ? absOf(t.path) : t.path, '경로 복사됨')],
    ...(blv ? [['Blame 끄기', () => toggleBlame(t.path)]] : []),
    ...g(r),
  ]);
});

// ── 히스토리 탭 ──
const scopeDesc = (t) => (t.scope === 'repo' ? '저장소 전체' : t.scope === 'dir' ? (t.rel || '.') + '/' : t.scope === 'lines' ? `${t.rel}:${t.range.a}–${t.range.b}` : t.rel);
const histTitle = (t) => `${t.repo.name}: ${scopeDesc(t)} — Git 히스토리`;
const histLabel = (t) => '⏱ ' + (t.scope === 'repo' ? t.repo.name : t.scope === 'dir' ? (t.rel.split('/').pop() || t.repo.name) + '/' : t.rel.split('/').pop() + (t.scope === 'lines' ? `:${t.range.a}–${t.range.b}` : ''));
const histStatus = (t) => `${t.h.q ? `검색 결과 ${t.h.commits.length}개` : `커밋 ${t.h.commits.length}${t.h.more ? '+' : ''}개`} · ${scopeDesc(t)}${t.range && (t.range.ha !== t.range.a || t.range.hb !== t.range.b) ? ` (HEAD 기준 ${t.range.ha}–${t.range.hb}줄)` : ''}`;
async function openHistory(o) { // o: { path, scope: repo|file|dir|lines, a, b, focus }
  const src = tabOf(o.path), content = o.scope === 'lines' && src && TEXT_KINDS.includes(src.kind) ? src.content : undefined;
  setStatus('Git 히스토리 불러오는 중…');
  let r;
  try { r = await api('POST', 'git/log', { path: o.path }, { scope: o.scope, a: o.a, b: o.b, content, n: HIST_PAGE }); }
  catch (e) { setStatus(''); toast(e.message); return; }
  rememberWeb(r.repo);
  const key = `@hist/${r.repo.abs}|${r.scope}|${r.rel}` + (r.range ? `|${r.range.ha}-${r.range.hb}@${r.range.head.slice(0, 12)}` : '');
  let t = tabOf(key);
  if (!t) {
    t = { path: key, kind: 'history', content: '', orig: '', mtime: 0, mode: store.get('diffMode', 'unified'), src: o.path, scope: r.scope, repo: r.repo, rel: r.rel, range: r.range || null,
      h: { commits: r.commits, more: r.more, note: r.note || '', sel: null, q: '', filter: '', base: null, full: false, details: new Map() } };
    state.tabs.push(t);
  } else Object.assign(t.h, { commits: r.commits, more: r.more, q: '', base: null, details: new Map() });
  t.h.sel = o.focus || r.commits[0]?.h || null;
  flushAll(); state.active = key; persistTabs(); renderAll(); setStatus(histStatus(t));
  if (o.focus && !t.h.commits.some((c) => c.h === o.focus)) {   // blame 에서 고른 커밋이 첫 쪽에 없으면 몇 쪽 더 읽어 목록에서도 보이게
    for (let i = 0; i < 8 && t.h.more && !t.h.commits.some((c) => c.h === o.focus); i++) await histMore(t);
    histSelect(t, o.focus);
  }
}
async function histReload(t) {
  const H = t.h, src = tabOf(t.src);
  try {
    const r = await api('POST', 'git/log', { path: t.src }, { scope: t.scope, n: HIST_PAGE, ...(t.range ? { a: t.range.a, b: t.range.b, content: src && TEXT_KINDS.includes(src.kind) ? src.content : undefined } : {}) });
    t.repo = r.repo; rememberWeb(r.repo); if (r.range) t.range = r.range;
    Object.assign(H, { commits: r.commits, more: r.more, q: '', base: null, details: new Map() });
    for (const k of [...refsMemo.keys()]) if (k.startsWith(t.repo.abs + ':')) refsMemo.delete(k);
    if (!H.commits.some((c) => c.h === H.sel)) H.sel = H.commits[0]?.h || null;
    toast('다시 불러옴');
  } catch (e) { toast(e.message); }
  if (H.filterEl) H.filterEl.value = H.filter;
  drawHistList(t); drawHistDetail(t); if (state.active === t.path) { renderTabs(); renderToolbar(); validate(); }
}
async function histMore(t) {
  const H = t.h; if (H.loading || !H.more || H.q) return; H.loading = true; drawHistInfo(t);
  try {
    const r = await api('POST', 'git/log', { path: t.src }, { scope: t.scope, skip: H.commits.length, n: HIST_PAGE, ...(t.range ? { a: t.range.a, b: t.range.b, ha: t.range.ha, hb: t.range.hb, head: t.range.head } : {}) });
    const seen = new Set(H.commits.map((c) => c.h)); H.commits.push(...r.commits.filter((c) => !seen.has(c.h))); H.more = r.more;
  } catch (e) { toast(e.message); H.more = false; }
  H.loading = false; drawHistList(t); if (state.active === t.path) validate();
}
async function histSearch(t, q) { // 전체 기록에서 메시지·작성자·해시로 찾기
  const H = t.h; q = q.trim();
  if (!q) { if (H.q) { Object.assign(H, { commits: H.base.commits, more: H.base.more, q: '', base: null }); drawHistList(t); validate(); } return; }
  H.info.textContent = `"${q}" 찾는 중…`;
  try {
    const r = await api('POST', 'git/log', { path: t.src }, { scope: t.scope === 'lines' ? 'file' : t.scope, q });
    if (!H.q) H.base = { commits: H.commits, more: H.more };
    Object.assign(H, { commits: r.commits, more: false, q });
    if (r.commits[0] && !r.commits.some((c) => c.h === H.sel)) { H.sel = r.commits[0].h; drawHistDetail(t); }
  } catch (e) { toast(e.message); }
  drawHistList(t); validate();
}
function historyView(t) {
  const H = t.h; if (H.dom) return H.dom;
  const filter = el('input', { className: 'hv-filter', placeholder: '필터 · Enter: 전체 기록에서 메시지/작성자/해시 찾기', value: H.filter });
  const info = el('div', { className: 'hv-info' }), list = el('div', { className: 'hv-items', tabIndex: 0 });
  const left = el('div', { className: 'hv-list' }, filter, info, list), detail = el('div', { className: 'hv-detail' });
  const split = el('div', { className: 'hv-split', title: '끌어서 높이 조절' });
  left.style.height = store.get('histH', 260) + 'px';
  Object.assign(H, { dom: el('div', { className: 'hv' }, detail, split, left),   // 편집기 분할처럼: 위 = 바뀐 내용, 아래 = 커밋 목록
                    list, detail, info, filterEl: filter });
  filter.oninput = () => { H.filter = filter.value; if (H.q) histSearch(t, ''); else drawHistList(t); };
  filter.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;   // 한글 조합을 끝내는 Enter/화살표는 건너뛴다
    if (e.key === 'Enter') { e.preventDefault(); histSearch(t, filter.value); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (filter.value || H.q) { filter.value = H.filter = ''; histSearch(t, ''); drawHistList(t); } else list.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list.focus(); }
  };
  list.onkeydown = (e) => {
    const k = e.key, d = k === 'ArrowDown' || k === 'j' ? 1 : k === 'ArrowUp' || k === 'k' ? -1 : k === 'PageDown' ? 10 : k === 'PageUp' ? -10 : 0; if (!d) return;
    e.preventDefault(); e.stopPropagation();
    const i = H.vis.findIndex((c) => c.h === H.sel), j = Math.max(0, Math.min(H.vis.length - 1, i < 0 ? 0 : i + d));
    if (H.vis[j]) histSelect(t, H.vis[j].h);
  };
  list.onscroll = () => { H.scroll = list.scrollTop; if (list.scrollTop + list.clientHeight > list.scrollHeight - 200 && H.more && !H.q && !H.filter.trim()) histMore(t); };
  detail.onscroll = () => { H.dscroll = detail.scrollTop; };
  split.onpointerdown = (e) => {
    e.preventDefault(); split.setPointerCapture(e.pointerId); const y0 = e.clientY, h0 = left.offsetHeight;
    split.onpointermove = (m) => { left.style.height = Math.max(110, Math.min(H.dom.clientHeight - 140, h0 - (m.clientY - y0))) + 'px'; };   // 목록이 아래에 있어 위로 끌면 커진다
    split.onpointerup = () => { split.onpointermove = split.onpointerup = null; store.set('histH', left.offsetHeight); };
  };
  drawHistList(t); drawHistDetail(t);
  return H.dom;
}
function histRestoreScroll(t) { const H = t.h; requestAnimationFrame(() => { if (H.list) H.list.scrollTop = H.scroll || 0; if (H.detail) H.detail.scrollTop = H.dscroll || 0; }); }
function drawHistInfo(t) {
  const H = t.h; if (!H.info) return; const f = !H.q && H.filter.trim();
  H.info.textContent = H.q ? `"${H.q}" 검색 결과 ${H.commits.length}개${H.commits.length >= 300 ? '+' : ''}  ·  Esc: 해제`
    : `${f ? `${H.vis.length} / ` : ''}커밋 ${H.commits.length}${H.more ? '+' : ''}개${H.loading ? ' · 불러오는 중…' : ''}${t.scope === 'file' ? ' · 이름 변경 포함' : ''}`;
}
function refChips(refs) { // %D 장식 → 칩 (HEAD, 브랜치, 태그)
  const out = [];
  for (let r of (refs || '').split(', ').filter(Boolean)) {
    if (/\/HEAD$/.test(r)) continue;
    if (r === 'HEAD' || r.startsWith('HEAD -> ')) { out.push(el('span', { className: 'ref head', textContent: 'HEAD' })); if (r === 'HEAD') continue; r = r.slice(8); }
    const tag = r.startsWith('tag: '); if (tag) r = r.slice(5);
    out.push(el('span', { className: 'ref ' + (tag ? 'tag' : 'br'), textContent: (tag ? '🏷 ' : '') + r }));
  }
  return out;
}
function drawHistList(t) {
  const H = t.h, list = H.list; if (!list) return;
  const f = !H.q && H.filter.trim().toLowerCase(), st = list.scrollTop;
  H.vis = f ? H.commits.filter((c) => `${c.subj}\n${c.an}\n${c.ae}\n${c.h}\n${c.refs}\n${c.path || ''}`.toLowerCase().includes(f)) : H.commits;
  const rows = H.vis.map((c) => {
    const meta = el('div', { className: 'hv-meta' }, el('span', { className: 'hv-sha', textContent: c.s || c.h.slice(0, 7) }), el('span', { className: 'hv-an', textContent: c.an }), el('span', { textContent: ago(c.at) }), ...refChips(c.refs));
    if (t.scope === 'file' && c.path && c.path !== t.rel) meta.append(el('span', { className: 'hv-ren', textContent: (c.st === 'R' ? '↳ ' : '') + c.path, title: '이 커밋에서의 경로 (이름 변경 전)' }));
    const row = el('div', { className: 'hv-row' + (c.h === H.sel ? ' on' : '') + (c.p.length > 1 ? ' merge' : ''), title: `${c.subj}\n${c.an} · ${fmtDate(c.at)}` }, el('div', { className: 'hv-subj', textContent: c.subj || '(메시지 없음)' }), meta);
    row.dataset.h = c.h;
    row.onclick = () => { histSelect(t, c.h); list.focus({ preventScroll: true }); };
    row.oncontextmenu = (e) => { e.preventDefault(); histSelect(t, c.h); showMenu(e.clientX, e.clientY, commitMenu(t, c)); };
    return row;
  });
  if (!H.vis.length) rows.push(el('div', { className: 'hv-empty', textContent: H.commits.length ? '일치하는 커밋이 없습니다 — Enter 로 전체 기록에서 찾기' : H.q ? '찾은 커밋이 없습니다' : H.note || '커밋이 없습니다' }));
  if (H.more && !H.q) rows.push(Object.assign(el('button', { className: 'hv-more', textContent: H.loading ? '불러오는 중…' : '더 불러오기' }), { onclick: () => histMore(t) }));
  list.replaceChildren(...rows); list.scrollTop = st;
  drawHistInfo(t);
}
// 히스토리 탭 안의 '뒤로': 커밋 전체 diff 로 넓혔거나 부모/병합 커밋으로 건너뛴 것을 되돌린다
function histPush(t) { const H = t.h; H.back = [...(H.back || []), { sel: H.sel, full: H.full }].slice(-50); }
function histBack(t) {
  const H = t.h, s = H.back?.pop(); if (!s) return false;
  H.full = s.full; H.dscroll = 0; histSelect(t, s.sel); return true;
}
function histSelect(t, sha) {
  const H = t.h; if (!sha) return;
  H.sel = sha;
  H.list?.querySelectorAll('.hv-row.on').forEach((r) => r.classList.remove('on'));
  const row = H.list?.querySelector(`.hv-row[data-h="${sha}"]`); if (row) { row.classList.add('on'); row.scrollIntoView({ block: 'nearest' }); }
  drawHistDetail(t);
}
function commitMenu(t, c) {
  const w = t.repo.web, r = refsMemo.get(t.repo.abs + ':' + c.h), n = webName(w), pth = c.path || t.rel;
  return [
    ['커밋 해시 복사', () => copy(c.h, '커밋 해시 복사됨')],
    ['짧은 해시 복사', () => copy(c.s || c.h.slice(0, 7), '복사됨')],
    ['메시지 복사', () => copy(c.subj, '메시지 복사됨')],
    ...(w ? [['-'], [`${n}에서 커밋 열기`, () => window.open(webUrl(w, 'commit', { sha: c.h }), '_blank')],
      ...(r?.pr?.length ? [[`${n}에서 PR #${r.pr[0].n} 열기`, () => window.open(r.pr[0].url || webUrl(w, 'pr', { n: r.pr[0].n }), '_blank')]] : []),
      ...(t.scope !== 'repo' && pth ? [[`이 시점의 ${t.scope === 'dir' ? '폴더' : '파일'} ${n}에서 보기`, () => window.open(webUrl(w, t.scope === 'dir' ? 'tree' : 'blob', { ref: c.h, path: pth }), '_blank')]] : [])] : []),
  ];
}
function repoFileOpen(t, file, line) { // repo 기준 경로 → 워크스페이스에서 열기 (밖이면 외부 파일로)
  const abs = t.repo.abs + '/' + file;
  openFile(abs.startsWith(state.root + '/') ? abs.slice(state.root.length + 1) : '@ext' + abs, undefined, line ? { line } : undefined);
}
async function drawHistDetail(t) {
  const H = t.h, box = H.detail, sha = H.sel; if (!box) return;
  if (!sha) { box.replaceChildren(el('div', { className: 'dv-msg', textContent: H.commits.length ? '왼쪽에서 커밋을 고르세요' : '' })); return; }
  const c = H.commits.find((x) => x.h === sha) || (H.base?.commits || []).find((x) => x.h === sha) || { h: sha, p: [] }, full = H.full, key = sha + (full ? ':full' : '');
  let d = H.details.get(key);
  if (!d) {
    box.replaceChildren(el('div', { className: 'dv-msg', textContent: '불러오는 중…' }));
    const body = { sha };
    if (!full) {
      if (t.scope === 'file') { body.only = c.path || t.rel; if (c.from) body.old = c.from; }
      else if (t.scope === 'dir' && t.rel) body.only = t.rel;
      else if (t.scope === 'lines') { if (c.patch != null) body.nodiff = true; else body.only = t.rel; }
    }
    try { d = await api('POST', 'git/show', { path: t.src }, body); } catch (e) { d = { err: e.message }; }
    H.details.set(key, d);
    if (H.sel !== sha || H.full !== full || !state.tabs.includes(t)) return;   // 그 사이에 다른 커밋을 골랐다
  }
  renderHistDetail(t, c, d);
}
function parseDiffFiles(text) { // 여러 파일의 diff → 파일별 { path, from, hunks, add, del, bin }
  const out = [];
  for (const chunk of (text || '').split(/^(?=diff --git )/m)) {
    if (!chunk.startsWith('diff --git ')) continue;
    const hd = /^diff --git a\/(.*) b\/(.*)$/m.exec(chunk), from = /^rename from (.*)$/m.exec(chunk)?.[1], to = /^rename to (.*)$/m.exec(chunk)?.[1];
    const plus = /^\+\+\+ b\/(.*)$/m.exec(chunk)?.[1], minus = /^--- a\/(.*)$/m.exec(chunk)?.[1];
    out.push({ path: to || plus || hd?.[2] || minus || '?', from: from || null, isNew: /^new file mode/m.test(chunk), isDel: /^deleted file mode/m.test(chunk), ...parseDiff(chunk) });
  }
  return out;
}
const ST_LABEL = { A: '추가', M: '수정', D: '삭제', R: '이름 변경', C: '복사', T: '형식 변경' };
function renderHistDetail(t, c, d) {
  const H = t.h, box = H.detail, w = t.repo.web, n = webName(w);
  if (d.err) { box.replaceChildren(el('div', { className: 'dv-msg err', textContent: d.err })); return; }
  const m = d.commit, pth = c.path || t.rel;
  const head = el('div', { className: 'hv-head' }, el('div', { className: 'hv-title', textContent: m.subj || '(메시지 없음)' }));
  if (m.body) head.append(el('div', { className: 'hv-body', textContent: m.body }));
  const meta = el('div', { className: 'hv-m' },
    chipBtn(m.h.slice(0, 10), '눌러서 전체 해시 복사\n' + m.h, () => copy(m.h, '커밋 해시 복사됨'), 'sha'),
    el('span', { className: 'hv-an', textContent: m.an, title: m.ae }),
    el('span', { textContent: `${fmtDate(m.at)} · ${ago(m.at)}` }),
    ...(m.cn && m.cn !== m.an ? [el('span', { className: 'dim', textContent: `커밋한 사람 ${m.cn}` })] : []));
  if (m.p.length) meta.append(el('span', { className: 'dim', textContent: m.p.length > 1 ? '병합 · 부모' : '부모' }), ...m.p.map((x) => chipBtn(x.slice(0, 7), '이 커밋 보기 (뒤로: 돌아오기)', () => { histPush(t); histSelect(t, x); }, 'sha')));
  const open = store.get('histMeta', false), partialScope = t.scope !== 'repo';
  meta.append(chipBtn(open ? '상세 ▾' : '상세 ▸', 'PR · 브랜치 · 커밋 메시지 본문 · 바뀐 파일 목록', () => { store.set('histMeta', !open); drawHistDetail(t); }));
  if (partialScope) meta.append(chipBtn(H.full ? '← ' + (t.scope === 'lines' ? '선택한 줄만' : t.scope === 'dir' ? '이 폴더만' : '이 파일만') : '커밋 전체 diff', H.full ? '뒤로 (⌘[ · 스와이프)' : '이 커밋에서 바뀐 모든 파일', () => {
    if (H.full) { if (!histBack(t)) { H.full = false; H.dscroll = 0; drawHistDetail(t); } } else { histPush(t); H.full = true; H.dscroll = 0; drawHistDetail(t); }
  }));
  head.append(meta);
  box.classList.toggle('compact', !open);
  // 이 커밋 범위(-L)에서 이 시점의 줄 위치
  let la = 0, lb = 0;
  if (t.scope === 'lines' && c.patch) { const hk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/m.exec(c.patch); if (hk) { la = +hk[1]; lb = la + Math.max(1, hk[2] == null ? 1 : +hk[2]) - 1; } }
  const links = el('div', { className: 'hv-links' });
  if (w) {
    links.append(aLink(`↗ ${n}에서 커밋 보기`, webUrl(w, 'commit', { sha: m.h })));
    if (t.scope !== 'repo' && pth && !(c.st === 'D')) links.append(aLink(t.scope === 'dir' ? '↗ 이 시점의 폴더' : la ? `↗ 이 시점의 ${la}–${lb}줄` : '↗ 이 시점의 파일', webUrl(w, t.scope === 'dir' ? 'tree' : 'blob', { ref: m.h, path: pth, a: la, b: lb })));
  }
  links.append(chipBtn('메시지 복사', '', () => copy(m.subj + (m.body ? '\n\n' + m.body : ''), '메시지 복사됨')));
  head.append(links);
  const refBox = el('div', { className: 'hv-refs' }, el('div', { className: 'hv-ref-row' }, el('span', { className: 'k', textContent: 'PR' }), el('span', { className: 'dim', textContent: 'PR · 브랜치 찾는 중…' })));
  head.append(refBox);
  // 바뀐 파일
  const parts = [head], partial = !H.full && t.scope !== 'repo';
  const fileRows = d.files.map((f) => {
    const row = el('div', { className: 'hv-f' + (f.path === pth && t.scope !== 'repo' ? ' cur' : ''), title: (ST_LABEL[f.st] || f.st) + (f.from ? `: ${f.from} → ${f.path}` : '') },
      el('span', { className: 'hv-st hs-' + f.st, textContent: f.st }), el('span', { className: 'p', textContent: f.from ? `${f.from} → ${f.path}` : f.path }),
      el('span', { className: 'n', textContent: f.add == null ? 'bin' : `+${f.add} −${f.del}` }));
    row.onclick = () => { const s = box.querySelector(`.hv-fd[data-p="${CSS.escape(f.path)}"]`); if (s) s.scrollIntoView({ block: 'start' }); else { histPush(t); H.full = true; H.jump = f.path; drawHistDetail(t); } };
    return row;
  });
  if (fileRows.length) {
    const fl = el('div', { className: 'hv-files' }, el('div', { className: 'hv-sec' }, el('span', { textContent: `바뀐 파일 ${d.nfiles}개` })));
    if (!open && partialScope && !H.full) fl.hidden = true;   // 접힌 상태: 파일 하나의 diff 만 바로 보이게
    const LIM = 15; fl.append(...fileRows.slice(0, LIM));
    if (fileRows.length > LIM) fl.append(chipBtn(`나머지 ${fileRows.length - LIM}개 보기`, '', (e) => { e.target.replaceWith(...fileRows.slice(LIM)); }));
    parts.push(fl);
  }
  // diff
  const text = t.scope === 'lines' && !H.full && c.patch != null ? c.patch : d.diff || '';
  const files = parseDiffFiles(text), dv = el('div', { className: 'hv-diffs' });
  if (!files.length) dv.append(el('div', { className: 'dv-msg', textContent: partial ? '이 범위에는 바뀐 내용이 없습니다 (병합 커밋일 수 있습니다)' : '바뀐 내용이 없습니다' }));
  for (const f of files) {
    const hdr = el('div', { className: 'hv-fh' }, el('span', { className: 'p', textContent: f.from ? `${f.from} → ${f.path}` : f.path }), el('span', { className: 'n', textContent: f.bin ? '바이너리' : `+${f.add} −${f.del}` }));
    if (!f.isDel) hdr.append(chipBtn('파일 열기', '지금 버전을 편집기로 열기', () => repoFileOpen(t, f.path, f.hunks[0]?.rows.find((r) => r.n)?.n)));
    if (w && !f.isDel) hdr.append(aLink('↗ 이 시점', webUrl(w, 'blob', { ref: m.h, path: f.path }), 'small'));
    const sec = el('div', { className: 'hv-fd' }, hdr);
    sec.dataset.p = f.path;
    sec.append(f.hunks.length ? diffTable(f, t.mode) : el('div', { className: 'dv-msg', textContent: f.bin ? '바이너리 파일' : f.isNew ? '빈 파일 추가' : f.isDel ? '파일 삭제' : f.from ? '내용 변경 없이 이름만 바뀜' : '내용 변경 없음 (모드 변경 등)' }));
    dv.append(sec);
  }
  if (d.truncated && (H.full || t.scope === 'repo' || t.scope === 'dir')) dv.append(el('div', { className: 'dv-msg', textContent: '변경이 너무 커서 일부만 표시합니다 — 전체는 원격 웹이나 git show 로 보세요' }));
  parts.push(dv);
  box.replaceChildren(...parts); loadRefs(t, m.h, refBox);   // 화면에 붙인 뒤에 (이미 받아 둔 정보면 바로 채운다)
  if (H.jump) { const s = box.querySelector(`.hv-fd[data-p="${CSS.escape(H.jump)}"]`); H.jump = null; if (s) requestAnimationFrame(() => s.scrollIntoView({ block: 'start' })); }
  else box.scrollTop = 0;
}
const refsMemo = new Map();   // repo:sha → PR/브랜치/태그
async function loadRefs(t, sha, box) {
  const key = t.repo.abs + ':' + sha; let r = refsMemo.get(key);
  if (!r) {
    try { r = await api('GET', 'git/refs', { path: t.src, sha }); refsMemo.set(key, r); }
    catch (e) { box.replaceChildren(el('div', { className: 'hv-ref-row' }, el('span', { className: 'dim', textContent: 'PR/브랜치 정보를 읽지 못했습니다: ' + e.message }))); return; }
  }
  if (!box.isConnected || t.h.sel !== sha) return;   // 그 사이에 다른 커밋을 골랐다
  const w = r.web || t.repo.web, rows = [], row = (k, ...kids) => el('div', { className: 'hv-ref-row' }, el('span', { className: 'k', textContent: k }), ...kids);
  const brChip = (name, remote, extra = '') => (remote && w ? aLink('⎇ ' + name, webUrl(w, 'branch', { name }), 'br ' + extra) : el('span', { className: 'hv-a br local ' + extra, textContent: '⎇ ' + name, title: name.includes('/') ? '다른 원격의 브랜치' : '로컬 브랜치 (원격에 없음)' }));
  if (r.pr.length) {
    for (const p of r.pr.slice(0, 3)) {
      const kids = [aLink(`#${p.n}${p.title ? ' ' + p.title : ''}`, p.url || webUrl(w, 'pr', { n: p.n }), 'pr')];
      if (p.state) kids.push(el('span', { className: 'pr-st ' + p.state, textContent: { merged: '병합됨', open: '열림', closed: '닫힘', draft: '초안' }[p.state] || p.state }));
      if (p.head) kids.push(brChip(p.head, true), ...(p.base ? [el('span', { className: 'dim', textContent: '→' }), brChip(p.base, true)] : []));
      if (p.by) kids.push(el('span', { className: 'dim', textContent: '@' + p.by }));
      if (p.guess) kids.push(el('span', { className: 'dim', textContent: '(커밋 메시지로 추정)', title: 'gh CLI 로 GitHub 에 물어보지 못해서 병합/squash 커밋 메시지에서 찾았습니다' }));
      rows.push(row('PR', ...kids));
    }
  } else rows.push(row('PR', el('span', { className: 'dim', textContent: r.prSource === 'gh' ? '연결된 PR 없음' : r.ghFailed ? 'PR 을 찾지 못했습니다 (gh 조회 실패 — 아직 push 하지 않은 커밋일 수 있습니다)' : w?.kind === 'github' ? 'PR 을 찾지 못했습니다 (gh CLI 를 설치하고 로그인하면 정확히 찾습니다)' : 'PR 을 찾지 못했습니다' })));
  if (r.merge) rows.push(row('병합', chipBtn(r.merge.h.slice(0, 7), '이 병합 커밋 보기 (뒤로: 돌아오기)', () => { histPush(t); histSelect(t, r.merge.h); }, 'sha'), el('span', { className: 'dim ell', textContent: r.merge.subj })));
  const brs = r.branches.map((b) => brChip(b.name, b.remote));
  rows.push(row('브랜치', ...(brs.length ? brs.slice(0, 8) : [el('span', { className: 'dim', textContent: '이 커밋을 포함한 브랜치가 없습니다' })]),
    ...(r.nbranches > 8 ? [chipBtn(`외 ${r.nbranches - 8}개`, r.branches.slice(8).map((b) => b.name).join('\n'), (e) => e.target.replaceWith(...brs.slice(8)))] : [])));
  if (r.tags.length) rows.push(row('태그', ...r.tags.map((x) => (w ? aLink('🏷 ' + x, webUrl(w, 'tag', { name: x }), 'tag') : el('span', { className: 'hv-a tag', textContent: '🏷 ' + x }))), el('span', { className: 'dim', textContent: '처음 포함된 태그부터' })));
  box.replaceChildren(...rows);
}
function histToolbar(t, bar) {
  const w = t.repo.web, ref = t.repo.branch && t.repo.branch !== 'HEAD' ? t.repo.branch : t.repo.head;
  const seg = el('span', { className: 'seg' }, ...MODES.diff.map(([m, label]) => btn(label, '', () => { t.mode = m; store.set('diffMode', m); renderToolbar(); drawHistDetail(t); }, t.mode === m ? 'on' : '')));
  const items = [el('span', { className: 'path' }), seg, diffWrapBtn(() => drawHistDetail(t)), el('span', { className: 'sep' })];
  if (t.scope === 'file' || t.scope === 'lines') items.push(btn('파일 열기', '이 파일을 편집기로 열기', () => openFile(t.src, isHtml(t.src) ? 'edit' : undefined, t.range ? { line: t.range.a } : undefined)));
  if (w && ref) items.push(btn(`↗ ${webName(w)}`, `${webName(w)}의 커밋 기록 페이지 열기`, () => window.open(webUrl(w, 'history', { ref, path: t.scope === 'repo' ? '' : t.rel }), '_blank')));
  items.push(btn('↻', '다시 불러오기', () => histReload(t)));
  bar.replaceChildren(...items);
}

// ── Blame: 줄마다 마지막으로 바꾼 커밋 (읽기 전용 화면, 편집 중인 내용 그대로 계산) ──
function toggleBlame(p) {
  const go = () => {
    const t = tabOf(p); if (!t || !TEXT_KINDS.includes(t.kind)) return;
    if (t.blame) { t.blame = null; renderToolbar(); renderContent(); return; }
    const ta = edTa();
    t.blame = { data: null, src: null, err: '', line: ta ? ta.value.slice(0, ta.selectionStart).split('\n').length : 1 };
    renderToolbar(); renderContent();
  };
  if (state.active !== p) openFile(p).then(go); else go();
}
async function loadBlame(t) {
  const B = t.blame; if (!B || B.loading) return;
  B.loading = true; const src = t.content;
  try { const r = await api('POST', 'git/blame', { path: t.path }, { content: src }); Object.assign(B, { data: r, err: '' }); rememberWeb(r.repo); }
  catch (e) { Object.assign(B, { data: null, err: e.message }); }
  Object.assign(B, { src, at: Date.now(), loading: false });
  if (state.active === t.path && t.blame === B) renderContent();
}
function blameLineAt(pre, y) { const r = pre.getBoundingClientRect(), lh = parseFloat(getComputedStyle(pre).lineHeight) || 20; const L = Math.floor((y - r.top) / lh) + 1; return L >= 1 ? L : null; }
function blameView(t) {
  const B = t.blame, box = el('div', { className: 'blv', tabIndex: 0 });
  box.onkeydown = (e) => { if (e.key === 'Escape' && !fb.open) { e.preventDefault(); toggleBlame(t.path); } };
  if (!B.loading && (B.src !== t.content || Date.now() - (B.at || 0) > 60000)) loadBlame(t);
  if (!B.data) { box.append(el('div', { className: 'dv-msg' + (B.err ? ' err' : ''), textContent: B.err ? 'Blame: ' + B.err : 'Blame 계산 중…' })); return box; }
  const { commits, lines } = B.data, n = lines.length, src = B.src.replace(/\r\n/g, '\n').split('\n').slice(0, n);
  const ats = commits.filter((c) => !c.wip).map((c) => c.at), lo = Math.min(...ats), hi = Math.max(...ats);
  const gut = el('div', { className: 'bl-gut' }), bands = el('div', { className: 'bl-bands' });
  for (let i = 0, g = 0; i < n; i++) {
    const ci = lines[i], c = commits[ci], start = i === 0 || lines[i - 1] !== ci;
    if (start) { g++; let j = i; while (j + 1 < n && lines[j + 1] === ci) j++; const band = el('div', { className: 'bl-band' + (g % 2 ? '' : ' alt') }); band.style.cssText = `top:calc(var(--blh) * ${i});height:calc(var(--blh) * ${j - i + 1})`; bands.append(band); }
    const row = el('div', { className: 'bl-row' + (start ? ' gs' : '') + (g % 2 ? '' : ' alt') + (c.wip ? ' wip' : '') });
    row.dataset.c = ci; row.style.setProperty('--age', c.wip ? 1 : hi > lo ? ((c.at - lo) / (hi - lo)).toFixed(2) : 1);
    if (start) row.append(el('span', { className: 'bl-sha', textContent: c.wip ? '•••••••' : c.h.slice(0, 7) }), el('span', { className: 'bl-an', textContent: c.wip ? '커밋 안 됨' : c.an }), el('span', { className: 'bl-ago', textContent: c.wip ? '' : ago(c.at) }), el('span', { className: 'bl-subj', textContent: c.wip ? '' : c.subj }));
    else row.append(el('span', { className: 'bl-fill' }));
    row.append(el('span', { className: 'bl-ln', textContent: i + 1 }));
    gut.append(row);
  }
  let hl = -1;
  gut.onmouseover = (e) => {
    const r = e.target.closest('.bl-row'); if (!r) return; const ci = +r.dataset.c, c = commits[ci];
    if (!r.title) r.title = c.wip ? '아직 커밋하지 않은 줄' : `${c.h}\n${c.an} · ${fmtDate(c.at)} (${ago(c.at)})\n\n${c.subj}\n\n클릭: 이 커밋을 히스토리에서 보기`;
    if (ci === hl) return; gut.querySelectorAll('.bl-row.hl').forEach((x) => x.classList.remove('hl')); hl = ci; gut.querySelectorAll(`.bl-row[data-c="${ci}"]`).forEach((x) => x.classList.add('hl'));
  };
  gut.onmouseleave = () => { hl = -1; gut.querySelectorAll('.bl-row.hl').forEach((x) => x.classList.remove('hl')); };
  gut.onclick = (e) => { const r = e.target.closest('.bl-row'); if (!r) return; const c = commits[+r.dataset.c]; if (c.wip) return toast('아직 커밋하지 않은 줄입니다'); openHistory({ path: t.path, scope: 'file', focus: c.h }); };
  gut.oncontextmenu = (e) => {
    const r = e.target.closest('.bl-row'); if (!r) return; e.preventDefault(); e.stopPropagation();
    const c = commits[+r.dataset.c], L = +r.querySelector('.bl-ln').textContent, w = B.data.repo?.web;
    showMenu(e.clientX, e.clientY, [
      ...(c.wip ? [] : [['이 커밋을 히스토리에서 보기', () => openHistory({ path: t.path, scope: 'file', focus: c.h })], ['커밋 해시 복사', () => copy(c.h, '커밋 해시 복사됨')],
        ...(w ? [[`${webName(w)}에서 커밋 열기`, () => window.open(webUrl(w, 'commit', { sha: c.h }), '_blank')]] : [])]),
      [`이 줄 히스토리 (${L}줄)`, () => openHistory({ path: t.path, scope: 'lines', a: L, b: L })],
      ['-'], ['Blame 끄기', () => toggleBlame(t.path)],
    ]);
  };
  const lang = langOf(t.path), body = src.join('\n'), code = el('pre', { className: 'bl-code' });
  if (lang && body.length < 300000) code.innerHTML = highlight(lang, body) + '\n'; else code.textContent = body + '\n';
  code.ondblclick = (e) => { const L = blameLineAt(code, e.clientY); t.blame = null; openFile(t.path, undefined, L ? { line: L } : undefined); };
  code.title = '더블클릭: 이 줄로 편집기 열기';
  box.append(el('div', { className: 'bl-wrap' }, gut, el('div', { className: 'bl-cw' }, bands, code)));
  box.onscroll = () => { B.st = box.scrollTop; };
  requestAnimationFrame(() => {
    if (B.st != null) box.scrollTop = B.st;
    else { const lh = parseFloat(getComputedStyle(code).lineHeight) || 20; box.scrollTop = Math.max(0, (B.line - 1) * lh - box.clientHeight / 3); B.st = box.scrollTop; }
    if (!document.activeElement?.closest('input, textarea, #fbar')) box.focus({ preventScroll: true });
  });
  return box;
}


// ───────── Run: ~/.shooting-star/run 에 등록된 스크립트 (CLI `ss run`, Claude 와 공유) ─────────
const runUi = { scripts: [], history: [], dir: '', running: new Set(), secrets: new Set() };
// ───────── 실행 출력: 작은 터미널 렌더러 (ANSI 색/스타일, \r 덮어쓰기, 줄 지우기, 커서 위/아래) ─────────
const TERM_16 = ['#1e1f22', '#f14c4c', '#23d18b', '#e5c07b', '#3b8eea', '#d670d6', '#29b8db', '#cccccc',
  '#666666', '#ff6e6e', '#5af78e', '#f4f99d', '#6cb6ff', '#ff92df', '#9aedfe', '#ffffff'];
function term256(n) {
  if (n < 16) return TERM_16[n];
  if (n >= 232) { const v = 8 + (n - 232) * 10; return `rgb(${v},${v},${v})`; }
  n -= 16; const c = (v) => (v ? 55 + v * 40 : 0);
  return `rgb(${c(Math.floor(n / 36))},${c(Math.floor(n / 6) % 6)},${c(n % 6)})`;
}
const TERM_MAX_LINES = 5000;
// 실행 출력 칸에 들어가는 글자 수 → 서버가 가상 터미널(pty) 크기로 쓴다 (진행 막대 폭 등)
function termSize(pre) {
  const probe = document.createElement('span'); probe.textContent = 'M'.repeat(50); probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
  pre.append(probe); const cw = probe.getBoundingClientRect().width / 50; probe.remove();
  const cs = getComputedStyle(pre), ch = parseFloat(cs.lineHeight), w = pre.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), h = pre.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  if (!(cw > 0) || !(w > 0)) return {};
  return { cols: Math.max(20, Math.floor(w / cw) - 1), rows: Math.max(5, Math.floor(h / (ch || 16))) };
}
class Term {
  constructor(pre) { this.pre = pre; this.reset(); }
  reset() { this.lines = [[]]; this.nodes = []; this.y = 0; this.x = 0; this.st = {}; this.sk = ''; this.pend = ''; this.dirty = new Set(); this.pre.replaceChildren(); }
  setStyle(st) { this.st = st; this.sk = JSON.stringify(st); }
  sgr(ps) {
    const st = { ...this.st }; const a = ps.length ? ps : [0];
    for (let i = 0; i < a.length; i++) {
      const p = a[i];
      if (p === 0) { for (const k in st) delete st[k]; }
      else if (p === 1) st.b = 1; else if (p === 2) st.d = 1; else if (p === 3) st.i = 1; else if (p === 4) st.u = 1; else if (p === 7) st.r = 1; else if (p === 9) st.s = 1;
      else if (p === 22) { delete st.b; delete st.d; } else if (p === 23) delete st.i; else if (p === 24) delete st.u; else if (p === 27) delete st.r; else if (p === 29) delete st.s;
      else if (p >= 30 && p <= 37) st.fg = TERM_16[p - 30]; else if (p >= 90 && p <= 97) st.fg = TERM_16[p - 82];
      else if (p >= 40 && p <= 47) st.bg = TERM_16[p - 40]; else if (p >= 100 && p <= 107) st.bg = TERM_16[p - 92];
      else if (p === 39) delete st.fg; else if (p === 49) delete st.bg;
      else if (p === 38 || p === 48) {
        const k = p === 38 ? 'fg' : 'bg';
        if (a[i + 1] === 5 && a[i + 2] !== undefined) { st[k] = term256(a[i + 2]); i += 2; }
        else if (a[i + 1] === 2 && a[i + 4] !== undefined) { st[k] = `rgb(${a[i + 2]},${a[i + 3]},${a[i + 4]})`; i += 4; }
      }
    }
    this.setStyle(st);
  }
  line(y) { while (this.lines.length <= y) this.lines.push([]); return this.lines[y]; }
  put(ch) { const L = this.line(this.y); while (L.length < this.x) L.push([' ', '']); L[this.x++] = [ch, this.sk]; this.dirty.add(this.y); }
  csi(params, fin) {
    const ps = params.replace(/^\?/, '').split(';').map((v) => (v === '' ? NaN : Number(v))), n = Number.isNaN(ps[0]) ? 1 : Math.max(1, ps[0]);
    const L = () => this.line(this.y);
    switch (fin) {
      case 'm': if (!params.startsWith('?')) this.sgr(params === '' ? [] : ps.map((v) => (Number.isNaN(v) ? 0 : v))); break;
      case 'K': { const m = Number.isNaN(ps[0]) ? 0 : ps[0], l = L(); if (m === 0) l.length = Math.min(l.length, this.x); else if (m === 1) for (let i = 0; i <= this.x && i < l.length; i++) l[i] = [' ', '']; else l.length = 0; this.dirty.add(this.y); break; }
      case 'A': this.y = Math.max(0, this.y - n); break;
      case 'B': this.y += n; this.line(this.y); break;
      case 'C': this.x += n; break;
      case 'D': this.x = Math.max(0, this.x - n); break;
      case 'G': this.x = n - 1; break;
      case 'E': this.y += n; this.x = 0; this.line(this.y); break;
      case 'F': this.y = Math.max(0, this.y - n); this.x = 0; break;
      case 'J': if (ps[0] === 2 || ps[0] === 3) { const st = this.st; this.reset(); this.setStyle(st); } break;   // clear (화면 지우기)
      default: break;   // 위치 지정(H) 등 화면 단위 제어는 무시 (로그 용도)
    }
  }
  write(s) {
    s = this.pend + s; this.pend = '';
    const re = /\x1b(?:\[([0-9;?]*)[ -\/]*([@-~])|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()][0-9A-Za-z]|[@-Z\\-_])/y;
    for (let i = 0; i < s.length;) {
      const c = s[i];
      if (c === '\x1b') {
        re.lastIndex = i; const m = re.exec(s);
        if (!m) { if (s.length - i < 64 && !/[\x07\n]/.test(s.slice(i))) { this.pend = s.slice(i); break; } i++; continue; }   // 다음 조각에서 이어지는 escape
        if (m[2]) this.csi(m[1], m[2]);
        i = re.lastIndex; continue;
      }
      if (c === '\n') { this.y++; this.x = 0; this.line(this.y); this.dirty.add(this.y); }
      else if (c === '\r') this.x = 0;
      else if (c === '\b') this.x = Math.max(0, this.x - 1);
      else if (c === '\t') { const to = (Math.floor(this.x / 8) + 1) * 8; while (this.x < to) this.put(' '); }
      else if (c >= ' ' || c > '\x7f') this.put(c);
      i++;
    }
    if (this.lines.length > TERM_MAX_LINES) {   // 오래된 줄은 버린다
      const cut = this.lines.length - TERM_MAX_LINES;
      this.lines.splice(0, cut); for (const nd of this.nodes.splice(0, cut)) nd?.remove();
      this.y = Math.max(0, this.y - cut); this.dirty = new Set([...this.dirty].map((y) => y - cut).filter((y) => y >= 0));
    }
    this.render();
  }
  render() {
    for (const y of [...this.dirty].sort((a, b) => a - b)) {
      let nd = this.nodes[y];
      if (!nd) { for (let k = this.nodes.length; k <= y; k++) { const d = document.createElement('div'); d.className = 'tl'; this.pre.append(d); this.nodes[k] = d; this.paint(d, this.lines[k] || []); } continue; }
      this.paint(nd, this.lines[y] || []);
    }
    this.dirty.clear();
  }
  paint(d, L) {
    const kids = []; let txt = '', key = null;
    const flush = () => {
      if (!txt) return;
      if (!key) { kids.push(txt); txt = ''; return; }
      const st = JSON.parse(key), sp = document.createElement('span');
      let fg = st.fg, bg = st.bg; if (st.r) { [fg, bg] = [bg || 'var(--term-bg)', fg || 'var(--term-fg)']; }
      if (fg) sp.style.color = fg; if (bg) sp.style.background = bg;
      if (st.b) sp.style.fontWeight = '700'; if (st.d) sp.style.opacity = '.6'; if (st.i) sp.style.fontStyle = 'italic';
      if (st.u || st.s) sp.style.textDecoration = (st.u ? 'underline ' : '') + (st.s ? 'line-through' : '');
      sp.textContent = txt; kids.push(sp); txt = '';
    };
    for (const [ch, k] of L) { const kk = k && k !== '{}' ? k : null; if (kk !== key) { flush(); key = kk; } txt += ch; }
    flush(); d.replaceChildren(...kids);
  }
  text() { return this.lines.map((L) => L.map((c) => c[0]).join('').replace(/\s+$/, '')).join('\n').replace(/\n+$/, '\n'); }
}
async function loadRun() {
  const box = $('#run-list');
  try { const r = await api('GET', 'run/list'); runUi.scripts = r.scripts; runUi.history = r.history; runUi.dir = r.dir; runUi.running = new Set(r.running.map((j) => j.name)); runUi.secrets = new Set(r.secrets || []); }
  catch (e) { box.replaceChildren(el('div', { className: 'git-empty', textContent: 'Run 목록을 읽지 못했습니다: ' + e.message })); return; }
  runSyncTabs(); drawRun(); runWatchDir();
}
// 열려 있는 실행 탭에 바뀐 매니페스트(설명/파라미터/프리셋/기본값)를 반영한다. 실행 중이면 끝난 뒤(loadRun) 반영.
function runSyncTabs() {
  for (const t of state.tabs) {
    if (t.kind !== 'run' || t.job) continue;
    const m = runUi.scripts.find((x) => x.name === t.name);
    if (!m || m.broken || JSON.stringify(m) === JSON.stringify(t.m)) continue;
    const old = t.m; t.m = m; t.scriptPath = m.scriptPath;
    for (const k of Object.keys(t.vals)) {   // 사용자가 직접 바꾼 값만 남긴다 (예전 기본값 그대로면 새 기본값을 쓰도록)
      const op = old?.params.find((p) => p.name === k), np = m.params.find((p) => p.name === k);
      if (!np || !op || np.type !== op.type) { delete t.vals[k]; continue; }
      const ob = old && runBase({ ...t, m: old }, op);
      if (String(t.vals[k]) === String(ob ?? (op.type === 'bool' ? false : ''))) delete t.vals[k];
    }
    if (t.preset && !m.presets?.[t.preset]) t.preset = '';
    t.dom = null; if (t.path === state.active) renderContent();
  }
}
// ~/.shooting-star/run 은 프로젝트 밖이라 파일 감시에 안 걸린다 → 폴더를 따로 감시 (Claude/CLI 가 등록·수정하면 바로 갱신)
let runWatch = null, runWatchT = 0;
function runWatchDir() {
  if (!runUi.dir || runWatch?.dir === runUi.dir || typeof EventSource === 'undefined') return;
  runWatch?.es.close();
  const es = new EventSource('/api/dirwatch?root=%2F&path=' + encodeURIComponent(runUi.dir.slice(1))); let first = true;
  const again = () => { clearTimeout(runWatchT); runWatchT = setTimeout(loadRun, 150); };
  es.onmessage = again;
  es.onopen = () => { if (!first) again(); first = false; };
  es.onerror = () => { if (es.readyState === 2 && runWatch?.es === es) runWatch = null; };   // 영구 실패면 다음 loadRun 때 다시 시도
  runWatch = { dir: runUi.dir, es };
}
function drawRun() {
  const box = $('#run-list'), kids = [];
  if (!runUi.scripts.length) kids.push(el('div', { className: 'git-empty', textContent: '등록된 스크립트가 없습니다. ＋ 로 만들거나, Claude 에게 “이 스크립트를 ss run 으로 등록해줘” 라고 하세요. 터미널: ss run add <파일>' }));
  for (const m of runUi.scripts) {
    const row = el('div', { className: 'rn' + (m.broken || m.missing ? ' bad' : '') + (state.active === '@run/' + m.name ? ' sel' : ''), title: m.broken || (m.missing ? '스크립트 파일 없음' : m.scriptPath) },
      el('div', { className: 'rt', textContent: m.name }), el('div', { className: 'rd', textContent: m.broken || m.description || (m.params.length ? m.params.map((p) => p.name).join(', ') : '파라미터 없음') }));
    if (runUi.running.has(m.name)) row.append(el('span', { className: 'rp', textContent: '● 실행 중' }));
    row.onclick = () => { if (!m.broken) openRunTab(m, true); };
    row.oncontextmenu = (e) => {
      e.preventDefault();
      showMenu(e.clientX, e.clientY, [
        ...(m.broken ? [] : [['실행 화면 열기', () => openRunTab(m)], ['스크립트 편집', () => openExternal(m.scriptPath)]]),
        ['설정(' + (m.manifest || '').split('.').pop() + ') 편집', () => openExternal(m.manifest)],
        ['`ss run ' + m.name + '` 복사', () => copy('ss run ' + m.name, '명령 복사됨')],
        ...(m.broken ? [] : [['내보내기 YAML 복사 (다른 컴퓨터용)', async () => { try { copy((await api('GET', 'run/export', { name: m.name })).yaml, 'YAML 복사됨 — 다른 컴퓨터에서 ss run add - 로 붙여넣기'); } catch (er) { toast(er.message); } }]]),
        ['등록 해제…', async () => { if (!await uiConfirm(`'${m.name}' 등록을 해제할까요? (실행 기록은 유지)`)) return; try { await api('DELETE', 'run/script', { name: m.name }); closeTab('@run/' + m.name).catch?.(() => {}); } catch (er) { toast(er.message); } loadRun(); }],
      ]);
    };
    kids.push(row);
  }
  if (runUi.history.length) {
    kids.push(el('div', { className: 'rn-sec', textContent: '최근 실행' }));
    for (const h of runUi.history.slice(0, 15)) {
      const ok = h.code === 0, m = runUi.scripts.find((x) => x.name === h.name);
      const r = el('div', { className: 'rh', title: `${new Date(h.startedAt).toLocaleString()} · ${h.source}${h.cwd ? '\n📁 ' + h.cwd.replace(state.home || '\u0000', '~') : ''}${h.git ? '\n⎇ ' + gitLabel(h.git) : ''}\n${JSON.stringify(h.params)}\n클릭: 이 실행의 출력 보기` },
        el('span', { className: 'rc ' + (ok ? 'ok' : 'fail'), textContent: ok ? '✓' : '✗' + (h.code ?? '') }), el('span', { className: 'rn2', textContent: h.name }),
        h.git?.branch ? el('span', { className: 'rbr', textContent: '⎇ ' + h.git.branch }) : '',
        el('span', { className: 'rw', textContent: h.source === 'cli' ? 'CLI' : new Date(h.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }));
      r.onclick = async () => {
        if (!m) return toast('등록 해제된 스크립트입니다');
        const t = openRunTab(m, false);                 // 같은 탭을 재사용하되 '지난 결과 보기' 모드
        if (t.job) return toast('실행 중입니다 — 끝난 뒤에 지난 결과를 볼 수 있습니다');   // 지난 결과가 지금 실행의 출력을 덮어쓰지 않게
        t.vals = { ...(h.params || {}) }; t.preset = h.preset || '';   // 그때 쓴 파라미터로 폼을 채움
        t.viewing = h.id; t.runId = h.id; t.fold = true; t.where = { cwd: h.cwd, git: h.git || null, at: h.startedAt };   // 지난 출력을 넓게
        try { t.out = (await api('GET', 'run/log', { id: h.id })).log; } catch { t.out = ''; }
        t.status = { cls: ok ? 'ok' : 'fail', text: `이전 실행 결과 · ${new Date(h.startedAt).toLocaleString()} · exit ${h.code ?? h.signal}` };
        t.dom = null; renderContent();
      };
      kids.push(r);
    }
  }
  box.replaceChildren(...kids);
  const envLink = Object.assign(el('a', { textContent: '환경 다시 읽기', href: '#', title: 'UI 실행은 로그인 셸(~/.bash_profile, ~/.bashrc …) 환경을 씁니다. rc 파일이 바뀌면 자동으로 다시 읽고, rc 가 source 하는 다른 파일을 바꿨을 때는 이걸 누르세요.' }), { onclick: async (e) => { e.preventDefault(); try { const r = await api('POST', 'run/env-reload'); toast(r.err || `환경 다시 읽음 — ${r.shell} · 변수 ${r.vars}개 · ${r.ms}ms`); } catch (er) { toast(er.message); } } });
  $('#run-foot').replaceChildren(el('span', { textContent: runUi.dir.replace(state.home || '\u0000', '~') }), ' · ', envLink, ' · ', Object.assign(el('a', { textContent: '에이전트 연동 설치', href: '#', title: 'Claude(~/.claude) 와 Devin(~/.config/devin, 설치되어 있으면) 에 ss-run skill + SessionStart hook + `ss run` / `ss db` 실행 권한 추가' }), { onclick: async (e) => { e.preventDefault(); try { const r = await api('POST', 'run/install'); const ch = (x) => x && (x.hookAdded || x.rulesAdded.length); toast(ch(r) || ch(r.devin) ? `${[ch(r) && 'Claude', ch(r.devin) && 'Devin'].filter(Boolean).join(' · ')} 연동 설치됨 (새 세션부터)` : `이미 설치되어 있습니다 (Claude${r.devin ? ' · Devin' : ''})`); } catch (er) { toast(er.message); } } }));
}
function openRunTab(m, fresh = true) {
  const p = '@run/' + m.name; let t = tabOf(p);
  if (!t) { t = { path: p, kind: 'run', name: m.name, content: '', orig: '', mtime: 0, mode: 'view', vals: {}, out: '', status: null, job: null }; state.tabs.push(t); }
  t.m = m; t.scriptPath = m.scriptPath;
  if (fresh && !t.job) { t.out = ''; t.status = null; t.viewing = null; t.vals = {}; t.preset = ''; t.fold = false; t.where = null; t.dom = null; }   // 실행기: 기본값 폼 + 빈 출력 (실행 중이면 건드리지 않음)
  state.active = p; state.selected = p; renderAll(); drawRun(); return t;
}
// Claude 에 붙여넣을 디버깅 안내: 실행 id → `ss run log <id>` 로 실행 정보 + 출력, 그리고 파일 경로들
function runDebugText(t) {
  const id = t.runId, st = t.status?.text;
  return [id ? `ss run '${t.name}' 실행 결과를 확인하고, 문제가 있으면 원인을 찾아 고쳐줘.${st ? ' (' + st + ')' : ''}` : `ss run '${t.name}' 스크립트를 확인해줘.`,
    `- 명령: ${id && t.viewing ? '(지난 실행) ' : ''}${runCmdline(t)}`,
    id ? `- 실행 정보 + 출력: \`ss run log ${id}\`` : '',
    id ? `- 로그 파일: ${runUi.dir}/logs/${id}.log` : '',
    t.where ? `- 실행 위치: ${t.where.cwd}${t.where.git ? ' (git ' + gitLabel(t.where.git) + ')' : ''}` : '',
    `- 스크립트: ${t.m.scriptPath}`, `- 설정: ${t.m.manifest}`].filter(Boolean).join('\n');
}
const gitLabel = (g) => `${g.branch || 'detached'}${g.commit ? ' @' + g.commit : ''}${g.dirty ? ' · 변경 ' + g.dirty : ''}`;
const runBase = (t, p) => { const pv = t.preset && t.m.presets?.[t.preset]; return pv && pv[p.name] !== undefined ? pv[p.name] : p.default; };
const runCmdline = (t) => {
  const parts = ['ss run', t.name]; if (t.preset) parts.push('@' + t.preset);
  for (const p of t.m.params) { const v = t.vals[p.name], base = runBase(t, p); if (v === undefined || v === '' || (v === false && !base) || (base !== undefined && String(v) === String(base))) continue; parts.push(p.type === 'bool' ? '--' + p.name : `--${p.name} ${/[\s"'$]/.test(String(v)) ? JSON.stringify(String(v)) : v}`); }
  return parts.join(' ');
};
function runView(t) {
  if (t.dom) return t.dom;   // 실행 중에도 입력/출력 상태가 유지되도록 한 번 만든 DOM 을 재사용
  const m = t.m, form = el('div', { className: 'rv-form' });
  if (t.preset && !m.presets?.[t.preset]) t.preset = '';
  for (const p of m.params) if (t.vals[p.name] === undefined) { const b = runBase(t, p); t.vals[p.name] = b !== undefined ? b : p.type === 'bool' ? false : ''; }
  const cmd = el('div', { className: 'rv-cmd' }), upd = () => { cmd.textContent = runCmdline(t); };
  const where = el('span', { className: 'rv-where' });
  const drawWhere = () => {   // 어디서(작업 폴더) 어떤 브랜치로 — 실행 전엔 지금 상태, 실행/지난 결과는 그때 상태
    const w = t.where; if (!w) { where.replaceChildren(); return; }
    const lab = t.viewing ? '그때 위치' : w.run ? '실행한 위치' : '실행할 위치';
    const wd = el('span', { className: 'wd', textContent: '📁 ' + (w.cwd || '').replace(state.home || '\u0000', '~'), title: lab + ': ' + w.cwd + (w.git?.repo && w.git.repo !== w.cwd ? '\nrepo: ' + w.git.repo : '') });
    if (!w.git) return where.replaceChildren(wd, el('span', { className: 'wn', textContent: 'git 저장소 아님' }));
    const sw = !t.viewing;   // 지난 실행의 기록은 바꾸지 않는다
    const wg = el('span', { className: 'wg' + (w.git.dirty ? ' dirty' : '') + (sw ? ' sw' : ''), textContent: '⎇ ' + gitLabel(w.git) + (sw ? ' ▾' : ''), title: (w.git.dirty ? '커밋되지 않은 변경 ' + w.git.dirty + '개 (추적 중인 파일)' : '깨끗함') + (sw ? '\n클릭: 브랜치 바꾸기' : '') });
    if (sw) wg.onclick = (e) => { e.stopPropagation(); pickBranch(wg); };
    where.replaceChildren(wd, wg);
  };
  const pickBranch = async (anchor) => {   // 실행 위치의 브랜치를 바꾼다 (git switch)
    if (t.job) return toast('실행 중에는 브랜치를 바꿀 수 없습니다');
    let r; try { r = await api('GET', 'run/branches', { name: t.name }); } catch (e) { return toast(e.message); }
    const sw = async (b) => {
      try { t.where = await api('POST', 'run/checkout', {}, { name: t.name, branch: b }); } catch (e) { return toast(e.message); }
      drawWhere(); toast('⎇ ' + b + ' 로 전환됨' + (t.where.git?.dirty ? ` · 변경 ${t.where.git.dirty}개는 그대로` : ''));
      if (state.view === 'git') loadGit();
      if (state.view === 'projects') loadProjects();
    };
    const items = r.local.map((b) => [(b === r.current ? '✓ ' : '  ') + b, () => sw(b), b === r.current ? 'disabled' : '']);
    if (r.remote.length) items.push(['-'], ...r.remote.map((x) => ['☁ ' + x.ref, () => sw(x.name)]));
    if (!items.length) return toast('브랜치가 없습니다');
    const rc = anchor.getBoundingClientRect(); showMenu(rc.left, rc.bottom + 2, items);
  };
  t.refreshWhere = async () => {   // 실행 전 미리보기 (브랜치를 바꾸고 돌아와도 맞게)
    if (t.job || t.viewing || t.where?.run) return;
    try { const r = await api('GET', 'run/where', { name: t.name }); if (t.job || t.viewing || t.where?.run) return; t.where = r; drawWhere(); } catch {}
  };
  const presets = Object.keys(m.presets || {});
  if (presets.length) {   // 프리셋을 고르면 그 값으로 폼을 채운다 (이후 개별 수정 가능)
    const sel = el('select', { id: 'rp-@preset', onchange() { for (const k of Object.keys({ ...m.presets[t.preset], ...m.presets[this.value] })) delete t.vals[k]; t.preset = this.value; t.dom = null; renderContent(); } }, el('option', { value: '', textContent: '(기본값)' }), ...presets.map((k) => el('option', { value: k, textContent: '@' + k + '  ' + Object.entries(m.presets[k]).map(([a, b]) => a + '=' + b).join(' ') })));
    sel.value = t.preset || '';
    form.append(el('label', { htmlFor: sel.id, textContent: '프리셋' }), sel);
  }
  for (const sdef of m.secrets || []) {   // 세션키: 저장돼 있으면 재사용, 새로 붙여넣으면 갱신. 값은 서버에만 저장됨
    const saved = runUi.secrets.has(sdef.name);
    const inp = el('input', { type: 'password', autocomplete: 'off', placeholder: saved ? '저장됨 — 바꾸려면 붙여넣기' : '세션키 붙여넣기' });
    const save = el('button', { textContent: '저장', title: '이 세션키를 저장 (다음부터 재사용)', async onclick() {
      const v = inp.value.trim(); if (!v) return toast('값을 붙여넣으세요');
      try { await api('PUT', 'secret', {}, { name: sdef.name, value: v }); } catch (e) { return toast(e.message); }
      runUi.secrets.add(sdef.name); inp.value = ''; toast(sdef.name + ' 세션키 저장됨'); t.dom = null; renderContent();
    } });
    const wrap = el('div', { className: 'rv-secret' }, inp, save, el('span', { className: 'ss-badge ' + (saved ? 'on' : 'off'), textContent: saved ? '● 저장됨' : '미저장' }));
    form.append(el('label', { htmlFor: '', title: 'SS_SECRET_' + sdef.name.toUpperCase().replace(/[^A-Z0-9]/g, '_') }, '🔑 ' + sdef.name), wrap);
    if (sdef.description) form.append(el('div', { className: 'pd', textContent: sdef.description }));
  }
  for (const p of m.params) {
    let inp;
    if (p.type === 'bool') inp = el('input', { type: 'checkbox', checked: !!t.vals[p.name], onchange() { t.vals[p.name] = this.checked; upd(); } });
    else if (p.type === 'choice') { inp = el('select', { onchange() { t.vals[p.name] = this.value; upd(); } }, ...p.choices.map((c) => el('option', { value: c, textContent: c }))); inp.value = String(t.vals[p.name]); }
    else inp = el('input', { type: p.type === 'number' ? 'number' : 'text', value: t.vals[p.name], placeholder: p.type === 'file' ? '/경로/파일' : '', oninput() { t.vals[p.name] = this.value; upd(); } });
    inp.id = `rp-${p.name}`;
    form.append(el('label', { htmlFor: inp.id, title: p.as === 'flag' ? (p.flag || '--' + p.name) : p.as }, p.name, p.required ? el('i', { textContent: ' *' }) : ''), inp);
    if (p.description) form.append(el('div', { className: 'pd', textContent: p.description }));
  }
  if (!m.params.length) form.append(el('div', { className: 'pd', style: 'grid-column:1/-1', textContent: '파라미터가 없습니다.' }));
  upd();
  const out = el('pre', { className: 'rv-out' }), st = el('span', { className: 'rv-st' }), term = new Term(out); t.term = term;
  if (t.out) term.write(t.out);
  const go = el('button', { className: 'go', textContent: t.viewing ? '▶ 다시 실행' : '▶ 실행', title: '실행 (⌘/Ctrl+Enter)' }), stop = el('button', { textContent: '■ 중지', hidden: true });
  // service 스크립트 (manifest 의 service: {check, stop}): 띄운 서버가 답하는 동안 ▶ 실행 자리에 ■ 끄기 (stop 값으로 실행)
  const svcStop = m.service ? Object.entries(m.service.stop).map(([k, v]) => `--${k} ${v}`).join(' ') : '';
  const off = el('button', { className: 'go off', textContent: '■ 끄기', hidden: true, title: `서버 끄기 — ${m.name} ${svcStop}` });
  const svc = el('span', { className: 'rv-svc', hidden: !m.service });
  const paintSvc = () => {
    const up = t.svc?.up;
    svc.className = 'rv-svc ' + (up === true ? 'on' : up === false ? 'off' : '');
    svc.textContent = up === true ? '● 켜짐' : up === false ? '○ 꺼짐' : '확인 중…';
    svc.title = m.service ? `${m.service.check}${t.svc?.status ? ' → ' + t.svc.status : t.svc?.error ? ' → ' + t.svc.error : ''} (10초마다 확인)` : '';
    const showOff = !!m.service && up === true && !t.job;
    off.hidden = !showOff; go.hidden = showOff;
  };
  const paint = () => { const s = t.status; st.className = 'rv-st ' + (s?.cls || ''); st.textContent = s?.text || ''; go.disabled = !!t.job; stop.hidden = !t.job; paintSvc();
    const idle = !t.job && !t.viewing && !t.out; out.hidden = idle; top.classList.toggle('idle', idle); clear.hidden = cp.hidden = idle; };   // 실행 전엔 터미널을 숨기고, 실행하면 보여준다
  const refind = () => { if (fb.open && t.path === state.active) { clearTimeout(t.findT); t.findT = setTimeout(() => runFileFind(false), 200); } };   // 출력이 늘어나도 찾기 결과 유지
  const append = (s) => { const stick = out.scrollHeight - out.scrollTop - out.clientHeight < 40; t.out = (t.out + s).slice(-400000); term.write(s); if (stick) out.scrollTop = out.scrollHeight; refind(); };
  t.ui = { append, paint, drawWhere };   // 실행 중에 화면을 다시 만들어도(프리셋 변경 등) 출력이 새 화면으로 이어지게, 스트림은 항상 t.ui 를 거친다
  const run = async (extra) => {
    if (t.job) return;
    const missing = m.params.find((p) => p.required && (t.vals[p.name] === '' || t.vals[p.name] === undefined));
    if (missing) { toast(`필수: ${missing.name}`); document.getElementById(`rp-${missing.name}`)?.focus(); return; }
    const needSecret = (m.secrets || []).find((x) => x.required !== false && !runUi.secrets.has(x.name));
    if (needSecret) { toast(`세션키를 먼저 저장하세요: ${needSecret.name}`); return; }
    if (m.danger && !await uiConfirm(`'${m.name}' 은(는) danger 스크립트입니다. 실행할까요?\n\n${runCmdline(t)}`)) return;
    t.out = ''; term.reset(); refind(); t.viewing = null; go.textContent = '▶ 실행'; t.status = { cls: 'run', text: '시작 중…' }; t.job = { id: null }; setFold(true); paint();
    const params = {}; for (const p of m.params) { const v = t.vals[p.name]; if (v !== '' && v !== undefined) params[p.name] = v; }
    if (extra && typeof extra === 'object') Object.assign(params, extra);   // ■ 끄기: service.stop 값이 폼 값을 덮는다
    let r; try { r = await api('POST', 'run/exec', {}, { name: m.name, params, preset: t.preset || undefined, ...termSize(out) }); } catch (e) { t.job = null; t.status = { cls: 'fail', text: e.message }; t.ui.paint(); return; }
    t.job = { id: r.id }; t.runId = r.id; t.where = { cwd: r.cwd, git: r.git || null, at: r.startedAt, run: true }; t.ui.drawWhere(); t.status = { cls: 'run', text: '실행 중…' }; t.ui.paint(); runUi.running.add(m.name); drawRun();
    t.ui.append(`$ ${r.cmdline}\n`);
    const es = new EventSource(`/api/run/stream?id=${r.id}&root=${encodeURIComponent(state.root)}`); t.es = es;
    es.addEventListener('data', (e) => t.ui.append(JSON.parse(e.data)));
    es.addEventListener('end', (e) => {
      es.close(); const d = JSON.parse(e.data); t.job = null; t.es = null;
      t.status = d.code === 0 ? { cls: 'ok', text: `✓ 완료 · ${(d.ms / 1000).toFixed(1)}s` } : { cls: 'fail', text: `✗ ${d.signal ? '중단됨 (' + d.signal + ')' : 'exit ' + d.code} · ${(d.ms / 1000).toFixed(1)}s` };
      t.ui.paint(); runUi.running.delete(m.name); loadRun(); t.checkSvc?.();
    });
    es.onerror = () => { if (t.job && es.readyState === 2) { t.job = null; t.status = { cls: 'fail', text: '연결이 끊겼습니다' }; t.ui.paint(); } };
  };
  go.onclick = () => run();
  off.onclick = () => run(m.service.stop);
  t.checkSvc = async () => {
    if (!m.service) return;
    try { t.svc = await api('GET', 'run/service', { name: m.name }); } catch (e) { t.svc = { up: null, error: e.message }; }
    t.ui?.paint();
  };
  if (m.service) {   // 열려 있는 동안 10초마다 다시 확인 (화면이 새로 그려지면 이전 타이머는 정리)
    clearInterval(t.svcTimer);
    t.svcTimer = setInterval(() => { if (!document.body.contains(t.dom)) { clearInterval(t.svcTimer); t.svcTimer = null; return; } t.checkSvc(); }, 10000);
    t.checkSvc();
  }
  stop.onclick = async () => { if (t.job?.id) { try { await api('POST', 'run/kill', {}, { id: t.job.id }); } catch {} } };
  const clear = el('button', { textContent: '지우기', onclick: () => { t.out = ''; term.reset(); refind(); paint(); } });
  const cp = el('button', { textContent: '출력 복사', onclick: () => copy(term.text(), '출력 복사됨') });
  const ask = el('button', { textContent: 'Claude 에게', title: '로그/스크립트/설정 경로를 복사 — Claude 에 붙여넣으면 바로 로그를 읽고 디버깅합니다', onclick: () => copy(runDebugText(t), 'Claude 용 디버깅 정보 복사됨 — 붙여넣기 하세요') });
  const nOpt = m.params.length + (m.secrets || []).length + (presets.length ? 1 : 0);
  const fold = el('button', { className: 'rv-fold', title: '옵션 접기/펼치기 (실행하면 자동으로 접힘)', onclick: () => setFold(!t.fold) });
  const desc = m.description || '(설명 없음)';
  const top = el('div', { className: 'rv-top' },   // 1줄: 이름 · 설명 · 버튼 / 2줄: 옵션 토글 · 명령 · 위치 · 상태 / (펼치면) 옵션 폼
    el('div', { className: 'rv-head' },
      el('div', { className: 'rv-title' }, m.name, m.danger ? el('span', { className: 'danger', textContent: 'danger' }) : ''),
      el('div', { className: 'rv-desc', textContent: desc, title: desc }),
      el('div', { className: 'rv-act' }, svc, go, off, stop, clear, cp, ask)),
    el('div', { className: 'rv-meta' }, fold, cmd, where, st), form);
  function setFold(v) { t.fold = !!v; top.classList.toggle('fold', t.fold); fold.textContent = (t.fold ? '▸ 옵션' : '▾ 옵션') + (nOpt ? ` (${nOpt})` : ''); }
  setFold(t.fold); drawWhere(); t.refreshWhere();
  const box = el('div', { className: 'rv' }, top, out);
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (off.hidden) run(); } });
  paint(); t.dom = box; return box;
}
$('#btn-run-refresh').onclick = loadRun;
$('#btn-run-new').onclick = async () => {
  const name = (await uiPrompt('새 스크립트 이름 (영문/숫자/._-)') || '').trim(); if (!name) return;
  const lang = (await uiPrompt('언어: bash / python / node', 'bash') || 'bash').trim();
  try { const r = await api('POST', 'run/new', {}, { name, lang }); await loadRun(); openExternal(r.script); toast('스크립트를 만들었습니다 — 설명/파라미터/프리셋은 ' + name + '.yaml 에서 편집'); }
  catch (e) { toast(e.message); }
};


// ───────── DB: 연결 / 스키마 트리 / SQL 콘솔 ─────────
const dbUi = { conns: [], kinds: {}, open: new Set(), kids: new Map(), at: new Map(), names: new Map(), q: '', sel: '', n: 0 };   // at: 연결 → 캐시한 시각, names: 연결 → 검색용 테이블 목록
const KIND_ICON = { postgres: '🐘', mysql: '🐬', mariadb: '🦭', sqlite: '🪶', duckdb: '🦆', trino: '🔺' };
async function loadDb() {
  try { const r = await api('GET', 'db/connections'); dbUi.conns = r.connections; dbUi.kinds = r.kinds; }
  catch (e) { $('#db-list').replaceChildren(el('div', { className: 'dbr msg err', textContent: 'DB 목록을 읽지 못했습니다: ' + e.message })); return; }
  drawDb(); drawConsoles(); loadSaved();
}
async function dbLoadKids(key, id, schema, table) {
  dbUi.kids.set(key, 'loading'); drawDb();
  try { const r = await api('GET', 'db/children', { id, ...(schema ? { schema } : {}), ...(table ? { table } : {}) }); dbUi.kids.set(key, r.items); if (!schema) dbUi.at.set(id, r.at); }
  catch (e) { dbUi.kids.set(key, { error: e.message, code: e.code }); }
  drawDb();
}
function dbToggle(key, load) {
  if (dbUi.open.has(key)) dbUi.open.delete(key); else { dbUi.open.add(key); if (!dbUi.kids.has(key) || dbUi.kids.get(key)?.error) load(); }
  drawDb();
}
function dbRow(depth, cls, arrow, icon, label, extra) {
  const r = el('div', { className: 'dbr ' + cls, style: `padding-left:${10 + depth * 14}px` }, el('span', { className: 'ar', textContent: arrow }), icon ? el('span', { textContent: icon }) : '', el('span', { className: 'nm', textContent: label, title: label }));
  if (extra) r.append(extra); return r;
}
function dbKidRows(key, depth, render) {
  const k = dbUi.kids.get(key); if (!dbUi.open.has(key)) return [];
  if (k === 'loading' || !k) return [dbRow(depth, 'msg', '', '', '불러오는 중…')];
  if (k.error) {
    const rows = [dbRow(depth, 'msg err', '', '', k.error)];
    if (k.code === 'NO_DRIVER') { const c = dbUi.conns.find((x) => key.split(':')[1] === x.id); if (c) rows.push(driverBtnRow(depth, c, () => dbLoadKids(key, ...key.split(':').slice(1).map((x, i) => (i === 0 ? c.id : x))))); }
    return rows;
  }
  if (!k.length) return [dbRow(depth, 'msg', '', '', '(비어 있음)')];
  return k.flatMap((i) => render(i));
}
function driverBtnRow(depth, c, after) {
  const b = el('button', { className: 'ib', textContent: '드라이버 설치' });
  b.onclick = async (e) => { e.stopPropagation(); b.disabled = true; b.textContent = '설치 중… (최대 1~2분)'; try { await api('POST', 'db/driver', {}, { kind: c.kind }); toast(`${dbUi.kinds[c.kind]?.label} 드라이버 설치됨`); await loadDb(); after && after(); } catch (er) { b.disabled = false; b.textContent = '드라이버 설치'; toast(er.message); } };
  return el('div', { className: 'dbr msg', style: `padding-left:${10 + depth * 14}px` }, b);
}
// 외부 인증(Trino OAuth2): 서버가 브라우저를 열고 로그인이 끝나기를 기다리는 동안 알려 준다. 브라우저가 안 열렸으면(원격 접속 등) 클릭해서 연다
function dbLoginNotice({ name, url }) {
  const t = $('#toast');
  if (!url) { if (t.dataset.login) { clearTimeout(toastTimer); delete t.dataset.login; t.hidden = true; t.onclick = null; t.style.cursor = ''; } loadDb(); return; }
  toast(`🔑 ${name}: 브라우저에서 로그인을 마치면 계속됩니다 (창이 안 열렸으면 여기를 클릭)`, 5 * 60 * 1000);
  t.dataset.login = '1'; t.style.cursor = 'pointer'; t.onclick = () => window.open(url, '_blank');
}
function dbConnMenu(e, c) {   // 연결 우클릭 메뉴 (트리·검색 결과 공용)
  e.preventDefault();
  showMenu(e.clientX, e.clientY, [
    ['새 SQL 콘솔', () => openSql(c, '')], ['연결 편집…', () => dbDialog(c)],
    ['새로고침 (DB 에서 다시 가져오기)', () => dbRefresh(c.id)],
    ...(c.auth === 'external' ? [[c.loggedIn ? '다시 로그인 (저장된 토큰 삭제)' : '로그인 (브라우저)', async () => { try { await api('POST', 'db/logout', {}, { id: c.id }); await api('POST', 'db/test', {}, { conn: c }); toast(`${c.name}: 로그인됨`); } catch (er) { toast(er.message, 4000); } loadDb(); }]] : []),
    ...(dbUi.kinds[c.kind]?.pkg ? [[c.driver === 'missing' ? '드라이버 설치' : `드라이버 업데이트${c.driverVersion ? ` (현재 ${c.driverVersion})` : ''}`, async () => { try { toast('설치 중…'); const r = await api('POST', 'db/driver', {}, { kind: c.kind }); toast(`${dbUi.kinds[c.kind].pkg}${r.version ? '@' + r.version : ''} 설치됨${c.driver === 'missing' ? '' : ' · 앱을 다시 시작하면 적용'}`); loadDb(); } catch (er) { toast(er.message); } }]] : []),
    ['삭제…', async () => { if (!await uiConfirm(`연결 '${c.name}' 을(를) 삭제할까요? (저장된 비밀번호·로그인 토큰도 삭제)`, { ok: '삭제', danger: true })) return; try { await api('DELETE', 'db/connection', { id: c.id }); } catch (er) { toast(er.message); } loadDb(); }],
  ]);
}
function drawDb() {
  if (dbUi.q) return drawDbSearch();
  const box = $('#db-list'), rows = [];
  if (!dbUi.conns.length) rows.push(el('div', { className: 'git-empty', textContent: '연결이 없습니다. ＋ 로 PostgreSQL / MySQL / MariaDB / SQLite / DuckDB / Trino 연결을 추가하세요. 터미널: ss db add …' }));
  for (const c of dbUi.conns) {
    const ck = 'c:' + c.id, open = dbUi.open.has(ck);
    const row = dbRow(0, 'conn' + (dbUi.sel === ck ? ' sel' : ''), open ? '▼' : '▶', KIND_ICON[c.kind], c.name, el('span', { className: 'tg', textContent: (c.readOnly ? '🔒 ' : '') + (dbUi.kinds[c.kind]?.label || c.kind) }));
    row.title = (c.file || `${c.host}:${c.port}/${c.database || ''}`) + (dbUi.at.get(c.id) ? `\n목록 캐시: ${new Date(dbUi.at.get(c.id)).toLocaleString()} (우클릭 → 새로고침으로 다시 가져오기)` : '');
    row.onclick = () => { dbUi.sel = ck; dbToggle(ck, () => dbLoadKids(ck, c.id)); };
    row.ondblclick = () => openSql(c);
    row.oncontextmenu = (e) => dbConnMenu(e, c);
    rows.push(row);
    rows.push(...dbKidRows(ck, 1, (sc) => {
      const sk = `s:${c.id}:${sc.name}`;
      const sr = dbRow(1, dbUi.sel === sk ? 'sel' : '', dbUi.open.has(sk) ? '▼' : '▶', '📂', sc.name); sr.onclick = () => { dbUi.sel = sk; dbToggle(sk, () => dbLoadKids(sk, c.id, sc.name)); };
      return [sr, ...dbKidRows(sk, 2, (t) => {
        const tk = `t:${c.id}:${sc.name}:${t.name}`;
        const tr = dbRow(2, dbUi.sel === tk ? 'sel' : '', dbUi.open.has(tk) ? '▼' : '▶', t.type === 'view' ? '👁' : '▦', t.name);
        tr.onclick = () => { dbUi.sel = tk; dbToggle(tk, () => dbLoadKids(tk, c.id, sc.name, t.name)); };
        tr.ondblclick = async (e) => { e.preventDefault(); try { const q = (await api('GET', 'db/selectsql', { id: c.id, schema: sc.name, table: t.name })).sql; openSql(c, q, true, { schema: sc.name, table: t.name, sql: q }); } catch (er) { toast(er.message); } };
        tr.oncontextmenu = (e) => { e.preventDefault(); showMenu(e.clientX, e.clientY, [['데이터 보기 (SELECT *)', () => tr.ondblclick(e)], ['이름 복사', () => copy(t.name, '복사됨')]]); };
        return [tr, ...dbKidRows(tk, 3, (col) => {
          const cr = dbRow(3, 'col', '', col.pk ? '🔑' : '·', col.name, el('span', { className: 'tp', textContent: ' ' + (col.dataType || '') + (col.nullable === false ? ' •' : '') }));
          cr.title = `${col.name}: ${col.dataType}${col.nullable === false ? ' NOT NULL' : ''}${col.pk ? ' (PK)' : ''}`; cr.ondblclick = () => copy(col.name, '컬럼 이름 복사됨'); return [cr];
        })];
      })];
    }));
  }
  box.replaceChildren(...rows);
}
// 새로고침: 서버의 메타데이터 캐시를 버리고, 열려 있는 노드만 DB 에서 다시 가져온다 (id 없으면 모든 연결)
async function dbRefresh(id) {
  try { await api('POST', 'db/cache/clear', {}, { id }); } catch (e) { return toast(e.message); }
  const mine = (k) => !id || k.split(':')[1] === id;
  for (const k of [...dbUi.kids.keys()]) if (mine(k)) dbUi.kids.delete(k);
  for (const x of [...dbUi.names.keys(), ...dbMeta.names.keys()]) if (!id || x === id) { dbUi.names.delete(x); dbMeta.names.delete(x); }
  for (const k of [...dbMeta.cols.keys()]) if (!id || k.startsWith(id + ':')) dbMeta.cols.delete(k);
  await loadDb();
  for (const k of [...dbUi.open].filter(mine)) { const [t, cid, sc, tb] = k.split(':'); dbLoadKids(k, cid, t !== 'c' ? sc : undefined, t === 't' ? tb : undefined); }
  if (dbUi.q) dbSearchLoad();
}
$('#btn-db-refresh').onclick = () => dbRefresh();

// ───────── DB 검색: 스키마 이름(불러온 것) + 테이블 이름(연결마다 한 번 가져와 캐시)에서 찾는다 ─────────
function dbSearchLoad() {
  for (const c of dbUi.conns) {
    if (dbUi.names.has(c.id)) continue;
    dbUi.names.set(c.id, 'loading');
    api('GET', 'db/names', { id: c.id }).then((r) => { dbUi.names.set(c.id, r.items); dbMeta.names.set(c.id, r.items); }, (e) => dbUi.names.set(c.id, { error: e.message })).then(() => dbUi.q && drawDb());
  }
}
function hlName(text, q) {   // 일치 부분을 <mark> 로
  const i = text.toLowerCase().indexOf(q); if (i < 0) return [text];
  return [text.slice(0, i), el('mark', { textContent: text.slice(i, i + q.length) }), text.slice(i + q.length)];
}
function drawDbSearch() {
  const box = $('#db-list'), rows = [], q = dbUi.q.toLowerCase(), MAX = 300;
  let first = null;
  for (const c of dbUi.conns) {
    const ns = dbUi.names.get(c.id), kids = dbUi.kids.get('c:' + c.id), hits = [];
    const schemas = new Set([...(Array.isArray(kids) ? kids.map((x) => x.name) : []), ...(Array.isArray(ns) ? ns.map((x) => x.schema) : [])]);
    for (const sc of schemas) if (String(sc).toLowerCase().includes(q)) hits.push({ schema: sc });
    if (Array.isArray(ns)) for (const t of ns) if (t.name.toLowerCase().includes(q) || `${t.schema}.${t.name}`.toLowerCase().includes(q)) hits.push(t);
    if (!hits.length && Array.isArray(ns) && !c.name.toLowerCase().includes(q)) continue;   // 연결 이름이 맞으면 결과가 없어도 보여 준다
    const cr = dbRow(0, 'conn', '', KIND_ICON[c.kind], c.name, el('span', { className: 'tg', textContent: Array.isArray(ns) ? `${hits.length.toLocaleString()}개` : '' }));
    cr.oncontextmenu = (e) => dbConnMenu(e, c); cr.ondblclick = () => openSql(c); rows.push(cr);
    if (ns === 'loading') rows.push(dbRow(1, 'msg', '', '', '테이블 목록 불러오는 중… (처음 한 번, 이후 캐시)'));
    else if (ns?.error) rows.push(dbRow(1, 'msg err', '', '', ns.error));
    for (const h of hits.slice(0, MAX)) {
      const r = h.name
        ? dbRow(1, '', '', h.type === 'view' ? '👁' : '▦', '')
        : dbRow(1, '', '', '📂', '');
      r.querySelector('.nm').replaceChildren(...(h.name ? [el('span', { className: 'sc', textContent: h.schema + '.' }), ...hlName(h.name, q)] : hlName(String(h.schema), q)));
      r.title = h.name ? `${h.schema}.${h.name}
클릭: 트리에서 보기 · 더블클릭: 데이터 보기` : `${h.schema}
클릭: 트리에서 보기`;
      r.onclick = () => dbReveal(c, h.schema, h.name);
      if (h.name) r.ondblclick = async () => { try { const sql = (await api('GET', 'db/selectsql', { id: c.id, schema: h.schema, table: h.name })).sql; openSql(c, sql, true, { schema: h.schema, table: h.name, sql }); } catch (er) { toast(er.message); } };
      r.oncontextmenu = (e) => { e.preventDefault(); showMenu(e.clientX, e.clientY, [['트리에서 보기', () => r.onclick()], ...(h.name ? [['데이터 보기 (SELECT *)', () => r.ondblclick()], ['이름 복사', () => copy(h.name, '복사됨')], ['스키마.테이블 복사', () => copy(`${h.schema}.${h.name}`, '복사됨')]] : [['이름 복사', () => copy(String(h.schema), '복사됨')]])]); };
      first ||= r; rows.push(r);
    }
    if (hits.length > MAX) rows.push(dbRow(1, 'msg', '', '', `… ${(hits.length - MAX).toLocaleString()}개 더 (검색어를 더 구체적으로)`));
  }
  if (!rows.length) rows.push(el('div', { className: 'git-empty', textContent: '일치하는 스키마/테이블이 없습니다' }));
  dbUi.first = first; box.replaceChildren(...rows);
}
async function dbReveal(c, schema, table) {   // 검색 결과 → 검색을 닫고 트리에서 펼쳐 선택
  const ck = 'c:' + c.id, sk = `s:${c.id}:${schema}`;
  dbUi.q = ''; $('#db-q').value = ''; dbUi.open.add(ck); dbUi.open.add(sk); dbUi.sel = table ? `t:${c.id}:${schema}:${table}` : sk;
  if (!Array.isArray(dbUi.kids.get(ck))) await dbLoadKids(ck, c.id);
  if (!Array.isArray(dbUi.kids.get(sk))) await dbLoadKids(sk, c.id, schema); else drawDb();
  $('#db-list .dbr.sel')?.scrollIntoView({ block: 'center' });
}
{
  let timer = 0; const inp = $('#db-q');
  inp.oninput = () => { clearTimeout(timer); timer = setTimeout(() => { dbUi.q = inp.value.trim(); if (dbUi.q) dbSearchLoad(); drawDb(); }, 120); };
  inp.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;   // 한글 조합을 끝내는 Enter/화살표는 건너뛴다
    if (e.key === 'Escape') { inp.value = ''; dbUi.q = ''; drawDb(); }
    else if (e.key === 'Enter' && dbUi.q) { e.preventDefault(); dbUi.first?.onclick(); }
  };
}
$('#btn-db-new').onclick = () => dbDialog(null);

// 연결 추가/편집 대화상자
function dbDialog(c) {
  const edit = !!c, v = { kind: 'postgres', readOnly: true, https: false, ssl: false, auth: 'password', ...(c || {}) };
  const f = {};   // 입력 요소
  const mk = (name, label, input, hint) => { f[name] = input; const lab = el('label', { textContent: label }); const rows = [lab, input]; if (hint) rows.push(el('div', { className: 'hint', textContent: hint })); f[name + '_rows'] = rows; return rows; };
  const kind = el('select', {}, ...Object.entries(dbUi.kinds).map(([k, d]) => el('option', { value: k, textContent: d.label })));
  kind.value = v.kind; if (edit) kind.disabled = true;
  const txt = (val, ph, type = 'text') => el('input', { type, value: val ?? '', placeholder: ph || '' });
  const fr = el('div', { className: 'fr' });
  const add = (...a) => fr.append(...mk(...a));
  add('kind', '종류', kind);
  add('name', '이름', txt(v.name, '예: 운영 DB (읽기)'));
  add('host', 'Host', txt(v.host, 'localhost'));
  add('port', 'Port', txt(v.port, ''));
  const auth = el('select', {}, el('option', { value: 'password', textContent: '비밀번호' }), el('option', { value: 'external', textContent: '외부 인증 (브라우저 로그인 · OAuth2/SSO)' })); auth.value = v.auth;
  add('auth', '인증', auth, 'JDBC/DBeaver 의 externalAuthentication=true 와 같습니다. 처음 연결할 때 브라우저가 열리고, 로그인하면 토큰을 받아 저장합니다 (만료되면 다시 열림)');
  add('user', '사용자', txt(v.user));
  add('password', '비밀번호', txt('', edit && c.hasPassword ? '(변경하지 않으려면 비워 두세요)' : '', 'password'), '~/.shooting-star/db/secrets.json (권한 0600)에 저장됩니다');
  add('database', 'Database', txt(v.database, 'Trino: schema, Catalog 를 비우면 catalog 또는 catalog/schema'));
  add('catalog', 'Catalog', txt(v.catalog, '선택 — 비우면 Database 칸(catalog[/schema]) 또는 모든 catalog'));
  add('schemas', '표시할 스키마', txt(v.schemas, '비우면 전부 · 예: sales, mart_*, !*_tmp'), '왼쪽 트리와 자동완성에 보일 스키마. 쉼표로 구분, * = 아무 글자, ! = 제외. SQL 실행에는 영향 없음');
  add('file', '파일', txt(v.file, '/경로/파일.db  (DuckDB 는 비우면 메모리)'));
  const chk = (val) => el('input', { type: 'checkbox', checked: !!val });
  add('ssl', 'SSL', chk(v.ssl)); add('https', 'HTTPS', chk(v.https));
  add('readOnly', '읽기 전용', chk(v.readOnly), '켜 두면 SELECT 류만 실행됩니다 (DB 엔진 수준에서도 차단). Claude/ss db 도 동일하게 적용');
  const res = el('div', { className: 'res' }), bg = el('div', { className: 'dlg-bg' });
  const sync = () => {
    const k = dbUi.kinds[kind.value] || {}, file = !!k.file, trino = kind.value === 'trino', ext = trino && auth.value === 'external';
    f.user.placeholder = ext ? '선택 — 비우면 로그인한 계정' : '';
    const show = { host: !file, port: !file, auth: trino, user: !file, password: !file && !ext, database: !file, catalog: trino, schemas: kind.value !== 'sqlite', file, ssl: !file && !trino, https: trino };
    for (const n of Object.keys(show)) for (const e of f[n + '_rows']) e.hidden = !show[n] || (n === 'auth' && e === f.auth_rows[2] && !ext);
    if (!file && !f.port.value) f.port.placeholder = k.port || '';
  };
  kind.onchange = sync; auth.onchange = () => { if (auth.value === 'external' && !f.https.checked) { f.https.checked = true; if (!f.port.value) f.port.value = '443'; } sync(); }; sync();
  const read = () => ({ id: c?.id, kind: kind.value, name: f.name.value.trim(), host: f.host.value.trim(), port: f.port.value.trim(), user: f.user.value, database: f.database.value.trim(), catalog: f.catalog.value.trim(), schemas: f.schemas.value.trim(), file: f.file.value.trim(), ssl: f.ssl.checked, https: f.https.checked, auth: kind.value === 'trino' ? auth.value : undefined, readOnly: f.readOnly.checked });
  const say = (cls, t) => { res.className = 'res ' + cls; res.textContent = t; };
  const test = el('button', { textContent: '연결 테스트' }), save = el('button', { className: 'go', textContent: '저장', style: 'background:var(--accent);color:var(--bg);border-color:var(--accent)' }), cancel = el('button', { textContent: '취소' });
  const withDriver = async (fn) => {
    try { return await fn(); }
    catch (e) {
      if (e.code !== 'NO_DRIVER') throw e;
      say('', `${dbUi.kinds[kind.value].label} 드라이버를 설치하는 중… (처음 한 번, 최대 1~2분)`);
      await api('POST', 'db/driver', {}, { kind: kind.value }); return await fn();
    }
  };
  test.onclick = async () => { test.disabled = true; say('', dbUi.kinds[kind.value]?.driver === 'missing' ? `${dbUi.kinds[kind.value].label} 드라이버를 자동 설치한 뒤 연결합니다… (처음 한 번, 최대 1~2분)` : '연결 중…'); try { const r = await withDriver(() => api('POST', 'db/test', {}, { conn: read(), password: auth.value === 'external' ? '' : f.password.value })); say('ok', `✓ 연결 성공 (${r.ms}ms)`); } catch (e) { say('err', e.message); } test.disabled = false; };
  save.onclick = async () => {
    try {
      const n = await api('PUT', 'db/connection', {}, { conn: read(), password: auth.value === 'external' ? '' : f.password.value }); bg.remove();
      for (const k of [...dbUi.kids.keys()]) if (k.split(':')[1] === n.id) dbUi.kids.delete(k);   // 설정(스키마 필터 등)이 바뀌었으니 트리·자동완성 캐시를 버린다
      dbMeta.names.delete(n.id); await loadDb(); if (dbUi.open.has('c:' + n.id)) dbLoadKids('c:' + n.id, n.id);
    } catch (e) { say('err', e.message); }
  };
  cancel.onclick = () => bg.remove();
  bg.onmousedown = (e) => { if (e.target === bg) bg.remove(); };
  bg.onkeydown = (e) => { if (e.key === 'Escape') bg.remove(); else if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && e.target.tagName !== 'BUTTON') save.onclick(); };
  bg.append(el('div', { className: 'dlg' }, el('h3', { textContent: edit ? '연결 편집' : '새 DB 연결' }), fr, res, el('div', { className: 'btns' }, test, el('span', { className: 'sp' }), cancel, save)));
  document.body.append(bg); (f.name.value ? f.host : f.name).focus();
}

// SQL 콘솔 탭
// 'with x as (…) delete …' 처럼 with 로 시작해도 쓰는 문장 (문자열·주석 안의 낱말은 빼고)
const withWrites = (sql) => { const code = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"/g, ' '); return /^\s*with\b/i.test(code) && /\b(insert|update|delete|merge)\b/i.test(code); };
const READ_SQL = /^\s*(?:\/\*[\s\S]*?\*\/\s*|--[^\n]*\n\s*)*(select|with|show|describe|desc|explain|pragma|values|table|from)\b/i;
const SQL_KW = ('SELECT FROM WHERE GROUP BY ORDER HAVING LIMIT OFFSET JOIN LEFT RIGHT INNER OUTER FULL CROSS ON AS AND OR NOT IN IS NULL LIKE ILIKE BETWEEN EXISTS CASE WHEN THEN ELSE END DISTINCT UNION ALL INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE VIEW INDEX DROP ALTER ADD COLUMN PRIMARY KEY FOREIGN REFERENCES DEFAULT WITH EXPLAIN DESCRIBE SHOW COUNT SUM AVG MIN MAX COALESCE CAST ASC DESC TRUE FALSE USING OVER PARTITION').split(' ');
// ───────── SQL 콘솔 목록 (DB 패널 아래): 탭을 닫아도 SQL 과 함께 남아서 다시 열 수 있다. 목록에서 삭제해야 사라진다
var sqlCons, consReady = false;   // renderTabs 가 이 코드보다 먼저 불릴 수 있어 var + 지연 초기화
const CONS_MAX = 200;
const consList = () => (sqlCons ||= store.get('sqlConsoles', []));
let consTimer = 0;
// 창을 여러 개 열 수 있다: 저장할 때 다시 읽어 이 창에서 바꾼 콘솔만 덮어쓴다 (통째로 쓰면 다른 창에서 쓴 SQL 이 사라진다)
const consDirty = new Set(), consGone = new Set();
const consMerge = () => {
  const mine = consList().filter((x) => consDirty.has(x.path)), disk = store.get('sqlConsoles', []).filter((x) => !consGone.has(x.path));
  sqlCons = [...mine.filter((m) => !disk.some((x) => x.path === m.path)), ...disk.map((x) => mine.find((m) => m.path === x.path) || x)];
  store.set('sqlConsoles', sqlCons); consDirty.clear(); consGone.clear();
};
const consSave = () => { clearTimeout(consTimer); consTimer = setTimeout(consMerge, 300); };
window.addEventListener('storage', (e) => {   // 다른 창에서 쓴 SQL 을 이 창의 열린 콘솔에도
  if (e.key !== 'ss.sqlConsoles') return;
  const disk = store.get('sqlConsoles', []);
  sqlCons = disk.map((x) => (consDirty.has(x.path) && consList().find((m) => m.path === x.path)) || x);
  for (const t of state.tabs) {
    const x = t.kind === 'sql' && !consDirty.has(t.path) && disk.find((d) => d.path === t.path); if (!x || x.sql === t.sql) continue;
    t.sql = x.sql; const ta = t.dom?.querySelector('textarea'); if (ta) { ta.value = x.sql; ta.dispatchEvent(new Event('ss:sync')); }
  }
  drawConsoles();
});
function consPut(t) {   // 열린 콘솔 탭 → 목록에 반영 (없으면 맨 위에 추가)
  const L = consList(); let e = L.find((x) => x.path === t.path);
  if (!e) { e = { path: t.path, connId: t.connId, n: t.n }; L.unshift(e); }
  Object.assign(e, { sql: t.sql, meta: t.meta || null, saved: t.saved || null, at: Date.now() }); consDirty.add(t.path); consGone.delete(t.path);
  while (L.length > CONS_MAX) { const i = L.findLastIndex((x) => !tabOf(x.path)); if (i < 0) break; L.splice(i, 1); }   // 넘치면 오래된 닫힌 콘솔부터 정리
  consSave();
}
async function consRemove(paths) {
  for (const p of paths) if (tabOf(p) && !(await closeTab(p))) return;
  for (const p of paths) { consGone.add(p); consDirty.delete(p); }
  sqlCons = consList().filter((x) => !paths.includes(x.path)); consSave(); drawConsoles();
}
function consOpen(e) {
  const c = dbUi.conns.find((x) => x.id === e.connId); if (!c) return toast('연결이 삭제되었습니다. SQL 복사 후 다른 연결에서 쓰세요');
  openSql(c, undefined, false, null, e.n);
}
function drawConsoles() {
  const box = $('#db-cons'); if (!box || !consReady) return;
  const L = consList(), open = L.filter((x) => tabOf(x.path)).length;
  $('#db-cons-head span').textContent = ['콘솔', open && `열림 ${open}`, L.length - open && `닫힘 ${L.length - open}`].filter(Boolean).join(' · ');
  if (box.hidden) return;
  if (!L.length) { box.replaceChildren(el('div', { className: 'dbr msg', textContent: '콘솔이 없습니다. 연결을 더블클릭하면 SQL 콘솔이 열립니다' })); return; }
  box.replaceChildren(...L.map((e) => {
    const c = dbUi.conns.find((x) => x.id === e.connId), isOpen = !!tabOf(e.path);
    const first = (e.sql || '').split('\n').map((l) => l.trim()).find(Boolean) || '(비어 있음)';
    const r = dbRow(0, 'cons' + (state.active === e.path ? ' sel' : '') + (isOpen ? ' open' : ''), '', isOpen ? '●' : '○', (c?.name || '(삭제된 연결)') + (e.n > 1 ? ' #' + e.n : ''), el('span', { className: 'pv', textContent: first }));
    r.title = `${isOpen ? '열림' : '닫힘'} · ${new Date(e.at || 0).toLocaleString()}\n\n${(e.sql || '').slice(0, 600)}\n\n클릭: ${isOpen ? '탭으로 이동' : '다시 열기'} · 우클릭: 닫기/삭제`;
    r.onclick = () => consOpen(e);
    r.oncontextmenu = (ev) => {
      ev.preventDefault();
      showMenu(ev.clientX, ev.clientY, [
        [isOpen ? '탭으로 이동' : '다시 열기', () => consOpen(e)],
        ...(isOpen ? [['탭 닫기 (목록에는 남김)', () => closeTab(e.path)]] : []),
        ['SQL 복사', () => copy(e.sql || '', 'SQL 복사됨')],
        ['삭제', async () => { if (!(e.sql || '').trim() || await uiConfirm('이 콘솔의 SQL 을 삭제할까요? (되돌릴 수 없음)\n\n' + e.sql.slice(0, 300), { ok: '삭제', danger: true })) consRemove([e.path]); }],
      ]);
    };
    return r;
  }));
}
$('#db-cons-head').onclick = (e) => { if (e.target.closest('button')) return; const b = $('#db-cons'); b.hidden = !b.hidden; store.set('consHidden', b.hidden); $('#db-cons-head').classList.toggle('folded', b.hidden); drawConsoles(); };
$('#btn-cons-clean').onclick = async () => { const closed = consList().filter((x) => !tabOf(x.path)).map((x) => x.path); if (!closed.length) return toast('닫힌 콘솔이 없습니다'); if (await uiConfirm(`닫힌 콘솔 ${closed.length}개를 목록에서 삭제할까요?`)) consRemove(closed); };
if (store.get('consHidden', false)) { $('#db-cons').hidden = true; $('#db-cons-head').classList.add('folded'); }
consReady = true; drawConsoles();

// ───────── 저장된 쿼리 (서버 queries.js · 파일: <폴더>/<연결>/[하위/]<이름>.sql · ss db q 와 공유) ─────────
var dbq = { items: [], all: [], folders: [], dir: '', q: '', err: '', seq: 0, closed: null };   // var: 콘솔 탭이 이 코드보다 먼저 그려질 수 있다
async function loadSaved() {
  const my = ++dbq.seq;
  try {
    const r = await api('GET', 'db/saved'), found = dbq.q ? await api('GET', 'db/saved', { q: dbq.q }) : r;
    if (my !== dbq.seq) return; dbq.all = r.items; dbq.items = found.items; dbq.folders = r.folders || []; dbq.dir = r.dir; dbq.err = '';
  } catch (e) { if (my !== dbq.seq) return; dbq.err = e.message; }
  drawSaved(); for (const t of state.tabs) t.paintSaved?.();
}
const savedConn = (q) => dbUi.conns.find((x) => x.name.toLowerCase() === String(q.conn).toLowerCase());
const sqSafe = (s) => String(s).replace(/\s*\n\s*/g, ' ').trim().replace(/[/\\:*?"<>|#\x00-\x1f]/g, '').replace(/\s+/g, '-').replace(/^\.+/, '').slice(0, 80);   // 서버의 safe() 와 같게
const sqDir = (p) => p.slice(0, p.lastIndexOf('/'));
const sqHome = (p) => String(p).replace(/^\/Users\/[^/]+/, '~');
// 저장된 쿼리를 누르면 실행 없는 편집 탭으로 연다. 탭 하나를 돌려 쓴다
let lastSql = '';   // 마지막으로 본 SQL 콘솔: '넣기' 의 대상
const consoleOf = () => tabOf(lastSql) || [...state.tabs].reverse().find((t) => t.kind === 'sql');
function openSaved(q) {
  let t = tabOf('@q');
  if (!t) { t = { path: '@q', kind: 'sqlview', content: '', orig: '', mtime: 0, mode: 'view' }; state.tabs.push(t); }
  t.q = q; state.active = '@q'; state.selected = '@q'; renderAll(); drawSaved();
}
function insertSaved(q, to) {   // 열린 콘솔의 커서 자리에 (to 없으면 지금/마지막으로 본 콘솔)
  const t = to || (cur()?.kind === 'sql' ? cur() : consoleOf()); if (!t) return toast('SQL 콘솔을 먼저 여세요');
  state.active = t.path; state.selected = t.path; renderAll(); t.insertSaved?.(q); drawSaved();
}
function newConsoleWith(q) {
  const c = savedConn(q); if (!c) return toast(`연결이 없습니다: ${q.conn}`);
  openSql(c, q.sql, false); const t = tabOf(state.active); if (t?.kind === 'sql') { t.saved = q.path; consPut(t); t.paintSaved?.(); }
  drawSaved();
}
// 여기서는 고치고 저장만 (실행은 콘솔에서). 저장 전 고친 내용은 쿼리별로 남겨 둔다
const sqDraft = (path, v) => { const m = store.get('sqDrafts', {}); if (v === undefined) return m[path]; if (v === null) delete m[path]; else m[path] = v; store.set('sqDrafts', m); };
function savedView(t) {
  const q = dbq.all.find((x) => x.path === t.q.path) || t.q; t.q = q;
  const ta = el('textarea', { className: 'editor hlon', value: sqDraft(q.path) ?? q.sql, spellcheck: false });
  const pre = el('pre', { className: 'hl', ariaHidden: 'true' });
  const now = () => ({ ...q, sql: ta.value });   // 넣기·복사는 화면에 보이는 그대로
  const btn = (text, fn, title = '') => el('button', { textContent: text, title, onclick: fn });
  const save = btn('저장', () => write(), '⌘/Ctrl+S'), undo = btn('되돌리기', () => { sqDraft(q.path, null); ta.value = q.sql; paint(); }, '저장된 내용으로');
  const paint = () => {
    pre.innerHTML = highlight('sql', ta.value) + '\n'; pre.scrollTop = ta.scrollTop; pre.scrollLeft = ta.scrollLeft;
    save.disabled = undo.disabled = ta.value === q.sql; save.classList.toggle('go', !save.disabled);
  };
  const write = async () => {
    let sql = ta.value; if (sql === q.sql) return;
    if (!sql.trim()) return toast('SQL 이 비어 있습니다');
    const head = /^\s*--[ \t]*(.+?)[ \t]*\n/.exec(sql); if (head && head[1] === q.name) sql = sql.slice(head[0].length);
    try {
      const saved = await api('PUT', 'db/saved', {}, { name: q.name, conn: q.conn, desc: q.desc, tags: q.tags, sql, from: q.path, folder: sqDir(q.path) });
      sqDraft(q.path, null); retargetSaved(q.path, saved.path); t.q = saved; await loadSaved(); renderAll(); toast('저장됨: ' + saved.path);
    } catch (e) { toast(e.message); }
  };
  ta.oninput = () => { sqDraft(q.path, ta.value === q.sql ? null : ta.value); paint(); };
  ta.onscroll = () => { pre.scrollTop = ta.scrollTop; pre.scrollLeft = ta.scrollLeft; };
  const last = consoleOf(), rest = state.tabs.filter((x) => x.kind === 'sql' && x !== last);
  const label = (x) => x.connName + (x.n > 1 ? ' #' + x.n : '');
  ta.onkeydown = (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    if (e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); write(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (last) insertSaved(now(), last); else newConsoleWith(now()); }
  };
  const bar = el('div', { className: 'sv-bar' }, save, undo, el('span', { className: 'sv-gap' }),
    ...(last ? [btn(`↧ ${label(last)} 에 넣기`, () => insertSaved(now(), last), '콘솔의 커서 자리에 넣는다 (⌘/Ctrl+Enter)'), ...rest.map((x) => btn(`↧ ${label(x)}`, () => insertSaved(now(), x)))] : []),
    btn('새 콘솔로 열기', () => newConsoleWith(now())),
    btn('SQL 복사', () => copy(ta.value, 'SQL 복사됨')),
    btn('이름·설명·태그…', () => savedDialog({ ...now(), from: q.path }, (n) => { sqDraft(q.path, null); retargetSaved(q.path, n.path); t.q = n; renderAll(); })));
  const info = [q.conn, q.desc, q.tags.length && '#' + q.tags.join(' #'), q.tables.length && '테이블: ' + q.tables.join(', ')].filter(Boolean).join(' · ');
  plainInput(ta); paint();
  return el('div', { className: 'sv' }, el('div', { className: 'sv-top' }, bar, el('div', { className: 'sv-info', textContent: info })), el('div', { className: 'ed' }, pre, ta));
}
function retargetSaved(from, to) {   // 옮기거나 이름을 바꾼 뒤: 열린 콘솔이 가리키는 파일도 따라간다
  for (const t of state.tabs) if (t.saved && (t.saved === from || t.saved.startsWith(from + '/'))) { t.saved = to + t.saved.slice(from.length); consPut(t); }
  const v = tabOf('@q'); if (v && (v.q.path === from || v.q.path.startsWith(from + '/'))) v.q = { ...v.q, path: to + v.q.path.slice(from.length) };
}
const sqApi = async (fn) => { try { await fn(); } catch (e) { toast(e.message); } await loadSaved(); };
const moveSaved = (path, folder) => sqApi(async () => { const r = await api('POST', 'db/saved/move', {}, { path, folder }); retargetSaved(r.from, r.to); });
const fmtAgo = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? '방금' : s < 3600 ? `${Math.floor(s / 60)}분 전` : s < 86400 ? `${Math.floor(s / 3600)}시간 전` : `${Math.floor(s / 86400)}일 전`; };
function savedTip(q) {
  const st = q.stats;
  return [q.name + `  [${q.conn}]`, q.desc, q.tags.length && '#' + q.tags.join(' #'), '', q.tables.length && '테이블: ' + q.tables.join(', '), q.uses.length && '쓰는 컬럼: ' + q.uses.join(', '), q.columns.length && '결과 컬럼: ' + q.columns.join(', '), q.warn && '⚠ ' + q.warn,
    st?.runs ? `실행 ${st.runs}회 · 마지막 ${fmtAgo(st.last)}${st.ok === false ? ' 실패: ' + (st.err || '') : st.rows != null ? ` · ${st.rows}${st.more ? '+' : ''}행` : ''} · ${st.ms}ms` : '아직 실행 안 함', q.path, '', '클릭: 열기(편집) · 더블클릭: 콘솔에 넣기 · 우클릭: 메뉴'].filter((x) => x !== 0 && x !== undefined && x !== null && x !== false).join('\n');
}
const sqFoldersOf = (top) => [top, ...dbq.folders.filter((f) => f.startsWith(top + '/'))];
function savedRow(q, depth, word) {
  const r = dbRow(depth, 'sq-saved' + (q.warn ? ' warn' : '') + (state.tabs.some((t) => (t.saved || t.q?.path) === q.path && t.path === state.active) ? ' sel' : ''), '', '★', '', el('span', { className: 'pv', textContent: q.desc || q.sql.replace(/\s+/g, ' ').slice(0, 120) }));
  r.querySelector('.nm').replaceChildren(...(word ? hlName(q.name, word) : [q.name]));
  if (word) r.append(el('span', { className: 'tg', textContent: q.conn }));
  r.append(el('button', { className: 'sq-act', textContent: '↧', title: '지금 콘솔의 커서 자리에 넣기', onclick: (e) => { e.stopPropagation(); insertSaved(q); }, ondblclick: (e) => e.stopPropagation() }));
  r.title = savedTip(q); r.draggable = true;
  r.ondragstart = (e) => e.dataTransfer.setData('application/x-ss-query', q.path);
  r.onclick = () => openSaved(q); r.ondblclick = () => insertSaved(q);
  r.oncontextmenu = (e) => {
    e.preventDefault();
    const rel = q.file && state.root && q.file.startsWith(state.root + '/') ? q.file.slice(state.root.length + 1) : null;
    const others = sqFoldersOf(q.path.split('/')[0]).filter((f) => f !== sqDir(q.path));
    showMenu(e.clientX, e.clientY, [
      ['지금 콘솔에 넣기', () => insertSaved(q)], ['새 콘솔로 열기', () => newConsoleWith(q)],
      ['-'],
      ['이름·설명·태그 편집…', () => savedDialog({ ...q, from: q.path }, (n) => { retargetSaved(q.path, n.path); })],
      ['복제…', () => savedDialog({ conn: q.conn, sql: q.sql, desc: q.desc, tags: q.tags, name: q.name + ' 복사본', folder: sqDir(q.path) })],
      ...(others.length ? [['폴더로 이동', null, '', others.map((f) => [f, () => moveSaved(q.path, f)])]] : []),
      ['SQL 복사', () => copy(q.sql, 'SQL 복사됨')],
      ...(rel ? [['.sql 파일 열기', () => openFile(rel)]] : []),
      ['경로 복사', () => copy(q.file, '경로 복사됨')],
      ['-'],
      ['삭제', async () => { if (!await uiConfirm(`저장된 쿼리 '${q.name}' 을(를) 삭제할까요?\n${q.file}\n(git 에 commit 되어 있으면 되돌릴 수 있습니다)`, { ok: '삭제', danger: true })) return; sqApi(async () => { await api('DELETE', 'db/saved', { path: q.path }); for (const t of state.tabs) if (t.saved === q.path) { t.saved = null; consPut(t); } if (tabOf('@q')?.q.path === q.path) await closeTab('@q'); }); }, 'danger'],
    ]);
  };
  return r;
}
async function newSavedFolder(parent) {
  const name = (await uiPrompt('새 폴더\n위치: ' + parent, '', { placeholder: '폴더 이름', ok: '만들기' }))?.trim();
  if (name) { dbq.closed.delete(parent); await sqApi(() => api('POST', 'db/saved/folder', {}, { parent, name })); }
}
function savedFolderRow(path, label, depth, count) {
  const open = !dbq.closed.has(path), conn = depth ? null : dbUi.conns.find((c) => sqSafe(c.name) === path);
  const r = dbRow(depth, 'sq-dir', open ? '▼' : '▶', depth ? '📁' : '🗄', label, el('span', { className: 'tg', textContent: count || '' }));
  const under = path.split('/').length < 3;
  if (under) r.append(el('button', { className: 'sq-act', textContent: '▢', title: '새 폴더', onclick: (e) => { e.stopPropagation(); newSavedFolder(path); } }));
  r.onclick = () => { open ? dbq.closed.add(path) : dbq.closed.delete(path); store.set('sqlClosed', [...dbq.closed]); drawSaved(); };
  r.oncontextmenu = (e) => {
    e.preventDefault();
    showMenu(e.clientX, e.clientY, [
      ...(conn ? [['새 SQL 콘솔', () => openSql(conn, '')]] : []),
      ...(under ? [['새 폴더', () => newSavedFolder(path)]] : []),
      ...(depth ? [['이름 바꾸기…', async () => { const name = (await uiPrompt('폴더 이름', label, { ok: '변경' }))?.trim(); if (name && name !== label) sqApi(async () => { const x = await api('PUT', 'db/saved/folder', {}, { path, name }); retargetSaved(x.from, x.to); }); }],
        ['삭제', () => sqApi(() => api('DELETE', 'db/saved/folder', { path })), 'danger']] : []),
      ['저장 폴더 바꾸기…', async () => { const d = await uiPrompt('저장된 쿼리 폴더 (git repo 안 권장)', dbq.dir); if (d) sqApi(() => api('PUT', 'db/saved/dir', {}, { dir: d })); }],
    ]);
  };
  const mine = (e) => e.dataTransfer.types.includes('application/x-ss-query');
  r.ondragover = (e) => { if (mine(e)) { e.preventDefault(); r.classList.add('drop'); } };
  r.ondragleave = () => r.classList.remove('drop');
  r.ondrop = (e) => { if (!mine(e)) return; e.preventDefault(); e.stopPropagation(); r.classList.remove('drop'); const from = e.dataTransfer.getData('application/x-ss-query'); if (sqDir(from) !== path) moveSaved(from, path); };
  return r;
}
function drawSaved() {
  const box = $('#dbq-list'); if (!box || $('#sql-view').hidden) return;
  dbq.closed ||= new Set(store.get('sqlClosed', []));
  $('#dbq-title').textContent = dbq.all.length ? `SQL ${dbq.all.length}` : 'SQL';
  $('#dbq-foot').textContent = sqHome(dbq.dir); $('#dbq-foot').title = dbq.dir;
  if (dbq.err) return box.replaceChildren(el('div', { className: 'dbr msg err', textContent: dbq.err }));
  if (dbq.q) {
    const w = dbq.q.toLowerCase().split(/\s+/)[0];
    return box.replaceChildren(...(dbq.items.length ? dbq.items.map((q) => savedRow(q, 0, w)) : [el('div', { className: 'dbr msg', textContent: '찾은 쿼리가 없습니다' })]));
  }
  const tops = [...new Set([...dbUi.conns.map((c) => sqSafe(c.name)), ...dbq.folders.map((f) => f.split('/')[0]), ...dbq.all.map((q) => (q.path.includes('/') ? q.path.split('/')[0] : ''))])].filter(Boolean).sort((x, y) => x.localeCompare(y, 'ko'));
  const rows = dbq.all.filter((q) => !q.path.includes('/')).map((q) => savedRow(q, 0));
  const walk = (path, label, depth) => {
    const count = dbq.all.filter((q) => q.path.startsWith(path + '/')).length;
    rows.push(savedFolderRow(path, label, depth, count));
    if (dbq.closed.has(path)) return;
    for (const f of dbq.folders.filter((x) => sqDir(x) === path).sort((x, y) => x.localeCompare(y, 'ko'))) walk(f, f.slice(path.length + 1), depth + 1);
    for (const q of dbq.all.filter((x) => sqDir(x.path) === path).sort((x, y) => x.name.localeCompare(y.name, 'ko', { numeric: true }))) rows.push(savedRow(q, depth + 1));
  };
  for (const f of tops) walk(f, dbUi.conns.find((c) => sqSafe(c.name) === f)?.name || f, 0);
  if (!dbq.all.length) rows.push(el('div', { className: 'dbr msg', textContent: 'SQL 콘솔에서 우클릭 → SQL 저장 (⌘S) 하면 여기에 모입니다' }));
  const scroll = box.scrollTop; box.replaceChildren(...rows); box.scrollTop = scroll;
}
// 저장 대화상자: v = { name, conn, desc, tags, sql, columns, from(원래 파일 — 있으면 덮어쓰기/이름 바꾸기) } → 저장한 쿼리
function savedDialog(v, onSaved) {
  return new Promise((resolve) => {
    const cur = v.from && dbq.items.find((x) => x.path === v.from);
    const name = el('input', { type: 'text', value: v.name ?? cur?.name ?? '', placeholder: '예: 일별 신규 가입자' }), desc = el('input', { type: 'text', value: v.desc ?? cur?.desc ?? '', placeholder: '무엇을 알려 주는 쿼리인지 (검색·에이전트가 읽음)' }), tags = el('input', { type: 'text', value: (v.tags ?? cur?.tags ?? []).join(', '), placeholder: '쉼표로 구분 — 예: 가입, 리텐션, 일별' });
    for (const i of [name, desc, tags]) { i.spellcheck = false; i.autocomplete = 'off'; }
    const res = el('div', { className: 'res' }), bg = el('div', { className: 'dlg-bg' });
    const save = el('button', { className: 'go', textContent: cur ? '저장 (덮어쓰기)' : '저장', style: 'background:var(--accent);color:var(--bg);border-color:var(--accent)' }), asNew = cur ? el('button', { textContent: '새로 저장' }) : null, cancel = el('button', { textContent: '취소' });
    const close = (q) => { bg.remove(); resolve(q || null); };
    const top = sqSafe(v.conn), dirs = sqFoldersOf(top), into = v.folder || (cur ? sqDir(cur.path) : top);
    const folder = el('select', {}, ...dirs.map((f) => el('option', { value: f, textContent: f }))); folder.value = dirs.includes(into) ? into : top;
    const go = async (from, force) => {
      try {
        let sql = v.sql ?? cur?.sql; const head = /^\s*--[ \t]*(.+?)[ \t]*\n/.exec(sql);
        if (head && head[1] === name.value.trim()) sql = sql.slice(head[0].length);   // 넣을 때 붙인 제목 주석은 파일에 다시 쌓지 않는다
        const q = await api('PUT', 'db/saved', {}, { name: name.value, conn: v.conn, desc: desc.value, tags: tags.value.split(',').map((x) => x.trim()).filter(Boolean), sql, columns: v.columns, from, folder: folder.value, force });
        toast(`저장됨: ${q.path}${q.tables.length ? ' · 테이블 ' + q.tables.length : ''}`); close(q); onSaved?.(q); loadSaved();
      } catch (e) {
        if (e.code === 'EXISTS' && !force) { if (await uiConfirm(e.message + '\n덮어쓸까요?', { ok: '덮어쓰기', danger: true })) return go(from, true); return; }
        res.className = 'res err'; res.textContent = e.message;
      }
    };
    save.onclick = () => go(v.from || undefined); if (asNew) asNew.onclick = () => go(undefined);
    cancel.onclick = () => close();
    bg.onmousedown = (e) => { if (e.target === bg) close(); };
    bg.onkeydown = (e) => { e.stopPropagation(); if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Escape') { e.preventDefault(); close(); } else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); save.onclick(); } };
    const fr = el('div', { className: 'fr' }, el('label', { textContent: '이름' }), name, el('label', { textContent: '설명' }), desc, el('label', { textContent: '태그' }), tags, el('label', { textContent: '연결' }), el('span', { textContent: v.conn }), ...(dirs.length > 1 ? [el('label', { textContent: '폴더' }), folder] : []));
    bg.append(el('div', { className: 'dlg sqsave' }, el('h3', { textContent: cur ? '저장된 쿼리 고치기' : '쿼리 저장' }), fr, el('pre', { textContent: v.sql ?? cur?.sql ?? '' }),
      el('div', { className: 'res', style: 'color:var(--fg2)', textContent: `${(dbq.dir || '').replace(/^\/Users\/[^/]+/, '~')}/${v.conn}/ 에 .sql 로 저장 · 쓰는 테이블·컬럼은 자동으로 기록됩니다` }), res,
      el('div', { className: 'btns' }, el('span', { className: 'sp' }), cancel, ...(asNew ? [asNew] : []), save)));
    document.body.append(bg); name.focus(); name.select();
  });
}
{
  let timer = 0;
  $('#dbq-q').oninput = () => { clearTimeout(timer); timer = setTimeout(() => { dbq.q = $('#dbq-q').value.trim(); loadSaved(); }, 120); };
  $('#dbq-q').onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && dbq.items[0]) { e.preventDefault(); if (e.metaKey || e.ctrlKey) insertSaved(dbq.items[0]); else openSaved(dbq.items[0]); }
    else if (e.key === 'Escape') { e.preventDefault(); $('#dbq-q').value = ''; dbq.q = ''; loadSaved(); }
  };
  $('#btn-dbq-check').onclick = async () => { try { const r = await api('POST', 'db/saved/check', {}, {}); toast(`자동 메타 갱신: ${r.changed}개 파일 변경`); loadSaved(); } catch (e) { toast(e.message); } };
  $('#btn-dbq-refresh').onclick = () => loadDb();
}

const dbMeta = { names: new Map(), cols: new Map() };   // 자동완성 캐시: 연결 → 테이블 이름들 / '연결:스키마.테이블' → 컬럼들
function dbNamesOf(id, again) {
  if (!dbMeta.names.has(id)) { dbMeta.names.set(id, []); api('GET', 'db/names', { id }).then((r) => { dbMeta.names.set(id, r.items); again && again(); }).catch(() => {}); }
  return dbMeta.names.get(id);
}
function dbColsOf(id, schema, table, again) {
  const k = `${id}:${schema}.${table}`;
  if (!dbMeta.cols.has(k)) { dbMeta.cols.set(k, []); api('GET', 'db/children', { id, schema, table }).then((r) => { dbMeta.cols.set(k, r.items); again && again(); }).catch(() => {}); }
  return dbMeta.cols.get(k);
}
function sqlRefs(text, names) {   // FROM / JOIN / UPDATE / INTO 뒤의 테이블 (별칭 포함)
  const refs = [], re = /\b(?:from|join|update|into)\s+([\w."`]+)(?:\s+(?:as\s+)?([A-Za-z_]\w*))?/gi; let m;
  while ((m = re.exec(text))) {
    const parts = m[1].replace(/["`]/g, '').split('.'), table = parts.pop(), schema = parts.pop();
    const hit = names.find((n) => n.name.toLowerCase() === table.toLowerCase() && (!schema || n.schema.toLowerCase() === schema.toLowerCase() || n.schema.toLowerCase().endsWith('.' + schema.toLowerCase())));
    if (hit) refs.push({ schema: hit.schema, table: hit.name, alias: m[2] && !SQL_KW.includes(m[2].toUpperCase()) ? m[2] : null });
  }
  return refs;
}
function sqlCandidates(t, text, caret, manual, again) {
  const m = /(?:([\w$"`]+)\.)?([\w$]*)$/.exec(text.slice(0, caret)), qual = m[1]?.replace(/["`]/g, ''), frag = m[2] || '';
  if (!manual && !qual && !frag) return { items: [], frag };
  const names = dbNamesOf(t.connId, again), refs = sqlRefs(text, names), f = frag.toLowerCase(), out = [];
  const ok = (s) => !f || s.toLowerCase().startsWith(f);
  const colsOf = (r) => dbColsOf(t.connId, r.schema, r.table, again).map((c) => ({ label: c.name, insert: c.name, kind: 'col', detail: `${r.alias || r.table} · ${c.dataType || ''}` }));
  if (qual) {
    const ql = qual.toLowerCase(), hit = refs.filter((r) => (r.alias || '').toLowerCase() === ql || r.table.toLowerCase() === ql);
    if (hit.length) out.push(...hit.flatMap(colsOf));
    else { const tabs = names.filter((n) => n.schema.toLowerCase() === ql); out.push(...tabs.map((n) => ({ label: n.name, insert: n.name, kind: n.type === 'view' ? 'view' : 'tbl', detail: n.schema }))); const tn = names.find((n) => n.name.toLowerCase() === ql); if (tn) out.push(...colsOf({ schema: tn.schema, table: tn.name })); }
  } else {
    out.push(...refs.flatMap(colsOf));
    out.push(...names.map((n) => ({ label: n.name, insert: n.name, kind: n.type === 'view' ? 'view' : 'tbl', detail: n.schema })));
    out.push(...SQL_KW.map((k) => ({ label: k, insert: /[a-z]/.test(frag) && frag === frag.toLowerCase() ? k.toLowerCase() : k, kind: 'kw', detail: '' })));
  }
  const seen = new Set(), items = [];
  for (const c of out) { const key = c.kind + c.label; if (seen.has(key) || !ok(c.label) || (c.label.toLowerCase() === f && c.kind !== 'col')) continue; seen.add(key); items.push(c); if (items.length >= 14) break; }
  return { items, frag };
}
function sqlStmtAt(text, pos) {   // ; 로 나뉜 여러 문장 중 커서가 있는 문장의 [start, end) — 문자열·"식별자"·$$..$$·주석 안의 ; 는 무시
  const segs = []; let s = 0, has = false, i = 0; const n = text.length;
  const cut = (e) => { segs.push({ s, e, has }); s = e + 1; has = false; };
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (c === '-' && d === '-') { const j = text.indexOf('\n', i); i = j < 0 ? n : j; continue; }
    if (c === '/' && d === '*') { const j = text.indexOf('*/', i + 2); i = j < 0 ? n : j + 2; continue; }
    if (c === "'" || c === '"' || c === '`') { has = true; let j = i + 1; while (j < n) { if (text[j] === c) { if (text[j + 1] === c) { j += 2; continue; } break; } j++; } i = j + 1; continue; }
    if (c === '$') { const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i, i + 64)); if (m && !/[A-Za-z0-9_]/.test(text[i - 1] || '')) { has = true; const j = text.indexOf(m[0], i + m[0].length); i = j < 0 ? n : j + m[0].length; continue; } }
    if (c === ';') { cut(i); i++; continue; }
    if (!/\s/.test(c)) has = true;
    i++;
  }
  cut(n);
  let k = segs.findIndex((g) => pos <= g.e);   // 세미콜론 바로 뒤의 커서는 그 앞 문장
  if (k < 0) k = segs.length - 1;
  if (!segs[k].has) { let j = k - 1; while (j >= 0 && !segs[j].has) j--; if (j < 0) { j = k + 1; while (j < segs.length && !segs[j].has) j++; } if (j < 0 || j >= segs.length) return null; k = j; }   // 빈 줄·주석 위면 앞 문장 (없으면 다음 문장)
  return { start: segs[k].s, end: segs[k].e, n: segs.filter((g) => g.has).length };   // n: 내용이 있는 문장 수
}
function caretXY(ta, pos) {   // textarea 안의 커서 위치(픽셀)를 거울 요소로 계산
  const d = document.createElement('div'), cs = getComputedStyle(ta);
  for (const p of ['fontFamily', 'fontSize', 'lineHeight', 'letterSpacing', 'tabSize', 'paddingTop', 'paddingLeft', 'paddingRight', 'paddingBottom', 'whiteSpace', 'boxSizing']) d.style[p] = cs[p];
  Object.assign(d.style, { position: 'absolute', visibility: 'hidden', top: '0', left: '-9999px', width: ta.clientWidth + 'px' });
  d.textContent = ta.value.slice(0, pos); const sp = document.createElement('span'); sp.textContent = '​'; d.append(sp); document.body.append(d);
  const r = { x: sp.offsetLeft - ta.scrollLeft, y: sp.offsetTop - ta.scrollTop, h: parseFloat(cs.lineHeight) || 18 }; d.remove(); return r;
}
function openSql(c, sql, run, meta, n) {   // n: 콘솔 번호를 지정해 다시 열기 (콘솔 목록에서)
  const pathOf = (k) => `@sql/${c.id}/${k}`;
  if (n === undefined) { n = 1; if (sql !== undefined) while (tabOf(pathOf(n)) || consList().some((x) => x.path === pathOf(n))) n++; }   // 같은 연결의 콘솔 1 은 재사용하고, 쿼리를 들고 열면 새 콘솔
  const p = pathOf(n), saved = consList().find((x) => x.path === p); let t = tabOf(p);
  if (!t) { t = { path: p, kind: 'sql', connId: c.id, connName: c.name, readOnly: c.readOnly, n, content: '', orig: '', mtime: 0, mode: 'view', sql: sql ?? saved?.sql ?? store.get('sql:' + c.id, ''), res: null, limit: store.get('sqlLimit', 1000), running: false, meta: meta || saved?.meta || null, saved: (sql === undefined && saved?.saved) || null, pend: new Map() }; state.tabs.push(t); }
  else if (sql !== undefined) { t.sql = sql; if (meta) t.meta = meta; }
  consPut(t);
  state.active = p; state.selected = p; renderAll();
  if (t.dom) { const ta = t.dom.querySelector('textarea'); ta.value = t.sql; ta.dispatchEvent(new Event('input')); }
  if (run && t.run) t.run();
}
function sqlView(t) {
  if (t.dom) { requestAnimationFrame(() => t.restoreScroll?.()); return t.dom; }
  const ta = el('textarea', { className: 'editor hlon', value: t.sql, spellcheck: false, placeholder: 'SELECT …   (⌘/Ctrl+Enter: 커서가 있는 문장 실행 — ; 로 구분 · 선택하면 선택한 부분만 · Ctrl+Space: 자동완성)' });
  const pre = el('pre', { className: 'hl', ariaHidden: 'true' });
  const paint = () => { pre.innerHTML = highlight('sql', ta.value) + '\n'; pre.scrollTop = ta.scrollTop; pre.scrollLeft = ta.scrollLeft; };
  // ── 문장 블록 표시 (글자 뒤 레이어): 커서가 있는 문장(여러 문장일 때 옅게) · 실행 중/끝난 문장(진하게).
  //    선택 영역으로 보여 주지 않는다 — 실행 직후 이어 치던 글자가 선택된 문장 전체를 덮어써 SQL 이 지워졌다
  const mk = el('pre', { className: 'mk', ariaHidden: 'true' });
  let mark = null, cur = null, markTimer = 0, prevVal = ta.value, mkKey = '';   // mark/cur: { a, b, kind: run|ok|err|cur }
  const trimRange = (a, b) => { const v = ta.value; while (a < b && /\s/.test(v[a])) a++; while (b > a && /\s/.test(v[b - 1])) b--; return a < b ? { a, b } : null; };
  const paintMk = () => {
    const m = mark || cur, v = ta.value, key = m ? `${m.a}:${m.b}:${m.kind}:${v.length}` : '';
    if (key !== mkKey || (m && mk.textContent.length !== v.length + 1)) {
      mkKey = key;
      if (!m) mk.textContent = '';
      else {
        const ls = m.a > 0 ? v.lastIndexOf('\n', m.a - 1) + 1 : 0, nl = v.indexOf('\n', m.b), le = nl < 0 ? v.length : nl + 1;   // 문장이 걸친 줄 전체를 블록으로
        mk.innerHTML = escHtml(v.slice(0, ls)) + `<span class="blk ${m.kind}">` + escHtml(v.slice(ls, m.a)) + '<mark>' + escHtml(v.slice(m.a, m.b)) + '</mark>' + escHtml(v.slice(m.b, le)) + '</span>' + escHtml(v.slice(le)) + '\n';
      }
    }
    mk.scrollTop = ta.scrollTop; mk.scrollLeft = ta.scrollLeft;
  };
  const curUpd = () => {   // 커서가 있는 문장 — 문장이 둘 이상이고 선택이 없을 때만
    let c = null;
    if (!mark && document.activeElement === ta && ta.selectionStart === ta.selectionEnd) { const at = sqlStmtAt(ta.value, ta.selectionStart); const r = at && at.n > 1 && trimRange(at.start, at.end); if (r) c = { ...r, kind: 'cur' }; }
    cur = c; paintMk();
  };
  const setMark = (m, ms) => { clearTimeout(markTimer); mark = m; if (m && ms) markTimer = setTimeout(() => { mark = null; curUpd(); }, ms); if (!m) curUpd(); else paintMk(); };
  const shiftMark = (m, old, v) => {   // 편집에 맞춰 블록 위치를 옮긴다 — 블록 앞 편집은 밀고, 뒤는 그대로, 블록 안 편집은 (실행 중이 아니면) 지운다
    if (!m) return m;
    const L = Math.min(old.length, v.length); let p = 0; while (p < L && old[p] === v[p]) p++;
    let s = 0; while (s < L - p && old[old.length - 1 - s] === v[v.length - 1 - s]) s++;
    const d = v.length - old.length;
    if (old.length - s <= m.a) return { ...m, a: m.a + d, b: m.b + d };
    if (p >= m.b) return m;
    return m.kind === 'run' ? { ...m, b: Math.max(m.a, m.b + d) } : null;
  };
  const lineOf = (pos) => { let n = 1; for (let i = ta.value.indexOf('\n'); i >= 0 && i < pos; i = ta.value.indexOf('\n', i + 1)) n++; return n; };
  ta.onscroll = () => { pre.scrollTop = mk.scrollTop = ta.scrollTop; pre.scrollLeft = mk.scrollLeft = ta.scrollLeft; closeAc(); };
  const onSelChange = () => { if (!box.isConnected) return; if (document.activeElement === ta) curUpd(); };
  document.addEventListener('selectionchange', onSelChange);
  ta.addEventListener('focus', curUpd); ta.addEventListener('blur', () => { cur = null; paintMk(); });
  const edwrap = el('div', { className: 'sq-edwrap' }, el('div', { className: 'ed' }, mk, pre, ta));
  const out = el('div', { className: 'sq-res' }), st = el('span', { className: 'st' });
  const go = el('button', { className: 'go', textContent: '▶ 실행', title: '실행 (⌘/Ctrl+Enter)' }), stop = el('button', { textContent: '■ 취소', hidden: true });
  const saveBtn = el('button', { textContent: '☆ 저장', title: '커서가 있는 문장(또는 선택)을 저장된 쿼리로 (⌘/Ctrl+S) — DB 패널·ss db q search 로 찾을 수 있다' }), savedLbl = el('span', { className: 'saved' });
  const paintSaved = () => { const q = t.saved && dbq.items.find((x) => x.path === t.saved); savedLbl.textContent = t.saved ? '★ ' + (q?.name || t.saved.replace(/^.*\//, '').replace(/\.sql$/, '')) : ''; savedLbl.title = t.saved ? `저장된 쿼리: ${t.saved}\n⌘S: 이 쿼리에 덮어쓰기` : ''; saveBtn.textContent = t.saved ? '★ 저장' : '☆ 저장'; };
  t.paintSaved = paintSaved;
  const saveQuery = async () => {
    if (!dbq.all.length) await loadSaved();
    const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd), at = sel.trim() ? null : sqlStmtAt(ta.value, ta.selectionStart);
    const r = sel.trim() ? trimRange(ta.selectionStart, ta.selectionEnd) : at ? trimRange(at.start, at.end) : null;
    if (!r) return toast('저장할 SQL 이 없습니다');
    const sql = ta.value.slice(r.a, r.b), norm = (s) => s.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/[\s;]+$/, '').replace(/\s+/g, ' ').trim().toLowerCase();
    const columns = t.res?.columns?.length && t.lastSql && norm(t.lastSql) === norm(sql) ? t.res.columns : undefined;   // 방금 실행한 문장이면 결과 컬럼도 같이
    setMark({ ...r, kind: 'cur' });
    // 콘솔 하나에 쿼리가 여러 개일 수 있다: 제목 주석이 같은 것, 또는 문장이 하나뿐인 콘솔일 때만 덮어쓰기로 연다
    const title = /^\s*--[ \t]*(.+?)[ \t]*(?:\n|$)/.exec(sql)?.[1];
    const mine = title && dbq.all.find((x) => x.name === title && x.conn.toLowerCase() === t.connName.toLowerCase());
    const from = mine ? mine.path : sqlStmtAt(ta.value, 0)?.n === 1 ? t.saved : null;
    savedDialog({ conn: t.connName, sql, columns, from, name: from ? undefined : title }, (q) => { t.saved = q.path; consPut(t); paintSaved(); }).finally(() => { setMark(null); ta.focus(); });
  };
  // ── 저장한 SQL 을 커서 자리에 넣기: 쓰던 문장은 쪼개지 않고, 앞뒤를 ; 로 나눈다
  const insertQuery = (q) => {
    const v = ta.value, p = ta.selectionEnd, ls = p ? v.lastIndexOf('\n', p - 1) + 1 : 0, nl = v.indexOf('\n', p), le = nl < 0 ? v.length : nl;
    let at = ls;
    if (v.slice(ls, le).trim()) {
      const s = sqlStmtAt(v, p); at = le;
      if (s) { const e = v[s.end] === ';' ? s.end + 1 : s.end, n = v.indexOf('\n', e), eol = n < 0 ? v.length : n; at = /^\s*(--.*)?$/.test(v.slice(e, eol)) ? eol : e; }
    }
    const head = v.slice(0, at).replace(/\s+$/, ''), tail = v.slice(at).replace(/^\s+/, '');
    const code = head.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
    const semi = code && !code.endsWith(';') ? (head.slice(head.lastIndexOf('\n') + 1).includes('--') ? '\n;' : ';') : '';
    const body = q.sql.trim().replace(/;\s*$/, ''), title = body.startsWith(`-- ${q.name}\n`) ? '' : `-- ${q.name}\n`;
    const block = title + body + (body.slice(body.lastIndexOf('\n') + 1).includes('--') ? '\n;' : ';');
    const text = semi + (head ? '\n\n' : '') + block + (tail ? '\n\n' : '\n'), start = head.length + semi.length + (head ? 2 : 0);
    ta.focus(); ta.setSelectionRange(head.length, v.length - tail.length); document.execCommand('insertText', false, text);
    ta.setSelectionRange(start + title.length, start + title.length); closeAc();
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 18, y = (lineOf(start) - 1) * lh;
    if (y < ta.scrollTop || y + lh * 4 > ta.scrollTop + ta.clientHeight) ta.scrollTop = Math.max(0, y - lh * 2);
    ta.onscroll(); setMark({ a: start, b: start + block.length, kind: 'ok' }, 1200);
    if (q.conn.toLowerCase() !== t.connName.toLowerCase()) toast(`다른 연결(${q.conn})에서 저장한 쿼리입니다`);
  };
  t.insertSaved = insertQuery;
  let pick = null;
  const closePick = () => { if (!pick) return; document.removeEventListener('mousedown', pick.out, true); pick.box.remove(); pick = null; };
  t.closePick = closePick;
  const openPick = async () => {
    if (pick) return closePick();
    closeAc();
    const inp = el('input', { type: 'text', placeholder: '저장한 SQL 찾기 — 이름·태그·테이블·SQL', spellcheck: false, autocomplete: 'off' });
    const ls = el('div', { className: 'ls' }), pv = el('pre'), box2 = el('div', { className: 'sq-pick' }, inp, ls, pv, el('div', { className: 'hn', textContent: '↑↓ 고르기 · Enter 커서 자리에 넣기 · ⌘/Ctrl+Enter 넣고 실행 · Esc 닫기' }));
    const me = pick = { box: box2, items: [], sel: 0, seq: 0, out: (e) => { if (!box2.contains(e.target)) closePick(); } };
    const paintSel = () => { [...ls.children].forEach((x, i) => x.classList.toggle('sel', i === me.sel)); ls.children[me.sel]?.scrollIntoView({ block: 'nearest' }); pv.textContent = me.items[me.sel]?.sql || ''; };
    const choose = (run) => { const q = me.items[me.sel]; if (!q) return; closePick(); insertQuery(q); if (run) t.run(); };
    const load = async () => {
      const my = ++me.seq; let r;
      try { r = await api('GET', 'db/saved', inp.value.trim() ? { q: inp.value.trim() } : {}); } catch (e) { toast(e.message); return; }
      if (pick !== me || my !== me.seq) return;
      const here = (q) => (q.conn.toLowerCase() === t.connName.toLowerCase() ? 0 : 1);
      me.items = r.items.sort((x, y) => here(x) - here(y)); me.sel = 0;   // 이 연결의 것 먼저
      ls.replaceChildren(...(me.items.length ? me.items.map((q, i) => el('div', { className: 'it', onclick: () => { me.sel = i; choose(false); }, onmousemove: () => { if (me.sel !== i) { me.sel = i; paintSel(); } } }, el('span', { textContent: '★ ' + q.name }), el('span', { className: 'd', textContent: (here(q) ? q.conn + ' · ' : '') + (sqDir(q.path).split('/').slice(1).join('/') || q.desc || '') }))) : [el('div', { className: 'it', textContent: inp.value.trim() ? '찾은 쿼리가 없습니다' : '저장한 쿼리가 없습니다 (⌘S 로 저장)' })]));
      paintSel();
    };
    inp.oninput = load;
    inp.onkeydown = (e) => {
      e.stopPropagation(); if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (me.items.length) { me.sel = (me.sel + (e.key === 'ArrowDown' ? 1 : -1) + me.items.length) % me.items.length; paintSel(); } }
      else if (e.key === 'Enter') { e.preventDefault(); choose(e.metaKey || e.ctrlKey); }
      else if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j')) { e.preventDefault(); closePick(); ta.focus(); }
    };
    document.body.append(box2);
    const rc = ta.getBoundingClientRect(), c = caretXY(ta, ta.selectionStart), below = rc.top + Math.max(0, Math.min(c.y, ta.clientHeight)) + c.h + 4;
    box2.style.left = Math.max(4, Math.min(innerWidth - box2.offsetWidth - 8, rc.left + c.x)) + 'px';
    box2.style.top = Math.max(4, Math.min(below, innerHeight - 390)) + 'px';
    document.addEventListener('mousedown', me.out, true);
    inp.focus(); load();
  };
  // 우클릭은 선택을 바꾸지 않는다: 잡아 둔 블록은 블록 옆 빈 곳을 눌러도 유지하고 (풀리면 문장 전체가 저장됐다), 선택이 없을 때 브라우저가 단어를 잡으면 커서 자리로 되돌린다
  let preSel = null;
  ta.addEventListener('mousedown', (e) => { if (e.button === 2 || (state.platform === 'darwin' && e.ctrlKey)) preSel = [ta.selectionStart, ta.selectionEnd]; });
  ta.addEventListener('contextmenu', (e) => {
    e.preventDefault(); e.stopPropagation(); closeAc(); closePick();
    if (preSel && preSel[0] !== preSel[1]) ta.setSelectionRange(preSel[0], preSel[1]);
    else if (preSel && ta.selectionStart !== ta.selectionEnd) ta.setSelectionRange(ta.selectionStart, ta.selectionStart);
    preSel = null; ta.focus();
    const has = ta.selectionEnd > ta.selectionStart, M = IS_MAC ? '⌘' : 'Ctrl+';
    showMenu(e.clientX, e.clientY, [
      [`SQL 저장…\t${M}S`, saveQuery], [`저장한 SQL 넣기…\t${M}J`, openPick], [`${has ? '선택 실행' : '이 문장 실행'}\t${M}↵`, () => t.run()],
      ['-'],
      ['잘라내기', () => editCmd(ta, 'cut'), has ? '' : 'disabled'], ['복사', () => editCmd(ta, 'copy'), has ? '' : 'disabled'],
      ['붙여넣기', () => editCmd(ta, 'paste')], ['전체 선택', () => editCmd(ta, 'selectAll')],
    ]);
  });
  saveBtn.onclick = saveQuery;
  const lim = el('select', { title: '한 쪽에 가져올 행 수 (SELECT 에 자동으로 LIMIT/OFFSET 적용)' }, ...[50, 100, 500, 1000, 5000, 20000].map((n) => el('option', { value: n, textContent: n.toLocaleString() + '행/쪽' }))); lim.value = String(t.limit); lim.onchange = () => { t.limit = Number(lim.value); store.set('sqlLimit', t.limit); };

  // ── 자동완성
  let ac = null;   // { box, items, sel, frag }
  const closeAc = () => { if (ac) { ac.box.remove(); ac = null; } };
  t.closeAc = closeAc;   // 탭을 닫거나 다른 탭으로 넘어갈 때도 닫는다 (포커스된 textarea 가 떼어지면 blur 가 오지 않아 팝업이 화면에 남는다)
  const acApply = (c) => {
    const frag = ac.frag; closeAc(); ta.focus();
    ta.setSelectionRange(ta.selectionStart - frag.length, ta.selectionStart); document.execCommand('insertText', false, c.insert);
  };
  const acShow = (manual) => {
    if (ta.selectionStart !== ta.selectionEnd) return closeAc();
    const again = () => { if (document.activeElement === ta) acShow(manual); };
    const { items, frag } = sqlCandidates(t, ta.value, ta.selectionStart, manual, again);
    if (!items.length) return closeAc();
    const prevSel = ac && ac.items.length === items.length ? ac.sel : 0; closeAc();
    const box = el('div', { className: 'ac' }); ac = { box, items, sel: prevSel, frag };
    items.forEach((c, i) => { const r = el('div', { className: 'it' + (i === ac.sel ? ' sel' : '') }, el('span', { className: 'k k-' + c.kind, textContent: { col: '▪', tbl: '▦', view: '👁', kw: 'k' }[c.kind] }), el('span', { className: 'l', textContent: c.label }), el('span', { className: 'd', textContent: c.detail })); r.onmousedown = (e) => { e.preventDefault(); acApply(c); }; box.append(r); });
    document.body.append(box);
    const r = ta.getBoundingClientRect(), p = caretXY(ta, ta.selectionStart - frag.length);
    box.style.left = Math.max(4, Math.min(window.innerWidth - box.offsetWidth - 8, r.left + p.x)) + 'px';
    const below = r.top + p.y + p.h + 2; box.style.top = (below + box.offsetHeight > window.innerHeight - 8 ? Math.max(4, r.top + p.y - box.offsetHeight - 2) : below) + 'px';
  };
  const acMove = (d) => { ac.sel = (ac.sel + d + ac.items.length) % ac.items.length; [...ac.box.children].forEach((e, i) => e.classList.toggle('sel', i === ac.sel)); ac.box.children[ac.sel].scrollIntoView({ block: 'nearest' }); };

  // ── 결과 그리드 (+ 셀 편집)
  const editable = () => !!t.meta && !t.readOnly && t.lastSql === t.meta.sql && t.pk && t.pk.length && t.res && t.pk.every((k) => t.res.columns.includes(k));
  const pend = () => t.pend;
  const apply = el('button', { textContent: '변경 적용', hidden: true }), revert = el('button', { textContent: '되돌리기', hidden: true }), hint = el('span', { className: 'st', hidden: true });
  const prev = el('button', { textContent: '◀', title: '이전 쪽' }), next = el('button', { textContent: '▶', title: '다음 쪽' }), total = el('button', { textContent: '총 행 수', title: '전체 행 수 세기 (count(*))' }), pager = el('span', { className: 'pg', hidden: true }, prev, next, total);
  const paintPager = () => {
    const r = t.res, on = !!r && r.columns.length && (r.paged || r.offset > 0); pager.hidden = !on; if (!on) return;
    prev.disabled = t.running || !r.offset; next.disabled = t.running || !r.hasMore;
    total.textContent = t.total != null ? `총 ${t.total.toLocaleString()}행 · ${Math.max(1, Math.ceil(t.total / t.limit)).toLocaleString()}쪽` : '총 행 수'; total.disabled = t.total != null;
  };
  prev.onclick = () => t.run((t.page || 0) - 1); next.onclick = () => t.run((t.page || 0) + 1);
  total.onclick = async () => { total.disabled = true; total.textContent = '세는 중…'; try { t.total = (await api('POST', 'db/count', {}, { id: t.connId, sql: t.lastSql })).count; } catch (e) { toast(e.message); } paintPager(); };
  const paintEdits = () => { paintPager(); const n = pend().size; apply.hidden = revert.hidden = !n; apply.textContent = `변경 ${n}건 적용`; hint.hidden = !editable() || !!n; hint.textContent = '✎ 셀을 더블클릭해 수정'; };
  const cell = (v, ri, ci) => {
    const key = ri + ':' + ci, ch = pend().get(key), val = ch ? ch.value : v, td = el('td');
    if (val === null) { td.className = 'nl'; td.textContent = 'NULL'; } else { const x = String(val); td.textContent = x.length > 300 ? x.slice(0, 300) + '…' : x; if (x.length > 60) td.title = x.slice(0, 2000); if (typeof val === 'number') td.className = 'nu'; }
    if (ch) td.classList.add('dirty');
    td.dataset.r = ri; td.dataset.c = ci; return td;
  };
  const setCell = (ri, ci, value) => {
    const orig = t.res.rows[ri][ci], key = ri + ':' + ci;
    if (value === (orig === null ? null : orig) || (value !== null && orig !== null && String(orig) === value) || (orig === null && value === '')) pend().delete(key); else pend().set(key, { row: ri, col: ci, value });
    drawGrid();
  };
  const editCell = (td) => {
    if (!editable()) return; const ri = +td.dataset.r, ci = +td.dataset.c, ch = pend().get(ri + ':' + ci), cur = ch ? ch.value : t.res.rows[ri][ci];
    const inp = el('input', { type: 'text', value: cur === null ? '' : String(cur), placeholder: 'NULL' }); td.className = 'ed'; td.replaceChildren(inp); inp.focus(); inp.select();
    let done = false; const fin = (ok) => { if (done) return; done = true; if (ok) setCell(ri, ci, inp.value); else drawGrid(); };
    inp.onkeydown = (e) => { if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Enter') { e.preventDefault(); fin(true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fin(false); } e.stopPropagation(); };
    inp.onblur = () => fin(true);
  };
  const drawGrid = () => {
    const r = t.res; paintEdits(); if (!r) return;
    if (!r.columns.length) { out.replaceChildren(el('div', { className: 'msg', textContent: `✓ 실행 완료${r.affected != null ? ` — ${r.affected}행 영향` : ''}` })); return; }
    const tbl = el('table', { className: 'grid' + (editable() ? ' editable' : '') }, el('thead', {}, el('tr', {}, el('th', { textContent: '#' }), ...r.columns.map((c) => el('th', { textContent: c, title: t.pk?.includes(c) ? 'PK' : '' })))));
    const body = el('tbody'); r.rows.forEach((row, ri) => body.append(el('tr', {}, el('td', { className: 'rn', textContent: (r.offset || 0) + ri + 1 }), ...row.map((v, ci) => cell(v, ri, ci))))); tbl.append(body);
    tbl.ondblclick = (e) => { const td = e.target.closest('td[data-c]'); if (td) editCell(td); };
    tbl.oncontextmenu = (e) => {
      const td = e.target.closest('td[data-c]'); if (!td) return; e.preventDefault();
      const ri = +td.dataset.r, ci = +td.dataset.c, v = pend().get(ri + ':' + ci)?.value ?? r.rows[ri][ci];
      showMenu(e.clientX, e.clientY, [['값 복사', () => copy(v === null ? '' : String(v), '값 복사됨')], ['행을 JSON 으로 복사', () => copy(JSON.stringify(Object.fromEntries(r.columns.map((c, i) => [c, r.rows[ri][i]])), null, 2), 'JSON 복사됨')],
        ...(editable() ? [['셀 편집', () => editCell(td)], ['NULL 로 설정', () => setCell(ri, ci, null)]] : [])]);
    };
    out.replaceChildren(r.rows.length ? tbl : el('div', { className: 'msg', textContent: `결과 없음 (${r.columns.join(', ')})` }));
  };
  const show = (r) => { t.res = r; t.pend = new Map(); drawGrid(); };
  const paintBtns = () => { go.disabled = t.running; stop.hidden = !t.running; paintPager(); };
  t.run = async (page) => {   // page 가 없으면 새 실행(편집기의 SQL, 1쪽), 있으면 같은 SQL 의 그 쪽
    if (t.running || t.asking) return; closeAc();
    t.asking = true; try { return await runSql(page); } finally { t.asking = false; }   // 확인 창이 떠 있는 동안 다시 실행하지 않는다
  };
  let ranAt = 0;
  const runSql = async (page) => {
    if (pend().size && !await uiConfirm('적용하지 않은 셀 변경이 있습니다. 버리고 계속할까요?', { ok: '버리고 계속', danger: true })) return;
    let sql, where = '';
    if (page === undefined) {
      const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd), at = sel.trim() ? null : sqlStmtAt(ta.value, ta.selectionStart);   // 선택이 없으면 커서가 있는 문장만
      const r = sel.trim() ? trimRange(ta.selectionStart, ta.selectionEnd) : at ? trimRange(at.start, at.end) : null;
      sql = r ? ta.value.slice(r.a, r.b) : ''; page = 0;
      t.sql = ta.value; consPut(t);
      if (!sql) return;
      setMark({ ...r, kind: 'run' });   // 확인 창이 뜨면 무엇을 실행할지 블록으로 보인다
      const l0 = lineOf(r.a), l1 = lineOf(r.b); where = l0 === l1 ? `${l0}행` : `${l0}–${l1}행`;
      if (!t.readOnly && (!READ_SQL.test(sql) || withWrites(sql)) && !await uiConfirm('데이터를 변경할 수 있는 쿼리입니다. 실행할까요?\n\n' + sql.slice(0, 300), { ok: '실행', danger: true })) { setMark(null); return; }
      t.total = null;
    } else sql = t.lastSql;
    t.running = true; t.lastSql = sql; paintBtns(); st.className = 'st'; st.textContent = where ? `실행 중… (편집기 ${where})` : '실행 중…';
    const done = (ok) => { if (mark && mark.kind === 'run') setMark({ ...mark, kind: ok ? 'ok' : 'err' }, ok ? 1500 : 5000); };
    try {
      if (t.meta && !t.pk && !t.readOnly) { try { t.pk = (await api('GET', 'db/keys', { id: t.connId, schema: t.meta.schema, table: t.meta.table })).pk; } catch { t.pk = []; } }
      const r = await api('POST', 'db/query', {}, { id: t.connId, sql, limit: t.limit, offset: page * t.limit }); t.page = page; show(r);
      done(true);
      st.className = 'st ok'; st.textContent = (where ? `편집기 ${where} · ` : '') + (r.columns.length ? `${r.rows.length ? `${(r.offset + 1).toLocaleString()}–${(r.offset + r.rows.length).toLocaleString()}행` : '0행'}${r.hasMore && !r.paged ? ' (잘림 · 페이징 불가)' : ''} · ${r.ms}ms` : `완료 · ${r.ms}ms`);
      if (t.meta && !t.readOnly && t.pk && !t.pk.length) { hint.hidden = false; hint.textContent = 'PK 가 없어 편집할 수 없습니다'; }
    } catch (e) {
      done(false);
      st.className = 'st err'; st.textContent = where ? `오류 (편집기 ${where})` : '오류'; out.replaceChildren(el('div', { className: 'msg err', textContent: e.message })); t.res = null; paintEdits();
      if (e.code === 'NO_DRIVER') { const c = dbUi.conns.find((x) => x.id === t.connId); if (c) { const b = el('button', { textContent: '드라이버 설치 후 다시 실행' }); b.onclick = async () => { b.disabled = true; b.textContent = '설치 중…'; try { await api('POST', 'db/driver', {}, { kind: c.kind }); loadDb(); t.running = false; t.run(); } catch (er) { toast(er.message); b.disabled = false; } }; out.append(b); } }
    }
    t.running = false; ranAt = Date.now(); paintBtns();
  };
  go.onclick = () => t.run();
  stop.onclick = async () => { try { const r = await api('POST', 'db/cancel', {}, { id: t.connId }); if (!r.ok) toast(r.note || '취소할 쿼리가 없습니다'); } catch (e) { toast(e.message); } };
  revert.onclick = () => { t.pend = new Map(); drawGrid(); };
  apply.onclick = async () => {
    if (!editable() || !pend().size) return;
    const rows = new Map(); for (const ch of pend().values()) { if (!rows.has(ch.row)) rows.set(ch.row, { pk: Object.fromEntries(t.pk.map((k) => [k, t.res.rows[ch.row][t.res.columns.indexOf(k)]])), set: {} }); rows.get(ch.row).set[t.res.columns[ch.col]] = ch.value; }
    if (!await uiConfirm(`${t.connName}.${t.meta.table}: ${pend().size}개 셀(${rows.size}행)을 UPDATE 합니다. 한 트랜잭션으로 적용되고, 한 행이라도 1행이 아니면 전부 취소됩니다.`)) return;
    apply.disabled = true;
    try { const r = await api('POST', 'db/update', {}, { id: t.connId, schema: t.meta.schema, table: t.meta.table, changes: [...rows.values()] }); toast(`${r.applied}행 수정됨`); t.pend = new Map(); await t.run(t.page || 0); }
    catch (e) { st.className = 'st err'; st.textContent = e.message.slice(0, 120); toast(e.message); }
    apply.disabled = false;
  };

  // ── 기록
  const histBtn = el('button', { textContent: '기록', title: '이 연결에서 실행한 쿼리 (최근 순)' });
  let hist = null;
  const closeHist = () => { if (hist) { hist.remove(); hist = null; } };
  const loadHist = async (q) => {
    let items = []; try { items = (await api('GET', 'db/history', { id: t.connId, limit: 100, ...(q ? { q } : {}) })).items; } catch (e) { toast(e.message); }
    const list = hist.querySelector('.hl-list'); if (!list) return;
    list.replaceChildren(...(items.length ? items.map((h) => {
      const row = el('div', { className: 'hi' + (h.ok ? '' : ' bad'), title: h.sql.slice(0, 1500) + (h.err ? '\n\n⚠ ' + h.err : '') }, el('div', { className: 'hs', textContent: h.sql.replace(/\s+/g, ' ').trim().slice(0, 200) }), el('div', { className: 'hm', textContent: `${h.ok ? '✓' : '✗'} ${new Date(h.t).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · ${h.ms}ms${h.rows != null ? ' · ' + h.rows + '행' : ''}${h.src && h.src !== 'ui' ? ' · ' + h.src : ''}` }));
      row.onclick = () => { closeHist(); insertQuery({ name: '기록 ' + new Date(h.t).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }), sql: h.sql, conn: t.connName }); };   // 쓰던 SQL 은 두고 커서 자리에 넣는다
      return row;
    }) : [el('div', { className: 'hi', textContent: '기록이 없습니다' })]));
  };
  histBtn.onclick = (e) => {
    e.stopPropagation(); if (hist) return closeHist();
    const q = el('input', { type: 'text', placeholder: '검색…' }); q.oninput = () => loadHist(q.value.trim());
    hist = el('div', { className: 'sq-hist' }, q, el('div', { className: 'hl-list' }), el('div', { className: 'hn', textContent: '클릭: 커서 자리에 넣기 · Esc: 닫기 · 읽기 전용 연결에서 쓰기 쿼리는 실행되지 않습니다' }));
    hist.onclick = (ev) => ev.stopPropagation(); hist.onkeydown = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeHist(); ta.focus(); } }; box.append(hist); q.focus(); loadHist('');
  };

  ta.addEventListener('input', () => { t.sql = ta.value; consPut(t); paint(); mark = shiftMark(mark, prevVal, ta.value); prevVal = ta.value; if (!mark) clearTimeout(markTimer); curUpd(); if (document.activeElement === ta) acShow(false); });
  ta.addEventListener('ss:sync', () => { paint(); mark = null; prevVal = ta.value; curUpd(); closeAc(); });
  ta.addEventListener('blur', () => setTimeout(closeAc, 120)); keepLeftOnMultiSel(ta);
  ta.addEventListener('click', closeAc);
  // 실행하면서 습관처럼 누른 Enter·타이핑이 SQL 을 바꾸지 않게: 실행 중과 실행 시작·끝 1초 동안 Enter 는 무시, 선택 영역을 덮어쓰는 입력도 무시 (선택해 실행하면 선택이 남아 있다)
  ta.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); saveQuery(); return; }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') { e.preventDefault(); e.stopPropagation(); openPick(); return; }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); ranAt = Date.now(); t.run(); return; }
    if ((t.running || Date.now() - ranAt < 1000) && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'Enter' || (ta.selectionStart !== ta.selectionEnd && (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Process' || e.isComposing)))) { e.preventDefault(); return; }
    if (e.ctrlKey && e.code === 'Space') { e.preventDefault(); acShow(true); return; }
    if (ac && !e.isComposing && e.keyCode !== 229) {
      if (e.key === 'ArrowDown') { e.preventDefault(); ac.picked = true; return acMove(1); }
      if (e.key === 'ArrowUp') { e.preventDefault(); ac.picked = true; return acMove(-1); }
      if (e.key === 'Tab' || (e.key === 'Enter' && ac.picked)) { e.preventDefault(); return acApply(ac.items[ac.sel]); }   // 그냥 친 Enter 는 줄바꿈 (후보로 바뀌지 않게)
      if (e.key === 'Enter' || /^(ArrowLeft|ArrowRight|Home|End|PageUp|PageDown)$/.test(e.key)) closeAc();
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return closeAc(); }
    }
    if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); document.execCommand('insertText', false, '  '); }
  });
  const csvBtn = el('button', { textContent: 'CSV 복사', onclick: () => { if (!t.res?.columns.length) return; const q = (v) => (v === null ? '' : /[",\n\t]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v)); copy([t.res.columns, ...t.res.rows].map((r) => r.map(q).join(',')).join('\n'), 'CSV 복사됨'); } });
  const pickBtn = el('button', { textContent: '★ 넣기', title: '저장한 SQL 을 찾아 커서 자리에 넣기 (⌘/Ctrl+J)', onclick: () => openPick() });
  const bar = el('div', { className: 'sq-bar' }, go, stop, lim, pager, csvBtn, histBtn, saveBtn, pickBtn, st, hint, apply, revert, el('span', { className: 'sp' }), savedLbl, el('span', { className: 'st', textContent: (t.readOnly ? '🔒 읽기 전용 · ' : '') + t.connName }));
  const box = el('div', { className: 'sq' }, edwrap, bar, out);
  box.addEventListener('click', closeHist);
  // 실행 버튼 줄을 위아래로 끌어 편집기/결과 높이를 조절 (버튼·입력 위가 아닌 빈 곳에서). 높이는 기억해 두고 다른 콘솔에도 적용
  const edH = store.get('sqlEdH', 0); if (edH) edwrap.style.height = edH + 'px';
  bar.title = '빈 곳을 위아래로 끌면 편집기/결과 높이 조절 · 더블클릭: 기본 높이';
  bar.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target.closest('button, select, input, a, .pg')) return;
    e.preventDefault();
    const y0 = e.clientY, h0 = edwrap.offsetHeight, max = box.clientHeight - bar.offsetHeight - 60;
    document.body.classList.add('row-resizing');
    const move = (ev) => { edwrap.style.height = Math.max(70, Math.min(max, h0 + ev.clientY - y0)) + 'px'; };
    const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); document.body.classList.remove('row-resizing'); store.set('sqlEdH', edwrap.offsetHeight); };
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
  });
  bar.addEventListener('dblclick', (e) => { if (e.target.closest('button, select, input, a, .pg')) return; edwrap.style.height = ''; store.set('sqlEdH', 0); });
  if (t.res) show(t.res); else paintEdits();
  t.dom = box; paintBtns(); paint(); paintSaved();
  const kept = new Map();   // 탭을 떼었다 붙이면 스크롤이 맨 위로 간다: 편집기·결과의 위치를 기억해 되돌린다
  box.addEventListener('scroll', (e) => { if (box.isConnected) kept.set(e.target, [e.target.scrollTop, e.target.scrollLeft]); }, true);
  t.restoreScroll = () => { for (const [n, [y, x]] of kept) if (box.contains(n)) { n.scrollTop = y; n.scrollLeft = x; } ta.focus({ preventScroll: true }); };
  setTimeout(() => ta.focus(), 0);
  return box;
}

// ───────── 위키 (왼쪽 아이콘 바) ─────────
// 지정한 폴더(이름에 '위키' 가 든 검색 범위)를 파일명이 아니라 문서 제목으로 보여 준다. 폴더 = 페이지(본문은 README.md). 트리는 서버(wiki.js)가 만든다.
// key = 페이지의 폴더 경로 또는 .md 경로, '@wiki/<key>' = 본문 없는 폴더 페이지의 탭
const wiki = { roots: [], map: new Map(), byFile: new Map(), parent: new Map(), open: null, last: undefined, seq: 0, timer: 0 };
const wikiOpen = () => (wiki.open ||= new Set(store.get(wsKey('wikiOpen'), [])));
const saveWikiOpen = () => store.set(wsKey('wikiOpen'), [...wikiOpen()]);
async function loadWiki() {
  const seq = ++wiki.seq;
  let r; try { r = await api('GET', 'wiki'); } catch (e) { toast('위키를 읽지 못했습니다: ' + e.message); return; }
  if (seq !== wiki.seq) return;
  wiki.roots = r.roots; wiki.map.clear(); wiki.byFile.clear(); wiki.parent.clear();
  const walk = (n, up) => { wiki.map.set(n.key, n); wiki.parent.set(n.key, up); if (n.file) wiki.byFile.set(n.file, n); n.children.forEach((c) => walk(c, n)); };
  wiki.roots.forEach((n) => { walk(n, null); if (!store.get(wsKey('wikiOpen'), null)) wikiOpen().add(n.key); });
  drawWiki(); if (state.view === 'wiki') drawFavList(); if (state.tabs.length) renderTabs(); drawWikiBar();
  const t = cur(); if (t?.kind === 'wikidir') renderContent();
}
const loadWikiSoon = () => { clearTimeout(wiki.timer); wiki.timer = setTimeout(loadWiki, 200); };
// 바뀐 경로가 위키에 영향이 있는지 (위키 폴더 안의 것 — md 가 아니어도 폴더 이름 변경·삭제가 있을 수 있다)
const wikiTouched = (p) => wiki.roots.some((r) => r.key === '' || p === r.key || p.startsWith(r.key + '/') || r.key.startsWith(p + '/'));
const wikiNodeOf = (t) => (!t ? null : t.kind === 'wikidir' ? wiki.map.get(t.key) : wiki.byFile.get(t.path)) || null;
// 제목만으로는 못 찾으므로 파일명(폴더 페이지는 폴더명/)을 같이 보여 준다. 제목과 같으면 생략
const wikiName = (n) => {
  const name = n.key.split('/').pop();
  return !name || name.replace(/\.(md|markdown)$/i, '') === n.title ? '' : name + (n.dir ? '/' : '');
};
// 탭·창 제목: 같은 제목의 문서가 또 있으면 파일명으로 구분
const wikiTitle = (t) => {
  const n = wikiNodeOf(t);
  if (!n) return t.kind === 'wikidir' ? t.key.split('/').pop() : '';
  return [...wiki.map.values()].some((x) => x !== n && x.title === n.title) ? wikiName(n) || n.title : n.title;
};
const wikiTrail = (n) => { const out = []; for (let p = wiki.parent.get(n.key); p; p = wiki.parent.get(p.key)) out.unshift(p); return out; };
function openWikiNode(n) {
  if (n.children.length) { wikiOpen().add(n.key); saveWikiOpen(); }
  if (n.file) openFile(n.file); else openWikiDir(n.key);
  drawWiki();
}
function openWikiDir(key) {
  const p = '@wiki/' + key; flushAll();
  if (!tabOf(p)) state.tabs.push({ path: p, kind: 'wikidir', key, content: '', orig: '', mtime: 0, mode: 'view' });
  state.active = p; state.selected = ''; persistTabs(); renderAll();
}
function drawWiki() {
  const box = $('#wiki-tree'); if (!box || $('#wiki-view').hidden) return;
  const act = wikiNodeOf(cur()), rows = [];
  const walk = (n, depth) => {
    const open = n.children.length && wikiOpen().has(n.key);
    const arrow = el('span', { className: 'arrow', textContent: n.children.length ? (open ? '▼' : '▶') : '' });
    const add = el('button', { className: 'wk-add', textContent: '＋', title: '하위 문서 추가' });
    const row = el('div', { className: 'row' + (act && act.key === n.key ? ' sel' : '') + (depth ? '' : ' wk-root'), title: n.title + '\n' + (n.file || n.key || state.root) }, arrow,
      !depth ? '' : n.dir ? el('span', { className: 'ico dir' }) : el('span', { className: 'ico k-' + kindOf(n.name), textContent: iconOf(n.name) }),   // 두 줄(제목·파일명)짜리 줄이 이어지므로 줄마다 첫 줄 앞에 아이콘
      el('span', { className: 'nm' }, el('span', { textContent: (depth ? '' : '📚 ') + n.title }), depth && wikiName(n) ? el('small', { textContent: wikiName(n) }) : ''), n.attach ? '' : add);
    row.style.paddingLeft = 6 + depth * 14 + 'px';
    arrow.onclick = (e) => { e.stopPropagation(); if (!n.children.length) return openWikiNode(n); wikiOpen().has(n.key) ? wikiOpen().delete(n.key) : wikiOpen().add(n.key); saveWikiOpen(); drawWiki(); };
    add.onclick = (e) => { e.stopPropagation(); wikiNewPage(n.key); };
    row.onclick = () => openWikiNode(n);
    row.dataset.key = n.key; dragOut(row, n.file || n.key);   // 문서는 원본 파일(.md 등), 대문 문서가 없는 폴더는 폴더
    row.oncontextmenu = (e) => { e.preventDefault(); wikiMenu(e, n, depth); };
    rows.push(row);
    if (open) n.children.forEach((c) => walk(c, depth + 1));
  };
  wiki.roots.forEach((n) => walk(n, 0));
  if (!rows.length) {
    const pick = el('button', { textContent: '위키 폴더 지정…', onclick: addWikiFolder });
    rows.push(el('div', { className: 'wk-empty' }, el('p', { textContent: '이 작업 폴더에 위키로 지정한 폴더가 없습니다.' }), pick, el('p', { textContent: '파일 트리에서 폴더 우클릭 → 📚 위키 로도 지정할 수 있습니다.' })));
  }
  const scroll = box.scrollTop; box.replaceChildren(...rows); box.scrollTop = scroll;
  paintWikiHits();
}
// ───────── 위키 트리 이름 검색: 그냥 치면 제목·파일 이름에서 찾는다 (얕은 곳부터). Enter/↓↑ 다음·이전, ⌘/Ctrl+Enter 열기, Esc 닫기 ─────────
const wks = { on: false, hits: [], idx: -1 };
function wkRun(q) {
  q = q.trim().toLowerCase().normalize(); const hits = [];
  const walk = (n, depth) => { if (depth && q && [n.title, wikiName(n) || n.key.split('/').pop()].some((s) => s.toLowerCase().normalize().includes(q))) hits.push({ n, depth }); n.children.forEach((c) => walk(c, depth + 1)); };
  wiki.roots.forEach((n) => walk(n, 0));
  wks.hits = hits.sort((a, b) => a.depth - b.depth).map((h) => h.n);   // 같은 깊이는 트리 순서 그대로
  wkGo(0);
}
function wkGo(i) {
  const n = wks.hits.length, inp = $('#wk-input');
  inp.classList.toggle('none', !n && !!inp.value.trim());
  wks.idx = n ? (i + n) % n : -1;
  $('#wksearch .ts-count').textContent = n ? `${wks.idx + 1}/${n}` : inp.value.trim() ? '일치 없음' : '';
  if (n) { wikiTrail(wks.hits[wks.idx]).forEach((p) => wikiOpen().add(p.key)); saveWikiOpen(); }
  drawWiki();
  $('#wiki-tree .row.cur')?.scrollIntoView({ block: 'nearest' });
}
function paintWikiHits() {
  if (!wks.on) return;
  const keys = new Set(wks.hits.map((n) => n.key)), now = wks.hits[wks.idx]?.key;
  for (const r of document.querySelectorAll('#wiki-tree .row')) if (keys.has(r.dataset.key)) { r.classList.add('hit'); r.classList.toggle('cur', r.dataset.key === now); }
}
function wkEnd() {
  if (!wks.on) return; wks.on = false; wks.hits = []; $('#wksearch').hidden = true; drawWiki();
}
// ───────── 왼쪽 탭 어디서든 그냥 치면 검색 (위키는 아래 따로) ─────────
// 입력칸이 아닌 곳(목록·왼쪽 아이콘·보기 화면)에서 친 글자를 그 탭의 검색창으로. item: Enter 로 고를 첫 항목
const SIDE_Q = {
  db: { inp: '#db-q', view: '#db-view' }, sql: { inp: '#dbq-q', view: '#sql-view' },
  memo: { inp: '#memo-q', view: '#memo-view', item: '#memo-list .memo' }, projects: { inp: '#proj-q', view: '#proj-view', item: '#proj-list .gr-head' },
  git: { inp: '#git-q', view: '#git-view', list: '#git-list', rows: '.gr', item: '.gr-head' }, run: { inp: '#run-q', view: '#run-view', list: '#run-list', rows: '.rn, .rh', item: '.rn, .rh' },
};
const typedKey = (e) => !e.metaKey && !e.ctrlKey && !e.altKey && ((e.key.length === 1 && e.key !== ' ') || e.key === 'Process');   // 한글(IME)은 'Process'
const panelOpen = () => ['#palette', '#picker', '#find', '#settings'].some((s) => $(s) && !$(s).hidden);
document.addEventListener('keydown', (e) => {
  const q = SIDE_Q[state.view], files = state.view === 'files';
  if ((!q && !files) || e.defaultPrevented || !typedKey(e) || document.body.classList.contains('no-side') || panelOpen()) return;
  if (e.target !== document.body && !e.target.closest?.('#activity, ' + (files ? '#sidebar' : q.view))) return;
  if (e.target.closest?.('input, textarea, select, [contenteditable="true"], #tree')) return;   // #tree 는 자기 검색이 있다
  if (files) { $('#tree').focus({ preventScroll: true }); startTreeSearch(e); return; }
  if (projScope(true)) {   // 프로젝트를 골라 둔 상태: 목록 거르기 대신 그 프로젝트의 파일 검색
    openPalette(); if (e.key.length === 1) { e.preventDefault(); $('#pal-input').value = e.key; filterPalette(e.key); }
    return;
  }
  const inp = $(q.inp); inp.hidden = false; inp.value = ''; inp.focus();
  if (e.key.length === 1) { e.preventDefault(); inp.value = e.key; }   // 한글은 입력창으로 포커스가 옮겨진 뒤 IME 가 이어서 입력한다
  inp.dispatchEvent(new Event('input'));
});
for (const q of Object.values(SIDE_Q)) {
  const inp = $(q.inp);
  if (q.list) {   // 검색창이 없던 목록 (Git · Run): 일치하는 줄만 남긴다. 목록이 다시 그려져도 유지
    const list = $(q.list), apply = () => { const w = inp.value.trim().toLowerCase().normalize(); for (const r of list.querySelectorAll(q.rows)) r.style.display = !w || r.textContent.toLowerCase().normalize().includes(w) ? '' : 'none'; };
    inp.addEventListener('input', apply); new MutationObserver(apply).observe(list, { childList: true });
    inp.addEventListener('blur', () => { if (!inp.value) inp.hidden = true; });
  }
  inp.addEventListener('keydown', (e) => {   // 자기 처리가 있는 입력창(DB·SQL)은 먼저 처리하고 preventDefault 한다
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && q.item && inp.value) { e.preventDefault(); [...$(q.view).querySelectorAll(q.item)].find((x) => x.offsetParent)?.click(); }
    else if (e.key === 'Escape') { e.preventDefault(); inp.value = ''; inp.dispatchEvent(new Event('input')); inp.blur(); }
  });
}
// 위키 탭에서 입력칸이 아닌 곳(트리·왼쪽 아이콘·본문 보기)에 글자를 치면 검색 시작
document.addEventListener('keydown', (e) => {
  if (state.view !== 'wiki' || wks.on || document.body.classList.contains('no-side') || e.defaultPrevented) return;
  if (e.metaKey || e.ctrlKey || e.altKey || !((e.key.length === 1 && e.key !== ' ') || e.key === 'Process')) return;
  if (e.target !== document.body && !e.target.closest?.('#wiki-view, #activity')) return;
  if (e.target.closest?.('input, textarea, [contenteditable="true"]') || ['#palette', '#picker', '#find', '#settings'].some((s) => $(s) && !$(s).hidden)) return;
  const inp = $('#wk-input'); wks.on = true; $('#wksearch').hidden = false; inp.value = ''; inp.focus();
  if (e.key.length === 1) { e.preventDefault(); inp.value = e.key; }   // 한글은 입력창으로 포커스가 옮겨진 뒤 IME 가 이어서 입력한다
  wkRun(inp.value);
});
$('#wk-input').oninput = (e) => wkRun(e.target.value);
$('#wk-input').onblur = () => wkEnd();
$('#wk-input').onkeydown = (e) => {
  e.stopPropagation();
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape') { e.preventDefault(); wkEnd(); $('#wiki-tree').focus(); }
  else if (e.key === 'ArrowDown' || (e.ctrlKey && e.code === 'KeyN')) { e.preventDefault(); wkGo(wks.idx + 1); }
  else if (e.key === 'ArrowUp' || (e.ctrlKey && e.code === 'KeyP')) { e.preventDefault(); wkGo(wks.idx - 1); }
  else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); const n = wks.hits[wks.idx]; wkEnd(); if (n) openWikiNode(n); }
  else if (e.key === 'Enter') { e.preventDefault(); wkGo(wks.idx + (e.shiftKey ? -1 : 1)); }
  else if (e.key === 'Backspace' && !e.target.value) { e.preventDefault(); wkEnd(); $('#wiki-tree').focus(); }
};
// 보는 문서가 바뀌면 위키 트리에서도 그 위치를 펼쳐 표시한다
function markWiki() {
  const n = wikiNodeOf(cur()), key = n ? n.key : undefined;
  if (key !== wiki.last) { wiki.last = key; if (n) { wikiTrail(n).forEach((p) => wikiOpen().add(p.key)); saveWikiOpen(); } drawWiki(); }
}
// 문서 위의 줄: 상위 페이지 경로 · ＋ 하위 문서 · 하위 문서 목록
function drawWikiBar() {
  const bar = $('#wikibar'), t = cur(), n = t && wikiNodeOf(t);
  bar.hidden = !n; if (!n) { bar.replaceChildren(); return; }
  const link = (x) => el('button', { className: 'wk-link', textContent: x.title, title: wikiName(x), onclick: () => openWikiNode(x) }, wikiName(x) ? el('small', { textContent: wikiName(x) }) : '');
  const trail = el('div', { className: 'wk-trail' }, ...wikiTrail(n).flatMap((p) => [link(p), el('span', { className: 'wk-sep', textContent: '›' })]),
    el('b', { textContent: n.title }), el('small', { textContent: wikiName(n) }), el('span', { className: 'sp' }), n.attach ? '' : el('button', { textContent: '＋ 하위 문서', onclick: () => wikiNewPage(n.key) }));
  const kids = n.children.length && t.kind !== 'wikidir' ? el('div', { className: 'wk-kids' }, el('span', { textContent: '하위 문서' }), ...n.children.map(link)) : '';
  bar.replaceChildren(trail, kids);
}
function wikiDirView(t) {
  const n = wiki.map.get(t.key);
  if (!n) return el('div', { className: 'pane wk-page' }, el('p', { textContent: '페이지를 찾을 수 없습니다.' }));
  return el('div', { className: 'pane wk-page' }, el('h1', { textContent: n.title }),
    ...n.children.map((c) => el('div', {}, el('button', { className: 'wk-link', textContent: c.title, onclick: () => openWikiNode(c) }), el('small', { textContent: wikiName(c) }))),
    el('p', {}, el('button', { textContent: '본문 만들기 (README.md)', onclick: () => wikiCreate({ parent: n.key, index: true }) })));
}
async function wikiNewPage(parentKey) {
  const p = wiki.map.get(parentKey); if (!p) return;
  const title = (await uiPrompt('새 문서\n위치: ' + p.title, '', { placeholder: '제목', ok: '만들기' }))?.trim();
  if (title) await wikiCreate({ parent: p.key, title });
}
async function wikiNewFolder(key) {
  let p = wiki.map.get(key); if (p && !p.dir) p = wiki.parent.get(p.key); if (!p) return;
  const title = (await uiPrompt('새 폴더\n위치: ' + p.title, '', { placeholder: '폴더 이름', ok: '만들기' }))?.trim();
  if (title) await wikiCreate({ parent: p.key, title, folder: true });
}
async function wikiCreate(body) {
  try {
    await flushAll();   // 부모 문서를 옮기거나 링크를 고치기 전에 입력한 것을 먼저 저장
    const leaf = body.index ? null : tabOf(body.parent);
    if (leaf && !await settleTab(leaf)) return toast('저장되지 않은 변경이 있어 만들지 않았습니다');
    const r = await api('POST', 'wiki/new', {}, body);
    const dirTab = body.index && tabOf('@wiki/' + body.parent);
    if (dirTab) state.tabs.splice(state.tabs.indexOf(dirTab), 1);
    if (r.moved) { // X.md → X/README.md: 열린 탭과 링크가 고쳐진 문서를 다시 읽는다
      const { from, to, changed } = r.moved;
      for (const [old, now] of [[from, to], ...changed.map((f) => [f, f])]) {
        const t = tabOf(old); if (!t) continue;
        const f = await api('GET', 'file', { path: now });
        if (state.active === old) state.active = now;
        t.path = now; t.content = t.orig = f.content; t.mtime = f.mtime; t._view = null; t._cm = null;
      }
      if (state.selected === from) state.selected = to;
      if (wikiOpen().delete(from)) wikiOpen().add(dirOf(to));
    }
    wikiOpen().add(r.moved ? dirOf(r.moved.to) : body.parent); saveWikiOpen();
    childrenCache.clear(); await loadWiki();
    await openFile(r.path, 'smart');
  } catch (e) { toast('만들 수 없음: ' + e.message); }
}
function wikiMenu(e, n, depth) {
  const abs = n.key ? state.root + '/' + n.key : state.root;
  const favAbs = n.dir ? (n.key ? favKey(n.key, true) : state.root) : favKey(n.file, false);
  showMenu(e.clientX, e.clientY, [
    [favs.includes(favAbs) ? '즐겨찾기에서 제거' : '★ 즐겨찾기에 추가', () => toggleFavDir(favAbs)],
    ['★ collection 에 넣기', null, '', favColMenu(favAbs, favColOf(favAbs))],
    ...(n.attach ? [] : [['하위 문서 추가', () => wikiNewPage(n.key)]]),
    ['새 폴더', () => wikiNewFolder(n.key)],
    ...(depth ? [['이름 변경 / 이동', async () => { await flushAll(); await renameEntry(n.dir ? n.key : n.file); loadWiki(); }]] : []),
    ['파일 트리에서 보기', () => { setView('files', true); revealInTree(n.file || n.key, !n.file); }],
    ['경로 복사', () => copy(n.file ? state.root + '/' + n.file : abs, '전체 경로 복사됨')],
    ['-'],
    depth ? ['삭제', async () => { if (await deleteEntry(n.key, n.dir)) { const t = tabOf('@wiki/' + n.key); if (t) closeTab(t.path); loadWiki(); } }]
      : ['위키에서 빼기 (파일은 그대로)', async () => { for (const s of scopes) if (/위키|wiki/i.test(s.name)) s.dirs = s.dirs.filter((d) => d !== abs); await saveScopes(); }],
  ]);
}
// 위키 폴더는 폴더 선택 창에서 고른다 (트리에서 폴더를 골라 두었으면 거기서 시작)
function addWikiFolder() {
  const sel = treeRows.get(state.selected)?.dataset.dir ? '/' + state.selected : '';
  openPicker('wiki', state.root + sel + '/');
}
const insideRoot = (abs) => abs === state.root || abs.startsWith(state.root.replace(/\/$/, '') + '/');
async function designateWiki(abs, create) {
  closePicker();
  try {
    if (create) { await api('POST', 'create', { path: abs.slice(state.root.length + 1) }, { dir: true }); childrenCache.clear(); renderTree(); }
    const outer = scopes.filter((x) => /위키|wiki/i.test(x.name)).flatMap((x) => x.dirs).find((d) => abs.startsWith(d + '/'));
    if (outer) return toast('이미 위키 폴더 안에 있습니다: ' + outer.split('/').pop());
    let sc = scopes.find((x) => /위키|wiki/i.test(x.name)); if (!sc) scopes.push((sc = { name: '위키', dirs: [] }));
    if (!sc.dirs.includes(abs)) sc.dirs.push(abs);
    wikiOpen().add(abs === state.root ? '' : abs.slice(state.root.length + 1)); saveWikiOpen();
    await saveScopes();
    if (!insideRoot(abs)) go(abs);   // 작업 폴더 밖: 그 폴더를 작업 폴더로 열어야 위키 탭에 보인다
    else toast('위키로 지정함');
  } catch (e) { toast('지정하지 못했습니다: ' + e.message); }
}
$('#btn-wiki-refresh').onclick = loadWiki;
const wikiHere = (make) => () => {   // 머리줄 버튼: 지금 보는 문서와 같은 위치에
  if (!wiki.roots.length) return addWikiFolder();
  const n = wikiNodeOf(cur()), p = n && wiki.parent.get(n.key);
  make((p || n || wiki.roots[0]).key);
};
$('#btn-wiki-new').onclick = wikiHere(wikiNewPage);
$('#btn-wiki-dir').onclick = wikiHere(wikiNewFolder);

// ───────── 아이콘 바: 파일 / 메모 ─────────
function setView(v, forceShow) {
  state.view = v; store.set('view', v);
  $('#sidebar').classList.toggle('memo', v === 'memo');
  $('#sidebar').classList.toggle('git', v === 'git');
  $('#sidebar').classList.toggle('projects', v === 'projects');
  $('#proj-view').hidden = v !== 'projects';
  placeTree(v);
  placeFavs(v);
  if (v === 'projects') { $('#git-list').replaceChildren(); if (proj.loaded) drawProjects(); loadProjects(true); }
  $('#sidebar').classList.toggle('run', v === 'run');
  $('#sidebar').classList.toggle('db', v === 'db');
  $('#sidebar').classList.toggle('sql', v === 'sql');
  $('#sql-view').hidden = v !== 'sql';
  $('#sidebar').classList.toggle('wiki', v === 'wiki');
  $('#wiki-view').hidden = v !== 'wiki';
  if (v === 'wiki') { drawWiki(); loadWiki(); }
  $('#db-view').hidden = v !== 'db';
  $('#run-view').hidden = v !== 'run';
  $('#memo-view').hidden = v !== 'memo';
  $('#git-view').hidden = v !== 'git';
  document.querySelectorAll('#activity .act').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  if (forceShow) document.body.classList.remove('no-side');
  if (v === 'git') { $('#proj-list').replaceChildren(); if (gitUi.loaded) drawGit(); loadGit(); }
  if (v === 'run') loadRun();
  if (v === 'db' || v === 'sql') loadDb();
  if (v === 'memo') { $('#memo-path').textContent = (state.memoDir || '').replace(state.home || '\u0000', '~'); loadMemos(); }
}
document.querySelectorAll('#activity .act').forEach((b) => {
  b.onclick = () => { // 활성 아이콘을 다시 누르면 사이드바 접기/펼치기 (VS Code 와 동일)
    if (state.view === b.dataset.view) { document.body.classList.toggle('no-side'); store.set('noSide', document.body.classList.contains('no-side')); }
    else { setView(b.dataset.view, true); store.set('noSide', false); }
  };
});

// ───────── 문서 안에서 찾기 (⌘/Ctrl+F) ─────────
// 편집기: 원문에서 찾아 편집기 안에 모든 일치를 칠한다. 보기 모드(마크다운/CSV/트리): 화면 텍스트에서 직접 찾아 <mark> 로 감싼다.
const fb = { open: false, q: '', matches: [], idx: -1, dom: false, built: false, timer: 0, repl: false, rAt: 0, opts: store.get('fbopts', { case: false, word: false, regex: false }) };
const FIND_ROOTS = '#preview, .smart-doc, .dvbox, .hv-detail, .blv, .rv-out';   // 보기 모드에서 화면 텍스트를 찾는 영역 (diff 포함)
const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function fbRegex() {
  if (!fb.q) return null;
  let src = fb.opts.regex ? fb.q : fb.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (fb.opts.word) src = `\\b(?:${src})\\b`;
  try { return new RegExp(src, fb.opts.case ? 'g' : 'gi'); } catch { return 'bad'; }
}
function buildFileFind() {
  if (fb.built) return; fb.built = true;
  const bar = $('#fbar');
  const q = el('input', { id: 'fb-q', placeholder: '파일에서 찾기…', autocomplete: 'off', spellcheck: false });
  const btn = (txt, title, fn) => { const b = el('button', { textContent: txt, title }); b.onclick = fn; return b; };
  const tg = (key, label, title) => {
    const b = el('button', { textContent: label, title, className: 'tg' + (fb.opts[key] ? ' on' : '') });
    b.onclick = () => { fb.opts[key] = !fb.opts[key]; b.classList.toggle('on', fb.opts[key]); store.set('fbopts', fb.opts); runFileFind(true); q.focus(); };
    return b;
  };
  const R = IS_MAC ? '⌘R' : 'Ctrl+R';
  const rq = el('input', { id: 'fb-r', placeholder: '바꿀 내용…', autocomplete: 'off', spellcheck: false, value: store.get('fbr', '') });
  const tgl = btn('⇄', `바꾸기 열기/닫기 (${R})`, () => setReplace(!fb.repl)); tgl.id = 'fb-tgl';
  const pct = el('input', { id: 'fb-pct', type: 'number', min: 1, max: 100, value: 100, title: '바꿀 비율(%) — 100 보다 작으면 일치 항목 중 이 비율만 무작위로 골라 바꿉니다' });
  const all = btn('모두 바꾸기', `모두 바꾸기 / 비율만큼 바꾸기 (${IS_MAC ? '⌘' : 'Ctrl+'}Enter)`, replaceAll); all.id = 'fb-all';
  pct.oninput = drawReplaceAll;
  pct.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); replaceAll(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeFileFind(); }
  };
  bar.append(el('div', { className: 'fb-row' }, tgl, q, el('span', { id: 'fb-count' }), btn('↑', '이전 (Shift+Enter)', () => stepFind(-1)), btn('↓', '다음 (Enter)', () => stepFind(1)),
    tg('case', 'Cc', '대소문자 구분'), tg('word', 'W', '단어 단위'), tg('regex', '.*', '정규식 (바꿀 내용에 $1 사용 가능)'), btn('✕', '닫기 (Esc)', closeFileFind)),
    el('div', { className: 'fb-row', id: 'fb-rrow', hidden: true }, rq, btn('바꾸기', '현재 일치를 바꾸고 다음으로 (Enter)', replaceOne), pct, el('span', { className: 'fb-unit', textContent: '%' }), all));
  rq.oninput = () => store.set('fbr', rq.value);
  rq.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || e.altKey)) { e.preventDefault(); replaceAll(); }
    else if (e.key === 'Enter') { e.preventDefault(); replaceOne(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeFileFind(); }
  };
  q.oninput = () => { fb.q = q.value; clearTimeout(fb.timer); fb.timer = setTimeout(() => runFileFind(true), 100); };
  q.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;   // 한글 조합을 끝내는 Enter/화살표는 건너뛴다
    if (e.key === 'Enter') { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
    else if (e.key === 'Escape') { e.preventDefault(); closeFileFind(); }
  };
}
const placeFindBar = () => { $('#fbar').style.top = ($('#content').offsetTop + 8) + 'px'; };
// 바꾸기는 원문(편집기)에서만: 보기 모드면 편집 모드로 바꾼다. 편집할 수 없는 화면이면 false
function ensureEditor() {
  if (edTa()) return true;
  const t = cur(), ms = t && !t.blame && MODES[t.kind]?.map((m) => m[0]);
  if (!ms?.includes('edit')) return false;
  t.mode = 'edit'; persistTabs(); renderToolbar(); renderContent(); return !!edTa();
}
const canReplace = () => { const t = cur(); return !!t && !t.blame && !!MODES[t.kind]?.some((m) => m[0] === 'edit'); };
function setReplace(on) {
  if (on && !ensureEditor()) { toast('이 화면에서는 바꾸기를 쓸 수 없습니다'); on = false; }
  fb.repl = on; $('#fb-rrow').hidden = !on; $('#fb-tgl').classList.toggle('on', on);
  if (on) { $('#fb-r').focus(); $('#fb-r').select(); } else $('#fb-q').focus();
}
function openFileReplace() { openFileFind(true); }
function openFileFind(repl = false) {
  if (!cur() || cur().kind === 'image' || cur().kind === 'file') return;
  buildFileFind();
  if (repl && !ensureEditor()) { toast('이 화면에서는 바꾸기를 쓸 수 없습니다'); repl = false; }
  const ta = edTa(); let sel = '';
  if (ta && ta.selectionEnd > ta.selectionStart) sel = ta.value.slice(ta.selectionStart, ta.selectionEnd); else sel = String(getSelection());
  const q = $('#fb-q');
  if (sel && !sel.includes('\n') && sel.length < 200) q.value = sel; else if (!q.value) q.value = store.get('fbq', '');
  if (!fb.open) { $('#fb-pct').value = 100; drawReplaceAll(); }   // 지난번 비율이 남아 일부만 바뀌지 않도록 새로 열 때는 100%
  fb.q = q.value; fb.open = true; $('#fbar').hidden = false; placeFindBar();
  fb.repl = repl; $('#fb-rrow').hidden = !repl; $('#fb-tgl').classList.toggle('on', repl);
  runFileFind(true);
  if (repl && q.value) { $('#fb-r').focus(); $('#fb-r').select(); } else { q.focus(); q.select(); }   // 찾을 말이 이미 있으면 바로 바꿀 내용 입력
}
// 바꿀 문자열: 정규식이면 $1·$& 등 사용, 아니면 그대로
function replText(src, re) {
  const r = $('#fb-r').value;
  return fb.opts.regex ? src.replace(new RegExp(re.source, re.flags.replace('g', '')), r) : r;
}
function taReplace(ta, s, e, text) { // 실행취소(⌘Z)가 되도록 execCommand 우선
  ta.focus(); ta.setSelectionRange(s, e);
  const ok = text ? document.execCommand('insertText', false, text) : document.execCommand('delete');
  if (!ok) { ta.setRangeText(text, s, e, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); }
}
function replaceOne() {
  const ta = edTa(), re = fbRegex();
  if (!ta || fb.dom) { setReplace(true); return; }
  if (!re || re === 'bad') return;
  const m = fb.matches[fb.idx]; if (!m) return;
  const chk = new RegExp(re.source, re.flags.replace('g', '') + 'y'); chk.lastIndex = m.s;   // 그 자리가 지금 내용에서도 정확히 일치할 때만 바꾼다 (찾은 뒤 내용이 바뀌었으면 다시 찾기만)
  const hit = chk.exec(ta.value); if (!hit || hit.index + hit[0].length !== m.e) { clearTimeout(fb.timer); runFileFind(true); return; }
  const top = ta.scrollTop, rep = replText(ta.value.slice(m.s, m.e), re);
  taReplace(ta, m.s, m.e, rep); ta.setSelectionRange(m.s + rep.length, m.s + rep.length); ta.scrollTop = top;
  clearTimeout(fb.timer); runFileFind(true);   // 바꾼 자리 다음 일치로
  $('#fb-r').focus();
}
// 바꿀 비율(%): 비었거나 범위를 벗어난 값이면 null
function replPct() { const p = Number($('#fb-pct').value); return p > 0 && p <= 100 ? p : null; }
function drawReplaceAll() { const p = replPct(); $('#fb-all').textContent = p === null || p === 100 ? '모두 바꾸기' : `${p}% 바꾸기`; }
// 정규식 바꿀 문자열의 $$ · $& · $` · $' · $1 · $<이름> 풀기 (String.replace 와 같은 규칙)
function expandRepl(r, m) {
  return r.replace(/\$(\$|&|`|'|\d{1,2}|<([^>]*)>)/g, (all, k, name) => {
    if (k === '$') return '$';
    if (k === '&') return m[0];
    if (k === '`') return m.input.slice(0, m.index);
    if (k === "'") return m.input.slice(m.index + m[0].length);
    if (k[0] === '<') return m.groups ? m.groups[name] ?? '' : all;
    let n = Number(k), rest = '';
    if (n >= m.length && k.length === 2) { n = Number(k[0]); rest = k[1]; }
    return n > 0 && n < m.length ? (m[n] ?? '') + rest : all;
  });
}
function replaceAll() {
  const ta = edTa(), re = fbRegex();
  if (!ta || fb.dom) { setReplace(true); return; }
  if (!re || re === 'bad') return;
  const p = replPct(); if (p === null) { toast('비율은 1~100 사이로 입력하세요'); return; }
  const v = ta.value, r = new RegExp(re.source, re.flags), rv = $('#fb-r').value, found = []; let m;
  while ((m = r.exec(v))) { if (!m[0]) { r.lastIndex++; continue; } found.push(m); }
  if (!found.length) { toast('바꿀 것이 없습니다'); return; }
  let picked = found;
  if (p < 100) { // 일치 항목 중 비율만큼(반올림, 최소 1개) 무작위로 고른 뒤 문서 순서로
    const k = Math.max(1, Math.round(found.length * p / 100)), pool = found.slice();
    for (let i = 0; i < k; i++) { const j = i + Math.floor(Math.random() * (pool.length - i)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    picked = pool.slice(0, k).sort((x, y) => x.index - y.index);
  }
  const a = picked[0].index; let b = a, mid = '';   // 첫 대상~마지막 대상 구간만 한 번에 바꾼다 (실행취소 한 번)
  for (const x of picked) { mid += v.slice(b, x.index) + (fb.opts.regex ? expandRepl(rv, x) : rv); b = x.index + x[0].length; }
  const top = ta.scrollTop;
  taReplace(ta, a, b, mid); ta.setSelectionRange(a, a); ta.scrollTop = top;
  clearTimeout(fb.timer); runFileFind(false);
  $('#fb-r').focus(); toast(p < 100 ? `${found.length}개 중 ${picked.length}개 바꿈` : `${picked.length}개 바꿈`);
}
function closeFileFind() {
  if (!fb.open) return;
  const m = fb.matches[fb.idx], ta = edTa(), wasDom = fb.dom;
  fb.open = false; fb.repl = false; $('#fbar').hidden = true; clearFindMarks(); fb.matches = []; fb.idx = -1; drawFindMarks();
  if (ta) { ta.focus(); if (m && !wasDom) ta.setSelectionRange(m.s, m.e); }   // 닫으면 현재 일치를 선택한 채 편집기로 돌아간다
}
function clearFindMarks() {
  edTa()?.setFind?.([], -1);
  document.querySelectorAll(FIND_ROOTS.replace(/,|$/g, ' mark.fmd$&')).forEach((m) => m.replaceWith(m.textContent));
  $(FIND_ROOTS)?.normalize();
}
// 화면(DOM) 텍스트에서 찾아 <mark> 로 감싼다. 반환: mark 요소 배열
function markDom(root, re0, limit = 5000) {
  const re = new RegExp(re0.source, re0.flags), marks = [], nodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest('button, script, style, .dv td.ln') || !n.data.trim() ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  while (walker.nextNode()) nodes.push(walker.currentNode);   // 순회 중에 DOM 을 바꾸지 않도록 먼저 수집
  for (const n of nodes) {
    if (marks.length >= limit) break;
    re.lastIndex = 0; const text = n.data; let m, p = 0, frag = null;
    while ((m = re.exec(text))) {
      if (!m[0]) { re.lastIndex++; continue; }
      frag ||= document.createDocumentFragment();
      const mk = el('mark', { className: 'fmd', textContent: m[0] });
      frag.append(text.slice(p, m.index), mk); marks.push(mk); p = m.index + m[0].length;
    }
    if (frag) { frag.append(text.slice(p)); n.replaceWith(frag); }
  }
  return marks;
}
function runFileFind(fresh) { // fresh=false: 내용이 바뀌어 표시만 다시 (입력 중엔 일치 위치로 스크롤하지 않는다)
  if (!fb.open) return;
  store.set('fbq', fb.q);
  const ta = edTa(), pv = $(FIND_ROOTS), re = fbRegex();
  clearFindMarks(); fb.matches = [];
  if (!re || re === 'bad') { fb.idx = -1; return drawFindCount(re); }
  if (ta) { // 편집기(편집/분할): 원문 기준
    fb.dom = false; const r = new RegExp(re.source, re.flags), text = ta.value; let m;
    while ((m = r.exec(text)) && fb.matches.length < 10000) { if (!m[0]) { r.lastIndex++; continue; } fb.matches.push({ s: m.index, e: m.index + m[0].length }); }
    const at = fresh ? ta.selectionStart : 0, first = fb.matches.findIndex((x) => x.e > at);
    fb.idx = fresh ? (first < 0 ? 0 : first) : Math.min(fb.idx, fb.matches.length - 1);
    if (pv) markDom(pv, re);   // 분할 모드: 미리보기에도 같이 표시 (이동은 편집기 기준)
  } else if (pv) { // 보기 모드: 화면 텍스트 기준
    fb.dom = true; fb.matches = markDom(pv, re);
    fb.idx = fresh || fb.idx < 0 ? 0 : Math.min(fb.idx, fb.matches.length - 1);
  }
  if (!fb.matches.length) fb.idx = -1; else if (fb.idx < 0) fb.idx = 0;
  gotoFind(fb.idx, fresh);
}
function drawFindCount(re) {
  const c = $('#fb-count'); const n = fb.matches.length;
  c.classList.toggle('none', (!!fb.q && !n) || re === 'bad');
  c.textContent = re === 'bad' ? '정규식 오류' : !fb.q ? '' : n ? `${fb.idx + 1}/${n}${n >= 10000 ? '+' : ''}` : '결과 없음';
}
function gotoFind(i, scroll = true) {
  const n = fb.matches.length; fb.idx = n ? ((i % n) + n) % n : -1; drawFindCount();
  const m = fb.matches[fb.idx]; if (!m) { renderFM(); drawFindMarks(); return; }
  drawFindMarks();
  if (fb.dom) {
    document.querySelectorAll(FIND_ROOTS.replace(/,|$/g, ' mark.fmd.cur$&')).forEach((x) => x.classList.remove('cur'));
    m.classList.add('cur'); if (scroll) m.scrollIntoView({ block: 'center', inline: 'nearest' });
  } else {
    renderFM(); if (!scroll) return;
    const ta = edTa();
    if (ta.cm) ta.scrollToPos(m.s);
    else { const L = ta.value.slice(0, m.s).split('\n').length; ta.scrollTop = Math.max(0, (L - 1) * parseFloat(getComputedStyle(ta).lineHeight) - ta.clientHeight / 3); }
  }
}
// 스크롤바 위에 일치 위치를 색 줄로 표시 (PyCharm 처럼). 클릭하면 그 일치로 이동
function drawFindMarks() {
  let ov = $('#fmarks');
  const ta = edTa(), n = fb.matches.length;
  let box = null, ys = [];
  if (fb.open && n) {
    if (!fb.dom && ta) { // 편집기: 줄바꿈까지 반영한 문서 높이 기준 (안 보이는 곳은 편집기의 추정 높이)
      if (ta.cm) { box = ta.scroller; ys = ta.findYs(fb.matches); }
    } else if (fb.dom) { // 보기 모드: 첫 mark 의 스크롤 컨테이너 기준
      let p = fb.matches[0].parentElement;
      while (p && p !== document.body) { const o = getComputedStyle(p).overflowY; if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) break; p = p.parentElement; }
      if (p && p !== document.body) {
        box = p; const r = p.getBoundingClientRect(), H = p.scrollHeight;
        ys = fb.matches.map((mk) => (mk.getBoundingClientRect().top - r.top - p.clientTop + p.scrollTop) / H);
      }
    }
  }
  if (fmRO.box !== box) { fmRO.ro.disconnect(); fmRO.box = box; if (box) fmRO.ro.observe(box); }   // 레이아웃이 바뀌면(사이드바·분할 크기) 다시 그림
  if (!box || !ys.length) { if (ov) ov.hidden = true; return; }
  if (!ov) {
    ov = el('div', { id: 'fmarks' }); document.body.append(ov);
    ov.addEventListener('mousedown', (e) => { const i = e.target.dataset?.i; if (i == null) return; e.preventDefault(); gotoFind(+i); });
  }
  const r = box.getBoundingClientRect(), bw = box.offsetWidth - box.clientWidth - box.clientLeft * 2, w = Math.max(bw, 8);
  const h = box.clientHeight, top = r.top + box.clientTop;
  Object.assign(ov.style, { left: (r.right - box.clientLeft - w) + 'px', top: top + 'px', width: w + 'px', height: h + 'px' });
  const seen = new Map(), cur = fb.idx;   // 같은 픽셀 줄은 하나로 (현재 일치는 따로 강조)
  ys.forEach((y, i) => { const px = Math.min(h - 3, Math.max(0, Math.round(y * h))); if (!seen.has(px) || i === cur) seen.set(px, i); });
  const frag = document.createDocumentFragment();
  for (const [px, i] of seen) { const d = el('div', { className: 'fmk' + (i === cur ? ' cur' : '') }); d.style.top = px + 'px'; d.dataset.i = i; frag.append(d); }
  ov.replaceChildren(frag); ov.hidden = false;
}
const fmRO = { box: null, ro: new ResizeObserver(() => { if (fb.open) requestAnimationFrame(drawFindMarks); }) };
addEventListener('resize', () => { if (fb.open) drawFindMarks(); });
const stepFind = (d) => { if (fb.matches.length) gotoFind(fb.idx + d); };
function renderFM() { // 편집기 안의 모든 일치(+현재 일치)를 칠한다
  const ta = edTa(); if (!ta?.cm) return;
  ta.setFind(!fb.open || fb.dom ? [] : fb.matches, fb.idx);
}

// ───────── 이미지 뷰어 ─────────
// · 화면에 맞춤이 기본(축소본으로 빠르게), 확대하면 원본을 불러와 교체  · ←/→ 이동, 앞뒤 이미지는 미리 디코딩해 둬서 깜빡임 없음
// · 전체화면: 네이티브 앱은 창 전체화면, 브라우저는 Fullscreen API
const imgv = { cache: new Map(), info: new Map(), ver: new Map(), cur: null };
const dropped = new Map();   // '@drop/…' → { url: blob:/http(s):/data: 주소, size }
const IMG_CACHE_MAX = 14;
const imgKey = (p, full) => `${full ? 'F' : 'T'}|${p}|${imgv.ver.get(p) || 0}`;
const fitW = () => Math.min(3840, Math.max(1024, Math.ceil((screen.width * (devicePixelRatio || 1)) / 256) * 256));
const imgUrl = (p, full) => { if (dropped.has(p)) return dropped.get(p).url; const rr = rootRel(p); return `/${full ? 'raw' : 'thumb'}?root=${encodeURIComponent(rr.root)}&path=${encodeURIComponent(rr.rel)}${full ? '' : '&w=' + fitW()}&v=${imgv.ver.get(p) || 0}`; };   // 워크스페이스 밖(@ext)·메모 이미지도 각자의 루트로
const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
function imgInfo(p) {
  if (dropped.has(p)) return Promise.resolve({ w: null, h: null, size: dropped.get(p).size });
  const k = p + '|' + (imgv.ver.get(p) || 0);
  if (!imgv.info.has(k)) imgv.info.set(k, api('GET', 'imginfo', { path: p }).catch(() => ({ w: null, h: null, size: 0 })));
  return imgv.info.get(k);
}
function loadImg(p, full) { // 디코딩까지 끝난 <img> 를 캐시한다. 같은 요청은 한 번만.
  const key = imgKey(p, full); let e = imgv.cache.get(key);
  if (e) { imgv.cache.delete(key); imgv.cache.set(key, e); return e; }
  e = { done: false, ok: false, img: null, info: null };
  e.promise = (async () => {
    const img = new Image(); img.decoding = 'async'; img.draggable = false; img.alt = '';
    img.src = imgUrl(p, full);
    const [info] = await Promise.all([imgInfo(p), img.decode().catch(() => new Promise((r) => { if (img.complete) r(); else img.onload = img.onerror = r; }))]);
    Object.assign(e, { img, info, ok: img.naturalWidth > 0, done: true }); return e;
  })();
  imgv.cache.set(key, e);
  while (imgv.cache.size > IMG_CACHE_MAX) imgv.cache.delete(imgv.cache.keys().next().value);
  return e;
}
const imgCmd = (name) => imgv.cur?.cmd(name);

// o (갤러리에서 열 때): { list, idx, onShow(p, i), onClose() } — 처음부터 전체화면(검정 배경)으로 열고, 전체화면을 끝내면 onClose
function imageViewer(t, o = {}) {
  const box = el('div', { className: 'imgv active' }), stage = el('div', { className: 'iv-stage' });
  const name = el('span', { className: 'iv-name' }), count = el('span', { className: 'iv-count' }), meta = el('span', { className: 'iv-meta' }), zoomL = el('span', { className: 'iv-zoom' });
  const mk = (txt, title, fn, cls = '') => { const b = el('button', { textContent: txt, title, className: 'iv-btn ' + cls }); b.onclick = (e) => { e.stopPropagation(); fn(); }; return b; };
  const spin = el('div', { className: 'iv-spin' }); spin.hidden = true;
  box.append(stage, mk('‹', '이전 (←)', () => go(-1), 'iv-nav l'), mk('›', '다음 (→)', () => go(1), 'iv-nav r'),
    el('div', { className: 'iv-hud' }, name, count, meta, zoomL),
    el('div', { className: 'iv-tools' }, mk('－', '축소 (- 또는 Ctrl -)', () => zoomBy(0.8)), mk('＋', '확대 (+ 또는 Ctrl +)', () => zoomBy(1.25)), mk('맞춤', '화면에 맞춤 (0)', () => cmd('fit')), mk('100%', '원본 크기 (1)', () => cmd('actual')), mk('⛶', '전체화면 (F)', () => cmd('fs'))), spin);
  const tl = !o.list && t.list?.includes(t.path) ? t.list : null;   // 여러 장을 끌어놓은 탭: 그 사이에서만 ←/→
  const v = { path: o.list ? o.list[o.idx || 0] : t.path, list: o.list || tl || [t.path], idx: o.list ? o.idx || 0 : tl ? tl.indexOf(t.path) : 0, el: null, iw: 1, ih: 1, s: 1, tx: 0, ty: 0, fitMode: true, thumbMode: false, tok: 0, dir: 1, fs: false, info: null, noUpscale: true };
  const cw = () => stage.clientWidth || 1, ch = () => stage.clientHeight || 1;
  const fitScale = () => Math.min(cw() / v.iw, ch() / v.ih, settings.imageFit === 'actual' ? 1 : Infinity);   // fill: 작은 이미지도 창에 맞춰 확대 / actual: 작으면 원본 크기 그대로
  function clampPan() { const w = v.iw * v.s, h = v.ih * v.s; v.tx = w <= cw() ? (cw() - w) / 2 : Math.min(0, Math.max(cw() - w, v.tx)); v.ty = h <= ch() ? (ch() - h) / 2 : Math.min(0, Math.max(ch() - h, v.ty)); }
  function apply() { if (v.el) { v.el.style.transform = `translate(${v.tx}px,${v.ty}px) scale(${v.s})`; v.el.style.imageRendering = v.s > 3 ? 'pixelated' : 'auto'; /* 3배 넘게 확대하면 픽셀이 보이게 */ } zoomL.textContent = Math.round(v.s * 100) + '%'; stage.classList.toggle('pannable', !v.fitMode); }
  function setFit() { v.fitMode = true; v.s = fitScale(); v.tx = v.ty = 0; clampPan(); apply(); }
  function zoomAt(ns, cx, cy) {
    if (!v.el) return; const fs = fitScale();
    ns = Math.min(32, Math.max(ns, Math.min(fs, 1))); const r = ns / v.s;   // 하한: 맞춤 또는 100% 중 작은 값 (확대 맞춤 상태에서도 100% 로 내려갈 수 있다)
    v.tx = cx - (cx - v.tx) * r; v.ty = cy - (cy - v.ty) * r; v.s = ns; v.fitMode = Math.abs(ns - fs) < 1e-3;
    clampPan(); apply(); ensureFull();
  }
  const zoomBy = (f) => zoomAt(v.s * f, cw() / 2, ch() / 2);
  function place(img) { // 화면에 놓을 <img>: 논리 크기는 항상 원본 픽셀 기준(축소본이어도 같은 크기로 보인다)
    img.style.cssText = `position:absolute;left:0;top:0;transform-origin:0 0;max-width:none;width:${v.iw}px;height:${v.ih}px;user-select:none;-webkit-user-drag:none`;
    stage.replaceChildren(img); v.el = img;
  }
  async function ensureFull() { // 확대해서 축소본 해상도가 모자라면 원본을 불러와 교체 (그동안 축소본이 계속 보인다)
    if (!v.thumbMode || !v.el) return;
    const need = v.iw * v.s * (devicePixelRatio || 1);
    if (need <= v.el.naturalWidth * 1.05) return;
    const tok = v.tok, p = v.path; spin.hidden = false;
    const e = await loadImg(p, true).promise;
    if (tok !== v.tok) return; spin.hidden = true;
    if (e.ok) { place(e.img); v.thumbMode = false; apply(); }
  }
  function hud(e) {
    name.textContent = v.path.split('/').pop(); count.textContent = v.list.length > 1 ? `${v.idx + 1} / ${v.list.length}` : '';
    const i = e?.info || {}; meta.textContent = [i.w && i.h ? `${v.iw}×${v.ih}` : v.el ? `${v.el.naturalWidth}×${v.el.naturalHeight}` : '', i.size ? fmtSize(i.size) : ''].filter(Boolean).join(' · ');   // 화면에 보이는 방향(EXIF 회전 반영)의 원본 크기
  }
  async function show(i) {
    const tok = ++v.tok, p = v.list[i]; v.idx = i; v.path = p;
    const e = loadImg(p, false); let timer;
    if (!e.done) timer = setTimeout(() => { if (tok === v.tok) spin.hidden = false; }, 150);   // 바로 안 뜨면 그때만 로딩 표시 (이전 그림은 그대로 유지)
    await e.promise; clearTimeout(timer);
    if (tok !== v.tok) return; spin.hidden = true;
    if (!e.ok) { // 실패 원인을 같이 보여 준다 (오래된 서버면 404)
      const box = el('div', { className: 'iv-err' }, el('div', { textContent: '이미지를 열 수 없습니다: ' + p }));
      stage.replaceChildren(box); v.el = null; hud(e);
      fetch(imgUrl(p, false)).then((r) => { if (!r.ok) box.append(el('div', { className: 'iv-err-sub', textContent: `서버 응답 ${r.status}` + (r.status === 404 ? ' — 서버가 이전 버전으로 실행 중일 수 있습니다. 터미널에서 `ss --stop` 후 앱을 다시 여세요.' : '') })); }).catch(() => box.append(el('div', { className: 'iv-err-sub', textContent: '서버에 연결할 수 없습니다.' })));
      return;
    }
    const info = e.info || {}, L = Math.max(info.w || 0, info.h || 0), tl = Math.max(e.img.naturalWidth, e.img.naturalHeight);
    const k = L && tl ? L / tl : 1;   // 축소본 → 원본 픽셀 배율 (긴 변 기준이라 EXIF 회전과 무관)
    v.iw = Math.max(1, Math.round(e.img.naturalWidth * k)); v.ih = Math.max(1, Math.round(e.img.naturalHeight * k));
    v.thumbMode = k > 1.02; v.info = info;
    if (!o.list && info.mtime != null) t._sig = `${p}|${info.size}|${info.mtime}`;   // 창으로 돌아왔을 때 바뀌었는지 비교할 기준
    place(e.img); setFit(); hud(e);
    if (o.onShow) o.onShow(p, i);
    else if (t.path !== p) { const wasActive = state.active === t.path; t.path = p; if (wasActive) state.active = p; state.selected = p; persistTabs(); renderChrome(); }   // 탭 이름/활성 탭/트리 선택도 따라간다
    preload(i);
  }
  let preTok = 0;
  async function preload(i) { // 진행 방향 우선으로 앞뒤 이미지를 미리 디코딩
    const mine = ++preTok, order = v.dir >= 0 ? [1, 2, -1, 3, -2] : [-1, -2, 1, -3, 2];
    for (const d of order) { const j = i + d; if (j < 0 || j >= v.list.length) continue; await loadImg(v.list[j], false).promise; if (mine !== preTok) return; }
  }
  const go = (d) => { const j = v.idx + d; if (j < 0 || j >= v.list.length) return; v.dir = d; show(j); };
  function setFs(on) { const was = v.fs; v.fs = on; box.classList.toggle('fs', on); if (was && !on && o.onClose) o.onClose(); }   // 갤러리: 전체화면이 끝나면 목록으로
  // 전체화면: 먼저 창 전체를 검정으로 덮고(바로 보임) 화면에 꽉 맞춘 뒤, 진짜 전체화면을 요청한다
  //  · 네이티브 앱: 창 전체화면 (창이 이미 전체화면이면 그대로 — 토글하면 오히려 꺼진다)  · 브라우저: Fullscreen API (사용자 동작 안에서만 됨, 안 되면 창 안을 덮은 채로)
  function enterFs() {
    fsOwner = { box, exitFs };
    v.fitMode = true; setFs(true); if (v.el) setFit();
    const native = window.webkit?.messageHandlers?.fullscreen;
    if (native) { if (!(innerWidth >= screen.width && innerHeight >= screen.height)) { v.ownFs = true; native.postMessage('toggle'); } }
    else if (!document.fullscreenElement) box.requestFullscreen?.().catch(() => {});
  }
  function exitFs() { // 우리가 켠 전체화면만 끈다
    if (fsOwner?.box === box) fsOwner = null;
    const native = window.webkit?.messageHandlers?.fullscreen;
    if (native && v.ownFs) native.postMessage('toggle'); else if (!native && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    v.ownFs = false; setFs(false); if (v.el && v.fitMode) setFit();
  }
  function cmd(c) {
    if (c === 'fit') setFit();
    else if (c === 'actual') zoomAt(1, cw() / 2, ch() / 2);
    else if (c === 'fs') (v.fs ? exitFs : enterFs)();
  }
  // 입력: 휠(확대/가로 스와이프=이동), 드래그(이동), 더블클릭(전체화면), 핀치, 키보드
  box.addEventListener('wheel', (e) => {
    e.preventDefault(); if (!v.el) return;
    if (v.fitMode && !e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.5) { const now = performance.now(); if (Math.abs(e.deltaX) > 24 && now - (v.swipeT || 0) > 450) { v.swipeT = now; go(e.deltaX > 0 ? 1 : -1); } return; }
    const r = stage.getBoundingClientRect(); zoomAt(v.s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0018)), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  let drag = null;
  stage.addEventListener('pointerdown', (e) => { if (e.button !== 0 || v.fitMode) return; drag = { x: e.clientX, y: e.clientY, tx: v.tx, ty: v.ty }; stage.setPointerCapture(e.pointerId); stage.classList.add('grab'); });
  stage.addEventListener('pointermove', (e) => { if (!drag) return; v.tx = drag.tx + e.clientX - drag.x; v.ty = drag.ty + e.clientY - drag.y; clampPan(); apply(); });
  const endDrag = () => { drag = null; stage.classList.remove('grab'); };
  stage.addEventListener('pointerup', endDrag); stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('dblclick', () => cmd('fs'));   // 더블클릭: 전체화면(화면에 꽉 맞춤, 나머지는 검정) ↔ 원래대로. 확대는 휠/핀치/+−/1
  let gs = 1; // Safari/WKWebView 핀치
  stage.addEventListener('gesturestart', (e) => { e.preventDefault(); gs = v.s; });
  stage.addEventListener('gesturechange', (e) => { e.preventDefault(); const r = stage.getBoundingClientRect(); zoomAt(gs * e.scale, (e.clientX ?? r.width / 2 + r.left) - r.left, (e.clientY ?? r.height / 2 + r.top) - r.top); });
  let hideT; const poke = () => { box.classList.add('active'); clearTimeout(hideT); hideT = setTimeout(() => box.classList.remove('active'), 2500); };
  box.addEventListener('mousemove', poke); poke();
  new ResizeObserver(() => { if (!v.el) return; if (v.fitMode) setFit(); else { clampPan(); apply(); } }).observe(stage);
  const onKey = (e) => {
    if (!box.isConnected) { document.removeEventListener('keydown', onKey, true); document.removeEventListener('fullscreenchange', onFsChange); return; }
    if (e.target.closest?.('input, textarea, select, [contenteditable], #sidebar') || e.metaKey || e.ctrlKey || e.altKey) return;   // 트리에 포커스가 있으면 트리의 키(이름 검색·화살표)다
    const k = e.key; let used = true;
    if (k === 'ArrowRight' || k === 'PageDown' || (k === ' ' && !e.shiftKey)) go(1);
    else if (k === 'ArrowLeft' || k === 'PageUp' || (k === ' ' && e.shiftKey)) go(-1);
    else if (k === 'Home') { v.dir = -1; show(0); } else if (k === 'End') { v.dir = 1; show(v.list.length - 1); }
    else if (k === 'f' || k === 'F') cmd('fs');
    else if (k === '0') cmd('fit'); else if (k === '1') cmd('actual');
    else if (k === '+' || k === '=') zoomBy(1.25); else if (k === '-' || k === '_') zoomBy(0.8);
    else if (k === 'Escape' && v.fs) cmd('fs');
    else used = false;
    if (used) { e.preventDefault(); e.stopPropagation(); }
  };
  const onFsChange = () => setFs(document.fullscreenElement === box);
  document.addEventListener('keydown', onKey, true); document.addEventListener('fullscreenchange', onFsChange);
  window.onNativeFullscreen = (on) => { if (box.isConnected) setFs(!!on); };
  imgv.cur = { cmd, zoomBy, refit: () => { if (v.el) setFit(); } };
  if (o.list) { // 갤러리: 목록은 이미 있다. 곧바로 전체화면(검정 배경으로 화면 전체)으로
    v.fs = true; box.classList.add('fs');
    box.enterFs = enterFs;   // 문서에 붙인 직후(더블클릭 처리 안)에 부른다 — 브라우저 Fullscreen API 는 사용자 동작 안에서만 된다
    show(v.idx); return box;
  }
  if (tl || isDrop(t.path)) { show(v.idx); return box; }
  (async () => { // 같은 폴더의 이미지 목록 (트리와 같은 정렬)
    show(0);
    const dir = dirOf(t.path); let ls = childrenCache.get(dir); if (!ls) { try { ls = await loadDir(dir); } catch { ls = []; } }
    const list = ls.filter((x) => !x.dir && IMG_EXT.has(extOf(x.name))).map((x) => (dir ? dir + '/' + x.name : x.name));
    if (list.includes(t.path)) { v.list = list; v.idx = list.indexOf(t.path); hud(null); hud(v.info ? { info: v.info } : null); preload(v.idx); }
  })();
  return box;
}

// ───────── 이미지 갤러리 ─────────
// 폴더를 열면(트리에서 이미지 폴더 클릭, ⌘O / Shift 두 번에 폴더 경로 붙여넣기, 트리 우클릭) 메인 화면에 이미지를 원래 비율 그대로 행 단위로 채워 보여 준다.
// · 썸네일은 서버 축소본(/thumb, 캐시)을 화면 근처에 왔을 때만, 동시에 3개씩 요청 (보이는 것부터)  · 하위 폴더는 맨 앞 폴더 타일
// · 클릭=선택, 더블클릭/Enter=전체화면 보기(검정 배경, ←/→·‹ ›, 앞뒤 미리 디코딩, Esc 로 목록)  · 보고 있는 폴더가 바뀌면 자동 반영
// · 여러 장 선택: ⌘/Ctrl+클릭 하나씩, Shift+클릭(Shift+방향키) 범위, ⌘A 전체, Esc 해제 → ⌘C 복사 / ⌘X 잘라내기 → 트리 폴더·갤러리에서 ⌘V (아래 '파일 클립보드')
const galJoin = (dir, name) => (dir === '/' ? '' : dir) + '/' + name;
const galThumb = (abs, w, ver) => `/thumb?root=%2F&path=${encodeURIComponent(abs.slice(1))}&w=${w}&v=${ver || 0}`;   // v(수정 시각)가 있으면 브라우저가 재확인 없이 캐시를 쓴다
const GAL_GAP = 6;
let galWatch = null;   // { dir, es } : 지금 보이는 갤러리 폴더만 감시 (호스트당 연결 수 한도 때문에 탭마다 열어 두지 않는다)
const galQ = { run: 0, list: [] };

function openGallery(abs, sel = '', preview = false) { // sel: 트리에서 선택해 둘 항목, preview: 트리에서 연 미리보기 탭
  flushAll();
  abs = abs.replace(/\/+$/, '') || '/';
  const p = '@gal' + abs; let t = tabOf(p);
  if (!t) { t = { path: p, kind: 'gallery', dir: abs, content: '', orig: '', mtime: 0, mode: 'view', preview }; state.tabs.push(t); }
  state.active = p; state.selected = sel; persistTabs(); renderAll();
}
function galGo(t, abs) { // 같은 탭에서 다른 폴더로 (하위 폴더 타일, 상위 폴더, 하단 경로)
  abs = abs.replace(/\/+$/, '') || '/';
  const p = '@gal' + abs, other = tabOf(p);
  if (other && other !== t) { state.active = p; persistTabs(); renderAll(); return; }
  galDispose(t); t.path = p; t.dir = abs; state.active = p; persistTabs(); renderAll();
}
function galDispose(t) {
  const g = t.g; if (!g) return;
  g.io?.disconnect(); g.ro?.disconnect(); cancelAnimationFrame(g.raf); clearTimeout(g.refreshT);
  if (g.viewer) g.viewer.remove();
  fsCheck();
  if (galWatch?.dir === t.dir) galUnwatch();
  t.g = null;
}
function galUnwatch() { galWatch?.es.close(); galWatch = null; }
function galWatchDir(t) {
  if (galWatch?.dir === t.dir || typeof EventSource === 'undefined') return;
  galUnwatch();
  const es = new EventSource('/api/dirwatch?root=%2F&path=' + encodeURIComponent(t.dir.slice(1))); let first = true;
  es.onmessage = () => galRefresh(t);
  es.onopen = () => { if (!first) galRefresh(t); first = false; };   // 서버 재시작 후 다시 연결되면 전체 갱신
  galWatch = { dir: t.dir, es };
}
function galRefresh(t) { const g = t.g; if (!g) return; clearTimeout(g.refreshT); g.refreshT = setTimeout(() => galLoad(t), 120); }
// 폴더별 갤러리 목록을 기억해 둔다: 다시 열면 바로 그리고, 뒤에서 다시 읽어 바뀐 것만 반영한다
const galCache = new Map();   // 절대경로 → 목록 (최근 60개)
const galCachePut = (dir, d) => { galCache.delete(dir); galCache.set(dir, d); while (galCache.size > 60) galCache.delete(galCache.keys().next().value); };
async function galLoad(t) {
  const g = t.g; if (!g) return; const seq = ++g.seq, dir = t.dir;
  try { const d = await api('GET', 'gallery', { path: '@ext' + dir }); galCachePut(dir, d); if (seq !== g.seq || t.g !== g) return; if (g.data && JSON.stringify(g.data) === JSON.stringify(d)) return; g.data = d; g.err = null; }
  catch (e) { if (seq !== g.seq || t.g !== g) return; g.err = e.message; g.data = null; }
  galBuild(t);
  if (t.path === state.active) { renderToolbar(); validate(); }
}
const galSort = () => ({ by: store.get('galSort', 'name'), rev: store.get('galSortRev', false) });
function galSorted(list, time) { // 폴더와 이미지에 똑같이 쓴다. 서버는 이름(자연) 정렬로 준다, 시각이 같으면 이름순
  const { by, rev } = galSort();
  if (by === 'new') return [...list].sort((a, b) => (rev ? 1 : -1) * ((a[time] || 0) - (b[time] || 0)));
  return rev ? [...list].reverse() : list;
}

function galleryView(t) {
  let g = t.g;
  if (g?.dom) { // 탭을 다시 열었을 때: 그대로 붙이고, 떨어져 있던 동안의 변경을 다시 읽는다
    galWatchDir(t);
    if (g.data && g.sort !== JSON.stringify(galSort())) galBuild(t);   // 다른 갤러리 탭에서 정렬을 바꿨으면 맞춘다
    if (!g.dom.isConnected) { requestAnimationFrame(() => { g.scroller.scrollTop = g.scroll; }); galRefresh(t); }
    galPaint(t); galRelayout(t); return g.dom;
  }
  g = t.g = { seq: 0, data: null, err: null, tiles: new Map(), dirTiles: new Map(), tileList: [], sel: -1, picked: new Set(), anchor: null, pendingPick: null, scroll: 0, viewer: null };   // sel=커서(번호), picked=고른 이름들, anchor=Shift 범위의 기준
  const root = el('div', { className: 'gal' + (store.get('galNames', true) ? '' : ' nonames'), tabIndex: -1 });
  const sc = el('div', { className: 'gal-scroll' }), grid = el('div', { className: 'gal-grid' });
  root.append(sc); Object.assign(g, { dom: root, scroller: sc, grid });
  sc.onscroll = () => { if (!galHolding(g)) g.scroll = sc.scrollTop; };
  sc.addEventListener('wheel', () => { if (!g.viewer) g.hold = 0; }, { passive: true });   // 직접 스크롤하면 붙잡기를 그만   // 전체화면 보기 중·직후엔 창 크기 변화로 생긴 스크롤은 기억하지 않는다
  g.ro = new ResizeObserver(() => galRelayout(t)); g.ro.observe(sc);
  g.io = new IntersectionObserver((ents) => { for (const e of ents) { e.target._vis = e.isIntersecting; if (e.isIntersecting) galWant(e.target); } }, { root: sc, rootMargin: '900px 0px' });
  root.addEventListener('keydown', (e) => galKey(t, e));
  const cached = galCache.get(t.dir);
  if (cached) { g.data = cached; galBuild(t); galRelayout(t); }   // 화면에 붙은 다음 프레임에 배치
  else sc.replaceChildren(el('div', { className: 'gal-empty', textContent: '불러오는 중…' }));
  galWatchDir(t); galLoad(t);
  requestAnimationFrame(() => { if (root.isConnected && (!document.activeElement || document.activeElement === document.body)) root.focus({ preventScroll: true }); });
  return root;
}
function galTile(t, it) {
  const abs = galJoin(t.dir, it.name), img = el('img', { alt: '', draggable: false, decoding: 'async' });
  const tile = el('div', { className: 'gal-tile', title: it.name }, img, el('span', { className: 'gal-name', textContent: it.name }), el('span', { className: 'gal-chk' }), el('span', { className: 'gal-clip' }));
  Object.assign(tile, { _it: it, _abs: abs, _a: it.w && it.h ? it.w / it.h : 1, _w: 0, _need: 0, _vis: false });
  img.addEventListener('load', () => { // 헤더로 크기를 몰랐거나 EXIF 회전이 있으면 실제 비율로 다시 배치
    tile.classList.add('ok'); const a = img.naturalWidth / img.naturalHeight;
    if (a && Math.abs(a - tile._a) / tile._a > 0.02) { tile._a = a; galRelayout(t); }
  });
  img.addEventListener('error', () => tile.classList.add('bad'));
  const macCtrl = (e) => state.platform === 'darwin' && e.ctrlKey && !e.metaKey;   // macOS 의 Ctrl+클릭은 원래 우클릭 → ⌘+클릭과 같게 쓴다
  tile.onclick = (e) => { if (!macCtrl(e)) galSelect(t, tile._i, true, galHow(e)); };
  const dragArm = window.webkit?.messageHandlers?.dragArm;
  tile.onmousedown = (e) => {
    if (macCtrl(e) && e.button !== 1) { tile._ctrlAt = Date.now(); galSelect(t, tile._i, true, e.shiftKey ? 'add' : 'toggle'); return; }   // 이어서 오는 contextmenu 는 무시 (브라우저마다 button 이 0 또는 2)
    if (e.button !== 0) return;
    loadImg('@ext' + abs, false);   // 더블클릭보다 먼저 전체화면용 이미지를 디코딩해 둔다
    if (dragArm && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { // 앱(macOS): 이대로 끌면 실제 파일로 나간다 → Chrome 업로드 칸·Finder·메신저 등 (Finder 에서 끄는 것과 같음). 고른 것 중 하나를 끌면 고른 것 전부
      const g = t.g, many = g.picked.size > 1 && g.picked.has(it.name);
      dragArm.postMessage(many ? galPicked(t).map((x) => x._abs) : [tile._abs]);
    }
  };
  tile.ondblclick = (e) => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey) galView(t, tile._i); };
  tile.oncontextmenu = (e) => {
    e.preventDefault();
    if (Date.now() - (tile._ctrlAt || 0) < 1500) { tile._ctrlAt = 0; return; }
    galSelect(t, tile._i, false, 'cursor');   // 고른 것 위에서 열면 선택을 그대로 둔다 (Finder 처럼)
    const sel = galPicked(t), n = sel.length, M = modKey(), FM = state.platform === 'darwin' ? 'Finder' : '파일 관리자';
    showMenu(e.clientX, e.clientY, [
      ...(n > 1 ? [] : [['전체화면으로 보기', () => galView(t, tile._i)], ['탭으로 열기', () => openExternal(abs)], ['기본 앱으로 열기', () => revealPath('@ext' + abs, 'open')]]),
      [`${FM}에서 보기`, () => revealPath('@ext' + abs, 'reveal')],
      [`휴지통으로 버리기${n > 1 ? ` (${n}장)` : ''}\t${M}⌫`, () => galTrash(t)],
      ['-'],
      [`복사${n > 1 ? ` (${n}장)` : ''}\t${M}C`, () => galClip(t, 'copy')],
      [`잘라내기${n > 1 ? ` (${n}장)` : ''}\t${M}X`, () => galClip(t, 'cut')],
      ...(clip || state.platform === 'darwin' ? [['이 폴더에 붙여넣기\t' + M + 'V', () => clipPaste(t.dir)]] : []),
      ['-'],
      [`경로 복사${n > 1 ? ` (${n}개)` : ''}\t${M}⇧C`, () => galCopyPaths(t)],
      [`이름 복사${n > 1 ? ` (${n}개)` : ''}`, () => copy(sel.map((x) => x._it.name).join('\n'), '이름 복사됨')],
    ]);
  };
  return tile;
}
function galDirTile(t, sd) {
  const abs = galJoin(t.dir, sd.name);
  const cover = sd.cover ? el('img', { alt: '', draggable: false, loading: 'lazy', decoding: 'async', src: galThumb(galJoin(abs, sd.cover), 256, sd.coverMtime) }) : el('span', { className: 'gal-dir-ic', textContent: '📁' });
  const tile = el('div', { className: 'gal-dir', title: abs + (sd.images ? `  (이미지 ${sd.images}장)` : '') },
    el('div', { className: 'gal-dir-cover' }, cover),
    el('div', { className: 'gal-dir-meta' }, el('span', { className: 'gal-dir-name', textContent: sd.name }), el('span', { className: 'gal-dir-n', textContent: sd.images ? sd.images + '장' : '' })));
  tile.onclick = () => galGo(t, abs);
  tile.oncontextmenu = (e) => {
    e.preventDefault(); const M = modKey();
    showMenu(e.clientX, e.clientY, [
      ['열기', () => galGo(t, abs)],
      ['-'],
      ['여기에 붙여넣기\t' + M + 'V', () => clipPaste(abs)],
      ['여기로 이동\t' + M + '⌥V', () => clipPaste(abs, true)],
      ...(galPicked(t).length ? [['-'], [`고른 ${galPicked(t).length}장을 여기로 이동`, () => galMoveTo(t, abs)]] : []),
    ]);
  };
  return tile;
}
function galBuild(t) {
  const g = t.g, sc = g?.scroller; if (!sc) return;
  if (g.err || !g.data) { g.tileList = []; g.sel = -1; sc.replaceChildren(el('div', { className: 'gal-empty', textContent: g.err ? '폴더를 열 수 없습니다: ' + g.err : '불러오는 중…' })); return; }
  const d = g.data, curName = g.tileList[g.sel]?._it.name, tiles = new Map(), dirTiles = new Map();
  g.sort = JSON.stringify(galSort());
  g.tileList = galSorted(d.images, 'mtime').map((it, i) => { // 바뀌지 않은 타일은 그대로 써서 다시 불러오지 않는다 (자동 갱신 때 깜빡임 없음)
    let tile = g.tiles.get(it.name);
    if (!tile || tile._it.mtime !== it.mtime || tile._it.size !== it.size) { if (tile) g.io.unobserve(tile); tile = galTile(t, it); g.io.observe(tile); }
    imgv.ver.set('@ext' + tile._abs, it.mtime);   // 전체화면 보기도 바뀐 파일은 새로 불러온다
    tile._i = i; tiles.set(it.name, tile); return tile;
  });
  for (const [n, x] of g.tiles) if (!tiles.has(n)) g.io.unobserve(x);
  g.tiles = tiles;
  const dirs = galSorted(d.dirs, 'time').map((sd) => { const k = `${sd.name}|${sd.images}|${sd.cover}|${sd.coverMtime}`; const x = g.dirTiles.get(k) || galDirTile(t, sd); dirTiles.set(k, x); return x; });
  g.dirTiles = dirTiles;
  const pp = g.pendingPick, first = pp && Date.now() - pp.at < 5000 ? g.tileList.find((x) => pp.names.has(x._it.name)) : null;
  if (first) { g.pendingPick = null; g.picked = new Set([...pp.names].filter((n) => tiles.has(n))); g.sel = first._i; g.anchor = first._it.name; requestAnimationFrame(() => first.scrollIntoView({ block: 'nearest' })); }   // 방금 붙여넣은 것들을 골라 둔다
  else {
    g.sel = curName != null ? g.tileList.findIndex((x) => x._it.name === curName) : -1;
    for (const n of g.picked) if (!tiles.has(n)) g.picked.delete(n);   // 사라진(옮겨진) 것은 선택에서 뺀다
  }
  galPaint(t);
  const parts = [];
  if (dirs.length) parts.push(el('div', { className: 'gal-dirs' }, ...dirs));
  parts.push(g.grid);
  if (!d.images.length && !d.dirs.length) parts.push(el('div', { className: 'gal-empty', textContent: '이미지가 없습니다' + (d.others ? ` (다른 파일 ${d.others}개)` : '') }));
  if (d.truncated) parts.push(el('div', { className: 'gal-empty', textContent: `이미지가 많아 처음 ${d.images.length.toLocaleString()}장만 표시합니다 (전체 ${d.total.toLocaleString()}장)` }));
  sc.replaceChildren(...parts);
  galLayout(t);
}
function galRelayout(t) { const g = t.g; if (!g || g.raf) return; g.raf = requestAnimationFrame(() => { g.raf = 0; galLayout(t); }); }
function galLayout(t) { // 행마다 높이를 맞추고 원래 비율 그대로 폭을 채운다 (마지막 행은 늘리지 않음)
  const g = t.g; if (!g?.grid.isConnected) return;
  const W = g.grid.clientWidth - 0.5; if (W <= 0) return;
  const H = store.get('galH', 220), rows = []; let row = [], sum = 0;
  const flush = (last) => {
    if (!row.length) return;
    const fit = (W - GAL_GAP * (row.length - 1)) / sum;
    rows.push({ row, h: Math.max(24, last ? Math.min(H, fit) : fit) }); row = []; sum = 0;
  };
  for (const tile of g.tileList) { row.push(tile); sum += tile._a; if (sum * H + GAL_GAP * (row.length - 1) >= W) flush(false); }
  flush(true);
  const dpr = devicePixelRatio || 1;
  g.grid.replaceChildren(...rows.map(({ row: r, h }) => {
    const div = el('div', { className: 'gal-row' }); div.style.height = h + 'px';
    for (const tile of r) {
      tile.style.width = tile._a * h + 'px'; tile.style.height = h + 'px'; div.append(tile);
      tile._need = Math.min(2048, Math.max(256, Math.ceil((h * dpr * Math.max(tile._a, 1)) / 256) * 256));   // 축소본 긴 변 (256 단위라 캐시가 잘 맞는다)
      galWant(tile);
    }
    return div;
  }));
  if (galHolding(g)) { if (!g.viewer) g.hold = Math.max(g.hold, performance.now() + 700); galKeepPos(t); }   // 창 크기가 계속 바뀌는 동안은 붙잡기를 늘린다
}
function galWant(tile) { // 화면 근처에 있고 지금 해상도가 모자라면 큐에 넣는다
  if (!tile._vis || !tile._need || tile._w >= tile._need || tile._q) return;
  tile._q = true; galQ.list.push(tile); galPump();
}
function galPump() { // 동시에 3개까지 (서버 변환도 3개씩이고, 연결 하나는 다른 요청용으로 남긴다). 보이는 것부터, 지나간 것은 버린다
  while (galQ.run < 3 && galQ.list.length) {
    const i = galQ.list.findIndex((x) => x._vis && x.isConnected);
    if (i < 0) { for (const x of galQ.list) x._q = false; galQ.list = []; return; }
    const tile = galQ.list.splice(i, 1)[0]; tile._q = false;
    if (tile._w >= tile._need) continue;
    tile._w = tile._need; galQ.run++;
    const img = tile.firstChild; let done = false;
    const fin = () => { if (done) return; done = true; galQ.run--; galPump(); };
    img.addEventListener('load', fin, { once: true }); img.addEventListener('error', fin, { once: true });
    img.src = galThumb(tile._abs, tile._w, tile._it.mtime);
  }
}
// how: '' 하나만 · 'toggle' ⌘/Ctrl+클릭 · 'range' Shift+클릭 (기준점부터 여기까지만) · 'add' ⌘/Ctrl+Shift+클릭 (범위를 더함) · 'cursor' 고른 것 안이면 선택은 그대로 두고 커서만
const galHow = (e) => (e.shiftKey ? (e.metaKey || e.ctrlKey ? 'add' : 'range') : e.metaKey || e.ctrlKey ? 'toggle' : '');
function galSelect(t, i, scroll = true, how = '') {
  const g = t.g; if (!g || i < 0 || i >= g.tileList.length) return;
  const name = g.tileList[i]._it.name;
  if (how === 'toggle') { if (!g.picked.delete(name)) g.picked.add(name); g.anchor = name; }
  else if (how === 'range' || how === 'add') {
    let a = g.tileList.findIndex((x) => x._it.name === g.anchor);
    if (a < 0) { a = g.sel >= 0 ? g.sel : i; g.anchor = g.tileList[a]._it.name; }
    if (how === 'range') g.picked = new Set();
    for (let k = Math.min(a, i); k <= Math.max(a, i); k++) g.picked.add(g.tileList[k]._it.name);
  } else if (how !== 'cursor' || !g.picked.has(name)) { g.picked = new Set([name]); g.anchor = name; }
  g.sel = i; galPaint(t);
  if (scroll) g.tileList[i].scrollIntoView({ block: 'nearest' });
  if (t.path === state.active) validate();
}
function galSelectAll(t) {
  const g = t.g; if (!g?.tileList.length) return;
  g.picked = new Set(g.tileList.map((x) => x._it.name)); if (g.sel < 0) g.sel = 0;
  galPaint(t); if (t.path === state.active) validate();
}
function galPaint(t) { // 선택(.sel) · 여러 장일 때 커서(.cur)와 체크 표시 · 복사(.clip)/잘라내기(.cut) 표시
  const g = t.g; if (!g?.dom) return; const multi = g.picked.size > 1;
  g.dom.classList.toggle('multi', multi);
  g.tileList.forEach((x, i) => {
    x.classList.toggle('sel', g.picked.has(x._it.name)); x.classList.toggle('cur', multi && i === g.sel);
    const c = !!clip?.paths.has(x._abs); x.classList.toggle('clip', c); x.classList.toggle('cut', c && clip.mode === 'cut');
  });
}
const galPicked = (t) => (t.g ? t.g.tileList.filter((x) => t.g.picked.has(x._it.name)) : []);
function galVert(g, i, d) { // 위/아래 행에서 가로 위치가 가장 가까운 타일
  const curT = g.tileList[i]; if (!curT) return 0;
  const next = d > 0 ? curT.parentElement.nextElementSibling : curT.parentElement.previousElementSibling;
  if (!next) return i;
  const cx = curT.offsetLeft + curT.offsetWidth / 2; let best = null, bd = Infinity;
  for (const c of next.children) { const dd = Math.abs(c.offsetLeft + c.offsetWidth / 2 - cx); if (dd < bd) { bd = dd; best = c; } }
  return best ? best._i : i;
}
function galCopyPaths(t) { // 고른 이미지들의 전체 경로 (줄마다 하나)
  const ps = galPicked(t).map((x) => x._abs); if (!ps.length) return;
  copy(ps.join('\n'), ps.length > 1 ? `경로 ${ps.length}개 복사됨` : '전체 경로 복사됨');
}
function galClip(t, mode) { // 고른 이미지들을 파일로 복사/잘라내기
  const ps = galPicked(t).map((x) => x._abs);
  if (!ps.length) return toast('먼저 이미지를 고르세요');
  clipSet(ps, mode);
}
async function galMoveTo(t, dest) { const ps = galPicked(t).map((x) => x._abs); if (ps.length) await transfer(ps, dest, true); }
const galFocused = () => cur()?.kind === 'gallery' && !!document.activeElement?.closest?.('.gal') && !cur().g?.viewer;
for (const kind of ['copy', 'cut']) document.addEventListener(kind, (e) => { // 메뉴(네이티브 앱의 편집 > 복사하기/오려두기)로 들어온 요청: 갤러리에서는 고른 이미지를 파일로
  if (!galFocused() || String(getSelection())) return;
  e.preventDefault(); galClip(cur(), kind);
});
// Ctrl+Shift+V (⌘⇧V 도): 글자만 붙여넣기 — 첨부(이미지)·링크 변환 없이 일반 텍스트를 앞뒤 공백을 지워(strip) 넣는다
let plainPasteAt = 0;
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const isTextField = (t) => taOf(t) || t?.closest?.('textarea, input:not([type=checkbox]):not([type=radio]):not([type=button])');
function insertPlain(ta, raw) {
  const text = (raw || '').trim(); if (!text) return;
  ta.focus();
  if (!document.execCommand('insertText', false, text)) { // 실행취소를 유지하려 execCommand 우선
    ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
document.addEventListener('keydown', (e) => {
  if (!((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.code === 'KeyV')) return;
  const ta = isTextField(e.target); if (!ta) return;
  plainPasteAt = Date.now();   // 이어서 오는 paste 이벤트를 글자만 붙여넣기로 (앱: 편집 메뉴가 ⌃⇧V·⌘⇧V 로 paste 를 보낸다)
  // 브라우저의 macOS Ctrl+Shift+V 는 paste 이벤트가 오지 않는다 → 클립보드를 직접 읽는다 (Windows/Linux 의 Ctrl+Shift+V, ⌘⇧V 는 paste 이벤트가 온다)
  if (e.ctrlKey && !e.metaKey && IS_MAC && !window.webkit?.messageHandlers?.edit) {
    e.preventDefault(); plainPasteAt = 0;
    navigator.clipboard?.readText?.().then((s) => insertPlain(ta, s), () => toast('클립보드를 읽지 못했습니다 (브라우저 권한)'));
  }
}, true);
document.addEventListener('paste', (e) => {
  if (Date.now() - plainPasteAt > 1000) return;
  plainPasteAt = 0;
  const ta = isTextField(e.target); if (!ta) return;
  e.preventDefault(); e.stopImmediatePropagation();
  insertPlain(ta, e.clipboardData?.getData('text/plain'));
}, true);
document.addEventListener('paste', (e) => { // 편집 > 붙여넣기 메뉴로 들어온 경우 (단축키는 keydown 에서 이미 처리)
  if (e.target.closest?.('input, textarea, [contenteditable]') || Date.now() - clipKeyAt < 600) return;
  if (galFocused()) { e.preventDefault(); clipPaste(cur().dir); }
  else if (inTree()) { e.preventDefault(); treePaste(false); }
});
function galKey(t, e) {
  const g = t.g; if (!g || e.target.closest?.('input, textarea, [contenteditable]')) return;
  const mod = (e.metaKey || e.ctrlKey) && !String(getSelection()), code = e.code, n = g.tileList.length, k = e.key;
  if (mod && code === 'KeyC') { e.preventDefault(); e.shiftKey ? galCopyPaths(t) : !e.altKey && galClip(t, 'copy'); return; }   // ⌘C 파일로 복사 · ⌘⇧C 경로 복사
  if (mod && code === 'KeyX' && !e.shiftKey && !e.altKey) { e.preventDefault(); galClip(t, 'cut'); return; }
  if (mod && code === 'KeyV' && !e.shiftKey) { e.preventDefault(); clipKeyAt = Date.now(); clipPaste(t.dir, e.altKey); return; }   // ⌘V 붙여넣기 · ⌘⌥V 이동
  if (mod && code === 'KeyA' && !e.shiftKey && !e.altKey) { e.preventDefault(); galSelectAll(t); return; }
  if (mod && k === 'Backspace' && !e.shiftKey && !e.altKey) { e.preventDefault(); if (!g.viewer) galTrash(t); return; }   // ⌘/Ctrl+⌫ 휴지통으로
  if (mod && code === 'KeyZ' && !e.shiftKey && !e.altKey) { e.preventDefault(); galUndoTrash(); return; }   // ⌘/Ctrl+Z 되돌리기
  if (g.viewer || e.metaKey || e.ctrlKey || e.altKey) return;
  let i = g.sel; const how = e.shiftKey ? 'range' : '';   // Shift+방향키: 기준점부터 범위 선택
  if (k === 'Enter' || k === ' ') { if (i >= 0) galView(t, i); }
  else if (k === 'Backspace') { if (g.data?.parent) galGo(t, g.data.parent); }
  else if (k === 'Escape' && g.picked.size) { g.picked = new Set(); g.anchor = null; galPaint(t); validate(); }   // 선택 해제 (커서 위치는 기억해 방향키는 이어서)
  else if (!n) return;
  else if (k === 'ArrowRight') galSelect(t, Math.min(n - 1, i + 1), true, how);
  else if (k === 'ArrowLeft') galSelect(t, Math.max(0, i - 1), true, how);
  else if (k === 'ArrowDown' || k === 'ArrowUp') galSelect(t, i < 0 ? 0 : galVert(g, i, k === 'ArrowDown' ? 1 : -1), true, how);
  else if (k === 'Home') galSelect(t, 0, true, how);
  else if (k === 'End') galSelect(t, n - 1, true, how);
  else return;
  e.preventDefault();
}
function galView(t, i) { // 전체화면 보기: 목록은 갤러리 순서 그대로, 끝내면(Esc/F/⛶) 보던 이미지가 선택된 목록으로
  const g = t.g; if (!g || g.viewer || !g.tileList[i]) return;
  const list = g.tileList.map((x) => '@ext' + x._abs);
  const box = imageViewer({ path: list[i] }, {
    list, idx: i,
    onShow: (_p, j) => galSelect(t, j, false, 'cursor'),
    onClose: () => {
      box.remove(); g.viewer = null; imgv.cur = null;
      g.hold = performance.now() + 1500;   // 창 전체화면이 풀리는 동안(크기가 몇 번 바뀜) 다시 배치돼도 보던 자리로
      galKeepPos(t); requestAnimationFrame(() => galKeepPos(t));
      g.dom.focus({ preventScroll: true });
    },
  });
  g.keep = g.scroller.scrollTop; g.keepSel = g.sel;
  g.viewer = box; g.dom.append(box); box.enterFs();
}
// 휴지통: ⌘/Ctrl+⌫ 로 고른 이미지를 휴지통으로, ⌘/Ctrl+Z 로 마지막 것부터 원래 자리로 되돌린다
const trashUndo = [];   // [{ from, to }] 묶음들 (최근 것이 끝)
async function galTrash(t) {
  const g = t.g; if (!g) return;
  let sel = galPicked(t); if (!sel.length && g.tileList[g.sel]) sel = [g.tileList[g.sel]];
  if (!sel.length) return toast('먼저 이미지를 고르세요');
  const gone = new Set(sel), last = Math.max(...sel.map((x) => x._i));
  const next = g.tileList.slice(last + 1).find((x) => !gone.has(x)) || [...g.tileList.slice(0, last)].reverse().find((x) => !gone.has(x));   // 지운 뒤 커서는 다음 이미지로
  let r; try { r = await api('POST', 'fs/trash', { path: ROOT_ALL }, { paths: sel.map((x) => x._abs) }); }
  catch (e) { return toast('휴지통으로 옮기지 못했습니다: ' + e.message, 3500); }
  if (r.done.length) trashUndo.push(r.done.map((x) => ({ from: x.from, to: x.to })));
  if (clip && r.done.some((x) => clip.paths.has(x.from))) clipClear();
  toast((r.done.length ? `${r.done.length}장 휴지통으로 — ${modKey()}Z 되돌리기` : '') + (r.errors.length ? ` 실패 ${r.errors.length}개 — ${r.errors[0]}` : ''), r.errors.length ? 4500 : 2600);
  if (next) g.pendingPick = { names: new Set([next._it.name]), at: Date.now() };
  g.picked = new Set(); galLoad(t); childrenCache.clear(); renderTree();
}
async function galUndoTrash() {
  const items = trashUndo.pop(); if (!items) return toast('되돌릴 것이 없습니다');
  const byDir = new Map(); for (const x of items) { const d = x.from.slice(0, x.from.lastIndexOf('/')) || '/'; (byDir.get(d) || byDir.set(d, []).get(d)).push(x.to); }
  let n = 0; const errs = [];
  for (const [dir, paths] of byDir) {
    try {
      const r = await api('POST', 'fs/transfer', { path: ROOT_ALL }, { paths, dest: dir, move: true });
      n += r.done.length; errs.push(...r.errors);
      const names = new Set(r.done.map((x) => x.to.split('/').pop()));
      for (const t of state.tabs) if (t.kind === 'gallery' && t.g && (t.g.data?.path || t.dir) === r.dest && names.size) { t.g.pendingPick = { names, at: Date.now() }; galLoad(t); }   // 되돌린 것들을 골라 둔다
    } catch (e) { errs.push(e.message); }
  }
  toast((n ? `${n}장 되돌림` : '되돌리지 못했습니다') + (errs.length ? ` — ${errs[0]}` : ''), errs.length ? 4500 : 2200);
  childrenCache.clear(); renderTree();
}
// 전체화면 보기 동안 창 크기가 바뀌면(네이티브 앱의 창 전체화면) 갤러리가 다시 배치되며 스크롤이 맨 위로 밀릴 수 있다 → 열기 전 위치를 붙잡아 둔다
const galHolding = (g) => !!g.viewer || g.hold > performance.now();
function galKeepPos(t) {
  const g = t.g; if (!g) return;
  if (g.keep == null) return;
  g.scroller.scrollTop = g.scroll = g.keep;   // 목표값은 바꾸지 않는다 (창이 아직 작을 때 잘린 값을 기억하면 위치가 틀어진다)
  const tile = g.tileList[g.sel]; if (tile && !g.viewer && g.sel !== g.keepSel) tile.scrollIntoView({ block: 'nearest' });   // 보기에서 다른 이미지로 넘겼을 때만
}

// ───────── 파일 클립보드: 갤러리에서 복사/잘라내기 → 트리 폴더·갤러리에 붙여넣기 ─────────
// 갤러리에서 ⌘C(복사)·⌘X(잘라내기) → 왼쪽 트리에서 폴더를 고르고(파일을 고르면 그 파일의 폴더) ⌘V, 또는 갤러리 화면에서 ⌘V(지금 폴더).
// 이동: ⌘X 후 ⌘V, 또는 Finder 처럼 ⌘C 후 ⌘⌥V. 하위 폴더 타일 우클릭 → 여기에 붙여넣기/이동. 이름이 겹치면 덮어쓰지 않고 '이름 2.jpg'.
// macOS 는 시스템 클립보드에 '파일'로 올린다 → Finder·메신저에도 붙여넣을 수 있고, Finder 에서 ⌘C 한 파일도 여기로 붙여넣을 수 있다.
// 표시: 복사한 타일은 점선 테두리 + '📋 복사됨' (잘라내기는 흐리게 + '✂ 잘라냄'), 하단 상태바에 개수 (클릭하면 취소). 그 사이 다른 것을 복사하면 표시가 사라진다.
const modKey = () => (state.platform === 'darwin' ? '⌘' : 'Ctrl+');
const ROOT_ALL = '@ext/';   // api(): 경로를 / 기준(절대경로)으로 다룬다
let clip = null, clipKeyAt = 0, clipBusy = false, clipPending = null;   // clip: { mode: 'copy'|'cut', paths: Set(절대경로), cc: macOS 클립보드 changeCount (다른 OS·실패 시 null) }
function clipSet(paths, mode) { return (clipPending = clipSetNow(paths, mode).finally(() => { clipPending = null; })); }   // 바로 이어서 ⌘V 를 눌러도 올린 뒤에 붙여넣는다
async function clipSetNow(paths, mode) {
  let cc = null;
  try { cc = (await api('POST', 'clip/write', { path: ROOT_ALL }, { paths })).cc; }
  catch (e) { toast('시스템 클립보드에 올리지 못했습니다 (이 앱 안에서는 붙여넣을 수 있음): ' + e.message, 3500); }
  clip = { mode, paths: new Set(paths), cc }; clipShow(true);
  toast(`${paths.length}장 ${mode === 'cut' ? '잘라냄' : '복사됨'} — 트리에서 폴더를 고르고 ${modKey()}V`, 2600);
}
function clipClear() { if (!clip) return; clip = null; clipShow(); }
function clipShow(flash) { // 상태바 + 보이는 갤러리의 타일 표시
  const chip = $('#st-clip'), M = modKey(); chip.hidden = !clip;
  if (clip) {
    const cut = clip.mode === 'cut';
    chip.className = cut ? 'cut' : '';
    chip.replaceChildren(el('span', { textContent: `${cut ? '✂' : '📋'} ${clip.paths.size}개 ${cut ? '잘라냄' : '복사됨'}` }), el('span', { className: 'x', textContent: '✕' }));
    chip.title = `${M}V: ${cut ? '옮기기' : '붙여넣기'} — 왼쪽 트리에서 고른 폴더 / 갤러리 화면이면 지금 폴더 / 하위 폴더 타일은 우클릭${cut ? '' : `\n${M}⌥V: 옮기기`}\n클릭: 취소`;
  }
  const t = cur(); if (t?.kind !== 'gallery' || !t.g) return;
  galPaint(t);
  if (flash && clip) for (const x of t.g.tileList) if (clip.paths.has(x._abs)) { x.classList.remove('flash'); void x.offsetWidth; x.classList.add('flash'); }
}
$('#st-clip').onclick = clipClear;
async function clipCheck() { // macOS: 그 사이 다른 것을 복사했으면(changeCount 가 바뀜) 표시를 지운다
  if (clip?.cc == null) return;
  const sys = await api('POST', 'clip/read', { path: ROOT_ALL }).catch(() => null);
  if (clip && sys?.cc != null && sys.cc !== clip.cc) clipClear();
}
for (const kind of ['copy', 'cut']) document.addEventListener(kind, (e) => setTimeout(() => { if (!e.defaultPrevented) clipCheck(); }, 100));   // 글자 복사 등
async function clipPaste(dest, forceMove) { // dest: 절대경로 폴더. forceMove(⌘⌥V): 복사한 것도 옮긴다
  if (clipBusy) return; clipBusy = true;
  try {
    await clipPending;
    let paths = clip ? [...clip.paths] : [], move = clip?.mode === 'cut';
    const sys = await api('POST', 'clip/read', { path: ROOT_ALL }).catch(() => null);
    const viaSys = sys?.cc != null && (!clip || clip.cc != null);   // 시스템 클립보드에 올리지 못한 경우는 앱 안의 것만
    if (viaSys && sys.cc !== clip?.cc) { clipClear(); paths = sys.paths || []; move = false; }   // 다른 곳(Finder 등)에서 복사한 파일 → 시스템 클립보드를 따른다
    if (!paths.length) return toast(`붙여넣을 파일이 없습니다 — 갤러리에서 이미지를 고르고 ${modKey()}C`, 2600);
    const r = await transfer(paths, dest, move || !!forceMove);
    if (r?.move && r.done.length) { // 옮긴 뒤에는 클립보드를 비운다 (옛 위치를 다시 붙여넣지 않게)
      clip = null; clipShow();
      if (viaSys) api('POST', 'clip/write', { path: ROOT_ALL }, { paths: [] }).catch(() => {});
    }
  } finally { clipBusy = false; }
}
async function transfer(paths, dest, move) { // 복사/이동 + 결과 알림 + 화면 갱신
  let r; try { r = await api('POST', 'fs/transfer', { path: ROOT_ALL }, { paths, dest, move }); }
  catch (e) { toast((move ? '옮기기' : '붙여넣기') + ' 실패: ' + e.message, 3500); return null; }
  const n = r.done.length, ren = r.done.filter((x) => x.renamed).length;
  const msg = [n ? `${n}개 ${move ? '옮김' : '붙여넣음'} → ${r.dest.split('/').pop() || '/'}` : '', ren ? `이름이 겹친 ${ren}개는 번호를 붙임` : '',
    r.skipped.length ? `이미 그 폴더에 있는 ${r.skipped.length}개는 그대로` : '', r.errors.length ? `실패 ${r.errors.length}개 — ${r.errors[0]}` : ''].filter(Boolean).join(' · ');
  toast(msg || '바뀐 것이 없습니다', r.errors.length || ren ? 4500 : 2200);
  if (move && clip && r.done.some((x) => clip.paths.has(x.from))) clipClear();   // 클립보드에 있던 것을 다른 방법(타일 우클릭)으로 옮김
  if (n && (r.dest === state.root || r.dest.startsWith(state.root + '/'))) { for (let d = r.dest.slice(state.root.length + 1); d; d = dirOf(d)) state.expanded.add(d); persistTabs(); }   // 붙여넣은 폴더를 트리에서 펼친다
  childrenCache.clear(); renderTree();
  const names = new Set(r.done.map((x) => x.to.split('/').pop()));
  for (const t of state.tabs) if (t.kind === 'gallery' && t.g) {
    if ((t.g.data?.path || t.dir) === r.dest && n) { t.g.pendingPick = { names, at: Date.now() }; galLoad(t); }   // 붙여넣은 것들을 골라 둔다
    else if (move) galRefresh(t);
  }
  return { ...r, move };
}
function treePaste(forceMove) { const d = dirOfSel(); clipPaste(d ? state.root + '/' + d : state.root, forceMove); }   // 고른 폴더 (파일이면 그 파일의 폴더)
document.addEventListener('keydown', (e) => { // 트리: ⌘V 붙여넣기 · ⌘⌥V 옮기기
  if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.code !== 'KeyV' || !inTree() || e.target.closest?.('input, textarea')) return;
  e.preventDefault(); clipKeyAt = Date.now(); treePaste(e.altKey);
}, true);

// ───────── 끌어다 놓기: 창 어디에든 이미지·폴더·파일을 놓으면 바로 연다 ─────────
// · 앱(macOS): 네이티브 셸이 끌고 온 파일의 실제 경로를 window.ssDragPaths 로 알려 준다 → 경로로 연다
//   이미지 = 이미지 탭(한 장이면 같은 폴더 ←/→, 여러 장이면 놓은 것들 사이), 폴더 = 이미지 갤러리, 그 밖의 파일 = 탭 (⌘O 와 같은 방식)
// · 브라우저: 끌어놓은 파일의 경로를 알 수 없다 → 이미지는 메모리(blob)로 바로 보여 준다. 웹 페이지의 이미지를 끌어오면 그 주소로 보여 준다
// · 마크다운 편집기 위에 놓으면 지금처럼 문서에 첨부 (편집기 처리기가 먼저 받아 preventDefault 한다)
const dropHint = el('div', { id: 'drop-hint', hidden: true }, el('div', { className: 'dh-box', textContent: '놓으면 바로 보기' }));
document.body.append(dropHint);
let dropHintT, dropSeq = 0;
function showDropHint(on) { // dragover 는 멈춰 있어도 계속 오므로, 끊기면(창 밖으로 나감) 잠시 뒤 숨긴다
  dropHint.hidden = !on; clearTimeout(dropHintT);
  if (on) dropHintT = setTimeout(() => { dropHint.hidden = true; }, 800);
}
const dragKind = (e) => { const ty = [...(e.dataTransfer?.types || [])]; return ty.includes('Files') ? 'files' : ty.includes('text/uri-list') ? 'url' : null; };
const textTarget = (e) => !!e.target.closest?.('input, textarea, [contenteditable]');
document.addEventListener('dragover', (e) => {
  const k = dragKind(e); if (!k) return;
  if (e.defaultPrevented || (k === 'url' && textTarget(e))) { showDropHint(false); return; }   // 편집기(첨부)·입력창(글자 넣기)이 받는 곳
  e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; showDropHint(true);   // 그냥 두면 창이 그 파일/링크로 이동해 버린다
});
document.addEventListener('dragend', () => showDropHint(false));
document.addEventListener('drop', (e) => {
  showDropHint(false);
  const k = dragKind(e), paths = window.ssDragPaths; window.ssDragPaths = null;
  if (!k || e.defaultPrevented || (k === 'url' && textTarget(e))) return;
  e.preventDefault();
  if (k === 'files') openDropped([...e.dataTransfer.files], paths, [...(e.dataTransfer.items || [])].map((it) => it.webkitGetAsEntry?.() || null));   // 항목 정보는 drop 처리 중에만 읽을 수 있다
  else openDroppedUrl(e.dataTransfer.getData('text/uri-list'), e.dataTransfer.getData('text/html'));
});
// 트리에 놓으면 '열기' 대신 그 폴더로 올린다: 폴더 행 위 → 그 폴더, 그 밖(파일 행·빈 곳) → 트리에서 고른 폴더 (파일을 골랐으면 그 파일의 폴더, 없으면 루트)
// · 앱(macOS): 실제 경로로 복사 (폴더도 통째로) · 브라우저: 파일 내용을 올린다 (폴더는 안 됨). 이름이 겹치면 덮어쓰지 않고 '이름 2.jpg'
const treeBox = $('#tree');
let treeDropRow = null;
function treeDropDir(e) { // → 워크스페이스 기준 폴더 경로 ('' = 루트)
  const row = e.target.closest?.('#tree .row');
  return row?.dataset.dir ? row.dataset.path : dirOfSel();
}
function treeDropMark(dir) {
  const row = dir == null ? null : dir ? treeRows.get(dir) : null;
  if (row === treeDropRow && treeBox.classList.contains('drop-into') === (dir != null)) return;
  treeDropRow?.classList.remove('drop-target'); treeDropRow = row; row?.classList.add('drop-target');
  treeBox.classList.toggle('drop-into', dir != null);
  treeBox.dataset.dropTo = dir == null ? '' : '↓ ' + (dir || state.root.split('/').pop() || '/');
}
let treeDropT;
treeBox.addEventListener('dragover', (e) => {
  if (dragKind(e) !== 'files') return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
  treeDropMark(treeDropDir(e)); clearTimeout(treeDropT); treeDropT = setTimeout(() => treeDropMark(null), 300);   // dragover 가 끊기면(트리 밖으로 나감) 표시를 지운다
});
treeBox.addEventListener('drop', (e) => {
  if (dragKind(e) !== 'files') return;
  e.preventDefault(); clearTimeout(treeDropT); treeDropMark(null);
  const dir = treeDropDir(e), dest = dir ? state.root + '/' + dir : state.root;
  const files = [...e.dataTransfer.files], paths = window.ssDragPaths; window.ssDragPaths = null;
  const entries = [...(e.dataTransfer.items || [])].map((it) => it.webkitGetAsEntry?.() || null);
  if (paths?.length && files.every((f) => paths.some((p) => p.split('/').pop() === f.name))) return transfer(paths, dest, false);   // 앱: 경로로 복사
  treeUpload(files.filter((f, i) => !entries[i]?.isDirectory), dir, files.length);
});
async function treeUpload(files, dir, total) {
  const skipped = total - files.length;
  if (!files.length) return toast('폴더는 올릴 수 없습니다 (브라우저에서는 파일만 — 앱에서는 폴더도 됨)', 3500);
  const size = files.reduce((a, f) => a + f.size, 0); let sent = 0, n = 0, ren = 0; const errs = [];
  const where = dir || state.root.split('/').pop() || '/';
  toast(`${where} 에 올리는 중… (${files.length}개${size > 5 * 1048576 ? ', ' + fmtSize(size) : ''})`, 60000);
  for (const f of files) {
    try {
      const j = await new Promise((resolve, reject) => {
        const x = new XMLHttpRequest();
        x.open('POST', '/api/fs/put?path=' + encodeURIComponent(dir) + '&name=' + encodeURIComponent(f.name));
        x.setRequestHeader('X-SS', '1'); x.setRequestHeader('X-SS-Root', encodeURIComponent(state.root));
        x.setRequestHeader('Content-Type', 'application/octet-stream');
        if (size > 5 * 1048576) x.upload.onprogress = (ev) => ev.lengthComputable && toast(`${where} 에 올리는 중… ${Math.floor(((sent + ev.loaded) / size) * 100)}%`, 60000);
        x.onload = () => { let r = {}; try { r = JSON.parse(x.responseText); } catch {} x.status < 300 ? resolve(r) : reject(new Error(r.error || x.statusText)); };
        x.onerror = () => reject(new Error('연결 끊김'));
        x.send(f);
      });
      n++; if (j.renamed) ren++;
    } catch (err) { errs.push(`${f.name}: ${err.message}`); }
    sent += f.size;
  }
  toast([n ? `${n}개 올림 → ${where}` : '', ren ? `이름이 겹친 ${ren}개는 번호를 붙임` : '', skipped ? `폴더 ${skipped}개는 건너뜀` : '', errs.length ? `실패 ${errs.length}개 — ${errs[0]}` : ''].filter(Boolean).join(' · ') || '올린 것이 없습니다', errs.length || ren || skipped ? 4500 : 2200);
  if (n) {
    for (let d = dir; d; d = dirOf(d)) state.expanded.add(d);
    persistTabs(); childrenCache.clear(); renderTree();
    for (const t of state.tabs) if (t.kind === 'gallery' && t.g && (t.g.data?.path || t.dir) === (dir ? state.root + '/' + dir : state.root)) galLoad(t);
  }
}
const pathKey = (abs) => (abs.startsWith(state.root + '/') ? abs.slice(state.root.length + 1) : '@ext' + abs);   // 워크스페이스 안이면 일반 경로
function openImageList(keys) { // 첫 장을 탭으로. 여러 장이면 ←/→ 는 그 사이에서만
  if (keys.length === 1 && !isDrop(keys[0])) { const t0 = tabOf(keys[0]); if (t0) t0.list = null; return openFile(keys[0]); }   // 한 장: 같은 폴더의 이미지들 사이로 ←/→
  flushAll();
  let t = tabOf(keys[0]);
  if (!t) { t = { path: keys[0], content: '', orig: '', mtime: 0, kind: 'image', mode: 'view' }; state.tabs.push(t); }
  t.list = keys.length > 1 ? keys : null; state.active = t.path; state.selected = ''; persistTabs(); renderAll();
}
async function openPaths(paths) { // 실제 경로들: 그 밖의 파일 → 폴더(갤러리) → 이미지 순으로 열어 이미지가 보이게
  const imgs = [], dirs = [], others = [];
  for (const p of paths) {
    if (IMG_EXT.has(extOf(p))) { imgs.push(p); continue; }
    const isDir = await api('GET', 'browse', { path: p, dot: '1' }).then(() => true, () => false);
    (isDir ? dirs : others).push(p);
  }
  for (const p of others) openExternal(p);
  for (const d of dirs) openGallery(d);
  if (imgs.length) openImageList(imgs.map(pathKey));
}
function openDropped(files, paths, entries) {
  const pathOK = paths?.length && files.every((f) => paths.some((p) => p.split('/').pop() === f.name));   // 이번에 끌어온 파일의 경로인지 확인
  if (pathOK) return openPaths(paths);
  const imgs = files.filter((f, i) => !entries[i]?.isDirectory && (f.type.startsWith('image/') || IMG_EXT.has(extOf(f.name))));
  const skipped = files.length - imgs.length;
  if (skipped) toast(entries.some((x) => x?.isDirectory) ? '폴더는 경로를 ⌘O 에 붙여넣어 여세요 (브라우저에서는 끌어놓은 폴더의 경로를 알 수 없음)' : `이미지가 아닌 파일 ${skipped}개는 열지 않았습니다 (브라우저에서는 경로를 알 수 없음)`);
  if (!imgs.length) return;
  const n = ++dropSeq;
  openImageList(imgs.map((f, i) => { const k = `@drop/${n}.${i}/${f.name}`; dropped.set(k, { url: URL.createObjectURL(f), size: f.size }); return k; }));
}
function openDroppedUrl(uris, html) { // 웹 페이지의 이미지/이미지 링크
  const src = /<img[^>]+src=["']([^"']+)["']/i.exec(html || '')?.[1]?.replace(/&amp;/g, '&');   // 이미지를 끌면 링크(a)보다 이미지 주소가 정확하다
  let u = src && /^(https?:|data:image\/)/i.test(src) ? src : (uris || '').split(/\r?\n/).find((l) => l && !l.startsWith('#'));
  if (!u) return;
  if (/^file:\/\//i.test(u)) return openPaths([cleanPath(u)]);
  if (!/^(https?:|data:image\/)/i.test(u)) return;
  const base = u.startsWith('data:') ? 'image' : decodeURIComponent(u.split(/[?#]/)[0].split('/').pop() || '') || 'image';
  if (u === src || u.startsWith('data:') || IMG_EXT.has(extOf(base))) {
    const k = `@drop/${++dropSeq}.0/${base}`; dropped.set(k, { url: u, size: 0 }); openImageList([k]);
  } else toast('이미지 주소가 아닙니다: ' + u.slice(0, 120));
}

// ───────── 마크다운 첨부 (이미지 / 파일) ─────────
// 편집기에 붙여넣거나 끌어놓은 파일을 서버가 <기준 폴더>/assets/images|files/YYYYMMDD/ 에 저장하고(메모는 memos/images|files/),
// 커서 위치에 이미지는 ![이름](상대경로), 그 밖은 [이름](상대경로) 를 넣는다. 보기에서는 파일 링크가 아이콘·크기가 있는 카드로 보인다.
const clipFiles = (e) => { const cd = e.clipboardData; const f = [...(cd?.files || [])]; return !f.length || (cd.getData('text/plain') && f.every((x) => x.type.startsWith('image/'))) ? [] : f; };   // 텍스트가 같이 있으면(엑셀 등) 평소대로 붙여넣기
const dropFiles = (e) => { const items = [...(e.dataTransfer?.items || [])]; return [...(e.dataTransfer?.files || [])].filter((f, i) => !items[i]?.webkitGetAsEntry?.()?.isDirectory); };   // 폴더는 첨부하지 않는다
const imgStamp = () => { const d = new Date(); return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`; };
function uploadOne(docPath, file, name, onProgress) {
  const { root, rel } = rootRel(docPath);
  return new Promise((resolve, reject) => { // XHR: 큰 파일의 진행률을 보여 주려고
    const x = new XMLHttpRequest();
    x.open('POST', '/api/upload?path=' + encodeURIComponent(rel) + '&name=' + encodeURIComponent(name));
    x.setRequestHeader('X-SS', '1'); x.setRequestHeader('X-SS-Root', encodeURIComponent(root));
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded, e.total);
    x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch {} x.status < 300 ? resolve(j) : reject(new Error(j.error || x.statusText)); };
    x.onerror = () => reject(new Error('업로드 실패 (연결 끊김)'));
    x.send(file);
  });
}
const mdLabel = (s) => s.replace(/([\[\]\\])/g, '\\$1');
async function uploadFiles(t, files) { // 첨부들을 올리고 마크다운 조각 목록을 돌려준다
  const parts = []; let reused = 0, nImg = 0, nFile = 0, dest = '';
  const total = files.reduce((a, f) => a + f.size, 0); let done = 0;
  toast(`첨부 업로드 중… (${files.length}개${total > 5 * 1048576 ? ', ' + fmtSize(total) : ''})`, 60000);
  for (const f of files) {
    const ext = ((f.name.match(/\.([A-Za-z0-9]+)$/) || [])[1] || (f.type.startsWith('image/') ? (f.type.split('/')[1] || 'png').replace('svg+xml', 'svg').replace('jpeg', 'jpg') : '')).toLowerCase();
    const name = !f.name || /^image\.\w+$/i.test(f.name) ? `image-${imgStamp()}${ext ? '.' + ext : ''}` : f.name;   // 붙여넣은 스크린샷은 시각으로 이름을 붙인다
    try {
      const j = await uploadOne(t.path, f, name, total > 5 * 1048576 ? (n) => toast(`첨부 업로드 중… ${Math.floor(((done + n) / total) * 100)}%`, 60000) : null);
      done += f.size; if (j.reused) reused++;
      const label = mdLabel(j.name.replace(/\.[^.]+$/, '') || j.name), link = j.link.replace(/ /g, '%20');
      if (j.kind === 'image') { nImg++; parts.push(`![${label}](${link})`); } else { nFile++; parts.push(`[${mdLabel(j.name)}](${link})`); }
      dest = j.path.replace(/\/[^/]+$/, '/');
    } catch (e) { done += f.size; toast('첨부 실패: ' + f.name + ' — ' + e.message, 4000); }
  }
  if (parts.length) toast(`${[nImg && `이미지 ${nImg}개`, nFile && `파일 ${nFile}개`].filter(Boolean).join(', ')} 첨부됨 → ${dest}` + (reused ? ` (같은 파일 ${reused}개는 재사용)` : ''), 3000);
  return { parts, reused };
}
// 텍스트를 선택한 채 URL 을 붙여넣으면 [선택한 글](URL) 로 바꿈 (처리했으면 true)
function pasteLink(e, ta) {
  const url = (e.clipboardData?.getData('text/plain') || '').trim();
  if (!/^(https?:\/\/|mailto:)\S+$/i.test(url)) return false;
  const a = ta.selectionStart, b = ta.selectionEnd, sel = ta.value.slice(a, b);
  if (a === b || /\n/.test(sel) || /^\[.*\]\(.*\)$/.test(sel)) return false;
  e.preventDefault();
  const out = `[${sel}](${url})`;
  if (!document.execCommand('insertText', false, out)) { // 실행취소를 유지하려 execCommand 우선
    ta.setRangeText(out, a, b, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return true;
}
// Enter: 목록 줄이면 같은 들여쓰기·기호(번호는 +1, 체크박스는 빈 칸)로 다음 항목을 만든다. 빈 항목에서 Enter 면 기호를 지운다. 처리했으면 true
function listEnter(e, ta) {
  if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || e.isComposing || e.keyCode === 229) return false;
  const v = ta.value, s = ta.selectionStart;
  const ls = v.lastIndexOf('\n', s - 1) + 1, nl = v.indexOf('\n', s), le = nl < 0 ? v.length : nl;
  const line = v.slice(ls, le);
  // 코드 블록 안(여는 줄 포함)에서는 목록·인용 기호를 붙이지 않는다 (- ``` { 에서 Enter 가 새 항목 '- ' 을 만들고, 코드 속 '- x' 줄도 목록처럼 이어졌다).
  // 여는 줄에서는 코드가 들어갈 칸(목록 항목이면 기호 뒤)만큼, 코드 안에서는 지금 줄만큼 들여 쓴다. 닫는 줄에서는 평소 Enter
  const pre = v.slice(0, le).split('\n'), role = mdFenceRoles(pre, true)[pre.length - 1];
  if (role) {
    if (role === 3) return false;
    e.preventDefault();
    const fm = role === 1 && /^(\s*)((?:[-*+]|\d+[.)])[ \t]+)?/.exec(line);
    const ind = fm ? fm[1] + ' '.repeat((fm[2] || '').length) : /^[ \t]*/.exec(line)[0];
    document.execCommand('insertText', false, '\n' + (s > ls + /^[ \t]*/.exec(line)[0].length || role === 1 ? ind : ''));
    return true;
  }
  const m = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?(.*)$/.exec(line);
  const endBlock = () => {   // 기호를 지우고 목록/인용을 끝낸다. 앞 줄이 내용이면 빈 줄을 하나 둔다 — 바로 다음 줄에 쓰면 마크다운에서는 앞 항목에 이어 붙기 때문
    // 빈 문자열 insertText 는 WebKit 에서 줄 전체를 지우며 앞 줄과 합쳐 버린다 → 앞 줄바꿈까지 골라 줄바꿈으로 바꾼다
    if (ls > 0) { ta.setSelectionRange(ls - 1, le); document.execCommand('insertText', false, ls > 1 && v[ls - 2] !== '\n' ? '\n\n' : '\n'); }
    else { ta.setSelectionRange(0, le); document.execCommand('delete'); }
  };
  if (!m) {   // 인용(>): 다음 줄도 인용으로 잇고, 빈 인용 줄에서 Enter 면 끝낸다
    const q = /^(\s*>+ ?)(.*)$/.exec(line); if (!q || s < ls + q[1].length) return false;
    e.preventDefault();
    if (!q[2].trim() && s >= le) endBlock(); else document.execCommand('insertText', false, '\n' + q[1]);
    return true;
  }
  if (s < ls + m[1].length + m[2].length + m[3].length) return false;   // 기호 앞/안에서는 평소 Enter
  e.preventDefault();
  if (!m[5].trim() && s >= le) { // 빈 항목에서 Enter: 하위 항목이면 한 단계 내어쓰고, 맨 바깥이면 목록을 끝낸다
    if (m[1]) { ta.setSelectionRange(ls, le); document.execCommand('insertText', false, m[1].replace(/( {1,2}|\t)$/, '') + m[2] + m[3] + (m[4] || '')); }
    else endBlock();
    return true;
  }
  const marker = /^\d+/.test(m[2]) ? `${parseInt(m[2], 10) + 1}${m[2].slice(-1)}` : m[2];
  document.execCommand('insertText', false, '\n' + m[1] + marker + m[3] + (m[4] ? '[ ] ' : ''));
  return true;
}
// Tab / Shift+Tab: 선택한 줄 전체(선택이 없으면 현재 줄)의 들여쓰기를 2칸씩 조절. 처리했으면 true
function indentKey(e, ta, md) {
  if (e.key !== 'Tab' || e.metaKey || e.ctrlKey || e.altKey) return false;
  const v = ta.value, a = ta.selectionStart, ranged = a !== ta.selectionEnd; let b = ta.selectionEnd;
  const ls0 = v.lastIndexOf('\n', a - 1) + 1, lineEnd = v.indexOf('\n', a) < 0 ? v.length : v.indexOf('\n', a);
  if (!e.shiftKey && !ranged && !(md && /^\s*([-*+]|\d+[.)])\s/.test(v.slice(ls0, lineEnd)))) return false;   // 평소 Tab: 커서 위치에 공백 2칸
  e.preventDefault();
  if (ranged && v[b - 1] === '\n') b--;                  // 다음 줄 맨 앞까지 선택된 경우 그 줄은 제외
  const le = v.indexOf('\n', b), end = le < 0 ? v.length : le;
  let firstDelta = 0;
  const out = v.slice(ls0, end).split('\n').map((l, i) => {
    const cut = e.shiftKey ? (l.match(/^( {1,2}|\t)/)?.[0].length || 0) : 0;
    if (i === 0) firstDelta = e.shiftKey ? -cut : 2;
    return e.shiftKey ? l.slice(cut) : '  ' + l;
  }).join('\n');
  ta.setSelectionRange(ls0, end);
  document.execCommand('insertText', false, out);
  if (ranged) ta.setSelectionRange(ls0, ls0 + out.length); else { const c = Math.max(ls0, a + firstDelta); ta.setSelectionRange(c, c); }
  return true;
}
async function attachFiles(files, taOverride) {
  const t = cur(); if (!t || t.kind !== 'md' || !files.length) return;
  if (t.mode === 'smart' && !taOverride) return smartCtx?.attach(files);   // 스마트 편집: 편집 중이 아니면 블록으로 추가
  const ta = taOverride || edTa(); if (!ta) return;
  const { parts } = await uploadFiles(t, files); if (!parts.length) return;
  let ins = parts.join('\n');
  if (ta.classList.contains('sb-ta')) {   // 스마트 편집: 이미지는 글 옆이 아니라 자기 줄에 (커서 앞뒤에 글이 있으면 줄을 바꿔 넣는다)
    const v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
    if (a > 0 && v[a - 1] !== '\n') ins = '\n' + ins;
    if (b < v.length && v[b] !== '\n') ins += '\n';
  }
  ta.focus(); document.execCommand('insertText', false, ins);   // 커서 위치에 삽입 (⌘Z 로 되돌릴 수 있다)
}
function pickFiles() {
  const inp = el('input', { type: 'file', multiple: true });
  inp.onchange = () => attachFiles([...inp.files]);
  inp.click();
}

// ───────── 스마트 편집 (블록 단위 라이브 편집) ─────────
// 문서를 마크다운 블록(문단/제목/목록/코드/표…)으로 나눠 보기처럼 렌더링하고, 블록을 클릭하면 그 자리에서 원문을 편집한다.
// 수정한 블록의 원문만 바뀌므로 나머지 마크다운은 한 글자도 변하지 않는다. (marked.lexer 토큰의 raw 를 이어 붙이면 원문과 같다)
let smartCtx = null;
function smartEditor(t) {
  const pane = el('div', { className: 'pane smart' }), doc = el('div', { className: 'md smart-doc' });
  pane.append(doc);
  const eol = t.content.includes('\r\n') ? '\r\n' : '\n';
  marked.setOptions({ gfm: true, breaks: settings.mdBreaks !== false });   // 줄바꿈 처리는 토큰을 만들 때 정해진다
  const lexFrag = (raw) => lexFix(raw, mdLex(raw, true).reduce((out, tok) => { // raw: 파일의 원래 글자 (보정 전)
    const p = out[out.length - 1];   // 빈 목록 항목 '- ' 의 공백은 목록 토큰이 아니라 뒤의 space 로 떨어져 나온다: 목록에 붙여 둬야 다시 lex 해도 '-' (제목 밑줄) 이 되지 않는다
    if (p && tok.type === 'space' && /^[ \t]+/.test(tok.src) && /(^|\n)[ \t]*(?:[-*+]|\d+[.)])(?: \[[ xX]\])?$/.test(p.raw)) { const w = /^[ \t]+/.exec(tok.src)[0]; p.raw += w; if (tok.src.length > w.length) out.push({ type: 'space', raw: tok.src.slice(w.length), tok }); return out; }
    out.push({ type: tok.type, raw: tok.src, tok }); return out;
  }, []));
  // marked 는 글 끝의 빈 항목 '- ' 를 '-\n' 으로 돌려준다 (없던 줄바꿈이 생긴다 → 항목을 더할 때마다 목록 아래 빈 줄이 하나씩 늘었다). 토큰을 이은 글이 원래 글과 다르면 끝의 공백을 원래대로 맞춘다
  function lexFix(raw, out) {
    if (!out.length || out.map((b) => b.raw).join('') === raw) return out;
    while (out.length > 1 && out[out.length - 1].type === 'space') out.pop();
    const last = out[out.length - 1], body = last.raw.trimEnd(), head = out.slice(0, -1).map((b) => b.raw).join('') + body;
    if (raw.trimEnd() === head) last.raw = body + raw.slice(head.length);
    return out;
  }
  let blocks = lexFrag(t.content.replace(/\r\n/g, '\n')), editIdx = -1, lastIdx = -1, lastLine = -1;   // lastLine: 마지막으로 편집한 원문 줄 (편집 중이 아닐 때 붙여넣은 이미지는 그 아래 줄에)
  doc._blockLines = () => { let line = 1; return blocks.map((b) => { const a = line, n = b.raw.replace(/\s+$/, '').split('\n').length; line += b.raw.split('\n').length - 1; return { a, b: a + n - 1 }; }); };   // 블록 i → 원문 줄 범위 (Git 히스토리용)
  const src = () => blocks.map((b) => b.raw).join('');
  const eof0 = /\n*$/.exec(t.content.replace(/\r\n/g, '\n'))[0];   // 파일 끝 줄바꿈: 블록을 더하고 지우다 보면 늘어난다 → 처음 파일의 개수보다 많으면 맞춘다
  const toContent = (s) => { const e = /\n*$/.exec(s)[0]; if (e.length > Math.max(1, eof0.length) && s.trim()) s = s.slice(0, s.length - e.length) + (eof0 || '\n'); return eol === '\r\n' ? s.replace(/\n/g, '\r\n') : s; };
  const hist = [src()]; let hpos = 0;
  const tailOf = (raw) => raw.slice(raw.trimEnd().length), nls = (x) => (x.match(/\n/g) || []).length;
  // 목록은 블록 전체가 아니라 클릭한 항목만 편집한다. sub: 편집 중인 항목 { k: 몇 번째 항목, pre/post: 그 항목 앞뒤의 원문, body: 항목 원문, tail: 항목 뒤 줄바꿈, ind: 들여쓰기, shown: 입력창에 보이는 글 (들여쓰기를 뺀 것) }
  let sub = null;
  const MARK_ONLY = /^(?:[-*+]|\d+[.)])(?: \[[ xX]\])?$/;
  const FENCE = /^[ \t]*((?:[-*+]|\d+[.)])[ \t]+)?(`{3,}|~{3,})/;   // [1]: 항목 표시 (있으면 여는 줄만 가능), [2]: 울타리
  const LI_LINE = /^[ \t]*(?:[-*+]|\d+[.)])(?:[ \t]|$)/;
  function listItems(b) { // 목록 블록의 항목별 원문 범위 (항목 줄 ~ 다음 항목 줄 앞). 항목 줄 수와 실제 항목 수가 다르면(코드 블록 안의 '- ' 등) null → 블록 전체 편집
    if (!b || b.type !== 'list' || !b.tok) return null;
    const starts = []; let pos = 0, fence = '';
    for (const ln of b.raw.split('\n')) {
      const f = FENCE.exec(ln);
      if (!fence && LI_LINE.test(ln)) starts.push(pos);   // '- ```' 처럼 항목 줄에서 코드 블록이 열리기도 한다
      if (f && (!fence || (f[2][0] === fence && !f[1]))) fence = fence ? '' : f[2][0];
      pos += ln.length + 1;
    }
    const toks = []; const walk = (x) => { if (x.type === 'list_item') toks.push(x); (x.items || x.tokens || []).forEach(walk); }; walk(b.tok);
    if (toks.length !== starts.length || !toks.length) return null;
    // 글만 있는 항목은 이어지는 줄도 한 줄씩 따로 (li: 몇 번째 li 인지, cont: 항목 안의 몇 번째 이어지는 줄인지, simple: 줄마다 나눠 그릴 수 있는지)
    return starts.flatMap((a, q) => {
      const e = q + 1 < starts.length ? starts[q + 1] : b.raw.length, ls = b.raw.slice(a, e).replace(/\s+$/, '').split('\n'), own = (toks[q].tokens || []).filter((x) => !['list', 'space', 'checkbox'].includes(x.type));
      if (!breaksOn() || own.length !== 1 || !['text', 'paragraph'].includes(own[0].type) || brs(own[0]) !== ls.length - 1) return [{ a, b: e, li: q, cont: 0 }];
      let at = a; return ls.map((l, m) => { const x = { a: at, b: m === ls.length - 1 ? e : at + l.length + 1, li: q, cont: m, simple: true }; at = x.b; return x; });
    });
  }
  const brs = (tok) => (tok.tokens || []).filter((x) => x.type === 'br').length;   // 그려질 때 나뉘는 줄 수 - 1 (줄을 넘는 굵은 글씨 등은 세지 않아 줄 수가 어긋난다 → 통째로 편집)
  const Q_PRE = /^ {0,3}>[ \t]?/;
  function quoteLines(b) { // 글만 있는 인용의 줄들 ('> ' 포함). 안에 목록·코드 등이 있으면 null → 통째로 편집
    if (!b || b.type !== 'blockquote' || !b.tok || !breaksOn()) return null;
    const L = b.raw.replace(/\s+$/, '').split('\n'), ps = (b.tok.tokens || []).filter((x) => x.type !== 'space'); if (!ps.length || !L.every((l) => Q_PRE.test(l)) || !ps.every((x) => x.type === 'paragraph')) return null;
    return ps.reduce((n, x) => n + brs(x) + 1, 0) === L.filter((l) => l.replace(Q_PRE, '').trim()).length ? L : null;
  }
  // 문단도 줄마다 따로 편집한다 (줄바꿈이 그대로 줄바꿈으로 보일 때만: 설정 mdBreaks). 문단의 줄들 (끝 공백 줄 제외)
  const breaksOn = () => settings.mdBreaks !== false;
  const paraLines = (b) => (b && b.type === 'paragraph' && b.tok && breaksOn() && b.raw.trim() ? b.raw.replace(/\s+$/, '').split('\n') : quoteLines(b) || rowLines(b));   // 인용·표·코드도 줄마다
  // 표의 행, 닫힌 코드 블록의 줄, 밑줄식 제목('제목⏎===')의 줄. 화면에 없는 줄(표 구분선, ``` 줄, 밑줄)은 ↑/↓ 로 지나갈 때만 보인다
  const rowKind = (b) => (!b?.tok ? '' : b.type === 'table' ? 'table' : b.type === 'code' && b.tok.codeBlockStyle !== 'indented' ? 'code' : b.type === 'heading' && b.raw.trimStart()[0] !== '#' ? 'setext' : '');
  function rowLines(b) {
    const kind = rowKind(b); if (!kind) return null;
    const L = b.raw.replace(/\s+$/, '').split('\n');
    if (kind === 'table') return L.length === b.tok.rows.length + 2 ? L : null;
    if (kind === 'setext') return L.length === 2 ? L : null;
    const a = FENCE.exec(L[0]), z = L.length > 1 && /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(L[L.length - 1]); return a && !a[1] && z && z[1][0] === a[2][0] && z[1].length >= a[2].length ? L : null;
  }
  const itemsCount = (b) => listItems(b)?.length || paraLines(b)?.length || 0;
  const lineNo = (i) => { let n = 0; for (let j = 0; j < i; j++) n += nls(blocks[j].raw); return n; };   // 블록 i 가 원문 몇 번째 줄(0부터)에서 시작하는지
  doc._line = () => (editIdx < 0 ? -1 : lineNo(editIdx) + (sub ? nls(sub.pre) : 0));   // 지금 편집 중인 원문 줄 (0부터)
  doc._subOff = () => (sub ? nls(sub.pre) : 0);   // 편집 중인 항목이 블록의 몇 번째 줄에서 시작하는지 (Git 히스토리의 줄 범위용)
  const rawFor = (i, value) => { // 편집한 텍스트 → 블록의 새 raw (끝 공백 정리, 원래의 줄바꿈 꼬리 유지)
    if (sub?.row === 'code') return sub.pre + value + sub.post;   // 코드: 빈 줄·끝 공백도 그대로
    if (sub?.row) {
      const v = value.replace(/\s+$/, '');
      if (v && !(sub.fresh && /^[\s|]*$/.test(v))) return sub.pre + v + sub.post;
      if (sub.row === 'setext' && !sub.k) return '';
      return sub.pre.replace(/\n$/, '') + (sub.pre ? sub.post : sub.post.replace(/^\n/, ''));   // 비운 행은 지운다
    }
    let body = value.replace(/\s+$/, '');
    if (/(^|\n)[ \t]*(?:[-*+]|\d+[.)])(?: \[[ xX]\])?$/.test(body)) body += ' ';   // 내용 없는 마지막 항목은 '- ' 의 공백을 남긴다 ('-' 만 남으면 윗줄의 제목 밑줄(setext)이 된다)
    if (sub?.para) {   // 문단의 한 줄만 바꾸고 나머지 줄은 그대로
      let v = body.replace(/\s+$/, '');
      if (sub.quote) {
        if (sub.joinPrev) v = v.replace(Q_PRE, '');
        else if (sub.virtual && !v.replace(Q_PRE, '').trim()) return sub.R;   // 새로 연 '> ' 를 비운 채 떠나면 없던 것으로
        else v = v.split('\n').map((l, n) => (n && !Q_PRE.test(l) ? '> ' + l : l)).join('\n');   // 붙여넣은 사진·여러 줄도 인용 안에
      }
      if (sub.split) return sub.pre + '\n' + sub.post;   // 빈 줄에서 Enter: 그 빈 줄이 문단을 나누고, 그 아래에 새 빈 줄
      if (sub.joinPrev) return sub.pre.replace(/\n$/, '') + v + sub.post;   // 줄 맨 앞 Backspace: 윗줄에 붙인다
      if (sub.breakBefore) return sub.pre + '\n' + v + sub.post;   // 줄 맨 앞 Enter: 위에 빈 줄 (문단 나누기)
      if (!sub.virtual && v === sub.shown.replace(/\s+$/, '')) return sub.R;
      if (!v.trim()) {   // 비우면 그 줄을 지운다 (새로 연 줄이면 원래대로)
        if (sub.virtual) return sub.R;
        const r = sub.post.startsWith('\n') ? sub.pre + sub.post.slice(1) : sub.pre.replace(/\n$/, '') + sub.post;
        return r.trim() ? r : '';
      }
      return sub.pre + v + sub.post;
    }
    if (sub) {   // 항목 하나만 바꾸고 나머지 목록은 그대로
      const blank = !body.trim() || (sub.fresh && body.trim() === sub.fresh);
      if (!sub.fresh && body.trimEnd() === sub.shown && sub.ind === sub.ind0) return sub.pre + sub.seg + sub.post;
      if (blank) return sub.post ? sub.pre + sub.post : sub.pre.trim() ? sub.pre.replace(/\s+$/, '') + sub.tail : '';   // 비우면 그 항목만 삭제
      const w = /^(?:[-*+]|\d+[.)])[ \t]+/.exec(body)?.[0].length || 0;   // 이어지는 줄은 항목 글자 위치까지 들여써야 그 항목에 남는다 (덜 들여쓰면 목록이 끊기고 코드 블록이 깨진다)
      let fc = '';   // 코드 블록 안인지 (새 항목 줄 '- ' 은 들여쓰지 않는다)
      return sub.pre + body.split('\n').map((l, n) => {
        const f = FENCE.exec(l), inCode = !!fc; if (f && (!fc || (f[2][0] === fc && !f[1]))) fc = fc ? '' : f[2][0];
        if (!l.trim()) return l;
        return sub.ind + (n && (inCode || !LI_LINE.test(l)) && /^[ \t]*/.exec(l)[0].length < w ? ' '.repeat(w) + l.replace(/^[ \t]+/, '') : l);
      }).join('\n') + sub.tail + sub.post;
    }
    if (!body.trim()) return '';
    if (blocks[i].gap) { const { lead, trail } = gapPads(i, body); return '\n'.repeat(lead) + body + '\n'.repeat(trail); }
    const tail = tailOf(blocks[i].raw), next = blocks[i + 1];
    return body + tail + (!tail && next && next.type !== 'space' ? '\n\n' : '');
  };
  const afterChange = () => { syncDirtyUi(t); validateSoon(); autosave(t); };
  function changed(push = true) {
    t.content = toContent(src());
    if (push) { const s = src(); if (hist[hpos] !== s) { hist.length = hpos + 1; hist.push(s); hpos++; if (hist.length > 200) { hist.shift(); hpos--; } } }
    afterChange();
  }
  function live() { // 입력하는 동안에도 내용/저장 상태를 맞춘다 (⌘S, 메모 자동 저장이 바로 반영)
    const ta = doc.querySelector('.sb-ta'); if (!ta || editIdx < 0) return;
    t.content = toContent(blocks.map((b, i) => (i === editIdx ? rawFor(i, ta.value) : b.raw)).join('')); afterChange();
  }
  function commitEdit() { // 편집 중인 블록을 확정. 반환: { shift: 뒤쪽 블록 인덱스 이동량, last: 확정된 영역의 마지막 블록 인덱스 }
    if (editIdx < 0) return { shift: 0, last: -1 };
    const i = editIdx, ta = doc.querySelector('.sb-ta'); editIdx = -1; if (!ta) { sub = null; return { shift: 0, last: i }; }
    const raw = rawFor(i, ta.value), old = blocks[i];
    lastLine = lineNo(i) + leadOf(i, ta.value) + (sub ? (sub.para ? sub.k - (sub.virtual && !ta.value.trim() ? 1 : 0) : nls(sub.pre)) : Math.max(0, nls(ta.value.replace(/\s+$/, ''))));
    sub = null;
    if (raw === old.raw && !old.fresh) return { shift: 0, last: i };
    if (!raw && old.gap) { // 새로 연 줄을 비운 채 떠남: 열면서 더한 줄바꿈을 빼 원래대로 (gap.top: 위 블록 끝에, gap.pad: 아래 빈 줄 앞에 더한 수)
      const lo = blocks[i - 1], hi = blocks[i + 1]; let cut = 1;
      if (hi?.type === 'space') { hi.raw = hi.raw.slice(old.gap.pad); if (!hi.raw || lo?.type === 'space') { if (lo?.type === 'space') lo.raw += hi.raw; cut = 2; } }
      if (lo && lo.type !== 'space') { let n = old.gap.top, r = lo.raw; while (n-- > 0 && r.endsWith('\n')) r = r.slice(0, -1); if (r !== lo.raw) blocks[i - 1] = { ...lo, raw: r }; }
      blocks.splice(i, cut); if (toContent(src()) !== t.content || src() !== hist[hpos]) changed();   // 빈 줄을 지나가기만 했으면 저장할 것도 없다
      return { shift: -cut, last: i - 1 };
    }
    if (!raw && old.fresh) { // 비어 있는 채로 만든 새 블록을 버리면 같이 추가했던 빈 줄도 정리
      const lo = blocks[i - 1]?.added ? 1 : 0, hi = blocks[i + 1]?.added ? 1 : 0;
      blocks.splice(i - lo, 1 + lo + hi); changed(); return { shift: -(1 + lo + hi), last: i - lo - 1 };
    }
    const repl = raw ? lexFrag(raw) : [];
    blocks.splice(i, 1, ...repl); changed(); return { shift: repl.length - 1, last: i + repl.length - 1 };
  }
  function insertBlockAfter(i, body) { // 블록 i 바로 뒤에 새 블록(들)을 넣고 첫 새 블록의 인덱스를 반환. 앞뒤 간격은 정확히 빈 줄 하나가 되게 맞춘다
    const ins = [], newBlocks = body ? lexFrag(body) : [{ type: 'paragraph', raw: '', tok: null, fresh: true }];
    const at = i < 0 ? 0 : i + 1, sp = (raw) => ({ type: 'space', raw, tok: null, added: !body });
    if (i >= 0) {   // 앞 블록이 이미 갖고 있는 줄바꿈(문단 끝의 '\n', 파일 끝 개행)을 세어 모자란 만큼만 넣는다 — 그냥 '\n\n' 을 넣으면 빈 줄이 하나 더 생긴다
      const have = nls(blocks[i].type === 'space' ? blocks[i].raw : tailOf(blocks[i].raw));
      if (have < 2) ins.push(sp('\n'.repeat(2 - have)));
      if (at >= blocks.length && have && blocks[i].type !== 'space') newBlocks.push(sp('\n'));   // 파일이 개행으로 끝났으면 새 블록 뒤에도 개행을 둔다
    }
    ins.push(...newBlocks);
    if (blocks[at] && blocks[at].type !== 'space') ins.push(sp('\n\n'));
    blocks.splice(at, 0, ...ins);
    return at + (ins[0].type === 'space' ? 1 : 0);
  }
  // 블록 i (-1 = 문서 맨 앞) 아래의 빈 줄: ws = 다음 블록까지의 원문, n = 빈 줄 수 — 화면에도 그만큼만 보인다 (render 의 sb-gap. 빈 줄이 없으면 블록이 바로 붙는다)
  function gapBelow(i) {
    const sp = blocks[i + 1]?.type === 'space' ? blocks[i + 1] : null, ws = (i >= 0 ? tailOf(blocks[i].raw) : '') + (sp ? sp.raw : '');
    return { sp, ws, n: nls(ws) - (i >= 0 ? 1 : 0) };
  }
  // 빈 줄 없이 붙여 써도 되는 사이인가 (마크다운이 한 블록으로 합쳐 읽지 않는가). follows: 그 블록 바로 아랫줄에 문단을 써도 되는가, precedes: 그 블록 바로 윗줄에 문단을 써도 되는가
  // (문단끼리는 한 문단의 줄이 된다 — 줄바꿈을 그대로 보일 때는 화면에서도 그냥 다음 줄. 목록·인용·표 아래는 빈 줄이 없으면 그 안으로 들어가고, 구분선 위는 제목 밑줄이 된다)
  const follows = (b) => !!b && (b.type === 'heading' || b.type === 'code' || b.type === 'hr' || (b.type === 'paragraph' && breaksOn()));
  const precedes = (b) => !!b && (b.type === 'list' || b.type === 'blockquote' || (b.type === 'paragraph' && breaksOn()) || (b.type === 'heading' && b.raw.trimStart()[0] === '#') || (b.type === 'code' && b.tok?.codeBlockStyle !== 'indented'));
  // 블록 i (-1 = 문서 맨 앞) 아래에 새 문단을 열고 그 인덱스를 반환. top: 위 블록 끝에서 몇 번째 줄인가 (1 = 바로 아랫줄, 2 = 빈 줄 하나 띄우고 …), bottom: 아래 블록과의 줄바꿈 수 (최소)
  // consume: 그 자리의 빈 줄을 쓴다 / 아니면 줄을 새로 더한다 (Enter). 마크다운이 빈 줄을 요구하는 곳(목록 아래 등)은 모자란 만큼 더한다. body: 새 문단의 처음 글
  // exact: 파일에 있는 빈 줄을 그대로 연다 (클릭·↑↓). 아무것도 더하지 않으니 화면도 파일도 그대로이고, 필요한 빈 줄은 글을 쓴 뒤에 더한다 (gapPads)
  function openBelow(i, { top = 1, bottom = 1, consume = false, exact = false, body = '' } = {}) {
    const A = i >= 0 ? blocks[i] : null; let q = i + 1, ws = A ? tailOf(A.raw) : '';
    while (q < blocks.length && blocks[q].type === 'space') ws += blocks[q++].raw;
    const next = blocks[q] || null, total = nls(ws);
    if (exact) { consume = true; bottom = 0; } else {
    top = A ? Math.max(top, follows(A) ? 1 : 2) : consume ? Math.max(0, top) : 0;
    bottom = next ? Math.max(bottom, precedes(next) ? 1 : 2) : total ? 1 : 0;   // 문서 끝: 파일이 줄바꿈으로 끝났으면 새 줄 뒤에도 둔다
    }
    let lo = '\n'.repeat(top), rest = ws, extra = top;
    if (consume) { let cut = 0, c = 0; for (; c < top && c < total; c++) cut = ws.indexOf('\n', cut) + 1; extra = top - c; lo = ws.slice(0, cut) + '\n'.repeat(extra); rest = ws.slice(cut); }
    const pad = Math.max(0, bottom - nls(rest));
    const fresh = { type: 'paragraph', raw: body, tok: null, fresh: true, gap: { top: extra, pad } }, hi = { type: 'space', raw: '\n'.repeat(pad) + rest, tok: null }, ins = [];
    if (A) blocks[i] = { ...A, raw: A.raw.trimEnd() + lo }; else if (lo) ins.push({ type: 'space', raw: lo, tok: null });
    ins.push(fresh, hi);
    blocks.splice(i + 1, q - i - 1, ...ins);
    return i + 1 + ins.indexOf(fresh);
  }
  // 글 a 바로 아랫줄에 글 b 를 빈 줄 없이 써도 되는가 (a 가 그대로이고 b 도 따로 읽히는가). 문단+문단, 목록+목록처럼 이어지는 것은 그대로 이어 쓰는 것이라 괜찮다
  const solid = (raw) => lexFrag(raw).filter((b) => b.type !== 'space');
  function sits(a, b) {
    a = a.trimEnd(); b = b.trim(); if (!a || !b) return true;
    const A = solid(a), B = solid(b), re = solid(a + '\n' + b), x = A[A.length - 1], y = B[0]; if (!x || !y) return true;
    if (re.length === A.length + B.length && [...A, ...B].every((o, m) => o.type === re[m].type)) return true;
    return re.length === A.length + B.length - 1 && x.type === y.type && (x.type === 'list' || x.type === 'blockquote' || (x.type === 'paragraph' && breaksOn())) && re[A.length - 1].type === x.type;
  }
  function gapPads(i, body) { // 새로 연 줄 i 에 body 를 쓸 때 앞뒤에 모자란 빈 줄 (lead: 위, trail: 아래)
    const { n, p } = gapAbove(i); let q = i + 1, below = 0;
    while (q < blocks.length && blocks[q].type === 'space') below += nls(blocks[q++].raw);
    const next = blocks[q];
    return { lead: p >= 0 && n < 1 && !sits(blocks[p].raw, body) ? 1 : 0, trail: next ? Math.max(0, (below > 1 || sits(body, next.raw) ? 1 : 2) - below) : 0 };
  }
  const leadOf = (i, value) => (blocks[i].gap && value.trim() ? gapPads(i, value.replace(/\s+$/, '')).lead : 0);
  const backToBlock = (i) => { while (i >= 0 && blocks[i].type === 'space') i--; return i; };
  const nextBlock = (i) => { i++; while (i < blocks.length && blocks[i].type === 'space') i++; return i < blocks.length ? i : -1; };
  function editGap(i, line) { // 블록 i 아래의 line 번째 빈 줄을 그 자리에서 편집한다
    const prev = editIdx, here = prev >= 0 && prev === i && blocks[i].fresh ? gapAbove(i).n + 1 - blocks[i].gap?.top : 0, r = commitEdit();
    if (prev >= 0 && i > prev) i += r.shift;
    else if (prev >= 0 && i === prev) { if (r.shift < 0) line += here || 0; i = r.last; }   // 비워 둔 줄 아래를 눌렀다: 그 줄도 같은 빈 줄들 중 하나다
    i = backToBlock(i);
    const { n } = gapBelow(i);
    if (line >= n) { const q = nextBlock(i); if (q >= 0) return editStart(q); line = n - 1; }   // 새 줄을 거두면서 그 아래 빈 줄도 없어졌다
    if (line < 0) return editEnd(i);
    startEdit(openBelow(i, { top: line + (i >= 0 ? 1 : 0), exact: true }), 0);
  }
  function editEnd(i) { // 블록 i 의 마지막 줄 끝에 커서
    const ls = blocks[i].raw.replace(/\s+$/, '').split('\n'), no = lineNo(i) + ls.length - 1; normalize(); editLine(no, ls[ls.length - 1].length);
  }
  function editStart(i) { const no = lineNo(i), m = blocks[i].type === 'list' ? /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/.exec(blocks[i].raw)?.[0].length || 0 : 0; normalize(); editLine(no, m); }   // 블록 i 의 첫 줄 맨 앞(목록은 기호 뒤)에 커서
  // 블록 i 아래의 m 번째 빈 줄을 파일에서 지운다. 마지막 빈 줄이면 위아래가 붙는데, 그러면 표·코드 등이 깨지는 사이는 지우지 않는다 (false)
  function cutBlank(i, m) {
    const A = i >= 0 ? blocks[i] : null; let q = i + 1, ws = A ? tailOf(A.raw) : '';
    while (q < blocks.length && blocks[q].type === 'space') ws += blocks[q++].raw;
    const parts = ws.split('\n'), n = parts.length - (A ? 2 : 1), next = blocks[q]; if (m < 0 || m >= n) return false;
    let redo = null;
    if (n === 1 && A && next && !sits(A.raw, next.raw)) {
      if (next.type === 'hr' && next.raw.trim()[0] === '-') { redo = { ...lexFrag(next.raw.replace(/-/g, '*'))[0] }; if (!sits(A.raw, redo.raw)) return false; }   // 글 바로 아래의 '---' 는 제목 밑줄이 된다 → 같은 구분선인 '***' 로
      else if (!(next.type === 'paragraph' && ['list', 'blockquote', 'paragraph'].includes(A.type))) return false;   // 목록·인용 아래의 글은 그 항목의 다음 줄이 된다
    }
    parts.splice(A ? m + 1 : m, 1); ws = parts.join('\n');
    if (redo) blocks[q] = redo;
    if (A) { blocks[i] = { ...A, raw: A.raw.trimEnd() + ws }; blocks.splice(i + 1, q - i - 1); } else blocks.splice(0, q, ...(ws ? [{ type: 'space', raw: ws, tok: null }] : []));
    return true;
  }
  function dropLine(dir) { // 비어 있는 줄에서 Backspace(-1) / Delete(1): 그 줄을 지우고 윗줄 끝 / 아랫줄 앞으로. 일반 편집기와 같다
    const cur = blocks[editIdx], extra = cur.gap.top, m = gapAbove(editIdx).n - extra; doc.querySelector('.sb-ta').value = '';
    const i = backToBlock(commitEdit().last);
    if (!extra && cutBlank(i, m)) changed();   // extra: Enter 로 방금 연 줄이라 거두기만 하면 된다
    const { n } = gapBelow(i), q = nextBlock(i);
    if (dir < 0 && m > 0) return editGap(i, m - 1);
    if (dir < 0 && i >= 0) return editEnd(i);
    const at = Math.max(0, m + (extra ? 1 : 0));
    if (at < n) return editGap(i, at);
    if (q >= 0) return editStart(q);
    if (i >= 0) return editEnd(i);
    render();
  }
  // 빈 줄 없이 붙어 있는 블록들은 함께 다시 읽는다 — 바로 윗줄·아랫줄에 쓴 글은 마크다운에서 같은 문단·목록이 되기도 한다 (보기·저장한 파일과 같게). 바뀐 것이 있으면 true
  function normalize() {
    let any = false;
    for (let i = 0; i < blocks.length; i++) {
      if (blocks[i].type === 'space' || !blocks[i].raw) continue;
      let end = i;
      for (;;) {   // 다음 블록까지 줄바꿈이 하나뿐이면 이어진 구간 (비어 있는 새 블록은 건드리지 않는다)
        let q = end + 1, ws = tailOf(blocks[end].raw);
        while (q < blocks.length && blocks[q].type === 'space') ws += blocks[q++].raw;
        if (q >= blocks.length || !blocks[q].raw || nls(ws) > 1) break;
        end = q;
      }
      if (end > i) {
        const old = blocks.slice(i, end + 1), re = lexFrag(old.map((b) => b.raw).join(''));
        if (re.length !== old.length || re.some((b, m) => b.type !== old[m].type || b.raw !== old[m].raw)) { blocks.splice(i, old.length, ...re); any = true; end = i + re.length - 1; }
      }
      i = end;
    }
    return any;
  }
  function locate(no) { // 원문의 no 번째 줄(0부터)이 든 블록 j 와 그 안의 자리 k (목록 = 항목 번호, 문단 = 줄 번호, 그 밖 = -1), rel: 블록 안에서 몇 번째 줄
    let line = 0;
    for (let j = 0; j < blocks.length; j++) {
      const raw = blocks[j].raw, c = raw.replace(/\s+$/, '').split('\n').length;
      if (blocks[j].type !== 'space' && raw && no >= line && no < line + c) {
        const rel = no - line, its = listItems(blocks[j]); let k = -1;
        if (its) its.forEach((x, m) => { if (nls(raw.slice(0, x.a)) <= rel) k = m; }); else if (paraLines(blocks[j])) k = rel;
        return { j, k, rel, its };
      }
      line += nls(raw);
    }
    return null;
  }
  const lvl = (v) => /^(#{1,6})\s/.exec(v)?.[1].length || 0;
  let measureCtx = null;
  // 글자 폭: font 단축 속성은 WebKit(맥 앱)에서 빈 문자열이라 낱낱의 속성으로 만든다
  const textW = (txt, ta) => { if (!txt) return 0; measureCtx ||= document.createElement('canvas').getContext('2d'); const cs = getComputedStyle(ta); measureCtx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; return measureCtx.measureText(txt).width; };
  function fit(ta) { // 높이 자동 + 입력 중 즉시 서식 (## → 제목 크기)
    if (sub?.row) {
      ta.className = 'sb-ta' + (sub.row === 'setext' && !sub.k ? ' h' + blocks[editIdx].tok.depth : '');
      if (sub.row === 'table') { ta.style.width = '100%'; ta.style.minWidth = Math.ceil(textW(ta.value, ta)) + 12 + 'px'; }
      ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; return;
    }
    ta.className = 'sb-ta' + (lvl(ta.value) ? ' h' + lvl(ta.value) : '') + (/^\s*(```|~~~)/.test(ta.value) ? ' code' : '') + (/^>/.test(ta.value) ? ' quote' : '');
    // 표시('- ', '## ')는 왼쪽 여백에 걸어 두어 글자가 볼 때와 같은 자리에 오게 한다 (클릭해도 글이 옆으로 밀리지 않는다)
    // 목록을 새로 쓰는 중인 문단('- 첫 항목')과 인용('> ')도 그려질 자리(목록·인용의 들여쓰기)에 맞춘다
    const li = ta.parentElement?.classList.contains('li-edit') ? ta.parentElement : null, first = ta.value.split('\n', 1)[0], code = ta.classList.contains('code');
    const LIST_PRE = /^(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/, listLike = !li && !code && LIST_PRE.test(first), quote = !li && !code && /^>/.test(first);
    const pre = ((li || listLike) ? LIST_PRE : quote ? /^>[ \t]?/ : /^#{1,6}[ \t]+/).exec(first)?.[0] || '';
    let off = -textW(pre, ta);
    if (listLike || (quote && pre)) { const pr = el(quote ? 'blockquote' : 'ul'); ta.parentElement.append(pr); const c = getComputedStyle(pr); off += parseFloat(c.paddingLeft) + parseFloat(c.borderLeftWidth); pr.remove(); }
    if ((li || listLike) && /\[[ xX]\]/.test(pre)) { const cb = el('span'); cb.innerHTML = '<input type="checkbox"> '; ta.parentElement.append(cb); off += cb.getBoundingClientRect().width; cb.remove(); }   // 할 일 항목: 볼 때는 체크박스 뒤에서 글이 시작한다
    ta.style.marginLeft = off ? off + 'px' : ''; ta.style.width = off ? `calc(100% + ${-off}px)` : '';
    ta.closest('.sb')?.classList.toggle('hang', !li && off < 0);   // 제목: 편집 표시줄을 '##' 왼쪽으로
    ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px';
  }
  const imgFiles = clipFiles;
  function makeEditor(value) {
    const ta = el('textarea', { className: 'sb-ta', value, spellcheck: false, rows: 1 });
    ta._v0 = value;
    ta.oninput = (e) => { fit(ta); live(); if (e.inputType === 'insertFromPaste' && ta.value.includes('\n')) splitPasted(ta); };
    ta.onkeydown = (e) => onKey(e, ta);
    ta.onblur = () => setTimeout(() => { if (doc.isConnected && editIdx >= 0 && !doc.contains(document.activeElement)) finish(); }, 0);   // 문서를 새로 그려 떨어져 나간 편집기는 손대지 않는다 (예전 내용으로 새 내용을 덮어쓴다)
    ta.addEventListener('paste', (e) => { if (pasteLink(e, ta)) return; const f = imgFiles(e); if (f.length) { e.preventDefault(); attachFiles(f, ta); } });
    ta.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
    ta.addEventListener('drop', (e) => { const all = dropFiles(e); if (!all.length) return; e.preventDefault(); attachFiles(all, ta); });
    return ta;
  }
  function splitPasted(ta) { // 여러 줄을 붙여넣으면 바로 줄마다 그리고, 커서가 있는 줄만 입력창으로 (코드·표·통째로 편집하는 블록은 그대로)
    const v = ta.value, b = blocks[editIdx]; if (!sub && !b.fresh && b.type !== 'heading') return; if (/^\s*(```|~~~|\|)/.test(v)) return;
    const head = v.slice(0, ta.selectionStart), body = head.trimEnd(), cut = body.length < head.length && head.slice(body.length).includes('\n');   // 줄바꿈으로 끝나는 글이면 마지막 글 줄 끝에
    const no = doc._line() + leadOf(editIdx, v) + nls(cut ? body : head), back = cut ? 0 : v.slice(head.length).split('\n', 1)[0].length;
    commitEdit(); normalize(); goLine(no, Math.max(0, (src().split('\n')[no] || '').length - back));
  }
  const cleaned = new Map();   // 변환한 HTML → 정화한 HTML. 줄을 옮길 때마다 전체를 다시 정화하면 큰 파일에서 느리다
  function blockHtml(b) {
    const raw = marked.parser([b.tok]); let html = cleaned.get(raw);
    if (html === undefined) { if (cleaned.size > 5000) cleaned.clear(); cleaned.set(raw, (html = mdSanitize(raw))); }
    return html;
  }
  function blockEl(b, i) {
    const d = el('div', { className: 'sb' + (i === editIdx ? ' editing' : '') }); d.dataset.i = i;
    if (i === editIdx && !sub) { d.append(makeEditor(b.raw.replace(/\s+$/, ''))); return d; }
    try { d.append(...renderMarkdown(t, blockHtml(b)).childNodes); } catch { d.textContent = b.raw; }
    d.querySelectorAll('input[type=checkbox]').forEach((c, k) => { c.disabled = false; c.onchange = () => toggleTask(i, k); });
    const lns = paraLines(b) ? paraSplit(d, b) : null;
    if (b.type === 'list') listSplit(d, b);
    if (rowKind(b) && paraLines(b)) {
      const ok = rowSplit(d, b, i === editIdx && sub?.row ? sub.k : -1); if (i !== editIdx || ok) return d;
      sub = null; d.replaceChildren(makeEditor(b.raw.replace(/\s+$/, ''))); return d;
    }
    if (i === editIdx && sub?.para) {   // 문단: 편집 중인 줄 자리에만 입력창 (새 줄이면 그 자리에 끼워 넣는다)
      if (!lns) { sub = null; d.replaceChildren(makeEditor(b.raw.replace(/\s+$/, ''))); return d; }
      const w = el('div', { className: sub.virtual ? 'ln-edit' : 'sb-ln ln-edit' }); w.append(makeEditor(sub.virtual ? sub.shown : sub.shown.replace(/\s+$/, '')));
      if (sub.virtual) lns[0].parentNode.insertBefore(w, lns[sub.k] || null); else lns[sub.k].replaceWith(w);
      return d;
    }
    if (i === editIdx) {   // 목록: 편집 중인 항목 자리에만 입력창을 넣는다 (하위 목록과 다른 항목은 그려진 그대로)
      const li = d.querySelectorAll('li')[sub.li], one = li?._lns;
      if (one && sub.cont) { const w = el('div', { className: 'ln-edit' }); w.append(makeEditor(sub.shown)); one[sub.cont].replaceWith(w); return d; }   // 항목의 이어지는 줄
      if (!li) { sub = null; d.replaceChildren(makeEditor(b.raw.replace(/\s+$/, ''))); return d; }
      if (one) { one[0].remove(); li.querySelector(':scope > input[type=checkbox]')?.remove(); }
      else for (const n of [...li.childNodes]) if (!(n.nodeType === 1 && (n.tagName === 'UL' || n.tagName === 'OL'))) n.remove();
      li.prepend(makeEditor(sub.shown + (MARK_ONLY.test(sub.shown) ? ' ' : ''))); li.classList.add('li-edit');   // 내용 없는 항목은 끝 공백이 잘려 '-' 만 남아 있다: 입력창에는 '- ' 로
      return d;
    }
    return d;
  }
  function rowSplit(d, b, k) { // 표·코드·밑줄식 제목: 줄마다 data-k 를 달고, 편집 중인 줄 k 자리에 입력창을 넣는다. 그린 줄 수가 안 맞으면 false
    const L = paraLines(b), kind = rowKind(b), box = () => { const w = el('div', { className: 'ln-edit' }); w.append(makeEditor(L[k])); return w; };
    if (kind === 'setext') {
      const h = d.querySelector('h1, h2'); if (!h) return false;
      h.dataset.k = 0; if (k === 0) h.replaceWith(box()); else if (k === 1) h.after(box()); return true;
    }
    if (kind === 'table') {
      const trs = [...d.querySelectorAll('tr')]; if (trs.length !== L.length - 1) return false;
      trs.forEach((x, m) => { x.dataset.k = m ? m + 1 : 0; }); if (k < 0) return true;
      const tr = el('tr', { className: 'tr-edit' }), td = el('td', { colSpan: trs[0].children.length || 1 }); td.append(box()); tr.append(td);
      if (k === 1) trs[0].after(tr); else trs[k ? k - 1 : 0].replaceWith(tr); return true;
    }
    const code = d.querySelector('pre > code'), n = L.length - 2; if (!code) return false;   // mermaid 처럼 다르게 그리는 것은 통째로
    const text = code.textContent, lines = [[]];   // 색칠한 조각을 줄 단위로 나눈다 (여러 줄에 걸친 조각은 줄마다 같은 모양으로)
    const walk = (node, wrap) => { for (const c of node.childNodes) {
      if (c.nodeType === 3) c.data.split('\n').forEach((x, m) => { if (m) lines.push([]); if (x) lines[lines.length - 1].push(wrap(document.createTextNode(x))); });
      else walk(c, (x) => { const w = c.cloneNode(false); w.append(x); return wrap(w); });
    } };
    walk(code, (x) => x); if (lines.length > n && !lines[lines.length - 1].length) lines.pop(); if (lines.length !== n) return false;
    code.replaceChildren(...lines.map((g, m) => { const x = el('div', { className: 'sb-ln' }); x.dataset.k = m + 1; x.append(...g, '\n'); return x; }));
    const cp = d.querySelector('.cp'); if (cp) cp.onclick = () => copy(text, '코드 복사됨');   // 편집 중인 줄이 있어도 전체를
    if (k === 0) code.prepend(box()); else if (k > n) code.append(box()); else if (k > 0) code.children[k - 1].replaceWith(box());
    return true;
  }
  const lnEls = (nodes) => { // <br> 로 나뉜 글을 한 줄씩의 .sb-ln 으로
    const groups = [[]]; for (const n of nodes) { if (n.nodeName === 'BR') groups.push([]); else groups[groups.length - 1].push(n); }
    return groups.map((g) => { const x = el('div', { className: 'sb-ln' }); x.append(...g.filter((n, m) => !(m === 0 && n.nodeType === 3 && !n.data.trim() && g.length > 1))); return x; });
  };
  function listSplit(d, b) { // 목록: 항목의 글을 줄마다 .sb-ln 으로 (hover·클릭이 그 줄에만). data-k: listItems 의 몇 번째인지
    const its = listItems(b), lis = d.querySelectorAll('li'); if (!its || its[its.length - 1].li !== lis.length - 1) return;
    its.forEach((x, k) => {
      const li = lis[x.li]; if (x.cont) return; li.dataset.k = k; if (!x.simple) return;
      const own = [...li.childNodes].filter((n) => n.nodeName !== 'UL' && n.nodeName !== 'OL'), p = own.find((n) => n.nodeName === 'P'), lns = lnEls(p ? [...p.childNodes] : own);
      if (lns.length !== its.filter((y) => y.li === x.li).length) return;
      if (p) p.replaceChildren(...lns); else { own.forEach((n) => { if (n.parentNode === li) n.remove(); }); li.prepend(...lns); }
      lns.forEach((e, m) => { e.dataset.k = k + m; }); li._lns = lns;
    });
  }
  function paraSplit(d, b) { // 그려진 문단(<p>…<br>…</p>)을 원문 줄마다 한 줄씩의 블록(.sb-ln)으로 — 줄 단위로 누르고 편집하려고. 줄 수가 안 맞으면(줄을 넘는 서식 등) null
    const L = paraLines(b), p = d.firstElementChild; if (!L || !p || d.children.length !== 1) return null;
    if (p.tagName === 'BLOCKQUOTE') {   // 인용: 문단 사이의 '>' 줄도 한 줄로
      const texts = [...p.children].flatMap((x) => lnEls([...x.childNodes])), box = el('p'), lns = L.map((l) => (l.replace(Q_PRE, '').trim() ? texts.shift() : el('div', { className: 'sb-ln sb-ln0' })));
      if (texts.length || lns.some((x) => !x)) return null;
      box.append(...lns); p.replaceChildren(box); return lns;
    }
    if (p.tagName !== 'P') return null;
    const lns = lnEls([...p.childNodes]); if (lns.length !== L.length) return null;
    p.replaceChildren(...lns); return lns;
  }
  const gapEls = (i, n) => Array.from({ length: n }, (_, m) => {   // 빈 줄도 한 줄에 하나씩 (hover·클릭이 그 줄에만)
    const sp = el('div', { className: 'sb-gap' });
    sp.onmousedown = (e) => { if (e.button) return; e.preventDefault(); e.stopPropagation(); editGap(i, m); };
    return sp;
  });
  function render() {
    const st = pane.scrollTop, els = [];
    if (blocks[0]?.type === 'space' && blocks.length > 1 && nls(blocks[0].raw)) {   // 문서 맨 앞의 빈 줄
      els.push(...gapEls(-1, nls(blocks[0].raw)));
    }
    blocks.forEach((b, i) => {
      if (b.type === 'space') return;
      els.push(blockEl(b, i));
      const { n } = gapBelow(i);
      if (n > 0) els.push(...gapEls(i, n));   // 블록 사이의 빈 줄은 파일에 있는 수만큼만 보여준다 (누르면 그 줄에 입력, 없으면 바로 붙는다)
    });
    const has = blocks.some((b) => b.type !== 'space');
    const tail = el('div', { className: 'sb-tail', textContent: has ? '＋ 여기를 눌러 문단 추가' : '클릭해서 입력을 시작하세요…  (## 제목 · - 목록 · 이미지는 붙여넣기)' });
    tail.onmousedown = (e) => { e.preventDefault(); startEdit(insertBlockAfter(blocks.length - 1, ''), 0); };
    doc.replaceChildren(...els, tail); pane.scrollTop = st;
    const ta = doc.querySelector('.sb-ta'); if (ta) fit(ta);
  }
  function startEdit(i, where = 'end', k = -1, opt = {}) { // k: 목록 블록이면 편집할 항목 번호, 문단이면 줄 번호 (-1 = 블록 전체). opt.virtual: 문단의 k 번째 자리에 새 줄을 열어 편집 (opt.value: 처음 글)
    const prev = editIdx, pk = sub ? sub.k : -1, pv = !!sub?.virtual, n0 = prev >= 0 ? itemsCount(blocks[prev]) : 0;
    const r = commitEdit(); if (prev >= 0 && i > prev) i += r.shift;
    if (k >= 0 && prev === i && pk >= 0 && (k > pk || (k === pk && pv)) && Number.isFinite(k)) k += itemsCount(blocks[i]) - n0;   // 같은 목록·문단에서 방금 항목·줄을 늘리거나 지웠으면 그만큼 밀린다
    while (i < blocks.length && blocks[i].type === 'space') i++;
    if (i >= blocks.length) i = insertBlockAfter(blocks.length - 1, '');
    {   // 붙어 있는 블록들을 다시 읽는다. 편집할 블록이 그 바람에 바뀌었으면 원문 줄 번호로 다시 찾는다
      const tgt = blocks[i], its0 = k >= 0 ? listItems(tgt) : null, L0 = k >= 0 && !its0 ? paraLines(tgt) : null;
      const tl = lineNo(i) + (its0 ? nls(tgt.raw.slice(0, its0[Math.max(0, Math.min(k, its0.length - 1))].a)) : L0 ? Math.max(0, Math.min(opt.virtual ? k - 1 : k, L0.length - 1)) : 0);
      if (normalize()) {
        const at = blocks.indexOf(tgt), loc = at < 0 ? locate(tl) : null;
        if (at >= 0) i = at;
        else if (loc) { i = loc.j; if (k >= 0) k = loc.k + (opt.virtual && loc.k >= 0 && !loc.its ? 1 : 0); }
        else i = Math.max(0, Math.min(i, blocks.length - 1));
      }
    }
    const its = k >= 0 ? listItems(blocks[i]) : null, L = k >= 0 && !its ? paraLines(blocks[i]) : null;
    if (L) {   // 문단의 한 줄 (pre/post: 그 줄 앞뒤의 원문, R: 블록 원문)
      const R = blocks[i].raw, ws = tailOf(R);
      if (opt.virtual) { k = Math.max(1, Math.min(k, L.length)); sub = { para: true, quote: blocks[i].type === 'blockquote', virtual: true, k, R, pre: L.slice(0, k).join('\n') + '\n', post: (k < L.length ? '\n' + L.slice(k).join('\n') : '') + ws, shown: opt.value || '', ind: '', ind0: '' }; }
      else { k = Math.max(0, Math.min(k, L.length - 1)); sub = { para: true, quote: blocks[i].type === 'blockquote', row: rowKind(blocks[i]), k, R, pre: L.slice(0, k).join('\n') + (k ? '\n' : ''), post: (k < L.length - 1 ? '\n' + L.slice(k + 1).join('\n') : '') + ws, shown: L[k], ind: '', ind0: '' }; }
    }
    if (its) {
      k = Math.max(0, Math.min(k, its.length - 1));
      const raw = blocks[i].raw, seg = raw.slice(its[k].a, its[k].b), body = seg.replace(/\s+$/, ''), ind = /^[ \t]*/.exec(body)[0];
      const shown = body.split('\n').map((l) => (l.startsWith(ind) ? l.slice(ind.length) : l.replace(/^[ \t]+/, ''))).join('\n');
      sub = { k, li: its[k].li, cont: its[k].cont, pre: raw.slice(0, its[k].a), seg, body, tail: seg.slice(body.length).replace(/^[ \t]+/, ''), post: raw.slice(its[k].b), ind, ind0: ind, shown };
    }
    editIdx = i; lastIdx = i; render();
    const ta = doc.querySelector('.sb-ta'); ta.focus();
    const p = opt.point ? caretAt(ta, opt.point) : where === 'end' ? ta.value.length : where === 'start' ? 0 : Math.min(where, ta.value.length); ta.setSelectionRange(p, p);
    ta.scrollIntoView({ block: 'nearest' });
    if (opt.virtual && opt.value?.trim()) live();   // 나눠서 새 줄로 옮긴 글은 아직 입력창에만 있다: 문서 내용에도 바로 넣는다
  }
  const finish = () => { commitEdit(); blocks = lexFrag(t.content.replace(/\r\n/g, '\n')); render(); };   // 편집을 마치면 전체를 다시 읽어 보기·파일과 똑같이 그린다
  // 편집 중인 항목 위의 항목들 (가까운 것부터): ind 들여쓰기, w 글이 시작하는 칸 (하위 항목은 이 칸부터 — '1. ' 은 세 칸)
  const itemsAbove = () => listItems(blocks[editIdx]).slice(0, sub.k).filter((x) => !x.cont).reverse().map((x) => { const m = /^([ \t]*)(?:[-*+]|\d+[.)])[ \t]+/.exec(blocks[editIdx].raw.slice(x.a, x.b)); return m && { ind: m[1], w: m[0].length }; }).filter(Boolean);
  function inInd() { // 한 단계 안으로: 바로 위의 같은 단계 항목의 하위로. 그런 항목이 없으면 (목록의 첫 항목, 이미 첫 하위) 그대로
    for (const x of itemsAbove()) { if (x.ind.length > sub.ind.length) continue; return x.ind.length === sub.ind.length ? x.ind + ' '.repeat(x.w - x.ind.length) : sub.ind; }
    return sub.ind;
  }
  const outInd = () => itemsAbove().find((x) => x.ind.length < sub.ind.length)?.ind ?? sub.ind.replace(/( {1,2}|\t)$/, '');
  function setItemInd(ta, ind, where) { // 편집 중인 항목의 단계를 바꾼다
    if (MARK_ONLY.test(ta.value.trim())) {   // 아직 빈 항목: 문서에는 내용을 쓴 뒤에 반영하고 지금은 들여쓰기만 보여 준다 (빈 하위 항목 '  -' 는 윗 항목의 제목 밑줄(setext)로 읽힌다)
      sub.ind = ind; const li = ta.closest('li'); if (li) li.style.marginLeft = (ind.replace(/\t/g, '  ').length - sub.ind0.replace(/\t/g, '  ').length) / (/^\d/.test(ta.value) ? 3 : 2) * (parseFloat(getComputedStyle(li.parentElement).paddingLeft) || 0) + 'px';   // 한 단계 = 그려진 하위 목록의 들여쓰기만큼
      live(); return;
    }
    const f = sub.fresh; sub.ind = ind; sub.fresh = ''; startEdit(editIdx, where, sub.k); if (sub) sub.fresh = f;
  }
  function editLine(no, col) { // 원문의 no 번째 줄(0부터)이 든 블록을 편집한다 — 목록이면 그 줄의 항목만. col: 그 줄 안의 커서 위치 (들여쓰기 포함)
    let line = 0;
    for (let j = 0; j < blocks.length; j++) {
      const raw = blocks[j].raw, c = raw.replace(/\s+$/, '').split('\n').length;
      if (blocks[j].type !== 'space' && no >= line && no < line + c) {
        const rel = no - line, lines = raw.split('\n'), its = listItems(blocks[j]); let k = -1;
        if (its) its.forEach((x, m) => { if (nls(raw.slice(0, x.a)) <= rel) k = m; });
        if (!its && paraLines(blocks[j])) return startEdit(j, col, rel);
        if (k >= 0) {   // 입력창에는 항목의 들여쓰기를 뺀 글이 보인다
          const r0 = nls(raw.slice(0, its[k].a)), ind = /^[ \t]*/.exec(lines[r0])[0], cutInd = (l) => (l.startsWith(ind) ? ind.length : /^[ \t]*/.exec(l)[0].length);
          return startEdit(j, lines.slice(r0, rel).reduce((a, l) => a + l.length - cutInd(l) + 1, 0) + Math.max(0, col - cutInd(lines[rel])), k);
        }
        return startEdit(j, lines.slice(0, rel).join('\n').length + (rel ? 1 : 0) + col, k);
      }
      line += nls(raw);
    }
    startEdit(blocks.length, 0);
  }
  function editAfterLine(no, value, where = 0) { // 원문 no 번째 줄 바로 아래에 새 줄을 열어 편집 (그 줄이 문단이면 같은 문단의 다음 줄, 아니면 새 문단)
    let line = 0;
    for (let j = 0; j < blocks.length; j++) {
      const raw = blocks[j].raw, c = raw.replace(/\s+$/, '').split('\n').length;
      if (blocks[j].type !== 'space' && no >= line && no < line + c) {
        if (paraLines(blocks[j]) && !rowKind(blocks[j])) return startEdit(j, where, no - line + 1, { virtual: true, value });   // '글⏎---' 는 밑줄식 제목이 된다: 그 아래에는 새 문단
        const at = openBelow(j, { body: value }); if (value) changed(); return startEdit(at, 0);   // 문단이 아니면(구분선 등) 그 아랫줄에 새 문단
      }
      line += nls(raw);
    }
    startEdit(insertBlockAfter(blocks.length - 1, value), 0);
  }
  // 편집 중인 것을 확정하고 원문의 줄들을 직접 고친 뒤 다시 읽는다. fn(L): 줄 배열을 고치고 커서를 둘 [줄, 칸] 을 돌려준다
  function editLines(fn) {
    commitEdit(); const L = src().split('\n'), [no, col] = fn(L);
    blocks = lexFrag(L.join('\n')); changed(); goLine(no, col);
  }
  function goLine(no, col = 0) { // 원문 no 번째 줄로 (빈 줄이면 그 빈 줄을 연다)
    if (locate(no)) return editLine(no, col);
    let j = -1, end = -1;
    blocks.forEach((b, m) => { if (b.type === 'space' || !b.raw) return; const e = lineNo(m) + nls(b.raw.replace(/\s+$/, '')); if (e < no) { j = m; end = e; } });
    editGap(j, no - end - 1);
  }
  const LI_PRE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/;
  const bare = (l) => l.replace(/^[ \t]+/, '').replace(Q_PRE, '').replace(LI_PRE, '');   // 줄을 이어 붙일 때 목록·인용 표시는 뺀다
  function endBlockAt(no) { // 목록·인용을 원문 no 번째 줄 앞에서 끝내고 그 자리에 새 문단을 연다 (아래에 남은 항목·줄은 그대로)
    const loc = locate(no);
    if (loc && loc.rel > 0) { const ls = blocks[loc.j].raw.split('\n'); blocks.splice(loc.j, 1, ...lexFrag(ls.slice(0, loc.rel).join('\n') + '\n'), ...lexFrag(ls.slice(loc.rel).join('\n'))); }
    let j = -1; blocks.forEach((b, m) => { if (b.type !== 'space' && b.raw && lineNo(m) < no) j = m; });
    startEdit(openBelow(j), 0);
  }
  // 입력창에 여러 줄이 있을 때(사진을 붙여넣었거나 Shift+Enter) Enter: 쓴 줄들을 모두 확정해 그리고, 커서에서 나눈 새 줄만 입력창으로
  function enterMulti(ta) {
    const v = ta.value, a = v.slice(0, ta.selectionStart).replace(/[ \t]+$/, ''), rest = v.slice(ta.selectionEnd).replace(/^[ \t]+/, '');
    const q = !!sub?.quote, base = lineNo(editIdx) + (sub ? sub.k : leadOf(editIdx, v));
    if (!rest.trim()) {   // 끝에서: 커서 위에 띄워 둔 빈 줄 수를 지키며 그 아래에 새 줄
      const body = a.trimEnd(), at = base + nls(body), blanks = nls(a) - nls(body), mid = !!sub?.post.trim();
      ta.value = body; commitEdit(); normalize();
      const loc = blanks && !mid ? locate(at) : null;
      return loc ? startEdit(openBelow(loc.j, { top: blanks + 1 }), 0) : editAfterLine(at, q ? '> ' : '', 'end');
    }
    const no = base + nls(a) + 1;   // 가운데에서: 줄바꿈을 넣어 확정하고 그 줄로
    ta.value = a + '\n' + (q && !Q_PRE.test(rest) ? '> ' : '') + rest; commitEdit(); normalize();
    goLine(no);
  }
  function gapAbove(i) { // 블록 i 위의 빈 줄 수 (render 의 sb-gap 과 같은 셈). sp: 그 빈 줄을 담은 space 블록 (-1 = 앞 블록 raw 의 꼬리에 있다), p: 앞 블록 (-1 = 문서 맨 앞)
    let p = i - 1, n = 0, sp = -1;
    while (p >= 0 && blocks[p].type === 'space') { const c = nls(blocks[p].raw); if (c && sp < 0) sp = p; n += c; p--; }
    return { n: n + (p >= 0 ? nls(tailOf(blocks[p].raw)) - 1 : 0), sp, p };
  }
  const staysApart = (p, value) => { const a = blocks[p], b = blocks[editIdx], v = value.trim(); return !v || (sits(a.raw, v) && !(a.type === 'paragraph' && !b.gap && b.type === 'paragraph')); };   // 앞 블록 p 와의 마지막 빈 줄을 지워도 편집 중인 블록이 따로 남는가 (아니면 합치기로)
  function blankLine(add) { // 편집 중 블록 위에 빈 줄을 하나 넣거나(Enter) 빼고(Backspace) 계속 편집한다. 파일에도 그대로 '\n' 하나. 마지막 빈 줄까지 지우면 위 블록 바로 아랫줄에 붙는다
    const ta = doc.querySelector('.sb-ta'), v = ta.value, s = ta.selectionStart, { n, sp, p } = gapAbove(editIdx), cur = blocks[editIdx];
    const drop = (raw, at) => raw.slice(0, at) + raw.slice(at + 1);
    if (add) {
      if (sp >= 0) { blocks[sp].raw += '\n'; blocks[sp].added = false; }   // 새 블록을 비운 채 떠나도 이 빈 줄은 남는다
      else { blocks.splice(editIdx, 0, { type: 'space', raw: '\n', tok: null }); editIdx++; }
      if (cur.gap) cur.gap.top = cur.gap.pad = 0;   // 빈 줄에서 다시 Enter: 이제 모두 진짜 빈 줄이다
    } else {
      if (n <= 0 || (n === 1 && p >= 0 && !staysApart(p, v))) return false;   // 붙이면 합쳐지는 사이는 합치기(mergePrev)로
      if (sp < 0) { const b = blocks[p]; blocks[p] = { ...b, raw: drop(b.raw, b.raw.lastIndexOf('\n')) }; if (cur.gap?.top) cur.gap.top--; }   // 목록·제목은 뒤의 빈 줄을 자기 raw 에 갖고 있다
      else { blocks[sp].raw = drop(blocks[sp].raw, blocks[sp].raw.indexOf('\n')); blocks[sp].added = false; if (!blocks[sp].raw) { blocks.splice(sp, 1); editIdx--; } }
    }
    lastIdx = editIdx; changed(); render();
    const nt = doc.querySelector('.sb-ta'); nt.value = v; fit(nt); nt.focus(); nt.setSelectionRange(s, s); nt.scrollIntoView({ block: 'nearest' }); live();
    return true;
  }
  function newBlockAfterCurrent(body, o = {}) { // 현재 블록을 확정하고 그 아랫줄에 새 문단을 열어 편집 (현재 블록이 비면 삭제됨). 줄을 하나 더하는 것이라 아래의 빈 줄은 그대로 (o: openBelow 의 top·bottom·consume)
    const r = commitEdit(); let i = r.last; while (i >= 0 && blocks[i].type === 'space') i--;
    const at = openBelow(i, { ...o, body });
    if (body) changed();   // 나눠서 옮긴 뒷부분을 바로 문서 내용에 반영 (안 하면 Esc → 저장 때 뒷부분이 빠진 채 저장된다)
    startEdit(at, 0);
  }
  function mergePrev(ta) { // 블록 맨 앞에서 Backspace: 앞 블록과 합치기 (빈 블록이면 삭제)
    const i = editIdx; let j = i - 1; while (j >= 0 && blocks[j].type === 'space') j--; if (j < 0) return false;
    const prevBody = blocks[j].raw.replace(/\s+$/, ''), cur = ta.value.replace(/\s+$/, '');
    const tail = tailOf(blocks[i].raw), next = blocks[i + 1];   // 합친 블록 뒤의 간격은 지금 블록의 것. 두 블록 사이에 있던 빈 줄은 없앤다 (남겨 두면 합칠 때마다 빈 줄이 늘어난다)
    if (blocks[j].type === 'hr' || blocks[j].type === 'code' || blocks[j].type === 'table' || blocks[j].type === 'html' || !['paragraph', 'heading'].includes(blocks[i].type)) {   // 이어 쓰면 깨지는 사이: 구분선은 지우고, 나머지는 커서만 위로
      commitEdit(); if (blocks[j].type !== 'hr') { editEnd(j); return true; }
      const rest = tailOf(blocks[j].raw).replace(/\n/, ''), up = backToBlock(j - 1); blocks.splice(j, 1, ...(rest ? [{ type: 'space', raw: rest, tok: null }] : [])); changed(); const q = nextBlock(up); if (q >= 0) editStart(q); else render(); return true;
    }
    const asLine = !!cur && breaksOn() && gapAbove(i).n > 0 && ['paragraph', 'list', 'blockquote'].includes(blocks[j].type) && blocks[i].type === 'paragraph';   // 문단끼리는 사이의 빈 줄만 지워 한 문단의 다음 줄이 된다 (보이는 그대로 한 줄 위로)
    { editIdx = -1; blocks.splice(j, i - j + 1, ...lexFrag(prevBody + (asLine ? '\n' : '') + cur + tail + (!tail && next && next.type !== 'space' ? '\n\n' : ''))); changed(); }
    const pl = prevBody.split('\n'), no = lineNo(j) + pl.length; normalize();
    if (asLine) editLine(no, 0); else editLine(no - 1, pl[pl.length - 1].length);
    return true;
  }
  // 커서의 화면 위치: 입력창과 같은 모양의 글을 겹쳐 그려 글자 자리를 잰다 (자동으로 접힌 줄까지 한 줄로 세려고)
  function measure(ta, fn) {
    const cs = getComputedStyle(ta), m = el('div'), r = document.createRange(), node = document.createTextNode(ta.value + '\u200b');
    for (const k of ['fontStyle', 'fontWeight', 'fontSize', 'fontFamily', 'letterSpacing', 'lineHeight', 'paddingTop', 'paddingLeft', 'paddingRight', 'tabSize', 'whiteSpace', 'wordBreak', 'overflowWrap']) m.style[k] = cs[k];
    Object.assign(m.style, { position: 'fixed', left: '0', top: '0', visibility: 'hidden', boxSizing: 'border-box', width: ta.getBoundingClientRect().width + 'px' });
    m.append(node); document.body.append(m); const x0 = ta.getBoundingClientRect().left, lh = parseFloat(cs.lineHeight) || 24;
    const at = (p) => { r.setStart(node, p); r.setEnd(node, p + 1); const all = r.getClientRects(), b = all[all.length - 1] || r.getBoundingClientRect(); return { x: x0 + b.left, y: b.top + b.height / 2 }; };
    try { return fn(at, lh); } finally { m.remove(); }
  }
  const caretAt = (ta, { x, dy }) => measure(ta, (at, lh) => {   // 누른 자리에 가장 가까운 글자 (x: 화면 좌표, dy: 누른 줄 위에서부터)
    const n = ta.value.length, y = Math.max(at(0).y, Math.min(dy, at(n).y)); let best = n, bd = Infinity;
    for (let q = 0; q <= n; q++) { const c = at(q), row = Math.abs(c.y - y) > lh / 2 ? Math.abs(c.y - y) * 1e4 : 0, d = row + Math.abs(c.x - x); if (d < bd) { bd = d; best = q; } }
    return best;
  });
  let goalX = null;   // ↑/↓ 를 이어서 누르는 동안 지키는 가로 위치 (짧은 줄·빈 줄을 지나도 원래 자리로)
  const caretRow = (ta) => measure(ta, (at, lh) => { const c = at(ta.selectionStart), a = at(0), z = at(ta.value.length); return { x: c.x, top: c.y - a.y < lh / 2, bottom: z.y - c.y < lh / 2 }; });
  function land(dir) { // 옮겨 간 입력창의 첫 줄(↓) / 마지막 줄(↑)에서 goalX 에 가장 가까운 자리에 커서
    const ta = doc.querySelector('.sb-ta'); if (!ta || goalX == null) return;
    const p = measure(ta, (at, lh) => {
      const n = ta.value.length, y = at(dir > 0 ? 0 : n).y; let best = dir > 0 ? 0 : n, d = Infinity;
      for (let q = dir > 0 ? 0 : n; q >= 0 && q <= n; q += dir) { const c = at(q); if (Math.abs(c.y - y) > lh / 2) break; const e = Math.abs(c.x - goalX); if (e < d) { d = e; best = q; } }
      return best;
    });
    const v = ta.value, at = v.lastIndexOf('\n', p - 1) + 1, m = at || sub?.row || ta.classList.contains('code') ? 0 : /^(?:#{1,6}[ \t]+|> ?|(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)/.exec(v)?.[0].length || 0, q = Math.max(p, m);   // '- ' 같은 표시 앞이 아니라 글 앞에
    ta.setSelectionRange(q, q);
  }
  function neighbor(dir) {
    const go1 = () => {
      if (sub) { const n = itemsCount(blocks[editIdx]), k = sub.virtual && dir > 0 ? sub.k : sub.k + dir; if (k >= 0 && k < n) return startEdit(editIdx, dir < 0 ? 'end' : 'start', k); }   // 목록·문단 안에서는 위아래 항목·줄로
      let j = editIdx + dir; while (j >= 0 && j < blocks.length && blocks[j].type === 'space') j += dir;
      // 화면에 보이는 빈 줄(sb-gap)이 있으면 건너뛰지 않고 한 줄씩 지나간다
      if (dir < 0) { const { n } = gapAbove(editIdx), extra = blocks[editIdx].gap?.top && !doc.querySelector('.sb-ta').value.trim() ? blocks[editIdx].gap.top - 1 : 0; if (n - extra > 0) return editGap(j, n - extra - 1); }
      else if (gapBelow(editIdx).n > 0) return editGap(editIdx, 0);
      if (j >= 0 && j < blocks.length) startEdit(j, dir < 0 ? 'end' : 'start', dir < 0 ? Infinity : 0);
    };
    go1(); land(dir);
  }
  function pullNext() { // 목록·인용의 다음 줄을 표시를 빼고 이 줄 끝에 붙인다
    const v = doc.querySelector('.sb-ta').value, no = doc._line() + leadOf(editIdx, v) + nls(v.trimEnd());
    editLines((L) => { if (no + 1 >= L.length || FENCE.test(L[no + 1])) return [no, L[no].length]; const col = L[no].length, t = bare(L[no + 1]); L.splice(no, 2, L[no] + t); return [no, col]; });
    return true;
  }
  function deleteNext() { // 줄 끝에서 Delete: 아래의 빈 줄을 하나 지우고, 없으면 아랫줄을 끌어올린다 (아랫줄 맨 앞의 Backspace 와 같다)
    if (sub && sub.k < itemsCount(blocks[editIdx]) - 1) {
      if (!sub.para) return pullNext();
      const i = editIdx, k = sub.k; startEdit(i, 0, k + 1); if (sub?.para && sub.k > 0) { const i0 = editIdx, k0 = sub.k, col = sub.pre.replace(/\n$/, '').split('\n').pop().length; sub.joinPrev = true; commitEdit(); startEdit(i0, col, k0 - 1); }
      return true;
    }
    { const q = nextBlock(editIdx); if (q >= 0 && gapBelow(editIdx).n <= 0 && ['list', 'blockquote'].includes(blocks[q].type) && ['paragraph', 'heading', 'list', 'blockquote'].includes(blocks[editIdx].type)) return pullNext(); }
    const i = backToBlock(commitEdit().last); if (i < 0) { render(); return true; }
    if (gapBelow(i).n > 0) { if (cutBlank(i, 0)) changed(); editEnd(i); return true; }
    const q = nextBlock(i); if (q < 0 || !['paragraph', 'heading'].includes(blocks[q].type) || !['paragraph', 'heading', 'list'].includes(blocks[i].type)) { editEnd(i); return true; }
    editStart(q); { const nt = doc.querySelector('.sb-ta'); if (sub?.para) { nt.value = rawFor(editIdx, nt.value).replace(/\s+$/, ''); sub = null; } mergePrev(nt); } return true;   // 문단의 첫 줄만 열려 있다: 나머지 줄까지 함께 합친다
  }
  function toggleTask(i, k) {
    const prev = editIdx, r = commitEdit(); if (prev >= 0 && i > prev) i += r.shift;   // 다른 줄을 쓰던 중이면 그 글부터 확정한다 (안 하면 사라진다)
    let n = -1; const raw = blocks[i].raw.replace(/^(\s*(?:[-*+]|\d+[.)])\s+)\[( |x|X)\]/gm, (m, pre, c) => (++n === k ? `${pre}[${c === ' ' ? 'x' : ' '}]` : m));
    blocks.splice(i, 1, ...lexFrag(raw)); changed(); render();
  }
  function rowKey(e, ta) { // 표·코드·밑줄식 제목의 한 줄에서 누른 키. 처리했으면 true
    const v = ta.value, s = ta.selectionStart, z = ta.selectionEnd, sel = s !== z, no = doc._line(), k = sub.k, n = itemsCount(blocks[editIdx]), kind = sub.row, K = e.key;
    if (v.includes('\n') && ['Enter', 'Backspace', 'Delete', 'Tab'].includes(K) && (!sel || K === 'Enter')) {   // 한 줄 자리에 여러 줄이 들어왔으면 (사진 등) 먼저 줄마다 나눈다
      if (sel) ta.value = v.slice(0, s) + v.slice(z);
      const h = v.slice(0, s); sub.fresh = ''; commitEdit(); normalize(); goLine(no + nls(h), h.length - h.lastIndexOf('\n') - 1);
      const nt = doc.querySelector('.sb-ta'); if (nt && !nt.value.includes('\n')) onKey(e, nt); return true;
    }
    const end = (m) => goLine(m, Infinity), bsp = K === 'Backspace' && !sel && s === 0, del = K === 'Delete' && !sel && s === v.length, drop = (m) => { sub.fresh = ''; editLines((L) => { L.splice(no, 1); return [m, m < no ? L[m].length : kind === 'table' ? 2 : 0]; }); return true; };   // fresh 를 지워야 확정하면서 그 줄이 먼저 빠지지 않는다 (빠지면 옆줄을 지운다)
    if (kind === 'code') {
      const open = k === 0, close = k === n - 1;
      if (K === 'Enter') {
        if (close) { newBlockAfterCurrent(''); return true; }
        const ind = open ? '' : /^[ \t]*/.exec(v.slice(0, s))[0];
        editLines((L) => { L.splice(no, 1, ...(open ? [L[no], ''] : [v.slice(0, s), ind + v.slice(z)])); return [no + 1, ind.length]; }); return true;
      }
      if (bsp) { if (open) return false; if (close || k === 1) { if (!close && !v) return drop(no - 1); end(no - 1); return true; } editLines((L) => { const c = L[no - 1].length; L.splice(no - 1, 2, L[no - 1] + v); return [no - 1, c]; }); return true; }
      if (del) { if (close) return false; if (open) return true; if (k === n - 2) return v ? true : drop(no); editLines((L) => { L.splice(no, 2, v + L[no + 1]); return [no, v.length]; }); return true; }
      if (K === 'Tab' && !e.shiftKey && !sel) { document.execCommand('insertText', false, '  '); return true; }
      return false;
    }
    if (kind === 'setext') {
      if (K === 'Enter') { const rest = k ? '' : v.slice(z).trim(); if (!rest || !v.slice(0, s).trim()) { newBlockAfterCurrent(''); return true; } editLines((L) => { L[no] = v.slice(0, s).trimEnd(); L.splice(no + 2, 0, rest); return [no + 2, 0]; }); return true; }
      if (bsp && k) { end(no - 1); return true; }
      return del && !k;
    }
    const blank = k > 1 && /^[\s|]*$/.test(v), cols = blocks[editIdx].tok.header.length;
    const addRow = () => { const at = k ? no + 1 : no + 2; editLines((L) => { L.splice(at, 0, '|' + '  |'.repeat(cols)); return [at, 2]; }); if (sub?.row) sub.fresh = 'row'; return true; };
    if (K === 'Enter') {
      if (!blank) return addRow();
      if (k < n - 1) return drop(no);   // 가운데의 빈 행: 그 행만 지운다
      ta.value = ''; commitEdit(); endBlockAt(no); return true;   // 마지막 빈 행: 표를 끝낸다
    }
    if (K === 'Backspace' && !sel && blank) return drop(no - 1);
    if (bsp && k) { end(no - 1); return true; }
    if (del && k < n - 1) return true;   // 행끼리는 붙이지 않는다
    if (K === 'Tab') {   // 다음 / 이전 칸
      const cell = (w, from) => { const q = w.indexOf('|', from); return q >= 0 && w.indexOf('|', q + 1) >= 0 ? q + 1 + (w[q + 1] === ' ' ? 1 : 0) : -1; };
      if (!e.shiftKey) { const q = cell(v, s); if (q >= 0) { ta.setSelectionRange(q, q); return true; } if (k === n - 1 || (!k && n === 2)) return blank ? true : addRow(); goLine(no + (k ? 1 : 2), 0); }
      else { const a = v.lastIndexOf('|', s - 1), b2 = a > 0 ? v.lastIndexOf('|', a - 1) : -1; if (b2 >= 0) { const q = b2 + 1 + (v[b2 + 1] === ' ' ? 1 : 0); ta.setSelectionRange(q, q); return true; } if (!k) return true; goLine(no - (k === 2 ? 2 : 1), Infinity); const nt = doc.querySelector('.sb-ta'), w = nt?.value || '', q = w.lastIndexOf('|', w.trimEnd().length - 2) + 1; if (nt && q > 0) nt.setSelectionRange(q + (w[q] === ' ' ? 1 : 0), q + (w[q] === ' ' ? 1 : 0)); return true; }
      const nt = doc.querySelector('.sb-ta'), q = nt ? cell(nt.value, 0) : -1; if (q >= 0) nt.setSelectionRange(q, q); return true;
    }
    return false;
  }
  function onKey(e, ta) {
    if (e.isComposing || e.keyCode === 229) return;   // 한글 조합 중에는 건드리지 않는다
    const v = ta.value, s = ta.selectionStart, sel = ta.selectionEnd !== s;
    const ls = v.lastIndexOf('\n', s - 1) + 1, nl = v.indexOf('\n', s), le = nl < 0 ? v.length : nl, line = v.slice(ls, le), first = v.split('\n', 1)[0];
    const isCode = /^\s*(```|~~~)/.test(v), isTable = /^\s*\|/.test(first);
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') goalX = null;
    if (e.key === 'Escape') { e.preventDefault(); finish(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); newBlockAfterCurrent('', { top: 2, bottom: 2, consume: true }); return; }   // 새 문단: 위아래로 빈 줄 하나씩 (있던 빈 줄은 쓴다)
    if (sub?.row && !e.metaKey && !e.ctrlKey && !e.altKey && rowKey(e, ta)) { e.preventDefault(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !sub?.row && s >= v.trimEnd().length) {
      if (isCode && /\n {0,3}(```+|~~~+)[ \t]*$/.test(v.trimEnd()) && solid(v).length === 1) { e.preventDefault(); ta.value = v.trimEnd(); newBlockAfterCurrent(''); return; }   // 코드 블록을 닫고 Enter: 그리고 아랫줄로
      if (/^\s*\|/.test(line) && (sub?.para || (!sub && blocks[editIdx].fresh)) && solid(v).pop()?.type === 'table') {   // 표가 되면 바로 그리고 다음 행으로
        e.preventDefault(); const no = doc._line() + leadOf(editIdx, v) + nls(v.trimEnd()); ta.value = v.trimEnd(); commitEdit(); normalize(); goLine(no, Infinity);
        const nt = doc.querySelector('.sb-ta'); if (sub?.row === 'table') rowKey(e, nt); return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !isCode && !isTable) {
      e.preventDefault();
      const LM = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?(.*)$/;
      let fence = null; for (const l of v.slice(0, le).split('\n')) { const f = FENCE.exec(l); if (f && (!fence || (f[2][0] === fence.c && !f[1]))) fence = fence ? null : { c: f[2][0], col: f[0].length - f[2].length }; }
      if (fence) { document.execCommand('insertText', false, '\n' + ' '.repeat(fence.col)); return; }   // 항목 안의 코드 블록: 새 항목이 아니라 코드 줄 (들여쓰기를 맞춰야 항목 안에 남는다)
      const mk = !sel && ls === 0 ? (LI_PRE.exec(v) || (/^ {0,3}>[ \t]?/.exec(v)))?.[0].length || 0 : 0;   // 표시('- ', '> ') 앞이나 안에 커서가 있으면 글 앞에 있는 것으로 (표시를 쪼개지 않게)
      if (mk && s < mk) { if (s === 0 && (!sub || sub.k === 0)) { blankLine(true); return; } ta.setSelectionRange(mk, mk); return onKey(e, ta); }
      const units = sub && !sub.para ? listItems(blocks[editIdx]) : null, lineOf = (x) => blocks[editIdx].raw.slice(x.a, x.b).split('\n')[0];
      if (units && !sel && mk && s === mk && v.slice(mk).trim() && sub.k) {   // 글 맨 앞: 위에 빈 항목을 넣는데, 윗글의 첫 하위 항목이면 넣을 수 없다 ('글⏎  -' 는 제목 밑줄로 읽힌다)
        const up = units[sub.k - 1], w = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/.exec(lineOf(units[sub.k - 1 - up.cont]))?.[0].length || 0; if (sub.ind.replace(/\t/g, '    ').length >= w) return;
      }
      const more = units && !v.includes('\n') && s >= v.trimEnd().length && v.slice(mk).trim() ? units.filter((x) => x.li === sub.li).length - 1 - sub.cont : 0;   // 아래에 이어지는 줄(사진 등)이 있는 항목의 첫 줄 끝: 그 줄들을 새 항목에 빼앗기지 않게 그 아래에 새 항목
      if (units && sub.cont && ls > 0 && !v.slice(ls).trim()) { ta.value = v.trimEnd(); ta.setSelectionRange(ta.value.length, ta.value.length); return onKey(e, ta); }   // 끝의 빈 줄은 파일에 남지 않는다: 마지막 글 줄에서 친 것으로
      if (units && (sub.cont || more)) {   // 항목의 이어지는 줄: 커서 뒤의 글로 다음 항목을 만든다
        const no = doc._line() + nls(v.slice(0, s)) + more, item = units[sub.k - sub.cont], m = LM.exec(blocks[editIdx].raw.slice(item.a, item.b).split('\n')[0]), left = more ? '.' : v.slice(ls, s), rest = v.slice(ta.selectionEnd, Math.max(ta.selectionEnd, le)).trim();
        const pre = m[1] + (/^\d/.test(m[2]) ? parseInt(m[2], 10) + 1 + m[2].slice(-1) : m[2]) + m[3] + (m[4] ? '[ ] ' : '');
        if (sel) ta.value = v.slice(0, s) + v.slice(ta.selectionEnd);
        editLines((L) => { if (!left.trim()) { L[no] = pre + rest; return [no, pre.length]; } if (rest) L[no] = /^[ \t]*/.exec(L[no])[0] + left.trim(); L.splice(no + 1, 0, pre + rest); return [no + 1, pre.length]; });   // 줄 맨 앞이면 이 줄이 새 항목이 된다
        if (sub && !rest) sub.fresh = pre.trim(); return;
      }
      const endHere = () => { // 빈 항목·빈 인용 줄에서 끝낸다: 아래에 남은 줄이 있으면 그 줄만 빼고 둘로 나눈다
        const below = nl < 0 ? '' : v.slice(nl + 1); if (!below.trim() && !sub?.post.trim()) return false;
        const no = doc._line() + leadOf(editIdx, v) + nls(v.slice(0, ls)); ta.value = below ? v.slice(0, ls) + below : v.slice(0, ls).replace(/\n$/, ''); commitEdit(); endBlockAt(no); return true;
      };
      let lm = LM.exec(line); const qm = /^(\s*>+\s?)(.*)$/.exec(line);
      if (!lm && !qm && ls > 0 && !sub?.para && (sub || blocks[editIdx].type !== 'list')) { lm = LM.exec(first); if (lm && !lm[5].trim()) lm[5] = ' .'; }   // 항목의 이어지는 줄(닫은 코드 블록 등)에서 Enter: 다음 항목 (줄만 바꾸려면 Shift+Enter)
      if (lm) { // 목록: 다음 항목 자동 생성, 빈 항목에서 Enter 면 목록 종료
        if (!lm[5].trim() && s >= le && sub && sub.ind && !lm[1]) { setItemInd(ta, outInd(), 'end'); return; }   // 빈 하위 항목 (항목 편집): 한 단계 내어쓰기
        if (!lm[5].trim() && s >= le && lm[1]) { ta.setSelectionRange(ls, le); document.execCommand('insertText', false, lm[1].replace(/( {1,2}|\t)$/, '') + lm[2] + lm[3] + (lm[4] || '')); return; }   // 빈 하위 항목: 한 단계 내어쓰기
        if (!lm[5].trim() && s >= le) { if (endHere()) return; ta.value = v.slice(0, ls).replace(/\n$/, ''); newBlockAfterCurrent(''); return; }   // 목록 중간의 항목이면 빈 항목만 지우고 끝낸다
        const marker = /^\d+/.test(lm[2]) ? `${parseInt(lm[2], 10) + 1}${lm[2].slice(-1)}` : lm[2], pre = marker + lm[3] + (lm[4] ? '[ ] ' : '');
        let ca = s, cb = ta.selectionEnd; while (ca > ls && v[ca - 1] === ' ' && ca > ls + lm[1].length + lm[2].length + 1) ca--; while (v[cb] === ' ') cb++;   // 나누는 자리 앞뒤 공백은 버린다
        ta.setSelectionRange(ca, cb); document.execCommand('insertText', false, '\n' + lm[1] + pre);
        if (sub || blocks[editIdx].type !== 'list') {   // 새 항목은 따로 편집: 지금 항목을 확정하고 새 항목 한 줄만 입력창으로 (Alt+클릭으로 연 목록 전체 편집이면 그 안에서 계속)
          let no = nls(v.slice(0, s)) + 1 + (sub ? nls(sub.pre) : 0); for (let j = 0; j < editIdx; j++) no += nls(blocks[j].raw);
          const col = (sub ? sub.ind.length : 0) + lm[1].length + pre.length;
          commitEdit(); editLine(no, col);
          if (sub) sub.fresh = pre.trim();   // 새 항목을 비운 채 떠나면 그 항목은 지운다
        }
        return;
      }
      if (qm && sub?.quote) {   // 인용: 새 줄도 한 줄씩. 빈 '> ' 에서 Enter 면 인용을 끝낸다
        const no = doc._line() + nls(v.slice(0, s)), rest = v.slice(ta.selectionEnd).trimStart();
        if (!qm[2].trim() && !rest) { if (sub.virtual) { commitEdit(); } else { ta.value = ''; commitEdit(); } endBlockAt(no); return; }
        const right = v.slice(ta.selectionEnd, Math.max(ta.selectionEnd, le)).trim(), left = v.slice(ls, s).trimEnd();
        if (sel) ta.value = v.slice(0, s) + v.slice(ta.selectionEnd);
        if (!right) { commitEdit(); normalize(); return editAfterLine(no, '> ', 2); }
        return editLines((L) => { L.splice(no, 1, Q_PRE.test(left) ? left : ('> ' + left).trimEnd(), '> ' + right); return [no + 1, 2]; });
      }
      if (qm) { if (!qm[2].trim() && s >= le) { if (endHere()) return; ta.value = v.slice(0, ls).replace(/\n$/, ''); newBlockAfterCurrent(''); return; } document.execCommand('insertText', false, '\n' + qm[1]); return; }
      if (breaksOn() && v.includes('\n') && v.slice(0, s).trim() && !/^\s*\|/.test(line) && (sub?.para || (!sub && (blocks[editIdx].fresh || blocks[editIdx].type === 'heading')))) { enterMulti(ta); return; }   // 표를 쓰는 중이면 입력창 안에서 줄바꿈
      if (!lvl(v) && breaksOn() && (sub?.para || (!sub && (blocks[editIdx].type === 'paragraph' || blocks[editIdx].fresh)))) { // 문단: Enter = 줄바꿈 하나 (빈 줄에서 Enter = 문단 나누기). 새 줄은 따로 편집
        const a = v.slice(0, s).replace(/[ \t]+$/, ''), rest = v.slice(ta.selectionEnd).replace(/^[ \t]+/, ''), at = lineNo(editIdx) + (sub ? sub.k : leadOf(editIdx, v.slice(0, s)) + nls(v.slice(0, s)));
        if (!sub) {   // 새로 쓰는 문단 (블록 전체 편집 중)
          if (!sel && !v.slice(0, s).trim()) { blankLine(true); return; }
          if (v.includes('\n')) { document.execCommand('insertText', false, '\n'); return; }   // 여러 줄을 통째로 편집하는 중이면 그 안에서 줄바꿈
          ta.value = a; commitEdit(); return editAfterLine(at, rest);
        }
        if (!v.trim()) {   // 빈 줄에서 Enter
          if (!sub.post.trim()) { ta.value = ''; newBlockAfterCurrent('', { top: 2 }); return; }   // 문단 끝: 이 빈 줄 대신 아래에 새 문단 (빈 줄 하나 띄우고)
          if (sub.k === 0 && !sub.virtual) { blankLine(true); return; }
          sub.split = true; commitEdit(); return editGap(locate(at - 1).j, 1);   // 문단 가운데: 빈 줄로 문단을 나누고 그 아래 새 줄로 (아랫글 앞이 아니라)
        }
        if (!sel && !a) { if (sub.k === 0) { blankLine(true); return; } sub.breakBefore = true; commitEdit(); return editLine(at + 1, 0); }   // 줄 맨 앞: 위에 빈 줄
        ta.value = a; commitEdit(); return editAfterLine(at, rest);   // 커서에서 나눠 뒷부분은 새 줄로
      }
      if (!sel && !v.slice(0, s).trim()) { blankLine(true); return; }   // 빈 문단이나 문단 맨 앞: 위에 빈 줄을 하나 넣는다 (나누면 빈 블록이 지워졌다 다시 생겨 아무 일도 안 일어났다)
      const a = v.slice(0, s), b = v.slice(ta.selectionEnd).replace(/^\s+/, ''); if (b && breaksOn() && !sub && blocks[editIdx].type === 'heading' && !v.includes('\n')) { const no = doc._line(); editLines((L) => { L.splice(no, 1, a.trimEnd(), b); return [no + 1, 0]; }); return; }   // 제목: 뒷부분은 바로 아랫줄로
      ta.value = a; newBlockAfterCurrent(b); return;   // 문단: 커서에서 둘로 나눈다
    }
    if ((e.key === 'Backspace' ? s === 0 && !sel && !v.trim() : e.key === 'Delete' && !v.trim() && s === v.length) && !sub && blocks[editIdx].gap) { e.preventDefault(); dropLine(e.key === 'Delete' ? 1 : -1); return; }   // 빈 줄: 그 줄을 지운다
    if (e.key === 'Delete' && !sel && s === v.length && !e.metaKey && !e.ctrlKey && !e.altKey && !sub?.virtual) { if (deleteNext()) e.preventDefault(); return; }
    if (e.key === 'Backspace' && !sel && sub && !e.metaKey && !e.ctrlKey && !e.altKey && ls === 0) {
      const no = doc._line(), mk = (sub.quote ? Q_PRE : sub.para ? /^$/ : LI_PRE).exec(v)?.[0].length || 0;
      if (mk && s <= mk && s >= (sub.k ? 0 : 1)) {   // 표시('- ', '> ') 바로 뒤: 표시를 한 번에 지운다
        e.preventDefault(); const t = v.slice(mk);
        if (!t.trim() && no > 0 && (sub.k || sub.fresh)) { ta.value = ''; const back = () => goLine(no - 1, src().split('\n')[no - 1].length); if (sub.quote && sub.virtual) { commitEdit(); return back(); } commitEdit(); normalize(); return back(); }   // 빈 항목(Enter 로 방금 연 것 등): 없애고 윗줄 끝으로
        if (sub.quote && sub.k) { sub.joinPrev = true; const col = sub.pre.replace(/\n$/, '').split('\n').pop().length; commitEdit(); normalize(); return editLine(no - 1, col); }
        if (sub.k && !bare(src().split('\n')[no - 1]).trim()) return editLines((L) => { const a = L[no - 1].trimEnd() + ' '; L.splice(no - 1, 2, a + bare(L[no])); return [no - 1, a.length]; });   // 윗 항목이 비어 있으면 바로 그 항목의 글이 된다
        if (sub.k) { const up = listItems(blocks[editIdx])[sub.k - 1], l = blocks[editIdx].raw.slice(up.a, up.b).split('\n')[0], ind = ' '.repeat(up.cont ? /^[ \t]*/.exec(l)[0].length : /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/.exec(l)?.[0].length || 0); return editLines((L) => { L[no] = ind + bare(L[no]); return [no, ind.length]; }); }   // 윗 항목의 이어지는 줄이 된다 (한 번 더 누르면 윗줄에 붙는다)
        return editLines((L) => { L[no] = bare(L[no]); if (L[no + 1]?.trim() && L[no].trim() && !sits(L[no], L[no + 1])) L.splice(no + 1, 0, ''); return [no, 0]; });   // 첫 항목: 문단이 된다
      }
      if (!sub.para && s === 0 && sub.k > 0 && v.trim()) { e.preventDefault(); return editLines((L) => { const col = L[no - 1].length; L.splice(no - 1, 2, L[no - 1] + v.split('\n')[0]); return [no - 1, col]; }); }   // 이어지는 줄 맨 앞: 윗줄에 붙인다
    }
    if (e.key === 'Backspace' && !sel && s === 0 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (sub?.para) {   // 문단의 줄 맨 앞: 윗줄에 붙인다 (첫 줄이면 위의 빈 줄을 지우거나 앞 블록과 합친다)
        e.preventDefault();
        if (sub.k > 0) { const i0 = editIdx, k0 = sub.k, col = sub.pre.replace(/\n$/, '').split('\n').pop().length; sub.joinPrev = true; commitEdit(); return startEdit(i0, col, k0 - 1); }
        if (blankLine(false)) return;
        let j = editIdx - 1; while (j >= 0 && blocks[j].type === 'space') j--; if (j < 0) return;   // 문서 첫 줄
        const hr = ['hr', 'code', 'table', 'html'].includes(blocks[j].type); if (!hr) { ta.value = rawFor(editIdx, v).replace(/\s+$/, ''); sub = null; } mergePrev(ta); return;
      }
      if (sub) { if (!v.trim() && sub.k > 0) { e.preventDefault(); startEdit(editIdx, 'end', sub.k - 1); } else if (sub.k === 0 && blankLine(false)) e.preventDefault(); return; }   // 비운 항목에서 Backspace: 그 항목을 지우고 윗 항목으로. 첫 항목 맨 앞: 목록 위의 빈 줄을 하나 지운다
      if (blocks[editIdx].type === 'hr' && !blankLine(false)) {   // 구분선: 마지막 빈 줄도 지울 수 있게 (cutBlank 가 제목 밑줄이 되지 않게 바꾼다)
        e.preventDefault(); const p = gapAbove(editIdx).p; if (p < 0) return; commitEdit(); const m = gapBelow(p).n - 1;
        if (m >= 0 && cutBlank(p, m)) { changed(); editStart(nextBlock(p)); } else editEnd(p); return;
      }
      if (blocks[editIdx]?.type === 'hr' || blankLine(false) || mergePrev(ta)) e.preventDefault(); return;   // 위에 빈 줄이 있으면 그것부터 하나씩 지운다
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !sel && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {   // 보이는 첫 줄·마지막 줄이면 위아래 줄로 (접힌 긴 줄 안에서는 평소처럼)
      const c = caretRow(ta), up = e.key === 'ArrowUp'; goalX ??= c.x;
      if (up ? c.top : c.bottom) { e.preventDefault(); neighbor(up ? -1 : 1); }
      return;
    }
    if (sub && !sub.para && !sub.cont && e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey && !sel && ls === 0 && !/^\s/.test(line)) { // 항목의 단계 바꾸기 (Tab = 한 단계 안으로, Shift+Tab = 밖으로) — 바로 다시 그린다
      e.preventDefault();
      const ind = e.shiftKey ? outInd() : inInd();
      if (ind !== sub.ind) setItemInd(ta, ind, s);
      return;
    }
    if (indentKey(e, ta, true)) return;
    if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); if (/^\s*([-*+]|\d+[.)])\s/.test(line)) { ta.setSelectionRange(ls, ls); document.execCommand('insertText', false, e.shiftKey ? '' : '  '); ta.setSelectionRange(s + 2, s + 2); } else document.execCommand('insertText', false, '  '); }
  }
  async function attach(files) { // 편집 중이면 커서 위치에, 아니면 마지막으로 만진 블록 뒤(없으면 문서 끝)에 이미지 블록으로 추가
    const ta = doc.querySelector('.sb-ta'); if (ta) return attachFiles(files, ta);
    const { parts } = await uploadFiles(t, files); if (!parts.length) return;
    let line = 0;   // 마지막으로 편집한 줄이 문단이면 그 바로 아래 줄들로 (빈 줄 없이 — 글 바로 밑에 이미지)
    if (lastLine >= 0) for (let j = 0; j < blocks.length; j++) {
      const raw = blocks[j].raw, L = paraLines(blocks[j]);
      if (blocks[j].type !== 'space' && lastLine >= line && lastLine < line + raw.replace(/\s+$/, '').split('\n').length) {
        if (!L) break;
        const rel = lastLine - line; blocks.splice(j, 1, ...lexFrag([...L.slice(0, rel + 1), ...(blocks[j].type === 'blockquote' ? parts.map((x) => '> ' + x) : parts), ...L.slice(rel + 1)].join('\n') + tailOf(raw)));
        lastLine += parts.length; lastIdx = j; changed(); render(); return;
      }
      line += nls(raw);
    }
    lastIdx = insertBlockAfter(lastIdx >= 0 && lastIdx < blocks.length ? lastIdx : blocks.length - 1, parts.join('\n')); changed(); render();
  }
  // 입력: 블록 클릭=편집 (목록은 클릭한 항목만, Alt+클릭=목록 전체 · 링크 클릭=이동, Alt+클릭=편집), 체크박스 토글, 이미지 붙여넣기/끌어놓기, 문서 단위 되돌리기
  doc.addEventListener('mousedown', () => { goalX = null; }, true);
  doc.addEventListener('mousedown', (e) => {
    if (e.target === doc && !e.button) { // 문서 가장자리의 여백: 바로 옆의 빈 줄이나 가장 가까운 블록을 누른 것으로 본다 (블록 사이는 틈 없이 블록 아니면 빈 줄이다)
      const near = [...doc.children].map((n) => { const b = n.getBoundingClientRect(); return { n, b, d: Math.max(b.top - e.clientY, e.clientY - b.bottom, 0) }; }).filter((x) => e.clientX >= x.b.left && e.clientX <= x.b.right).sort((x, y) => x.d - y.d);
      const g = near.find((x) => x.n.className === 'sb-gap' && x.d < 18);
      const to = g || (editIdx < 0 ? near[0] : null); if (!to) return;   // 편집 중에 빈 곳을 누르면 편집을 끝내는 것은 그대로
      if (to.n.onmousedown) to.n.onmousedown(e); else { e.preventDefault(); startEdit(+to.n.dataset.i, 'end', to.n.querySelector('li') ? (e.clientY < to.b.top ? 0 : Infinity) : -1); }
      return;
    }
    const sb = e.target.closest('.sb'); if (!sb || e.target.closest('.sb-ta')) return;
    const link = e.target.closest('a'), li = e.target.closest('li'), ln = e.target.closest('.sb-ln, .smart-doc [data-k]:is(tr, h1, h2)');
    if (sb.classList.contains('editing') && (!sub || !(li || ln) || (!ln && li?.classList.contains('li-edit')) || ln?.classList.contains('ln-edit'))) { if (!e.target.closest('video, audio, iframe')) e.preventDefault(); return; }   // 항목을 편집 중이면 같은 목록의 다른 항목은 눌러서 옮겨 갈 수 있다
    if (editIdx >= 0 && (e.target.closest('.cp, input[type=checkbox], .att-pv') || (link && !e.altKey))) e.preventDefault();   // 편집을 끝내며 다시 그리느라 첫 클릭이 사라지지 않게
    if (e.target.closest('.cp, input[type=checkbox], video, audio, iframe, .att-pv')) return;
    if (link && !e.altKey) return;   // 링크 클릭 = 이동 (Alt+클릭 = 그 블록 편집)
    let k = li && (link || !e.altKey) ? +((ln?.dataset.k ? ln : li).dataset.k ?? -1) : -1;
    if (!li && sb.querySelector('.sb-ln')) { const ls = [...sb.querySelectorAll('.sb-ln')]; k = ln ? ls.indexOf(ln) : Math.max(0, ls.findIndex((x) => x.getBoundingClientRect().bottom >= e.clientY)); if (k < 0) k = ls.length - 1; }   // 문단: 누른 줄만
    if (!li && rowKind(blocks[+sb.dataset.i])) { const xs = [...sb.querySelectorAll('[data-k]')], x = ln || xs.find((x) => x.getBoundingClientRect().bottom >= e.clientY) || xs[xs.length - 1]; k = e.altKey || !x ? -1 : +x.dataset.k; }   // 표·코드: 누른 줄만 (Alt+클릭 = 통째로)
    e.preventDefault();   // mousedown 을 막아 두면 편집 중이던 입력창이 먼저 blur 되며 화면이 바뀌는 일이 없다
    const hit = ln || li || sb, point = { x: e.clientX, dy: e.clientY - hit.getBoundingClientRect().top }, i = +sb.dataset.i;
    pressOrDrag(e, () => startEdit(i, 'end', k, { point }));
  });
  // 누르고 그대로 떼면 click(), 끌면 그려진 글을 선택한다 (편집 중이었으면 먼저 확정)
  function pressOrDrag(down, click) {
    const x0 = down.clientX, y0 = down.clientY; let anchor = null;
    const caret = (x, y) => { if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); return p && [p.offsetNode, p.offset]; } const r = document.caretRangeFromPoint?.(x, y); return r && [r.startContainer, r.startOffset]; };
    const move = (e) => {
      if (!(e.buttons & 1)) return up();
      if (!anchor) { if (Math.hypot(e.clientX - x0, e.clientY - y0) < 5) return; if (editIdx >= 0) finish(); anchor = caret(x0, y0); if (!anchor) return; }
      const to = caret(e.clientX, e.clientY); if (to && doc.contains(to[0])) getSelection().setBaseAndExtent(...anchor, ...to);
    };
    const off = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
    const up = () => { off(); if (!anchor) { getSelection().removeAllRanges(); click(); } };
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
  }
  doc.addEventListener('click', (e) => { if (e.target.closest('a') && e.altKey) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  pane.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
  pane.addEventListener('drop', (e) => { if (e.target.closest('textarea')) return; const fs = dropFiles(e); if (fs.length) { e.preventDefault(); attach(fs); } });
  const ctx = { attach };
  const onPaste = (e) => { if (!doc.isConnected) { document.removeEventListener('paste', onPaste, true); return; } if (e.target.closest?.('textarea, input')) return; const f = imgFiles(e); if (f.length) { e.preventDefault(); attach(f); } };
  const onDocKey = (e) => {
    if (!doc.isConnected) { document.removeEventListener('keydown', onDocKey, true); if (smartCtx === ctx) smartCtx = null; return; }
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== 'z') return;
    const ta = e.target.closest?.('textarea, input'), mine = ta && doc.contains(ta) && ta.classList.contains('sb-ta');
    if (ta && !(mine && ta.value === ta._v0)) return;   // 이 줄에서 친 글자부터 되돌리고 (입력창의 되돌리기), 더 없으면 문서 단위로
    const now = src(); let to = hpos;
    const at = mine ? doc._line() - (sub?.virtual ? 1 : 0) : 0;
    if (e.shiftKey) to++; else { if (mine) commitEdit(); to = hpos - 1; while (to > 0 && hist[to] === now) to--; }   // 비워 둔 새 항목을 거두면서 생긴 단계는 건너뛴다
    if (to < 0 || to >= hist.length) { if (mine) { e.preventDefault(); if (editIdx < 0) goLine(Math.max(0, at), Infinity); } return; }   // 더 되돌릴 것이 없으면 그 자리에
    e.preventDefault(); hpos = to; editIdx = -1; sub = null; blocks = lexFrag(hist[hpos]); changed(false);
    if (!mine) return render();
    const x = now.split('\n'), y = hist[hpos].split('\n'); let no = 0; while (no < y.length - 1 && x[no] === y[no]) no++;   // 달라진 줄에 커서
    if (y[no] === '' && x[no] && y[no + 1] === x[no]) no++;   // 지운 빈 줄을 되살렸으면 그 아랫줄에
    else if (no && !(y[no] || '').trim() || (y.length < x.length && no && y[no] !== undefined && x[no + x.length - y.length] === y[no])) no--;
    goLine(no, (y[no] || '').length);
  };
  document.addEventListener('paste', onPaste, true); document.addEventListener('keydown', onDocKey, true);
  smartCtx = ctx; render();
  return pane;
}

// ───────── 하단 상태바의 전체 경로 (조각을 클릭하면 왼쪽 트리에서 그 위치로 이동) ─────────
// 갤러리 하단 경로 클릭: 갤러리를 그 폴더로 옮기고 왼쪽 트리에서 펼쳐 선택한다.
// 워크스페이스 밖 폴더면 (파일 경로와 마찬가지로) 그 폴더를 워크스페이스로 열고, 새 화면에서 갤러리를 이어서 연다.
function galPathClick(t, abs) {
  const inside = abs === state.root || abs.startsWith(state.root + '/');
  if (!inside) { try { sessionStorage.setItem('ss:gallery', abs); } catch {} return go(abs); }
  if (abs !== t.dir) galGo(t, abs);
  revealDirInTree(abs);
}
function revealDirInTree(abs) {
  const rel = abs === state.root ? '' : abs.slice(state.root.length + 1);
  if (rel) return revealInTree(rel, true);
  if (document.body.classList.contains('no-side') || ['memo', 'git', 'projects', 'run', 'db', 'sql', 'wiki'].includes(state.view)) setView('files', true);
  state.selected = ''; renderTree().then(() => { $('#tree').scrollTop = 0; });
}
async function revealInTree(rel, isDir, stay) {   // stay: 지금 화면의 트리에서 (프로젝트) // 해당 항목까지 폴더를 펼치고 선택한 뒤 화면 가운데로 스크롤
  if (!stay && (document.body.classList.contains('no-side') || ['memo', 'git', 'projects', 'run', 'db', 'sql', 'wiki'].includes(state.view))) setView('files', true);
  const parts = rel ? rel.split('/') : []; let acc = '';
  for (let i = 0; i < parts.length - (isDir ? 0 : 1); i++) { acc = acc ? acc + '/' + parts[i] : parts[i]; state.expanded.add(acc); }
  state.selected = rel; persistTabs(); await renderTree();
  const row = [...document.querySelectorAll('#tree .row')].find((r) => r.dataset.path === rel);
  if (row) row.scrollIntoView({ block: 'center' }); else $('#tree').scrollTop = 0;
}
function drawPath(t) {
  const box = $('#st-path'); box.replaceChildren(); if (!t) return;
  const inner = el('span', { className: 'pth' }); box.append(inner);
  if (t.kind === 'sqlview') { inner.textContent = t.q.name; inner.title = '저장된 쿼리'; return; }
  if (t.kind === 'sql') { inner.textContent = t.connName; inner.title = 'SQL 콘솔'; return; }
  if (t.kind === 'wikidir') { inner.textContent = t.key || state.root; return; }
  if (isDrop(t.path)) { const d = dropped.get(t.path); inner.textContent = /^https?:/.test(d?.url || '') ? d.url : t.path.split('/').pop() + '  — 끌어놓은 이미지'; inner.title = '경로를 알 수 없는 이미지 (탭을 닫으면 사라짐)'; return; }
  if (t.kind === 'gallery') {
    const segs = [{ label: '/', abs: '/' }]; let acc = '';
    for (const p of t.dir.split('/').filter(Boolean)) { acc += '/' + p; segs.push({ label: p, abs: acc }); }
    const hi = state.home ? segs.findIndex((s) => s.abs === state.home) : -1;
    const view = hi >= 0 ? [{ label: '~', abs: state.home }, ...segs.slice(hi + 1)] : segs;
    view.forEach((s, i) => {
      const inside = s.abs === state.root || s.abs.startsWith(state.root + '/');
      const seg = el('span', { className: 'seg', textContent: s.label, title: inside ? '트리에서 이 폴더 보기' + (s.abs === t.dir ? '' : ' (갤러리도 이동)') : '이 폴더를 워크스페이스로 열어 트리에 보기' });
      seg.onclick = () => galPathClick(t, s.abs);
      inner.append(seg); if (i < view.length - 1 && s.label !== '/') inner.append(el('span', { className: 'sep', textContent: '/' }));
    });
    return;
  }
  if (t.kind === 'run') {   // 누르면 스크립트를 편집기로 연다
    const label = (t.scriptPath || t.name).replace(state.home || '\u0000', '~');
    if (!t.scriptPath) { inner.textContent = label; return; }
    inner.append(Object.assign(el('span', { className: 'seg', textContent: label, title: '스크립트 열기 (편집)' }), { onclick: () => openExternal(t.scriptPath) })); return;
  }
  if (t.kind === 'history') { inner.textContent = (t.repo.abs + (t.rel ? '/' + t.rel : '')).replace(state.home || '\u0000', '~') + (t.range ? `  ${t.range.a}–${t.range.b}줄` : ''); inner.title = 'Git 히스토리'; return; }
  if (t.kind === 'diff') { inner.textContent = (t.repo + '/' + t.file).replace(state.home || '\u0000', '~'); inner.title = '변경 내용 (diff)'; return; }
  if (isMemo(t.path)) { inner.textContent = ((state.memoDir || '') + '/' + t.path.slice(6)).replace(state.home || '\u0000', '~'); inner.title = '메모 파일 위치'; return; }
  if (isExt(t.path)) { inner.textContent = absOf(t.path).replace(state.home || '\u0000', '~'); inner.title = '워크스페이스 밖의 파일'; return; }
  const full = state.root + (t.path ? '/' + t.path : ''), segs = []; let acc = '';
  for (const p of full.split('/').filter(Boolean)) { acc += '/' + p; segs.push({ label: p, abs: acc }); }
  const hi = state.home ? segs.findIndex((s) => s.abs === state.home) : -1;   // 홈 아래면 홈까지를 ~ 하나로
  const view = hi >= 0 ? [{ label: '~', abs: state.home }, ...segs.slice(hi + 1)] : segs;
  if (hi < 0) inner.append(el('span', { className: 'sep', textContent: '/' }));
  view.forEach((s, i) => {
    const inside = s.abs.length > state.root.length, isRoot = s.abs === state.root, last = s.abs === full;
    const seg = el('span', { className: 'seg', textContent: s.label, title: inside ? (last ? '트리에서 파일 위치 보기' : '트리에서 이 폴더 보기') : isRoot ? '프로젝트 루트 (트리 맨 위로)' : '이 폴더를 워크스페이스로 열기' });
    seg.onclick = () => {
      if (inside) revealInTree(s.abs.slice(state.root.length + 1), !last);   // 프로젝트 안: 트리에서 펼치고 선택
      else if (isRoot) { if (document.body.classList.contains('no-side') || ['memo', 'git', 'projects', 'run', 'db', 'sql', 'wiki'].includes(state.view)) setView('files', true); state.selected = ''; renderTree().then(() => { $('#tree').scrollTop = 0; }); }
      else go(s.abs);   // 프로젝트 루트보다 위: 그 폴더를 워크스페이스로 연다
    };
    inner.append(seg); if (i < view.length - 1) inner.append(el('span', { className: 'sep', textContent: '/' }));
  });
}

// ───────── 폴더 열기 (⌘⇧O) / 파일 열기 (⌘O) ─────────
const recents = () => store.get('recent', []);
function addRecent(p) { store.set('recent', [p, ...recents().filter((x) => x !== p)].slice(0, 12)); }
const pk = { items: [], sel: 0, dir: '', mode: 'dir' };
// 즐겨찾기 폴더 (서버의 ~/.config/shooting-star/favorites.json 에 저장)
// 파일은 'f:' + 절대경로, 폴더는 절대경로 그대로 저장한다
let favs = [];
// collection (즐겨찾기 묶음, fav-collections.json): cols = [{ id, name, parent }] — 2단계까지만 (parent 가 있는 것 아래에는 더 못 만든다), where = { 즐겨찾기 키: collection id }
// 항목 순서는 favs 의 순서를 그대로 따른다 (collection 안에서도), collection 끼리의 순서는 cols 의 순서
let favCols = { cols: [], where: {} };
const favKey = (rel, isDir) => (isDir ? '' : 'f:') + state.root + '/' + rel;
const loadFavs = async () => {
  loadScopes();
  try { favs = await api('GET', 'favorites'); } catch { favs = []; }
  try { const d = await api('GET', 'fav-collections'); favCols = { cols: d.cols || [], where: d.where || {} }; } catch { favCols = { cols: [], where: {} }; }
  if (!store.get('favsOrdered', false)) { // 한 번만: 예전(새 항목이 맨 앞) 순서를 기본 순서(폴더 → 파일)로 바꿔 둔다. 이후로는 사용자가 정한 순서를 지킨다
    store.set('favsOrdered', true);
    const o = favDefaultOrder(favs); if (o.join('\n') !== favs.join('\n')) { favs = o; return saveFavs(); }
  }
  drawFavBtn();
};
const favColStale = () => { const ids = new Set(favCols.cols.map((c) => c.id)); return Object.keys(favCols.where).filter((k) => !favs.includes(k) || !ids.has(favCols.where[k])); };
const saveFavCols = async () => { for (const k of favColStale()) delete favCols.where[k]; await api('PUT', 'fav-collections', {}, favCols); drawFavBtn(); };
const saveFavs = async () => {
  await api('PUT', 'favorites', {}, { list: favs });
  if (favColStale().length) return saveFavCols();   // 즐겨찾기에서 빠진 항목은 collection 에서도 지운다
  drawFavBtn();
};
function drawFavBtn() {
  const on = favs.includes(state.root), b = $('#btn-fav');
  b.textContent = on ? '★' : '☆'; b.style.color = on ? 'var(--star)' : '';
  b.title = on ? '즐겨찾기에서 제거' : '이 폴더를 즐겨찾기에 추가';
  drawFavList();
}
// 사이드바 접이식 패널 머리줄: 클릭하면 접기/펼치기 (상태는 이 브라우저에 기억), extra 는 오른쪽 버튼들
const foldOpen = (id) => store.get('fold:' + id, true);
function panelHead(id, cls, label, extra, onToggle) {
  const open = foldOpen(id);
  const head = el('div', { className: 'side-head ' + cls, title: '클릭: 접기/펼치기' },
    el('span', { className: 'sh-caret', textContent: open ? '▾' : '▸' }), el('span', { className: 'sh-l', textContent: label }), ...(extra || []));
  head.onclick = () => { store.set('fold:' + id, !open); onToggle(); };
  return head;
}
// 기본 순서: 폴더 먼저, 그다음 파일 — 각각 이름순
const favIsFile = (k) => k.startsWith('f:');
const favName = (k) => (favIsFile(k) ? k.slice(2) : k).split('/').filter(Boolean).at(-1) || '/';
const favDefaultOrder = (list) => [...list].sort((a, b) => favIsFile(a) - favIsFile(b) || favName(a).localeCompare(favName(b), undefined, { numeric: true, sensitivity: 'base' }) || a.localeCompare(b));
// collection 도우미
const favColById = (id) => favCols.cols.find((c) => c.id === id) || null;
const favColOf = (key) => favColById(favCols.where[key])?.id ?? null;   // 이 항목이 든 collection (없으면 null = 맨 바깥)
const favColKids = (id) => favCols.cols.filter((c) => c.parent === id);
const favColLabel = (c) => (c.parent ? (favColById(c.parent)?.name || '?') + ' / ' : '') + c.name;
const favColList = () => favColKids(null).flatMap((c) => [c, ...favColKids(c.id)]);   // 화면 순서대로 (상위 → 그 하위들)
async function favNewCol(parent = null) {   // → 만든 collection (취소하면 null)
  const name = (await uiPrompt(parent ? `'${favColById(parent)?.name}' 안에 만들 collection 이름` : '새 collection 이름') || '').trim();
  if (!name) return null;
  const c = { id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, parent };
  favCols.cols.push(c); store.set('fold:favcol:' + c.id, true); if (parent) store.set('fold:favcol:' + parent, true);
  await saveFavCols(); return c;
}
async function favMoveTo(key, colId) {   // 항목을 collection 으로 (colId 가 null 이면 밖으로). 즐겨찾기에 없던 것이면 추가도 한다
  if (!favs.includes(key)) { const i = favIsFile(key) ? favs.length : favs.findIndex(favIsFile); favs = [...favs]; favs.splice(i < 0 ? favs.length : i, 0, key); await api('PUT', 'favorites', {}, { list: favs }); }
  if (colId) { favCols.where[key] = colId; store.set('fold:favcol:' + colId, true); const up = favColById(colId)?.parent; if (up) store.set('fold:favcol:' + up, true); }
  else delete favCols.where[key];
  await saveFavCols();
}
// '어느 collection 으로' 하위 메뉴: 모든 collection + 새로 만들기 (cur: 지금 들어 있는 곳 — 목록에서 뺀다)
const favColMenu = (key, cur) => [
  ...favColList().filter((c) => c.id !== cur).map((c) => [favColLabel(c), () => favMoveTo(key, c.id)]),
  ...(favCols.cols.length ? [['-']] : []),
  ['새 collection…', async () => { const c = await favNewCol(); if (c) await favMoveTo(key, c.id); }],
];
async function favDeleteCol(c) {
  const kids = favColKids(c.id), gone = new Set([c.id, ...kids.map((k) => k.id)]);
  const n = Object.values(favCols.where).filter((v) => gone.has(v)).length;
  if (!await uiConfirm(`collection '${c.name}' 을(를) 지울까요?\n${kids.length ? `안의 collection ${kids.length}개도 같이 지워집니다. ` : ''}${n ? `들어 있던 즐겨찾기 ${n}개는 지워지지 않고 ${c.parent ? `'${favColById(c.parent)?.name}'` : '바깥'}(으)로 나옵니다.` : ''}`, { ok: '지우기', danger: true })) return;
  for (const [k, v] of Object.entries(favCols.where)) if (gone.has(v)) { if (c.parent) favCols.where[k] = c.parent; else delete favCols.where[k]; }
  favCols.cols = favCols.cols.filter((x) => !gone.has(x.id));
  await saveFavCols();
}
// 사이드바 상단의 즐겨찾기 목록 (접기/펼치기 · 드래그로 순서 바꾸기/collection 에 넣기 · ⇅ 로 기본 순서 · ＋ 로 collection 만들기)
const favDrag = { key: null, col: null };
// 위키 탭의 즐겨찾기: 같은 목록(#favs)을 옮겨 와서 위키에 있는 것만 보여 주고, 누르면 위키 안에서 이동한다
function wikiFavNode(key) {
  const isFile = favIsFile(key), abs = isFile ? key.slice(2) : key;
  if (!insideRoot(abs)) return null;
  const rel = abs === state.root ? '' : abs.slice(state.root.length + 1);
  return (isFile ? wiki.byFile.get(rel) : wiki.map.get(rel)) || null;
}
function placeFavs(v) {   // 파일 탭 ↔ 위키 탭
  const box = $('#favs');
  if (v === 'wiki') $('#wiki-view').insertBefore(box, $('#wksearch'));
  else if (box.parentNode !== $('#sidebar')) $('#sidebar').insertBefore(box, $('#recent'));
  drawFavList();
}
function openWikiFav(n) {
  wikiTrail(n).forEach((p) => wikiOpen().add(p.key));
  openWikiNode(n); saveWikiOpen();
  $('#wiki-tree .row.sel')?.scrollIntoView({ block: 'nearest' });
}
function drawFavList() {
  const box = $('#favs');
  const sortBtn = el('button', { className: 'sh-btn', textContent: '⇅', title: '기본 순서로 다시 정렬 (폴더 → 파일, 이름순)' });
  sortBtn.onclick = async (e) => {
    e.stopPropagation();
    if (!favs.length || !await uiConfirm('즐겨찾기를 기본 순서(폴더 먼저 → 파일, 각각 이름순)로 다시 정렬할까요?\n직접 옮겨 둔 순서는 사라집니다. (collection 은 그대로)')) return;
    favs = favDefaultOrder(favs); await saveFavs(); toast('즐겨찾기를 다시 정렬했습니다');
  };
  const inWiki = state.view === 'wiki', shown = inWiki ? favs.filter(wikiFavNode) : favs;
  const addBtn = el('button', { className: 'sh-btn', textContent: '＋', title: '새 collection (즐겨찾기 묶음) 만들기' });
  addBtn.onclick = (e) => { e.stopPropagation(); store.set('fold:favs', true); favNewCol(); };
  const head = panelHead('favs', 'fav-head', '★ 즐겨찾기' + (shown.length ? ` (${shown.length})` : ''), [addBtn, ...(shown.length > 1 ? [sortBtn] : [])], drawFavList);
  if (!foldOpen('favs')) { box.classList.add('folded'); box.replaceChildren(head); return; }
  box.classList.remove('folded');
  if (!shown.length && !favCols.cols.length) {
    box.replaceChildren(head, el('div', { className: 'fav-empty', textContent: inWiki ? '위키 문서 우클릭 → 즐겨찾기에 추가' : '위의 ☆ 로 현재 폴더 추가 · 파일/폴더 우클릭으로도 추가' }));
    return;
  }
  const clearMarks = () => box.querySelectorAll('.drop-before,.drop-after,.drop-into').forEach((r) => r.classList.remove('drop-before', 'drop-after', 'drop-into'));
  const endDrag = () => { favDrag.key = favDrag.col = null; clearMarks(); };
  const upper = (row, e) => { const r = row.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; };
  // 머리줄에 놓으면 collection 밖으로
  head.ondragover = (e) => { if (!favDrag.key || !favColOf(favDrag.key)) return; e.preventDefault(); clearMarks(); head.classList.add('drop-into'); };
  head.ondrop = async (e) => { if (!favDrag.key) return; e.preventDefault(); const k = favDrag.key; endDrag(); await favMoveTo(k, null); };
  const itemRow = (key, depth) => {
    const isFile = favIsFile(key), f = isFile ? key.slice(2) : key, col = favColOf(key);
    const x = el('span', { className: 'fx', textContent: '✕', title: '즐겨찾기에서 제거' });
    x.onclick = async (e) => { e.stopPropagation(); favs = favs.filter((y) => y !== key); await saveFavs(); };
    const segs = f.split('/').filter(Boolean), inside = f.startsWith(state.root + '/');
    const row = el('div', { className: 'fav' + (f === state.root && !isFile ? ' cur' : ''), draggable: true, title: f + (inWiki ? '\n클릭: 위키에서 열기' : isFile ? '\n클릭: 파일 열기' : f === state.root ? '' : inside ? '\n클릭: 트리에서 이 폴더로 이동' : '\n클릭: 이 폴더를 워크스페이스로 열기') + '\n드래그: 순서 바꾸기 · collection 에 넣기\n우클릭: collection 으로 이동' },
      el('span', { className: 'fn', textContent: (isFile ? '📄 ' : '') + ((inWiki && wikiFavNode(key)?.title) || segs.at(-1) || '/') }), segs.length > 1 ? el('span', { className: 'fp', textContent: segs.slice(favs.some((k) => k !== key && k.replace(/^f:/, '').split('/').slice(-2).join('/') === segs.slice(-2).join('/')) ? -3 : -2, -1).join('/') }) : '', x);   // 같은 이름이 여러 개여도 구분되도록 상위 폴더 이름을 흐리게 덧붙인다
    row.style.paddingLeft = 18 + depth * 14 + 'px';
    row.onclick = () => {
      if (inWiki) openWikiFav(wikiFavNode(key));
      else if (isFile) openExternal(f);   // 파일: 바로 열기 (워크스페이스 안이면 일반 탭)
      else if (f === state.root) revealInTree('', true);   // 현재 폴더면 트리 맨 위로
      else if (f.startsWith(state.root + '/')) revealInTree(f.slice(state.root.length + 1), true);   // 현재 폴더 안이면 트리에서 바로 그 폴더로 이동 (펼치고 선택)
      else go(f);   // 밖이면 그 폴더를 워크스페이스로 연다
    };
    row.oncontextmenu = (e) => {
      e.preventDefault(); e.stopPropagation();
      showMenu(e.clientX, e.clientY, [
        [col ? '다른 collection 으로 이동' : 'collection 으로 이동', null, '', favColMenu(key, col)],
        ...(col ? [['collection 에서 꺼내기', () => favMoveTo(key, null)]] : []),
        ['-'],
        ['즐겨찾기에서 제거', async () => { favs = favs.filter((y) => y !== key); await saveFavs(); }],
      ]);
    };
    // 마우스로 끌어서 순서 바꾸기: 놓는 위치가 행의 위쪽 절반이면 앞, 아래쪽이면 뒤. 다른 collection 의 항목 위에 놓으면 그 collection 으로 들어간다
    row.ondragstart = (e) => { favDrag.key = key; favDrag.col = null; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-ss-fav', key); row.classList.add('dragging'); };
    row.ondragend = () => { row.classList.remove('dragging'); endDrag(); };
    row.ondragover = (e) => {
      if (!favDrag.key) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'move';
      clearMarks(); if (favDrag.key !== key) row.classList.add(upper(row, e) ? 'drop-before' : 'drop-after');
    };
    row.ondrop = async (e) => {
      if (!favDrag.key) return;
      e.preventDefault();
      const from = favDrag.key, before = upper(row, e);
      endDrag();
      if (from === key) return;
      const list = favs.filter((y) => y !== from);
      list.splice(list.indexOf(key) + (before ? 0 : 1), 0, from);
      const moved = favColOf(from) !== col;
      if (!moved && list.join('\n') === favs.join('\n')) return;
      if (moved) { if (col) favCols.where[from] = col; else delete favCols.where[from]; }
      favs = list; await api('PUT', 'favorites', {}, { list: favs });
      if (moved) await saveFavCols(); else drawFavBtn();
    };
    return row;
  };
  const itemsOf = (id) => shown.filter((k) => favColOf(k) === id);
  const countIn = (list, c) => { const ids = [c.id, ...favColKids(c.id).map((s) => s.id)]; return list.filter((k) => ids.includes(favColOf(k))).length; };
  const colRow = (c, depth) => {
    const open = store.get('fold:favcol:' + c.id, true), kids = favColKids(c.id);
    const n = countIn(shown, c);
    const row = el('div', { className: 'fav col', draggable: true, title: `collection: ${favColLabel(c)}\n클릭: 접기/펼치기 · 우클릭: 메뉴\n즐겨찾기를 여기로 끌어다 놓으면 이 안에 들어갑니다` },
      el('span', { className: 'fc', textContent: open ? '▾' : '▸' }), el('span', { className: 'fn', textContent: c.name }), el('span', { className: 'fp', textContent: String(n) }));
    row.style.paddingLeft = 6 + depth * 14 + 'px';
    row.onclick = () => { store.set('fold:favcol:' + c.id, !open); drawFavList(); };
    row.oncontextmenu = (e) => {
      e.preventDefault(); e.stopPropagation();
      const tops = favColKids(null).filter((t) => t.id !== c.id);
      showMenu(e.clientX, e.clientY, [
        ...(c.parent ? [] : [['새 하위 collection…', () => favNewCol(c.id)]]),   // 2단계까지만: 하위 collection 아래에는 더 만들지 않는다
        ['이름 바꾸기…', async () => { const name = (await uiPrompt('collection 이름', c.name) || '').trim(); if (name && name !== c.name) { c.name = name; await saveFavCols(); } }],
        ...(c.parent ? [['맨 바깥으로 꺼내기', async () => { c.parent = null; await saveFavCols(); }]]
          : !kids.length && tops.length ? [['다른 collection 안으로 이동', null, '', tops.map((t) => [t.name, async () => { c.parent = t.id; store.set('fold:favcol:' + t.id, true); await saveFavCols(); }])]] : []),
        ['-'],
        ['collection 지우기', () => favDeleteCol(c)],
      ]);
    };
    row.ondragstart = (e) => { favDrag.col = c.id; favDrag.key = null; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-ss-favcol', c.id); row.classList.add('dragging'); };
    row.ondragend = () => { row.classList.remove('dragging'); endDrag(); };
    row.ondragover = (e) => {
      const d = favDrag.col && favColById(favDrag.col);
      if (favDrag.key) { e.preventDefault(); clearMarks(); row.classList.add('drop-into'); }   // 항목 → 이 collection 안으로
      else if (d && d.id !== c.id && d.parent === c.parent) { e.preventDefault(); clearMarks(); row.classList.add(upper(row, e) ? 'drop-before' : 'drop-after'); }   // collection → 같은 단계 안에서 순서 바꾸기
    };
    row.ondrop = async (e) => {
      const key = favDrag.key, d = favDrag.col && favColById(favDrag.col), before = upper(row, e);
      if (!key && !d) return;
      e.preventDefault(); endDrag();
      if (key) { if (favColOf(key) !== c.id) await favMoveTo(key, c.id); return; }
      if (d.id === c.id || d.parent !== c.parent) return;
      const list = favCols.cols.filter((x) => x !== d);
      list.splice(list.indexOf(c) + (before ? 0 : 1), 0, d);
      favCols.cols = list; await saveFavCols();
    };
    return row;
  };
  // 그리는 순서: collection 들(하위 collection → 그 안의 항목) → 어디에도 안 든 항목
  const rows = [];
  const addCol = (c, depth) => {
    if (inWiki && !countIn(shown, c) && countIn(favs, c)) return;   // 위키 밖의 것만 든 collection 은 숨긴다
    rows.push(colRow(c, depth));
    if (!store.get('fold:favcol:' + c.id, true)) return;
    for (const s of favColKids(c.id)) addCol(s, depth + 1);
    for (const k of itemsOf(c.id)) rows.push(itemRow(k, depth + 1));
  };
  for (const c of favColKids(null)) addCol(c, 0);
  for (const k of itemsOf(null)) rows.push(itemRow(k, 0));
  box.replaceChildren(head, ...rows);
}
async function toggleFavDir(abs) {
  const had = favs.includes(abs);
  if (had) favs = favs.filter((f) => f !== abs);
  else { // 새 항목은 자기 무리의 끝에: 폴더는 폴더들 뒤(파일들 앞), 파일은 맨 끝
    const i = favIsFile(abs) ? favs.length : favs.findIndex(favIsFile);
    favs = [...favs]; favs.splice(i < 0 ? favs.length : i, 0, abs);
  }
  await saveFavs(); toast(had ? '즐겨찾기에서 제거됨' : '즐겨찾기에 추가됨');
}
// ───────── 최신 문서 (최근 수정한 마크다운 N개, 설정에서 개수 변경) ─────────
let recentList = [], recentSeq = 0, recentTimer = 0;
const recentN = () => Math.max(1, Math.min(50, Number(settings.recentDocs) || 5));
async function loadRecent() {
  if (!foldOpen('recent')) return drawRecent();   // 접혀 있으면 묻지 않는다 (펼칠 때 받는다)
  const seq = ++recentSeq;
  try { const r = await api('GET', 'recent-docs', { n: recentN() }); if (seq === recentSeq) recentList = r; } catch {}
  if (seq === recentSeq) drawRecent();
}
const loadRecentSoon = () => { clearTimeout(recentTimer); recentTimer = setTimeout(() => afterTyping(loadRecent), 400); };
function drawRecent() {
  const box = $('#recent'); if (!box) return;
  const head = panelHead('recent', 'rc-head', '🕘 최신 문서', [], () => { drawRecent(); if (foldOpen('recent')) loadRecent(); });
  if (!foldOpen('recent')) { box.classList.add('folded'); box.replaceChildren(head); return; }
  box.classList.remove('folded');
  if (!recentList.length) { box.replaceChildren(head, el('div', { className: 'fav-empty', textContent: '마크다운 문서가 없습니다' })); return; }
  box.replaceChildren(head, ...recentList.map((d) => {
    const segs = d.path.split('/'), name = segs.at(-1);
    const row = el('div', { className: 'fav rc' + (state.active === d.path ? ' cur' : ''), title: `${d.path}\n${new Date(d.mtime).toLocaleString()}` },
      el('span', { className: 'fn', textContent: name }), el('span', { className: 'fp rp', textContent: segs.length > 1 ? segs.slice(0, -1).join('/') + '/\u200e' : '' }),   // 폴더 경로: 넘치면 앞쪽을 … 로 잘라 끝부분이 보이게 (\u200e: rtl 표시에서 / 위치 유지)
      el('span', { className: 'rt', textContent: ago(d.mtime / 1000) }));
    row.onclick = () => openFile(d.path);
    row.oncontextmenu = (e) => { e.preventDefault(); revealInTree(d.path, false); };
    return dragOut(row, d.path);
  }));
}
$('#btn-fav').onclick = () => toggleFavDir(state.root);
const go = async (p) => { if (!await leaveOk('그래도 폴더를 바꿀까요?')) return; addRecent(p); try { sessionStorage.setItem('ss:navFrom', state.root); } catch {} location.href = '/?root=' + encodeURIComponent(p); };   // navFrom: 거기서 끝까지 뒤로 가면 여기로
async function pruneRecents() { // 삭제되었거나 이동된 폴더는 최근 목록에서 제거
  const alive = new Set();
  await Promise.all(recents().map(async (r) => { try { await api('GET', 'browse', { path: r }); alive.add(r); } catch {} }));
  store.set('recent', recents().filter((r) => alive.has(r)));
}
// 붙여넣은 경로 정리: file:///a%20b/c.md → /a b/c.md, 앞뒤 따옴표·공백 제거
function cleanPath(v) {
  v = String(v || '').trim().replace(/^(['"`])(.*)\1$/, '$2');
  if (/^file:\/\//i.test(v)) { v = v.replace(/^file:\/\/(localhost)?/i, ''); try { v = decodeURIComponent(v); } catch {} }
  return v;
}
// 빠른 열기(Shift 두 번)에 절대경로/file:// 를 붙여넣었는지 — 그러면 경로 열기(⌘O)로 넘긴다
const looksAbsPath = (v) => /^\s*['"`]?(file:\/\/|~\/|\/(Users|private|tmp|var|Volumes|home|opt|etc|Applications|Library|root|mnt|srv)\/)/i.test(v);
// 붙여넣은 경로가 폴더면 이미지 갤러리로 연다 (열었으면 true)
async function tryGallery(v) {
  v = cleanPath(v); if (!/^[/~]/.test(v)) return false;
  try { const r = await api('GET', 'browse', { path: v.replace(/(.)\/+$/, '$1'), dot: '1' }); closePicker(); openGallery(r.path); return true; } catch { return false; }
}
async function openPicker(mode = 'dir', initial, pasted) {
  keepFocus();
  if (mode === 'file' && pasted && initial != null && await tryGallery(initial)) return;
  closePalette(); if ($('#find') && !$('#find').hidden) closeFind();
  pk.mode = mode; $('#picker').hidden = false; const inp = $('#pk-input');
  inp.placeholder = mode === 'wiki' ? '위키로 지정할 폴더' : mode === 'file' ? '열 파일의 경로 (/path/to/file.md 또는 file:///…)' : '/path/to/folder';
  inp.value = initial != null ? cleanPath(initial) : (mode === 'file' && state.active && isExt(state.active) ? dirOf(absOf(state.active)) : state.root) + '/'; inp.focus(); await pruneRecents(); await pkLoad();
}
// 기본 폴더 빠른 이동 (홈 · 데스크탑 · 다운로드 · 문서): 누르면 입력창이 그 폴더로 → Enter / '▶ 이 폴더 열기' 로 열고, ⌘O 에서는 그 안의 파일을 고른다
const PLACE_LBL = { home: '🏠 홈', desktop: '🖥 데스크탑', downloads: '⬇ 다운로드', documents: '📄 문서' };
function drawPlaces() {
  const cur = $('#pk-input').value.replace(/\/+$/, '');
  $('#pk-places').replaceChildren(...(state.places || []).map((p) => {
    const b = el('button', { type: 'button', textContent: PLACE_LBL[p.key] || p.key, title: p.path, className: cur === p.path ? 'on' : '' });
    b.onmousedown = (e) => e.preventDefault();   // 입력창 포커스 유지
    b.onclick = () => { const inp = $('#pk-input'); inp.value = p.path + '/'; inp.focus(); pkLoad(); };
    return b;
  }));
}
const closePicker = () => { $('#picker').hidden = true; };
// 워크스페이스 밖의 파일을 탭으로 연다 (워크스페이스는 그대로). 워크스페이스 안의 파일이면 일반 탭으로 연다.
function openExternal(abs) {
  const inside = abs.startsWith(state.root + '/');
  openFile(inside ? abs.slice(state.root.length + 1) : '@ext' + abs);
}
// macOS 앱: Finder 에서 연 파일들. html 은 편집기로 연다 (기본 동작은 '기본 앱으로 열기' 라서 다시 여기로 돌아올 수 있다)
window.onNativeOpenFiles = async (paths) => {
  for (const abs of paths) await openFile(abs.startsWith(state.root + '/') ? abs.slice(state.root.length + 1) : '@ext' + abs, isHtml(abs) ? 'edit' : undefined);
};
async function pkLoad(pasted) {
  const inp = $('#pk-input'), raw = inp.value, cleaned = cleanPath(raw);
  if (pasted && pk.mode === 'file' && await tryGallery(cleaned)) return;   // 폴더 경로를 붙여넣음 → 이미지 갤러리
  if (cleaned !== raw) inp.value = cleaned;   // file:// URL·따옴표 붙은 경로를 붙여넣으면 경로로 바꿔 보여 준다
  let v = cleaned;
  if (v && !/^[/~]/.test(v)) v = state.root + '/' + v;   // 상대 경로 (.claude/skills/x/SKILL.md) 는 워크스페이스 기준
  const slash = v.lastIndexOf('/'); const dir = v.slice(0, slash + 1) || '/'; const part = v.slice(slash + 1).toLowerCase();
  let items = [];
  try {
    const file = pk.mode === 'file';
    const dot = part.startsWith('.') ? { dot: '1' } : {};   // '.claude' 같은 숨김 폴더/파일은 점으로 시작해 칠 때 보인다
    const r = await api('GET', 'browse', file ? { path: dir, files: '1', ...dot } : { path: dir, ...dot });
    pk.dir = r.path;
    const base = r.path.replace(/\/$/, '');
    if (file) {
      const hit = (r.files || []).filter((f) => f.toLowerCase().startsWith(part)).sort((a, b) => (b.toLowerCase() === part) - (a.toLowerCase() === part));   // 경로를 통째로 붙여넣으면 그 파일이 맨 앞
      for (const f of hit) items.push({ label: '📄 ' + f, act: () => { closePicker(); openExternal(base + '/' + f); } });
      const nImg = (r.files || []).filter((f) => IMG_EXT.has(extOf(f))).length;   // 이미지가 있는 폴더: 갤러리 항목 (경로가 / 로 끝나면 맨 위)
      if (nImg) items[part ? 'push' : 'unshift']({ label: `🖼 이 폴더 이미지 보기 (${nImg}장)  ${state.platform === 'darwin' ? '⌘↵' : 'Ctrl+↵'}`, act: () => { closePicker(); openGallery(r.path); } });
    } else if (pk.mode === 'dir') items.push({ label: '▶ 이 폴더 열기: ' + r.path, openPath: r.path, act: () => go(r.path) });
    else if (!part) items.push({ label: (insideRoot(r.path) ? '📚 이 폴더를 위키로 지정: ' : '📚 위키로 지정하고 작업 폴더로 열기: ') + r.path, act: () => designateWiki(r.path) });
    if (r.parent) items.push({ label: '..', act: () => { $('#pk-input').value = r.parent.replace(/\/?$/, '/'); pkLoad(); } });
    for (const d of r.dirs) if (d.toLowerCase().startsWith(part))
      items.push({ label: '📁 ' + d, act: () => { $('#pk-input').value = base + '/' + d + '/'; pkLoad(); } });
    if (pk.mode === 'wiki' && part) { // 없는 이름을 치면 새 폴더로 (작업 폴더 안에서만)
      const name = v.slice(slash + 1);
      items.sort((a, b) => (a.label === '..') - (b.label === '..'));
      if (insideRoot(r.path) && !r.dirs.some((d) => d.toLowerCase() === part)) items.push({ label: '＋ 새 폴더를 만들고 위키로 지정: ' + name, act: () => designateWiki(base + '/' + name, true) });
    }
  } catch { items.push({ label: '(존재하지 않는 경로)', act: () => {} }); }
  if (!part && pk.mode === 'dir') {
    const favItems = favs.filter((f) => !f.startsWith('f:')).map((f) => ({ label: '★ ' + f, act: () => go(f), remove: f }));
    items = [items[0], ...favItems, ...items.slice(1)];
    for (const r of recents()) if (r !== state.root && !favs.includes(r)) items.push({ label: '🕘 ' + r, act: () => go(r) });
  }
  pk.items = items; pk.sel = Math.min(pk.sel, items.length - 1); pk.sel = 0; drawPicker(); drawPlaces();
}
function drawPicker() {
  $('#pk-list').replaceChildren(...pk.items.map((it, i) => {
    const li = el('li', { className: i === pk.sel ? 'sel' : '' }); li.onclick = it.act;
    if (it.openPath) { // 경로의 각 폴더 이름을 눌러 바로 그 폴더로 열기 (예: /Users/me/projects/x 에서 'projects' 클릭)
      li.append('▶ 이 폴더 열기: ');
      let acc = '';
      const root = el('span', { className: 'pseg', textContent: '/', title: '/ 열기' }); root.onclick = (e) => { e.stopPropagation(); go('/'); };
      li.append(root);
      it.openPath.split('/').filter(Boolean).forEach((seg, k, arr) => {
        acc += '/' + seg; const target = acc;
        const s = el('span', { className: 'pseg', textContent: seg, title: target + ' 열기' });
        s.onclick = (e) => { e.stopPropagation(); go(target); };
        li.append(s); if (k < arr.length - 1) li.append('/');
      });
    } else li.textContent = it.label;
    if (it.remove) { // 즐겨찾기 항목 제거 버튼
      const x = el('span', { textContent: '✕', title: '즐겨찾기에서 제거', style: 'float:right;opacity:.6' });
      x.onclick = async (e) => { e.stopPropagation(); favs = favs.filter((f) => f !== it.remove); await saveFavs(); pkLoad(); };
      li.append(x);
    }
    return li;
  }));
  $('#pk-list .sel')?.scrollIntoView({ block: 'nearest' });
}
$('#pk-input').oninput = (e) => pkLoad(e.inputType === 'insertFromPaste');
$('#pk-input').onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;   // 한글 조합을 끝내는 Enter/화살표는 건너뛴다
  if (e.key === 'Escape') { closePicker(); backFocus(); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); pk.sel = Math.min(pk.sel + 1, pk.items.length - 1); drawPicker(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); pk.sel = Math.max(pk.sel - 1, 0); drawPicker(); }
  else if (e.key === 'Enter') { e.preventDefault(); (e.metaKey || e.ctrlKey ? () => (pk.mode === 'dir' ? go(pk.dir) : (closePicker(), openGallery(pk.dir))) : pk.items[pk.sel]?.act)?.(); }   // 파일 열기에서 ⌘↵: 지금 폴더를 이미지 갤러리로
};
document.addEventListener('mousedown', (e) => { if (!$('#picker').hidden && !e.target.closest('#picker')) closePicker(); });
$('#root-name').onclick = () => openPicker('dir'); $('#root-name').style.cursor = 'pointer';

// Shift 두 번 → 파일 찾기 (IntelliJ 의 Search Everywhere 처럼)
(() => {
  let last = 0, clean = true; // clean: Shift 누른 동안 다른 키/마우스 입력이 없었는지
  document.addEventListener('keydown', (e) => { if (e.key !== 'Shift') { last = 0; clean = false; } else if (!e.repeat) clean = true; });
  document.addEventListener('mousedown', () => { clean = false; last = 0; });
  document.addEventListener('keyup', (e) => {
    if (e.key !== 'Shift' || !clean) return;
    const now = Date.now();
    if (now - last < 450) { last = 0; if ($('#palette').hidden) openPalette(); else { closePalette(); backFocus(); } } else last = now;
  });
})();

// ───────── 본문 글자 크기: ⌘/Ctrl + / - / 0 (UI 는 고정, 편집기·마크다운·CSV·트리뷰 글자만 변경) ─────────
let contentScale = Math.min(3, Math.max(0.6, Number(store.get('contentScale', 1)) || 1));
const applyScale = () => { document.documentElement.style.setProperty('--cz', contentScale); edTa()?.view?.requestMeasure(); };   // 편집기는 줄 높이를 다시 잰다
let zoomFlash;
function drawZoom(flash) { // 상태바에 배율 표시: 100% 가 아니면 계속, 100% 일 땐 조절 직후에만 잠깐
  const z = $('#st-zoom'), pct = Math.round(contentScale * 100);
  z.textContent = `🔍 ${pct}%`;
  z.classList.toggle('flash', !!flash);
  clearTimeout(zoomFlash);
  z.hidden = pct === 100 && !flash;
  if (flash) zoomFlash = setTimeout(() => { z.classList.remove('flash'); z.hidden = Math.round(contentScale * 100) === 100; }, 1800);
}
$('#st-zoom').onclick = () => setScale(1);
function setScale(v) {
  contentScale = Math.min(3, Math.max(0.6, Math.round(v * 10) / 10));
  store.set('contentScale', contentScale); applyScale(); drawZoom(true);
}
applyScale(); drawZoom(false);
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
  if (cur()?.kind === 'image') { // 이미지 탭: ⌘/Ctrl +/-/0 은 이미지 확대/축소/맞춤 (텍스트 글자 크기는 바뀌지 않는다)
    const f = e.key === '+' || e.key === '=' ? 1.25 : e.key === '-' || e.key === '_' ? 0.8 : e.key === '0' ? 0 : null;
    if (f !== null) { e.preventDefault(); e.stopPropagation(); f ? imgv.cur?.zoomBy(f) : imgv.cur?.cmd('fit'); }
    return;
  }
  if (e.key === '+' || e.key === '=') { e.preventDefault(); setScale(contentScale + 0.1); }
  else if (e.key === '-' || e.key === '_') { e.preventDefault(); setScale(contentScale - 0.1); }
  else if (e.key === '0') { e.preventDefault(); setScale(1); }
}, true);
// ⌘/Ctrl + 휠·트랙패드 두 손가락 스크롤(핀치도 브라우저가 ctrlKey 휠로 전달해 구분할 수 없다)로는 글자 크기를 바꾸지 않는다 —
// 실수로 자꾸 커지고 작아져서. 브라우저 페이지 확대도 막고, 글자 크기는 ⌘/Ctrl +/−/0 키로만
document.addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey) || cur()?.kind === 'image') return;   // 이미지 탭에서는 뷰어가 확대/축소를 처리
  e.preventDefault();
}, { passive: false });

// ───────── 사이드바 리사이즈 ─────────
(() => {
  const side = $('#sidebar'); side.style.width = store.get('sideW', 280) + 'px';
  if (store.get('noSide', false)) document.body.classList.add('no-side');
  // 끄는 동안에는 아무것도 다시 배치하지 않고 안내선만 움직인다 (transform → 배치·다시 그리기 없음). 놓을 때 한 번만 너비를 바꾼다.
  // 실시간으로 너비를 바꾸면 사이드바(트리)와 오른쪽(입력창·색칠·줄번호·미리보기)을 매 프레임 다시 배치·그려서, 큰 작업 폴더·문서에서 버벅였다
  $('#resizer').onmousedown = (e) => {
    e.preventDefault();
    const L = side.getBoundingClientRect().left, x0 = side.getBoundingClientRect().right, width = (x) => Math.max(140, Math.min(x - L, innerWidth - 200 - L));
    const cover = el('div', { className: 'rs-cover' }), ghost = el('div', { className: 'rs-ghost' });
    ghost.style.left = x0 + 'px'; document.body.append(cover, ghost);
    let x = e.clientX;
    const move = (ev) => { x = ev.clientX; ghost.style.transform = `translateX(${L + width(x) - x0}px)`; };
    const up = () => {
      removeEventListener('mousemove', move); removeEventListener('mouseup', up); cover.remove(); ghost.remove();
      side.style.width = width(x) + 'px'; store.set('sideW', side.offsetWidth);
    };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  };
})();

// ───────── 시작 ─────────
(async function init() {
  let info = await api('GET', 'info');
  if (!ROOT_Q) { // 폴더 지정 없이 열림(앱 아이콘 등): 마지막으로 열었던 폴더 복원
    const last = info.last || recents()[0];
    if (last && last !== info.root) return location.replace('/?root=' + encodeURIComponent(last));
  }
  state.root = info.root; state.version = info.version; state.platform = info.platform; state.memoDir = info.memoDir; state.home = info.home; state.places = info.places || [];
  api('PUT', 'last', {}, { root: info.root }).catch(() => {}); state.home = info.home;
  history.replaceState(null, '', '/?root=' + encodeURIComponent(info.root));
  $('#root-name').textContent = info.name; $('#root-name').title = info.root + '  (클릭 / ⌘⇧O: 폴더 열기)';
  addRecent(info.root); await loadFavs(); await loadSettings(); loadRecent(); loadWiki(); loadProjectPaths(); refreshGit(); if (state.filter) await fetchFilterDirs(); drawFilterBtn(); watchIndex();
  state.expanded = new Set(store.get(wsKey('expanded'), []));
  for (const s of store.get(wsKey('tabs'), [])) {
    if (isEnc(s.path)) continue;   // 암호화 문서는 다시 열 때 암호를 묻는다
    if (isGal(s.path)) { state.tabs.push({ path: s.path, kind: 'gallery', dir: s.path.slice(4) || '/', content: '', orig: '', mtime: 0, mode: 'view', preview: !!s.preview }); continue; }   // 이미지 갤러리
    if (kindOf(s.path) === 'image' || kindOf(s.path) === 'file') { state.tabs.push({ path: s.path, content: '', orig: '', mtime: 0, kind: kindOf(s.path), mode: 'view' }); continue; }   // 이미지·첨부(PDF·영상 …)는 뷰어가 직접 불러온다
    try {
      const f = await api('GET', 'file', { path: s.path }); const kind = kindOf(s.path);
      state.tabs.push({ path: s.path, content: f.content, orig: f.content, mtime: f.mtime, kind, mode: MODES[kind].some((m) => m[0] === s.mode) ? s.mode : DEFAULT_MODE[kind] });
    } catch (e) { if (e.status === 415) state.tabs.push({ path: s.path, content: '', orig: '', mtime: 0, kind: 'file', mode: 'view' }); }
  }
  const a = store.get(wsKey('active'), null);
  state.active = tabOf(a) ? a : state.tabs[0]?.path || null; state.selected = state.active || '';
  navLoad();   // 뒤로/앞으로 기록 (이 창의 세션)
  renderAll(); setView(state.view);
  connectEvents();   // 파일 변경 실시간 동기화
  let pendGal = null; try { pendGal = sessionStorage.getItem('ss:gallery'); sessionStorage.removeItem('ss:gallery'); } catch {}
  if (pendGal) { openGallery(pendGal); revealDirInTree(pendGal.replace(/\/+$/, '') || '/'); }   // 갤러리 하단 경로로 워크스페이스를 바꾼 경우: 갤러리를 이어서 열고 트리에 표시
  window.webkit?.messageHandlers?.pageReady?.postMessage(1);   // macOS 앱: 이제 Finder 에서 연 파일을 받을 수 있다
})();
