# 🐾 Bugsy: a gamified code-smell pet for VS Code

Bugsy lives in your VS Code sidebar and reacts to your Python code using two machine-learning classifiers. Clean code makes him happy. Messy or risky code makes him grumpy or sick.

![demo](assets/demo.gif)

## How it works

| Model | Question it answers | What it controls |
|---|---|---|
| **Model 1: Smell** | Is this function clean or smelly? | Bugsy's mood |
| **Model 2: Bug risk** | Is this function low, medium or high risk? | Bugsy's health and "bosses" |

Save a Python file and the extension sends each function to a local FastAPI server. The two Random Forest models score it, and Bugsy reacts. Fixing smells earns XP, streaks, badges and level-ups.

## Dataset

No downloaded dataset: I built my own from the git history of 5 open-source Python projects (requests, flask, click, jinja, werkzeug).

- **One row = one function**, described by 17 code features (length, nesting depth, complexity, parameters, magic numbers and more) from Python's `ast` module.
- The risk model also gets git features: how many commits and authors touched the file.
- **Smell labels:** a function that breaks 2 or more best-practice rules is "smelly".
- **Risk labels:** files are ranked by how many of their commits are bug fixes (messages containing "fix", "bug" and so on), then split into low, medium and high.
- **Fair testing:** train and test are split by file, so the model is never tested on a file it saw in training.

## Results

![results](ml/models/report.png)

Full numbers are in `ml/models/metrics.json`. I use macro-F1 and confusion matrices instead of plain accuracy because the classes are imbalanced, and I use balanced class weights to handle that.

## Limitations

- Labels are **proxies**, not human-verified. Smell labels come from rules, so Model 1 partly learns to imitate those rules. Risk labels come from commit messages, not confirmed bugs.
- Only 5 repos, so it may not generalise to every coding style.
- Python only.

## Run it yourself (Windows PowerShell)

```powershell
git clone https://github.com/ShinigaYoga/bugsy.git
cd bugsy

python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r ml\requirements.txt

mkdir repos
git clone https://github.com/psf/requests.git repos/requests
git clone https://github.com/pallets/flask.git repos/flask
git clone https://github.com/pallets/click.git repos/click
git clone https://github.com/pallets/jinja.git repos/jinja
git clone https://github.com/pallets/werkzeug.git repos/werkzeug

cd ml
..\.venv\Scripts\python.exe train.py --repos ..\repos\requests ..\repos\flask ..\repos\click ..\repos\jinja ..\repos\werkzeug
cd ..\extension
npm install
npm run compile
```

Then open the `extension` folder in VS Code and press **F5**. In the new window, open the `bugsy` folder, click the Bugsy icon in the sidebar and open `demo.py`.

## Tech stack

Python, scikit-learn, pandas, FastAPI, TypeScript, VS Code Extension API.