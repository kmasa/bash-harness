import assert from 'node:assert/strict';
import test from 'node:test';
import { validateToolArguments } from '@earendil-works/pi-ai';
import harness, { install } from '../index.ts';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('retry unmatched tool_call tags once per task, not normal answers or tool use', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bh-settle-'));
  t.after(() => rmSync(dir, { recursive: true }));
  t.mock.property(process, 'env', { ...process.env, PI_CODING_AGENT_DIR: dir });
  const hooks = {};
  harness({
    on(key, fn) { hooks[key] = fn; }, registerTool() {}, registerMessageRenderer() {},
    registerCommand() {}, registerFlag() {}, registerMarkdownTransformer() {},
  });
  const settle = (text, stopReason = 'stop') => hooks.agent_before_settle({
    outcome: 'completed', entries: [],
    context: { contextMessages: [{ role: 'assistant', stopReason, content: [{ type: 'text', text }] }] },
  });
  const broken = '<function=bash>\n<parameter input>\nls\n</parameter>\n</function>\n</tool_call>';
  assert.equal(settle('done'), undefined);
  assert.equal(settle(`<tool_call>${broken}`), undefined);
  assert.equal(settle(broken, 'toolUse'), undefined);
  const retry = settle(broken);
  assert.equal(retry.continue, true);
  assert.equal(retry.entries[0].display, false);
  assert.equal(settle(broken), undefined);
  hooks.agent_settled();
  assert.equal(settle('<tool_call>\n<function=bash>').continue, true);
});

