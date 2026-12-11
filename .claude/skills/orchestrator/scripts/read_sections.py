#!/usr/bin/env python3
"""Read exact indexed reference headings. Refuse oversized selections without partial output."""
import argparse
import json
from pathlib import Path
import re
import sys

MAX_BYTES = 8000
HERE = Path(__file__).resolve().parent
REFS = HERE.parent / 'references'


def resolve(reference, headings, index):
    if not re.fullmatch(r'[a-z][a-z-]*\.md', reference) or reference not in index:
        raise ValueError('unknown reference filename: ' + reference)
    entry = index[reference]
    sections = entry['sections']
    missing = [h for h in headings if h not in sections]
    if missing:
        raise ValueError('unknown heading(s): ' + ' | '.join(missing) + '\nAvailable: ' + ' | '.join(sections))
    selected = {f for h in headings for f in sections[h]['all']}
    return [f for f in entry['order'] if f in selected]


def read_selection(paths, directory, limit=MAX_BYTES):
    chunks = []
    for f in paths:
        if not re.fullmatch(r'[a-z0-9-]+\.md', f):
            raise ValueError('invalid section filename: ' + f)
        p = directory / f
        if p.resolve().parent != directory.resolve():
            raise ValueError('invalid section path: ' + f)
        chunks.append(p.read_bytes())
    # Keep original section text; joining noncontiguous headings with a line break is intentional.
    payload = b'\n'.join(chunks)
    if len(payload) > limit:
        raise ValueError(f'Selection is {len(payload)} bytes (limit {limit}). Read the required part files directly; no policy was emitted or waived.\n' + '\n'.join(paths))
    return payload.decode('utf-8')


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('reference', help='legacy index filename, e.g. verification.md')
    p.add_argument('headings', nargs='*', help='exact H2/H3 titles; H2 includes child sections')
    p.add_argument('--paths', action='store_true', help='list exact selected part filenames, no policy content')
    a = p.parse_args(argv)
    try:
        index = json.loads((HERE / 'section-index.json').read_text(encoding='utf-8'))
        paths = resolve(a.reference, a.headings, index)
        if not a.headings:
            print('\n'.join(index[a.reference]['sections']))
        elif a.paths:
            print('\n'.join(paths))
        else:
            sys.stdout.write(read_selection(paths, REFS))
    except (ValueError, OSError, KeyError) as exc:
        print(str(exc), file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
