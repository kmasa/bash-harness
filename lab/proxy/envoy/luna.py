# /// script
# dependencies = ["xds-protos==1.86.1", "PyYAML==6.0.5"]
# ///
"""One OpenCode Responses request through Envoy. Local mock unless --live."""
import argparse
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import secrets
from socketserver import UnixStreamServer
import subprocess
import tempfile
from threading import Thread
import time

import yaml
from replay import replay
from smoke import Mock, calls, sse

here = Path(__file__).resolve().parent
model = 'gpt-6-luna'
client = secrets.token_hex(24)


class Gate(BaseHTTPRequestHandler):
    used = False

    multiple = False
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['content-length'])))
        if ((Gate.used and not Gate.multiple) or self.headers.get('authorization') != 'Bearer '+client
                or body.get('model') != model or body.get('reasoning', {}).get('effort') != 'low'
                or not body.get('stream')):
            self.send_response_only(403)
        else:
            Gate.used = True
            self.send_response_only(200)
            self.send_header('authorization', 'Bearer '+token)
        self.send_header('content-length', '0')
        self.end_headers()


def config(sock, live, address='127.0.0.1', port=18080, *, processor=False):
    resources = yaml.safe_load((here/'mock.yaml').read_text())['static_resources']
    resources['listeners'][0]['address']['socket_address'].update(address=address, port_value=port)
    hcm = resources['listeners'][0]['filter_chains'][0]['filters'][0]['typed_config']
    route = hcm['route_config']['virtual_hosts'][0]['routes'][0]
    route['match']['headers'][1]['string_match']['exact'] = 'Bearer '+client
    route['request_headers_to_add'] = [dict(header=dict(key='accept-encoding', value='identity'),
                                             append_action='OVERWRITE_IF_EXISTS_OR_ADD')]
    route['route']['timeout'] = '90s'
    resources['clusters'].append(dict(name='gate', type='STATIC', connect_timeout='1s',
        load_assignment=dict(cluster_name='gate', endpoints=[dict(lb_endpoints=[
            dict(endpoint=dict(address=dict(pipe=dict(path=sock))))])])))
    if processor:
        resources['clusters'][-1]['http2_protocol_options'] = {}
        resources['listeners'][0]['per_connection_buffer_limit_bytes'] = 16777216
        # Pi owns the 300s idle deadline; don't cap an active SSE stream.
        route['route'].update(timeout='0s', idle_timeout='330s')
        log = hcm['access_log'][0]['typed_config']['log_format']['json_format']
        log.update(flags='%RESPONSE_FLAGS%', details='%RESPONSE_CODE_DETAILS%')
        # Replace the tap filter so credentials and payloads are not recorded.
        hcm['http_filters'][0] = dict(name='envoy.filters.http.ext_proc', typed_config={
            '@type':'type.googleapis.com/envoy.extensions.filters.http.ext_proc.v3.ExternalProcessor',
            'grpc_service':dict(envoy_grpc=dict(cluster_name='gate')),
            'message_timeout':'60s',
            'processing_mode':dict(request_body_mode='BUFFERED', response_body_mode='STREAMED',
                                   request_trailer_mode='SKIP', response_trailer_mode='SKIP')})
    else:
        add_gate(hcm)
    if live:
        upstream(resources['clusters'][0], route)
    return json.dumps(dict(static_resources=resources))


def add_gate(hcm):
    hcm['http_filters'].insert(1, dict(name='envoy.filters.http.ext_authz', typed_config={
        '@type': 'type.googleapis.com/envoy.extensions.filters.http.ext_authz.v3.ExtAuthz',
        'transport_api_version': 'V3',
        'with_request_body': dict(max_request_bytes=1048576),
        'http_service': dict(server_uri=dict(uri='http://gate', cluster='gate', timeout='3s'),
            authorization_response=dict(allowed_upstream_headers=dict(patterns=[dict(exact='authorization')])))}))
    # Single worker: reject retries locally after an auth or quota failure.
    hcm['http_filters'].insert(1, dict(name='envoy.filters.http.lua', typed_config={
        '@type':'type.googleapis.com/envoy.extensions.filters.http.lua.v3.Lua',
        'default_source_code':dict(inline_string="""
local stopped = false
function envoy_on_request(h)
  if stopped then h:respond({[":status"]="400"}, "trial stopped") end
end
function envoy_on_response(h)
  local s = h:headers():get(":status")
  if s == "401" or s == "403" or s == "429" then stopped = true end
end
""")}))


def upstream(cluster, route):
    host = 'api.openai.com'
    route['route']['host_rewrite_literal'] = host
    cluster.update(type='LOGICAL_DNS', dns_lookup_family='V4_ONLY')
    endpoint = cluster['load_assignment']['endpoints'][0]['lb_endpoints'][0]['endpoint']
    endpoint['address']['socket_address'] = dict(address=host, port_value=443)
    cluster['transport_socket'] = dict(name='envoy.transport_sockets.tls', typed_config={
        '@type':'type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.UpstreamTlsContext',
        'sni':host, 'common_tls_context':dict(validation_context=dict(
            trusted_ca=dict(filename='/etc/ssl/certs/ca-certificates.crt'),
            match_typed_subject_alt_names=[dict(san_type='DNS', matcher=dict(exact=host))]))})


def settings(url, permission):
    cfg = {'enabled_providers':['openai'], 'agent':{'title':{'disable':True}},
           'permission':permission, 'provider':{'openai':{
               'options':{'baseURL':url,'apiKey':client},
               'models':{model:{'name':model,'reasoning':True,'options':{'reasoningEffort':'low','store':False}}}}}}
    return json.dumps(cfg)


