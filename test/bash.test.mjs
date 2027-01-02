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
  const [first, launch] = await bash('echo normal', `bh spawn bash -c 'echo live; while [ ! -e "$tmp/go" ]; do sleep .05; done; echo done >&2; exit 7'`);
  assert.equal(first.lines, 1);
  assert.equal(await readFile(launch.log, 'utf8'), '003\n');
  const [job] = jobs.values();
  const bg = job.command;
  process.kill(job.pid, 0);
  assert.match(jobSummary(jobs), /^\[003\] \d+sec$/);
  const [check] = await bash('until test -s "$tmp/003/log"; do sleep .01; done; cat "$tmp/001/log" "$tmp/003/log" && touch "$tmp/go"');
  assert.equal(await readFile(check.log, 'utf8'), 'normal\nlive\n');
  const [finished] = await job.done;
  assert.equal(finished.exit, 7);
  assert.equal(await readFile(bg.log, 'utf8'), 'live\ndone\n');
  assert.equal(finished.lines, 2);
  assert.equal((await lstat(bg.log)).isFile(), true);
  assert.match(jobSummary(jobs), /^\[003\] \$\?=7 \d+sec\nlive\ndone$/);
  assert.equal(jobSummary(jobs), '');
  const index = await readFile(`${saved.dir}/bh/index.jsonl`, 'utf8');
  assert.deepEqual(index.trim().split('\n').map(line => JSON.parse(line).id).sort(), ['001', '002', '003', '004']);
  const [history] = await bash('bh history "live"');
  assert.match(await readFile(history.log, 'utf8'), /\[003\] exit=7 .*lines=2 /);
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
    'echo "$?:$X:${PWD##*/}"', 'cat "$tmp/003/log"'], saved.dir, saved);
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
    const lines = explicit ? [`bh spawn bash -c 'sleep 1.2; echo done'`] : ['{ sleep 1.2; echo done; }', 'touch unexpected'];
    await run(lines, saved.dir, saved, controller.signal, 1, explicit ? undefined : () => controller.abort(), jobs);
    const [job] = jobs.values();
    const bg = job.command;
    assert.equal(bg.timeout, undefined);
    assert.match(jobSummary(jobs), /^\[\w+\] \d+sec/);
    const [finished] = await job.done;
    assert.equal(finished.exit, 0);
    assert.equal(await readFile(bg.log, 'utf8'), 'done\n');
    await assert.rejects(lstat(`${saved.dir}/unexpected`), { code: 'ENOENT' });
  }
});

test('wait timeout reports live jobs, skips && and allows a retry', async t => {
  const saved = await Blocks.create();
  const jobs = new Map();
  t.after(() => saved.close());
  const pieces = await run([
    `a=$(bh spawn bash -c 'echo live; until test -f go; do sleep .05; done; exit 9')`,
    'bh wait -t 1 all && touch unexpected',
    'touch go',
    'bh wait -t 120 "$a"',
    'bh wait -t 0 all',
    'bh wait -t 2',
  ], saved.dir, saved, undefined, .3, undefined, jobs);
  assert.deepEqual(pieces.slice(1, 6).map(p => p.exit), [124, 0, 9, 2, 2]);
  const message = await readFile(pieces[1].log, 'utf8');
  assert.match(message, /timed out after 1s/);
  assert.match(message, /\[002\] Elapsed: \d+s, last output: \d+s ago, 1 line/);
  assert.match(message, /Check for hangs.*\n  tail "\$tmp\/002\/log".*\n.*\n  bh wait -t 120 002/);
  await assert.rejects(lstat(`${saved.dir}/unexpected`), { code: 'ENOENT' });
});

test('spawn accepts a single Bash script and preserves failure status', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const pieces = await run(['cd scratch',
    `a=$(bh spawn 'echo hello | tr a-z A-Z > result 2>&1; exit 9')`,
    'bh wait "$a"', 'cat result'], saved.dir, saved, undefined, 3, undefined, new Map());
  assert.equal(pieces[2].exit, 9);
  assert.equal(await readFile(pieces[3].log, 'utf8'), 'HELLO\n');
});

