import { readFileSync } from 'node:fs';
import ts from 'typescript';

const [mode, pattern, depth] = process.argv.slice(2);
const input = JSON.parse(readFileSync(0, 'utf8'));
const search = mode === 'search';
const files = search ? Object.keys(input) : input;
let regex;
try {
  if (!search) regex = new RegExp(pattern, 'u');
} catch (err) {
  console.error(`bh sym: ${err.message}`);
  process.exit(2);
}

function bindings(name) {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap(e => ts.isBindingElement(e) ? bindings(e.name) : []);
}

function declarations(source) {
  const items = [];
  const line = pos => source.getLineAndCharacterOfPosition(pos).line + 1;
  function visit(node, parent) {
    let names, kind, span = node;
    if (ts.isVariableDeclaration(node)) {
      names = bindings(node.name);
      if (ts.isVariableStatement(node.parent.parent)) span = node.parent.parent;
      kind = node.initializer && ts.isFunctionLike(node.initializer) ? 'function' : 'variable';
    } else if (ts.isConstructorDeclaration(node)) {
      names = ['constructor'];
      kind = 'function';
    } else if (node.name) {
      if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) ||
          ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) kind = 'function';
      else if (ts.isClassDeclaration(node)) kind = 'class';
      else if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) kind = 'type';
      else if (ts.isPropertyDeclaration(node)) kind = node.initializer && ts.isFunctionLike(node.initializer) ? 'function' : 'variable';
      if (kind) names = [node.name.getText(source)];
    }
    if (names?.length) {
      const start = line(span.getStart(source)), end = line(span.end - 1);
      const name = names.join(', ');
      const label = `${name} (${start}-${end})`;
      const item = { node, names, kind, start, end, parent, label: parent ? `${parent.label} > ${label}` : label };
      items.push(item);
      if (kind === 'function' || kind === 'class') parent = item;
    }
    ts.forEachChild(node, child => visit(child, parent));
  }
  visit(source);
  return items;
}

// Use the checker for scope and destructuring without loading imports or libraries.
function resolver({ source, items }) {
  const options = { allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.Latest };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = () => source;
  const checker = ts.createProgram([source.fileName], options, host).getTypeChecker();
  const byNode = new Map(items.map(i => [i.node, i]));
  return item => {
    const found = new Set();
    function visit(node) {
      if (ts.isIdentifier(node)) {
        const symbol = ts.isShorthandPropertyAssignment(node.parent)
          ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        for (let decl of symbol?.declarations ?? []) {
          while (ts.isBindingElement(decl)) decl = decl.parent.parent;
          const dep = byNode.get(decl);
          if (dep && (dep.start < item.start || dep.end > item.end)) found.add(dep);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(item.node);
    return found;
  };
}

function expand(layer, limit, contexts = []) {
  const seen = new Set(layer);
  for (let d = 1; d <= limit && (layer.length || d === 1); d++) {
    const next = [];
    for (const item of layer) {
      if (!item.node) continue;
      const ctx = item.ctx;
      ctx.resolve ??= resolver(ctx);
      for (const dep of ctx.resolve(item)) {
        if (seen.has(dep)) continue;
        seen.add(dep);
        dep.depth = (item.depth ?? 0) + 1;
        if (!search || emit(dep, `d${dep.depth}`)) next.push(dep);
      }
    }
    if (d === 1) {
      for (const fn of contexts) {
        if (!seen.has(fn) && emit(fn, 'context')) next.push(fn);
        seen.add(fn);
      }
    }
    layer = next;
  }
  return [...seen];
}

let remaining = 10000, lastFile;
function emit(item, tag) {
  const { file, lines, printed } = item.ctx;
  let block = lastFile === file ? '' : `== ${file} (${lines.length}lines) ==\n`;
  block += `-- ${item.label} [${tag}] --\n`;
  let added = false;
  for (let n = item.start; n <= item.end; n++) {
    if (printed.has(n)) continue;
    added = true;
    block += `${n}:${lines[n - 1]}\n`;
    if (block.length > remaining) return false;
  }
  const bytes = Buffer.byteLength(block);
  if (!added || bytes > remaining) return false;
  remaining -= bytes;
  for (let n = item.start; n <= item.end; n++) printed.add(n);
  process.stdout.write(block);
  lastFile = file;
  return true;
}

const roots = [], contexts = new Set();
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/);
  if (!lines.at(-1)) lines.pop();
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const items = declarations(source);
  if (mode === 'ranges') {
    const ranges = items.filter(i => i.kind !== 'variable').map(i => {
      let name = i.names.join(', ');
      for (let p = i.parent; p; p = p.parent) name = `${p.names.join(', ')}.${name}`;
      return [i.start, i.end, name];
    });
    console.log(JSON.stringify([file, ranges]));
    continue;
  }
  const ctx = { file, lines, source, items, printed: new Set() };
  for (const item of items) item.ctx = ctx;
  if (search) {
    const matches = new Map(input[file]);
    const starts = source.getLineStarts();
    for (const item of items) {
      const name = item.node.name ?? item.node;
      const pos = name.getStart(source);
      const n = source.getLineAndCharacterOfPosition(pos).line + 1;
      if (!matches.has(n)) continue;
      // rg uses byte columns, TypeScript uses UTF-16 offsets.
      const start = Buffer.byteLength(text.slice(starts[n - 1], pos));
      const end = start + Buffer.byteLength(item.node.name ? name.getText(source) : 'constructor');
      if (matches.get(n).some(([a, b]) => a < end && b > start) && emit(item, 'def')) roots.push(item);
    }
    const functions = items.filter(i => i.kind === 'function').reverse();
    for (const n of matches.keys()) {
      const fn = functions.find(i => i.start <= n && n <= i.end);
      if (fn) contexts.add(fn);
    }
    if (remaining < 30) break;
    continue;
  }
  if (mode === 'index') {
    for (const item of items) {
      if (item.parent && item.kind === 'variable') continue;
      console.log(`${item.start} ${lines[item.start - 1].trim()}`);
    }
    continue;
  }

  let hits;
  if (mode.startsWith('grep')) {
    const functions = items.filter(i => i.kind === 'function').reverse();
    const matches = new Set();
    lines.forEach((text, index) => {
      if (!regex.test(text)) return;
      const n = index + 1;
      matches.add(functions.find(f => f.start <= n && n <= f.end) ?? { start: n, end: n, label: `line ${n}` });
    });
    hits = [...matches];
  } else {
    hits = items.filter(item => item.names.some(name => regex.test(name)));
  }
  if (!hits.length) continue;
  if (Number(depth)) hits = expand(hits, Number(depth));
  console.log(`== ${file} (${lines.length}lines) ==`);
  let printed = 0;
  for (const item of hits.sort((a, b) => a.start - b.start || b.end - a.end)) {
    console.log(`-- ${item.label}${item.depth ? ` [d${item.depth}]` : ""} --`);
    if (mode.endsWith('-list')) continue;
    if (item.kind === 'class') {
      for (const child of items.filter(i => i.parent === item)) console.log(`  ${child.label}`);
      continue;
    }
    for (let n = Math.max(printed + 1, item.start); n <= item.end; n++) console.log(`${n}:${lines[n - 1]}`);
    printed = Math.max(printed, item.end);
  }
}

if (search) expand(roots, Infinity, contexts);
