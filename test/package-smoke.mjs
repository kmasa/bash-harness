import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'bh package '));
process.env.PI_CODING_AGENT_DIR = join(dir, 'agent');
const { createAgentSession, DefaultResourceLoader, SessionManager } = await import('@earendil-works/pi-coding-agent');
try {
  const npm = command => execFileSync(process.platform === 'win32' ? 'cmd.exe' : 'sh',
    process.platform === 'win32' ? ['/d', '/c', `npm ${command}`] : ['-c', `npm ${command}`], { stdio: 'inherit' });
  npm(`pack --pack-destination "${dir}" --silent`);
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
  npm(`install --prefix "${dir}" --no-audit --no-fund --foreground-scripts "${join(dir, `bash-harness-${version}.tgz`)}"`);
  const ext = join(dir, 'node_modules', 'bash-harness');
  const loader = new DefaultResourceLoader({ cwd: dir, agentDir: process.env.PI_CODING_AGENT_DIR, additionalExtensionPaths: [ext] });
  await loader.reload();
  const { session } = await createAgentSession({ cwd: dir, resourceLoader: loader, sessionManager: SessionManager.inMemory() });
  try {
    await session.bindExtensions({});
    const tool = session.agent.state.tools.find(t => t.name === 'harness');
    assert.ok(tool, 'Pi did not load harness');
    const input = `#!bash
echo original > sample.py
edit sample.py <<'RB'
insert 1, "added"
RB
bh summary sample.py
cat sample.py`;
    const result = await tool.execute('smoke', { input });
    console.log(result.content);
    assert.equal(readFileSync(join(dir, 'sample.py'), 'utf8').replaceAll('\r\n', '\n'), 'added\noriginal\n');
    assert.doesNotMatch(result.content[0].text, /exit=[1-9]/);
  } finally {
    session.dispose();
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
