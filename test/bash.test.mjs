import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, lstat } from 'node:fs/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import { run } from '../bash.ts';

test('a heredoc warning before the first boundary shares the command log', async t => {
  const lines = ["cat <<'RB'", 'hello', ' RB'];
  const exec = async (...args) => ({ ...await promisify(execFile)(...args), code: 0 });
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const pieces = await run(lines, exec, process.cwd(), saved);
  const commands = pieces.filter(p => typeof p !== 'string');
  assert.equal(commands.length, 1);
  assert.equal(commands[0].source.trimEnd(), lines.join('\n'));
  assert.equal(commands[0].exit, 0);
  const output = await readFile(commands[0].log, 'utf8');
  assert.match(output, /here-document/);
  assert.ok(output.endsWith('hello\n RB\n'));
});

import { Blocks, jobSummary } from '../history.ts';
import { parse } from '../protocol.ts';

test('background job: live output, separate shell, wait and exit status', async t => {
  const saved = await Blocks.create();
  const jobs = new Map();
  t.after(() => saved.close());
  const exec = async (...args) => {
    try { return { ...await promisify(execFile)(...args), code: 0 }; }
    catch (error) { return error; }
  };
  const bash = async (...lines) => {
    const pieces = await run(lines, exec, process.cwd(), saved, undefined, 5, undefined, jobs);
    return pieces.filter(p => typeof p !== 'string');
  };
  const [first, bg] = await bash('echo normal', '{ echo live; while [ ! -e "$OUTPUT/go" ]; do sleep .05; done; echo done >&2; exit 7; } &');
  assert.equal(first.log, saved.resolve('[001]'));
  assert.equal(first.lines, 1);
  const id = '[002]';
  const job = jobs.get(saved.resolve(parse(`#!wait ${id}`)[0].wait));
  process.kill(job.pid, 0);
  const [listing, history] = parse('#!jobs\n#!history echo normal');
  assert.equal(listing.mode, 'jobs');
  assert.equal(history.mode, 'history');
  assert.match(saved.history(history.pattern), /^\[001\] exit=0 .*lines=1 echo normal$/);
  assert.match(jobSummary(jobs), /^\[002\] running pid=\d+ .*echo live/);
  assert.equal(jobSummary(jobs, true), '');
  const [check] = await bash('cat "$OUTPUT/001" "$OUTPUT/002" && touch "$OUTPUT/go"');
  assert.equal(await readFile(check.log, 'utf8'), 'normal\nlive\n');
  const finished = (await job.done).find(p => p.log === bg.log);
  assert.equal(finished.exit, 7);
  assert.equal(await readFile(bg.log, 'utf8'), 'live\ndone\n');
  assert.equal(finished.lines, 2);
  assert.equal((await lstat(bg.log)).isFile(), true);
  assert.match(jobSummary(jobs, true), /^\[002\] completed exit=7 .*lines=2 #!read \[002\]$/);
  assert.equal(jobSummary(jobs, true), '');
  assert.match(jobSummary(jobs), /^\[002\] completed exit=7 .*echo live/);
  assert.match(saved.history('echo live'), /^\[002\] exit=7 .*lines=2 /);
  const index = await readFile(`${saved.dir}/output/index.jsonl`, 'utf8');
  assert.deepEqual(index.trim().split('\n').map(line => JSON.parse(line).id).sort(), ['001', '002', '003']);
  await saved.close();
  await assert.rejects(lstat(bg.log), { code: 'ENOENT' });
});

test('counts empty, unterminated and multi-chunk output while capturing', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const exec = async (...args) => ({ ...await promisify(execFile)(...args), code: 0 });
  const pieces = await run(['true', "printf 'a\\n\\nb'", "printf '%150000s\\nend\\n' x"], exec, process.cwd(), saved);
  assert.deepEqual(pieces.filter(p => typeof p !== 'string').map(p => p.lines), [0, 3, 2]);
});

