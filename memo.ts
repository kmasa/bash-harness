import { execFile } from 'node:child_process';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { diffArrays } from 'diff';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

const guide = 'Shared memo: $tmp/memo (editable by you and the user). Track pending work and decisions here. External edits appear on user input or tool completion.';
const lines = (text: string) => text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : [];

export class Memo {
  file: string;
  private previous = '';
  private snapshot = '';
  private boundary?: number;
  private position?: number;

  constructor(session: string, dir: string) {
    this.file = session.replace(/\.jsonl$/, '') + '.md';
    writeFileSync(this.file, '', { flag: 'a', mode: 0o600 });
    const link = join(dir, 'bh/memo');
    if (!existsSync(link)) symlinkSync(this.file, link);
  }

  refresh(boundary?: number) {
    this.boundary = boundary;
    this.position = undefined;
    this.previous = readFileSync(this.file, 'utf8');
    this.snapshot = [guide, ...lines(this.previous).map((line, i) => `${i + 1}:${line}`)].join('\n');
    return { customType: 'bh-memo', content: this.snapshot, display: true };
  }

  // Freeze the snapshot between purges so edits only append to the model context.
  project(messages: AgentMessage[], boundary?: number) {
    if (!this.snapshot || this.boundary !== boundary) this.refresh(boundary);
    const pinned = messages.filter(m => m.role !== 'custom' || m.customType !== 'bh-memo');
    this.position ??= pinned.length;
    pinned.splice(this.position, 0, { role: 'custom', customType: 'bh-memo', content: this.snapshot,
      display: false, timestamp: boundary ?? 0 });
    return pinned;
  }

  acceptBashChanges() {
    this.previous = readFileSync(this.file, 'utf8');
  }

  changes() {
    const text = readFileSync(this.file, 'utf8');
    if (text === this.previous) return '';
    const rows = [];
    let before = 1, after = 1;
    for (const part of diffArrays(lines(this.previous), lines(text))) {
      for (const line of part.value) {
        if (part.removed) rows.push(`-${before++}:${line}`);
        else if (part.added) rows.push(`+${after++}:${line}`);
        else { before++; after++; }
      }
    }
    this.previous = text;
    return rows.length ? `\n\n[memo]\n${rows.join('\n')}` : '';
  }

  async openPane(parent: string) {
    const run = promisify(execFile);
    const { stdout } = await run('herdr', ['pane', 'split', parent, '--direction', 'right', '--no-focus']);
    const pane = JSON.parse(stdout).result.pane.pane_id;
    const args = ['vim', '-c', 'set number norelativenumber autoread',
      '-c', 'call timer_start(500, {-> execute("checktime")}, {"repeat": -1})', '--', this.file];
    await run('herdr', ['pane', 'run', pane, args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(' ')]);
  }
}
