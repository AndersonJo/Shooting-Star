#!/bin/sh
# public/vendor/codemirror.js 를 다시 만든다 (CodeMirror 6 → 브라우저용 한 파일, 전역 CM). 앱은 의존성 없이 이 파일만 쓴다.
set -e
D=$(mktemp -d); trap 'rm -rf "$D"' EXIT
OUT="$(cd "$(dirname "$0")/.." && pwd)/public/vendor/codemirror.js"
cd "$D" && npm init -y >/dev/null && npm i --no-audit --no-fund @codemirror/state @codemirror/view @codemirror/commands esbuild >/dev/null
cat > entry.js <<'JS'
export { EditorState, EditorSelection, StateField, StateEffect, Compartment, RangeSetBuilder, Transaction, Annotation, Prec } from '@codemirror/state';
export { EditorView, ViewPlugin, Decoration, keymap, lineNumbers, highlightActiveLineGutter, drawSelection, placeholder } from '@codemirror/view';
export { history, historyKeymap, defaultKeymap, undo, redo, indentWithTab, selectAll } from '@codemirror/commands';
JS
V=$(node -e "const v=(p)=>require('./node_modules/'+p+'/package.json').version;console.log('@codemirror/state '+v('@codemirror/state')+', @codemirror/view '+v('@codemirror/view')+', @codemirror/commands '+v('@codemirror/commands'))")
npx esbuild entry.js --bundle --minify --format=iife --global-name=CM --legal-comments=none --outfile=cm.js
{ printf '/* CodeMirror 6 (MIT, (c) Marijn Haverbeke and others) — %s\n   한 파일로 묶은 것 (esbuild --bundle --minify --format=iife --global-name=CM). 다시 만들기: scripts/build-codemirror.sh */\n' "$V"; cat cm.js; } > "$OUT"
echo "$OUT ($V)"
