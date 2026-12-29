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

function rewind(raw: string) {
  const lines: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const match = /^(\\*)#\^(\d*)$/.exec(line);
    if (!match) lines.push(line);
    else if (match[1]) lines.push(line.slice(1));
    else {
      const count = Number(match[2] || 1);
      if (!count || count > lines.length) throw new Error(`Cannot rewind ${count} lines from ${lines.length}`);
      lines.length -= count;
    }
  }
  return lines;
}

export function parse(raw: string) {
  const blocks: { mode: string; wait?: string; marker?: string; lines: string[]; seconds?: number }[] = [];
  let fence = '';
  for (const line of rewind(raw)) {
    const previous = blocks.at(-1);
    if (previous?.mode === 'bash' && line.startsWith('#!') && isIncompleteShell(previous.lines)) {
      previous.lines.push(line);
      continue;
    }
    const bash = !fence && /^#!bash(?: ([1-9]\d*)sec)?$/.exec(line);
    if (bash) {
      blocks.push({ mode: 'bash', marker: line, lines: [], seconds: Number(bash[1] ?? 3) });
      continue;
    }
    const wait = !fence && /^#!wait (\[[0-9A-Za-z]{3,}\])$/.exec(line);
    if (wait) {
      blocks.push({ mode: 'wait', lines: [], wait: wait[1] });
      continue;
    }
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!blocks.length && !line.trim()) continue;
    if (!blocks.length && !m && !line.startsWith('#!')) {
      blocks.push({ mode: 'bash', marker: '#!bash', lines: [], seconds: 3 });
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
