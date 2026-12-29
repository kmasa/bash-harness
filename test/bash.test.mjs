import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, lstat } from 'node:fs/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import { run, shellCommand } from '../bash.ts';

test('a heredoc warning before the first boundary shares the command log', async t => {
  const lines = ["cat <<'RB'", 'hello', ' RB'];
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const pieces = await run(lines, process.cwd(), saved);
  const commands = pieces.filter(p => typeof p !== 'string');
  assert.equal(commands.length, 1);
  assert.equal(commands[0].source.trimEnd(), lines.join('\n'));
  assert.equal(commands[0].exit, 0);
  const output = await readFile(commands[0].log, 'utf8');
  // Bash 3.2 can accept EOF without emitting a warning.
  const { stderr } = await promisify(execFile)(...shellCommand([], [],
    ['bash', '--noprofile', '--norc', '-c', lines.join('\n') + '\n']));
  if (stderr.includes('here-document')) assert.match(output, /here-document/);
  assert.ok(output.endsWith('hello\n RB\n'));
});

import { Blocks, jobSummary } from '../history.ts';
import { parse } from '../protocol.ts';

test('shell exit does not wait for a daemon holding the boundary descriptors', { skip: process.platform !== 'linux' }, async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const [p] = await run(['{ setsid sleep 2 </dev/null >/dev/null 2>&1 & echo $!; exit 7; }'], saved.dir, saved);
  const pid = Number(await readFile(p.log, 'utf8'));
  assert.ok(pid > 0);
  assert.equal(p.exit, 7);
  process.kill(pid, 'SIGTERM');
});

test('background job: live output, separate shell, wait and exit status', async t => {
  const saved = await Blocks.create();
  const jobs = new Map();
  t.after(() => saved.close());
  const bash = async (...lines) => {
    const pieces = await run(lines, process.cwd(), saved, undefined, 5, undefined, jobs);
    return pieces.filter(p => typeof p !== 'string');
  };
  const [first, bg] = await bash('echo normal', '{ echo live; while [ ! -e "$bh/go" ]; do sleep .05; done; echo done >&2; exit 7; } &');
  assert.equal(first.log, saved.resolve('[001]'));
  assert.equal(first.lines, 1);
  const id = '[002]';
  const job = jobs.get(saved.resolve(parse(`#!wait ${id}`)[0].wait));
  process.kill(job.pid, 0);
  const [listing] = parse('#!jobs');
  assert.equal(listing.mode, 'text');
  assert.equal(parse('#!history')[0].mode, 'text');
  assert.equal(parse('#!read [001]')[0].mode, 'text');
  assert.match(jobSummary(jobs), /^\[002\] \d+sec(?:\n|$)/);
  const [check] = await bash('cat "$bh/001" "$bh/002" && touch "$bh/go"');
  assert.equal(await readFile(check.log, 'utf8'), 'normal\nlive\n');
  const finished = (await job.done).find(p => p.log === bg.log);
  assert.equal(finished.exit, 7);
  assert.equal(await readFile(bg.log, 'utf8'), 'live\ndone\n');
  assert.equal(finished.lines, 2);
  assert.equal((await lstat(bg.log)).isFile(), true);
  assert.match(jobSummary(jobs), /^\[002\] \$\?=7 \d+sec\n(?:1:live\n)?2:done$/);
  assert.equal(jobSummary(jobs), '');
  const index = await readFile(`${saved.dir}/bh/index.jsonl`, 'utf8');
  assert.deepEqual(index.trim().split('\n').map(line => JSON.parse(line).id).sort(), ['001', '002', '003']);
  const [history] = await bash('bh history "echo live"');
  assert.match(await readFile(history.log, 'utf8'), /^\[002\] exit=7 .*lines=2 /);
  await saved.close();
  await assert.rejects(lstat(bg.log), { code: 'ENOENT' });
});

test('counts empty, unterminated and multi-chunk output while capturing', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const pieces = await run(['true', "printf 'a\\n\\nb'", "printf '%150000s\\nend\\n' x"], process.cwd(), saved);
  assert.deepEqual(pieces.filter(p => typeof p !== 'string').map(p => p.lines), [0, 3, 2]);
});

