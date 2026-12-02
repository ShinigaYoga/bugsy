import ast, functools, re, subprocess
from pathlib import Path

FIX_RE = re.compile(r"\b(fix(es|ed)?|bug|patch|hotfix|regression|crash)\b", re.I)

CODE_FEATURES = [
    "loc", "n_params", "max_nesting", "cyclomatic", "n_returns", "comment_ratio",
    "magic_numbers", "avg_line_len", "long_lines", "n_assign", "bare_except",
    "n_calls", "dup_ratio", "bool_ops", "uses_global", "has_docstring", "short_names",
]
CHURN_FEATURES = ["file_commits", "file_authors"]

_BRANCH = (ast.If, ast.For, ast.AsyncFor, ast.While, ast.IfExp, ast.Assert, ast.comprehension)
_NEST = (ast.If, ast.For, ast.AsyncFor, ast.While, ast.Try, ast.With, ast.AsyncWith)
_OK_SHORT = {"i", "j", "k", "_", "x", "y", "n", "e", "f"}


def extract_functions(source: str):
    """Return every function/method (qualified name, line span, code, AST node)."""
    try:
        tree = ast.parse(source)
    except (SyntaxError, ValueError):
        return []
    lines = source.splitlines()
    out = []

    def visit(node, prefix=""):
        for ch in ast.iter_child_nodes(node):
            if isinstance(ch, (ast.FunctionDef, ast.AsyncFunctionDef)):
                name = prefix + ch.name
                end = ch.end_lineno or ch.lineno
                out.append(dict(name=name, line=ch.lineno, end=end,
                                code="\n".join(lines[ch.lineno - 1:end]), node=ch))
                visit(ch, name + ".")
            elif isinstance(ch, ast.ClassDef):
                visit(ch, prefix + ch.name + ".")
            elif isinstance(ch, ast.stmt):
                visit(ch, prefix)

    visit(tree)
    return out


def _depth(n, d=0):
    m = d
    for c in ast.iter_child_nodes(n):
        m = max(m, _depth(c, d + 1 if isinstance(c, _NEST) else d))
    return m


def fn_features(fn) -> dict:
    node, code = fn["node"], fn["code"]
    lines = [l for l in code.splitlines() if l.strip()]
    loc = len(lines)
    comments = sum(1 for l in lines if l.strip().startswith("#"))
    cc, nret, nassign, ncalls, boolops, magic, bare, glob = 1, 0, 0, 0, 0, 0, 0, 0
    names = set()
    for n in ast.walk(node):
        if isinstance(n, _BRANCH):
            cc += 1
        elif isinstance(n, ast.ExceptHandler):
            cc += 1
            bare += int(n.type is None)
        elif isinstance(n, ast.BoolOp):
            cc += len(n.values) - 1
            boolops += len(n.values) - 1
        elif isinstance(n, ast.Return):
            nret += 1
        elif isinstance(n, (ast.Assign, ast.AugAssign, ast.AnnAssign)):
            nassign += 1
        elif isinstance(n, ast.Call):
            ncalls += 1
        elif isinstance(n, (ast.Global, ast.Nonlocal)):
            glob = 1
        elif (isinstance(n, ast.Constant) and isinstance(n.value, (int, float))
              and not isinstance(n.value, bool) and n.value not in (0, 1, -1, 2)):
            magic += 1
        elif isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store):
            names.add(n.id)

    a = node.args
    params = len(a.posonlyargs) + len(a.args) + len(a.kwonlyargs) + bool(a.vararg) + bool(a.kwarg)
    if a.args and a.args[0].arg in ("self", "cls"):
        params -= 1

    norm = [l.strip() for l in lines if not l.strip().startswith("#") and len(l.strip()) > 8]
    dup = 1 - len(set(norm)) / len(norm) if norm else 0.0
    short = sum(1 for n in names if len(n) <= 2 and n not in _OK_SHORT) / max(len(names), 1)

    return dict(
        loc=loc, n_params=params, max_nesting=_depth(node), cyclomatic=cc, n_returns=nret,
        comment_ratio=comments / max(loc, 1), magic_numbers=magic,
        avg_line_len=sum(len(l) for l in lines) / max(loc, 1),
        long_lines=sum(1 for l in lines if len(l) > 100), n_assign=nassign,
        bare_except=bare, n_calls=ncalls, dup_ratio=dup, bool_ops=boolops,
        uses_global=glob, has_docstring=int(ast.get_docstring(node) is not None),
        short_names=short,
    )


def smell_points(f):
    """Rule-based smell detector. Used to bootstrap labels AND to explain results."""
    r = []
    if f["loc"] > 40: r.append(f"{int(f['loc'])} lines long, try splitting it")
    if f["cyclomatic"] > 10: r.append(f"complexity {int(f['cyclomatic'])}")
    if f["max_nesting"] > 3: r.append(f"nested {int(f['max_nesting'])} levels deep")
    if f["n_params"] > 5: r.append(f"{int(f['n_params'])} parameters")
    if f["magic_numbers"] >= 5: r.append(f"{int(f['magic_numbers'])} magic numbers")
    if f["bare_except"]: r.append("bare except")
    if f["long_lines"] >= 3: r.append("many very long lines")
    if f["dup_ratio"] > 0.3 and f["loc"] > 10: r.append("copy-pasted lines")
    if f["short_names"] > 0.5 and f["n_assign"] >= 4: r.append("cryptic variable names")
    return len(r), r


@functools.lru_cache(maxsize=2048)
def git_stats(path: str):
    """(commits, authors, fix_commits) for one file. (0,0,0) if not in a git repo."""
    try:
        p = Path(path)
        res = subprocess.run(["git", "log", "--format=%an|%s", "--", p.name], cwd=str(p.parent),
                             capture_output=True, text=True, encoding="utf-8",
                             errors="ignore", timeout=10)
        rows = [r for r in res.stdout.splitlines() if r]
        if res.returncode != 0 or not rows:
            return 0, 0, 0
        authors = {r.split("|", 1)[0] for r in rows}
        fixes = sum(1 for r in rows if FIX_RE.search(r.split("|", 1)[-1]))
        return len(rows), len(authors), fixes
    except Exception:
        return 0, 0, 0