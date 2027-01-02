import { mkdtemp, rm } from 'node:fs/promises';
import { appendFileSync, linkSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Job, Piece } from './bash.ts';

type Command = Exclude<Piece, string>;
const title = (p: Command) => (p.source ?? '').replace(/\n[\s\S]*/, ' ...').slice(0, 240);

// Keep the last progress frame on each line without changing the saved log.
export function progressPreview(text: string): string {
  if (!text.includes('\r')) return text;
  return text.split('\n').map(line => {
    let end = line.length;
    while (end && line[end - 1] === '\r') end--;
    return line.slice(line.lastIndexOf('\r', end - 1) + 1, end);
  }).join('\n');
}

export function jobSummary(jobs: Map<string, Job>) {
  const rows = [];
  for (const [log, job] of jobs) {
    if (job.result && !job.notify) continue;
    const id = `[${basename(log)}]`;
    const seconds = job.result ? Number(job.result.elapsed) : (Date.now() - job.start) / 1000;
    rows.push(`${id} ${job.result ? `$?=${job.result.exit} ` : ''}${Math.floor(seconds)}sec`);
    if (job.result) {
      job.notify = false;
      try {
        const tail = progressPreview(readFileSync(log, 'utf8')).replace(/\n$/, '').split('\n').slice(-5).join('\n');
        if (tail) rows.push(tail.length > 2000 ? '…' + tail.slice(-2000) : tail);
      } catch { /* The job status is still useful if the log was removed. */ }
    }
  }
  return rows.join('\n');
}

// Default macOS and Windows filesystems treat 00A and 00a as the same file.
const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ' + (process.platform === 'linux' ? 'abcdefghijklmnopqrstuvwxyz' : '');

export class Blocks {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(join(dir, 'output'));
    mkdirSync(join(dir, 'bh', 'chat'), { recursive: true });
    appendFileSync(this.indexPath, '');
    linkSync(this.indexPath, join(dir, 'bh', 'index.jsonl'));
    mkdirSync(join(dir, 'scratch'));
  }
  static async create() { return new Blocks(await mkdtemp(join(tmpdir(), 'bash-blocks-'))); }
  private sequence = 0;
  nextId() {
    let n = ++this.sequence, id = '';
    while (n) { id = digits[n % digits.length] + id; n = Math.floor(n / digits.length); }
    id = id.padStart(3, '0');
    return id;
  }
  private get indexPath() { return join(this.dir, 'output', 'index.jsonl'); }

  record(pieces: Piece[]) {
    const rows = pieces.flatMap(p => typeof p === 'string' || p.deadline ? [] : [JSON.stringify({
      id: basename(p.log), cwd: p.cwd, source: title(p), exit: p.exit, elapsed: p.elapsed,
      lines: p.lines, size: p.size, timeout: p.timeout, limited: p.limited
    })]);
    if (rows.length) appendFileSync(this.indexPath, rows.join('\n') + '\n');
  }

  close() { return rm(this.dir, { recursive: true, force: true }); }
}