def run(home):
    return subprocess.run(['opencode','run','--format','json','-m','openai/'+model,
                           'Reply with exactly OK. Do not use tools.'], cwd=home,
        env=dict(PATH=os.environ['PATH'],HOME=home,OPENCODE_CONFIG_CONTENT=settings('http://127.0.0.1:18080/v1','deny'),
                 OPENCODE_DISABLE_MODELS_FETCH='1',OPENCODE_DISABLE_AUTOUPDATE='1'),
        stdout=subprocess.PIPE, timeout=110)


class Trial:
    def __init__(self, out, live, stopped):
        global token
        self.out = out
        self.stopped = stopped
        self.live = live
        self.tmp = tempfile.TemporaryDirectory()
        if live:
            try:
                token = subprocess.check_output(['pi','auth','print-bearer-token','--provider','openai',
                    '--min-expiry','7m'],text=True,timeout=45).strip()
                if not token:
                    raise ValueError('empty token')
            except (subprocess.SubprocessError, ValueError):
                stopped.write_text('authentication failed')
                raise
        else:
            token = 'upstream-mock'
            self.mock = HTTPServer(('127.0.0.1',18081), Mock)
            Thread(target=self.mock.serve_forever, daemon=True).start()
        Gate.multiple = True
        self.gate = UnixStreamServer(self.tmp.name+'/gate', Gate)
        Thread(target=self.gate.serve_forever, daemon=True).start()
        cfg = Path(self.tmp.name)/'config.json'
        cfg.write_text(config(self.gate.server_address, live, '172.18.0.1', 18080))
        self.proxy = subprocess.Popen(['envoy','--disable-hot-restart','--concurrency','1','-l','error','-c',cfg],cwd=out)
        time.sleep(.6)
        if self.proxy.poll() is not None:
            raise RuntimeError('Envoy failed')

    def shutdown(self):
        if self.proxy is None:
            return
        self.proxy.terminate()
        self.proxy.wait()
        self.proxy = None
        self.gate.shutdown()
        self.gate.server_close()
        self.tmp.cleanup()
        if not self.live:
            self.mock.shutdown()
            self.mock.server_close()
        if not Gate.used:
            return
        rows = sorted(replay(self.out), key=lambda pair:pair[0]['start'])
        with (self.out/'report.jsonl').open('w') as report, (self.out/'usage').open('w') as usage:
            for row, data in rows:
                print(json.dumps(row), file=report)
                if row['status'] in (401,403,429):
                    self.stopped.write_text(f"HTTP {row['status']}")
                if row['usage']:
                    print(json.dumps(row['usage']), file=usage)
        if not rows or any(r['outcome'] != 'completed' or not r['usage'] for r,_ in rows):
            raise RuntimeError('incomplete OpenCode capture; inspect report.jsonl')
        if not self.live:
            assert calls == [(['Bearer upstream-mock'],rows[0][1]['request'])]
            assert rows[0][1]['response'] == sse
            assert json.loads(rows[0][1]['request'])['tools']
        (self.out/'rules-ok').touch()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('output', type=Path)
    parser.add_argument('--live', action='store_true')
    args = parser.parse_args()
    os.umask(0o077)
    out = args.output.resolve()
    if args.live and not (here.parents[1]/'data').is_mount():
        raise SystemExit('lab/data not mounted')
    out.mkdir()
    if args.live:
        token = subprocess.check_output(['pi','auth','print-bearer-token','--provider','openai',
                                         '--min-expiry','5m'],text=True,timeout=45).strip()
        if not token:
            raise SystemExit('no OAuth token')
    else:
        token = 'upstream-mock'
        server = HTTPServer(('127.0.0.1',18081), Mock)
        Thread(target=server.serve_forever, daemon=True).start()

    with tempfile.TemporaryDirectory() as tmp:
        gate = UnixStreamServer(tmp+'/gate', Gate)
        Thread(target=gate.serve_forever, daemon=True).start()
        cfg = Path(tmp)/'config.json'
        cfg.write_text(config(gate.server_address, args.live))
        home = Path(tmp)/'home'
        home.mkdir()
        proxy = subprocess.Popen(['envoy','--disable-hot-restart','--concurrency','1','-l','error','-c',cfg],cwd=out)
        try:
            time.sleep(.6)
            if proxy.poll() is not None:
                raise SystemExit('Envoy failed')
            result = run(home)
        finally:
            proxy.terminate()
            proxy.wait()
        (out/'opencode.jsonl').write_bytes(result.stdout)
    if any(token.encode() in p.read_bytes() for p in out.iterdir()):
        raise SystemExit('credential in capture')
    rows = list(replay(out))
    (out/'report.jsonl').write_text(''.join(json.dumps(row)+'\n' for row,_ in rows))
    for row,data in rows:
        req = json.loads(data['request'])
        print(row['status'],req['model'],req.get('reasoning'),row['outcome'],row['requestBytes'],row['responseBytes'])
    if not Gate.used or len(rows)!=1 or rows[0][0]['outcome']!='completed' or not rows[0][0]['usage']:
        raise SystemExit('incomplete; inspect private output, do not retry automatically')
    if not args.live:
        assert calls == [(['Bearer upstream-mock'],rows[0][1]['request'])]
        assert rows[0][1]['response'] == sse
    result.check_returncode()
    assert b'OK' in result.stdout
