import { Container, Text } from '@earendil-works/pi-tui';
import assert from 'node:assert/strict';
import test from 'node:test';
import { validateToolArguments } from '@earendil-works/pi-ai';
import harness, { install } from '../index.ts';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('/bh cache reports weighted input usage and skips empty turns', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bh-cache-'));
  t.after(() => rmSync(dir, { recursive: true }));
  t.mock.property(process, 'env', { ...process.env, PI_CODING_AGENT_DIR: dir });
  let command;
  harness({
    on() {}, registerTool() {}, registerMessageRenderer() {}, registerCommand(_, cmd) { command = cmd; },
    registerFlag() {}, getFlag() {}, registerMarkdownTransformer() {},
  });
  const turn = (input, cacheRead, cacheWrite = 0) => ({
    type: 'message', message: { role: 'assistant', usage: { input, cacheRead, cacheWrite, output: 500 } },
  });
  const branch = [{ type: 'message', message: { role: 'user' } }, turn(0, 0)];
  const show = () => command.handler('cache', { sessionManager: { getBranch: () => branch }, ui: { notify: s => s } });
  return (async () => {
    assert.match(await show(), /No input usage/);
    branch.push(turn(80, 0, 20), turn(20, 180), turn(0, 0));
    assert.equal(await show(), 'Last: 180/200 input cached (90.0%) · 20 uncached\nBranch (2): 180/300 input cached (60.0%) · 120 uncached');
  })();
});

test('prefetch freezes the transcript for one continuation, not the editor or the live chat', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bh-prefetch-'));
  t.after(() => rmSync(dir, { recursive: true }));
  t.mock.property(process, 'env', { ...process.env, PI_CODING_AGENT_DIR: dir });
  const hooks = {};
  harness({
    on(key, fn) { hooks[key] = fn; }, registerTool() {}, registerMessageRenderer() {},
    registerCommand(_, command) { hooks.command = command; }, registerFlag() {}, getFlag() {}, registerMarkdownTransformer() {},
  });
  const doc = new Container(), chat = new Container(), editor = new Text('input', 0, 0);
  doc.children = [new Container(), new Container(), chat];
  const tui = { children: [doc, editor] };
  let widget, working, input, draft = '';
  const ctx = {
    mode: 'tui', hasPendingMessages: () => false,
    ui: {
      notify() {},
      onTerminalInput(fn) { input = fn; return () => { input = undefined; }; },
      getEditorText() { return draft; },
      setWorkingVisible(v) { working = v; },
      setWidget(_, factory) {
        widget?.dispose?.();
        widget = factory?.(tui, { fg: (_, s) => s });
      },
    },
  };
  const user = () => hooks.message_start({ message: { role: 'user' } });
  const stop = (outcome = 'completed') => hooks.agent_before_settle({
    outcome, entries: [], context: { canContinue: false, contextMessages: [
      { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'report' }] },
    ] },
  }, ctx);
  user();
  assert.equal(stop(), undefined);
  await hooks.command.handler('prefetch on', ctx);
  chat.addChild(new Text('report', 0, 0));
  const entry = stop().entries[0];
  assert.equal(entry.customType, 'bh-prefetch');
  const pending = [
    { role: 'assistant', content: 'A' },
    { role: 'custom', customType: entry.customType, content: entry.content },
    { role: 'assistant', content: 'B' },
  ];
  const project = async messages => (await hooks.context({ messages }, ctx)).messages;
  assert.deepEqual(await project(pending), pending);
  const reply = { role: 'user', content: 'それで', timestamp: 42 };
  const next = { role: 'user', content: '続き', timestamp: 43 };
  const sent = await project([...pending, reply, next]);
  assert.deepEqual(sent.slice(0, 3), pending);
  assert.equal(sent[3].customType, 'bh-prefetch-end');
  assert.match(sent[3].content, /BEFORE prefetch/);
  assert.deepEqual(sent.slice(4), [reply, next]);
  assert.deepEqual(await project([reply]), [reply]);
  assert.equal(working, false);
  chat.addChild(new Text('hidden', 0, 0));
  assert.match(widget.render(80)[0], /Prefetch 中/);
  assert.equal(stop(), undefined);
  hooks.agent_settled({ aborted: false }, ctx);
  assert.match(widget.render(80)[0], /Prefetch 完了/);
  assert.match(doc.render(80).join(''), /report/);
  assert.doesNotMatch(doc.render(40).join(''), /hidden/);
  assert.equal(tui.children[1], editor);
  hooks.input({ source: 'interactive' });
  assert.equal(working, true);
  assert.match(doc.render(40).join(''), /hidden/);
  assert.equal(stop(), undefined);
  assert.equal(input, undefined);
  user();
  const clicked = stop().entries[0];
  hooks.agent_settled({ aborted: false }, ctx);
  assert.match(widget.render(80)[0], /クリック/);
  assert.equal(widget.handleMouse({ type: 'click', button: 'right' }), undefined);
  assert.equal(widget.handleMouse({ type: 'press', button: 'left' }).handled, true);
  assert.notEqual(doc.children[2], chat);
  assert.equal(widget.handleMouse({ type: 'click', button: 'left' }).handled, true);
  assert.equal(doc.children[2], chat);
  assert.equal(input, undefined);
  const visible = [{ ...pending[1], details: clicked.details }, pending[2], reply];
  assert.deepEqual(await project(visible), visible);
  user();
  stop();
  draft = 'reply';
  assert.equal(input('\r'), undefined);
  draft = '';
  assert.equal(input('a'), undefined);
  assert.deepEqual(input('\r'), { consume: true });
  assert.equal(widget, undefined);
  assert.equal(doc.children[2], chat);
  user();
  assert.equal(stop().continue, true);
  hooks.agent_settled({ aborted: true }, ctx);
  assert.equal(doc.children[2], chat);
  user();
  assert.equal(stop().continue, true);
  await hooks.command.handler('prefetch off', ctx);
  assert.equal(widget, undefined);
  assert.equal(doc.children[2], chat);
  assert.equal(stop(), undefined);
});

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

