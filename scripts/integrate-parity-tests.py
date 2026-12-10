#!/usr/bin/env python3
"""Adds a parity workstream's emulator test files to package.json's test:rules / test:functions."""
import json, sys
ws = sys.argv[1]
p = 'package.json'
data = json.load(open(p))
for script, path in (("test:rules", f"tests/rules/{ws}.rules.test.mjs"), ("test:functions", f"tests/functions/{ws}.test.mjs")):
    cmd = data["scripts"][script]
    if path in cmd:
        continue
    head, tail = cmd.rsplit('"', 1)
    data["scripts"][script] = f'{head} {path}"{tail}'
open(p, "w").write(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
