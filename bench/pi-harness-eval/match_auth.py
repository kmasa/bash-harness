import os
from pathlib import Path
import subprocess
import time

_token = None
_until = 0


def key(mode):
    global _token, _until
    if mode == 'api':
        if not os.environ.get('OPENAI_API_KEY'):
            raise SystemExit('--auth api requires OPENAI_API_KEY')
        return os.environ['OPENAI_API_KEY']
    if mode != 'oauth':
        raise ValueError('unknown auth mode')
    if time.monotonic() >= _until:
        helper = Path(__file__).resolve().parents[2] / 'lab/match-oauth.mjs'
        _token = subprocess.check_output(['node', helper], text=True, timeout=45)
        _until = time.monotonic() + 240
    return _token
