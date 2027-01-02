# /// script
# dependencies = ["xds-protos==1.86.1"]
# ///
"""Run inside a fresh network namespace. No provider credentials required."""
import http.client
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import subprocess
import tempfile
from threading import Thread
import time

from replay import recover

calls = []
usage = dict(input_tokens=123, input_tokens_details=dict(cached_tokens=64),
             output_tokens=5, output_tokens_details=dict(reasoning_tokens=0), total_tokens=128)
message = dict(id='msg_1', type='message', role='assistant', status='completed',
               content=[dict(type='output_text', text='雪OK', annotations=[])])
response = dict(id='resp_1', object='response', model='gpt-5', created_at=1700000000)
item = dict(output_index=0, item_id='msg_1', content_index=0)
events = [
    dict(type='response.created', response=dict(response, status='in_progress', output=[])),
    dict(type='response.output_item.added', output_index=0, item=dict(message, status='in_progress', content=[])),
    dict(type='response.output_text.delta', **item, delta='雪OK'),
    dict(type='response.output_item.done', output_index=0, item=message),
    dict(type='response.completed', response=dict(response, status='completed', output=[message], usage=usage)),
]
sse = b''.join(('data: '+json.dumps(dict(e, sequence_number=i), ensure_ascii=False)+'\n\n').encode()
               for i, e in enumerate(events))


class Mock(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        calls.append((self.headers.get_all('authorization'), body))
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        split = sse.index('雪'.encode()) + 1
        self.wfile.write(sse[:split])
        time.sleep(.05)
        self.wfile.write(sse[split:])


def check():
    for _ in range(100):
        try:
            client = http.client.HTTPConnection('127.0.0.1', 18080)
            client.request('POST', '/v1/responses', headers={'Authorization': 'Bearer wrong'})
            assert client.getresponse().status == 403
            client.close()
            break
        except ConnectionRefusedError:
            time.sleep(.05)
    else:
        raise RuntimeError('Envoy not ready')
    config = {'enabled_providers': ['openai'], 'provider': {'openai': {
        'options': {'baseURL': 'http://127.0.0.1:18080/v1', 'apiKey': 'dummy'},
        'models': {'gpt-5': {'options': {'reasoningEffort': 'low'}}}}}}
    if os.getenv('NO_TITLE'):
        config['agent'] = {'title': {'disable': True}}
    result = subprocess.run(['opencode', 'run', '--format', 'json', '-m', 'openai/gpt-5', 'Reply OK'],
                            env=dict(PATH=os.environ['PATH'], HOME=os.getcwd(),
                                     OPENCODE_CONFIG_CONTENT=json.dumps(config),
                                     OPENCODE_DISABLE_MODELS_FETCH='1', OPENCODE_DISABLE_AUTOUPDATE='1'),
                            stdout=subprocess.PIPE, text=True, timeout=30, check=True)
    assert '雪OK' in result.stdout, result.stdout
    paths = list(Path('.').glob('trace*'))
    assert all(b'upstream-mock' not in p.read_bytes() for p in paths)
    traces = [recover(p) for p in paths]
    assert len(calls) == (1 if os.getenv('NO_TITLE') else 2)
    main = False
    for auth, raw in calls:
        assert auth == ['Bearer upstream-mock']
        request = json.loads(raw)
        tools = request.get('tools', [])
        if tools:
            assert request['model'] == 'gpt-5' and request['reasoning']['effort'] == 'low'
            assert request['stream']
            main = True
        else:
            assert 'title generator' in str(request['input'])
        print('main' if tools else 'title', request['model'], request['reasoning']['effort'],
              len(tools), 'tools', len(raw), 'request bytes')
        valid = [t for t in traces if t['request'] == raw]
        assert len(valid) == 1 and valid[0]['response'] == sse
    assert main
    print('OK: all request and SSE bytes match, including usage; no upstream token in Tap')


if __name__ == '__main__':
    if [line.split(':')[0].strip() for line in Path('/proc/net/dev').read_text().splitlines()[2:]] != ['lo']:
        raise SystemExit('Run inside unshare -n with only loopback enabled')
    with tempfile.TemporaryDirectory() as work:
        os.chdir(work)
        server = HTTPServer(('127.0.0.1', 18081), Mock)
        Thread(target=server.serve_forever, daemon=True).start()
        proxy = subprocess.Popen(['envoy', '--disable-hot-restart', '--concurrency', '1', '-l', 'error',
                                  '-c', Path(__file__).with_name('mock.yaml')])
        try:
            check()
        finally:
            proxy.terminate()
            proxy.wait()
