"""Operator-authorized executable checks and isolated Git patch integration."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import signal
import subprocess
import sys
from pathlib import Path

from durability import atomic_json, hash_bytes
from lifecycle import WorkerFailure, bounded_tail


def validate_checks(config):
    if config is None:
        return {'tasks': {}, 'integration': []}
    if not isinstance(config, dict) or set(config) - {'tasks','integration'}:
        raise ValueError('checks config must contain tasks and/or integration')
    tasks = config.get('tasks', {})
    if not isinstance(tasks, dict) or len(tasks)>64:
        raise ValueError('invalid check task map')
    def commands(items):
        if not isinstance(items,list) or len(items)>16:
            raise ValueError('expected at most 16 executable checks')
        result=[]
        for item in items:
            if not isinstance(item,dict) or set(item)-{'argv','timeout'}:
                raise ValueError('invalid check spec')
            argv=item.get('argv'); timeout=item.get('timeout',60)
            if not isinstance(argv,list) or not 1<=len(argv)<=64 or any(not isinstance(x,str) or not x or '\x00' in x or len(x)>4096 for x in argv):
                raise ValueError('check argv must be a nonempty string list')
            if type(timeout) is not int or not 1<=timeout<=900:
                raise ValueError('check timeout must be 1 to 900 seconds')
            result.append({'argv':argv,'timeout':timeout})
        return result
    return {'tasks':{k:commands(v) for k,v in tasks.items()},'integration':commands(config.get('integration',[]))}


async def kill_process(process):
    if process.returncode is None:
        try:
            if os.name == 'posix':
                os.killpg(process.pid, signal.SIGKILL)
            else:
                process.kill()
        except ProcessLookupError:
            pass
    await process.wait()


async def execute_checks(commands, cwd, folder, binding):
    """Never execute checks supplied by workers/planners. Commands are explicitly trusted.

    No shell is used. Test subprocesses have the user's local permissions; an external
    sandbox is required for untrusted code. Captured logs are not acceptance claims.
    """
    results=[]
    folder.mkdir(parents=True, exist_ok=False)
    for i, command in enumerate(commands,1):
        stdout=folder/f'{i}.stdout'; stderr=folder/f'{i}.stderr'
        error=None; code=None
        try:
            with stdout.open('wb') as out, stderr.open('wb') as err:
                p=await asyncio.create_subprocess_exec(*command['argv'],cwd=cwd,stdin=asyncio.subprocess.DEVNULL,stdout=out,stderr=err,start_new_session=os.name=='posix')
                try:
                    code=await asyncio.wait_for(p.wait(),command['timeout'])
                except asyncio.TimeoutError:
                    await kill_process(p); error='test timed out'
                except asyncio.CancelledError:
                    await kill_process(p); raise
        except OSError as exc:
            error=f'test environment unavailable: {exc}'
        record={**binding,'argv':command['argv'],'returncode':code,'error':error,'passed':code==0 and error is None,
                'check_id':f"{binding.get('check_target','unknown')}:{i}",'timeout':command['timeout'],
                'stdout':stdout.name,'stderr':stderr.name,
                'stdout_tail':bounded_tail(stdout,1200).decode(errors='replace'),
                'stderr_tail':bounded_tail(stderr,1200).decode(errors='replace'),
                'environment':{'python':sys.version.split()[0],'platform':sys.platform}}
        results.append(record)
        atomic_json(folder/'evidence.json',results)
        if not record['passed']:
            detail=''
            if stderr.is_file():
                with stderr.open('rb') as f:
                    f.seek(max(0,stderr.stat().st_size-1200)); detail=f.read(1200).decode(errors='replace')
            failure=WorkerFailure('environment' if error and error.startswith('test environment unavailable:') else 'verification', f'executable check {i} failed (exit={code}, {error or ""}): {detail}')
            failure.check_results=results
            raise failure
    return results


def git(cwd,*args,input=None):
    # Disable hooks and system/global configuration. Repository code is still untrusted.
    env={**os.environ,'GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':os.devnull,'GIT_TERMINAL_PROMPT':'0','GIT_OPTIONAL_LOCKS':'0'}
    for k in list(env):
        if k in {'GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_CONFIG_COUNT','GIT_COMMON_DIR'} or k.startswith(('GIT_CONFIG_KEY_','GIT_CONFIG_VALUE_')):
            env.pop(k,None)
    p=subprocess.run(['git','-c','core.hooksPath='+os.devnull,'-c','core.autocrlf=false','-c','user.name=Orchestrator','-c','user.email=runtime@localhost',*args],cwd=cwd,input=input,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=env,timeout=60)
    if p.returncode:
        raise ValueError('git '+args[0]+' failed: '+p.stderr[-2000:].decode(errors='replace'))
    return p.stdout


def repo_config(path):
    root=Path(path).resolve()
    if not root.is_dir(): raise ValueError('repository must be a local directory')
    commit=git(root,'rev-parse','--verify','HEAD').decode().strip()
    if not all(c in '0123456789abcdef' for c in commit) or len(commit) not in (40,64): raise ValueError('invalid base commit')
    return {'source':str(root),'commit':commit}


def checkout(config, path):
    git(path.parent,'clone','--no-local','--no-checkout','--',config['source'],str(path))
    git(path,'checkout','--detach',config['commit'])
    if git(path,'rev-parse','HEAD').decode().strip()!=config['commit']:
        raise ValueError('checkout does not match pinned base')


def apply_patch(repo,data):
    if not data: return
    # git apply defaults to rejecting paths outside the tree; never use --unsafe-paths.
    git(repo,'apply','--index','--binary','-',input=data)


def ancestors_order(tasks, names):
    seen=set(); order=[]
    def visit(n):
        if n in seen: return
        seen.add(n)
        for dep in tasks[n]['depends_on']: visit(dep)
        order.append(n)
    for n in names: visit(n)
    return order


def patch_bytes(repo):
    git(repo,'add','-A')
    # Diff relative to committed dependency baseline, including new files.
    data=git(repo,'diff','--cached','--binary','--no-ext-diff','HEAD','--')
    if not data: raise WorkerFailure('verification','repository worker made no tracked changes')
    return data


def commit_inputs(repo):
    git(repo,'commit','--allow-empty','-m','Orchestrator dependency baseline')
