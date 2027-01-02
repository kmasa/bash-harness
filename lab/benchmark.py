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
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
from threading import Event, Lock, Thread
import time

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
                    cached=sum(u['cacheRead'] for u in usage),
                    turns=len(usage), tokens=sum(u['totalTokens'] for u in usage), usd=usd or None)
    cost = cached = 0
    for line in (deep/'usage').read_text().splitlines():
        u = json.loads(line)
        d = u['input_tokens_details']
        cached += d['cached_tokens']
        cost += estimate_usd('gpt-6.3-astra', u['input_tokens'], d['cached_tokens'],
                             d['cache_write_tokens'], u['output_tokens'])
    if not cost:
        sys.exit(f'No usage: {cell}')
    cutoff = deep/'agent-status'
    return dict(harness=names[name], run=run, estimated_usd=f'{cost:.6f}', cached=cached,
                tests_passed=reward['f2p_passed'] + reward['p2p_passed'], tests_total=76,
                head_passed=int(status == 'passed'), agent_seconds=json.loads((cell/'meta.json').read_text())['agent_seconds'],
                cutoff=int(cutoff.exists() and cutoff.read_text().strip() == 'timeout'))


labels = {'pi': 'Vanilla Pi', 'bh': 'BH'}

display_lock = Lock()
display = {}

def progress(name, run, state, seconds, calls, tokens, usd, tests=None):
    cost = f'${usd:.4f}' if usd else '—'
    score_text = f'{tests}/76' if tests is not None else '—'
    line = (f'{labels[name]:10} #{run:<2} {state:8} {seconds:5.0f} {calls:5} '
            f'{tokens:10,} {cost:>10} {score_text:>6}')
    with display_lock:
        if sys.stdout.isatty():
            display[name, run] = line
            print(f'\033[{len(display)}A' + '\n'.join(display.values()), flush=True)
        else:
            print(line, flush=True)


def queues(count, jobs, execute):
    print('Setup     Run  Status     Sec Calls     Tokens  Est. cost  Tests', flush=True)
    if sys.stdout.isatty():
        display.clear()
        for name, label in labels.items():
            for run in range(1, count + 1):
                display[name, run] = f'{label:10} #{run:<2} queued'.ljust(64)
                print(display[name, run], flush=True)
    rows = []
    if jobs == 1:
        return [execute(name, run) for run in range(1, count + 1) for name in labels]
    with ThreadPoolExecutor(max_workers=2) as pool:
        pending = {pool.submit(execute, name, 1): (name, 1) for name in labels}
        while pending:
            done, _ = wait(pending, return_when=FIRST_COMPLETED)
            for future in done:
                rows.append(future.result())
            for future in done:
                name, run = pending.pop(future)
                if run < count:
                    pending[pool.submit(execute, name, run+1)] = name, run+1
    return sorted(rows, key=lambda r: (r['run'], r['harness']))


def monitor(args, name, run, stop):
    calls = tokens = usd = offset = 0
    start = None
    while not stop.wait(1):
        deep = args.live_dir
        if not deep or not (deep/'events').exists():
            continue
        first = start is None
        if first:
            start = time.monotonic()
        previous = calls
        with (deep/'events').open('rb') as events:
            events.seek(offset)
            for line in events:
                if not line.endswith(b'\n'):
                    break
                offset += len(line)
                if not line.startswith(b'{'):
                    continue
                msg = json.loads(line).get('message', {})
                if msg.get('role') == 'assistant':
                    usage = msg['usage']
                    calls += 1
                    tokens += usage['totalTokens']
                    usd += usage['cost']['total']
        if sys.stdout.isatty() or previous != calls or first:
            elapsed = float((deep/'seconds').read_text() or 0) if (deep/'seconds').exists() else time.monotonic()-start
            progress(name, run, 'running', elapsed, calls, tokens, usd)


def finish(name, run, row):
    progress(name, run, 'passed' if row['tests'] == 76 else 'failed', row['seconds'],
             row['turns'], row['tokens'], row['usd'], row['tests'])


