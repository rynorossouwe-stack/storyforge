#!/usr/bin/env node
/* =====================================================================
   sf.js: read and edit the team's StoryForge story from the command line.
   Made so Claude (or anyone) can keep the story up to date. Edits appear
   live in everyone's StoryForge tab, the same as a teammate typing.

   Needs Node 18+ and nothing else (no npm install).

     node sf.js join <invite code>      save the team invite code on this PC (once)
     node sf.js status                  title, counts, who is online
     node sf.js list [act]              acts and their lines (nodes)
     node sf.js show <nodeId>           one line in full, with choices and incoming links
     node sf.js validate                same checks as the Validate tab
     node sf.js export [file.json]      the whole story as a .storyforge.json (same as "Save file")
     node sf.js apply <changes.json> [--dry-run] [--force]
                                        add / change / delete acts, lines, characters, flags
     node sf.js restore <file.json> [--force]
                                        put the room back to a saved file (undo)
     node sf.js backups                 list automatic backups

   Dev To-Do (the team's coding tracker, same as the Dev To-Do tab):
     node sf.js todos [category] [--all|--done]      open tasks (or all / done) with ids
     node sf.js todo add "<category>" "<task>" [--prio=high|med|low] [--status=..] [--notes=".."]
     node sf.js todo set <id> [--status=todo|progress|redo|test|blocked|done] [--prio=..] [--notes=".."] [--text=".."]
     node sf.js todo done <id> ["note"]

   Every apply/restore first saves a full backup to ~/.storyforge/backups/.
   The invite code is the room password. It is stored only in
   ~/.storyforge/config.json on this PC. Never commit or paste it publicly.
   ===================================================================== */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');

const HOME = path.join(os.homedir(), '.storyforge');
const CONFIG = path.join(HOME, 'config.json');
const BACKUPS = path.join(HOME, 'backups');
const COLS = ['meta', 'acts', 'nodes', 'characters', 'flags', 'todos'];
const ORDERED = ['acts', 'characters', 'flags'];
const EDITABLE = ['acts', 'nodes', 'characters', 'flags', 'todos'];
const STATUSES = {todo: 'To do', progress: 'In progress', redo: 'Needs redo', test: 'Needs testing', blocked: 'Blocked', done: 'Done'};
const PRIOS = {high: 'High', med: 'Med', low: 'Low'};
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

process.stdout.on('error', e => { if (e.code !== 'EPIPE') throw e; }); // output piped into "head" must never abort a write
function die(msg){ console.error('ERROR: ' + msg); process.exit(1); }
function uid(p){ return p + '_' + Math.random().toString(36).slice(2, 8); }

/* ---------------- config ---------------- */
function parseInvite(code){
  try {
    const d = JSON.parse(Buffer.from(String(code).trim().replace(/^SF1-/, '').replace(/\s+/g, ''), 'base64').toString('utf8'));
    if (!d.c || !d.c.projectId || !d.r || d.r.length < 18) throw 0;
    return {projectId: d.c.projectId, apiKey: d.c.apiKey, room: d.r};
  } catch(e){ die('That is not a valid StoryForge invite code (it starts with SF1-).'); }
}
function loadConfig(){
  if (process.env.STORYFORGE_INVITE) return parseInvite(process.env.STORYFORGE_INVITE);
  if (!fs.existsSync(CONFIG)) die('No team room on this PC yet. Run: node sf.js join <invite code>  (get the code from StoryForge, Team tab, "Copy invite code").');
  return JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
}

