'use strict';
// 저장된 쿼리: <폴더>/<연결>/<이름>.sql (기본 폴더 ~/projects/anderson/queries — git repo 안에 두고 commit/push 로 관리).
// 파일 맨 위 주석 줄이 메타다:
//   -- name: / conn: / desc: / tags:      ← 사람이 쓰는 것
//   -- @tables: / @uses: / @columns: / @warn:   ← ss 가 자동으로 채우고 갱신 (쓰는 테이블, 쓰는 컬럼, 결과 컬럼, 없어진 테이블)
// 실행 통계(횟수·마지막 실행·시간·행 수)는 자주 바뀌어 git 을 어지럽히므로 repo 밖 ~/.shooting-star/db/query-stats.json 에 둔다.
// UI(DB 패널), CLI(`ss db q …`), 에이전트(Claude/Devin: SessionStart 안내 + ss db q search)가 같이 쓴다.
const fs = require('fs');
const path = require('path');
const os = require('os');
const DB = require('./db');
const { normText, queryWords } = require('./public/match.js');

const HOME = os.homedir();
const DBDIR = path.join(HOME, '.shooting-star', 'db');
const SETTINGS = path.join(DBDIR, 'settings.json');
const STATS = path.join(DBDIR, 'query-stats.json');
const DEFAULT_DIR = path.join(HOME, 'projects', 'anderson', 'queries');
const err = DB.err;

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = f + '.tmp-' + process.pid; fs.writeFileSync(tmp, JSON.stringify(v, null, 1)); fs.renameSync(tmp, f); };
const tilde = (p) => (p.startsWith(HOME + '/') ? '~' + p.slice(HOME.length) : p);
const untilde = (p) => (p === '~' ? HOME : p.startsWith('~/') ? path.join(HOME, p.slice(2)) : p);

function dir() { const s = readJson(SETTINGS, {}); return s.queriesDir ? untilde(s.queriesDir) : DEFAULT_DIR; }
function setDir(p) {
  p = path.resolve(untilde(String(p || '').trim())); if (!p || p === '/') throw err('폴더를 지정하세요');
  const s = readJson(SETTINGS, {}); s.queriesDir = tilde(p); writeJson(SETTINGS, s); index.clear(); return p;
}

