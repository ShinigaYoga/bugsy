import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';

type Fn = {
  name: string; line: number; end: number; loc: number;
  smell: 'clean' | 'smelly'; smell_p: number;
  risk: 'low' | 'medium' | 'high'; risk_p: number; reasons: string[];
};
type Game = { xp: number; streak: number; lastDay: string; badges: string[]; fixed: number; bosses: number; cleanSaves: number };
type Mood = 'happy' | 'grumpy' | 'sick' | 'sleeping';
type Snap = Record<string, Record<string, { s: boolean; h: boolean }>>;

const DEFAULT_GAME: Game = { xp: 0, streak: 0, lastDay: '', badges: [], fixed: 0, bosses: 0, cleanSaves: 0 };

const BADGES = [
  { id: 'first-bite', emoji: '🍪', name: 'First Bite', desc: 'First clean save' },
  { id: 'smell-slayer', emoji: '🧹', name: 'Smell Slayer', desc: 'Fix 5 smelly functions' },
  { id: 'boss-hunter', emoji: '⚔️', name: 'Boss Hunter', desc: 'Defeat a high-risk boss' },
  { id: 'streak-3', emoji: '🔥', name: 'On Fire', desc: '3-day streak' },
  { id: 'streak-7', emoji: '🌈', name: 'Week Warrior', desc: '7-day streak' },
  { id: 'lv5', emoji: '🎩', name: 'Rising Star', desc: 'Reach level 5' },
];

const LINES: Record<Mood, string[]> = {
  happy: ['Yum, clean code! 😋', 'Everything smells like roses 🌸', 'You are on a roll!', 'Tidy functions make me hop!'],
  grumpy: ['Ew, something smells... 😾', 'This function is a bit much...', 'Can we split that up? pls?', 'My nose hurts 🥺'],
  sick: ['I feel feverish... risky code 🤒', 'A boss appeared! ⚔️', 'Something here might bite back...', 'Need a refactor potion 🧪'],
  sleeping: ['zzz... wake my brain up (Bugsy: Start brain)', 'zzz... open a Python file?'],
};
const pick = (m: Mood) => LINES[m][Math.floor(Math.random() * LINES[m].length)];

const levelOf = (xp: number) => Math.floor(Math.sqrt(xp / 40)) + 1;
const xpFor = (lv: number) => 40 * (lv - 1) ** 2;
const stageOf = (lv: number) => (lv < 2 ? 0 : lv < 4 ? 1 : lv < 7 ? 2 : 3);

let ctx: vscode.ExtensionContext;
let diag: vscode.DiagnosticCollection;
let status: vscode.StatusBarItem;
let out: vscode.OutputChannel;
let provider: PetProvider;
let proc: ChildProcess | undefined;
let game: Game = { ...DEFAULT_GAME };
let mood: Mood = 'sleeping';
let bubble = 'Hi! Open a Python file and feed me code 🐾';
let fns: Fn[] = [];
let currentUri: vscode.Uri | undefined;
let cheer = 0;

const serverUrl = () => vscode.workspace.getConfiguration('bugsy').get<string>('serverUrl')!;

/* ---------- webview provider ---------- */
class PetProvider implements vscode.WebviewViewProvider {
  view?: vscode.WebviewView;
  resolveWebviewView(v: vscode.WebviewView) {
    this.view = v;
    v.webview.options = { enableScripts: true };
    v.webview.html = html();
    v.webview.onDidReceiveMessage((m) => {
      if (m.type === 'ready') this.push();
      if (m.type === 'analyze') vscode.commands.executeCommand('bugsy.analyze');
      if (m.type === 'reveal') reveal(m.line);
    });
  }
  push() {
    const lv = levelOf(game.xp);
    this.view?.webview.postMessage({
      mood, bubble, cheer, game, level: lv, stage: stageOf(lv),
      xpInto: game.xp - xpFor(lv), xpNeed: xpFor(lv + 1) - xpFor(lv),
      badges: BADGES, fns: [...fns].sort((a, b) => b.risk_p - a.risk_p).slice(0, 12),
    });
  }
}

