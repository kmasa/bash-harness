"""Replay a saved DeepSWE model.patch without starting an agent or changing the trial."""
import fcntl
import shutil
import tempfile
import hashlib
import json
from pathlib import Path
import subprocess as sp
import sys
import tomllib

worktree = '--worktree' in sys.argv
if worktree:
    sys.argv.remove('--worktree')
cached = sys.argv[1] == '--cache'
cell, out = map(Path, sys.argv[2:] if cached else sys.argv[1:])
name = json.loads((cell/'meta.json').read_text())['task']
tb = name == 'fix-git'
task = Path(__file__).parent/'cache'/('tb' if tb else 'deepswe')/name
config = tomllib.loads((task/'task.toml').read_text())
patch = cell/'deep/artifacts'/('site.tar' if tb else 'model.patch')
if worktree:
    patch = patch.with_name('worktree.patch')
digest = hashlib.sha256(patch.read_bytes()).hexdigest()
timeout = int(config['verifier']['timeout_sec'])
image = config['environment']['docker_image']
source = dict(cell=str(cell), sha256=digest, timeout=timeout)
if cached:
    image = sp.check_output(['docker','image','inspect','--format','{{.Id}}',image], text=True).strip()
    key = hashlib.sha256(Path(__file__).read_bytes())
    key.update(json.dumps([name, image, digest]).encode())
    roots = [task/'task.toml', task/'tests']
    if tb:
        roots.append(task.parent/'pytest')
    for root in roots:
        for path in [root, *sorted(root.rglob('*'))]:
            stat = path.lstat()
            value = (str(path.readlink()) if path.is_symlink() else
                     hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None)
            key.update(json.dumps([str(path.relative_to(task.parent)), stat.st_mode, value]).encode())
    entry = task.parent.parent/'scores'/key.hexdigest()
    entry.parent.mkdir(exist_ok=True)
    source.update(image=image, cache_key=entry.name, cache_hit=False)
    lock = entry.with_suffix('.lock').open('a')
    fcntl.flock(lock, fcntl.LOCK_EX)
    if entry.is_dir():
        shutil.copytree(entry, out)
        source.update(cache_hit=True, cached_from=json.loads((entry/'source.json').read_text())['cell'])
        (out/'source.json').write_text(json.dumps(source))
        print(cell, 'score cache hit', (out/'status').read_text())
        sys.exit(0)
out.mkdir(parents=True)
cid = sp.check_output(['docker', 'run', '--pull=never', '-d', '--network=none', '--memory=8192m',
                       '--cpus=2', image, 'sleep', str(timeout+120)], text=True).strip()
try:
    (out/'source.json').write_text(json.dumps(source))
    sp.run(['docker', 'exec', cid, 'mkdir', '-p', '/logs/artifacts', '/logs/verifier'], check=True)
    sp.run(['docker', 'cp', str(task/'tests'), cid+':/tests'], check=True)
    if tb:
        sp.run(['docker', 'exec', cid, 'rm', '-rf', '/app/personal-site'], check=True)
        with patch.open('rb') as archive:
            sp.run(['docker', 'cp', '-', cid+':/app'], stdin=archive, check=True)
        sp.run(['docker', 'cp', str(task.parent/'pytest'), cid+':/opt/pytest'], check=True)
        cmd = 'PYTHONPATH=/opt/pytest python3 -m pytest /tests/test_outputs.py -rA'
    else:
        sp.run(['docker', 'cp', str(patch), cid+':/logs/artifacts/model.patch'], check=True)
        cmd = 'bash /tests/test.sh'
    with (out/'verify.log').open('w') as log:
        result = sp.run(['docker','exec',cid,'bash','-c',cmd],stdout=log,stderr=sp.STDOUT,timeout=timeout)
    if tb:
        if result.returncode not in (0,1) or 'ERROR' in (out/'verify.log').read_text():
            raise RuntimeError('TB verifier error')
        score = int(result.returncode == 0)
        (out/'verifier').mkdir()
        (out/'verifier/reward.txt').write_text(str(score))
    else:
        sp.run(['docker', 'cp', cid+':/logs/verifier', str(out)], check=True)
        reward = out/'verifier/reward.json'
        score = float(json.loads(reward.read_text())['reward'] if reward.exists() else reward.with_suffix('.txt').read_text())
    if score not in (0,1):
        raise ValueError(f'invalid reward: {score}')
    print(cell, score)
    (out/'status').write_text('passed' if score else 'failed')
finally:
    sp.run(['docker', 'rm', '-f', cid], check=True)
if cached:
    with tempfile.TemporaryDirectory(dir=entry.parent) as tmp:
        shutil.copytree(out, Path(tmp)/'result', symlinks=True).rename(entry)