test('timed match: only report remaining time after ten seconds per notice', t => {
  const dir = mkdtempSync(join(tmpdir(), 'bh-clock-'));
  t.after(() => rmSync(dir, { recursive: true }));
  t.mock.property(process, 'env', { ...process.env, PI_CODING_AGENT_DIR: dir, BH_MATCH_DEADLINE_MS: '135000' });
  writeFileSync(join(dir, 'bash-harness.json'), JSON.stringify({ toolCutoff: false, afk: false }));
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const hooks = {};
  harness({
    on(key, fn) { hooks[key] = fn; }, registerTool() {}, registerMessageRenderer() {},
    registerCommand() {}, registerFlag() {}, getFlag() {}, registerMarkdownTransformer() {},
  });
  const bash = ms => {
    now = ms;
    return hooks.tool_result({ toolName: 'bash', toolCallId: 'id', content: [{ type: 'text', text: 'ok' }] })?.content[0].text;
  };
  assert.equal(bash(9999), undefined);
  assert.equal(bash(10000), 'ok\n[time left: 125s]');
  assert.equal(bash(19999), undefined);
  assert.equal(bash(32700), 'ok\n[time left: 103s]');
  assert.equal(bash(40000), undefined);
  assert.equal(bash(134900), 'ok\n[time left: 1s]');
  assert.equal(bash(135000), undefined);
});

