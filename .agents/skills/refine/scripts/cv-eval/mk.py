# Build a CV variant from another by exact-text edits (whitespace-tolerant; each old must match once).
# usage: python3 -I mk.py <base> <name> '<json [[old,new],...]>'  -> variants/<name>.txt (whitespace-tolerant match)
import json, re, sys, os
S = os.environ.get("CV_EVAL_DIR") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "..", "..", ".local", "refine", "cv-eval")
base, name, edits = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])
t = open(f"{S}/variants/{base}.txt").read()
for old, new in edits:
    pat = r"\s+".join(map(re.escape, old.split()))
    m = list(re.finditer(pat, t))
    if len(m) != 1: sys.exit(f"{name}: {len(m)} matches for {old[:60]!r}")
    t = t[:m[0].start()] + new + t[m[0].end():]
open(f"{S}/variants/{name}.txt", "w").write(t); print("wrote", name)
