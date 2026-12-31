import { parse as parseShell, walk, RedirOperator } from 'sh-syntax';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync, linkSync, mkdirSync, readFileSync, statSync, truncateSync, watch, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { constants, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { basename, join } from 'node:path';
import type { Blocks } from './history.ts';

export function gitPath(path: string) {
  return path.replace(/^([A-Za-z]):[\\/]/, (_, drive) => `/${drive.toLowerCase()}/`).replaceAll('\\', '/');
}

function gitBin() {
  const roots = [process.env.ProgramFiles, join(process.env.LOCALAPPDATA ?? '', 'Programs')];
  for (const root of roots) {
    if (!root) continue;
    const bin = join(root, 'Git', 'usr', 'bin');
    if (existsSync(join(bin, 'bash.exe'))) return bin;
  }
  throw new Error('Install Git for Windows to use bash-harness.');
}

export function shellCommand(paths: string[], env: string[], args: string[]): [string, string[]] {
  if (process.platform !== 'win32') return ['env', [...env, `PATH=${[...paths, process.env.PATH].join(':')}`, ...args]];
  return [join(gitBin(), 'bash.exe'), ['-c', 'export PATH="$1:/usr/bin:$PATH"; shift; exec env "$@"',
    'bh', paths.map(gitPath).join(':'), ...env, ...args]];
}

export const shellPath = process.platform === 'win32' ? gitPath : (path: string) => path;

const previewFunctions = readFileSync(new URL('./bin/preview.bash', import.meta.url), 'utf8');
type Boundary = { pid: number; previousStatus: number; cwd: string; start: number; log: string; size: number; lines: number };
export type Piece = string | { deadline?: number; cwd: string; source: string; pin: boolean; exit: number; elapsed: string; timeout?: number; size: number; lines: number; limited?: boolean; log: string };

export type Job = {
  pid?: number; done: Promise<Piece[]>; cancel?: () => void;
  command: Exclude<Piece, string>; start: number; result?: Exclude<Piece, string>; notify: boolean;
};
export type Jobs = Map<string, Job> & { onFinish?: (id: string, result: NonNullable<Job['result']>) => void };

export async function run(lines: string[], cwd: string, saved: Blocks, signal?: AbortSignal, seconds = 3, progress?: (pieces: Piece[]) => void, jobs?: Jobs, agentBin?: string, initialWords?: string, background = false, afk = false): Promise<Piece[]> {
  const dir = await mkdtemp(join(tmpdir(), 'bash-harness-'));
  const script = join(dir, 'block');
  const marker = randomUUID();
  let detached = false;
  try {
    const source = lines.join('\n') + '\n';
    const bytes = Buffer.from(source);
    let spans: { start: number; end: number; check?: boolean }[];
    try {
      const { stmts } = await parseShell(source);
      spans = stmts.map(stmt => {
        let end = stmt.end;
        // Pipeline and empty-heredoc statement ends can precede the delimiter.
        walk(stmt, n => {
          if (n.type === 'Redirect' && (n.op === RedirOperator.Hdoc || n.op === RedirOperator.DashHdoc)) {
            end = Math.max(end, bytes.indexOf(10, n.closePos.offset));
          }
        });
        const check = stmt.cmd?.type === 'CallExpr' && /^bh[ \t]+check[ \t]/.test(bytes.toString('utf8', stmt.start, end));
        return { start: stmt.start, end, check };
      });
      if (spans.some((s, i) => i && s.start < spans[i - 1].end)) throw Error('overlapping shell statements');
    } catch {
      // Bash remains the authority for syntax outside the parser's dialect.
      spans = [{ start: 0, end: bytes.length - 1 }];
    }
    // A same-line semicolon list reports its final status (e.g. false; pwd).
    spans = spans.reduce<typeof spans>((out, span) => {
      const prev = out.at(-1);
      if (prev && bytes[prev.end - 1] === 59 && !bytes.subarray(prev.end, span.start).includes(10)) {
        prev.end = span.end;
        prev.check = false;
      }
      else out.push(span);
      return out;
    }, []);
    const commands = spans.map(({ start, end }) => bytes.toString('utf8', start, end));
    // Only the first log is needed before Bash reports a statement boundary.
    const ids = [saved.nextId()];
    function appendSkipped(pieces: Piece[], count: number) {
      if (count >= commands.length) return;
      for (const source of commands.slice(count)) pieces.push(`[---] $ ${source}\n`);
      pieces.push('[---] aborted.\n');
    }
    const mark = `_bh_${marker.replaceAll('-', '')}`;
    // Reserve the original stdout/stdin for boundary notifications and acknowledgements.
    // Open the first log before parsing the user code so syntax diagnostics are captured.
    const windows = process.platform === 'win32';
    const limit = 1024 * 1024;
    // Windows may defer file change events until close. Bound the writer itself.
    const redirect = (id: string) => windows
      ? `> >(exec /usr/bin/stdbuf -o0 /usr/bin/head -c ${limit + 1} >"$bh/../output/${id}") 2>&1; _bh_sink=$!`
      : `>"$bh/../output/${id}" 2>&1`;
    let instrumented = `exec 8>&1 9<&0 </dev/null ${redirect(ids[0])}
${previewFunctions}
${mark}() {
  ${windows ? 'if [[ "$2" != 0 ]]; then exec >/dev/null 2>&1; wait "$_bh_sink"; fi' : ''}
  builtin printf '%s\\0' "$$:$1:$PWD" >&8
  local _bh_reply
  IFS= builtin read -r -u 9 _bh_reply || exit 1
  if [[ -z "$_bh_reply" ]]; then exit "$1"; fi
  _bh_id=$_bh_reply
  export BH_COMMAND_ID=$_bh_reply
  if [[ "$2" != 0 ]]; then
    exec ${redirect('$_bh_reply')}
  fi
  return "$1"
}
`;
    let pos = 0;
    for (const [i, { start }] of spans.entries()) {
      instrumented += bytes.toString('utf8', pos, start) + `${mark} "$?" ${i}; `;
      if (spans[i].check) instrumented += 'BH_CHECK_ID=$_bh_id ';
      pos = start;
    }
    await writeFile(script, instrumented + bytes.toString('utf8', pos));
    const tools = fileURLToPath(new URL('./bin', import.meta.url));
    function piecesFor(records: Boundary[], code?: number, ended?: number, reason?: string): Piece[] {
      return records.map(({ cwd, start, log, size, lines }, i) => {
        const next = records[i + 1];
        return { cwd, source: commands[i], pin: /^cat\s/.test(commands[i]), exit: next?.previousStatus ?? code ?? 0,
          deadline: !next && code === undefined ? (start + seconds) * 1000 : undefined,
          elapsed: Math.max(0, (next?.start ?? ended ?? start) - start).toFixed(2),
          timeout: !next && reason === 'timeout' ? seconds : undefined,
          limited: !next && reason === 'output-limit', size, lines, log };
      });
    }
    const output = join(saved.dir, 'output');
    const [program, args] = shellCommand([saved.dir, tools, ...(agentBin ? [agentBin] : [])], [
      `SCRATCH=${shellPath(join(saved.dir, 'scratch'))}`,
      `tmp=${shellPath(join(saved.dir, 'scratch'))}`,
      `BH_READ_DIR=${shellPath(join(saved.dir, initialWords === undefined ? 'reads' : 'initial-reads'))}`,
      `BH_WAIT_SECONDS=${afk ? 300 : 20}`,
      ...(initialWords === undefined ? [] : ['BH_INITIAL=1', `BH_SUMMARY_WORDS=${initialWords}`]),
      `bh=${shellPath(join(saved.dir, 'bh'))}`,
    ], ['bash', '--noprofile', '--norc', shellPath(script)]);
    signal?.throwIfAborted();
    const records: Boundary[] = [];
    const started = Promise.withResolvers<Piece[]>();
    const child = spawn(program, args, { cwd, detached: process.platform !== 'win32', windowsHide: true });
    const pid = child.pid;
    let shellPid: number | undefined;
    let reason: string | undefined;
    function stop(why: string) {
      if (reason || !pid || child.exitCode !== null || child.signalCode !== null) return;
      reason = why;
      if (process.platform === 'win32') {
        // MSYS exec can replace the Win32 process; the MSYS process group survives.
        child.stdin.end();
        if (shellPid) {
          spawn(join(gitBin(), 'kill.exe'), ['-9', '--', `-${shellPid}`], { windowsHide: true, stdio: 'ignore' });
        } else child.kill();
      } else {
        try { process.kill(-pid, 'SIGKILL'); }
        catch (e: any) { if (e.code !== 'ESRCH') throw e; }
      }
    }
    let waiting = false;
    const cancel = () => stop('cancelled');
    const abort = () => waiting ? cancel() : detach('cancelled');
    const startTimer = () => setTimeout(() => detach('timeout'), seconds * 1000);
    let timer = startTimer();
    function detach(why: 'timeout' | 'cancelled' | 'background') {
      if (detached || reason || child.exitCode !== null || child.signalCode !== null) return;
      if (!jobs || initialWords !== undefined || !records.length) return stop(why);
      clearTimeout(timer);
      detached = true;
      const pieces = piecesFor(records);
      const current = pieces.at(-1)!;
      if (why === 'timeout' && typeof current !== 'string') current.timeout = seconds;
      started.resolve(pieces);
    }
    const watcher = watch(output, (_, name) => {
      const current = records.at(-1);
      if (current && (!name || name === ids[records.length - 1])
          && (statSync(current.log, { throwIfNoEntry: false })?.size ?? 0) > limit) stop('output-limit');
    });
    function measure(record: Boundary) {
      if (statSync(record.log).size > limit) {
        stop('output-limit');
        reason = 'output-limit';
        truncateSync(record.log, limit);
      }
      // A standalone bh check already wrote its unabridged log here.
      const full = join(saved.dir, 'bh', basename(record.log), 'log');
      if (!existsSync(full)) linkSync(record.log, full);
      const data = readFileSync(record.log);
      record.size = data.length;
      record.lines = Number(data.length > 0 && data.at(-1) !== 10);
      for (let i = data.indexOf(10); i !== -1; i = data.indexOf(10, i + 1)) record.lines++;
    }

    signal?.addEventListener('abort', abort);
    const done = finish();
    try {
      const result = await Promise.race([started.promise, done]);
      if (!detached) return result;
      const index = result.length - 1;
      const last = result[index] as Exclude<Piece, string>;
      saved.record(result.slice(0, index));
      const job: Job = {
        command: last, start: records[index].start * 1000, notify: true,
        pid: windows ? shellPid : pid, cancel,
        done: done.then(pieces => {
          job.result = pieces[index] as Exclude<Piece, string>;
          return pieces.slice(index);
        }),
      };
      job.done.then(() => jobs?.onFinish?.(basename(last.log), job.result!)).catch(() => {});
      job.done.finally(() => {
        delete job.cancel;
        return cleanup();
      }).catch(() => {});
      jobs!.set(last.log, job);
      appendSkipped(result, index + 1);
      return result;
    } finally {
      signal?.removeEventListener('abort', abort);
    }

    function publish(id: string, command: string, check?: boolean) {
      const path = join(saved.dir, 'bh', id);
      mkdirSync(path);
      writeFileSync(join(path, 'pid'), `${windows ? shellPid : pid}\n`);
      writeFileSync(join(path, 'cmd'), command + '\n');
      const log = join(output, id);
      writeFileSync(log, '', { flag: 'a' });
      if (!check) linkSync(log, join(path, 'log'));
    }
    function complete(record: Boundary, code: number) {
      writeFileSync(join(saved.dir, 'bh', basename(record.log), 'exit'), `${code}\n`);
    }

    // bh spawn/wait use the same request/ack stream as statement boundaries.
    async function request(message: string, closed: Promise<number>) {
      if (!jobs) return 'error: job management unavailable';
      if (message.startsWith('spawn:')) {
        const split = message.indexOf('\n');
        const command = message.slice(6, split);
        const path = message.slice(split + 1);
        const cwd = windows ? path.replace(/^\/([a-z])\//i, '$1:/') : path;
        const [piece] = await run([command], cwd, saved, undefined, seconds, undefined, jobs, agentBin, undefined, true, afk);
        return typeof piece === 'string' || !piece ? 'error: spawn failed' : basename(piece.log);
      }
      const current = records.at(-1)?.log;
      const [, limit, ids] = message.split(':');
      const targets = ids === 'all'
        ? [...jobs].filter(([log, job]) => log !== current && !job.result).map(([log]) => basename(log))
        : ids.split(' ');
      const pending = [];
      for (const id of targets) {
        const log = join(output, id);
        const job = jobs.get(log);
        const exit = join(saved.dir, 'bh', id, 'exit');
        if (job && log !== current) pending.push(job.done.then(() => job.result!.exit));
        else if (existsSync(exit)) pending.push(Number(readFileSync(exit, 'utf8')));
        else return `error: cannot wait for ${id}`;
      }
      waiting = true;
      clearTimeout(timer);
      const deadline = Promise.withResolvers<null>();
      const timeout = setTimeout(() => deadline.resolve(null), Number(limit) * 1000);
      const codes = await Promise.race([Promise.all(pending), closed.then(() => []), deadline.promise]);
      clearTimeout(timeout);
      waiting = false;
      if (!detached) timer = startTimer();
      if (codes === null) {
        const details = [`Wait timed out after ${limit}s. Unfinished jobs continue.`];
        const logs = [];
        for (const id of targets) {
          const log = join(output, id);
          const job = jobs.get(log);
          if (!job || job.result) continue;
          const age = (ms: number) => Math.floor((Date.now() - ms) / 1000);
          const data = readFileSync(log, 'utf8');
          const last = data ? `${age(statSync(log).mtimeMs)}s ago` : 'none';
          const lines = data ? data.split('\n').length - Number(data.endsWith('\n')) : 0;
          details.push(`[${id}] Elapsed: ${age(job.start)}s, last output: ${last}, ${lines} line${lines === 1 ? '' : 's'}`);
          logs.push(`"$bh/${id}/log"`);
        }
        details.push('Check for hangs, bugs or unexpected behavior before waiting longer:',
          `  tail ${logs.join(' ')}`, 'If running as expected:',
          `  bh wait -t ${Math.min(2147483, Math.max(120, Number(limit) * 2))} ${targets.join(' ')}`);
        return 'timeout:' + details.join('\\n');
      }
      return String(codes.find(code => code !== 0) ?? 0);
    }

    async function finish(): Promise<Piece[]> {
      let pending = '', stderr = '';
      child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
      child.stdin.on('error', () => stop('broken-pipe'));
      let launchError: Error | undefined;
      // Daemons can inherit fd 8/9. Bash waits for an ACK at every boundary,
      // so once it exits there are no more notifications to read.
      if (!windows) child.once('exit', () => {
        child.stdin.destroy();
        child.stdout.push(null);
      });
      const closed = new Promise<number>(resolve => {
        child.once('error', error => { launchError = error; });
        child.once('close', (code, sig) => resolve(code ?? (128 + (sig ? constants.signals[sig] : 0))));
      });
      let code: number;
      try {
        child.stdout.setEncoding('utf8');
        for await (const chunk of child.stdout) {
          if (reason) continue;
          pending += chunk;
          if (!pending.endsWith('\0')) continue;
          if (pending.startsWith('spawn:') || pending.startsWith('wait:')) {
            const reply = await request(pending.slice(0, -1), closed);
            pending = '';
            if (!child.stdin.destroyed) child.stdin.write(reply + '\n');
            continue;
          }
          const previous = records.at(-1);
          // The next statement is blocked on stdin until we check the previous output.
          if (previous) {
            measure(previous);
            if (!detached && !reason) complete(previous, Number(pending.split(':', 2)[1]));
          }
          if (reason) continue;
          // A detached statement finished. Exit without starting the next one.
          if (detached) {
            child.stdin.write('\n');
            continue;
          }
          const first = pending.indexOf(':');
          const sep = pending.indexOf(':', first + 1);
          shellPid = Number(pending.slice(0, first));
          if (previous) ids.push(saved.nextId());
          publish(ids[records.length], commands[records.length], spans[records.length].check);
          records.push({ pid: pid!, previousStatus: Number(pending.slice(first + 1, sep)),
            cwd: pending.slice(sep + 1, -1), start: Date.now() / 1000,
            log: join(output, ids[records.length]), size: 0, lines: 0 });
          pending = '';
          timer.refresh();
          child.stdin.write(ids.at(-1) + '\n');
          if (background) {
            detach('background');
          } else if (progress) {
            const pieces = piecesFor(records);
            if (records.length < commands.length) pieces.push(commands.slice(records.length).join('\n') + '\n');
            progress(pieces);
          }
        }
        if (!windows) child.stdout.destroy();
        code = await closed;
        if (launchError) throw launchError;
      } finally {
        watcher.close();
        clearTimeout(timer);
        stop('cancelled');
      }
      if (!records.length && statSync(join(output, ids[0]), { throwIfNoEntry: false })?.size) {
        publish(ids[0], commands[0] ?? source);
        records.push({ pid: pid!, previousStatus: 0, cwd, start: Date.now() / 1000,
          log: join(output, ids[0]), size: 0, lines: 0 });
      }
      if (records.length) measure(records.at(-1)!);
      if (reason === 'timeout') code = 124;
      if (reason === 'output-limit') code = 125;
      if (records.length) complete(records.at(-1)!, code);
      if (signal?.aborted && !detached && reason === 'cancelled' && jobs) signal.throwIfAborted();
      const pieces = piecesFor(records, code, Date.now() / 1000, reason);
      saved.record(detached ? pieces.slice(-1) : pieces);
      if (!detached && records.length) appendSkipped(pieces, records.length);
      return [...pieces, stderr];
    }
  } finally {
    if (!detached) await cleanup();
  }
  function cleanup() {
    return rm(dir, { recursive: true, force: true });
  }
}