for (const startup of [false, true]) test(`AFK startup=${startup}: pin once, retry and review after Bash`, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bh-long-'));
  t.after(() => rmSync(dir, { recursive: true }));
  t.mock.property(process, 'env', { ...process.env, PI_CODING_AGENT_DIR: dir });
  writeFileSync(join(dir, 'bash-harness.json'), JSON.stringify({ afk: startup, toolCutoff: false }));
  const hooks = {};
  harness({
    on(key, fn) { hooks[key] = fn; }, registerTool() {}, registerMessageRenderer() {},
    registerCommand(_, command) { hooks.command = command; }, registerFlag() {}, registerMarkdownTransformer(fn) { hooks.render = fn; },
    getFlag() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {},
  });
  const stop = text => hooks.agent_before_settle({
    outcome: 'completed', entries: [],
    context: { contextMessages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] }] },
  });
  const bash = (toolCallId = 'id') => hooks.tool_result({ toolCallId, toolName: 'bash', content: [{ type: 'text', text: 'ok' }] });
  const toggle = value => hooks.command.handler(`afk ${value}`, { ui: { notify() {} } });
  const prompt = () => hooks.before_agent_start({ systemPrompt: '' }).systemPrompt;
  const initial = prompt();
  if (startup) {
    assert.match(initial, /<rules>\n- Plan checks first \(V-model\): spec → E2E, implementation → unit tests\.\n- If .*?\[afk\].*?ONLY the system completion keyword AFK_TASK_DONE \(uppercase.*?\n- Before editing, map each requirement to an observable result.*?\n- Extend existing functions.*?what each caller actually receives.*?\n<\/rules>/);
  } else assert.doesNotMatch(initial, /V-model|AFK_TASK_DONE|map each requirement|Extend existing functions/);
  const project = async (messages = []) => (await hooks.context({ messages }, {})).messages;
  assert.deepEqual(await project(), []);
  await toggle('on');
  assert.equal(prompt(), initial);
  assert.equal(stop('chat'), undefined);
  assert.equal(hooks.render('AFK_TASK_DONE', {}), 'AFK_TASK_DONE');
  assert.equal(bash().content[0].text, 'ok\n[afk]');
  bash('next');
  const results = ['id', 'next'].map(toolCallId => ({ role: 'toolResult', toolCallId, timestamp: 0 }));
  const pinned = await project();
  assert.equal(pinned.length, startup ? 0 : 1);
  if (!startup) {
    assert.match(pinned[0].content, /Plan checks first \(V-model\): spec → E2E, implementation → unit tests\./);
    assert.match(pinned[0].content, /ONLY the system completion keyword AFK_TASK_DONE/);
  }
  assert.deepEqual(await project(results), [...results, ...pinned]);
  await toggle('off');
  assert.equal(bash().content[0].text, 'ok\n[afk off]');
  assert.deepEqual(await project(), []);
  assert.equal(bash(), undefined);
  assert.equal(stop('normal'), undefined);
  assert.equal(prompt(), initial);
  const command = args => hooks.command.handler(args, { ui: { notify() {} } });
  await command('config afk off');
  await toggle('on');
  await command('reset');
  assert.equal(bash(), undefined);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'bash-harness.json'), 'utf8')), { afk: false, toolCutoff: false });
  await toggle('on');
  assert.equal(bash().content[0].text, 'ok\n[afk]');
  for (const text of ['before\nAFK_TASK_DONE\nafter', 'afk_task_done', 'AFK_TASK_DONE. Verified.'])
    assert.equal(stop(text).entries[0].content, 'AFK_TASK_DONE?');
  assert.match(stop('unfinished').entries[0].content, /original requirements independently/);
  assert.equal(hooks.tool_call().block, true);
  assert.match(stop('review').entries[0].content, /AFK_TASK_DONE again/);
  assert.equal(stop('still missing'), undefined);
  hooks.agent_settled();
  assert.deepEqual(await project(), []);
  assert.equal(stop('chat'), undefined);
  bash();
  const retry = stop('Now let me write the test:');
  assert.equal(retry.continue, true);
  assert.equal(retry.entries[0].content, 'AFK_TASK_DONE?');
  assert.equal(hooks.render('AFK_TASK_', { isStreaming: true }), '');
  assert.equal(hooks.tool_call(), undefined);
  assert.equal(hooks.render('AFK_TASK_DONE', {}), '');
  const audit = stop('Verified.\r\n\r\nAFK_TASK_DONE\n').entries[0].content;
  assert.match(audit, /original requirements independently.*missing behavior and counterexamples.*not covered by your own tests/);
  assert.match(audit, /Do not treat passing tests as proof of completeness.*No tools this turn/);
  assert.equal(hooks.tool_call().block, true);
  assert.deepEqual(hooks.before_provider_request({ payload: { tools: [{}], messages: [] } }), { messages: [] });
  assert.match(stop('Report: unverified').entries[0].content, /verify suspected gaps.*fix.*AFK_TASK_DONE again/);
  assert.equal(hooks.before_provider_request({ payload: { tools: [{}] } }), undefined);
  assert.equal(hooks.tool_call(), undefined);
  bash();
  assert.equal(stop('AFK_TASK_DONE\nVerified.'), undefined);
  hooks.agent_settled();
  bash();
  assert.equal(stop('AFK_TASK_DONE').entries[0].content, audit);
  hooks.agent_settled();
  assert.equal(hooks.tool_call(), undefined);
});
test('keep batching without AFK or V-model in the default prompt', () => {
  const hooks = {};
  install({
    on(key, fn) { hooks[key] = fn; }, registerTool() {}, registerMessageRenderer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {},
  }, 'append');
  const { systemPrompt } = hooks.before_agent_start({ systemPrompt: `<rules>
- Be concise in your responses
- Show file paths clearly when working with files
</rules>` });
  assert.ok(systemPrompt.includes(`<rules>
- Be concise in your responses
</rules>`));
  assert.doesNotMatch(systemPrompt, /\[afk\]|V-model/);
  assert.match(systemPrompt, /3s\/statement/);
  assert.match(systemPrompt, /bh spawn .*bh wait/);
  assert.doesNotMatch(systemPrompt, /#!bash|#!wait|#\^/);
  assert.match(systemPrompt, /Small tasks: aim for two calls\. Be concise\./);
  assert.match(systemPrompt, /Preserve existing constraints\. Check negative cases too\./);
  assert.ok(systemPrompt.includes("one rg -n '^' FILE each"));
  assert.doesNotMatch(systemPrompt, /Use `bh check/);
  assert.ok(systemPrompt.includes("For patches use aaed, not Python/sed/ed."));
  assert.ok(systemPrompt.includes("Batch changes in ONE aaed heredoc per file, ORIGINAL line numbers:"));
  assert.doesNotMatch(systemPrompt, /break it in a copy/);
});
test('Bash drops extra JSON fields before validation but still requires input', () => {
  const tools = {};
  install({ on() {}, registerTool(def) { tools[def.name] = def; }, registerMessageRenderer() {} }, 'append');
  const bash = tools.bash;
  assert.equal(bash.parameters.additionalProperties, false);
  const validate = args => validateToolArguments(bash, { name: 'bash', arguments: bash.prepareArguments(args) });
  const input = 'echo ok';
  assert.deepEqual(validate({ input, timeout: 20000, ')': 'ignored' }), { input });
  assert.throws(() => validate({ timeout: 3 }), /input/);
});

test('media is a standalone tool returning PNG content, not text files', async t => {
  const tools = {};
  install({ on() {}, registerTool(def) { tools[def.name] = def; }, registerMessageRenderer() {} }, 'append');
  const cwd = mkdtempSync(join(tmpdir(), 'bh-image-'));
  t.after(() => rmSync(cwd, { recursive: true }));
  const view = path => tools.media.execute('call', { path }, undefined, undefined, { cwd });
  writeFileSync(join(cwd, 'a b.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  const { content } = await view('a b.png');
  assert.ok(content.some(c => c.type === 'image' && c.mimeType === 'image/png' && c.data));
  writeFileSync(join(cwd, 'text'), 'hello');
  await assert.rejects(view('text'), /unsupported image format/);
});

function stream(t, kind = 'toolcall') {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const hooks = {};
  install({ on(key, fn) { hooks[key] = fn; }, registerTool() {}, registerMessageRenderer() {} }, 'append');
  const ctx = { abort: t.mock.fn(), ui: { notify() {} } };
  const emit = (type, delta) => hooks.message_update({
    assistantMessageEvent: { type, contentIndex: 0, delta,
      partial: { content: [{ type: 'toolCall', name: 'bash' }] } },
  }, ctx);
  emit(kind + '_start');
  return { emit, count: () => ctx.abort.mock.callCount() };
}

test('model history keeps original heredocs alongside numbered results', async t => {
  const hooks = {};
  let tool;
  install({
    on(key, fn) { hooks[key] = fn; },
    registerTool(def) { tool = def; }, registerMessageRenderer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {}, getFlag: () => undefined,
  }, 'append');
  await hooks.session_start();
  t.after(() => hooks.session_shutdown());
  const input = `cat > "$tmp/sample" <<'EOF'
replacement
EOF
sed -i -f - "$tmp/sample" <<'SED'
s/replacement/changed/
SED
sed -i -f - "$tmp/sample" <<'SED'
99d
SED
ed -s "$tmp/sample" <<'ED'
1c
multiline
second
.
wq
ED
echo done`;
  const ctx = { cwd: process.cwd() };
  const result = await tool.execute('call', { input }, undefined, undefined, ctx);
  const messages = [
    { role: 'assistant', content: [{ type: 'toolCall', name: 'bash', id: 'call', arguments: { input } }] },
    { role: 'toolResult', toolName: 'bash', toolCallId: 'call', ...result },
  ];
  const { messages: sent } = await hooks.context({ messages }, ctx);
  assert.equal(sent[0].content[0].arguments.input, input);
  assert.match(sent[1].content[0].text, /\+1:changed/);
  if (!sent[1].content[0].text.includes("ed: command not found")) {
    assert.match(sent[1].content[0].text, /\+2:second/);
  }
  assert.match(sent[1].content[0].text, /1:replacement/);
  assert.equal(messages[0].content[0].arguments.input, input);
});
test('aaed shows the full path once and separates old lines from current context', async t => {
  const hooks = {};
  let tool;
  install({
    on(key, fn) { hooks[key] = fn; },
    registerTool(def) { tool = def; }, registerMessageRenderer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {},
  }, 'append');
  await hooks.session_start();
  t.after(() => hooks.session_shutdown());
  const input = `cd "$SCRATCH"
seq 3 > test_durations.py
aaed test_durations.py <<'EOF'
@@2c
a
b
c
d
EOF`;
  const result = await tool.execute('test', { input }, undefined, undefined, { cwd: process.cwd() });
  const clipped = row => row.padEnd(24) + '|';
  assert.ok(result.content[0].text.includes([' $ aaed test_durations.py', clipped('-2:2'), '--',
    clipped(' 1:1'), clipped('+2:a'), '... 2 lines', clipped('+5:d'), clipped(' 6:3')].join('\n')));
  const run = async cmd => (await tool.execute('test', { input: cmd }, undefined, undefined, { cwd: process.cwd() })).content[0].text;
  const full = await run(`${input}\nbh view ./test_durations.py`);
  assert.match(full, /\] \$ aaed test_durations\.py\n-2:2 {20}\|\n\[\w+\] \$ bh view /);
  assert.match(full, /1:1\n2:a\n3:b\n4:c\n5:d\n6:3/);
  const id = full.match(/\[(\w+)\] \$ aaed/)[1];
  assert.match(await run(`cat "$bh/${id}/log"`), /\+2:a/);
  assert.match(await run(`${input}\nbh view test_durations.py:1-2`), /\+2:a/);
  assert.match(await run(`${input}\nbh view test_durations.py`), /\+2:a[\s\S]*unchanged, already read/);
  assert.match(await run("echo kept\n#^2\n#!wait [001]\necho after"), /kept\n[\s\S]*after\n/);
  const replacement = await run(`cd "$SCRATCH"
echo abcdefghijklmnopqrstuvwxyz > target
seq 3 >> target
aaed target <<'EOF'
@@2,4c
a long replacement that must not be clipped
second
third
EOF`);
  assert.ok(replacement.endsWith(' 1:abcdefghijklmnopqrstu|\n*2:a long replacement that must not be clipped\n*3:second\n*4:third\n'));
  assert.doesNotMatch(replacement, /^-/m);
  const dirs = await run('true\ncd "$SCRATCH"\ntrue\n#!bash\ntrue');
  assert.equal(dirs.split(process.cwd() + ' $ ').length, 2);
  assert.match(dirs, /\] \$ cd .*?\n\[\w+\] .*scratch \$ true/);
});
test('Bash keeps both ends of large output but bh view and saved logs stay complete', async t => {
  const hooks = {};
  let tool;
  install({
    on(key, fn) { hooks[key] = fn; },
    registerTool(def) { tool = def; }, registerMessageRenderer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {},
  }, 'append');
  await hooks.session_start();
  t.after(() => hooks.session_shutdown());
  const run = async input => (await tool.execute('test', { input }, undefined, undefined, { cwd: process.cwd() })).content[0].text;
  const result = await run('seq 80000');
  assert.ok(result.includes('\n1\n2\n') && result.endsWith('\n80000\n'));
  assert.ok(!result.includes('\n40000\n'));
  assert.match(result, /100\n… \[Full output: cat "\$bh\/001\/log"\]\n79901\n/);
  assert.ok((await run('rg "^" "$bh/001/log"')).includes('\n40000\n'));
  assert.ok((await run('cat "$bh/001/log"')).includes('\n40000\n'));
  assert.match(await run('bh history "seq 80000"'), /\[001\] exit=0 .*lines=80000 seq 80000/);
  assert.match(await run('{ seq 201; false; }'), /100\n… \[Full output: .*?\n102\n/);
  assert.match(await run("printf '%16001s' x"), /Full output: .*?\n +x\n/);
  const view = await run('bh view "$bh/001/log"');
  assert.ok(view.includes('\n40000:40000\n') && view.includes('\n80000:80000\n'));
  assert.doesNotMatch(view, /Full output:/);
  const pair = await run("seq 20000\nseq 30000");
  assert.equal(pair.match(/Full output:/g)?.length, 2);
  assert.ok(pair.includes("\n20000\n") && pair.includes("\n30000\n"));
  const small = await run("seq 200\nseq 200");
  assert.doesNotMatch(small, /Full output:/);
  const grouped = await run("seq 200; seq 200");
  assert.equal(grouped.match(/Full output:/g)?.length, 1);
  const ok = await run('bh check seq 20');
  assert.doesNotMatch(ok, /\n1\n|#!read|log:/);
  assert.match(ok, /^success$/m);
  const okId = ok.match(/\[(\w+)\] .* \$/)[1];
  assert.match(await run(`cat "$bh/${okId}/log"`), /\n2\n3/);
  for (const prefix of ['', 'bh spawn ']) {
    let failure = await run(`${prefix}bh check bash -c 'seq 20; echo stderr >&2; exit 7'`);
    const id = failure.match(prefix ? /\n(\w+)\n/ : /\[(\w+)\] .* \$/)[1];
    if (prefix) failure += await run(`bh wait ${id}`);
    assert.ok(failure.includes(`cat "$bh/${id}/log"`), failure);
    assert.match(failure, /\$\?=7/);
    assert.match(failure, /stderr +\|/);
    assert.doesNotMatch(failure, /log: |15 +\|/);
    assert.ok((await run(`tail -2 "$bh/${id}/log"`)).includes('20\nstderr'));
    assert.ok((await run(`cat "$bh/${id}/log"`)).includes('1\n2\n3\n'));
  }
});

test('progress frames collapse in foreground and background results, not saved logs', async t => {
  const hooks = {};
  let tool;
  install({
    on(key, fn) { hooks[key] = fn; },
    registerTool(def) { tool = def; }, registerMessageRenderer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {},
  }, 'append');
  await hooks.session_start();
  t.after(() => hooks.session_shutdown());
  const run = async input => (await tool.execute('test', { input }, undefined, undefined, { cwd: process.cwd() })).content[0].text;
  const cmd = String.raw`printf 'first\rsecond\r\nthird\rfinal\r'`;
  const fg = await run(cmd);
  assert.doesNotMatch(fg, /Killed on session exit/);
  assert.match(fg, /\nsecond\nfinal\n/);
  assert.ok(fg.endsWith("final\n"));
  assert.doesNotMatch(fg, /\r/);
  assert.ok(fg.includes(` $ ${cmd.slice(0, 20)}…\n`));
  assert.doesNotMatch(await run(`${cmd} | cmp - "$bh/001/log"`), /\$\?=/);
  assert.match(await run("sleep 1"), /\n\[\w+\] [1-9]\d*sec\n$/);
  assert.match(await run('false'), /\$\?=1(?: \d+sec)?\n/);
  const bg = await run(`bh spawn ${cmd}`);
  const id = bg.match(/\n(\w+)\n/)[1];
  const result = [bg, await run(`bh wait ${id}`), ''].join('\n');
  assert.match(result, /\n1:second\n/);
  assert.match(result, /\n2:final\n/);
  assert.doesNotMatch(result, /\r/);
});
test('reload keeps running jobs, scratch files and saved output IDs', { timeout: 5000 }, async t => {
  const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => 'test-reload' } };
  async function start(reason) {
    const hooks = {};
    let tool;
    install({
      on(key, fn) { hooks[key] = fn; },
      getSettings: () => ({}),
      registerTool(def) { tool = def; }, registerMessageRenderer() {},
      getActiveTools: () => [], getAllTools: () => [], setActiveTools() {},
    }, 'append');
    await hooks.session_start({ reason }, ctx);
    return {
      run: async input => (await tool.execute('test', { input }, undefined, undefined, ctx)).content[0].text,
      async user(excludeFromContext) {
        const command = 'cat "$bh/001/log"';
        const { operations } = hooks.user_bash({ command, excludeFromContext }, ctx);
        let output = '';
        const { exitCode } = await operations.exec(command, ctx.cwd, { onData: data => { output += data; } });
        assert.equal(exitCode, 0);
        return output;
      },
      stop: reason => hooks.session_shutdown({ reason }, ctx),
    };
  }
  const first = await start('startup');
  await first.run('echo before');
  assert.equal(await first.user(false), 'before\n');
  const bg = await first.run(`bh spawn bash -c 'while [ ! -f "$tmp/go" ]; do sleep .02; done; echo finished'`);
  const id = bg.match(/\n(\w+)\n/)[1];
  await first.stop('reload');
  const next = await start('reload');
  t.after(() => next.stop('quit'));
  assert.equal(await next.user(true), 'before\n');
  assert.ok((await next.run(':')).includes(`[background]\n[${id}] `));
  await next.run('touch "$tmp/go"');
  await next.run(`bh wait ${id}`);
  assert.match(await next.run(`cat "$bh/${id}/log"`), /finished/);
  assert.match(await next.run('cat "$bh/001/log"'), /before/);
});
test('aborting bh wait leaves the job available for another wait', { timeout: 5000 }, async t => {
  const hooks = {};
  let tool;
  install({
    on(key, fn) { hooks[key] = fn; },
    registerTool(def) { tool = def; }, registerMessageRenderer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {},
  }, 'append');
  await hooks.session_start();
  t.after(() => hooks.session_shutdown());
  const run = (input, signal) => tool.execute('test', { input }, signal, undefined, { cwd: process.cwd() });
  const bg = await run(`bh spawn bash -c 'while [ ! -f "$tmp/go" ]; do sleep 0.05; done'`);
  const id = bg.content[0].text.match(/\n(\w+)\n/)[1];
  const controller = new AbortController();
  const wait = run(`bh wait ${id}`, controller.signal);
  setTimeout(() => controller.abort(), 150);
  await assert.rejects(wait, { name: 'AbortError' });
  assert.ok((await run(':')).content[0].text.includes(`[background]\n[${id}] `));
  await run('touch "$tmp/go"');
  assert.match((await run(`bh wait ${id} && echo waited`)).content[0].text, /\nwaited\n/);
});
test('answer text tolerates silence but aborts repeated output', t => {
  const { emit, count } = stream(t, 'text');
  emit('text_delta', 'Here are the results:');
  t.mock.timers.tick(15000);
  assert.equal(count(), 0);
  emit('text_delta', 'same sentence. '.repeat(80));
  t.mock.timers.tick(1000);
  assert.equal(count(), 1);
});

test('completed answer cancels repetition checks', t => {
  const { emit, count } = stream(t, 'text');
  emit('text_delta', 'abc'.repeat(1000));
  emit('text_end');
  t.mock.timers.tick(15000);
  assert.equal(count(), 0);
});

for (const [size, lines] of [[1024, 6], [2048, 20], [4096, 40], [8192, 90]]) {
  test(`repetition first detected with a full ${size}-character window`, t => {
    const { emit, count } = stream(t);
    const block = Array.from({ length: lines }, (_, j) => `let x${j} = ${j ** 3};\n`).join('');
    const text = block.repeat(Math.ceil(size / block.length)).slice(-size);
    emit('toolcall_delta', text.slice(0, -1));
    t.mock.timers.tick(1000);
    assert.equal(count(), 0);
    emit('toolcall_delta', text.slice(-1));
    t.mock.timers.tick(1000);
    assert.equal(count(), 1);
  });
}

test('repeated arguments abort at the next 1s check, once', t => {
  const { emit, count } = stream(t);
  for (let i = 0; i < 2048; i++) emit('toolcall_delta', '§');
  t.mock.timers.tick(999);
  assert.equal(count(), 0);
  emit('toolcall_delta', '§');
  t.mock.timers.tick(1);
  assert.equal(count(), 1);
  t.mock.timers.tick(60000);
  assert.equal(count(), 1);
});

test('active generation can exceed 60s; silence for 10s aborts', t => {
  const { emit, count } = stream(t);
  for (let i = 0; i < 10; i++) {
    emit('toolcall_delta', Array.from({ length: 100 }, (_, j) => `let x${i}_${j} = ${j ** 3};\n`).join(''));
    t.mock.timers.tick(8000);
  }
  t.mock.timers.tick(1999);
  assert.equal(count(), 0);
  t.mock.timers.tick(1);
  assert.equal(count(), 1);
});

test('completed call cancels both checks', t => {
  const { emit, count } = stream(t);
  emit('toolcall_delta', 'abc'.repeat(1000));
  emit('toolcall_end');
  t.mock.timers.tick(60000);
  assert.equal(count(), 0);
});

test('user prompt includes pending BG output as a purgeable no-op Bash call', { timeout: 5000 }, async t => {
  const hooks = {};
  let tool;
  install({
    on(key, fn) { (hooks[key] ??= []).push(fn); },
    registerTool(def) { tool = def; }, registerMessageRenderer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {}, getFlag: () => '30000',
  }, 'append');
  const user = { role: 'user', content: 'status?', timestamp: 1 };
  const ctx = { cwd: process.cwd(), ui: { setStatus() {} },
    sessionManager: { getBranch: () => [{ type: 'message', message: user }] },
    model: { api: 'openai-responses', provider: 'test', id: 'test' } };
  await hooks.session_start[0]();
  t.after(() => hooks.session_shutdown[0]());
  const send = () => hooks.before_agent_start[0]({ messageType: 'user', prompt: user.content }, ctx);
  const run = input => tool.execute('test', { input }, undefined, undefined, ctx);
  assert.equal(await send(), undefined);
  await run(`bh spawn bash -c 'echo live; while [ ! -f "$tmp/go" ]; do sleep .02; done; sleep .1; echo done'`);
  const { message } = await send();
  assert.match(message.content, /^\[\w+\] \d+sec(?:\n|$)/);
  const messages = [user, { ...message, role: 'custom', timestamp: 2 }];
  const context = async () => (await hooks.context[0]({ messages }, ctx)).messages;
  const result = await context();
  assert.deepEqual(result.map(m => m.role), ['user', 'assistant', 'toolResult']);
  assert.equal(result[1].content[0].arguments.input, ': # background');
  assert.equal(result[1].content[0].id, result[2].toolCallId);
  assert.equal(result[2].content[0].text, message.content);
  await run('touch "$tmp/go"');
  await new Promise(resolve => setTimeout(resolve, 300));
  const completed = await send();
  assert.match(completed.message.content, /^\[\w+\] \$\?=0 \d+sec\n2:done$/);
  assert.equal(await send(), undefined);
  assert.doesNotMatch((await run('true')).content[0].text, /\[background\]/);
  messages.push({ role: 'custom', customType: 'tool-purge', timestamp: 3 });
  assert.ok(!(await context()).some(m => m.role === 'toolResult'));
});
test('only U changes color above 10k and 20k user tokens', async () => {
  const hooks = {};
  install({ on(key, fn) { hooks[key] = fn; }, registerTool() {}, registerMessageRenderer() {},
    getFlag: () => '30000' }, 'append');
  const status = {};
  const ctx = { ui: { theme: { fg: (color, text) => `[${color}:${text}]` },
    setStatus(key, value) { status[key] = value; }, notify() {} } };
  for (const [tokens, label] of [[10000, 'U10k'], [10001, '[warning:U11k]'],
    [20000, '[warning:U20k]'], [20001, '[error:U21k]'], [26000, '[error:U26k]']]) {
    await hooks.context({ messages: [{ role: 'user', content: 'x'.repeat(tokens * 4) }] }, ctx);
    assert.equal(status['conversation-budget'], `${label} A0k`);
  }
});

test('bash results retain their original purge countdown across requests', async () => {
  const hooks = {};
  install({ on(key, fn) { hooks[key] = fn; }, registerTool() {}, registerMessageRenderer() {},
    getFlag: () => '1000' }, 'append');
  const messages = [];
  const status = {};
  const ctx = { sessionManager: { buildSessionProjection: () => ({ messages: [...messages] }) },
    ui: { setStatus(key, value) { status[key] = value; } } };
  async function run(id, output) {
    messages.push({ role: 'assistant', content: [{ type: 'toolCall', name: 'bash', id, arguments: { input: 'echo' } }] });
    const event = { toolName: 'bash', toolCallId: id, content: [{ type: 'text', text: output }], isError: false };
    const result = await hooks.tool_result(event, ctx);
    messages.push({ role: 'toolResult', ...event, ...result });
    return (await hooks.context({ messages: [...messages] }, ctx)).messages;
  }
  const first = await run('a', 'x'.repeat(5000));
  assert.match(first[1].content[0].text, /tool purge in 15 turns.*Save essential findings/);
  assert.deepEqual(Object.values(status), ["U0k A0k", "T2k @15t"]);
  const prefix = structuredClone(first);
  const second = await run('b', 'done');
  assert.deepEqual(second.slice(0, 2), prefix);
  assert.match(second[3].content[0].text, /tool purge in 14 turns/);
  assert.deepEqual(second, messages);
});

test('initial harness transcript stays visible and pinned; purge takes one status snapshot', async t => {
  const hooks = {};
  let tool, render;
  install({
    on(key, fn) { (hooks[key] ??= []).push(fn); },
    registerTool(def) { tool = def; },
    registerMessageRenderer(_, fn) { render = fn; },
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {}, getFlag: () => '30000',
  }, 'append');
  const ctx = { cwd: process.cwd(), sessionManager: { getBranch: () => [] }, ui: { setStatus() {} },
    model: { api: 'openai-responses', provider: 'test', id: 'test' } };
  await hooks.session_start[0]();
  t.after(() => hooks.session_shutdown[0]());
  const { message } = await hooks.before_agent_start[0]({ prompt: 'benchmark/report.py' }, ctx);
  assert.equal(message.display, true);
  assert.match(message.content, /bh quick\nbh view/);
  assert.doesNotMatch(message.content, /bh (search|check|gcheck)\b/);
  assert.match(message.content, /== benchmark\/report.py/);
  assert.match(message.content, /aaed FILE <<'EOF'\n@@1i/);
  assert.doesNotMatch(message.content, /aaed - AI Agent Editor/);
  assert.match(message.content, /^\[001\] .* \$ bh quick/);
  assert.match(message.content, /\[003\] \$ bh summary\n/);
  assert.ok(render(message, { expanded: false }));
  const messages = [{ role: 'user', content: 'benchmark/report.py', timestamp: 1 },
    { ...message, role: 'custom', timestamp: 2 }];
  const context = async () => (await hooks.context[0]({ messages: [...messages] }, ctx)).messages;
  const first = await context();
  assert.deepEqual(first.map(m => m.role), ['user', 'assistant', 'toolResult']);
  assert.deepEqual(first[0], messages[0]);
  assert.equal(first[1].content[0].id, first[2].toolCallId);
  assert.match(first[1].content[0].arguments.input, /^bh quick\n/);
  assert.equal(first[1].content[0].name, 'bash');
  const run = cmd => tool.execute('test', { input: cmd }, undefined, undefined, ctx);
  await run('echo next-step > "$bh/note"');
  await run('echo before-purge');
  messages.push({ role: 'custom', customType: 'tool-purge', timestamp: 3 });
  const after = await context();
  assert.deepEqual(after.slice(0, 3), first);
  assert.match(after[3].content, /exit=0 .*echo before-purge/);
  assert.match(after[3].content, /next-step/);
  await run('echo after-purge');
  assert.deepEqual(await context(), after);
  messages.push({ role: 'custom', customType: 'tool-purge', timestamp: 4 });
  assert.match((await context())[3].content, /echo after-purge/);
  const body = Array.from({ length: 31 }, (_, i) => `line ${i+1}`).join("\n");
  const answer = { role: "assistant", content: [{ type: "text", text: body }], timestamp: 5 };
  ctx.sessionManager.getBranch = () => [{ type: "message", id: "abc123", message: answer }];
  messages.push(structuredClone(answer), { role: "custom", customType: "tool-purge", timestamp: 6 });
  assert.match((await context())[3].content[0].text, /line 3\n… .*cat "\$bh\/chat\/abc123"\nline 27/);
  assert.ok((await run('cat "$bh/chat/abc123"')).content[0].text.includes(body));
  ctx.sessionManager.getBranch = () => [];
  assert.match((await run('test ! -e "$bh/chat/abc123" && echo gone')).content[0].text, /\ngone\n/);
});

test('long user input is auto-read once in context and expires with manual or automatic purge', async t => {
  const hooks = {}, status = {};
  let tool;
  install({
    on(key, fn) { (hooks[key] ??= []).push(fn); },
    registerTool(def) { tool = def; }, registerMessageRenderer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {}, getFlag: () => '100',
  }, 'append');
  const text = Array.from({ length: 201 }, (_, i) => `row ${i+1}`).join('\n');
  const image = { type: 'image', data: 'AA==', mimeType: 'image/png' };
  const user = { role: 'user', timestamp: 1, content: [{ type: 'text', text }, image] };
  const branch = [{ type: 'message', id: 'abc123', message: user }];
  const ctx = { cwd: process.cwd(), sessionManager: { getBranch: () => branch },
    ui: { setStatus(k, v) { status[k] = v; } }, model: { api: 'openai-responses', provider: 'test', id: 'test' } };
  await hooks.session_start[0]();
  t.after(() => hooks.session_shutdown[0]());
  const context = async (...rest) => (await hooks.context[0]({ messages: [structuredClone(user), ...rest] }, ctx)).messages;
  const first = await context();
  assert.deepEqual(first.map(m => m.role), ['user', 'assistant', 'toolResult']);
  assert.match(first[0].content[0].text, /row 100\n… .*cat "\$bh\/chat\/abc123".*\nrow 102/);
  assert.deepEqual(first[0].content[1], image);
  assert.equal(first[1].content[0].arguments.input, 'cat "$bh/chat/abc123"');
  assert.equal(first[1].content[0].id, first[2].toolCallId);
  assert.equal(first[2].content[0].text, text);
  assert.deepEqual(await context(), first);
  const turns = Array.from({ length: 15 }, (_, i) => ({ role: 'assistant', timestamp: i+2, content: [{ type: 'text', text: 'ok' }] }));
  for (const rest of [turns, [{ role: 'custom', customType: 'tool-purge', timestamp: 20 }]]) {
    const after = await context(...rest);
    assert.deepEqual(after[0], first[0]);
    assert.ok(!after.some(m => m.role === 'toolResult'));
    assert.match(status['tool-budget'], /^T0k/);
  }
  const read = await tool.execute('test', { input: 'cat "$bh/chat/abc123"' }, undefined, undefined, ctx);
  assert.match(read.content[0].text, /row 101/);
  user.content = 'x'.repeat(104000);
  assert.equal((await context())[2].content[0].text, user.content);
  assert.equal(status['conversation-budget'], 'U4k A0k');
  assert.match(status['tool-budget'], /^T27k/);
  branch.push({ type: 'compaction' });
  assert.equal((await context()).length, 1);
});

test('shared memo: opt in, Bash and editor changes, purge, resume', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bh-memo-'));
  t.after(() => rmSync(dir, { recursive: true }));
  t.mock.property(process, 'env', { ...process.env, PI_CODING_AGENT_DIR: dir, HERDR_PANE_ID: '' });
  const file = join(dir, 'test.md');
  const hooks = {}, messages = [], tools = {};
  const ctx = { cwd: dir, ui: { setStatus() {}, notify() {} }, waitForIdle() {},
    sessionManager: { getSessionId: () => 'memo-reload', getSessionFile: () => join(dir, 'test.jsonl'), getBranch: () => messages.map(m => m.role === "user" ? { type: "message", message: m } : ({ ...m, type: "custom_message" })),
      buildSessionProjection: () => ({ messages }) } };
  harness({
    on(key, fn) {
      if (key !== 'before_agent_start' || !hooks[key]) hooks[key] = fn;
    },
    registerTool(def) { tools[def.name] = def; },
    registerCommand(_, command) { hooks.command = command; }, registerFlag() {},
    registerMessageRenderer() {}, registerMarkdownTransformer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {}, getFlag: () => '30000',
    sendMessage(m) { messages.push({ ...m, role: 'custom', timestamp: Date.now() }); },
  });
  await hooks.session_start({}, ctx);
  t.after(() => hooks.session_shutdown({}, ctx));
  const context = async () => (await hooks.context({ messages: [...messages] }, ctx)).messages
    .filter(m => m.customType === 'bh-memo').map(m => m.content);
  const run = async input => {
    const result = await tools.bash.execute('test', { input }, undefined, undefined, ctx);
    const changed = hooks.tool_result({ ...result, toolName: 'bash' }, ctx);
    return (changed ?? result).content[0].text;
  };
  assert.deepEqual(await context(), []);
  await hooks.command.handler('memo', ctx);
  const initial = await context();
  assert.match(initial[0], /Shared memo: \$bh\/memo/);
  writeFileSync(file, 'one\ntwo\nthree\n');
  assert.match(await run('cat "$bh/memo"'), /one\ntwo\nthree[\s\S]*\[memo\]\n\+1:one\n\+2:two\n\+3:three/);
  assert.doesNotMatch(await run('true'), /\[memo\]/);
  assert.match(await run('aaed "$bh/memo" <<\'EOF\'\n@@2c\nchanged\nEOF'), /\[memo\]\n-2:two\n\+2:changed/);
  assert.equal(readFileSync(file, 'utf8'), 'one\nchanged\nthree\n');
  assert.deepEqual(await context(), initial);
  await hooks.command.handler('purge', ctx);
  const after = await context();
  assert.equal(after.length, 1);
  assert.match(after[0], /1:one\n2:changed\n3:three/);
  await hooks.session_shutdown({}, ctx);
  writeFileSync(file, 'resumed\n');
  await hooks.session_start({ reason: 'resume' }, ctx);
  assert.match((await context())[0], /1:resumed/);
  assert.match(await run('cat "$bh/memo"'), /\nresumed/);
  messages.push({ role: 'user', content: 'hello', timestamp: Date.now() });
  const send = () => hooks.before_agent_start({ messageType: 'user', prompt: 'hello' }, ctx);
  writeFileSync(file, 'resumed\nnew\n');
  assert.equal((await send()).message.content, '[memo]\n+2:new');
  assert.equal(await send(), undefined);
  assert.doesNotMatch(await run('true'), /\[memo\]/);
  const pinned = await context();
  await hooks.session_shutdown({ reason: 'reload' }, ctx);
  await hooks.session_start({ reason: 'reload' }, ctx);
  assert.equal(await send(), undefined);
  assert.deepEqual(await context(), pinned);
  await hooks.session_shutdown({ reason: 'reload' }, ctx);
  writeFileSync(file, 'resumed\nnew\nwhile reloading\n');
  await hooks.session_start({ reason: 'reload' }, ctx);
  assert.equal((await send()).message.content, '[memo]\n+3:while reloading');
  assert.doesNotMatch(await run('true'), /\[memo\]/);
});

test('final report opens saved output only in the TUI, without executing answer text', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bh-report-'));
  t.after(() => rmSync(dir, { recursive: true }));
  t.mock.property(process, 'env', { ...process.env, PI_CODING_AGENT_DIR: dir });
  const hooks = {}, tools = {};
  harness({
    on(key, fn) { hooks[key] = fn; }, registerTool(def) { tools[def.name] = def; },
    registerCommand(_, command) { hooks.command = command; }, registerFlag() {},
    registerMessageRenderer() {}, registerMarkdownTransformer(fn) { hooks.markdown = fn; },
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {}, getFlag: () => '30000',
  });
  const answer = { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'done\n#!bash report N' }] };
  const opened = Promise.withResolvers();
  let count = 0, closed = false;
  const ctx = { cwd: dir, hasUI: true, sessionManager: { buildSessionProjection: () => ({ messages: [answer] }) },
    ui: { setStatus() {}, custom(factory, options) {
      count++;
      assert.equal(options.overlay, true);
      opened.resolve(factory({ terminal: { rows: 6 }, requestRender() {} }, { fg: (_, s) => s }, {}, () => { closed = true; }));
    } } };
  await hooks.session_start({}, ctx);
  t.after(() => hooks.session_shutdown({}, ctx));
  writeFileSync(join(dir, 'input'), '+visible only here\n2\n3\n4\n5\n6\n');
  const result = await tools.bash.execute('test', { input: 'cat input > "$bh/report-N"' }, undefined, undefined, ctx);
  assert.doesNotMatch(JSON.stringify(result), /visible only here/);
  assert.equal(hooks.markdown(answer.content[0].text, {}), 'done\n`/bh report N`');
  hooks.agent_settled({ aborted: false }, ctx);
  const overlay = await opened.promise;
  assert.equal(overlay.render(80)[1], '+visible only here');
  overlay.handleInput('j');
  assert.equal(overlay.render(80)[1], '2');
  overlay.handleInput('q');
  assert.ok(closed);
  answer.content[0].text = '#!bash report N\nother text';
  hooks.agent_settled({ aborted: false }, ctx);
  await hooks.command.handler('report N', ctx);
  assert.equal(count, 2);
});
