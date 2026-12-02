# Screen CV variants against job postings with LLM screeners (Claude CLI, `claude -p`). See refine/SKILL.md "Measuring CV changes".
# Work dir (gitignored): $CV_EVAL_DIR, default <repo>/.local/refine/cv-eval, holding variants/<name>.txt, jobs/<k>.txt, jobs/manifest.json
#   ([{k, company, role, fit, group}], group in top|low|adjacent|off|holdout) and o/ (cached results: delete or set REP=-repN to re-run).
# usage: python3 -I ev.py pairs <BASE> <X1> [<X2> ...] [--model haiku] [--jobs eval|top|all|j01,j02]   (pairwise, both orders)
#        python3 -I ev.py score <X> [<Y> ...] [--model sonnet] [--prompt recruiter] [--jobs all]      (absolute recruiter score)
#        python3 -I ev.py sum-pair <X> <BASE> | sum-score <X> [<Y>]  (re-summarise cached results)
# Env: PAR (parallel calls, default 16; keep <= ~24), REP (suffix for repeat runs).
import json, os, re, subprocess, sys, statistics as st
from concurrent.futures import ThreadPoolExecutor
HERE = os.path.dirname(os.path.abspath(__file__))
S = os.environ.get("CV_EVAL_DIR") or os.path.join(HERE, "..", "..", "..", "..", "..", ".local", "refine", "cv-eval")
os.makedirs(S, exist_ok=True)
a = sys.argv[1:]
def opt(k, d):
    return a[a.index(k) + 1] if k in a else d
model = opt("--model", "haiku"); prompt = opt("--prompt", "recruiter"); jsel = opt("--jobs", "all")
man = json.load(open(f"{S}/jobs/manifest.json"))
if jsel == "top": man = [j for j in man if j["group"] == "top"]
elif jsel == "eval": man = [j for j in man if j["group"] in ("top", "low")]
elif jsel != "all": man = [j for j in man if j["k"] in jsel.split(",")]
cv = lambda v: open(f"{S}/variants/{v}.txt").read()
job = lambda k: open(f"{S}/jobs/{k}.txt").read()
P = lambda p: open(f"{HERE}/prompts/{p}.md").read()
def call(out, text):
    if os.path.exists(out): return json.load(open(out))
    os.makedirs(os.path.dirname(out), exist_ok=True)
    for _ in range(3):
        try: r = subprocess.run(["claude", "-p", "--model", model, "--no-session-persistence", "--system-prompt", "You are a screening model. Follow the user's instructions exactly.",
                            "--disallowedTools", "Bash,Read,Write,Edit,WebFetch,WebSearch,Agent,Glob,Grep"], input=text, capture_output=True, text=True, cwd=S, timeout=240)
        except subprocess.TimeoutExpired: continue
        m = re.search(r"\{.*\}", r.stdout, re.S)
        try:
            d = json.loads(m.group(0)); json.dump(d, open(out, "w")); return d
        except Exception: pass
    print("FAIL", out); return None
def par(tasks): 
    with ThreadPoolExecutor(int(os.environ.get("PAR", 16))) as ex: return list(ex.map(lambda t: call(*t), tasks))
def pair_tasks(x, b):
    t = []
    for j in man:
        for o, (A, B) in {"xb": (x, b), "bx": (b, x)}.items():
            t.append((f"{S}/o/{model}{os.environ.get('REP','')}/pair/{x}~{b}/{j['k']}-{o}.json", P("pairwise").replace("{{JOB}}", job(j["k"])).replace("{{CV_A}}", cv(A)).replace("{{CV_B}}", cv(B))))
    return t
def score_tasks(x):
    return [(f"{S}/o/{model}{os.environ.get('REP','')}/{prompt}/{x}/{j['k']}.json", P(prompt).replace("{{JOB}}", job(j["k"])).replace("{{CV}}", cv(x))) for j in man]
def sum_pair(x, b):
    w = {"x": 0, "b": 0, "tie": 0}; per = []
    for j in man:
        r = []
        for o in ("xb", "bx"):
            d = json.load(open(f"{S}/o/{model}{os.environ.get('REP','')}/pair/{x}~{b}/{j['k']}-{o}.json"))["winner"]
            v = "tie" if d == "tie" else (("x" if d == "A" else "b") if o == "xb" else ("b" if d == "A" else "x"))
            w[v] += 1; r.append(v)
        per.append(f"{j['k']}:{''.join(s[0] for s in r)}")
    n = sum(w.values()); net = (w["x"] - w["b"]) / n
    print(f"{x} vs {b} [{model}, {len(man)} jobs]: {x} {w['x']} / {b} {w['b']} / tie {w['tie']}  net {net:+.2f}  | {' '.join(per)}")
def sum_score(xs):
    for x in xs:
        d = {j["k"]: json.load(open(f"{S}/o/{model}{os.environ.get('REP','')}/{prompt}/{x}/{j['k']}.json")) for j in man}
        g = {}
        for j in man: g.setdefault(j["group"], []).append(d[j["k"]]["score"])
        print(f"{x} [{model}/{prompt}]: " + "  ".join(f"{k} {st.mean(v):.1f}" for k, v in g.items()) + f"  advance {sum(v['decision']=='advance' for v in d.values())}/{len(d)}  | " + " ".join(f"{k[1:]}:{v['score']}" for k, v in d.items()))
cmd = a[0]
if cmd == "pair": par(pair_tasks(a[1], a[2])); sum_pair(a[1], a[2])
elif cmd == "score": 
    xs = [v for v in a[1:] if not v.startswith("--") and a[a.index(v) - 1] not in ("--model", "--prompt", "--jobs")]
    par([t for x in xs for t in score_tasks(x)]); sum_score(xs)
elif cmd == "pairs":  # pairs <BASE> <X1> <X2> ... : one shared pool
    xs = [v for v in a[2:] if not v.startswith("--") and a[a.index(v) - 1] not in ("--model", "--prompt", "--jobs")]
    par([t for x in xs for t in pair_tasks(x, a[1])])
    for x in xs: sum_pair(x, a[1])
elif cmd == "sum-pair": sum_pair(a[1], a[2])
elif cmd == "sum-score": sum_score([v for v in a[1:] if not v.startswith("--") and a[a.index(v) - 1] not in ("--model", "--prompt", "--jobs")])
