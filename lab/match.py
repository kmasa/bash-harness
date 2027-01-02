"""One fixed task per suite. check never forwards API requests."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import hashlib
from slots import slot

lab = Path(__file__).resolve().parent
root = lab.parent
DEFAULT_AGENT_SECONDS = 1200
tasks = {'tb': 'fix-git', 'deepswe': 'claude-code-by-agents-recursive-delegation'}
models = {'luna': ('gpt-6-luna', 'low'), 'astra': ('gpt-6.3-astra', 'medium')}
models['luna-high'] = ('gpt-6-luna', 'high')
models['luna-medium'] = ('gpt-6-luna', 'medium')
models['terra'] = ('gpt-6.1-terra', 'medium')
models['sol'] = ('gpt-6.2-sol', 'medium')


def load_api_key(auth):
    if auth != 'api' or os.environ.get('OPENAI_API_KEY'):
        return
    path = Path.home() / '.config/bash-harness/openai-api-key'
    key = path.read_text().strip() if path.is_file() else ''
    if not key:
        raise SystemExit(f'--auth api requires OPENAI_API_KEY or {path}')
    os.environ['OPENAI_API_KEY'] = key


def usage_stats(model, usage):
    from api_budget import estimate_usd, rates
    n = sum(u['input_tokens'] for u in usage)
    o = sum(u['output_tokens'] for u in usage)
    details = [u.get('input_tokens_details') or {} for u in usage]
    c = sum(d['cached_tokens'] for d in details) if usage and all(d.get('cached_tokens') is not None for d in details) else None
    w = sum(d['cache_write_tokens'] for d in details) if usage and all(d.get('cache_write_tokens') is not None for d in details) else None
    cost = estimate_usd(model,n,c,w,o) if model in rates and None not in (c,w) else None
    return n, o, c, w, cost


def report(batch):
    if not batch.is_dir():
        raise SystemExit(f'no saved batch: {batch}')
    print('suite model harness status seconds calls input cached output estimated_USD auth ordinary cache_write')
    for cell in sorted(batch.glob('*/*/*')):
        out = cell / 'deep'
        def read(key):
            p = out / key
            return p.read_text().strip() if p.is_file() else ''
        usage = [json.loads(line) for line in read('usage').splitlines()]
        meta = {}
        if (cell/'meta.json').exists():
            meta = json.loads((cell/'meta.json').read_text())
        model = meta.get('model')
        n, o, c, w, usd = usage_stats(model, usage)
        cost = f'{usd:.6f}' if usd is not None else '-'
        status = read('status') or 'incomplete'
        if read('agent-status') == 'timeout':
            status = 'timeout:' + status
        print(*cell.relative_to(batch).parts, status, read('seconds') or '-',
              len(usage), n, c if c is not None else '-', o, cost, meta.get('auth','?'),
              n-c-w if None not in (c,w) else '-', w if w is not None else '-')


def trial(args, name, dest, task_name=None):
    task = lab / 'cache' / args.suite / (task_name or tasks[args.suite])
    work = lab / 'work/match'
    work.mkdir(parents=True, exist_ok=True)
    run = Path(tempfile.mkdtemp(prefix=name+'-', dir=work))
    if args.auth == 'personal':
        args.live_dir = run/'deep'
    else:
        print(args.suite, args.model, name, run, flush=True)
    sha = getattr(args, 'sha', None) or sp.check_output(['git', 'rev-parse', 'HEAD'], cwd=root, text=True).strip()
    if name == 'bh':
        ext = run / 'extensions/bash-harness'
        ext.mkdir(parents=True)
        paths = sp.check_output(['git', 'ls-tree', '--name-only', sha], cwd=root, text=True).splitlines()
        files = [p for p in paths if p.endswith('.ts') or p in
                 ('oppi', 'bin', 'aaed', 'prompts', 'package.json', 'package-lock.json', 'run-ruby', 'install-ruby.sh')]
        archive = getattr(args, 'archive', None) or sp.check_output(['git', 'archive', sha, *files], cwd=root)
        sp.run(['tar', 'xf', '-', '-C', ext], input=archive, check=True)
    elif name not in ('pi', 'opencode'):
        shutil.copyfile(lab / 'cache' / (name + '.ts'), run / 'extension.ts')
    model, effort = args.personal if args.auth == 'personal' else models[args.model]
    meta = dict(task=task.name, model=model, effort=effort, harness=name, commit=sha, auth=args.auth,
                pi=json.loads((root/'node_modules/@earendil-works/pi-coding-agent/package.json').read_text())['version'])
    seconds = getattr(args, 'seconds', DEFAULT_AGENT_SECONDS)
    meta['agent_seconds'] = seconds
    meta['cattrs_fast'] = getattr(args, 'cattrs_fast', False)
    if args.auth != 'personal':
        meta['proxy'] = 'envoy'
    if name == 'bh':
        meta.update(afk=not getattr(args, 'no_afk', False) if args.suite == 'deepswe' else getattr(args, 'afk', False), boostthink=False)
        meta['aaed_preview'] = os.getenv('BH_AAED_PREVIEW') != '0'
        meta['less'] = os.getenv('BH_MATCH_LESS') == '1'
        meta['archive_sha256'] = hashlib.sha256(archive).hexdigest()
        meta['source'] = getattr(args, 'source', 'worktree' if getattr(args, 'archive', None) else 'HEAD')
    python = ['python3']
    if name == 'opencode':
        meta.pop('pi')
        meta['opencode'] = sp.check_output(['opencode','--version'], text=True).strip()
        meta['title'] = False
    if args.auth != 'personal':
        python = ['uv','run','--offline','--script']
    if dest:
        meta['cell'] = str(dest.relative_to(dest.parents[3]))
    (run / 'meta.json').write_text(json.dumps(meta))
    env = dict(os.environ, BH_EVAL_WORK=str(root), BH_MATCH_AUTH=args.auth, BH_MATCH_SECONDS=str(seconds))
    env['BH_CATTRS_FAST'] = '1' if meta['cattrs_fast'] else '0'
    if getattr(args, 'proxy_only', False):
        env['BH_PROXY_ONLY'] = '1'
    env['BH_MATCH_AFK'] = '1' if meta.get('afk') else '0'
    if dest:
        env.update(BH_DEFER_SCORE='1', BH_MATCH_STOP=str(dest.parents[2]/'STOP'))
        if args.auth == 'api':
            env['BH_MATCH_CELL'] = str(dest.relative_to(dest.parents[3]))
    if dest:
        dest.mkdir(parents=True)
    try:
        sp.run([*python, root/'bench/pi-harness-eval/deep.py', run, 'live' if dest and args.auth!='offline' else 'offline',
                run, task, name, model, effort], env=env, check=True, stdout=getattr(args, 'trial_log', None))
    finally:
        if dest:
            shutil.copytree(run, dest, dirs_exist_ok=True, symlinks=True)
    if dest and not (dest/'deep/status').exists():
        artifact = 'site.tar' if args.suite == 'tb' else 'model.patch'
        if not (dest/'deep/artifacts'/artifact).is_file():
            raise RuntimeError(f'missing {artifact}')
        (dest/'deep/status').write_text('queued')


def dispatch(args, name, dest, task=None, priority=1):
    batch = dest.parents[2]
    stop = batch/'STOP'
    if dest.exists():
        print('skip existing:', dest)
        return
    with slot(priority, str(dest.relative_to(batch.parent)), stop) as admitted:
        if not admitted:
            raise RuntimeError(f'{batch.name} stopped: {stop.read_text()}')
        if args.auth == 'api':
            from api_budget import budget
            reason = budget()
            if reason:
                stop.write_text(reason)
                raise RuntimeError(reason)
        if not dest.exists():
            try:
                trial(args, name, dest, task)
            except Exception:
                if not stop.exists():
                    stop.write_text(f'error {dest.relative_to(batch)}')
                raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest='action', required=True)
    for action in ('check', 'run', 'report'):
        p = sub.add_parser(action)
        if action != 'check':
            p.add_argument('batch')
        if action != 'report':
            p.add_argument('suite', choices=tasks)
            p.add_argument('model', choices=models)
            p.add_argument('runners', nargs='+', choices=['bh', 'pi', 'oppi', 'oppi-v2', 'opencode'])
        if action == 'run':
            p.add_argument('--auth', choices=['oauth', 'api'], default='oauth')
        elif action == 'check':
            p.set_defaults(auth='offline')
    args = parser.parse_args()
    if args.action != 'check':
        if not re.fullmatch(r'[\w-]+', args.batch):
            parser.error('invalid batch')
        batch = lab / 'data/runs/match' / args.batch
    if args.action == 'report':
        report(batch)
    else:
        if 'opencode' in args.runners and (args.suite != 'tb' or args.model != 'luna' or args.auth == 'api'):
            parser.error('OpenCode pilot: tb luna only, OAuth for live runs')
        live = args.action == 'run'
        if live and sp.call(['mountpoint', '-q', lab/'data']):
            parser.error('mount lab/data first')
        if live:
            load_api_key(args.auth)
        for name in dict.fromkeys(args.runners):
            dest = batch / args.suite / args.model / name if live else None
            if dest and dest.exists():
                print('skip existing:', dest)
                continue
            if live:
                dispatch(args, name, dest)
            else:
                trial(args, name, dest)
        if live:
            report(batch)