test('one shell preserves state, status and per-statement stdout/stderr', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const pieces = await run(['cd scratch', 'export X=ok', 'echo err >&2', 'false',
    'echo "$?:$X:${PWD##*/}"', 'cat "$bh/003"'], saved.dir, saved);
  assert.equal(pieces[3].exit, 1);
  assert.equal(await readFile(pieces[4].log, 'utf8'), '1:ok:scratch\n');
  assert.equal(await readFile(pieces[5].log, 'utf8'), 'err\n');
});

test('explicit background and foreground abort both outlive the statement timeout', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  for (const explicit of [true, false]) {
    const jobs = new Map();
    const controller = new AbortController();
    const lines = explicit ? ['{ sleep 1.2; echo done; } &'] : ['{ sleep 1.2; echo done; }', 'touch unexpected'];
    const [bg] = await run(lines, saved.dir, saved, controller.signal, 1, () => controller.abort(), jobs);
    const job = jobs.get(bg.log);
    assert.equal(bg.timeout, undefined);
    assert.match(jobSummary(jobs), /^\[\w+\] \d+sec/);
    const [finished] = await job.done;
    assert.equal(finished.exit, 0);
    assert.equal(await readFile(bg.log, 'utf8'), 'done\n');
    await assert.rejects(lstat(`${saved.dir}/unexpected`), { code: 'ENOENT' });
  }
});

test('foreground timeout defaults to 3s unless overridden for the block', () => {
  const blocks = parse('true\n#!bash 100sec\ntrue\n#!bash\ntrue');
  assert.deepEqual(blocks.map(b => b.seconds), [3, 100, 3]);
});

test('timeout backgrounds only the current statement and reports new numbered lines', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const jobs = new Map();
  const [, bg, ...skipped] = await run(['echo first',
    '{ echo one; printf tw; while [ ! -f go ]; do sleep .05; done; echo o; false; }',
    'touch unexpected', 'echo skipped'], saved.dir, saved, undefined, undefined, undefined, jobs);
  const job = jobs.get(bg.log);
  t.after(() => job.cancel?.());
  assert.equal(bg.timeout, 3);
  assert.equal(skipped.join(''), '[---] $ touch unexpected\n[---] $ echo skipped\n[---] aborted.\n');
  assert.match(jobSummary(jobs), /\n1:one$/);
  assert.doesNotMatch(jobSummary(jobs), /\n1:one/);
  const [next] = await run(['touch go'], saved.dir, saved);
  assert.match(next.log, /[\\/]003$/);
  const [finished] = await job.done;
  assert.equal(finished.exit, 1);
  assert.match(jobSummary(jobs), /^\[\w+\] \$\?=1 \d+sec\n2:two$/);
  assert.equal(jobSummary(jobs), '');
  await assert.rejects(lstat(`${saved.dir}/unexpected`), { code: 'ENOENT' });
});
test('output limit and timeout prevent the next statement from running', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  for (const [cmd, seconds, exit] of [['head -c 1048577 /dev/zero', 5, 125], ['head -c 2097152 /dev/zero && sleep 2', 1, 125], ['sleep 5', 0.3, 124]]) {
    const [p] = await run([cmd, 'touch unexpected'], saved.dir, saved, undefined, seconds);
    assert.equal(p.exit, exit);
    if (exit === 125) assert.equal((await lstat(p.log)).size, 1048576);
    await assert.rejects(lstat(`${saved.dir}/unexpected`), { code: 'ENOENT' });
  }
  assert.equal(saved.nextId(), '004');
});

test('spawn errors reject the block without crashing Node', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  await assert.rejects(run(['echo ok'], `${saved.dir}/missing`, saved), { code: 'ENOENT' });
});

test('tmp aliases SCRATCH across blocks in one session', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  await run(['echo hello > "$tmp/sample"'], process.cwd(), saved);
  const [piece] = await run(['cat "$SCRATCH/sample"'], process.cwd(), saved);
  assert.equal(await readFile(piece.log, 'utf8'), 'hello\n');
});