for (const startup of [false, true]) test(`AFK startup=${startup}: same wait without completion retries`, async t => {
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
  const prompt = () => hooks.before_agent_start({ systemPrompt: `<project_context>
Keep project rules.
</project_context>
<skills>
The following skills provide specialized instructions for specific tasks.
<available_skills>example</available_skills>
</skills>
<model>
Keep model identity.
</model>` }).systemPrompt;
  const initial = prompt();
  assert.equal(initial.includes('<skills>'), !startup);
  const boost = /V-model|map each requirement|Extend existing functions/;
  assert.doesNotMatch(initial, boost);
  assert.doesNotMatch(initial, /No one is available|bh log|bh history/);
  assert.doesNotMatch(initial, /bh spawn 'pytest -q'|A range end \+N/);
  assert.match(initial, /After 60s/);
  assert.doesNotMatch(initial, /AFK_TASK_DONE/);
  const command = args => hooks.command.handler(args, { ui: { notify() {} } });
  await command('boostthink on');
  assert.match(prompt(), /Plan checks first \(V-model\).*?\n- Before editing, map each requirement.*?\n- Extend existing functions/);
  await command('boostthink off');
  assert.equal(prompt(), initial);
  const project = async (messages = []) => (await hooks.context({ messages }, {})).messages;
  assert.deepEqual(await project(), []);
  await toggle('on');
  assert.match(prompt(), /After 60s/);
  assert.doesNotMatch(prompt(), /No one is available/);
  assert.doesNotMatch(prompt(), /<skills>|available_skills/);
  assert.match(prompt(), /Keep project rules\.[\s\S]*Keep model identity\./);
  assert.equal(bash()?.content[0].text ?? 'ok', 'ok');
  assert.equal(stop('Done'), undefined);
  assert.equal(stop('Incomplete'), undefined);
  assert.deepEqual(await project(), []);
  await command('config afk off');
  assert.match(prompt(), /After 60s/);
  assert.match(prompt(), /<available_skills>example/);
  assert.doesNotMatch(prompt(), /No one is available/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'bash-harness.json'), 'utf8')).afk, false);
});
test('tool guide has no workflow policy; --less adds exactly one line', () => {
  let less = false;
  const hooks = {};
  install({
    getFlag: name => name === 'less' && less,
    on(key, fn) { hooks[key] = fn; }, registerTool() {}, registerMessageRenderer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {},
  }, 'append');
  const { systemPrompt } = hooks.before_agent_start({ systemPrompt: `<rules>
- Be concise in your responses
- Show file paths clearly when working with files
</rules>
<skills>
Use bash to load a skill's file when the task matches its description.
</skills>` });
  assert.match(systemPrompt, /Use bash to load a matching skill's file unless its contents are already in context\./);
  assert.doesNotMatch(systemPrompt, /when the task matches its description/);
  assert.ok(systemPrompt.includes(`<rules>
- Be concise in your responses
</rules>`));
  assert.doesNotMatch(systemPrompt, /\[afk\]|V-model/);
  assert.match(systemPrompt, /After 60s/);
  const guide = () => hooks.before_agent_start({ systemPrompt: '' }).systemPrompt;
  const base = guide();
  assert.doesNotMatch(base, /Done is better|Less is more/);
  less = true;
  assert.equal(guide(), base + '\nDone is better than perfect. Less is more.');
  assert.doesNotMatch(systemPrompt, /bh keyword/);
  assert.match(systemPrompt, /bh view -k REGEX/);
  assert.match(systemPrompt, /all @@ addresses match the ORIGINAL file/);
  assert.match(systemPrompt, /ONE command[\s\S]*ONE Bash tool call[\s\S]*Batch ALL/);
  assert.ok(systemPrompt.includes('@@/start/,/end/c'));
  assert.doesNotMatch(systemPrompt, /bh check/);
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
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const hooks = {};
  const sendMessage = t.mock.fn();
  const { retryIdle } = install({ on(key, fn) { hooks[key] = fn; }, sendMessage, registerTool() {}, registerMessageRenderer() {} }, 'append');
  const status = {};
  const ctx = { hasUI: true, abort: t.mock.fn(), ui: { notify() {}, setStatus(k, v) { status[k] = v; } } };
  const emit = (type, delta) => hooks.message_update({
    assistantMessageEvent: { type, contentIndex: 0, delta,
      partial: { content: [{ type: 'toolCall', name: 'bash' }] } },
  }, ctx);
  emit(kind + '_start');
  return { emit, status, retryIdle, sendMessage, count: () => ctx.abort.mock.callCount() };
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
  assert.ok(result.content[0].text.includes([' $ aaed test_durations.py', clipped('-2 2'), '--',
    clipped(' 1 1'), clipped('+2 a'), '... 2 lines', clipped('+5 d'), clipped(' 6 3')].join('\n')));
  const run = async cmd => (await tool.execute('test', { input: cmd }, undefined, undefined, { cwd: process.cwd() })).content[0].text;
  const full = await run(`${input}\nbh view ./test_durations.py`);
  assert.match(full, /\] \$ aaed test_durations\.py\n-2 2 {20}\|\n\[\w+\] \$ bh view /);
  assert.match(full, /1 1\n2 a\n3 b\n4 c\n5 d\n6 3/);
  const id = full.match(/\[(\w+)\] \$ aaed/)[1];
  assert.match(await run(`cat "$tmp/${id}/log"`), /\+2 a/);
  assert.match(await run(`${input}\nbh view test_durations.py:1-2`), /\+2 a/);
  assert.match(await run(`${input}\nbh view test_durations.py`), /\+2 a[\s\S]*unchanged, already read/);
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
  assert.ok(replacement.endsWith(' 1 abcdefghijklmnopqrstu|\n*2 a long replacement that must not be clipped\n*3 second\n*4 third\n'));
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
  assert.match(result, /100\n… \[Full output: cat "\$tmp\/001\/log"\]\n79901\n/);
  assert.ok((await run('rg "^" "$tmp/001/log"')).includes('\n40000\n'));
  assert.ok((await run('cat "$tmp/001/log"')).includes('\n40000\n'));
  assert.match(await run('bh history "seq 80000"'), /\[001\] exit=0 .*lines=80000 seq 80000/);
  assert.match(await run('{ seq 201; false; }'), /100\n… \[Full output: .*?\n102\n/);
  assert.match(await run("printf '%16001s' x"), /Full output: .*?\n +x\n/);
  const view = await run('bh view --full "$tmp/001/log"');
  assert.ok(view.includes('\n40000 40000\n') && view.includes('\n80000 80000\n'));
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
  assert.match(await run(`cat "$tmp/${okId}/log"`), /\n2\n3/);
  for (const prefix of ['', 'bh spawn ']) {
    let failure = await run(`${prefix}bh check bash -c 'seq 20; echo stderr >&2; exit 7'`);
    const id = failure.match(prefix ? /\n(\w+)\n/ : /\[(\w+)\] .* \$/)[1];
    if (prefix) failure += await run(`bh wait ${id}`);
    assert.match(failure, /\$\?=7/);
    if (prefix) {
      assert.match(failure, /17 +\|[\s\S]*stderr +\|/);
      assert.doesNotMatch(failure, /16 +\||cat "\$tmp/);
    } else {
      assert.ok(failure.includes(`cat "$tmp/${id}/log"`), failure);
      assert.match(failure, /stderr +\|/);
      assert.doesNotMatch(failure, /log: |15 +\|/);
    }
    assert.ok((await run(`bh log ${id} '^2$'`)).includes('2:2\n17\n18\n19\n20\nstderr'));
    assert.ok((await run(`tail -2 "$tmp/${id}/log"`)).includes('20\nstderr'));
    assert.ok((await run(`cat "$tmp/${id}/log"`)).includes('1\n2\n3\n'));
  }
});

test('background notices collapse progress frames and show only the last five lines once', async t => {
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
  assert.doesNotMatch(await run(`${cmd} | cmp - "$tmp/001/log"`), /\$\?=/);
  const frames = await run(String.raw`printf 'start\r\r50%%\r100%%\r\r\n\r\nend\r\r'`);
  assert.ok(frames.endsWith('100%\n\nend\n'));
  assert.match(await run("sleep 1"), /\n\[\w+\] [1-9]\d*sec\n$/);
  assert.match(await run('false'), /\$\?=1(?: \d+sec)?\n/);
  const bg = await run(`bh spawn ${cmd}`);
  const id = bg.match(/\n(\w+)\n/)[1];
  const result = [bg, await run(`bh wait ${id}`), ''].join('\n');
  assert.match(result, /second\nfinal\n/);
  assert.doesNotMatch(result, /\r/);
  const seq = await run('bh spawn seq 9');
  const notice = seq + await run(`bh wait ${seq.match(/\n(\w+)\n/)[1]}`);
  assert.match(notice, /\$\?=0 \d+sec\n5\n6\n7\n8\n9/);
  assert.doesNotMatch(await run(':'), /\[background\]/);
  assert.match(await run(`cat "$tmp/${id}/log"`), /\nsecond\nfinal\n/);
  const launch = await run(`bh spawn bash -c 'while [ ! -f "$tmp/ready" ]; do sleep .02; done; printf "same\\nsame\\nlast\\n"'`);
  const logId = launch.match(/\n(\w+)\n/)[1];
  const read = await run(`touch "$tmp/ready"\nbh wait ${logId}\nhead -1 "$tmp/${logId}/log"\ntail -1 "$tmp/${logId}/log"`);
  assert.match(read, /\nsame\n/);
  assert.match(read, /\nlast\n/);
  assert.match(read, /\[background\]\n\[\w+\] \$\?=0 \d+sec\nsame\nsame\nlast$/);
  assert.match(await run(`cat "$tmp/${logId}/log"`), /\nsame\nsame\nlast\n/);
});
test('reload keeps running jobs, scratch files and saved output IDs', { timeout: 5000 }, async t => {
  const notices = [];
  const ctx = { cwd: process.cwd(), sessionManager: { getSessionId: () => 'test-reload' },
    hasUI: true, ui: { notify: (...args) => notices.push(args) } };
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
        const command = 'cat "$tmp/001/log"';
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
  await t.waitFor(() => assert.equal(notices.length, 1));
  assert.match(notices[0][0], new RegExp(`^BG \\[${id}\\] \\$\\?=0 \\d+s$`));
  assert.equal(notices[0][1], 'info');
  await next.run(`bh wait ${id}`);
  assert.match(await next.run(`cat "$tmp/${id}/log"`), /finished/);
  assert.match(await next.run('cat "$tmp/001/log"'), /before/);
  const failed = await next.run("bh spawn 'sleep .1; exit 7'");
  const failedId = failed.match(/\n(\w+)\n/)[1];
  await t.waitFor(() => assert.equal(notices.length, 2));
  assert.match(notices[1][0], new RegExp(`^BG \\[${failedId}\\] \\$\\?=7 \\d+s$`));
  assert.equal(notices[1][1], 'warning');
  assert.ok((await next.run(':')).includes(`[${failedId}] $?=7`));
});
test('/bh wait wakes once after the selected jobs, unless cancelled', async t => {
  const hooks = {}, messages = [];
  let tool;
  const actions = install({
    on(key, fn) { hooks[key] = fn; },
    registerTool(def) { tool = def; }, registerMessageRenderer() {},
    getActiveTools: () => [], getAllTools: () => [], setActiveTools() {},
    sendMessage(...args) { messages.push(args); },
  }, 'append');
  const ctx = { cwd: process.cwd(), hasUI: true, ui: { notify() {} } };
  await hooks.session_start({}, ctx);
  t.after(() => hooks.session_shutdown({}, ctx));
  const run = async input => (await tool.execute('test', { input }, undefined, undefined, ctx)).content[0].text;
  const spawn = async (name, exit) => (await run(`bh spawn 'while [ ! -f "$tmp/${name}" ]; do sleep .02; done; exit ${exit}'`)).match(/\n(\w+)\n/)[1];
  actions.wait(ctx, false);
  const a = await spawn('a', 0);
  const b = await spawn('b', 7);
  actions.wait(ctx, false);
  const c = await spawn('c', 0);
  await run(`touch "$tmp/a"; bh wait ${a}`);
  assert.equal(messages.length, 0);
  await run('touch "$tmp/b"');
  await t.waitFor(() => assert.equal(messages.length, 1));
  assert.ok(messages[0][0].content.includes(`[${a}] exit=0, [${b}] exit=7`));
  assert.deepEqual(messages[0][1], { triggerTurn: true, deliverAs: 'followUp' });
  actions.wait(ctx, false);
  actions.wait(ctx, true);
  await run(`touch "$tmp/c"; bh wait ${c}`);
  actions.wait(ctx, false);
  assert.equal(messages.length, 1);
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

test('Bash shows elapsed silence, resets on data and clears on completion', t => {
  const { emit, status, count } = stream(t);
  t.mock.timers.tick(9999);
  assert.equal(status['bh-idle-0'], undefined);
  t.mock.timers.tick(1);
  assert.equal(status['bh-idle-0'], 'Bash args idle 10s');
  emit('toolcall_delta', '');
  t.mock.timers.tick(1000);
  assert.equal(status['bh-idle-0'], 'Bash args idle 11s');
  emit('toolcall_delta', 'echo');
  assert.equal(status['bh-idle-0'], undefined);
  t.mock.timers.tick(10000);
  assert.equal(status['bh-idle-0'], 'Bash args idle 10s');
  emit('toolcall_end');
  t.mock.timers.tick(300000);
  assert.equal(status['bh-idle-0'], undefined);
  assert.equal(count(), 0);
});

test('Bash retries only timed-out calls, at most three times', t => {
  const { emit, retryIdle, sendMessage, count } = stream(t);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) emit('toolcall_start');
    t.mock.timers.tick(600000);
    assert.equal(count(), attempt + 1);
    assert.equal(retryIdle(true), attempt < 3);
  }
  assert.equal(sendMessage.mock.callCount(), 3);
  assert.deepEqual(sendMessage.mock.calls[0].arguments[1], { triggerTurn: true });
  assert.equal(retryIdle(true), false);
});

test('Bash times out after 10 minutes since last argument data', t => {
  const { emit, count, status } = stream(t);
  for (let i = 0; i < 10; i++) {
    emit('toolcall_delta', Array.from({ length: 100 }, (_, j) => `let x${i}_${j} = ${j ** 3};\n`).join(''));
    t.mock.timers.tick(8000);
  }
  t.mock.timers.tick(591999);
  assert.equal(count(), 0);
  t.mock.timers.tick(1);
  assert.equal(count(), 1);
  assert.equal(status['bh-idle-0'], undefined);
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
  assert.match(message.content, /^\[\w+\] \d+sec$/);
  const messages = [user, { ...message, role: 'custom', timestamp: 2 }];
  const context = async () => (await hooks.context[0]({ messages }, ctx)).messages.slice(4);
  const result = await context();
  assert.deepEqual(result.map(m => m.role), ['user', 'assistant', 'toolResult']);
  assert.equal(result[1].content[0].arguments.input, ': # background');
  assert.equal(result[1].content[0].id, result[2].toolCallId);
  assert.equal(result[2].content[0].text, message.content);
  await run('touch "$tmp/go"');
  await new Promise(resolve => setTimeout(resolve, 300));
  const completed = await send();
  assert.match(completed.message.content, /^\[\w+\] \$\?=0 \d+sec\nlive\ndone$/);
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
  assert.equal(second[3].content[0].text, 'done\n[tool purge in 14 turns]');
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
  const { message } = await hooks.before_agent_start[0]({ prompt: 'benchmark/report.py test/a.ts box.go item.rs ignored.txt' }, ctx);
  assert.match(message.details.input, /^bh summary benchmark\/report\.py/);
  assert.equal(message.display, true);
  assert.match(message.content, /^Possibly relevant files:$/m);
  assert.doesNotMatch(message.content, /bh (quick|summary|view)|== benchmark/);
  assert.match(message.content, /^(benchmark\/report\.py|\d+ matches for report\.py)$/m);
  assert.doesNotMatch(message.content, /== benchmark\/report\.py/);
  assert.ok(message.content.length <= 4000);
  const snapshot = await hooks.before_agent_start[0]({ prompt: 'zznonexistentword' }, ctx);
  assert.equal(snapshot, undefined);
  assert.ok(render(message, { expanded: false }));
  const messages = [{ role: 'user', content: 'benchmark/report.py', timestamp: 1 },
    { ...message, role: 'custom', timestamp: 2 }];
  const projected = async messages => (await hooks.context[0]({ messages }, ctx)).messages;
  const context = async () => (await projected(messages)).slice(4);
  const example = (await projected(messages)).slice(0, 4);
  assert.deepEqual(example.map(m => m.role), ['assistant', 'toolResult', 'assistant', 'toolResult']);
  const call = example[0].content[0];
  assert.equal(call.id, example[1].toolCallId);
  assert.equal(call.name, 'bash');
  assert.match(call.arguments.input, /mkdir .*instruction[\s\S]*bh view -k[\s\S]*@@\/\^def greet/);
  assert.match(example[1].content[0].text, /\*1 def greet[\s\S]*Hello, BH!$/);
  const ls = example[2].content[0];
  assert.equal(ls.name, 'bash');
  assert.notEqual(ls.id, call.id);
  assert.equal(ls.id, example[3].toolCallId);
  assert.equal(ls.arguments.input, 'cd "$tmp"\nls');
  assert.match(example[3].content[0].text, /\[008\] \$tmp \$ cd "\$tmp"\n\[009\] \$ ls\n001\n[\s\S]*\ninstruction$/);
  assert.deepEqual((await projected([{ role: 'user', content: 'unrelated', timestamp: 7 }])).slice(0, 4), example);
  assert.deepEqual(await projected([]), []);
  const other = await hooks.context[0]({ messages }, { ...ctx, model: { ...ctx.model, api: 'anthropic-messages' } });
  assert.equal(other.messages[0].role, 'user');
  const first = await context();
  assert.deepEqual(first.map(m => m.role), ['user', 'assistant', 'toolResult']);
  assert.deepEqual(first[0], messages[0]);
  assert.equal(first[1].content[0].id, first[2].toolCallId);
  assert.equal(first[1].content[0].arguments.input, message.details.input);
  assert.equal(first[1].content[0].name, 'bash');
  const run = cmd => tool.execute('test', { input: cmd }, undefined, undefined, ctx);
  const check = await run('cat "$tmp/instruction/hello.py" "$tmp/007/log"; wc -l < "$tmp/instruction/gh"');
  assert.match(check.content[0].text, /assert greet\("BH"\)[\s\S]*Hello, BH!\n[1-9]\d*/);
  await run('echo next-step > "$tmp/note"');
  await run(`printf 'skip\\noriginal\\nend\\n' > "$tmp/sample.ts"
bh view --store "$tmp/sample.ts:2-2"
bh view --store "$tmp/sample.ts:2-2"
printf 'skip\\nnew-value\\nend\\n' > "$tmp/sample.ts"`);
  await run(`cat >> "$tmp/bashrc" <<'HOOK'
echo called >> "$tmp/hook-count"
echo "hook-count: $(wc -l < "$tmp/hook-count" | tr -d ' ')"
bh view "$tmp/sample.ts:2" | grep '^2 ' | sed 's/^/hook-read:/'
HOOK`);
  ctx.sessionManager.buildSessionProjection = () => ({ messages: [
    { role: 'assistant', content: [{ type: 'toolCall', name: 'bash', id: 'probe', arguments: { input: 'echo' } }] },
  ] });
  const notice = async () => (await hooks.tool_result[0]({ toolName: 'bash', toolCallId: 'probe',
    content: [{ type: 'text', text: 'x'.repeat(125000) }] }, ctx)).content[0].text;
  assert.match(await notice(), /tool purge .*Queue bh view .*echo 'bh view a.rb:3-10'/s);
  assert.doesNotMatch(await notice(), /Queue bh view|Save essential/);
  await run(`echo 'echo changed-hook' >> "$tmp/bashrc"`);
  assert.doesNotMatch(await notice(), /Queue bh view|changed-hook/);
  await run('echo before-purge');
  messages.push({ role: 'custom', customType: 'tool-purge', timestamp: 3 });
  const after = await context();
  assert.deepEqual((await projected(messages)).slice(0, 4), example);
  assert.deepEqual(after.slice(0, 3), first);
  assert.match(after[3].content, /exit=0 .*echo before-purge/);
  assert.match(after[3].content, /next-step/);
  assert.match(after[3].content, /hook-count: 1\b/);
  assert.match(after[3].content, /echo changed-hook\nchanged-hook\n+\[\$tmp\/bashrc empty\]/);
  assert.match((await run('test ! -s "$tmp/bashrc" && echo cleared')).content[0].text, /\ncleared/);
  assert.match(after[3].content, /hook-read:2 new-value/);
  assert.equal(after[3].content.match(/^2 new-value$/gm)?.length, 1);
  assert.doesNotMatch(after[3].content, /^1 skip|^3 end/m);
  await run(`printf 'skip\\nnext-value\\n' > "$tmp/sample.ts"`);
  await run('echo after-purge');
  assert.deepEqual(await context(), after);
  messages.push({ role: 'custom', customType: 'tool-purge', timestamp: 4 });
  assert.match((await context())[3].content, /echo after-purge/);
  assert.match((await context())[3].content, /^2 next-value$/m);
  assert.doesNotMatch((await context())[3].content, /hook-count: \d|one-shot/);
  assert.match(await notice(), /Queue bh view/);
  await run('rm "$tmp/bashrc"');
  const body = Array.from({ length: 31 }, (_, i) => `line ${i+1}`).join("\n");
  const answer = { role: "assistant", content: [{ type: "text", text: body }], timestamp: 5 };
  ctx.sessionManager.getBranch = () => [{ type: "message", id: "abc123", message: answer }];
  messages.push(structuredClone(answer), { role: "custom", customType: "tool-purge", timestamp: 6 });
  assert.match((await context())[3].content[0].text, /line 3\n… .*cat "\$tmp\/chat\/abc123"\nline 27/);
  assert.ok((await run('cat "$tmp/chat/abc123"')).content[0].text.includes(body));
  ctx.sessionManager.getBranch = () => [];
  assert.match((await run('test ! -e "$tmp/chat/abc123" && echo gone')).content[0].text, /\ngone\n/);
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
  const context = async (...rest) => (await hooks.context[0]({ messages: [structuredClone(user), ...rest] }, ctx)).messages.slice(4);
  const first = await context();
  assert.deepEqual(first.map(m => m.role), ['user', 'assistant', 'toolResult']);
  assert.match(first[0].content[0].text, /row 100\n… .*cat "\$tmp\/chat\/abc123".*\nrow 102/);
  assert.deepEqual(first[0].content[1], image);
  assert.equal(first[1].content[0].arguments.input, 'cat "$tmp/chat/abc123"');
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
  const read = await tool.execute('test', { input: 'cat "$tmp/chat/abc123"' }, undefined, undefined, ctx);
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
      if (key === 'before_agent_start' && hooks[key]) hooks.system = fn;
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
  const prompt = () => hooks.system({ systemPrompt: '' }).systemPrompt;
  const memoHint = /Keep progress and next steps in "\$tmp\/memo"/;
  await hooks.command.handler('afk on', ctx);
  assert.match(await run('echo "$BH_WAIT_SECONDS"'), /\n300\n/);
  assert.doesNotMatch(prompt(), memoHint);
  assert.deepEqual(await context(), []);
  await hooks.command.handler('memo', ctx);
  assert.match(prompt(), memoHint);
  await hooks.command.handler('memo off', ctx);
  assert.doesNotMatch(prompt(), memoHint);
  await hooks.command.handler('memo on', ctx);
  await hooks.command.handler('afk off', ctx);
  assert.match(await run('echo "$BH_WAIT_SECONDS"'), /\n300\n/);
  assert.doesNotMatch(prompt(), memoHint);
  const initial = await context();
  assert.match(initial[0], /Shared memo: \$tmp\/memo/);
  writeFileSync(file, 'one\ntwo\nthree\n');
  assert.match(await run('cat "$tmp/memo"'), /one\ntwo\nthree[\s\S]*\[memo\]\n\+1:one\n\+2:two\n\+3:three/);
  assert.doesNotMatch(await run('true'), /\[memo\]/);
  assert.doesNotMatch(await run('aaed "$tmp/memo" <<\'EOF\'\n@@2c\nchanged\nEOF'), /\[memo\]/);
  assert.doesNotMatch(await run('true'), /\[memo\]/);
  assert.equal(readFileSync(file, 'utf8'), 'one\nchanged\nthree\n');
  assert.deepEqual(await context(), initial);
  await hooks.command.handler('purge', ctx);
  const after = await context();
  assert.equal(after.length, 1);
  assert.match(after[0], /1:one\n2:changed\n3:three/);
  await hooks.command.handler('memo off', ctx);
  assert.deepEqual(await context(), []);
  assert.equal(readFileSync(file, 'utf8'), 'one\nchanged\nthree\n');
  await hooks.command.handler('memo on', ctx);
  assert.deepEqual(await context(), after);
  await hooks.session_shutdown({}, ctx);
  writeFileSync(file, 'resumed\n');
  await hooks.session_start({ reason: 'resume' }, ctx);
  assert.match((await context())[0], /1:resumed/);
  assert.match(await run('cat "$tmp/memo"'), /\nresumed/);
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
  const result = await tools.bash.execute('test', { input: 'cat input > "$tmp/report-N"' }, undefined, undefined, ctx);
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