async function reveal(line: number) {
  if (!currentUri) return;
  const ed = await vscode.window.showTextDocument(currentUri);
  const p = new vscode.Position(Math.max(line - 1, 0), 0);
  ed.selection = new vscode.Selection(p, p);
  ed.revealRange(new vscode.Range(p, p), vscode.TextEditorRevealType.InCenter);
}

function refresh() {
  const face = { happy: '😊', grumpy: '😾', sick: '🤒', sleeping: '😴' }[mood];
  status.text = `${face} Bugsy Lv${levelOf(game.xp)}`;
  provider.push();
}

/* ---------- analysis ---------- */
async function analyze(doc: vscode.TextDocument, saved: boolean) {
  if (doc.languageId !== 'python') return;
  currentUri = doc.uri;
  let res: Fn[];
  try {
    const r = await fetch(serverUrl() + '/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: doc.getText(), path: doc.uri.fsPath }),
      signal: AbortSignal.timeout(8000),
    });
    res = ((await r.json()) as { functions: Fn[] }).functions;
  } catch {
    mood = 'sleeping'; bubble = pick('sleeping'); fns = [];
    diag.delete(doc.uri); refresh();
    return;
  }
  fns = res;
  diag.set(doc.uri, res.flatMap((f) => {
    const range = doc.lineAt(Math.min(f.line - 1, doc.lineCount - 1)).range;
    const ds: vscode.Diagnostic[] = [];
    if (f.smell === 'smelly')
      ds.push(new vscode.Diagnostic(range, `🐾 Bugsy: smelly (${Math.round(f.smell_p * 100)}%) ${f.reasons.join(', ')}`, vscode.DiagnosticSeverity.Information));
    if (f.risk === 'high')
      ds.push(new vscode.Diagnostic(range, `⚔️ Bugsy: high bug risk (${Math.round(f.risk_p * 100)}%)`, vscode.DiagnosticSeverity.Warning));
    return ds;
  }));
  const smelly = res.filter((f) => f.smell === 'smelly').length;
  const high = res.filter((f) => f.risk === 'high').length;
  mood = high ? 'sick' : smelly ? 'grumpy' : 'happy';
  bubble = pick(mood);
  reward(doc, res, smelly, high, saved);
  refresh();
}

function reward(doc: vscode.TextDocument, res: Fn[], smelly: number, high: number, saved: boolean) {
  const key = doc.uri.fsPath;
  const all = ctx.globalState.get<Snap>('fnState', {});
  const prev = all[key];
  const snap = Object.fromEntries(res.map((f) => [f.name, { s: f.smell === 'smelly', h: f.risk === 'high' }]));

  if (!saved) { // opening a file only records a baseline so later fixes can be rewarded
    if (!prev) { all[key] = snap; ctx.globalState.update('fnState', all); }
    return;
  }
  if (JSON.stringify(prev) === JSON.stringify(snap)) return; // nothing changed = no XP farming

  const before = levelOf(game.xp);
  let gained = 0;
  const notes: string[] = [];
  for (const f of res) {
    const p = prev?.[f.name];
    if (!p) continue;
    if (p.s && f.smell === 'clean') { game.fixed++; gained += 20; notes.push(`Cleaned ${f.name}! +20 XP ✨`); }
    if (p.h && f.risk !== 'high') { game.bosses++; gained += 50; notes.push(`Boss ${f.name} defeated! +50 XP ⚔️`); }
    if (!p.s && f.smell === 'smelly') notes.push(`${f.name} just got smelly 😿`);
  }
  if (res.length && smelly === 0 && high === 0) {
    game.cleanSaves++; gained += 10; notes.push('Clean save! +10 XP 🍪');
    const today = new Date().toISOString().slice(0, 10);
    if (game.lastDay !== today) {
      const y = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
      game.streak = game.lastDay === y ? game.streak + 1 : 1;
      game.lastDay = today; gained += 5;
    }
  }
  game.xp += gained;
  const lv = levelOf(game.xp);
  const award = (id: string, cond: boolean) => {
    if (cond && !game.badges.includes(id)) {
      game.badges.push(id);
      const b = BADGES.find((x) => x.id === id)!;
      vscode.window.showInformationMessage(`${b.emoji} Badge unlocked: ${b.name}!`);
    }
  };
  award('first-bite', game.cleanSaves >= 1);
  award('smell-slayer', game.fixed >= 5);
  award('boss-hunter', game.bosses >= 1);
  award('streak-3', game.streak >= 3);
  award('streak-7', game.streak >= 7);
  award('lv5', lv >= 5);

  if (lv > before) {
    notes.unshift(`LEVEL UP! Lv ${lv} 🎉`);
    vscode.window.showInformationMessage(`Bugsy reached level ${lv}! 🎉`);
  }
  if (notes.length) bubble = notes[0];
  if (gained > 0) cheer++;
  all[key] = snap;
  ctx.globalState.update('fnState', all);
  ctx.globalState.update('game', game);
}

