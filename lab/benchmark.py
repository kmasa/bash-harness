"""Rapid3 public entry point. Use the same inference and verifier as lab match."""
import os
import tempfile
from pathlib import Path
import csv
import fcntl
import json
import subprocess as sp
import sys
from statistics import median
from types import SimpleNamespace

from api_budget import estimate_usd
from match import lab, root, trial
from score import score

task = 'cattrs-partial-structuring-recovery'
names = {'bh': 'bash-harness', 'pi': 'Stock Pi'}


def result(cell, name, run):
    deep = cell/'deep'
    status = (deep/'status').read_text()
    if status not in ('passed', 'failed'):
        sys.exit(f'{cell}: {status}')
    patches = deep/'artifacts'
    dirty = (patches/'worktree.patch').read_bytes() != (patches/'model.patch').read_bytes()
    folder = deep/('worktree-score' if dirty else 'score')
    reward = json.loads((folder/'verifier/reward.json').read_text())
    if (reward['f2p_total'], reward['p2p_total']) != (69, 7):
        sys.exit(f'Unexpected verifier totals: {cell}')
    passed = reward['f2p_passed'] + reward['p2p_passed']
    if json.loads((cell/'meta.json').read_text())['auth'] == 'personal':
        usage = [json.loads(line) for line in (deep/'usage').read_text().splitlines()]
        usd = sum(u['cost']['total'] for u in usage)
        return dict(harness=names[name], run=run, tests=passed, seconds=float((deep/'seconds').read_text()),
                    turns=len(usage), tokens=sum(u['totalTokens'] for u in usage), usd=usd or None)
    cost = 0
    for line in (deep/'usage').read_text().splitlines():
        u = json.loads(line)
        d = u['input_tokens_details']
        cost += estimate_usd('gpt-6.3-astra', u['input_tokens'], d['cached_tokens'],
                             d['cache_write_tokens'], u['output_tokens'])
    if not cost:
        sys.exit(f'No usage: {cell}')
    cutoff = deep/'agent-status'
    return dict(harness=names[name], run=run, estimated_usd=f'{cost:.6f}',
                tests_passed=reward['f2p_passed'] + reward['p2p_passed'], tests_total=76,
                head_passed=int(status == 'passed'),
                cutoff=int(cutoff.exists() and cutoff.read_text().strip() == 'timeout'))


def personal(sha, count):
    config = json.loads(os.environ['BH_PERSONAL'])
    model = config['model']
    label = model['provider'] + '/' + model['id']
    args = SimpleNamespace(suite='deepswe', model=label, sha=sha, auth='personal',
                           personal=(label, config['thinking']))
    parent = root/'benchmark/out'/sha
    parent.mkdir(parents=True, exist_ok=True)
    batch = Path(tempfile.mkdtemp(dir=parent, prefix='personal-'))
    print('Results:', batch, flush=True)
    rows = []
    for run in range(1, count + 1):
        for name in ('pi', 'bh'):
            cell = batch/f'{task}--r{run}'/'personal'/name
            trial(args, name, cell, task)
            score(cell)
            row = result(cell, name, run)
            rows.append(row)
            print(row, flush=True)
    with (batch/'comparison.csv').open('w', newline='') as f:
        writer = csv.DictWriter(f, rows[0])
        writer.writeheader()
        writer.writerows(rows)
    print(f'{label} · {config["thinking"]} · median of {count} · 300s result')
    print(f'{"Metric":16}{"Pi":>14}{"Pi + BH":>14}')
    for key in ('tests', 'seconds', 'turns', 'tokens', 'usd'):
        if any(r[key] is None for r in rows):
            continue
        a, b = [median(r[key] for r in rows if r['harness'] == names[h]) for h in ('pi', 'bh')]
        suffix = '/76' if key == 'tests' else ''
        fmt = '.6f' if key == 'usd' else ','
        print(f'{key:16}{format(a, fmt)+suffix:>14}{format(b, fmt)+suffix:>14}')
        if key == 'usd':
            print(f'Estimated cost change: {(b/a-1):+.1%}')


def main(mode):
    sha = sp.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
    if mode == 'personal':
        return personal(sha, int(sys.argv[2]))
    args = SimpleNamespace(suite='deepswe', model='astra', sha=sha,
                           auth='offline' if mode == 'offline' else 'oauth')
    if mode == 'offline':
        args.proxy_only = True
        for name in names:
            trial(args, name, None, task)
        print('Both requests validated locally. No model calls or grading.')
        return
    batch = root/'benchmark/out'/sha
    batch.mkdir(parents=True, exist_ok=True)
    lock = (batch/'lock').open('a')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    rows = []
    for name in names:
        group = []
        for run in range(1, 4):
            cell = batch/f'{task}--r{run}'/'astra'/name
            if mode == 'live':
                if (batch/'STOP').exists():
                    sys.exit(f"Stopped: {batch/'STOP'}")
                if not cell.exists():
                    trial(args, name, cell, task)
                score(cell)
            if not (cell/'deep/status').exists():
                sys.exit(f'Missing or interrupted trial: {cell}')
            row = result(cell, name, run)
            group.append(row)
            print(f"{names[name]} #{run}: {row['tests_passed']}/76  ${row['estimated_usd']}", flush=True)
        rows.extend(group)
        print(f"Median: ${median(float(r['estimated_usd']) for r in group):.6f}")
    path = batch/'rapid3-astra.csv'
    with path.open('w', newline='') as f:
        writer = csv.DictWriter(f, rows[0], lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)
    sp.run([sys.executable, root/'benchmark/rapid3-astra.py', path], check=True)
    print(f'CSV and SVGs: {batch}')


if __name__ == '__main__':
    main(sys.argv[1])
