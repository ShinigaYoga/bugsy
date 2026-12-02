"""
Usage (from the ml folder):
  ..\.venv\Scripts\python.exe train.py --repos ..\repos\requests ..\repos\flask ...
Repos must be FULL git clones (not --depth 1) so commit history exists.
"""
import argparse, json, subprocess
from pathlib import Path

import joblib, numpy as np, pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import classification_report, confusion_matrix, f1_score
from sklearn.model_selection import GroupShuffleSplit

from features import (CODE_FEATURES, CHURN_FEATURES, FIX_RE, extract_functions,
                      fn_features, smell_points)


def mine_history(repo: Path):
    out = subprocess.run(
        ["git", "-c", "core.quotepath=off", "log", "--name-only", "--format=@@%an|%s"],
        cwd=str(repo), capture_output=True, text=True, encoding="utf-8", errors="ignore",
    ).stdout
    stats, cur = {}, None
    for line in out.splitlines():
        if line.startswith("@@"):
            a, _, s = line[2:].partition("|")
            cur = (a, bool(FIX_RE.search(s)))
        elif cur and line.strip().endswith(".py"):
            d = stats.setdefault(line.strip(), {"c": 0, "a": set(), "f": 0})
            d["c"] += 1
            d["a"].add(cur[0])
            d["f"] += int(cur[1])
    return stats


def build_dataset(repos):
    rows = []
    for repo in map(Path, repos):
        print("mining", repo.name, "...")
        for rel, h in mine_history(repo).items():
            if h["c"] < 3 or "test" in rel.lower():
                continue
            p = repo / rel
            if not p.exists():
                continue
            try:
                src = p.read_text(encoding="utf-8")
            except Exception:
                continue
            for fn in extract_functions(src):
                f = fn_features(fn)
                if f["loc"] < 3:
                    continue
                f.update(file_commits=h["c"], file_authors=len(h["a"]), file_fixes=h["f"],
                         file=str(p), repo=repo.name)
                rows.append(f)
    return pd.DataFrame(rows)


def fit(X, y, groups, name):
    tr, te = next(GroupShuffleSplit(1, test_size=0.25, random_state=7).split(X, y, groups))
    clf = RandomForestClassifier(n_estimators=300, min_samples_leaf=3, n_jobs=-1,
                                 class_weight="balanced_subsample", random_state=7)
    clf.fit(X.iloc[tr], y.iloc[tr])
    pred = clf.predict(X.iloc[te])
    print("\n===== " + name + " =====")
    print(classification_report(y.iloc[te], pred, digits=3, zero_division=0))
    cm = confusion_matrix(y.iloc[te], pred)
    print("confusion matrix:\n", cm)
    imp = dict(sorted(zip(X.columns, clf.feature_importances_.round(3)), key=lambda t: -t[1]))
    return clf, {"macro_f1": float(f1_score(y.iloc[te], pred, average="macro")),
                 "confusion": cm.tolist(),
                 "importances": {k: float(v) for k, v in imp.items()}}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repos", nargs="+", required=True)
    args = ap.parse_args()

    df = build_dataset(args.repos)
    if len(df) < 300:
        raise SystemExit("Only %d functions found. Use full git clones with history." % len(df))
    print("%d functions from %d files" % (len(df), df["file"].nunique()))

    # Model 1 labels: rule-bootstrapped (swap in MLCQ / manual labels for a stronger version)
    df["smell"] = df.apply(lambda r: int(smell_points(r)[0] >= 2), axis=1)

    # Model 2 labels: bug-fix density of the file's git history, ranked inside each repo
    risk = pd.Series(0, index=df.index)
    for _, g in df.groupby("repo"):
        fx = g.drop_duplicates("file")["file_fixes"]
        q50, q80 = fx.quantile(0.5), fx.quantile(0.8)
        risk.loc[g.index] = np.where(g["file_fixes"] >= q80, 2,
                                     np.where(g["file_fixes"] > q50, 1, 0))
    df["risk"] = risk

    print("smell balance:", df["smell"].value_counts().to_dict())
    print("risk balance:", df["risk"].value_counts().to_dict())

    Path("models").mkdir(exist_ok=True)
    m1, met1 = fit(df[CODE_FEATURES], df["smell"], df["file"], "Model 1: Smell")
    m2, met2 = fit(df[CODE_FEATURES + CHURN_FEATURES], df["risk"], df["file"], "Model 2: Bug Risk")
    joblib.dump(m1, "models/smell.joblib")
    joblib.dump(m2, "models/risk.joblib")
    with open("models/metrics.json", "w", encoding="utf-8") as fh:
        json.dump({"smell": met1, "risk": met2}, fh, indent=2)
    print("\nSaved models/ (smell.joblib, risk.joblib, metrics.json)")


if __name__ == "__main__":
    main()