/* ---------- python brain (Windows + Linux/Mac safe) ---------- */
function resolvePaths(): { ml: string; py: string } {
  const cfg = vscode.workspace.getConfiguration('bugsy');
  let ml = cfg.get<string>('mlPath') || '';
  if (!ml) {
    const guess = path.resolve(ctx.extensionPath, '..', 'ml');
    if (fs.existsSync(path.join(guess, 'server.py'))) ml = guess;
  }
  let py = cfg.get<string>('pythonPath') || '';
  if (!py) {
    const root = ml ? path.resolve(ml, '..') : '';
    const win = path.join(root, '.venv', 'Scripts', 'python.exe');
    const nix = path.join(root, '.venv', 'bin', 'python');
    py = root && fs.existsSync(win) ? win
      : root && fs.existsSync(nix) ? nix
      : process.platform === 'win32' ? 'python' : 'python3';
  }
  return { ml, py };
}

async function healthy() {
  try { return (await fetch(serverUrl() + '/health', { signal: AbortSignal.timeout(1500) })).ok; }
  catch { return false; }
}

function startBrain() {
  const { ml, py } = resolvePaths();
  if (!ml) {
    vscode.window.showWarningMessage('Bugsy: set "bugsy.mlPath" to your ml folder so I can wake my brain 🧠');
    return;
  }
  if (proc && !proc.killed) return;
  const port = new URL(serverUrl()).port || '8765';
  out.appendLine(`Starting brain: ${py} -m uvicorn server:app --port ${port} (cwd ${ml})`);
  proc = spawn(py, ['-m', 'uvicorn', 'server:app', '--host', '127.0.0.1', '--port', port],
    { cwd: ml, windowsHide: true });
  proc.stdout?.on('data', (d) => out.append(d.toString()));
  proc.stderr?.on('data', (d) => out.append(d.toString()));
  proc.on('error', (e) => out.appendLine('Failed to start: ' + e.message));
  proc.on('exit', () => { proc = undefined; });
}

async function ensureBrain() {
  if (await healthy()) return;
  startBrain();
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await healthy()) return;
  }
}

