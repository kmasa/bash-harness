"""Shared estimate for match API traffic only. Pi rates, not provider billing."""
from collections import Counter
from datetime import datetime, timezone
import fcntl
import json
from pathlib import Path

ledger = Path(__file__).resolve().parent/'data/match-slots/api-usd.jsonl'
# USD per million: ordinary input, cache read, 30m write, output
rates = {'gpt-6-luna': (.10, .01, .125, .50), 'gpt-6.3-astra': (8, .40, 10, 40)}
rates.update({'gpt-6.1-terra': (1, .05, 1.25, 5), 'gpt-6.2-sol': (2, .10, 2.5, 10)})
limit = 90
expires = '2027-01-04'


def estimate_usd(model, n, c, w, o):
    inp, read, write, out = rates[model]
    if min(c, w, n-c-w, o) < 0:
        raise ValueError('inconsistent input/cache token counts')
    return round(((n-c-w)*inp + c*read + w*write + o*out)/1e6, 9)


def legacy_totals(rows):
    """Reprice append-only v1 rows by cell/order; bound missing writes conservatively."""
    sums, indexes, saved = Counter(), Counter(), {}
    upper = 0
    for r in rows:
        cell = r['cell']
        if cell not in saved:
            path = ledger.parents[1]/'runs/match-interrupted'/cell/'deep/usage'
            if not path.exists():
                path = ledger.parents[1]/'runs/match'/cell/'deep/usage'
            saved[cell] = list(map(json.loads, path.read_text().splitlines())) if path.exists() else []
        i = indexes[cell]
        indexes[cell] += 1
        u = saved[cell][i] if i < len(saved[cell]) else {}
        details = u.get('input_tokens_details', {})
        n,c,o = r['input'],r['cached'],r['output']
        w = details.get('cache_write_tokens')
        if w is None or (u['input_tokens'],details['cached_tokens'],u['output_tokens']) != (n,c,o):
            w = n-c
            upper += 1
        sums[r['model']] += estimate_usd(r['model'], n,c,w,o)
    return dict(totals={k:round(v,9) for k,v in sums.items()}, upper=upper)


def budget(cell=None, model=None, usage=None):
    with ledger.open('a+') as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.seek(0, 2)
        size = f.tell()
        total = 0
        extra = {}
        if size:
            f.seek(max(0, size-2048))
            last = json.loads(f.readlines()[-1])
            total = last['total']
            if 'cache_write' not in last:
                f.seek(0)
                extra['legacy'] = legacy_totals(map(json.loads, f))
                total = round(sum(extra['legacy']['totals'].values()), 9)
        now = datetime.now(timezone.utc).isoformat()
        if usage is not None:
            n,o = usage['input_tokens'], usage['output_tokens']
            details = usage['input_tokens_details']
            c = details['cached_tokens']
            w = details.get('cache_write_tokens')
            if w is None:
                w = n-c
                extra['upper'] = True
            usd = estimate_usd(model,n,c,w,o)
            total = round(total+usd, 9)
            print(json.dumps(dict(time=now, cell=cell, model=model, input=n, cached=c,
                                  cache_write=w, output=o, usd=usd, total=total, **extra)), file=f, flush=True)
        if now[:10] >= expires or total >= limit:
            return f'API budget stopped: estimated ${total} / ${limit}, cutoff {expires} UTC'


if __name__ == '__main__':
    import subprocess
    if subprocess.call(['mountpoint','-q',ledger.parents[1]]):
        raise SystemExit('mount lab/data first')
    sums = Counter()
    upper = 0
    if ledger.exists():
        with ledger.open() as f:
            fcntl.flock(f, fcntl.LOCK_SH)
            rows = list(map(json.loads, f))
        old = next((r['legacy'] for r in rows if 'legacy' in r), None)
        old = old or legacy_totals(r for r in rows if 'cache_write' not in r)
        sums.update(old['totals'])
        upper = old['upper']
        for r in rows:
            if 'cache_write' in r:
                sums[r['model']] += r['usd']
                upper += int(r.get('upper', False))
    for model, cost in sums.items():
        print(model, f'${cost:.6f}')
    print(f'match API estimate ${sum(sums.values()):.6f} / ${limit}, cutoff {expires} UTC')
    if upper:
        print(f'cache write unknown: {upper} responses priced as all misses written (30m)')
