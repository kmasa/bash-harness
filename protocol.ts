import { parse as parseShell, RedirOperator, walk } from 'sh-syntax/sync';

function isIncompleteShell(lines: string[]) {
  let open = false;
  try {
    walk(parseShell(lines.join('\n') + '\n'), node => {
      if (node.type === 'Redirect' && (node.op === RedirOperator.Hdoc || node.op === RedirOperator.DashHdoc)
          && !node.closePos.line) open = true;
    });
  } catch {
    // Never split an unfinished string or compound command into parallel jobs.
    return true;
  }
  return open;
}

export function parse(raw: string, split = false) {
  const blocks: { mode: string; pattern?: string; wait?: string; quiet?: boolean; marker?: string; lines: string[]; seconds?: number; image?: string; read?: { path: string; first: number; last: number } }[] = [];
  let fence = '';
  for (const line of raw.split(/\r?\n/)) {
    const previous = blocks.at(-1);
    if (previous?.mode === 'bash' && line.startsWith('#!') && isIncompleteShell(previous.lines)) {
      previous.lines.push(line);
      continue;
    }
    const bash = !fence && /^#!(bash|exec)(?: ([1-9]\d*)sec)?$/.exec(line);
    if (bash && (split || bash[1] === 'bash')) {
      blocks.push({ mode: 'bash', marker: line, quiet: bash[1] === 'exec', lines: [], seconds: Number(bash[2] ?? 60) });
      continue;
    }
    const listing = !fence && /^#!(jobs|history)(?: (.+))?$/.exec(line);
    if (listing && (listing[1] === 'history' || !listing[2])) {
      blocks.push({ mode: listing[1], marker: line, pattern: listing[2], lines: [] });
      continue;
    }
    const wait = !fence && /^#!wait (\[[0-9A-Za-z]{3,}\])$/.exec(line);
    if (wait) {
      blocks.push({ mode: 'wait', lines: [], wait: wait[1] });
      continue;
    }
    const image = !fence && /^#!image (.+)$/.exec(line);
    if (image) {
      blocks.push({ mode: 'image', lines: [], image: image[1] });
      continue;
    }
    const read = !fence && /^#!read (.+?)(?: ([1-9]\d*)(?:-([1-9]\d*))?)?$/.exec(line);
    if (read) {
      const first = Number(read[2] ?? 1);
      const last = read[2] ? Number(read[3] ?? first) : Infinity;
      blocks.push({ mode: 'read', lines: [], read: { path: read[1], first, last } });
      continue;
    }
    if (!fence && blocks.at(-1)?.mode === 'confirm' && line === '#!stop') {
      blocks.push({ mode: 'text', lines: [line] });
      continue;
    }
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!blocks.length && !line.trim()) continue;
    if (!blocks.length && !m && !line.startsWith('#!')) {
      blocks.push({ mode: 'bash', marker: '#!bash', quiet: false, lines: [], seconds: 60 });
    }
    if (!fence && !m && blocks.at(-1)?.mode !== 'bash' && /^.+#!bash$/.test(line)) {
      blocks.push({ mode: 'confirm', marker: line, lines: [] });
      continue;
    }
    if (blocks.at(-1)?.read || blocks.at(-1)?.image) {
      if (!m) continue;
      blocks.push({ mode: 'text', lines: [] });
    }
    if (!blocks.length) blocks.push({ mode: 'text', lines: [] });
    const current = blocks.at(-1)!;
    current.lines.push(line);
    if (current.mode === 'bash' || !m) continue;
    if (!fence && !(m[1][0] === '`' && m[2].includes('`'))) fence = m[1];
    else if (m[1].startsWith(fence) && !m[2].trim()) fence = '';
  }
  return blocks;
}
