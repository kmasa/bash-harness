import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { appendFileSync, linkSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Job, Piece } from './bash.ts';
import { collapseCarriageReturns } from './oppi/extension/oppi.ts';

type Command = Exclude<Piece, string>;
const title = (p: Command) => (p.source ?? '').replace(/\n[\s\S]*/, ' ...').slice(0, 240);

export function newJobLines(job: Job, output: string) {
  const lines = collapseCarriageReturns(output).split('\n');
  if (!job.result || output.endsWith('\n')) lines.pop();
  const start = job.shownLines ?? 0;
  return lines.slice(start).map((line, i) => `${start + i + 1}:${line}`);
}

export function jobSummary(jobs: Map<string, Job>) {
  const rows = [];
  for (const [log, job] of jobs) {
    if (job.result && !job.notify) continue;
    const id = `[${basename(log)}]`;
    const output = readFileSync(log, 'utf8');
    const seconds = job.result ? Number(job.result.elapsed) : (Date.now() - job.start) / 1000;
    rows.push(`${id} ${job.result ? `$?=${job.result.exit} ` : ''}${Math.floor(seconds)}sec`);
    const fresh = newJobLines(job, output);
    for (const line of fresh) rows.push(line);
    job.shownLines = (job.shownLines ?? 0) + fresh.length;
    if (job.result) job.notify = false;
  }
  return rows.join('\n');
}

// Default macOS and Windows filesystems treat 00A and 00a as the same file.
const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ' + (process.platform === 'linux' ? 'abcdefghijklmnopqrstuvwxyz' : '');

export class Blocks {
  private ids = new Set<string>();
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
  async save(lines: string[]) {
    const id = this.nextId();
    this.ids.add(id);
    await writeFile(join(this.dir, id), lines.join('\n') + '\n', { mode: 0o700 });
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

  resolve(path: string) {
    const output = /^\[([0-9A-Za-z]{3,})\]$/.exec(path);
    if (output) return join(this.dir, 'output', output[1]);
    return this.ids.has(path) ? join(this.dir, path) : path;
  }
  close() { return rm(this.dir, { recursive: true, force: true }); }
}
