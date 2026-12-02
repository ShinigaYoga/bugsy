from pathlib import Path
from typing import Optional

import joblib, numpy as np, pandas as pd
from fastapi import FastAPI
from pydantic import BaseModel

from features import (CODE_FEATURES, CHURN_FEATURES, extract_functions, fn_features,
                      git_stats, smell_points)

SMELL_T, RISK_MED, RISK_HIGH = 0.50, 0.30, 0.55   # tune after looking at models/metrics.json

M = Path(__file__).parent / "models"
smell_model = joblib.load(M / "smell.joblib")
risk_model = joblib.load(M / "risk.joblib")
app = FastAPI()


class Req(BaseModel):
    code: str
    path: Optional[str] = None


@app.get("/health")
def health():
    return {"ok": True}


@app.post("/analyze")
def analyze(req: Req):
    fns = extract_functions(req.code)
    if not fns:
        return {"functions": []}
    commits, authors, _ = git_stats(req.path) if req.path else (0, 0, 0)
    feats = [fn_features(f) for f in fns]
    df = pd.DataFrame(feats)

    smell_p = smell_model.predict_proba(df[CODE_FEATURES])[:, 1]
    X2 = df.assign(file_commits=commits, file_authors=authors)[CODE_FEATURES + CHURN_FEATURES]
    P = np.zeros((len(df), 3))
    P[:, risk_model.classes_] = risk_model.predict_proba(X2)
    risk_p = P[:, 1] * 0.5 + P[:, 2]

    out = []
    for fn, f, sp, rp in zip(fns, feats, smell_p, risk_p):
        n_rules, reasons = smell_points(f)
        smelly = bool(sp >= SMELL_T or n_rules >= 2)
        shown_p = max(float(sp), 0.8) if n_rules >= 2 else float(sp)
        risk = "high" if rp >= RISK_HIGH else "medium" if rp >= RISK_MED else "low"
        if risk != "low" and commits >= 20:
            reasons = reasons + ["file touched in %d commits" % commits]
        out.append(dict(name=fn["name"], line=fn["line"], end=fn["end"], loc=int(f["loc"]),
                        smell="smelly" if smelly else "clean", smell_p=round(shown_p, 3),
                        risk=risk, risk_p=round(float(rp), 3), reasons=reasons))
    return {"functions": out}