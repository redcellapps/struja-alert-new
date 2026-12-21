// A local review screen for fixtures/labels.csv: one segment at a time, the raw EDS text and the
// ladder's proposal, one key per answer. It writes straight into labels.csv (the same `confirmed` and
// `notes` columns `confirm-labels` and `gate-report` use) and shows "N of 200 confirmed".
// Reads only saved fixtures and the label sheet; the server listens on 127.0.0.1 only.
//
// Usage: pnpm --filter @struja/scripts review-labels [--by Name] [--port 4173] [--open]
//   EDS_EXTRA_DIR=<the `eds` folder of the fixtures-collect branch, extracted outside the repo>
//   adds those pages to the ones in fixtures/eds when the raw cell is looked up.
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePage, parsePage } from '@struja/parser';
import { csvCell, parseCsv } from './labels/csv.ts';
import { GATE } from './labels/gate.ts';

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const by = arg('--by') ?? 'Milan';
const port = Number(arg('--port') ?? 4173);

const root = fileURLToPath(new URL('../../', import.meta.url));
const labelsPath = join(root, 'fixtures', 'labels.csv');

// The whole `Улице` cell each segment came from, found in the saved pages (first page that has it).
interface Cell {
  opstina: string;
  slot: string;
  text: string;
}
const cells: Cell[] = [];
{
  const seen = new Set<string>();
  const dirs = [join(root, 'fixtures', 'eds'), process.env.EDS_EXTRA_DIR].filter(
    (d): d is string => !!d,
  );
  for (const dir of dirs) {
    for (const slot of readdirSync(dir)
      .filter((d) => !d.startsWith('_') && !d.endsWith('.json'))
      .sort()) {
      for (const f of readdirSync(join(dir, slot)).filter((f) => /^Nis_Dan_\d+\.htm$/.test(f))) {
        const page = parsePage(decodePage(readFileSync(join(dir, slot, f))).text);
        for (const r of page.rows) {
          const k = `${r.opstina}|${r.ulice}`;
          if (seen.has(k)) continue;
          seen.add(k);
          cells.push({ opstina: r.opstina, slot, text: r.ulice });
        }
      }
    }
  }
}
const cellFor = (opstina: string, raw: string): Cell | undefined =>
  cells.find((c) => c.opstina === opstina && c.text.includes(raw));

interface Candidate {
  name: string;
  where: string;
  score: string;
}
function parseCandidates(text: string): Candidate[] {
  if (!text || text.startsWith('placed in ')) return [];
  return text.split('; ').flatMap((part) => {
    const m = /^(.*?)(?: · (.*?))? \((\d\.\d\d)\)$/.exec(part);
    return m ? [{ name: m[1] ?? '', where: m[2] ?? '', score: m[3] ?? '' }] : [];
  });
}

// Weakest answers first: those are where a review changes the measurement.
const RISK: Record<string, number> = {
  unresolved: 0,
  ambiguous: 0,
  scored: 1,
  fuzzy: 1,
  heuristic: 1,
  placed: 2,
  form: 2,
  alias: 3,
  exact: 3,
};

function load() {
  const [head, ...rows] = parseCsv(readFileSync(labelsPath, 'utf8'));
  if (!head) throw new Error('labels.csv is empty');
  const col = (n: string) => head.indexOf(n);
  return { head, rows, col };
}

function state() {
  const { rows, col } = load();
  const get = (r: string[], n: string) => r[col(n)] ?? '';
  let confirmed = 0;
  const queue = [];
  for (const r of rows) {
    if (get(r, 'in_scope') !== 'true') continue;
    const kind = get(r, 'kind');
    if (kind !== 'street' && kind !== 'village') continue;
    const done = get(r, 'confirmed') !== '';
    if (kind === 'street' && done) confirmed++;
    if (done) continue;
    const opstina = get(r, 'opstina');
    const raw = get(r, 'raw_segment');
    const cell = cellFor(opstina, raw);
    queue.push({
      key: `${opstina}|${raw}`,
      opstina,
      raw,
      name: get(r, 'segment_name'),
      ranges: get(r, 'ranges'),
      kind,
      proposed: get(r, 'proposed'),
      by: get(r, 'resolved_by'),
      score: get(r, 'score'),
      candidates: parseCandidates(get(r, 'candidates')),
      placedIn: get(r, 'candidates').startsWith('placed in ')
        ? get(r, 'candidates').slice('placed in '.length)
        : '',
      seen: Number(get(r, 'seen_in_snapshots')) || 0,
      firstSeen: get(r, 'first_seen'),
      cell: cell?.text ?? '',
      cellSlot: cell?.slot ?? '',
    });
  }
  queue.sort((a, b) => (RISK[a.by] ?? 0) - (RISK[b.by] ?? 0) || b.seen - a.seen);
  return { confirmed, target: GATE.minSample, queue };
}

