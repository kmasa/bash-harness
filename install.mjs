import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

if (process.platform !== 'win32') {
  execFileSync('bash', ['./install-ruby.sh'], { stdio: 'inherit' });
} else if (!existsSync('runtime/bin/ruby.exe')) {
  const system = join(process.env.SystemRoot, 'System32');
  const tmp = mkdtempSync('.ruby-');
  const name = 'rubyinstaller-4.0.10-1-x64';
  const archive = join(tmp, 'ruby.7z');
  try {
    execFileSync(join(system, 'curl.exe'), ['-fsSL',
      `https://github.com/oneclick/rubyinstaller2/releases/download/RubyInstaller-4.0.10-1/${name}.7z`,
      '-o', archive], { stdio: 'inherit' });
    const sha = createHash('sha256').update(readFileSync(archive)).digest('hex');
    if (sha !== '0d8f693bb4027378d2c92c285c0bb405f9825623bfbf2caad0d52acabbd4978c')
      throw new Error('RubyInstaller SHA-256 mismatch');
    execFileSync(join(system, 'tar.exe'), ['-xf', archive, '-C', tmp], { stdio: 'inherit' });
    execFileSync(join(tmp, name, 'bin', 'ruby.exe'), ['--disable-gems', '-rjson', '-roptparse', '-rtempfile', '-e', '']);
    renameSync(join(tmp, name), 'runtime');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
