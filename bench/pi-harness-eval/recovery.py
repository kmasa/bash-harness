"""Bounded retries for interrupted Pi match trials, never for task outcomes."""
from email.utils import parsedate_to_datetime
import fcntl
import json
import time

import requests

def stream_failure(event, deep, stop):
    error = (event.get('response') or {}).get('error') or event.get('error') or event
    if isinstance(error, dict) and error.get('message') == 'Request blocked.':
        (deep/'status').write_text('blocked')
        return
    stop.write_text(event['type'])



class Interrupted(Exception):
    def __init__(self, reason, after=0):
        super().__init__(reason)
        self.after = after


def temporary(response):
    status = response.status_code
    if status not in (429, 500, 502, 503, 504):
        return
    try:
        error = response.json().get('error') or {}
    except (ValueError, AttributeError):
        error = {}
    code = error.get('code') or error.get('type')
    if code in ('insufficient_quota', 'billing_hard_limit_reached', 'subscription_sharing_user_unavailable'):
        return
    if status == 429 and code != 'rate_limit_exceeded':
        return
    value = response.headers.get('Retry-After', '')
    try:
        after = int(value) if value.isdigit() else parsedate_to_datetime(value).timestamp() - time.time()
    except (ValueError, TypeError, OverflowError):
        after = 0
    raise Interrupted(f'HTTP {status}', max(0, after))


def network_error(exc):
    if isinstance(exc, requests.exceptions.SSLError):
        raise exc
    return Interrupted(type(exc).__name__)


def check_pi_timeout(deep):
    with (deep/'events').open() as events:
        for line in events:
            event = json.loads(line)
            if event.get('type') != 'message_end':
                continue
            msg = event['message']
            if msg.get('stopReason') == 'error' and msg.get('errorMessage', '').startswith('Request timed out.'):
                raise Interrupted('Pi request timeout')


def streak(stop, failed):
    with (stop.parent/'network-streak').open('a+') as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.seek(0)
        count = int(f.read() or 0) + 1 if failed else 0
        f.truncate(0)
        f.write(str(count))
        if count >= 3 and not stop.exists():
            stop.write_text('3 consecutive cells exhausted network retries')


def run(pilot, root, stop, budget):
    attempt = 0
    while True:
        if stop.exists():
            raise RuntimeError(stop.read_text())
        reason = budget() if budget else None
        if reason:
            stop.write_text(reason)
            raise RuntimeError(reason)
        try:
            pilot()
        except Interrupted as exc:
            deep = root/'deep'
            wait = max(5 * 2**attempt, exc.after)
            held = attempt == 3 or wait > 300
            record = dict(attempt=attempt+1, error=str(exc), retry_seconds=None if held else wait,
                          retry_after=exc.after)
            (deep/'interruption.json').write_text(json.dumps(record))
            print(root, record, flush=True)
            if stop.exists():
                raise
            if held:
                (deep/'status').write_text('deferred')
                streak(stop, True)
                return
            deep.rename(root/f'interrupted-{attempt+1}')
            attempt += 1
            until = time.monotonic() + wait
            while not stop.exists() and (left := until - time.monotonic()) > 0:
                time.sleep(min(left, 1))
        else:
            status = root/'deep/status'
            saved = root/'blocked-1'
            if status.is_file() and status.read_text() == 'blocked' and not saved.exists() and not stop.exists():
                print(root, 'Request blocked. Retrying cell once.', flush=True)
                status.parent.rename(saved)
                continue
            streak(stop, False)
            return