test('spawn returns IDs, wait suspends timeout, propagates failure and resumes normal Bash', async t => {
  const saved = await Blocks.create();
  const jobs = new Map();
  t.after(() => saved.close());
  const pieces = await run([
    'cd scratch',
    `a=$(bh spawn bash -c 'sleep .6; echo "$1"; exit 7' _ 'a b; $HOME')`,
    `b=$(bh spawn bash -c 'sleep .7; touch finished')`,
    'bh wait "$a" "$b" && touch unexpected',
    'test -f finished && cat "$tmp/$a/log" "$tmp/$a/exit"',
    'bh wait "$b" && echo ok',
    'bh wait all',
    'bh wait ZZZ',
    'bh wait "$b" && sleep .6',
  ], saved.dir, saved, undefined, .3, undefined, jobs);
  assert.equal(pieces[3].exit, 7);
  assert.equal(await readFile(pieces[4].log, 'utf8'), 'a b; $HOME\n7\n');
  assert.equal(await readFile(pieces[5].log, 'utf8'), 'ok\n');
  assert.equal(pieces[6].exit, 0);
  assert.match(await readFile(pieces[7].log, 'utf8'), /Usage: bh wait/);
  assert.equal(pieces[8].timeout, .3);
  await jobs.get(pieces[8].log).done;
  await assert.rejects(lstat(`${saved.dir}/scratch/unexpected`), { code: 'ENOENT' });
});

test('timeout backgrounds only the current statement and reports status without output', async t => {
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
  assert.match(jobSummary(jobs), /^\[\w+\] \d+sec$/);
  const [next] = await run(['touch go'], saved.dir, saved);
  assert.match(next.log, /[\\/]003$/);
  const [finished] = await job.done;
  assert.equal(finished.exit, 1);
  assert.match(jobSummary(jobs), /^\[\w+\] \$\?=1 \d+sec\none\ntwo$/);
  assert.equal(await readFile(bg.log, 'utf8'), 'one\ntwo\n');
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

test('tmp persists across blocks without a bh alias, separate from SCRATCH', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  await run(['echo hello > "$tmp/sample"', 'tmp=$(mktemp -d "$SCRATCH/XXX")', 'echo saved'], process.cwd(), saved);
  const [piece] = await run(['test "$tmp" != "${bh-}" && test ! -e "$SCRATCH/sample" && cat "$tmp/sample" "$tmp/003/log"'], process.cwd(), saved);
  assert.equal(await readFile(piece.log, 'utf8'), 'hello\nsaved\n');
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
  assert.match(await readFile(pieces[2].log, 'utf8'), /^-2 2\n-3 3\n-5 5\n-6 6\n--\n\+1 @dataclass\n 2 1\n/);
});

test('aaed ignores a final standalone @@ but preserves an escaped one', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const pieces = await run(['cd "$SCRATCH"', String.raw`aaed target <<'EOF'
@@1i
first
\@@
@@
EOF`, 'cat target'], process.cwd(), saved);
  assert.equal(await readFile(pieces[2].log, 'utf8'), 'first\n@@\n');
});

test('zero aaed preview suppresses only successful diff output', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const pieces = await run(['cd scratch', 'echo old > f',
    "BH_AAED_PREVIEW=0 aaed f <<'END'\n@@1c\nnew\nEND",
    "BH_AAED_PREVIEW=0 aaed f <<'END'\n@@9c\nbad\nEND", 'cat f'], saved.dir, saved);
  assert.equal(await readFile(pieces[2].log, 'utf8'), '');
  assert.notEqual(pieces[3].exit, 0);
  assert.match(await readFile(pieces[3].log, 'utf8'), /no edits written/);
  assert.equal(await readFile(pieces[4].log, 'utf8'), 'new\n');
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
  assert.match(await log(4), /\+22 data/);
  assert.notEqual(pieces[5].exit, 0);
  assert.match(await log(5), /no edits written/);
});