/* ---------- activate ---------- */
export function activate(c: vscode.ExtensionContext) {
  ctx = c;
  game = { ...DEFAULT_GAME, ...c.globalState.get<Game>('game', DEFAULT_GAME) };
  out = vscode.window.createOutputChannel('Bugsy');
  diag = vscode.languages.createDiagnosticCollection('bugsy');
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.command = 'bugsy.pet.focus';
  status.show();
  provider = new PetProvider();
  refresh();

  c.subscriptions.push(
    out, diag, status,
    vscode.window.registerWebviewViewProvider('bugsy.pet', provider),
    vscode.commands.registerCommand('bugsy.startBrain', async () => {
      await ensureBrain();
      const e = vscode.window.activeTextEditor;
      if (e) analyze(e.document, false);
    }),
    vscode.commands.registerCommand('bugsy.analyze', async () => {
      const d = vscode.window.activeTextEditor?.document ??
        (currentUri ? await vscode.workspace.openTextDocument(currentUri) : undefined);
      if (d) analyze(d, true);
    }),
    vscode.workspace.onDidSaveTextDocument((d) => analyze(d, true)),
    vscode.window.onDidChangeActiveTextEditor((e) => e && analyze(e.document, false)),
    { dispose: () => proc?.kill() },
  );

  ensureBrain().then(() => {
    const e = vscode.window.activeTextEditor;
    if (e) analyze(e.document, false);
  });
}

export function deactivate() { proc?.kill(); }

