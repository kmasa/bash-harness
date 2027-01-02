# /// script
# dependencies = ["xds-protos==1.86.1", "PyYAML==6.0.5", "grpcio==1.86.1", "requests"]
# ///
from pathlib import Path
import json,subprocess as sp,sys,secrets,time
import os,shutil
base=Path(__file__).resolve().parent
# Docker runs outside the AWD fork's mount namespace.
src=Path('/src')
volume=Path('/var/lib/awd/volume')
docker_src=src
if volume.is_dir() and base.is_relative_to(src):
 fsroot=sp.check_output(['findmnt','-T',str(base),'-no','FSROOT'],text=True).splitlines()[-1]
 candidate=volume/fsroot.lstrip('/')
 if candidate.is_dir() and candidate.samefile(src):docker_src=candidate
def docker_path(path):
 path=Path(path)
 return docker_src/path.relative_to(src) if path.is_relative_to(src) else path
task=base.parents[1]/'lab/cache/deepswe/claude-code-by-agents-recursive-delegation'
name,effort='bh','medium'
import tomllib
agent=int(os.environ.get('BH_MATCH_SECONDS',1200))
verify=180
model='gpt-6-luna'
if len(sys.argv)>4:
 task=Path(sys.argv[4])
 name,model,effort=sys.argv[5:]
limits=tomllib.loads((task/'task.toml').read_text())
tb=task.parent.name=='tb'
live=sys.argv[2]=='live'
os.environ['PATH']=str(base.parents[1]/'lab/cache')+os.pathsep+os.environ['PATH']
import recovery
recover = live and os.environ.get('BH_MATCH_AUTH')=='api' and 'BH_MATCH_CELL' in os.environ and 'BH_MATCH_STOP' in os.environ
if recover:
 sys.path.insert(0,str(base.parents[1]/'lab'))
 from api_budget import budget