// Sets `confirmed` (and `notes`) of the row with this key; an empty value clears a review (undo).
function answer(key: string, confirmed: string): boolean {
  const { head, rows, col } = load();
  const [iOp, iRaw, iConf, iNotes] = [
    col('opstina'),
    col('raw_segment'),
    col('confirmed'),
    col('notes'),
  ];
  let found = false;
  for (const r of rows) {
    if (`${r[iOp] ?? ''}|${r[iRaw] ?? ''}` !== key) continue;
    r[iConf] = confirmed;
    r[iNotes] =
      confirmed === '' ? '' : `reviewed by ${by} ${new Date().toISOString().slice(0, 10)}`;
    found = true;
  }
  if (!found) return false;
  const text = [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
  const tmp = `${labelsPath}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, labelsPath);
  return true;
}

const PAGE = `<!doctype html>
<html lang="sr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pregled oznaka</title>
<style>
:root{--bg:#f6f6f3;--fg:#1b1b18;--mut:#6b6b64;--card:#fff;--line:#d9d9d2;--ok:#1f7a3d;--bad:#b3261e;--acc:#2255c4}
@media (prefers-color-scheme:dark){:root{--bg:#161614;--fg:#ecece6;--mut:#9a9a92;--card:#201f1d;--line:#34332f;--ok:#5fd08a;--bad:#ff8a80;--acc:#8ab4ff}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.45 system-ui,sans-serif}
main{max-width:860px;margin:0 auto;padding:16px}
.bar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.prog{height:8px;background:var(--line);border-radius:4px;overflow:hidden;margin:8px 0 16px}
.prog i{display:block;height:100%;background:var(--ok)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin-bottom:12px}
.raw{font-size:22px;font-weight:600;word-break:break-word}
.cell{white-space:pre-wrap;word-break:break-word;color:var(--mut);font-size:14px}
.cell mark{background:#ffe08a;color:#000;border-radius:3px}
.k{color:var(--mut);font-size:13px}
.prop{font-size:20px}
.tag{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:0 8px;font-size:12px;color:var(--mut);margin-left:6px}
ol{margin:6px 0 0;padding-left:0;list-style:none}
li{padding:4px 0}
kbd{border:1px solid var(--line);border-bottom-width:2px;border-radius:4px;padding:0 6px;background:var(--bg);font:13px monospace}
button{font:inherit;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:8px;padding:6px 12px;cursor:pointer;margin:2px}
button.ok{border-color:var(--ok);color:var(--ok)}button.bad{border-color:var(--bad);color:var(--bad)}
input{font:inherit;padding:6px 8px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg);width:min(100%,420px)}
.msg{color:var(--mut)}
</style></head><body><main>
<div class="bar"><b id="count">…</b><span class="k" id="left"></span></div>
<div class="prog"><i id="bar" style="width:0"></i></div>
<div id="view"><p class="msg">Učitavanje…</p></div>
<p class="k"><kbd>c</kbd> tačno · <kbd>1</kbd>–<kbd>9</kbd> drugi kandidat · <kbd>w</kbd> pogrešno, upiši ulicu · <kbd>n</kbd> nijedna ulica · <kbd>s</kbd> preskoči · <kbd>u</kbd> poništi prethodni</p>
</main>
<script>
var data = null, pos = 0, history = [], typing = false;
function esc(t){return String(t).replace(/[&<>]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;'}[c]})}
function load(){return fetch('/api/state').then(function(r){return r.json()}).then(function(d){data=d;pos=0;render()})}
function counts(){
  document.getElementById('count').textContent = data.confirmed + ' of ' + data.target + ' confirmed';
  document.getElementById('bar').style.width = Math.min(100, 100*data.confirmed/data.target) + '%';
  document.getElementById('left').textContent = data.queue.length + ' waiting';
}
function render(){
  counts();
  var v = document.getElementById('view');
  var row = data.queue[pos];
  if(!row){v.innerHTML='<div class="card"><p>Nema više redova za pregled.</p></div>';return}
  var cell = esc(row.cell || '(ćelija nije nađena u sačuvanim stranicama)');
  if(row.cell && row.raw){var i=row.cell.indexOf(row.raw); if(i>=0){cell=esc(row.cell.slice(0,i))+'<mark>'+esc(row.raw)+'</mark>'+esc(row.cell.slice(i+row.raw.length))}}
  var h = '<div class="card"><div class="k">'+esc(row.opstina)+' · '+esc(row.kind)+' · viđeno u '+row.seen+' snimaka, od '+esc(row.firstSeen)+'</div>';
  h += '<div class="raw">'+esc(row.raw)+'</div>';
  if(row.ranges) h += '<div class="k">brojevi: '+esc(row.ranges)+'</div>';
  h += '</div><div class="card"><div class="k">Cela ćelija EDS ('+esc(row.cellSlot)+')</div><div class="cell">'+cell+'</div></div>';
  h += '<div class="card"><div class="k">Predlog <span class="tag">'+esc(row.by||'—')+(row.score?' '+esc(row.score):'')+'</span></div>';
  if(row.proposed){h += '<div class="prop"><kbd>c</kbd> '+esc(row.proposed)+(row.placedIn?' <span class="k">('+esc(row.placedIn)+')</span>':'')+'</div>'}
  else h += '<div class="prop msg">nema predloga</div>';
  if(row.candidates.length){h += '<ol>'; row.candidates.slice(0,9).forEach(function(c,i){h += '<li><kbd>'+(i+1)+'</kbd> '+esc(c.name)+(c.where?' <span class="k">· '+esc(c.where)+'</span>':'')+' <span class="k">'+esc(c.score)+'</span></li>'}); h += '</ol>'}
  h += '<p><button class="ok" onclick="act(\\'c\\')">tačno (c)</button><button class="bad" onclick="act(\\'w\\')">pogrešno (w)</button><button onclick="act(\\'n\\')">nijedna ulica (n)</button><button onclick="act(\\'s\\')">preskoči (s)</button><button onclick="act(\\'u\\')">poništi (u)</button></p>';
  h += '<div id="typed"></div></div>';
  v.innerHTML = h;
}
function save(key, value){return fetch('/api/answer',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:key,confirmed:value})}).then(function(r){return r.json()})}
function done(row, value){
  save(row.key, value).then(function(){
    history.push({row:row,at:pos});
    data.queue.splice(pos,1);
    if(row.kind==='street') data.confirmed++;
    if(pos>=data.queue.length) pos=0;
    render();
  });
}
function act(k){
  var row = data && data.queue[pos];
  if(k==='u'){var h=history.pop(); if(!h)return; save(h.row.key,'').then(function(){data.queue.splice(h.at,0,h.row); if(h.row.kind==='street') data.confirmed--; pos=h.at; render()}); return}
  if(!row) return;
  if(k==='s'){pos=(pos+1)%data.queue.length; render(); return}
  if(k==='c'){ if(!row.proposed){return} done(row,'ok'); return}
  if(k==='n'){ done(row,'none'); return}
  if(k==='w'){
    typing=true;
    document.getElementById('typed').innerHTML='<input id="fix" placeholder="tačna ulica (ili naselje), Enter da sačuvaš, Esc da odustaneš">';
    var f=document.getElementById('fix'); f.focus();
    f.onkeydown=function(e){
      if(e.key==='Escape'){typing=false;document.getElementById('typed').innerHTML='';return}
      if(e.key==='Enter'){var val=f.value.trim()||'wrong'; typing=false; done(row,val)}
    };
    return;
  }
  var n = Number(k);
  if(n>=1 && n<=9 && row.candidates[n-1]) done(row,row.candidates[n-1].name);
}
document.addEventListener('keydown',function(e){
  if(typing||e.ctrlKey||e.metaKey||e.altKey) return;
  var k=e.key.toLowerCase();
  if('cwnsu123456789'.indexOf(k)>=0 && k.length===1){e.preventDefault();act(k)}
  if(e.key==='ArrowRight'){act('s')}
});
load();
</script></body></html>`;

const server = createServer((req, res) => {
  const url = req.url ?? '/';
  try {
    if (req.method === 'GET' && url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PAGE);
    } else if (req.method === 'GET' && url === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(state()));
    } else if (req.method === 'POST' && url === '/api/answer') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const { key, confirmed } = JSON.parse(body) as { key: string; confirmed: string };
        const ok =
          typeof key === 'string' && typeof confirmed === 'string' && answer(key, confirmed);
        res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok }));
      });
    } else {
      res.writeHead(404).end();
    }
  } catch (e) {
    res.writeHead(500, { 'content-type': 'text/plain' }).end(String(e));
  }
});

server.listen(port, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${port}/`;
  const s = state();
  console.log(
    `Review screen: ${url}  (${s.confirmed} of ${s.target} confirmed, ${s.queue.length} waiting)`,
  );
  if (args.includes('--open')) {
    spawn(
      process.platform === 'win32' ? 'cmd' : 'open',
      process.platform === 'win32' ? ['/c', 'start', '', url] : [url],
      {
        stdio: 'ignore',
        detached: true,
      },
    ).unref();
  }
});