/* ---------- webview HTML ---------- */
function html() {
  const nonce = Math.random().toString(36).slice(2);
  return /* html */ `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:10px}
  .card{background:var(--vscode-editorWidget-background);border-radius:16px;padding:12px;margin-bottom:10px;border:1px solid var(--vscode-widget-border,#0000)}
  h4{margin:0 0 8px}
  .bubble{position:relative;background:#fff;color:#2b2140;border-radius:14px;padding:8px 10px;font-size:12px;text-align:center;margin:0 6px 12px}
  .bubble:after{content:"";position:absolute;left:50%;bottom:-8px;margin-left:-8px;border:8px solid transparent;border-top-color:#fff;border-bottom:0}
  svg{width:100%;max-height:200px;overflow:visible}
  #body{transform-box:fill-box;transform-origin:50% 100%}
  .happy #body{animation:bounce 1.1s ease-in-out infinite}
  .grumpy #body{animation:shake .5s ease-in-out infinite}
  .sick #body{animation:wobble 2.2s ease-in-out infinite}
  .sleeping #body{animation:breathe 3s ease-in-out infinite}
  .hop #body{animation:hop .8s ease-out 1!important}
  @keyframes bounce{0%,100%{transform:translateY(0) scale(1,1)}50%{transform:translateY(-8px) scale(.97,1.03)}}
  @keyframes shake{0%,100%{transform:rotate(0)}25%{transform:rotate(-2deg)}75%{transform:rotate(2deg)}}
  @keyframes wobble{0%,100%{transform:rotate(-3deg)}50%{transform:rotate(3deg)}}
  @keyframes breathe{0%,100%{transform:scale(1)}50%{transform:scale(1.03,.98)}}
  @keyframes hop{0%{transform:translateY(0)}30%{transform:translateY(-26px) rotate(-6deg)}60%{transform:translateY(0) rotate(6deg)}100%{transform:none}}
  .row{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px}
  .bar{height:10px;background:#0003;border-radius:8px;overflow:hidden}
  #xp{height:100%;background:linear-gradient(90deg,#ff8fc2,#9b8cff);width:0;transition:width .5s}
  small{opacity:.75}
  .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;text-align:center}
  .stats b{display:block;font-size:18px}
  ul{list-style:none;margin:0;padding:0}
  li{padding:6px 8px;border-radius:10px;cursor:pointer;margin-bottom:4px;background:#ffffff0d}
  li:hover{background:#ffffff1f}
  .chips{font-size:11px;opacity:.85}
  .hp{height:6px;background:#0004;border-radius:4px;margin-top:4px;overflow:hidden}
  .hp>div{height:100%;background:#ff5d7a}
  .badges{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;text-align:center}
  .badge{font-size:11px;padding:6px 2px;border-radius:10px;background:#ffffff0d}
  .badge.locked{filter:grayscale(1);opacity:.35}
  .badge span{display:block;font-size:22px}
  button{width:100%;border:0;border-radius:12px;padding:8px;cursor:pointer;font-weight:600;background:#ff8fc2;color:#2b2140}
  button:hover{background:#ffa6d0}
</style></head><body>
<div class="card">
  <div id="bubble" class="bubble">hi!</div>
  <svg id="pet" viewBox="0 -15 200 205" class="sleeping">
    <ellipse cx="100" cy="178" rx="48" ry="7" fill="#0003"/>
    <g id="body">
      <path id="blob" d="M100 40C150 40 170 90 165 130 160 165 130 172 100 172 70 172 40 165 35 130 30 90 50 40 100 40Z" fill="#c9c4ff"/>
      <ellipse cx="62" cy="118" rx="10" ry="6" fill="#ff8fb5" opacity=".55"/>
      <ellipse cx="138" cy="118" rx="10" ry="6" fill="#ff8fb5" opacity=".55"/>
      <g id="face"></g>
      <g id="leaf"><path d="M100 42C95 20 115 10 120 22 112 22 105 30 100 42Z" fill="#7ddc8a"/></g>
      <g id="glasses" stroke="#2b2140" stroke-width="3" fill="#ffffff55"><circle cx="80" cy="98" r="15"/><circle cx="120" cy="98" r="15"/><path d="M95 98h10" fill="none"/></g>
      <g id="hat"><path d="M62 58L100 -8 138 58Z" fill="#7a5cff"/><ellipse cx="100" cy="58" rx="44" ry="8" fill="#6a4cf0"/><circle cx="100" cy="-6" r="5" fill="#ffd34d"/><text x="90" y="42" font-size="14">✨</text></g>
      <path id="shell" d="M33 128L55 114 76 130 100 112 124 130 145 114 167 128V150C167 170 130 176 100 176 70 176 33 170 33 150Z" fill="#fff6e0" stroke="#e6d3a3" stroke-width="3"/>
    </g>
    <g id="extras"></g>
  </svg>
</div>
<div class="card">
  <div class="row"><b id="lvl">Lv 1</b><span id="stagename"></span><span id="streak">🔥 0</span></div>
  <div class="bar"><div id="xp"></div></div><small id="xptxt"></small>
</div>
<div class="card"><div class="stats">
  <div><b id="s-fixed">0</b><small>smells fixed</small></div>
  <div><b id="s-boss">0</b><small>bosses slain</small></div>
  <div><b id="s-clean">0</b><small>clean saves</small></div>
</div></div>
<div class="card"><h4>🗡️ Quests in this file</h4><ul id="list"></ul></div>
<div class="card"><h4>🏅 Badges</h4><div class="badges" id="badges"></div></div>
<button id="go">✨ Feed me (re-analyze)</button>
<script nonce="${nonce}">
const vs = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const INK = '#2b2140';
const S = 'stroke="' + INK + '" stroke-width="4" stroke-linecap="round" fill="none"';
const EYES = {
  happy: '<circle cx="80" cy="98" r="9" fill="' + INK + '"/><circle cx="120" cy="98" r="9" fill="' + INK + '"/><circle cx="83" cy="95" r="3" fill="#fff"/><circle cx="123" cy="95" r="3" fill="#fff"/>',
  grumpy: '<circle cx="80" cy="100" r="8" fill="' + INK + '"/><circle cx="120" cy="100" r="8" fill="' + INK + '"/><path d="M66 84L92 94M134 84L108 94" ' + S + '/>',
  sick: '<path d="M71 90l16 16M87 90l-16 16M113 90l16 16M129 90l-16 16" ' + S + '/>',
  sleeping: '<path d="M70 100Q80 108 90 100M110 100Q120 108 130 100" ' + S + '/>'
};
const MOUTH = {
  happy: '<path d="M88 125Q100 138 112 125" ' + S + '/>',
  grumpy: '<path d="M88 134Q100 123 112 134" ' + S + '/>',
  sick: '<path d="M86 131Q93 124 100 131T114 131" ' + S + '/>',
  sleeping: '<ellipse cx="100" cy="129" rx="5" ry="4" fill="' + INK + '"/>'
};
const EXTRAS = {
  happy: '<text x="150" y="60" font-size="20">✨</text><text x="26" y="70" font-size="16">💖</text>',
  grumpy: '<text x="150" y="60" font-size="20">💢</text>',
  sick: '<text x="148" y="70" font-size="22">🤒</text><text x="28" y="80" font-size="18">💧</text><rect x="116" y="52" width="30" height="12" rx="5" fill="#ffd9a8" transform="rotate(25 131 58)"/>',
  sleeping: '<text x="140" y="50" font-size="22">💤</text>'
};
const STAGES = ['Egg', 'Sprout', 'Coder', 'Wizard'];
let lastCheer = 0, lastMood = '';

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function render(d) {
  const pet = $('pet');
  if (d.mood !== lastMood) { pet.setAttribute('class', d.mood); lastMood = d.mood; }
  if (d.cheer !== lastCheer) {
    lastCheer = d.cheer;
    pet.classList.add('hop');
    setTimeout(function () { pet.classList.remove('hop'); }, 900);
  }
  $('face').innerHTML = EYES[d.mood] + MOUTH[d.mood];
  $('extras').innerHTML = EXTRAS[d.mood];
  $('shell').style.display = d.stage === 0 ? '' : 'none';
  $('leaf').style.display = d.stage >= 1 ? '' : 'none';
  $('glasses').style.display = d.stage >= 2 ? '' : 'none';
  $('hat').style.display = d.stage >= 3 ? '' : 'none';
  $('bubble').textContent = d.bubble;

  $('lvl').textContent = 'Lv ' + d.level;
  $('stagename').textContent = STAGES[d.stage];
  $('streak').textContent = '🔥 ' + d.game.streak;
  $('xp').style.width = Math.min(100, Math.round(d.xpInto / d.xpNeed * 100)) + '%';
  $('xptxt').textContent = d.xpInto + ' / ' + d.xpNeed + ' XP to next level';
  $('s-fixed').textContent = d.game.fixed;
  $('s-boss').textContent = d.game.bosses;
  $('s-clean').textContent = d.game.cleanSaves;

  const list = $('list');
  if (!d.fns.length) {
    list.innerHTML = '<li>No functions yet. Open a Python file 🐾</li>';
  } else {
    list.innerHTML = d.fns.map(function (f) {
      const icon = f.risk === 'high' ? '⚔️' : f.smell === 'smelly' ? '💩' : '✅';
      const hp = f.risk === 'high'
        ? '<div class="hp"><div style="width:' + Math.round(f.risk_p * 100) + '%"></div></div>' : '';
      return '<li data-line="' + f.line + '" title="' + esc(f.reasons.join(', ')) + '">' + icon +
        ' <b>' + esc(f.name) + '</b><div class="chips">' + f.smell + ' · risk ' + f.risk +
        ' · ' + f.loc + ' lines</div>' + hp + '</li>';
    }).join('');
    list.querySelectorAll('li[data-line]').forEach(function (li) {
      li.addEventListener('click', function () {
        vs.postMessage({ type: 'reveal', line: Number(li.getAttribute('data-line')) });
      });
    });
  }

  $('badges').innerHTML = d.badges.map(function (b) {
    const got = d.game.badges.indexOf(b.id) >= 0;
    return '<div class="badge ' + (got ? '' : 'locked') + '" title="' + esc(b.desc) + '"><span>' +
      b.emoji + '</span>' + esc(b.name) + '</div>';
  }).join('');
}

window.addEventListener('message', function (e) { render(e.data); });
$('go').addEventListener('click', function () { vs.postMessage({ type: 'analyze' }); });
vs.postMessage({ type: 'ready' });
</script></body></html>`;
}