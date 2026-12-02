import json
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

m = json.load(open("models/metrics.json", encoding="utf-8"))
fig, ax = plt.subplots(2, 2, figsize=(12, 9))

for row, (key, title, labels) in enumerate([
    ("smell", "Model 1: Smell", ["clean", "smelly"]),
    ("risk", "Model 2: Bug risk", ["low", "medium", "high"]),
]):
    cm = np.array(m[key]["confusion"])
    a = ax[row][0]
    a.imshow(cm, cmap="PuRd")
    a.set_xticks(range(len(labels)))
    a.set_xticklabels(labels)
    a.set_yticks(range(len(labels)))
    a.set_yticklabels(labels)
    a.set_xlabel("predicted")
    a.set_ylabel("actual")
    a.set_title(f"{title} (macro-F1 {m[key]['macro_f1']:.2f})")
    for i in range(cm.shape[0]):
        for j in range(cm.shape[1]):
            a.text(j, i, cm[i, j], ha="center", va="center")
    imp = list(m[key]["importances"].items())[:8][::-1]
    b = ax[row][1]
    b.barh([k for k, _ in imp], [v for _, v in imp], color="#9b8cff")
    b.set_title("Top features")

plt.tight_layout()
plt.savefig("models/report.png", dpi=160)
print("saved models/report.png")