def personal(sha, count, jobs):
    config = json.loads(os.environ['BH_PERSONAL'])
    model = config['model']
    label = model['provider'] + '/' + model['id']
    parent = root/'benchmark/out'/sha
    parent.mkdir(parents=True, exist_ok=True)
    batch = Path(tempfile.mkdtemp(dir=parent, prefix='personal-'))
    print('Results:', batch, flush=True)

    def execute(name, run):
        args = SimpleNamespace(suite='deepswe', model=label, sha=sha, auth='personal',
                               seconds=1200, personal=(label, config['thinking']), live_dir=None)
        cell = batch/f'{task}--r{run}'/'personal'/name
        progress(name, run, 'starting', 0, 0, 0, None)
        stop = Event()
        watcher = Thread(target=monitor, args=(args, name, run, stop))
        with (batch/f'{name}.log').open('a') as args.trial_log:
            watcher.start()
            try:
                trial(args, name, cell, task)
            finally:
                stop.set()
                watcher.join()
            deep = cell/'deep'
            usage = [json.loads(line) for line in (deep/'usage').read_text().splitlines()]
            progress(name, run, 'grading', float((deep/'seconds').read_text()), len(usage),
                     sum(u['totalTokens'] for u in usage), sum(u['cost']['total'] for u in usage))
            score(cell, log=args.trial_log)
        row = result(cell, name, run)
        finish(name, run, row)
        return row

    rows = queues(count, jobs, execute)
    with (batch/'comparison.csv').open('w', newline='') as f:
        writer = csv.DictWriter(f, rows[0])
        writer.writeheader()
        writer.writerows(rows)
    comparison(rows, f'{label} · {config["thinking"]}')


def comparison(rows, label):
    columns = {'Stock Pi': 'Vanilla Pi', 'bash-harness': 'BH'}
    groups = [[r for r in rows if r['harness'] == h] for h in columns]
    count = len(groups[0])
    if not count or any(len(g) != count for g in groups):
        sys.exit('Expected the same number of trials for each setup.')
    print(f'\n  cattrs  /  COMPLETE     {label}')
    print(f'  1200s limit  ·  {count} {"run" if count == 1 else "runs"} per setup  ·  medians\n')
    print('  ' + 'Metric'.ljust(17) + ''.join(f'{h:>15}' for h in columns.values()))
    print('  ' + '─' * (17 + 15 * len(groups)))
    for key, title, fmt in [('tests', 'Tests passed', ','), ('seconds', 'Seconds', ',.1f'),
                            ('turns', 'Turns', ','), ('tokens', 'Tokens', ','),
                            ('cached', 'Cached input', ','), ('usd', 'Est. cost', '.4f')]:
        values = [None if any(r[key] is None for r in g) else median(r[key] for r in g) for g in groups]
        prefix = '$' if key == 'usd' else ''
        suffix = '/76' if key == 'tests' else ''
        cells = ['—' if v is None else prefix + format(v, fmt) + suffix for v in values]
        print('  ' + title.ljust(17) + ''.join(f'{v:>15}' for v in cells))
    if values[0] is not None:
        changes = ['—' if v is None else f'{v-values[0]:+.4f}'.replace('-', '−$').replace('+', '+$') for v in values[1:]]
        print('  ' + 'vs. Vanilla Pi'.ljust(17) + '—'.rjust(15) + ''.join(f'{v:>15}' for v in changes))


def sample(count, jobs):
    print('SAMPLE DATA · accelerated playback · no model calls')

    def execute(name, run):
        seconds, calls, tokens, usd = (402, 39, 420000, 6.10) if name == 'pi' else (385, 12, 112000, 1.59)
        for elapsed in [0, 96, 192, 289, seconds]:
            fraction = elapsed / seconds
            progress(name, run, 'running' if elapsed < seconds else 'grading', elapsed,
                     round(calls*fraction), round(tokens*fraction), usd*fraction)
            if sys.stdout.isatty():
                time.sleep(.5)
        row = dict(harness=names[name], run=run, tests=76, seconds=seconds, turns=calls, tokens=tokens, cached=None, usd=usd)
        finish(name, run, row)
        return row

    rows = queues(count, jobs, execute)
    comparison(rows, 'SAMPLE DATA · no model calls')


def main(mode):
    if mode == 'sample':
        return sample(int(sys.argv[2]), int(sys.argv[3]))
    sha = sp.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
    if mode == 'personal':
        return personal(sha, int(sys.argv[2]), int(sys.argv[3]))
    args = SimpleNamespace(suite='deepswe', model='astra', sha=sha, seconds=1200,
                           auth='offline' if mode == 'offline' else 'oauth')
    if mode == 'offline':
        args.proxy_only = True
        for name in names:
            trial(args, name, None, task)
        print('Both requests validated locally. No model calls or grading.')
        return
    batch = root/'benchmark/out'/sha/f'rapid3-envoy-{args.seconds}s'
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
            print(f"{names[name]} #{run}: {row['tests_passed']}/76  ${row['estimated_usd']}  cached input: {row['cached']:,}", flush=True)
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