def pilot(name):
 root=Path(sys.argv[1]).resolve()
 out=root/'deep'
 out.mkdir()
 pw=secrets.token_hex(24)
 stopped=Path(os.environ.get('BH_MATCH_STOP',out/'upstream-error'))
 oc=name=='opencode'
 personal=os.getenv('BH_MATCH_AUTH')=='personal'
 if oc:
  sys.path.insert(0,str(base.parents[1]/'lab/proxy/envoy'))
  import luna
  if not tb or model!=luna.model or effort!='low' or stopped.exists():raise RuntimeError('invalid OpenCode trial')
  os.umask(0o077)
  server=luna.Trial(out,live,stopped)
  cfg={}
 elif personal:
  cfg={}
 else:
  sys.path.insert(0,str(base.parents[1]/'lab/proxy/envoy'))
  import pi_trial
  pw=pi_trial.luna.client
  gateway=os.getenv('BH_RAPID_GATEWAY','172.18.0.1')
  server=pi_trial.Trial(out,live,stopped,name,model,effort if len(sys.argv)>4 else None,
                        os.getenv('BH_MATCH_AUTH','oauth'),gateway,budget if recover else None)
  cfg={'providers':{'openai':{'baseUrl':f'http://{gateway}:{server.port}/v1'}}}
 path='/tmp/pi/models.json'
 prompt=(task/'instruction.md').read_text()
 cattrs=task.name=='cattrs-partial-structuring-recovery'
 if cattrs and os.getenv('BH_LITE_ORIGINAL_PROMPT')!='1':
  prompt+='\n\nEnvironment: Shell commands have no public internet access. Package downloads are unavailable.\n'
 (out/'prompt').write_text(prompt)
 (out/'models.json').write_text(json.dumps(cfg))
 image=limits['environment']['docker_image']
 resources=['--memory=8192m','--cpus=2']
 env={'PI_CODING_AGENT_DIR':'/tmp/pi','OPENAI_API_KEY':pw}
 mounts={Path(sys.argv[3])/'extensions/bash-harness':'/opt/bh',Path(os.environ.get('BH_EVAL_WORK',base))/'node_modules':'/opt/node_modules',Path(shutil.which('node')).resolve():'/opt/bin/node',out/'models.json':path,'/usr/bin/rg':'/usr/bin/rg',out/'prompt':'/tmp/prompt'}
 mounts[base.parent.parent/'runtime']='/opt/ruby'
 if tb:mounts['/lib/x86_64-linux-gnu/libatomic.so.1']='/usr/lib/x86_64-linux-gnu/libatomic.so.1'
 ext=''
 if oc:
  mounts={out/'prompt':'/tmp/prompt','/usr/bin/rg':'/usr/bin/rg'}
  env={'OPENCODE_CONFIG_CONTENT':luna.settings('http://172.18.0.1:18080/v1','allow'),
       'OPENCODE_DISABLE_MODELS_FETCH':'1','OPENCODE_DISABLE_AUTOUPDATE':'1'}
 elif name=='bh':
  ext='-e /opt/bh/index.ts'
  if os.getenv('BH_MATCH_LESS')=='1':ext+=' --less'
 else:
  del mounts[Path(sys.argv[3])/'extensions/bash-harness']
  if name!='pi':
   mounts[Path(sys.argv[3])/'extension.ts']='/opt/extension.ts'
   ext='-e /opt/extension.ts'
 if personal:
  mounts[base.parents[1]/'lab/personal-agent.mjs']='/opt/personal-agent.mjs'
  env={'PI_CODING_AGENT_DIR':'/tmp/pi','BH_PERSONAL':os.environ['BH_PERSONAL']}
 if cattrs and os.getenv('BH_CATTRS_FAST')=='1':
  env['FAST']='1'
 cid=sp.check_output(['docker','run','-d','--network','bh-lite-internal',*resources,*[a for k,v in mounts.items() for a in ('-v',f'{docker_path(k)}:{v}:ro')],*[arg for k,v in env.items() for arg in ('-e',k+'='+v)],image,'sleep',str(agent+verify+120)],text=True).strip()
 try:
  cmd="set -e; export PATH=/opt/ruby/bin:/opt/bin:/opt/bh/bin:$PATH\n"
  if not tb:cmd+="""cd /app
git config --global --add safe.directory /app
git config --global user.email agent@example.com
git config --global user.name Agent
"""
  cmd+="""echo '{"retry":{"enabled":false}}' >/tmp/pi/settings.json
"""
  config=json.dumps(dict(afk=os.getenv('BH_MATCH_AFK')=='1',boostthink=False))
  if name=='bh' and os.getenv('BH_AAED_PREVIEW')=='0':cmd+='export BH_AAED_PREVIEW=0\n'
  cmd+=f"echo '{config}' >/tmp/pi/bash-harness.json\n"
  if personal:
   if name=='bh':cmd+='mkdir -p /tmp/pi/extensions; ln -s /opt/bh/index.ts /tmp/pi/extensions/bh.ts\n'
   cmd+='node /opt/personal-agent.mjs'
  else:
   cmd+=f'/opt/node_modules/.bin/pi --model openai/{model} --thinking {effort} --offline --no-session -ne -ns -nc --no-mcp -p --mode json {ext} -- "$(cat /tmp/prompt)"'
  if oc:
   sp.run(['docker','cp',str(Path(shutil.which('opencode')).resolve()),cid+':/opt/opencode'],check=True)
   cmd=f'/opt/opencode run --format json -m openai/{model} "$(cat /tmp/prompt)"'
  if not live and name=='bh':sp.run(['docker','exec',cid,'bash','-ec',"""export PATH=/opt/ruby/bin:/opt/bin:/opt/bh/bin:$PATH; source /opt/bh/bin/preview.bash; echo old >/tmp/foo; printf '@@1c\\nnew\\n' | aaed /tmp/foo; cat /tmp/foo; rg --version|head -1"""],check=True)
  if live and name=='bh':
   cmd=f'export BH_MATCH_DEADLINE_MS={int((time.time()+agent)*1000)}\n'+cmd
  timed_out=False
  start=time.monotonic()
  try:
   with (out/'events').open('w') as f,(out/'pi-stderr.txt').open('w') as e:r=sp.run(['docker','exec',cid,'bash','-c',cmd],stdout=f,stderr=e,timeout=agent if live else 35)
  except sp.TimeoutExpired:
   if os.environ.get('BH_DEFER_SCORE')!='1':raise
   timed_out=True
  finally:
   elapsed=round(time.monotonic()-start,1)
   (out/'seconds').write_text(str(elapsed))
  if timed_out:
   # Killing the docker exec client does not stop the agent. Restart only sleep for git.
   sp.run(['docker','kill',cid],check=True)
   (out/'agent-status').write_text('timeout')
   if not tb:sp.run(['docker','start',cid],check=True)
  else:print(name,r.returncode,elapsed,(out/'pi-stderr.txt').read_text()[:500],flush=True)
  if not personal:server.shutdown()
  if personal:
   if not timed_out:r.check_returncode()
   with (out/'usage').open('w') as usage:
    for line in (out/'events').read_text().splitlines():
     if not line.startswith('{'):continue
     msg=json.loads(line).get('message',{})
     if msg.get('role')=='assistant':print(json.dumps(msg['usage']),file=usage)
   if not (out/'usage').stat().st_size:raise RuntimeError('no Pi usage')
   (out/'rules-ok').touch()
  if not timed_out and not (out/'rules-ok').exists():raise RuntimeError(f'{name} request not confirmed')
  if not live and os.environ.get('BH_PROXY_ONLY')=='1':
   if not oc and not personal:
    headers=json.loads((out/'probe-headers.json').read_text())
    body=json.loads((out/'probe.json').read_text())
    if 'session-id' not in headers or not body.get('prompt_cache_key'):
     raise RuntimeError(f'{name}: missing session-id or prompt_cache_key')
   print(name,model,'POST /v1/responses confirmed',flush=True)
   return
  if (out/'status').exists():
   print(name,'blocked: Request blocked.',flush=True)
   return
  if live and not timed_out:
   if stopped.exists():raise RuntimeError(stopped.read_text())
   if not oc and not personal and server.interrupted:raise server.interrupted
   if not oc and not personal and 'BH_MATCH_STOP' in os.environ:
    recovery.check_pi_timeout(out)
   r.check_returncode()
   if not (out/'usage').exists():raise RuntimeError('no API usage')
   with (out/'events').open() as events:
    for line in events:
     e=json.loads(line)
     if oc and e['type']=='error':raise RuntimeError('OpenCode error; inspect events')
     if e['type']=='message_end' and e['message'].get('stopReason') in ('error','aborted'):
      raise RuntimeError('Pi error; inspect events')
  if tb:
   server.shutdown()
   if os.environ.get('BH_DEFER_SCORE') == '1':
    if task.name != 'fix-git':raise RuntimeError('missing TB snapshot adapter')
    (out/'artifacts').mkdir()
    with (out/'artifacts/site.tar').open('wb') as archive:
     sp.run(['docker','cp',cid+':/app/personal-site','-'],stdout=archive,check=True)
    if timed_out and stopped.exists():raise RuntimeError(stopped.read_text())
    return
   sp.run(['docker','cp',str(task.parent/'pytest'),cid+':/opt/pytest'],check=True)
   test='PYTHONPATH=/opt/pytest python3 -m pytest /tests/test_outputs.py -rA'
  else:
   collect=limits['verifier']['collect'][0]['command']
   if os.environ.get('BH_DEFER_SCORE')=='1':
    # Keep the task's HEAD-only patch for scoring. Also capture dirty and new files.
    base_rev=collect.split('git diff --binary ')[1].split()[0]
    collect+=f"""
set -e
export GIT_INDEX_FILE=$(mktemp -d)/index
git read-tree HEAD
git add -A
git diff --binary --cached {base_rev} > /logs/artifacts/worktree.patch
"""
   sp.run(['docker','exec',cid,'bash','-ec',collect],check=True,timeout=300)
   sp.run(['docker','cp',cid+':/logs/artifacts',str(out)],check=True)
   if os.environ.get('BH_DEFER_SCORE') == '1':
    if not (out/'artifacts/model.patch').is_file():raise RuntimeError('missing model.patch')
    if timed_out and stopped.exists():raise RuntimeError(stopped.read_text())
    return
   sp.run(['docker','rm','-f',cid],check=True)
   cid=sp.check_output(['docker','run','-d','--network','none',*resources,'-v',str(docker_path(out/'artifacts'))+':/logs/artifacts',image,'sleep',str(verify+120)],text=True).strip()
   test='mkdir -p /logs/verifier; bash /tests/test.sh'
  sp.run(['docker','cp',str(task/'tests'),cid+':/tests'],check=True)
  with (out/'verify.log').open('w') as f:r=sp.run(['docker','exec',cid,'bash','-c',test],stdout=f,stderr=f,timeout=verify)
  if tb:
   if r.returncode not in (0,1) or 'ERROR' in (out/'verify.log').read_text():raise RuntimeError('TB verifier error')
   (out/'verifier').mkdir()
   (out/'verifier/reward.txt').write_text(str(int(r.returncode==0)))
  else:sp.run(['docker','cp',cid+':/logs/verifier',str(out)],check=True)
  if (out/'verifier/reward.json').exists(): (out/'verifier/reward.txt').write_text(str(json.loads((out/'verifier/reward.json').read_text())['reward']))
  reward=float((out/'verifier/reward.txt').read_text())
  if reward not in (0,1) or (not live and reward!=0):raise RuntimeError(f'unexpected reward {reward}')
  (out/'status').write_text('passed' if reward else 'failed')
  print(name,'reward',reward)
 finally:
  sp.run(["docker","rm","-f",cid],stdout=sp.DEVNULL,stderr=sp.DEVNULL)
  if not personal:server.shutdown()
if live and name!='opencode' and 'BH_MATCH_STOP' in os.environ and os.getenv('BH_MATCH_AUTH')!='personal':
 recovery.run(lambda:pilot(name),Path(sys.argv[1]).resolve(),Path(os.environ['BH_MATCH_STOP']),budget if recover else None)
else:pilot(name)
