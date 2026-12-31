"""Drain saved match artifacts once, independently of inference."""
import fcntl
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess as sp
import sys
import tempfile
import time

lab = Path(__file__).resolve().parent


def score_worktree(cell, log=None):
    deep = cell/'deep'
    patch = deep/'artifacts/worktree.patch'
    out = deep/'worktree-score'
    if not patch.is_file() or out.exists() or patch.read_bytes() == patch.with_name('model.patch').read_bytes():
        return
    with tempfile.TemporaryDirectory(dir=deep) as tmp:
        saved = Path(tmp)/'result'
        sp.run([sys.executable, lab/'reverify.py', '--cache', '--worktree', cell, saved], check=True, stdout=log)
        source = json.loads((saved/'source.json').read_text())
        if source['sha256'] != hashlib.sha256(patch.read_bytes()).hexdigest():
            raise ValueError('worktree source mismatch')
        saved.rename(out)


def score(cell, saved=None, *, log=None):
    deep = cell/'deep'
    status = deep/'status'
    if saved is None:
        if status.is_file() and status.read_text() in ('passed', 'failed'):
            return score_worktree(cell, log)
        if not status.is_file() or status.read_text() != 'queued':
            return
        work = lab/'work'
        work.mkdir(exist_ok=True)
        for attempt in range(4):
            saved = Path(tempfile.mkdtemp(dir=work, prefix='score-'))/'result'
            try:
                sp.run([sys.executable, lab/'reverify.py', '--cache', cell, saved], check=True, stdout=log)
                break
            except sp.CalledProcessError as error:
                print(cell, 'verifier error', attempt+1, saved, file=sys.stderr, flush=True)
                if attempt == 3:
                    status.write_text('score-error')
                    return
                time.sleep(5 * 2**attempt)
    elif status.exists():
        raise ValueError('already scored')
    source = json.loads((saved/'source.json').read_text())
    artifact = 'site.tar' if json.loads((cell/'meta.json').read_text())['task']=='fix-git' else 'model.patch'
    if (lab.parent/source['cell']).resolve() != cell.resolve() or source['sha256'] != hashlib.sha256(
            (deep/'artifacts'/artifact).read_bytes()).hexdigest():
        raise ValueError('source mismatch')
    result = (saved/'status').read_text()
    if result not in ('passed', 'failed'):
        raise ValueError(result)
    shutil.copytree(saved, deep/'score')
    (deep/'status.next').write_text(result)
    (deep/'status.next').replace(status)
    print(cell, result, file=log)
    score_worktree(cell, log)


if __name__ == '__main__':
    from concurrent.futures import ThreadPoolExecutor
    name, *options = sys.argv[1:]
    workers = int(options[0]) if options else 1
    if not 1 <= workers <= 8:
        sys.exit('expected 1..8 scoring workers')
    batch = lab/'data/runs/match'/name
    if not re.fullmatch(r'[\w-]+', name) or not batch.is_dir():
        sys.exit('expected existing match batch')
    lock = (batch/'score.lock').open('a')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    errors = []
    def process(cell):
        try:
            score(cell)
        except Exception as e:
            print(cell, e, file=sys.stderr)
            errors.append(cell)
    with ThreadPoolExecutor(workers) as pool:
        list(pool.map(process, sorted(batch.glob('*/*/*'))))
    if errors:
        sys.exit(f'{len(errors)} scoring errors; see above')