test('sed -i previews old/new line numbers without changing stdout or child scripts', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const pieces = await run(['cd "$SCRATCH"', 'seq 15 > "a b"', 'cp "a b" c',
    `sed -i -e '2d' -e '4s/4/four/' "a b" c > out`,
    `sed -n '3p' c`, `sed -i '99d' c`, `sed -i 'bad[' c`,
    `bash -c 'sed -i "1d" c'`, 'wc -c < out'], process.cwd(), saved);
  const log = i => readFile(pieces[i].log, 'utf8');
  const preview = 'Deleted:\n-2:2\n-4:4\nCurrent:\n 1:1\n 2:3\n+3:four\n 4:5\n 5:6\n 6:7\n 7:8\n 8:9\n';
  assert.equal(await log(3), `sed: a b\n${preview}sed: c\n${preview}`);
  assert.equal(await log(4), 'four\n');
  assert.equal(await log(5), 'sed: c (no changes)\n');
  assert.notEqual(pieces[6].exit, 0);
  assert.equal(await log(7), '');
  assert.equal((await log(8)).trim(), '0');
});
test('ed -s previews multiline edits to its file and preserves stdin and stdout', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const [check] = await run(['command -v ed'], process.cwd(), saved);
  if (check.exit) return t.skip('ed not installed');
  const pieces = await run(['cd "$SCRATCH"', 'seq 3 > "a b"',
    `ed -s "a b" > out <<'END'
2c
two
extra
.
2p
wq
END`, 'cat out', 'cat "a b"', `printf 'q\\n' | ed -s "a b"`,
    `printf '99d\\n' | ed -s "a b"`], process.cwd(), saved);
  const log = i => readFile(pieces[i].log, 'utf8');
  assert.equal(await log(2), 'ed: a b\nDeleted:\n-2:2\nCurrent:\n 1:1\n+2:two\n+3:extra\n 4:3\n');
  assert.equal(await log(3), 'two\n');
  assert.equal(await log(4), '1\ntwo\nextra\n3\n');
  assert.equal(await log(5), 'ed: a b (no changes)\n');
  assert.notEqual(pieces[6].exit, 0);
});
test('aaed uses original lines, literal bodies and the numbered diff', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const pieces = await run(['cd "$SCRATCH"', `aaed target <<'EOF'
@@1i
1
2
3
4
5
6
EOF`,
    String.raw`aaed target <<'EOF'
@@1i
@dataclass
@@2,3c
    @property
    pattern = r"\s*(\d+\.\d+)"

@@4a
\@@12i
@@5|true
@@6d
EOF`, 'cat target'], process.cwd(), saved);
  assert.equal(await readFile(pieces[1].log, 'utf8'), '');
  assert.equal(await readFile(pieces[3].log, 'utf8'),
    '@dataclass\n1\n    @property\n    pattern = r"\\s*(\\d+\\.\\d+)"\n\n4\n@@12i\n');
  assert.match(await readFile(pieces[2].log, 'utf8'), /^-2:2\n-3:3\n-5:5\n-6:6\n--\n\+1:@dataclass\n 2:1\n/);
});

test('aaed is silent on creation but previews subsequent edits and reports errors', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const create = n => `aaed f${n} <<'END'\n@@1i\n${'data\n'.repeat(n)}END`;
  const pieces = await run(['cd "$SCRATCH"', create(10), create(11), 'cat f11', create(11),
    "aaed missing <<'END'\n@@2c\ninvalid\nEND"], process.cwd(), saved);
  const log = i => readFile(pieces[i].log, 'utf8');
  assert.equal(await log(1), '');
  assert.equal(await log(2), '');
  assert.equal(await log(3), 'data\n'.repeat(11));
  assert.match(await log(4), /\+22:data/);
  assert.notEqual(pieces[5].exit, 0);
  assert.match(await log(5), /no edits written/);
});

test('aaed moves, copies and swaps original lines in one patch', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const pieces = await run(['cd "$SCRATCH"', 'printf "%s\\n" A B C D E F > letters',
    `aaed letters <<'EOF'
@@2,3m0
@@1t$
@@4x5,6
EOF`, 'cat letters'], process.cwd(), saved);
  assert.match(await readFile(pieces[2].log, 'utf8'), /^-\d+:/);
  assert.equal(await readFile(pieces[3].log, 'utf8'), 'B\nC\nA\nE\nF\nD\nA\n');
});