// ───────── 파일 형식 ─────────
const HUMAN = ['name', 'conn', 'desc', 'tags'], AUTO = ['tables', 'uses', 'columns', 'warn'];
const AUTO_NOTE = '-- (@ 줄은 shooting-star 가 자동으로 채웁니다: 쓰는 테이블·컬럼, 결과 컬럼, 없어진 테이블)';
const list = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
function parse(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n'), h = {}, a = {};
  let i = 0;
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (l === AUTO_NOTE) continue;
    const m = /^--\s*(@?)([a-z]+)\s*:\s?(.*)$/i.exec(l);
    if (!m) break;
    const k = m[2].toLowerCase();
    if (m[1] ? !AUTO.includes(k) : !HUMAN.includes(k)) break;   // 모르는 주석은 본문(SQL)의 일부
    (m[1] ? a : h)[k] = m[3].trim();
  }
  while (i < lines.length && !lines[i].trim()) i++;
  return { name: h.name || '', conn: h.conn || '', desc: h.desc || '', tags: list(h.tags), tables: list(a.tables), uses: list(a.uses), columns: list(a.columns), warn: a.warn || '', sql: lines.slice(i).join('\n').replace(/\s+$/, '') };
}
const one = (s) => String(s || '').replace(/\s*\n\s*/g, ' ').trim();
function format(q) {
  const L = [`-- name: ${one(q.name)}`, `-- conn: ${one(q.conn)}`, `-- desc: ${one(q.desc)}`, `-- tags: ${(q.tags || []).map(one).join(', ')}`, AUTO_NOTE];
  if (q.tables?.length) L.push(`-- @tables: ${q.tables.join(', ')}`);
  if (q.uses?.length) L.push(`-- @uses: ${q.uses.join(', ')}`);
  if (q.columns?.length) L.push(`-- @columns: ${q.columns.map(one).join(', ')}`);
  if (q.warn) L.push(`-- @warn: ${one(q.warn)}`);
  return L.join('\n') + '\n\n' + String(q.sql || '').trim() + '\n';
}
const safe = (s) => one(s).replace(/[/\\:*?"<>|#\x00-\x1f]/g, '').replace(/\s+/g, '-').replace(/^\.+/, '').slice(0, 80);
// 실행한 SQL 과 저장된 쿼리를 맞춰 보는 키: 주석·공백·끝의 ; 를 무시하고 대소문자 무시
const normSql = (s) => String(s || '').replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/[\s;]+$/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

// ───────── 폴더: <폴더>/<연결>/[하위/[하위]] ─────────
function folderPath(p) {   // 저장 폴더 밖·숨은 폴더로 나가는 경로는 거절. all() 이 읽는 깊이(3)까지만
  const parts = String(p || '').split('/');
  if (parts.length > 3 || parts.some((x) => !x || x.startsWith('.') || x.includes('\\'))) throw err('폴더 경로가 올바르지 않습니다 (연결 아래 두 단계까지)');
  return parts.join('/');
}
function folders() {
  const out = [], root = dir();
  const walk = (rel) => {
    let ents; try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of ents) if (e.isDirectory() && !e.name.startsWith('.')) { const r = rel ? rel + '/' + e.name : e.name; out.push(r); if (r.split('/').length < 3) walk(r); }
  };
  walk('');
  return out;
}
function moveStats(from, to) {   // 파일 또는 폴더가 옮겨지면 실행 통계도 따라간다
  const s = { ...stats() }; let n = 0;
  for (const k of Object.keys(s)) if (k === from || k.startsWith(from + '/')) { s[to + k.slice(from.length)] = s[k]; delete s[k]; n++; }
  if (n) try { writeJson(STATS, s); statsCache = null; } catch {}
}
function relocate(from, to) {
  const a = path.join(dir(), from), b = path.join(dir(), to);
  if (from === to) return { from, to };
  if (fs.existsSync(b) && from.toLowerCase() !== to.toLowerCase()) throw err(`이미 있습니다: ${to}`, 409);
  fs.mkdirSync(path.dirname(b), { recursive: true }); fs.renameSync(a, b); moveStats(from, to); index.clear();
  return { from, to };
}
function mkFolder({ parent, name }) {
  const n = safe(name); if (!n) throw err('이름을 적으세요');
  const p = folderPath(folderPath(parent) + '/' + n), full = path.join(dir(), p);
  if (fs.existsSync(full)) throw err(`이미 있습니다: ${p}`, 409);
  fs.mkdirSync(full, { recursive: true }); return { path: p };
}
function renameFolder({ path: p, name }) {
  p = folderPath(p); const n = safe(name);
  if (!p.includes('/')) throw err('연결 폴더의 이름은 바꿀 수 없습니다');
  if (!n) throw err('이름을 적으세요');
  return relocate(p, folderPath(p.slice(0, p.lastIndexOf('/') + 1) + n));
}
function removeFolder(p) {
  p = folderPath(p);
  if (!p.includes('/')) throw err('연결 폴더는 삭제할 수 없습니다');
  const full = path.join(dir(), p);
  if (fs.readdirSync(full).some((x) => x !== '.DS_Store')) throw err('비어 있지 않은 폴더입니다 — 안의 쿼리를 먼저 옮기거나 삭제하세요', 409);
  fs.rmSync(full, { recursive: true }); return { path: p };
}
function move({ path: p, folder }) {
  const item = all().find((x) => x.path === p); if (!item) throw err('저장된 쿼리가 없습니다', 404);
  const to = folderPath(folder);
  if (to.split('/')[0] !== p.split('/')[0]) throw err('다른 연결의 폴더로는 옮길 수 없습니다');
  return relocate(p, to + '/' + path.basename(p));
}

// ───────── 목록 (파일 mtime 으로 캐시 — 바뀐 파일만 다시 읽는다) ─────────
const index = new Map();   // 절대 경로 → { mtimeMs, size, q }
function all() {
  const root = dir(), seen = new Set(), out = [];
  const walk = (d, depth) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.')) continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 3) walk(f, depth + 1); continue; }
      if (!e.name.endsWith('.sql')) continue;
      let st; try { st = fs.statSync(f); } catch { continue; }
      seen.add(f);
      let ent = index.get(f);
      if (!ent || ent.mtimeMs !== st.mtimeMs || ent.size !== st.size) {
        let q; try { q = parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
        q.path = path.relative(root, f); q.file = f;
        if (!q.name) q.name = e.name.replace(/\.sql$/, '');
        if (!q.conn && path.dirname(q.path) !== '.') q.conn = path.dirname(q.path).split(path.sep)[0];
        q.key = normSql(q.sql);
        ent = { mtimeMs: st.mtimeMs, size: st.size, q }; index.set(f, ent);
      }
      out.push(ent.q);
    }
  };
  walk(root, 0);
  for (const f of [...index.keys()]) if (!seen.has(f)) index.delete(f);
  return out;
}
let statsCache = null, statsMtime = 0;
function stats() {
  let m = 0; try { m = fs.statSync(STATS).mtimeMs; } catch {}
  if (!statsCache || m !== statsMtime) { statsCache = readJson(STATS, {}); statsMtime = m; }
  return statsCache;
}
function putStats(rel, patch) {
  const s = { ...stats() }; s[rel] = { ...(s[rel] || {}), ...patch };
  try { writeJson(STATS, s); statsCache = s; statsMtime = fs.statSync(STATS).mtimeMs; } catch {}
}
const withStats = (q) => ({ ...q, stats: stats()[q.path] || null });

