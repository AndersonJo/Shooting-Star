// 위키: 지정한 폴더(이름에 '위키'·'wiki' 가 든 검색 범위)를 페이지 구조로 보여 준다. 저장은 그냥 .md 파일과 폴더.
// 폴더 = 페이지(본문은 README.md, 없으면 index.md), 그 밖의 .md = 하위 문서가 없는 페이지. 화면의 이름은 파일명이 아니라 문서 제목.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const posix = path.posix;

const WIKI_NAME = /위키|wiki/i;
const MD = /\.(md|markdown|mdx)(\.enc)?$/i;
// 페이지는 아니지만 트리에 파일명 그대로 함께 보여 주는 문서 (열기만 한다: 하위 문서를 만들거나 링크를 고치지 않는다)
const ATTACH = /\.(pdf|png|jpe?g|gif|webp|avif|svg|bmp|tiff?|heic|heif|txt|csv|tsv|json|jsonl|ya?ml|toml|sql|log|docx?|xlsx?|pptx?|hwpx?|odt|ods|odp|rtf|pages|numbers|key)$/i;
const INDEX_NAMES = ['readme.md', 'index.md'];
const isIndex = (name) => INDEX_NAMES.includes(name.toLowerCase());
const fail = (status, message) => Object.assign(new Error(message), { status });
const join = (dir, name) => (dir ? dir + '/' + name : name);
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const stemOf = (name) => name.replace(MD, '');
const byName = (a, b) => a.localeCompare(b, 'ko', { numeric: true, sensitivity: 'base' });

// 워크스페이스 안의 위키 폴더들 (상대 경로, '' = 워크스페이스 자체). 서로 포함되면 바깥 것만
function wikiRoots(scopes, root) {
  const rels = new Set();
  for (const sc of scopes) if (WIKI_NAME.test(sc.name)) for (const d of sc.dirs) {
    if (d === root) rels.add('');
    else if (d.startsWith(root + '/')) rels.add(d.slice(root.length + 1));
  }
  const all = [...rels].sort();
  return all.filter((r) => !all.some((o) => o !== r && (o === '' || r.startsWith(o + '/'))));
}