test('aaed lists deleted content and blank lines before both current hunks', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const pieces = await run(['cd "$SCRATCH"',
    `seq 55 | awk 'NR == 35 || NR == 51 {print "    tax_exempt: bool = False"; next} NR == 50 {print ""; next} 1' > models.py`,
    `aaed models.py <<'EOF'
@@35d
@@50d
EOF`], process.cwd(), saved);
  const preview = await readFile(pieces[2].log, 'utf8');
  assert.match(preview, /^-35:    tax_exempt: bool = False\n-50:<blank>\n--\n/);
  const current = preview.slice(preview.indexOf('--\n') + 3);
  assert.match(current, / 35:36\n/);
  assert.match(current, /\n--\n 46:47\n/);
  assert.match(current, / 49:    tax_exempt: bool = False\n/);
  assert.doesNotMatch(current, /^-\d/m);
});

test('aaed keeps both endpoints and only counts hidden additions', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const pieces = await run(['cd "$SCRATCH"', `aaed target <<'EOF'
@@1i
one
two
EOF`, `aaed target <<'EOF'
@@1a
a
b
c
EOF`], process.cwd(), saved);
  assert.equal(await readFile(pieces[1].log, 'utf8'), '');
  assert.equal(await readFile(pieces[2].log, 'utf8'), ' 1:one\n+2:a\n... 1 lines\n+4:c\n 5:two\n');
});

test('aaed previews the first and last two lines of each deletion', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const pieces = await run(['cd "$SCRATCH"', 'seq 35 > target',
    `aaed target <<'EOF'
@@1,4d
@@6,10d
@@12,35d
EOF`], process.cwd(), saved);
  const lines = (start, n) => Array.from({length: n}, (_, i) => `-${start+i}:${start+i}`);
  assert.equal(await readFile(pieces[2].log, 'utf8'), [
    ...lines(1, 4),
    ...lines(6, 2), '... 1 lines', ...lines(9, 2),
    ...lines(12, 2), '... 20 lines', ...lines(34, 2),
    '--', ' 1:5', ' 2:11', '',
  ].join('\n'));
});

test('aaed rejects invalid patches before writing any changes', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const invalid = ['@@2x', '@@bad', '@@9d', '@@2,3i\nnew', '@@2,3d\n@@3c\nnew', '@@2d\ntext', '@@2c'];
  const pieces = await run(['cd "$SCRATCH"', 'seq 3 > target',
    ...invalid.map(body => `aaed target <<'END'\n@@1c\nfirst\n${body}\nEND`),
    'cat target'], process.cwd(), saved);
  for (const piece of pieces.slice(2, 2 + invalid.length)) {
    assert.notEqual(piece.exit, 0, piece.source);
    assert.match(await readFile(piece.log, 'utf8'), /no edits written/);
  }
  assert.equal(await readFile(pieces[2 + invalid.length].log, 'utf8'), '1\n2\n3\n');
});

test('rewind counts remaining input lines before parsing blocks or Bash', () => {
  assert.deepEqual(parse("echo A\r\n#!bash\r\n\r\nif '\r\n#^3\r\necho B\r\n#^\r\necho C"), parse('echo A\necho C'));
  assert.deepEqual(parse('cat <<EOF\n\\#^\n\\#^3\n #^\n#^2 text\nEOF')[0].lines,
    ['cat <<EOF', '#^', '#^3', ' #^', '#^2 text', 'EOF']);
  assert.throws(() => parse('echo first\n#^2'), /Cannot rewind/);
  assert.throws(() => parse('echo first\n#^0'), /Cannot rewind/);
});