test('aaed reports Python syntax errors after the preview without running the file or failing the edit', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const pieces = await run(['cd "$SCRATCH"',
    "aaed f.py <<'END'\n@@1i\nraise RuntimeError()\nEND",
    "aaed f.py <<'END'\n@@1c\nx =\nEND",
    "aaed f.py <<'END'\n@@1c\nx = 1\nEND"], process.cwd(), saved);
  assert.equal(await readFile(pieces[1].log, 'utf8'), '');
  assert.equal(pieces[2].exit, 0);
  assert.match(await readFile(pieces[2].log, 'utf8'), /x =\nf\.py:1:\d+: SyntaxError: invalid syntax\n$/);
  assert.equal(await readFile(pieces[3].log, 'utf8'), '*1 x = 1\n');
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
  assert.match(await readFile(pieces[2].log, 'utf8'), /^-\d+ /);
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
  assert.match(preview, /^-35     tax_exempt: bool = False\n-50 <blank>\n--\n/);
  const current = preview.slice(preview.indexOf('--\n') + 3);
  assert.match(current, / 35 36\n/);
  assert.match(current, /\n--\n 46 47\n/);
  assert.match(current, / 49     tax_exempt: bool = False\n/);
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
  assert.equal(await readFile(pieces[2].log, 'utf8'), ' 1 one\n+2 a\n... 1 lines\n+4 c\n 5 two\n');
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
  const lines = (start, n) => Array.from({length: n}, (_, i) => `-${start+i} ${start+i}`);
  assert.equal(await readFile(pieces[2].log, 'utf8'), [
    ...lines(1, 4),
    ...lines(6, 2), '... 1 lines', ...lines(9, 2),
    ...lines(12, 2), '... 20 lines', ...lines(34, 2),
    '--', ' 1 5', ' 2 11', '',
  ].join('\n'));
});

test('aaed rejects invalid patches before writing any changes', async t => {
  const saved = await Blocks.create();
  t.after(() => saved.close());
  const invalid = ['@@2x', '@@bad', '@@9d', '@@2,3i\nnew', '@@2,3d\n@@3c\nnew', '@@2d\ntext', '@@2c'];
  invalid.push('@@\n@@2d', '@@\n@@');
  const pieces = await run(['cd "$SCRATCH"', 'seq 3 > target',
    ...invalid.map(body => `aaed target <<'END'\n@@1c\nfirst\n${body}\nEND`),
    'cat target'], process.cwd(), saved);
  for (const piece of pieces.slice(2, 2 + invalid.length)) {
    assert.notEqual(piece.exit, 0, piece.source);
    assert.match(await readFile(piece.log, 'utf8'), /no edits written/);
  }
  assert.equal(await readFile(pieces[2 + invalid.length].log, 'utf8'), '1\n2\n3\n');
});

test('former directives in heredocs remain literal Bash data', async t => {
  const body = ['#!bash', 'touch unexpected', '#^', '#!wait [001]'];
  const lines = ["cat > example <<'EOF'", ...body, 'EOF'];
  const saved = await Blocks.create();
  t.after(() => saved.close());
  await run(lines, saved.dir, saved);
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
test('Git Bash paths and arguments with spaces stay intact', async () => {
  const { gitPath, shellCommand } = await import('../bash.ts');
  assert.equal(gitPath('C:\\Users\\Test User\\output'), '/c/Users/Test User/output');
  const [program, argv] = shellCommand([], ['BH_SUMMARY_WORDS=one two'], ['printf', '%s', '$(echo secret)']);
  const { stdout } = await promisify(execFile)(program, argv);
  assert.equal(stdout, '$(echo secret)');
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
