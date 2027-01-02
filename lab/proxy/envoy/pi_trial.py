"""Pi match policy and usage accounting for Envoy's ext_proc filter."""
import atexit
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time

import grpc
from envoy.service.ext_proc.v3 import external_processor_pb2 as pb
from envoy.service.ext_proc.v3 import external_processor_pb2_grpc as rpc
import requests

import luna
import match_auth
import recovery


def headers(message):
    return {h.key: h.raw_value.decode('latin1') for h in message.headers.headers}


def reject(code=400):
    return pb.ProcessingResponse(immediate_response=dict(status=dict(code=code)))


class Trial(rpc.ExternalProcessorServicer):
    interrupted = None

    def __init__(self, out, live, stopped, name, model, effort, mode, gateway, budget):
        self.out, self.live, self.stopped = out, live, stopped
        self.name, self.model, self.effort = name, model, effort
        self.mode, self.budget = mode, budget
        self.tmp = tempfile.TemporaryDirectory()
        sock = self.tmp.name+'/processor'
        self.gate = grpc.server(ThreadPoolExecutor(max_workers=4),
                                options=[('grpc.max_receive_message_length', 17*1024**2)])
        rpc.add_ExternalProcessorServicer_to_server(self, self.gate)
        self.gate.add_insecure_port('unix:'+sock)
        self.gate.start()
        with socket.socket() as s:
            s.bind((gateway, 0))
            self.port = s.getsockname()[1]
        cfg = Path(self.tmp.name)/'config.json'
        cfg.write_text(luna.config(sock, live, gateway, self.port, processor=True))
        self.proxy = subprocess.Popen(['envoy','--disable-hot-restart','--concurrency','1',
                                       '-l','error','-c',cfg], cwd=out)
        atexit.register(self.shutdown)
        for _ in range(100):
            if self.proxy.poll() is not None:
                raise RuntimeError('Envoy failed')
            try:
                with socket.create_connection((gateway, self.port), timeout=.1):
                    return
            except OSError:
                time.sleep(.05)
        raise RuntimeError('Envoy not ready')

    def shutdown(self):
        if self.proxy is None:
            return
        self.proxy.terminate()
        self.proxy.wait()
        self.proxy = None
        self.gate.stop(0).wait()
        self.tmp.cleanup()
        atexit.unregister(self.shutdown)

    def prepare(self, body, names):
        b = json.loads(body)
        if b.get('model') != self.model or not b.get('stream'):
            return reject(403)
        b['input'] = [i for i in b['input'] if i.get('type') != 'configuration_update']
        for k in ('prompt_cache_retention','prompt_cache_options','temperature','max_output_tokens'):
            b.pop(k, None)
        if self.effort:
            b.setdefault('reasoning', {})['effort'] = self.effort
        if not (self.out/'rules-ok').exists():
            if not self.live:
                (self.out/'probe.json').write_text(json.dumps(b))
                (self.out/'probe-headers.json').write_text(json.dumps(names))
            tools = b.get('tools', [])+[t for item in b['input'] for t in item.get('tools', [])]
            if self.name == 'bh' and (not any(t.get('type') == 'custom' and t.get('name') == 'bash'
                                              for t in tools) or 'AFK_TASK_DONE' in str(b)):
                return reject()
            if self.name.startswith('oppi') and 'OPPI' not in str(b).upper() and 'each call runs in a fresh shell' not in str(b):
                return reject()
            (self.out/'rules-ok').touch()
        if not self.live or self.stopped.exists() or self.interrupted or (self.out/'status').exists():
            return reject()
        if self.budget:
            reason = self.budget()
            if reason:
                self.stopped.write_text(reason)
                return reject()
        try:
            key = match_auth.key(self.mode)
        except (subprocess.SubprocessError, SystemExit):
            self.stopped.write_text('authentication failed')
            return reject()
        payload = json.dumps(b).encode()
        mutations = [dict(header=dict(key=k, raw_value=v), append_action='OVERWRITE_IF_EXISTS_OR_ADD')
                     for k, v in [('authorization', ('Bearer '+key).encode()),
                                  ('content-length', str(len(payload)).encode())]]
        return pb.ProcessingResponse(request_body=dict(response=dict(
            header_mutation=dict(set_headers=mutations), body_mutation=dict(body=payload))))

    def event(self, event):
        kind = event.get('type')
        if kind in ('error','response.failed'):
            recovery.stream_failure(event, self.out, self.stopped)
        usage = (event.get('response') or {}).get('usage')
        if usage and kind in ('response.completed','response.incomplete','response.failed'):
            if self.budget:
                self.budget(os.environ['BH_MATCH_CELL'], self.model, usage)
            with (self.out/'usage').open('a') as f:
                print(json.dumps(usage), file=f)
        return kind in ('response.completed','response.incomplete','response.failed','error')

    def finish(self, r, terminal):
        if self.mode in ('api', 'oauth'):
            try:
                recovery.temporary(r)
                if r.ok and not terminal:
                    raise recovery.Interrupted('missing SSE terminal event')
            except recovery.Interrupted as exc:
                self.interrupted = exc
                return
        if r.status_code in (401,403,429):
            error = {}
            if self.mode == 'api':
                try:
                    error = r.json().get('error') or {}
                except ValueError:
                    pass
                (self.out/'api-error.json').write_text(json.dumps(dict(status=r.status_code,
                    request_id=r.headers.get('x-request-id'), code=error.get('code'),
                    type=error.get('type'), param=error.get('param'))))
            self.stopped.write_text(f'HTTP {r.status_code} '+str(error.get('code') or ''))

    def Process(self, requests_iter, context):
        pending = b''
        terminal = False
        r = requests.Response()
        r._content = b''
        for msg in requests_iter:
            if msg.HasField('request_headers'):
                h = headers(msg.request_headers)
                if (h.get('authorization') != 'Bearer '+luna.client or h.get(':method') != 'POST'
                        or h.get(':path') != '/v1/responses' or msg.request_headers.end_of_stream):
                    yield reject(403)
                    return
                yield pb.ProcessingResponse(request_headers=dict())
            elif msg.HasField('request_body'):
                result = self.prepare(msg.request_body.body, list(h))
                yield result
                if result.HasField('immediate_response'):
                    return
            elif msg.HasField('response_headers'):
                r.headers.update(headers(msg.response_headers))
                r.status_code = int(r.headers[':status'])
                if self.mode == 'api':
                    scope = {k:hashlib.sha256(r.headers[k].encode()).hexdigest()[:12]
                             for k in ('openai-organization','openai-project') if k in r.headers}
                    with (self.out/'api-requests.jsonl').open('a') as f:
                        print(json.dumps(dict(status=r.status_code, request_id=r.headers.get('x-request-id'),
                                              model=self.model, scope=scope)), file=f)
                if msg.response_headers.end_of_stream:
                    self.finish(r, terminal)
                yield pb.ProcessingResponse(response_headers=dict())
            elif msg.HasField('response_body'):
                chunk = msg.response_body
                if not r.ok:
                    r._content += chunk.body
                else:
                    lines = (pending+chunk.body).split(b'\n')
                    pending = b'' if chunk.end_of_stream else lines.pop()
                    for line in lines:
                        if line.startswith(b'data: {'):
                            terminal |= self.event(json.loads(line[6:]))
                if chunk.end_of_stream:
                    self.finish(r, terminal)
                yield pb.ProcessingResponse(response_body=dict())
