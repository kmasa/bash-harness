"""Shared AWD admission control; a ticket dies with its file lock."""
from contextlib import contextmanager
import fcntl
import os
import subprocess
from pathlib import Path
import sys
import time

base = Path(__file__).resolve().parent/'data/match-slots'
MAX = 8
RUSH = '!'
BASELINE = 2

def running_counts(jobs):
    running = [p for p, state in jobs.items() if state.startswith('running')]
    baseline = sum(p.name.startswith(f'{BASELINE}-') for p in running)
    return len(running) - baseline, baseline

@contextmanager
def locked():
    base.mkdir(parents=True, exist_ok=True)
    with (base/'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield

def limit():
    p = base/'limit'
    return int(p.read_text()) if p.exists() else 2

def tickets():
    for path in sorted(base.glob('*.job')):
        with path.open() as f:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                yield path, f.read()
            else:
                path.unlink()

@contextmanager
def slot(priority, label, stop):
    label = f"{label} workspace={os.environ.get('AWD_FORK_ID') or 'origin'}"
    with locked():
        path = base/f'{priority}-{time.time_ns()}.job'
        ticket = path.open('x')
        fcntl.flock(ticket, fcntl.LOCK_EX)
        ticket.write('waiting '+label)
        ticket.flush()
    try:
        while not stop.exists():
            with locked():
                jobs = dict(tickets())
                waiting = [p for p,s in jobs.items() if s.startswith('waiting')]
                cap = limit()
                if priority == RUSH and cap:
                    cap = min(MAX, cap + 2)
                normal, baseline = running_counts(jobs)
                used = normal + baseline if priority == BASELINE else normal
                if waiting[0] == path and used < cap:
                    ticket.seek(0)
                    ticket.write('running '+label)
                    ticket.flush()
                    break
            time.sleep(.3)
        yield not stop.exists()
    finally:
        with locked():
            path.unlink()
            ticket.close()

if __name__ == '__main__':
    if subprocess.call(['mountpoint', '-q', base.parent]):
        sys.exit('mount lab/data first')
    action = sys.argv[1]
    with locked():
        if action in ('up','down'):
            if len(sys.argv)>3 or (len(sys.argv)==3 and not sys.argv[2].isdigit()):
                sys.exit('expected one positive step')
            step = int(sys.argv[2]) if len(sys.argv)>2 else 1
            target = limit() + (step if action=='up' else -step)
            if step < 1 or not 0 <= target <= MAX:
                sys.exit(f'positive step required; limit must stay within 0..{MAX}')
            (base/'limit').write_text(str(target))
        jobs = dict(tickets())
        normal, baseline = running_counts(jobs)
        running = normal + baseline
        print(f'limit={limit()} running={running} waiting={len(jobs)-running} normal={normal} baseline={baseline}')
        for path, state in jobs.items():
            print(state, 'priority='+path.name.split('-')[0])