/* ---------------- Firestore REST ---------------- */
let CFG;
const base = () => `https://firestore.googleapis.com/v1/projects/${CFG.projectId}/databases/(default)/documents`;
const docName = (col, id) => `projects/${CFG.projectId}/databases/(default)/documents/rooms/${CFG.room}/${col}/${id}`;
const withKey = url => CFG.apiKey ? url + (url.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(CFG.apiKey) : url;

async function http(method, url, body){
  const res = await fetch(withKey(url), {method, headers: {'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
  const text = await res.text();
  if (!res.ok){
    if (res.status === 403) die('Firebase refused access. Check the invite code and the Firestore rules (TEAM-SETUP.md step A4).');
    if (res.status === 429) die('The free Firebase daily limit was reached. Try again tomorrow.');
    die(`Firebase ${res.status}: ${text.slice(0, 400)}`);
  }
  return text ? JSON.parse(text) : {};
}
function toFs(v){
  if (v === null || v === undefined) return {nullValue: null};
  if (typeof v === 'boolean') return {booleanValue: v};
  if (typeof v === 'number') return Number.isInteger(v) ? {integerValue: String(v)} : {doubleValue: v};
  if (typeof v === 'string') return {stringValue: v};
  if (Array.isArray(v)) return {arrayValue: v.length ? {values: v.map(toFs)} : {}};
  if (typeof v === 'object'){ const f = {}; for (const [k, x] of Object.entries(v)) if (x !== undefined) f[k] = toFs(x); return {mapValue: {fields: f}}; }
  return {stringValue: String(v)};
}
function fromFs(v){
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('stringValue' in v) return v.stringValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFs);
  if ('mapValue' in v){ const o = {}; for (const [k, x] of Object.entries(v.mapValue.fields || {})) o[k] = fromFs(x); return o; }
  if ('timestampValue' in v) return v.timestampValue;
  return null;
}
async function listCol(col){
  const out = {};
  let token = '';
  do {
    const r = await http('GET', `${base()}/rooms/${CFG.room}/${col}?pageSize=300${token ? '&pageToken=' + encodeURIComponent(token) : ''}`);
    (r.documents || []).forEach(d => { const id = d.name.split('/').pop(); out[id] = fromFs({mapValue: {fields: d.fields || {}}}); });
    token = r.nextPageToken || '';
  } while (token);
  return out;
}
async function commit(writes){
  for (let i = 0; i < writes.length; i += 400){
    await http('POST', `${base()}:commit`, {writes: writes.slice(i, i + 400)});
  }
}
const upsertW = (col, id, data) => ({update: {name: docName(col, id), fields: toFs(data).mapValue.fields}});
const deleteW = (col, id) => ({delete: docName(col, id)});

/* ---------------- room <-> project ---------------- */
async function loadRoom(allowEmpty){
  const raw = {};
  await Promise.all(COLS.map(async c => raw[c] = await listCol(c)));
  if (!raw.meta.project && !allowEmpty) die('That team room is empty. Has someone created it in StoryForge (Team tab)?');
  return raw;
}
function toProject(raw){
  const list = col => Object.entries(raw[col]).map(([id, v]) => ({...v, id}));
  const S = {meta: {title: raw.meta.project.title || 'Untitled Game', app: 'StoryForge', format: 1}};
  ORDERED.forEach(c => S[c] = list(c).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)));
  S.nodes = {}; list('nodes').forEach(n => { n.choices = n.choices || []; S.nodes[n.id] = n; });
  S.todos = list('todos').sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  return S;
}
function backup(S, why){
  fs.mkdirSync(BACKUPS, {recursive: true});
  const f = path.join(BACKUPS, new Date().toISOString().replace(/[:.]/g, '-') + '_' + why + '.storyforge.json');
  fs.writeFileSync(f, JSON.stringify(S, null, 2));
  return f;
}
async function livePeers(){
  const p = await listCol('presence'), now = Date.now();
  return Object.values(p).filter(x => x && now - (x.ts || 0) < 100000);
}

/* ---------------- helpers (same rules as the web app) ---------------- */
const nodeLabel = n => n ? (n.title || (n.text || '').slice(0, 42) || '(empty node)') : '(missing)';
const identsIn = s => ((s || '').match(/\b[A-Za-z_]\w*\b/g) || []).filter(w => w !== 'true' && w !== 'false');
const isDead = n => !n.ending && (n.choices || []).length === 0;

function validate(S){
  const out = [], add = (sev, msg, node) => out.push({sev, msg, node});
  const declared = new Set(S.flags.map(f => f.name));
  S.acts.forEach(a => {
    if (!a.start) add('error', `Act "${a.title}" has no start node.`);
    else if (!S.nodes[a.start]) add('error', `Act "${a.title}" start node is missing.`);
  });
  const reach = new Set(), first = S.acts[0]?.start, q = first && S.nodes[first] ? [first] : [];
  q.forEach(x => reach.add(x));
  while (q.length){ const id = q.shift(); S.nodes[id].choices.forEach(c => { if (S.nodes[c.target] && !reach.has(c.target)){ reach.add(c.target); q.push(c.target); } }); }
  Object.values(S.nodes).forEach(n => {
    if (!S.acts.some(a => a.id === n.actId)) add('error', 'Node belongs to a missing act.', n.id);
    if (!(n.text || '').trim()) add('warn', 'Node has no dialogue text.', n.id);
    if (isDead(n)) add('warn', 'Dead end: not an ending and has no choices.', n.id);
    if (n.speaker && !S.characters.some(c => c.id === n.speaker)) add('error', `Speaker "${n.speaker}" is not a character.`, n.id);
    if (first && !reach.has(n.id)) add('warn', 'Unreachable from the first act\'s start node.', n.id);
    if (!n.ending && n.choices.length && n.choices.every(c => c.cond)) add('warn', 'Every choice has a condition; the player may get stuck.', n.id);
    n.choices.forEach((c, i) => {
      if (!c.target) add('error', `Choice ${i + 1} ("${c.text || 'Continue'}") has no destination.`, n.id);
      else if (!S.nodes[c.target]) add('error', `Choice ${i + 1} points to missing node "${c.target}".`, n.id);
      if (c.cond && /[^\w\s<>=!&|().+\-*/]/.test(c.cond)) add('error', `Choice ${i + 1} condition has invalid characters: ${c.cond}`, n.id);
      [...identsIn(c.cond), ...identsIn(c.effect)].forEach(v => { if (!declared.has(v)) add('warn', `Choice ${i + 1} uses undeclared flag "${v}".`, n.id); });
    });
  });
  return out;
}
function printIssues(S, issues, only){
  const list = only ? issues.filter(i => only.has(i.node)) : issues;
  const order = {error: 0, warn: 1};
  list.sort((a, b) => order[a.sev] - order[b.sev]);
  list.forEach(i => console.log(`  ${i.sev.toUpperCase().padEnd(5)} ${i.node ? `[${i.node}] ` : ''}${i.msg}`));
  return list;
}

/* ---------------- docs as the web app stores them ---------------- */
function nodeDoc(n){
  return {id: n.id, actId: n.actId || '', speaker: n.speaker || '', title: n.title || '', text: n.text || '',
    ending: !!n.ending, endingName: n.endingName || '', notes: n.notes || '',
    choices: (n.choices || []).map(c => ({id: c.id || uid('c'), text: c.text || '', target: c.target || '', cond: c.cond || '', effect: c.effect || ''}))};
}
function itemDoc(col, x){
  if (col === 'acts') return {id: x.id, title: x.title || 'New act', summary: x.summary || '', start: x.start || null, order: x.order};
  if (col === 'characters') return {id: x.id, name: x.name || 'New character', color: x.color || '#9aa1b1', role: x.role || '', notes: x.notes || '', order: x.order};
  if (col === 'flags'){
    const type = x.type === 'number' ? 'number' : 'bool';
    const initial = type === 'number' ? (+x.initial || 0) : (x.initial === true || x.initial === 'true');
    return {id: x.id, name: String(x.name || '').replace(/\W/g, ''), type, initial, desc: x.desc || '', order: x.order};
  }
  if (col === 'todos'){
    if (x.status && !STATUSES[x.status]) die(`Bad status "${x.status}" on todo ${x.id}. Use one of: ${Object.keys(STATUSES).join(', ')}.`);
    if (x.prio && !PRIOS[x.prio]) die(`Bad prio "${x.prio}" on todo ${x.id}. Use one of: ${Object.keys(PRIOS).join(', ')}.`);
    return {id: x.id, cat: x.cat || 'General', text: x.text || '', status: x.status || 'todo', prio: x.prio || 'med', notes: x.notes || '', seq: typeof x.seq === 'number' ? x.seq : 0};
  }
  throw new Error(col);
}

/* ---------------- apply ---------------- */
/* changes.json:
   {
     "title": "The Fever Crown",                       (optional) story title
     "characters": [ {"id": "ch_reyes", "name": "Captain Reyes", "color": "#c0392b", "role": "Rival captain", "notes": "..."} ],
     "flags":      [ {"id": "f_spared", "name": "sparedReyes", "type": "bool", "initial": false, "desc": "..."} ],
     "acts":       [ {"id": "act_1", "title": "Act 1: Mutiny", "summary": "...", "start": "n_deck"} ],
     "nodes":      [ {"id": "n_deck", "actId": "act_1", "speaker": "ch_reyes", "title": "...", "text": "...",
                      "choices": [ {"text": "Spare him", "target": "n_spare", "cond": "", "effect": "sparedReyes = true"} ] } ],
     "delete":     { "nodes": ["n_old"], "acts": [], "characters": [], "flags": [] }
   }
   Items are matched by "id". An existing item is MERGED: only the fields you give change
   (giving "choices" replaces that node's whole choice list). A new id creates the item.
   Pick readable ids for new things (n_reyes_surrender, ch_reyes, act_2) so choices can point at them.
   Deleting a node clears choices that pointed at it (same as the web app); deleting an act deletes its nodes. */
async function apply(file, dry, force, given){
  const ch = given || JSON.parse(fs.readFileSync(file, 'utf8'));
  const raw = await loadRoom(), S = toProject(raw);
  const writes = [], touched = new Set(), summary = [];
  const del = ch.delete || {};

  for (const col of Object.keys(ch)) if (![...EDITABLE, 'title', 'delete'].includes(col)) die(`Unknown key "${col}" in ${file}. Allowed: title, acts, nodes, characters, flags, todos, delete.`);
  for (const col of Object.keys(del)) if (!EDITABLE.includes(col)) die(`Cannot delete "${col}". Allowed: ${EDITABLE.join(', ')}.`);

  if (typeof ch.title === 'string' && ch.title !== S.meta.title){ S.meta.title = ch.title; writes.push(upsertW('meta', 'project', {title: ch.title})); summary.push(`title -> "${ch.title}"`); }

  // upserts for ordered lists
  for (const col of ORDERED){
    for (const x of ch[col] || []){
      if (x.id && !ID_RE.test(x.id)) die(`Bad id "${x.id}" in ${col} (use letters, numbers, _ and -).`);
      const i = x.id ? S[col].findIndex(y => y.id === x.id) : -1;
      if (i >= 0){ S[col][i] = {...S[col][i], ...x}; summary.push(`changed ${col}/${x.id}`); }
      else { S[col].push({...x, id: x.id || uid(col === 'acts' ? 'act' : col === 'flags' ? 'f' : 'ch')}); summary.push(`added   ${col}/${S[col][S[col].length - 1].id}`); }
    }
  }
  // node upserts
  for (const x of ch.nodes || []){
    if (x.id && !ID_RE.test(x.id)) die(`Bad node id "${x.id}" (use letters, numbers, _ and -).`);
    const id = x.id || uid('n'), old = S.nodes[id];
    S.nodes[id] = nodeDoc({...(old || {speaker: '', ending: false}), ...x, id, choices: x.choices || (old && old.choices) || []});
    if (old && x.choices){ // keep existing choice ids where the slot still exists, so nothing else churns
      S.nodes[id].choices.forEach((c, k) => { if (!x.choices[k].id && old.choices[k]) c.id = old.choices[k].id; });
    }
    touched.add(id);
    summary.push(`${old ? 'changed' : 'added  '} nodes/${id}  ${nodeLabel(S.nodes[id])}`);
    const act = S.acts.find(a => a.id === S.nodes[id].actId);
    if (act && !act.start){ act.start = id; summary.push(`        act ${act.id} start -> ${id} (it had none)`); }
  }
  // to-do upserts (new ones go to the top of their list, like "+ Task" in the web app)
  (ch.todos || []).forEach((x, k) => {
    if (x.id && !ID_RE.test(x.id)) die(`Bad todo id "${x.id}" (use letters, numbers, _ and -).`);
    const i = x.id ? S.todos.findIndex(t => t.id === x.id) : -1;
    if (i >= 0){ S.todos[i] = {...S.todos[i], ...x}; summary.push(`changed todos/${x.id}  ${S.todos[i].text}${x.status ? `  [${STATUSES[x.status] || x.status}]` : ''}`); }
    else {
      if (!x.text) die('A new to-do needs "text".');
      const t = {status: 'todo', prio: 'med', notes: '', ...x, id: x.id || uid('t'), seq: typeof x.seq === 'number' ? x.seq : -Date.now() + k};
      S.todos.push(t); summary.push(`added   todos/${t.id}  [${t.cat || 'General'}] ${t.text}`);
    }
  });
  for (const id of del.todos || []){
    if (!S.todos.some(t => t.id === id)) die(`Cannot delete todos/${id}: no such task.`);
    S.todos = S.todos.filter(t => t.id !== id); summary.push(`deleted todos/${id}`);
  }

  // deletes
  const removeNode = id => {
    Object.values(S.nodes).forEach(n => n.choices.forEach(c => { if (c.target === id){ c.target = ''; touched.add(n.id); } }));
    S.acts.forEach(a => { if (a.start === id) a.start = null; });
    delete S.nodes[id]; touched.delete(id);
  };
  for (const id of del.nodes || []){ if (!S.nodes[id]) die(`Cannot delete nodes/${id}: no such node.`); removeNode(id); summary.push(`deleted nodes/${id}`); }
  for (const id of del.acts || []){
    if (!S.acts.some(a => a.id === id)) die(`Cannot delete acts/${id}: no such act.`);
    Object.values(S.nodes).filter(n => n.actId === id).forEach(n => { removeNode(n.id); summary.push(`deleted nodes/${n.id} (in deleted act)`); });
    S.acts = S.acts.filter(a => a.id !== id); summary.push(`deleted acts/${id}`);
  }
  for (const id of del.characters || []){
    if (!S.characters.some(c => c.id === id)) die(`Cannot delete characters/${id}: no such character.`);
    Object.values(S.nodes).forEach(n => { if (n.speaker === id){ n.speaker = ''; touched.add(n.id); } });
    S.characters = S.characters.filter(c => c.id !== id); summary.push(`deleted characters/${id}`);
  }
  for (const id of del.flags || []){
    if (!S.flags.some(f => f.id === id)) die(`Cannot delete flags/${id}: no such flag (use the flag's id, not its name).`);
    S.flags = S.flags.filter(f => f.id !== id); summary.push(`deleted flags/${id}`);
  }

  // diff against the room -> writes
  for (const col of ORDERED){
    S[col].forEach((x, i) => { x.order = i; });
    const want = {}; S[col].forEach(x => want[x.id] = itemDoc(col, x));
    for (const [id, d] of Object.entries(want)) if (JSON.stringify(d) !== JSON.stringify(itemDoc(col, {...raw[col][id], id, order: raw[col][id]?.order}))) writes.push(upsertW(col, id, d));
    for (const id of Object.keys(raw[col])) if (!want[id]) writes.push(deleteW(col, id));
  }
  {
    const want = {}; S.todos.forEach(t => want[t.id] = itemDoc('todos', t));
    for (const [id, d] of Object.entries(want)) if (!raw.todos[id] || JSON.stringify(d) !== JSON.stringify(itemDoc('todos', {...raw.todos[id], id}))) writes.push(upsertW('todos', id, d));
    for (const id of Object.keys(raw.todos)) if (!want[id]) writes.push(deleteW('todos', id));
  }
  for (const id of Object.keys(raw.nodes)) if (!S.nodes[id]) writes.push(deleteW('nodes', id));
  for (const id of touched) if (S.nodes[id]) writes.push(upsertW('nodes', id, nodeDoc(S.nodes[id])));

  console.log(`Room "${S.meta.title}": ${summary.length ? '' : 'nothing to change'}`);
  summary.forEach(s => console.log('  ' + s));

  // someone editing the same line right now?
  const peers = await livePeers();
  const clash = peers.filter(p => p.tab === 'story' && p.node && (touched.has(p.node) || (del.nodes || []).includes(p.node)));
  if (clash.length){
    console.log(`\n  WARNING: ${clash.map(p => `${p.name} is editing [${p.node}]`).join('; ')}. If you both change the same box, the last save wins.`);
    if (!force && !dry) die('Not written. Wait until they move on, or re-run with --force.');
  }

  const issues = validate(S);
  const mine = new Set([...touched, ...Object.keys(S.nodes).filter(id => S.nodes[id].choices.some(c => touched.has(c.target)))]);
  console.log('\nChecks on what changed:');
  if (!printIssues(S, issues, mine).length) console.log('  none');
  const errs = issues.filter(i => i.sev === 'error').length;
  console.log(`Whole story: ${errs} error(s), ${issues.length - errs} warning(s). Run "node sf.js validate" for the full list.`);

  if (dry){ console.log(`\nDry run: ${writes.length} document write(s) NOT sent.`); return; }
  if (!writes.length) return;
  const b = backup(toProject(raw), 'before-apply');
  await commit(writes);
  console.log(`\nWritten: ${writes.length} document(s). Backup of the previous state: ${b}`);
}

/* ---------------- restore ---------------- */
async function restore(file, force){
  const P = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!P || !Array.isArray(P.acts) || typeof P.nodes !== 'object') die('Not a StoryForge project file.');
  const raw = await loadRoom(true);
  if (!raw.meta.project) raw.meta.project = {title: '(empty room)'};
  const peers = await livePeers();
  if (peers.length && !force) die(`${peers.map(p => p.name).join(', ')} ${peers.length > 1 ? 'are' : 'is'} online. Restoring replaces the whole story for everyone. Ask them first, then re-run with --force.`);
  const b = backup(toProject(raw), 'before-restore');
  const writes = [upsertW('meta', 'project', {title: (P.meta && P.meta.title) || 'Untitled Game'})];
  const want = {acts: {}, characters: {}, flags: {}, nodes: {}, todos: {}};
  ORDERED.forEach(col => (P[col] || []).forEach((x, i) => want[col][x.id] = itemDoc(col, {...x, order: i})));
  Object.values(P.nodes).forEach(n => want.nodes[n.id] = nodeDoc(n));
  (P.todos || []).forEach((t, i) => want.todos[t.id] = {...t, seq: typeof t.seq === 'number' ? t.seq : i});
  for (const col of Object.keys(want)){
    for (const [id, d] of Object.entries(want[col])) writes.push(upsertW(col, id, d));
    for (const id of Object.keys(raw[col])) if (!want[col][id]) writes.push(deleteW(col, id));
  }
  await commit(writes);
  console.log(`Restored "${file}" (${writes.length} writes). Previous state saved to ${b}`);
}

