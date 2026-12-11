#!/usr/bin/env python3
"""Read exact level-two headings from one installed reference, in file order."""
import argparse
from pathlib import Path
import re
import sys

def extract(text, headings):
    matches = list(re.finditer(r"^## ([^\n]+)$", text, re.M))
    found = {}
    for i, m in enumerate(matches):
        end = matches[i+1].start() if i+1 < len(matches) else len(text)
        title = m.group(1).strip()
        if title in found:
            raise ValueError(f"duplicate heading: {title}")
        found[title] = text[m.start():end].rstrip()
    missing = set(headings) - found.keys()
    if missing:
        raise ValueError("unknown headings: " + ", ".join(sorted(missing)) + "\nAvailable: " + " | ".join(found))
    requested = set(headings)
    return "\n\n".join(value for title, value in found.items() if title in requested)

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("reference", help="filename without directory, e.g. verification.md")
    p.add_argument("headings", nargs="+")
    a = p.parse_args()
    if not re.fullmatch(r"[a-z][a-z-]*\.md", a.reference):
        p.error("expected a reference filename ending in .md")
    path = Path(__file__).resolve().parents[1] / "references" / a.reference
    try:
        print(extract(path.read_text(encoding="utf-8"), a.headings))
    except (ValueError, OSError) as exc:
        print(str(exc), file=sys.stderr)
        return 2
    return 0

if __name__ == "__main__":
    sys.exit(main())