// 제목: 앞머리(frontmatter)의 title > 첫 # 제목(1단계) > null
const titles = new Map();   // 절대 경로 → { m, t }
async function titleOf(abs, parseHeadings) {
  if (/\.enc$/i.test(abs)) return null;
  try {
    const st = await fsp.stat(abs), hit = titles.get(abs);
    if (hit && hit.m === st.mtimeMs) return hit.t;
    let t = null;
    if (st.size <= 1024 * 1024) {
      const text = await fsp.readFile(abs, 'utf8');
      const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text), m = fm && /^title:[ \t]*(.+?)[ \t]*$/m.exec(fm[1]);
      t = (m && m[1].replace(/^(["'])(.*)\1$/, '$2')) || parseHeadings(text).find((h) => h[1] === 1)?.[2] || null;
    }
    titles.set(abs, { m: st.mtimeMs, t });
    return t;
  } catch { return null; }
}

// 위키 폴더 하나 → 페이지 트리. md 도 ATTACH 문서도 없는 폴더와 숨은 파일·폴더는 뺀다
async function buildTree(root, top, walkAll, parseHeadings) {
  const files = (await walkAll(root, top)).files.filter((f) => (MD.test(f) || ATTACH.test(f)) && !f.slice(top.length).split('/').some((s) => s.startsWith('.')));
  const dirs = new Map();   // 폴더 → { files: [], subs: Set }
  const dirAt = (d) => dirs.get(d) || dirs.set(d, { files: [], subs: new Set() }).get(d);
  dirAt(top);
  for (const f of files) {
    dirAt(dirOf(f)).files.push(f);
    for (let d = dirOf(f); d !== top && d; d = dirOf(d)) dirAt(dirOf(d)).subs.add(d);
  }
  const title = async (f) => (f ? await titleOf(path.join(root, f), parseHeadings) : null);
  async function page(dir) {
    const { files: here, subs } = dirAt(dir);
    const index = INDEX_NAMES.map((n) => here.find((f) => baseOf(f).toLowerCase() === n)).find(Boolean) || null;
    const kids = [
      ...[...subs].map((d) => ({ name: baseOf(d), make: () => page(d) })),
      ...here.filter((f) => f !== index).map((f) => ({ name: baseOf(f), make: async () => (!MD.test(f)
        ? { key: f, dir: false, file: f, name: baseOf(f), title: baseOf(f), attach: true, children: [] }
        : { key: f, dir: false, file: f, name: baseOf(f), title: (await title(f)) || stemOf(baseOf(f)), children: [] }) })),
    ].sort((a, b) => byName(a.name, b.name));
    const name = dir ? baseOf(dir) : path.basename(root);
    return { key: dir, dir: true, file: index, name, title: (await title(index)) || name, children: await Promise.all(kids.map((k) => k.make())) };
  }
  return page(top);
}

async function tree({ root, scopes, walkAll, parseHeadings }) {
  const out = [];
  for (const r of wikiRoots(scopes, root)) {
    if (!fs.existsSync(path.join(root, r))) continue;
    out.push(await buildTree(root, r, walkAll, parseHeadings));
  }
  return { roots: out };
}

// 제목 → 파일 이름 (한글은 그대로, 경로·링크에 걸리는 글자만 바꾼다)
function slugOf(title) {
  let s = title.normalize('NFC').replace(/[\\/:*?"<>|#%()[\]\x00-\x1f]+/g, ' ').trim().replace(/\s+/g, '-').replace(/^[.-]+|[.-]+$/g, '');
  while (Buffer.byteLength(s) > 200) s = s.slice(0, -1);
  return s || '새-문서';
}
// 같은 폴더에 겹치지 않는 이름 (X.md 와 X/ 둘 다 비어 있어야 한다)
function freeName(absDir, slug) {
  for (let i = 1; ; i++) {
    const s = i === 1 ? slug : `${slug}-${i}`;
    if (!isIndex(s + '.md') && !fs.existsSync(path.join(absDir, s + '.md')) && !fs.existsSync(path.join(absDir, s))) return s;
  }
}

// ───────── 링크 고치기 ─────────
// 마크다운의 상대 링크를 map(경로, 덧붙은 #·?) 으로 바꾼다. 코드 블록·인라인 코드 안은 그대로 둔다
function rewriteLinks(text, map) {
  const href = (raw) => {
    const angle = raw.startsWith('<') && raw.endsWith('>'), h = angle ? raw.slice(1, -1) : raw;
    if (!h || /^([a-z][a-z0-9+.-]*:|\/|#|\?)/i.test(h)) return raw;
    const cut = h.search(/[#?]/), file = cut < 0 ? h : h.slice(0, cut), tail = cut < 0 ? '' : h.slice(cut);
    let plain = file; try { plain = decodeURIComponent(file); } catch {}
    let next = map(plain);
    if (next == null) return raw;
    if (plain !== file) next = encodeURI(next);
    return angle || /\s/.test(next) ? `<${next}${tail}>` : next + tail;
  };
  let fence = null;
  return text.split('\n').map((line) => {
    const f = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) { if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null; return line; }
    if (f) { fence = f[1]; return line; }
    return line.split(/(`+[^`]*`+)/).map((part, i) => (i % 2 ? part : part
      .replace(/(\]\(\s*)(<[^>]*>|(?:[^()\s]|\([^()\s]*\))+)/g, (m, a, h) => a + href(h))
      .replace(/^( {0,3}\[[^\]^]+\]:[ \t]+)(<[^>]*>|\S+)/, (m, a, h) => a + href(h))
      .replace(/(\s(?:src|href)=")([^"]*)(?=")/g, (m, a, h) => a + href(h)))).join('');
  }).join('\n');
}

// 하위 문서가 없던 페이지 X.md → X/README.md. 옮긴 문서 안의 상대 링크와, 같은 위키에서 이 문서를 가리키던 링크를 고친다
async function toFolder(root, rel, top, walkAll) {
  const oldDir = dirOf(rel), absOld = path.join(root, rel), stem = stemOf(baseOf(rel));
  let name = stem;
  if (INDEX_NAMES.some((n) => fs.existsSync(path.join(root, oldDir, stem, n)) || fs.existsSync(path.join(root, oldDir, stem, n.replace('readme', 'README'))))) name = freeName(path.join(root, oldDir), stem);
  const newDir = join(oldDir, name), to = newDir + '/README.md';
  const text = await fsp.readFile(absOld, 'utf8');
  const moved = rewriteLinks(text, (h) => {
    const target = posix.join(oldDir || '.', h);
    if (target === rel) return 'README.md';
    const next = posix.relative(newDir, target) || '.';
    return h.endsWith('/') ? next + '/' : next;
  });
  await fsp.mkdir(path.join(root, newDir), { recursive: true });
  await fsp.writeFile(path.join(root, to), moved, { flag: 'wx' });
  await fsp.rm(absOld);
  const changed = [];
  for (const f of (await walkAll(root, top)).files) {
    if (f === to || !MD.test(f) || /\.enc$/i.test(f)) continue;
    const abs = path.join(root, f), body = await fsp.readFile(abs, 'utf8');
    const next = rewriteLinks(body, (h) => (posix.join(dirOf(f) || '.', h) === rel ? posix.relative(dirOf(f) || '.', to) : null));
    if (next !== body) { await fsp.writeFile(abs, next, 'utf8'); changed.push(f); }
  }
  return { from: rel, to, changed };
}

// 새 페이지. parent = 페이지 key (폴더 또는 .md), index = 본문 없는 폴더에 README.md 만들기,
// folder = 새 폴더 (parent 가 파일이면 그 옆에). 빈 폴더는 트리에도 git 에도 남지 않으므로 README.md 를 같이 만든다
async function create({ root, scopes, walkAll, resolveSafe }, { parent, title, index, folder }) {
  if (typeof parent !== 'string') throw fail(400, 'bad parent');
  const abs = resolveSafe(root, parent), rel = path.relative(root, abs).split(path.sep).join('/');
  const top = wikiRoots(scopes, root).find((r) => r === '' || rel === r || rel.startsWith(r + '/'));
  if (top === undefined) throw fail(403, '위키 폴더 안이 아닙니다');
  const st = await fsp.stat(abs);
  if (index) {
    if (!st.isDirectory()) throw fail(400, 'not a folder');
    const to = join(rel, 'README.md');
    await fsp.writeFile(path.join(root, to), `# ${baseOf(rel) || path.basename(root)}\n\n`, { flag: 'wx' });
    return { path: to, moved: null };
  }
  const t = String(title || '').replace(/\s+/g, ' ').trim();
  if (!t) throw fail(400, '제목이 비어 있습니다');
  if (folder) {
    const inDir = st.isDirectory() ? rel : dirOf(rel), name = join(inDir, freeName(path.join(root, inDir), slugOf(t))), to = name + '/README.md';
    await fsp.mkdir(path.join(root, name));
    await fsp.writeFile(path.join(root, to), `# ${t}\n\n`, { flag: 'wx' });
    return { path: to, moved: null };
  }
  let dir = rel, moved = null;
  if (!st.isDirectory()) {
    if (isIndex(baseOf(rel))) dir = dirOf(rel);
    else {
      if (/\.enc$/i.test(rel)) throw fail(400, '암호화 문서에는 하위 문서를 만들 수 없습니다 (암호를 해제한 뒤에)');
      if (!MD.test(rel)) throw fail(400, 'not a page');
      moved = await toFolder(root, rel, top, walkAll); dir = dirOf(moved.to);
    }
  }
  const to = join(dir, freeName(path.join(root, dir), slugOf(t)) + '.md');
  await fsp.writeFile(path.join(root, to), `# ${t}\n\n`, { flag: 'wx' });
  return { path: to, moved };
}

module.exports = { tree, create, wikiRoots, rewriteLinks, slugOf };