function find(ref, conn) {   // 이름(대소문자 무시) · 폴더 기준 경로 · 파일 이름
  const L = all(), r = String(ref || '').trim(), lo = r.toLowerCase();
  const hit = (q) => !conn || q.conn.toLowerCase() === String(conn).toLowerCase();
  let m = L.filter((q) => q.path === r || q.path === r + '.sql').filter(hit);
  if (!m.length) m = L.filter((q) => q.name.toLowerCase() === lo && hit(q));
  if (!m.length) m = L.filter((q) => path.basename(q.path, '.sql').toLowerCase() === safe(r).toLowerCase() && hit(q));
  if (!m.length) throw err(`저장된 쿼리가 없습니다: ${r}  (ss db q search <단어> 로 찾기)`, 404);
  if (m.length > 1) throw err(`같은 이름이 여러 개입니다 — --conn 으로 고르세요: ${m.map((q) => `${q.conn}/${q.name}`).join(', ')}`, 409);
  return m[0];
}

// ───────── 자동 메타: 쓰는 테이블 · 컬럼 / 없어진 테이블 ─────────
// 주석·문자열을 지우고, FROM 이 들어가는 함수(extract/substring/trim …)를 빼고 FROM/JOIN 뒤의 이름을 모은다. WITH 의 CTE 이름은 뺀다.
const unq = (s) => s.replace(/^["`[]|["`\]]$/g, '');
const ID = '(?:"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*)';
const QN = `${ID}(?:\\s*\\.\\s*${ID}){0,2}`;
const STOP = /^(where|group|order|limit|having|union|intersect|except|join|left|right|inner|full|cross|outer|natural|on|using|window|qualify|offset|fetch|lateral|unnest|select|as|tablesample)$/i;
function stripSql(sql) {
  let s = String(sql).replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:[^']|'')*'/g, "''").replace(/\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/g, "''");
  for (let k = 0; k < 4; k++) s = s.replace(/\b(extract|substring|substr|trim|overlay|position)\s*\(([^()]*)\)/gi, ' 0 ');
  return s;
}
function tableRefs(sql) {
  const s = stripSql(sql), ctes = new Set(), refs = new Set();
  for (const m of s.matchAll(new RegExp(`(?:\\bwith\\s+(?:recursive\\s+)?|,\\s*)(${ID})\\s*(?:\\([^)]*\\)\\s*)?as\\s*(?:not\\s+)?(?:materialized\\s+)?\\(`, 'gi'))) ctes.add(unq(m[1]).toLowerCase());
  const add = (raw) => { const parts = raw.split(/\s*\.\s*/).map(unq); if (parts.length === 1 && ctes.has(parts[0].toLowerCase())) return; if (STOP.test(parts[parts.length - 1])) return; refs.add(parts.join('.')); };
  for (const m of s.matchAll(new RegExp(`\\b(?:join|into|update)\\s+(${QN})(?!\\s*\\()`, 'gi'))) add(m[1]);
  for (const m of s.matchAll(/\bfrom\s+([^;]*?)(?=\b(?:where|group|order|limit|having|union|intersect|except|join|left|right|inner|full|cross|natural|window|qualify|offset|fetch)\b|[()]|;|$)/gi)) {
    for (const item of m[1].split(',')) { const t = new RegExp(`^\\s*(${QN})(?!\\s*\\()`).exec(item); if (t) add(t[1]); }
  }
  return [...refs];
}
const words = (sql) => new Set((stripSql(sql).match(/"[^"]+"|[A-Za-z_][\w$]*/g) || []).map((w) => unq(w).toLowerCase()));

async function analyze(q, { columns } = {}) {   // → { tables, uses, warn } (+ columns 가 주어지면 그대로)
  const out = { tables: q.tables || [], uses: q.uses || [], warn: '', ...(columns ? { columns } : {}) };
  let c; try { c = DB.findConn(q.conn); } catch { out.warn = `연결 없음: ${q.conn}`; return out; }
  const refs = tableRefs(q.sql);
  let names = []; try { names = (await DB.names(c.id)).items; } catch { return { ...out, tables: refs }; }   // 목록을 못 가져오면(로그인 필요 등) 적힌 이름만
  const byFull = new Map(), byName = new Map();
  for (const n of names) { byFull.set(`${n.schema}.${n.name}`.toLowerCase(), n); const k = n.name.toLowerCase(); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(n); }
  const tables = [], missing = [], hit = [];
  for (const r of refs) {
    const parts = r.split('.'), lo = r.toLowerCase();
    let n = byFull.get(lo);
    if (!n && parts.length >= 2) n = names.find((x) => x.name.toLowerCase() === parts[parts.length - 1].toLowerCase() && String(x.schema).toLowerCase().endsWith(parts.slice(0, -1).join('.').toLowerCase()));
    if (!n && parts.length === 1) { const cs = byName.get(lo) || []; n = cs.find((x) => /^(public|main|dbo)$/i.test(String(x.schema).split('.').pop())) || cs[0]; }
    if (n) { tables.push(`${n.schema}.${n.name}`); hit.push(n); } else { tables.push(r); missing.push(r); }
  }
  const w = words(q.sql), uses = [];
  for (const n of hit.slice(0, 12)) {
    let cols = []; try { cols = (await DB.children(c.id, { schema: n.schema, table: n.name })).items; } catch { continue; }
    for (const col of cols) if (w.has(String(col.name).toLowerCase())) uses.push(`${n.name}.${col.name}`);
  }
  return { ...out, tables: [...new Set(tables)], uses: [...new Set(uses)].slice(0, 60), warn: missing.length && names.length ? `목록에 없는 테이블: ${missing.join(', ')}` : '' };
}
function writeQ(q) {   // 내용이 바뀔 때만 쓴다 (git 에 쓸데없는 변경이 생기지 않게)
  const text = format(q); let old = null; try { old = fs.readFileSync(q.file, 'utf8'); } catch {}
  if (old === text) return false;
  fs.mkdirSync(path.dirname(q.file), { recursive: true }); fs.writeFileSync(q.file, text); return true;
}

// 저장(새로·덮어쓰기·이름 바꾸기). from: 원래 파일(폴더 기준 경로) — 있으면 그 파일을 고친다
async function save({ name, conn, desc = '', tags = [], sql, columns, from, folder, force = false }) {
  name = one(name); if (!name) throw err('이름을 적으세요');
  sql = String(sql || '').trim().replace(/;\s*$/, ''); if (!sql) throw err('SQL 이 비어 있습니다');
  const c = DB.findConn(conn); conn = c.name;
  const root = dir(), top = safe(conn) || '_', base = (safe(name) || 'query') + '.sql';
  let old = from ? all().find((x) => x.path === from) : null;
  const named = all().find((x) => x.path !== (old && old.path) && x.name.toLowerCase() === name.toLowerCase() && x.conn.toLowerCase() === conn.toLowerCase());
  if (!old && named && force) old = named;   // 덮어쓰기: 하위 폴더에 있는 같은 이름은 그 자리에서
  // 폴더를 안 주면 원래 있던 폴더를 유지한다
  let into = folder ? folderPath(folder) : old && old.path.includes('/') ? path.dirname(old.path) : top;
  if (into.split('/')[0] !== top) into = top;
  const rel = into + '/' + base, file = path.join(root, rel);
  const clash = named && named !== old ? named : all().find((x) => x.path !== (old && old.path) && x.path === rel);
  if (clash && !force) throw err(`같은 이름의 저장된 쿼리가 있습니다: ${clash.conn}/${clash.name}`, 409, 'EXISTS');
  const sameSql = old && normSql(old.sql) === normSql(sql);
  const q = { name, conn, desc: one(desc), tags: (Array.isArray(tags) ? tags : list(tags)).map(one).filter(Boolean), sql, file, path: rel, tables: [], uses: [], columns: columns?.length ? columns : sameSql ? old.columns : [] };
  Object.assign(q, await analyze(q, { columns: q.columns }));
  writeQ(q);
  if (old && old.file !== file) { try { fs.unlinkSync(old.file); } catch {} const s = { ...stats() }; if (s[old.path]) { s[rel] = s[old.path]; delete s[old.path]; try { writeJson(STATS, s); statsCache = null; } catch {} } }
  return withStats(all().find((x) => x.path === rel) || q);
}
function remove(ref, conn) { const q = find(ref, conn); fs.unlinkSync(q.file); index.delete(q.file); return q; }
async function check({ conn } = {}) {   // 모든(또는 한 연결의) 저장된 쿼리의 자동 메타를 다시 계산 → 바뀐 파일 수
  let n = 0;
  for (const q of all()) { if (conn && q.conn.toLowerCase() !== String(conn).toLowerCase()) continue; if (writeQ({ ...q, ...(await analyze(q)) })) n++; }
  return n;
}

// 쿼리가 실행될 때마다(UI·ss db query·에이전트) db.js 가 부른다: 저장된 쿼리와 같은 SQL 이면 통계를 쌓고, 결과 컬럼이 바뀌었으면 파일의 @columns 를 고친다
let lastFail = 0;
function onRun(c, sql, info) {
  if (Date.now() - lastFail < 60000) return;
  let L; try { L = all(); } catch { lastFail = Date.now(); return; }
  if (!L.length) return;
  const key = normSql(sql), m = L.filter((q) => q.key === key && q.conn.toLowerCase() === c.name.toLowerCase());
  for (const q of m) {
    const s = stats()[q.path] || {};
    putStats(q.path, { runs: (s.runs || 0) + 1, last: Date.now(), ms: info.ms, ok: !!info.ok, rows: info.rows ?? null, more: !!info.more, err: info.ok ? undefined : info.err, src: info.src });
    if (info.ok && info.columns && info.columns.length && info.columns.join('\u0000') !== q.columns.join('\u0000')) { try { writeQ({ ...q, columns: info.columns }); } catch {} }
  }
}

// ───────── 검색: 단어마다 어딘가에 있어야 하고(AND), 이름 > 태그 > 설명 > 테이블·컬럼 > SQL 순으로 점수 ─────────
function search(text, { conn, limit = 30 } = {}) {
  const ws = queryWords(text || ''), S = stats();
  let L = all(); if (conn) L = L.filter((q) => q.conn.toLowerCase() === String(conn).toLowerCase());
  const scored = [];
  for (const q of L) {
    const F = [[q.name, 8], [q.tags.join(' '), 6], [q.desc, 5], [q.tables.join(' '), 4], [q.uses.join(' '), 3], [q.columns.join(' '), 3], [q.conn, 2], [q.path, 2], [q.sql, 1]].map(([t, w]) => [normText(t), w]);
    let sc = 0, ok = true;
    for (const w of ws) { let best = 0; for (const [t, wt] of F) if (wt > best && t.includes(w)) best = wt; if (!best) { ok = false; break; } sc += best; }
    if (!ok) continue;
    const st = S[q.path] || {};
    scored.push({ q, sc: sc + Math.log2(1 + (st.runs || 0)) * 0.5, last: st.last || 0 });
  }
  scored.sort((a, b) => b.sc - a.sc || b.last - a.last || a.q.name.localeCompare(b.q.name));
  return scored.slice(0, Math.max(1, Number(limit) || 30)).map((x) => withStats(x.q));
}

// 에이전트 SessionStart 안내 (run.js contextText 가 붙인다)
function contextLines() {
  let L; try { L = all(); } catch { return []; }
  const out = [`[shooting-star] 저장된 쿼리 ${L.length}개 (${tilde(dir())}). 분석 SQL 을 새로 짜기 전에 먼저 \`ss db q search <단어…>\` 로 찾아 쓰고(\`ss db q show <이름>\` 으로 SQL·쓰는 테이블·컬럼·결과 컬럼, \`ss db q run <이름>\` 으로 실행), 쓸 만한 새 쿼리는 사용자가 원하면 \`ss db q save <이름> --conn <연결> --desc "…" --tags "a, b" --sql "…"\` 로 저장한다.`];
  if (L.length && L.length <= 40) for (const q of L.sort((a, b) => a.conn.localeCompare(b.conn) || a.name.localeCompare(b.name))) out.push(`- ${q.name} [${q.conn}]${q.desc ? ' — ' + q.desc : ''}${q.tags.length ? ' #' + q.tags.join(' #') : ''}`);
  return out;
}

// ───────── CLI: ss db q … ─────────
const HELP = `ss db q — 저장된 쿼리 (폴더: ${tilde(dir())} · UI 의 DB 패널 '저장된 쿼리' 와 공유)

  ss db q search <단어…> [--conn 연결] [--limit 30] [--json]   이름·태그·설명·테이블·컬럼·SQL 에서 찾기 (단어는 모두 들어가야 함)
  ss db q list [--conn 연결] [--json]
  ss db q show <이름|경로> [--conn 연결] [--json]               SQL + 메타 + 실행 통계
  ss db q run <이름|경로> [--conn 연결] [--limit 1000] [--offset 0] [--json|--csv]
  ss db q save <이름> --conn <연결> [--desc "…"] [--tags "a, b"] (--sql "…" | --file f.sql | 표준입력) [--force]
  ss db q rm <이름|경로> [--conn 연결]
  ss db q check [--conn 연결]       자동 메타(쓰는 테이블·컬럼, 없어진 테이블) 다시 계산
  ss db q dir [폴더]                저장 폴더 보기/바꾸기

자동 메타: @tables(쓰는 테이블) · @uses(쓰는 컬럼) 는 저장·check 때, @columns(결과 컬럼) 는 실행할 때마다 갱신. 실행 통계는 ~/.shooting-star/db/query-stats.json
`;
const ago = (t) => { if (!t) return ''; const s = (Date.now() - t) / 1000; return s < 60 ? '방금' : s < 3600 ? `${Math.floor(s / 60)}분 전` : s < 86400 ? `${Math.floor(s / 3600)}시간 전` : `${Math.floor(s / 86400)}일 전`; };
const brief = (q) => {
  const st = q.stats || {};
  return [`${q.name}  [${q.conn}]${q.desc ? '  — ' + q.desc : ''}`,
    [q.tags.length && '#' + q.tags.join(' #'), q.tables.length && 'tables: ' + q.tables.join(', '), q.columns.length && 'columns: ' + q.columns.join(', ')].filter(Boolean).map((x) => '    ' + x).join('\n'),
    `    ${q.path}${st.runs ? ` · ${st.runs}회 실행, 마지막 ${ago(st.last)}${st.ok === false ? ' (실패)' : st.rows != null ? ` (${st.rows}${st.more ? '+' : ''}행)` : ''}` : ''}${q.warn ? '\n    ⚠ ' + q.warn : ''}`].filter(Boolean).join('\n');
};
const pub = (q) => { const { file, key, ...rest } = q; return { ...rest, file }; };
async function cli(argv) {
  const [sub, ...rest] = argv;
  const o = {}, pos = [];
  for (let i = 0; i < rest.length; i++) { const a = rest[i]; if (!a.startsWith('--')) { pos.push(a); continue; } let k = a.slice(2), v; const eq = k.indexOf('='); if (eq >= 0) { v = k.slice(eq + 1); k = k.slice(0, eq); } else if (rest[i + 1] !== undefined && !rest[i + 1].startsWith('--')) v = rest[++i]; else v = true; o[k] = v; }
  try {
    if (!sub || sub === 'help' || sub === '--help') { process.stdout.write(HELP); return 0; }
    if (sub === 'dir') { if (pos[0]) setDir(pos[0]); console.log(dir()); return 0; }
    if (sub === 'search' || sub === 'list') {
      const r = search(sub === 'list' ? '' : pos.join(' '), { conn: o.conn, limit: o.limit || (sub === 'list' ? 100000 : 30) });
      if (o.json) { console.log(JSON.stringify(r.map(pub), null, 1)); return 0; }
      if (!r.length) { console.log(sub === 'list' ? `저장된 쿼리가 없습니다 (${tilde(dir())})` : '찾은 쿼리가 없습니다 — 단어를 줄이거나 ss db q list'); return 0; }
      console.log(r.map(brief).join('\n\n')); return 0;
    }
    if (sub === 'show') {
      const q = withStats(find(pos.join(' '), o.conn));
      if (o.json) console.log(JSON.stringify(pub(q), null, 1)); else console.log(brief(q) + '\n    ' + q.file + '\n\n' + q.sql);
      return 0;
    }
    if (sub === 'run') {
      const q = find(pos.join(' '), o.conn);
      DB.printResult(await DB.query(q.conn, q.sql, { limit: o.limit, offset: o.offset, src: 'cli' }), o); return 0;
    }
    if (sub === 'save') {
      let sql = o.sql;
      if (!sql && o.file) sql = fs.readFileSync(untilde(o.file), 'utf8');
      if (!sql && !process.stdin.isTTY) sql = fs.readFileSync(0, 'utf8');
      if (!o.conn) throw err('--conn <연결> 이 필요합니다');
      const q = await save({ name: pos.join(' '), conn: o.conn, desc: o.desc === true ? '' : o.desc, tags: o.tags === true ? [] : o.tags, sql, force: !!o.force });
      console.log(`saved: ${q.file}\n` + brief(q)); return 0;
    }
    if (sub === 'rm') { const q = remove(pos.join(' '), o.conn); console.log(`removed: ${q.file}`); return 0; }
    if (sub === 'check') { const n = await check({ conn: o.conn }); console.log(`${n}개 파일의 자동 메타를 고쳤습니다`); return 0; }
    throw err(`알 수 없는 명령: ${sub}\n` + HELP);
  } catch (e) { console.error(e.message); return 2; }
}

module.exports = { dir, setDir, all: () => all().map(withStats), search, find, save, remove, check, onRun, contextLines, cli, parse, format, tableRefs, normSql, folders, mkFolder, renameFolder, removeFolder, move };
