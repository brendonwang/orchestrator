"""Durable revisions and single-owner recovery. POSIX host, local trusted run directory."""
from __future__ import annotations

import hashlib
import json
import os
import stat
import tempfile
import time
from pathlib import Path

try:
    import fcntl
except ImportError:  # Do not silently run without an ownership lock.
    fcntl = None


class RunLock:
    def __init__(self, root):
        if fcntl is None:
            raise ValueError("runtime ownership locks require a POSIX host")
        self.fd = os.open(root / ".scheduler.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            os.close(self.fd)
            self.fd = None
            raise ValueError("run already has an active scheduler") from exc

    def close(self):
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None


def atomic_bytes(path, data):
    """Publish complete bytes before committing a DB pointer; orphan files are harmless."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".publish-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.replace(name, path)
        dfd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(dfd)
        finally:
            os.close(dfd)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def atomic_json(path, value):
    atomic_bytes(path, (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode())


def hash_bytes(data):
    return hashlib.sha256(data).hexdigest()


def checked_regular(root, rel, max_bytes=32 * 1024 * 1024):
    """Reject symlinks, devices, FIFOs, escaping paths and unbounded reads.

    A trusted exclusive run directory is still required; this is not a sandbox.
    """
    from pathlib import PurePosixPath
    p = PurePosixPath(rel)
    if p.is_absolute() or not p.parts or '..' in p.parts or str(p) != rel or '\\' in rel:
        raise ValueError("unsafe relative path")
    path = root / rel
    if any(x.is_symlink() for x in [path, *path.parents] if x == root or root in x.parents):
        raise ValueError("symlink artifacts are forbidden")
    if not path.is_file():
        raise ValueError("expected regular artifact is missing")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
            raise ValueError("expected regular artifact")
        data = f.read(max_bytes + 1)
        if len(data) > max_bytes:
            raise ValueError("artifact exceeds size limit")
    return data


def setup_tables(db):
    db.executescript("""
    CREATE TABLE IF NOT EXISTS revisions(
      revision_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, generation INTEGER NOT NULL,
      contract_sha TEXT NOT NULL, artifact_sha TEXT NOT NULL, artifact_path TEXT NOT NULL,
      inputs TEXT NOT NULL, checks TEXT NOT NULL, created REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS active_revisions(task_id TEXT PRIMARY KEY, revision_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS generations(task_id TEXT PRIMARY KEY, generation INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS leases(resource TEXT PRIMARY KEY, task_id TEXT NOT NULL, attempt_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS configuration(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    """)
    db.execute("INSERT OR IGNORE INTO generations(task_id,generation) SELECT id,1 FROM tasks")
    db.commit()


def config_get(db, key, default=None):
    row = db.execute("SELECT value FROM configuration WHERE key=?", (key,)).fetchone()
    return json.loads(row[0]) if row else default


def config_set(db, key, value):
    db.execute("INSERT INTO configuration VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, json.dumps(value)))


def revision(db, name):
    row = db.execute("SELECT r.* FROM revisions r JOIN active_revisions a ON r.revision_id=a.revision_id WHERE a.task_id=?", (name,)).fetchone()
    return dict(row) if row else None


def current_inputs(db, dependencies):
    result = {}
    for dep in dependencies:
        r = revision(db, dep)
        if r is None:
            raise ValueError(f"no active revision for dependency {dep}")
        result[dep] = r['revision_id']
    return result


def read_revision(root, r):
    data = checked_regular(root / 'revisions' / r['revision_id'], r['artifact_path'])
    if hash_bytes(data) != r['artifact_sha']:
        raise ValueError(f"revision digest mismatch: {r['task_id']}")
    return data


def descendants(tasks, roots):
    affected = set(roots)
    while True:
        new = affected | {name for name, spec in tasks.items() if set(spec['depends_on']) & affected}
        if new == affected:
            return new
        affected = new


def invalidate(state, tasks, roots, reason, *, replacement=None, configuration=None, previous_objective=None, decision=None, allow_inflight=False):
    """Invalidate exactly the declared dependency closure; preserve immutable history.

    Only called under scheduler ownership, when no worker is running.
    """
    if (not roots and replacement is None) or not set(roots) <= set(tasks):
        raise ValueError("invalidation must name existing tasks")
    if not isinstance(reason, str) or not reason.strip() or len(reason) > 4000:
        raise ValueError("invalidation requires a bounded reason")
    proposed = replacement if replacement is not None else tasks
    with state.db:
        rows = state.rows()
        retired={n for n,r in rows.items() if r['status']=='SUPERSEDED'}
        if set(roots)&retired and configuration is None:
            raise ValueError('superseded tasks require an explicit reviewed amendment to reactivate')
        # Only reviewed amendments can explicitly reactivate retired tasks.
        keep_retired=retired-set(roots)
        old_active={n:t for n,t in tasks.items() if n not in keep_retired}
        new_active={n:t for n,t in proposed.items() if n not in keep_retired}
        if any(set(t['depends_on']) & keep_retired for t in new_active.values()):
            raise ValueError('active task depends on a superseded task')
        affected=set(roots)
        while True:
            more=descendants(old_active,affected)|descendants(new_active,affected)
            if more==affected: break
            affected=more
        if not allow_inflight and any(rows[n]['status'] in {'RUNNING','SUBMITTED','VERIFYING'} for n in affected if n in rows):
            raise ValueError("reconcile interrupted work before invalidating")
        for name in sorted(affected):
            old = rows.get(name)
            if old is None:
                continue
            old_revision = revision(state.db, name)
            state.db.execute("DELETE FROM active_revisions WHERE task_id=?", (name,))
            state.db.execute("DELETE FROM leases WHERE task_id=?",(name,))
            state.db.execute("UPDATE generations SET generation=generation+1 WHERE task_id=?", (name,))
            state.db.execute("UPDATE tasks SET spec=?,status='WAITING',attempts=0,attempt_id=NULL,artifact_sha=NULL,detail=? WHERE id=?",
                             (json.dumps(proposed[name]), 'invalidated: '+reason, name))
            state.event(name, 'task.invalidated', {'reason': reason, 'previous_revision': old_revision['revision_id'] if old_revision else None,
                                                    'previous_spec': json.loads(old['spec']), 'previous_attempts': old['attempts']})
        for name, spec in proposed.items():
            if name not in rows:
                state.db.execute("INSERT INTO tasks(id,spec,status) VALUES(?,?,'WAITING')", (name, json.dumps(spec)))
                state.db.execute("INSERT INTO generations(task_id,generation) VALUES(?,1)", (name,))
                state.event(name, 'task.created', {'origin':'amendment'})
        state.event(None, 'run.invalidated', {'roots': sorted(roots), 'affected': sorted(affected), 'reason': reason})
        if configuration is not None:
            config_set(state.db,'runtime',configuration)
            state.event(None,'requirements.amended',{'old_objective':previous_objective,'new_objective':configuration['objective'],'requirements':configuration['requirements'],'reason':reason})
            if configuration['requirements']:
                state.event(None,'run.objective_review_required',{'requirements':configuration['requirements']})
        if decision is not None:
            state.event(None,'recovery.applied',decision)
        config_set(state.db, 'report_valid', False)
    return affected


def reconcile(state):
    """Fence abandoned attempt IDs and release stale leases on explicit resume."""
    with state.db:
        for name, row in state.rows().items():
            if row['status'] not in {'RUNNING','SUBMITTED','VERIFYING'}:
                continue
            spec = json.loads(row['spec'])
            nxt = 'READY' if row['attempts'] < spec['max_attempts'] else 'FAILED'
            # The previous attempt may still have an orphan subprocess. Never reuse its workspace.
            state.db.execute("UPDATE tasks SET status=?,attempt_id=NULL,detail=? WHERE id=?", (nxt, 'interrupted attempt; fenced on resume', name))
            state.event(name, 'attempt.interrupted', {'attempt_id': row['attempt_id'], 'next_status': nxt})
        state.db.execute('DELETE FROM leases')


def dispatch_count(db):
    return db.execute("SELECT COUNT(*) FROM events WHERE kind='task.dispatched'").fetchone()[0]


def report_epoch(db):
    return db.execute("SELECT COUNT(*) FROM events WHERE kind='run.reported'").fetchone()[0] + 1