/* ---------------- read-only commands ---------------- */
function actFor(S, key){ return S.acts.find(a => a.id === key) || S.acts.find((a, i) => String(i + 1) === key) || S.acts.find(a => a.title.toLowerCase().includes(String(key).toLowerCase())); }
function charName(S, id){ return S.characters.find(c => c.id === id)?.name || (id ? `?${id}` : 'NARRATION'); }

async function main(){
  const [cmd, ...args] = process.argv.slice(2);
  const flag = f => args.includes(f), pos = args.filter(a => !a.startsWith('--'));
  if (!cmd || cmd === 'help' || cmd === '--help'){ const src = fs.readFileSync(__filename, 'utf8'); console.log(src.slice(src.indexOf('\n', src.indexOf('=====')) + 1, src.indexOf('=====', src.indexOf('=====') + 80)).replace(/^ {3}/gm, '').replace(/\s+$/, '')); return; }

  if (cmd === 'join'){
    if (!pos[0]) die('Usage: node sf.js join <invite code>');
    CFG = parseInvite(pos[0]);
    const raw = await loadRoom();
    fs.mkdirSync(HOME, {recursive: true});
    fs.writeFileSync(CONFIG, JSON.stringify(CFG, null, 2));
    console.log(`Joined "${raw.meta.project.title}" (Firebase project ${CFG.projectId}). Saved to ${CONFIG} (keep it private).`);
    return;
  }
  CFG = loadConfig();

  if (cmd === 'status'){
    const S = toProject(await loadRoom()), peers = await livePeers();
    const ns = Object.values(S.nodes), issues = validate(S);
    console.log(`"${S.meta.title}"  ${S.acts.length} acts, ${ns.length} nodes, ${ns.reduce((s, n) => s + n.choices.length, 0)} choices, ${ns.filter(n => n.ending).length} endings, ${S.characters.length} characters, ${S.flags.length} flags`);
    console.log(`Validate: ${issues.filter(i => i.sev === 'error').length} errors, ${issues.filter(i => i.sev === 'warn').length} warnings`);
    console.log(`Online now: ${peers.length ? peers.map(p => `${p.name}${p.node && p.tab === 'story' ? ` (on ${p.node})` : ''}`).join(', ') : 'nobody'}`);
    return;
  }
  if (cmd === 'list'){
    const S = toProject(await loadRoom());
    const acts = pos[0] ? [actFor(S, pos[0]) || die(`No act matching "${pos[0]}".`)] : S.acts;
    console.log(`"${S.meta.title}"`);
    console.log('Characters: ' + (S.characters.map(c => `${c.id}=${c.name}`).join(', ') || 'none'));
    console.log('Flags: ' + (S.flags.map(f => `${f.name}(${f.type}, starts ${f.initial}) [id ${f.id}]`).join(', ') || 'none'));
    acts.forEach(a => {
      const i = S.acts.indexOf(a), ns = Object.values(S.nodes).filter(n => n.actId === a.id);
      console.log(`\nAct ${i + 1} [${a.id}] ${a.title}  start=${a.start || 'NONE'}${a.summary ? `\n  ${a.summary}` : ''}`);
      ns.sort((x, y) => (y.id === a.start) - (x.id === a.start)).forEach(n =>
        console.log(`  [${n.id}] ${n.ending ? 'END ' : ''}${charName(S, n.speaker)}: ${nodeLabel(n)}  -> ${n.choices.map(c => c.target || '?').join(', ') || (n.ending ? '(ending)' : 'DEAD END')}`));
    });
    return;
  }
  if (cmd === 'show'){
    const S = toProject(await loadRoom()), n = S.nodes[pos[0]];
    if (!n) die(`No node "${pos[0]}". Use "node sf.js list" to see ids.`);
    console.log(JSON.stringify(n, null, 2));
    const inc = []; Object.values(S.nodes).forEach(m => m.choices.forEach(c => { if (c.target === n.id) inc.push(`[${m.id}] via "${c.text || 'Continue'}"`); }));
    console.log(`\nSpeaker: ${charName(S, n.speaker)}   Act: ${S.acts.find(a => a.id === n.actId)?.title || '?'}`);
    console.log('Comes from: ' + (inc.join(', ') || (S.acts.some(a => a.start === n.id) ? 'act start' : 'nothing (unreachable)')));
    return;
  }
  if (cmd === 'validate'){
    const S = toProject(await loadRoom());
    if (!printIssues(S, validate(S)).length) console.log('No issues found.');
    return;
  }
  if (cmd === 'export'){
    const S = toProject(await loadRoom());
    const out = pos[0] || (S.meta.title || 'story').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') + '.storyforge.json';
    fs.writeFileSync(out, JSON.stringify(S, null, 2));
    console.log(`Exported to ${path.resolve(out)}`);
    return;
  }
  if (cmd === 'apply'){ if (!pos[0]) die('Usage: node sf.js apply <changes.json> [--dry-run] [--force]'); return apply(pos[0], flag('--dry-run'), flag('--force')); }
  if (cmd === 'restore'){ if (!pos[0]) die('Usage: node sf.js restore <file.json> [--force]'); return restore(pos[0], flag('--force')); }
  if (cmd === 'todos'){
    const S = toProject(await loadRoom());
    const which = flag('--all') ? 'all' : flag('--done') ? 'done' : 'open';
    const cat = pos[0] ? pos[0].toLowerCase() : '';
    const rank = {high: 0, med: 1, low: 2};
    const list = S.todos.filter(t => (which === 'all' || (which === 'done' ? t.status === 'done' : t.status !== 'done')) && (!cat || (t.cat || '').toLowerCase().includes(cat)));
    const done = S.todos.filter(t => t.status === 'done').length;
    console.log(`Dev To-Do: ${done}/${S.todos.length} done. Showing ${which}${cat ? ` in "${pos[0]}"` : ''}: ${list.length}`);
    [...new Set(list.map(t => t.cat))].forEach(c => {
      console.log(`\n${c}`);
      list.filter(t => t.cat === c).sort((a, b) => rank[a.prio] - rank[b.prio] || (a.seq ?? 0) - (b.seq ?? 0)).forEach(t =>
        console.log(`  [${t.id}] ${(STATUSES[t.status] || t.status).padEnd(13)} ${(PRIOS[t.prio] || t.prio).padEnd(4)} ${t.text}${t.notes ? `  (${t.notes})` : ''}`));
    });
    return;
  }
  if (cmd === 'todo'){
    // node sf.js todo add "<category>" "<text>" [--prio=high|med|low] [--status=...] [--notes="..."]
    // node sf.js todo set <id> [--status=...] [--prio=...] [--notes="..."] [--text="..."] [--cat="..."]
    // node sf.js todo done <id> ["note"]
    const opt = k => { const a = args.find(x => x.startsWith(`--${k}=`)); return a === undefined ? undefined : a.slice(k.length + 3); };
    const fields = {}; ['status', 'prio', 'notes', 'text', 'cat'].forEach(k => { if (opt(k) !== undefined) fields[k] = opt(k); });
    const [sub, a1, a2] = pos;
    let t;
    if (sub === 'add'){ if (!a1 || !a2) die('Usage: node sf.js todo add "<category>" "<task text>" [--prio=high] [--status=todo] [--notes="..."]'); t = {cat: a1, text: a2, ...fields}; }
    else if (sub === 'set'){ if (!a1 || !Object.keys(fields).length) die('Usage: node sf.js todo set <id> --status=progress [--prio=..] [--notes=".."] [--text=".."]'); t = {id: a1, ...fields}; }
    else if (sub === 'done'){ if (!a1) die('Usage: node sf.js todo done <id> ["note"]'); t = {id: a1, status: 'done', ...(a2 ? {notes: a2} : {})}; }
    else die('Usage: node sf.js todo add|set|done ...  (see "node sf.js help")');
    if (t.id){ const S = toProject(await loadRoom()); if (!S.todos.some(x => x.id === t.id)) die(`No task "${t.id}". Use "node sf.js todos --all" to see ids.`); }
    return apply(null, flag('--dry-run'), flag('--force'), {todos: [t]});
  }
  if (cmd === 'backups'){
    if (!fs.existsSync(BACKUPS)) return console.log('No backups yet.');
    fs.readdirSync(BACKUPS).sort().forEach(f => console.log(path.join(BACKUPS, f)));
    return;
  }
  die(`Unknown command "${cmd}". Run "node sf.js help".`);
}
main().catch(e => die(e.stack || e.message));
