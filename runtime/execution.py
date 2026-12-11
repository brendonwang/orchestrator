"""Operator-authorized executable checks and isolated Git patch integration."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import signal
import shutil
import subprocess
import sys
from pathlib import Path, PurePosixPath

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
            if not isinstance(item,dict) or set(item)-{'argv','timeout','protected_paths'}:
                raise ValueError('invalid check spec')
            argv=item.get('argv'); timeout=item.get('timeout',60)
            if not isinstance(argv,list) or not 1<=len(argv)<=64 or any(not isinstance(x,str) or not x or '\x00' in x or len(x)>4096 for x in argv):
                raise ValueError('check argv must be a nonempty string list')
            if type(timeout) is not int or not 1<=timeout<=900:
                raise ValueError('check timeout must be 1 to 900 seconds')
            paths=item.get('protected_paths',[])
            if (not isinstance(paths,list) or len(paths)>64 or any(not isinstance(p,str) or not p or len(p)>240
                    or PurePosixPath(p).is_absolute() or PurePosixPath(p).as_posix()!=p or p=='.'
                    or any(part in {'.git','..'} for part in PurePosixPath(p).parts)
                    or any(ord(c)<32 or c in ':\\' for c in p) for p in paths) or len(set(paths))!=len(paths)):
                raise ValueError('invalid protected acceptance test paths')
            result.append({'argv':argv,'timeout':timeout,**({'protected_paths':paths} if paths else {})})
        return result
    return {'tasks':{k:commands(v) for k,v in tasks.items()},'integration':commands(config.get('integration',[]))}


def canonical_digest(value):
    return hash_bytes(json.dumps(value, sort_keys=True, separators=(',',':'),ensure_ascii=False).encode())


def test_environment():
    env = dict(os.environ)
    env['PYTHONDONTWRITEBYTECODE'] = '1'
    # Do not disclose values of environment variables in reports.
    return env


def pinned_test_manifest(repository, paths):
    if not paths: return {}
    if not repository: raise ValueError('protected_paths require a pinned repository; use an operator-authored inline check for standalone tasks')
    source=Path(repository['source']); commit=repository['commit']
    entries=git(source,'ls-tree','-r','-z',commit).split(b'\0')
    found={p:False for p in paths}; manifest={}; total=0
    for entry in entries:
        if not entry: continue
        meta,raw_path=entry.split(b'\t',1); name=raw_path.decode('utf-8',errors='surrogateescape')
        matched=[p for p in paths if name==p or name.startswith(p+'/')]
        if not matched: continue
        mode,typ,sha=meta.decode('ascii').split()
        if typ!='blob' or mode not in {'100644','100755'}: raise ValueError('protected tests must be regular tracked files: '+name)
        size=int(git(source,'cat-file','-s',sha))
        total+=size
        if total>16*1024*1024 or len(manifest)>=512: raise ValueError('protected test manifest exceeds size limit')
        data=git(source,'cat-file','blob',sha)
        manifest[name]={'sha256':hash_bytes(data),'size':size,'executable':mode=='100755'}
        for p in matched: found[p]=True
    if not all(found.values()): raise ValueError('protected test path absent from pinned base: '+', '.join(p for p,ok in found.items() if not ok))
    return manifest


def seal_check_config(config, repository):
    """Bind operator-approved commands to the pinned test tree and executable identity."""
    seals={}
    for target,commands in [*config['tasks'].items(),('@integration',config['integration'])]:
        for i,cmd in enumerate(commands,1):
            paths=cmd.get('protected_paths',[])
            # File-based test runners must explicitly name ALL test/config/support paths.
            # Literal inline Python checks are themselves approved test source.
            exe=shutil.which(cmd['argv'][0])
            if not exe or not Path(exe).is_absolute(): raise ValueError('trusted check executable unavailable or not absolute: '+cmd['argv'][0])
            exe=Path(exe).absolute()
            if repository and (exe.resolve()==Path(repository['source']).resolve() or Path(repository['source']).resolve() in exe.resolve().parents):
                raise ValueError('check executable must not reside in the worker repository')
            inline=(exe.name.lower().startswith('python') and len(cmd['argv'])>=3 and cmd['argv'][1]=='-c')
            if not paths and not inline:
                raise ValueError('file-based acceptance commands require protected_paths for independent tests and configuration')
            if paths and not repository: raise ValueError('protected tests require repository mode')
            # Unscoped discovery could collect newly introduced worker-controlled test modules.
            args=cmd['argv'][1:]
            if args[:3]==['-m','unittest','discover']:
                root=None
                for j,arg in enumerate(args[3:],3):
                    if arg in {'-s','--start-directory'} and j+1<len(args): root=args[j+1]
                    elif arg.startswith('--start-directory='): root=arg.split('=',1)[1]
                if not root or root not in paths:
                    raise ValueError('unittest discovery requires an explicit -s protected directory in protected_paths')
            manifest=pinned_test_manifest(repository,paths)
            seal={'command':cmd,'manifest':manifest,'executable':str(exe),
                  'executable_sha256':hash_bytes(exe.read_bytes()),
                  'base_commit':repository['commit'] if repository else None}
            seals[f'{target}:{i}']={**seal,'sha256':canonical_digest(seal)}
    return seals


def verify_test_manifest(cwd, seal):
    expected=seal['manifest']; found={}
    for rel in seal['command'].get('protected_paths',[]):
        path=cwd/rel
        if any(p.is_symlink() for p in [path,*path.parents] if p==cwd or cwd in p.parents):
            raise WorkerFailure('verification','protected acceptance test path became a symlink: '+rel)
        if not path.exists(): raise WorkerFailure('verification','protected acceptance test path removed: '+rel)
        candidates=[path] if path.is_file() else path.rglob('*')
        for child in candidates:
            name=child.relative_to(cwd).as_posix()
            if child.is_symlink(): raise WorkerFailure('verification','protected acceptance test symlink: '+name)
            if child.is_dir(): continue
            if name not in expected or not child.is_file() or child.stat().st_size!=expected[name]['size']:
                raise WorkerFailure('verification','protected acceptance test tree changed: '+name)
            found[name]={'sha256':hash_bytes(child.read_bytes()),'size':child.stat().st_size,'executable':bool(child.stat().st_mode & 0o111)}
    if found!=expected: raise WorkerFailure('verification','protected acceptance test contents or permissions changed')
    if hash_bytes(Path(seal['executable']).read_bytes())!=seal['executable_sha256']:
        raise WorkerFailure('environment','approved check executable changed')


def select_check_seals(seals,target,commands):
    return [seals.get(f'{target}:{i}',seals.get(f'*:{i}')) for i in range(1,len(commands)+1)]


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


async def execute_checks(commands, cwd, folder, binding, seals):
    """Never execute checks supplied by workers/planners. Commands are explicitly trusted.

    No shell is used. Test subprocesses have the user's local permissions; an external
    sandbox is required for untrusted code. Captured logs are not acceptance claims.
    """
    results=[]
    folder.mkdir(parents=True, exist_ok=False)
    for i, command in enumerate(commands,1):
        stdout=folder/f'{i}.stdout'; stderr=folder/f'{i}.stderr'
        error=None; code=None; kind='verification'
        seal=seals[i-1]
        if not seal or seal['command']!=command: raise WorkerFailure('environment','missing approved test contract')
        env=test_environment()
        if Path(seal['executable']).name.lower().startswith('python') and command['argv'][1:2]==['-m']:
            # Prevent a candidate-local module from shadowing the approved Python test runner.
            env['PYTHONSAFEPATH']='1'
            if 'PYTHONPATH' in env:
                env['PYTHONPATH']=os.pathsep.join(p for p in env['PYTHONPATH'].split(os.pathsep) if Path(p).is_absolute() and cwd.resolve() not in Path(p).resolve().parents and Path(p).resolve()!=cwd.resolve())
        try:
            verify_test_manifest(cwd,seal)
            with stdout.open('wb') as out, stderr.open('wb') as err:
                p=await asyncio.create_subprocess_exec(seal['executable'],*command['argv'][1:],cwd=cwd,env=env,stdin=asyncio.subprocess.DEVNULL,stdout=out,stderr=err,start_new_session=os.name=='posix')
                try:
                    code=await asyncio.wait_for(p.wait(),command['timeout'])
                except asyncio.TimeoutError:
                    await kill_process(p); error='test timed out'
                except asyncio.CancelledError:
                    await kill_process(p); raise
            verify_test_manifest(cwd,seal)
        except WorkerFailure as exc:
            error=str(exc); kind=exc.kind
        except OSError as exc:
            error=f'test environment unavailable: {exc}'; kind='environment'
        record={**binding,'argv':command['argv'],'returncode':code,'error':error,'passed':code==0 and error is None,
                'check_id':f"{binding.get('check_target','unknown')}:{i}",'timeout':command['timeout'],
                'stdout':stdout.name,'stderr':stderr.name,
                'stdout_tail':bounded_tail(stdout,1200).decode(errors='replace'),
                'stderr_tail':bounded_tail(stderr,1200).decode(errors='replace'),
                'test_contract_sha256':seal['sha256'],'test_manifest_sha256':canonical_digest(seal['manifest']),
                'environment':{'python':sys.version.split()[0],'platform':sys.platform,'executable_sha256':seal['executable_sha256'],'variables_sha256':canonical_digest(env)}}
        results.append(record)
        atomic_json(folder/'evidence.json',results)
        if not record['passed']:
            detail=''
            if stderr.is_file():
                with stderr.open('rb') as f:
                    f.seek(max(0,stderr.stat().st_size-1200)); detail=f.read(1200).decode(errors='replace')
            failure=WorkerFailure(kind, f'executable check {i} failed (exit={code}, {error or ""}): {detail}')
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
