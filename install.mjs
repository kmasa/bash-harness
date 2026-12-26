import { execFileSync } from 'node:child_process';

const windows = process.platform === 'win32';
if (windows) console.log('bash-harness requires WSL 2 with a default Linux distribution.');
execFileSync(windows ? 'wsl.exe' : 'bash',
  windows ? ['--exec', 'bash', './install-ruby.sh', '--wsl'] : ['./install-ruby.sh'],
  { stdio: 'inherit' });