test('first Bash marker is optional, including before a parallel block', () => {
  const script = 'cat <<EOF\n#!bash\nEOF\n#!bash\necho second';
  const blocks = parse(script);
  assert.deepEqual(blocks, parse('#!bash\n' + script));
  assert.deepEqual(blocks.map(b => b.lines), [['cat <<EOF', '#!bash', 'EOF'], ['echo second']]);
});
test('retired exec and stop markers are not directives', () => {
  for (const marker of ['#!exec', '#!exec 10sec', '#!stop'])
    assert.equal(parse(marker)[0].mode, 'text');
  assert.deepEqual(parse('#!bash\necho a\n#!exec\necho b')[0].lines, ['echo a', '#!exec', 'echo b']);
  assert.equal(parse('#!wait [001]\ntext#!bash\n#!stop').some(b => b.mode === 'confirm'), false);
});
test('heredoc content cannot start parallel blocks or other directives', async t => {
  const body = ['#!bash', 'touch unexpected', '#!exec', '#!history', '#!read secret', '#!jobs', '#!wait [001]'];
  const lines = ["cat > example <<'EOF'", ...body, 'EOF'];
  const blocks = parse(['#!bash', ...lines, '#!bash', 'echo ok'].join('\n'));
  assert.deepEqual(blocks.map(b => b.lines), [lines, ['echo ok']]);
  const saved = await Blocks.create();
  t.after(() => saved.close());
  await run(blocks[0].lines, saved.dir, saved);
  assert.equal(await readFile(`${saved.dir}/example`, 'utf8'), body.join('\n') + '\n');
  await assert.rejects(lstat(`${saved.dir}/unexpected`), { code: 'ENOENT' });
});

test('cat writes and appends without echoing file contents', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const exec = lines => run(lines, saved.dir, saved);
  const [p] = await exec(["cat > example <<'EOF'", 'one', '', 'EOF']);
  assert.equal(p.exit, 0);
  assert.equal(await readFile(p.log, "utf8"), "");
  const [append] = await exec(["echo three | cat >> example"]);
  assert.equal(append.exit, 0);
  const [concat] = await exec(['cat example example > combined']);
  assert.equal(concat.exit, 0);
  assert.equal(await readFile(`${saved.dir}/combined`, 'utf8'), 'one\n\nthree\n'.repeat(2));
  const [read] = await exec(['cat example']);
  assert.equal(await readFile(read.log, 'utf8'), 'one\n\nthree\n');
});
test('multiple heredocs, tab stripping, missing delimiters and non-heredoc shifts', () => {
  for (const lines of [
    ['cat <<A <<-"B"', '#!bash', 'A', '#!wait [001]', '\tB'],
    ['echo $((1<<2))', 'echo "<<END"'],
    ['if true; then', 'cat <<EOF', '#!bash', 'EOF', 'fi'],
  ]) {
    assert.deepEqual(parse(['#!bash', ...lines, '#!wait [001]'].join('\n')).map(b => b.lines), [lines, []]);
  }
  assert.equal(parse('#!bash\ncat <<END\n#!bash\necho data').length, 1);
});

test('Git Bash paths and arguments with spaces stay intact', async () => {
  const { gitPath, shellCommand } = await import('../bash.ts');
  assert.equal(gitPath('C:\\Users\\Test User\\output'), '/c/Users/Test User/output');
  const [program, argv] = shellCommand([], ['BH_SUMMARY_WORDS=one two'], ['printf', '%s', '$(echo secret)']);
  const { stdout } = await promisify(execFile)(program, argv);
  assert.equal(stdout, '$(echo secret)');
});

test('directives inside multiline shell strings are literal, not parallel jobs', () => {
  for (const quote of ["'", '"', "$'"]) {
    const lines = [`printf '%s\\n' ${quote}first`, '#!bash', 'echo hello', '#!read secret', `# end${quote.at(-1)}`];
    const blocks = parse(['#!bash', ...lines, '#!bash', 'echo ok'].join('\n'));
    assert.deepEqual(blocks.map(b => b.lines), [lines, ['echo ok']]);
  }
});

test('cancellation stops native descendants before they can write', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const controller = new AbortController();
  const [p] = await run([
    `node -e 'setTimeout(()=>require("fs").writeFileSync("leaked","oops"),1000)'`,
    'touch next',
  ], saved.dir, saved, controller.signal, 5, () => setTimeout(() => controller.abort(), 300));
  assert.notEqual(p.exit, 0);
  await new Promise(resolve => setTimeout(resolve, 1100));
  for (const name of ['leaked', 'next']) {
    await assert.rejects(lstat(`${saved.dir}/${name}`), { code: 'ENOENT' });
  }
});