test('pre-reload supervisor invocation needs neither OUTPUT nor IDs', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const script = `${saved.dir}/${await saved.save(['echo ok'])}`;
  await promisify(execFile)('env', ['-u', 'OUTPUT', `TMPDIR=${saved.dir}`, './run-ruby', 'capture.rb', script, '5', '--progress']);
  const { records } = JSON.parse(await readFile(script + '.json', 'utf8'));
  assert.equal(await readFile(records[0].log, 'utf8'), 'ok\n');
  assert.equal(JSON.parse(await readFile(script + '.progress', 'utf8'))[1], 0);
});

test('SCRATCH persists between blocks in one session', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const exec = async (...args) => ({ ...await promisify(execFile)(...args), code: 0 });
  await run(['echo hello > "$SCRATCH/sample"'], exec, process.cwd(), saved);
  const [piece] = await run(['cat "$SCRATCH/sample"'], exec, process.cwd(), saved);
  assert.equal(await readFile(piece.log, 'utf8'), 'hello\n');
});

test('heredoc content cannot start parallel blocks or other directives', async t => {
  const body = ['#!bash', 'touch unexpected', '#!exec', '#!history', '#!read secret', '#!jobs', '#!wait [001]', '#!image file'];
  const lines = ["cat > example <<'EOF'", ...body, 'EOF'];
  const blocks = parse(['#!bash', ...lines, '#!bash', 'echo ok'].join('\n'), true);
  assert.deepEqual(blocks.map(b => b.lines), [lines, ['echo ok']]);
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const exec = async (...args) => ({ ...await promisify(execFile)(...args), code: 0 });
  await run(blocks[0].lines, exec, saved.dir, saved);
  assert.equal(await readFile(`${saved.dir}/example`, 'utf8'), body.join('\n') + '\n');
  await assert.rejects(lstat(`${saved.dir}/unexpected`), { code: 'ENOENT' });
});

test('multiple heredocs, tab stripping, missing delimiters and non-heredoc shifts', () => {
  for (const lines of [
    ['cat <<A <<-"B"', '#!bash', 'A', '#!jobs', '\tB'],
    ['echo $((1<<2))', 'echo "<<END"'],
    ['if true; then', 'cat <<EOF', '#!bash', 'EOF', 'fi'],
  ]) {
    assert.deepEqual(parse(['#!bash', ...lines, '#!jobs'].join('\n')).map(b => b.lines), [lines, []]);
  }
  assert.equal(parse('#!bash\ncat <<END\n#!bash\necho data').length, 1);
});

test('Windows launcher keeps WSL paths and arguments with spaces intact', async () => {
  const { wslPath, shellCommand } = await import('../bash.ts');
  assert.equal(wslPath('C:\\Users\\Test User\\output'), '/mnt/c/Users/Test User/output');
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const [program, argv] = shellCommand(['D:\\Pi tools'], ['BH_SUMMARY_WORDS=one two'], ['printf', '%s', '$(echo secret)']);
    assert.equal(program, 'wsl.exe');
    assert.deepEqual(argv.slice(0, 2), ['--exec', 'bash']);
    assert.equal(argv[5], '/mnt/d/Pi tools');
    if (original.value !== 'win32') {
      const { stdout } = await promisify(execFile)('bash', argv.slice(2));
      assert.equal(stdout, '$(echo secret)');
    }
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
});

test('directives inside multiline shell strings are literal, not parallel jobs', () => {
  for (const quote of ["'", '"', "$'"]) {
    const lines = [`printf '%s\\n' ${quote}first`, '#!bash', 'echo hello', '#!read secret', `# end${quote.at(-1)}`];
    const blocks = parse(['#!bash', ...lines, '#!bash', 'echo ok'].join('\n'));
    assert.deepEqual(blocks.map(b => b.lines), [lines, ['echo ok']]);
  }
});
