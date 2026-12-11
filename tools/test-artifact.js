/* Test der Artifact-Fassung gegen eine nachgebaute Artifact-Datenbank, dazu Austausch mit der Website.
   Aufruf:  python3 tools/build-artifact.py /tmp/tl-dist && NODE_PATH=$(npm root -g) node tools/test-artifact.js /tmp/tl-dist
   Optional per Umgebung: SEED=<Backup-JSON> (echte Daten, nur lokal), XLSX=<Excel-Datei> (Excel-Einlesen). */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');

const REPO = path.resolve(__dirname, '..');
const DIST = path.resolve(process.argv[2] || path.join(REPO, 'dist-artifact'));
let fails = 0, checks = 0;
function ok(c, msg) { checks++; if (!c) { fails++; console.log('  FEHLER: ' + msg); } else console.log('  ok: ' + msg); }

function serve(dir) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  return new Promise(res => {
    const s = http.createServer((q, r) => {
      let p = decodeURIComponent(q.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
      const f = path.join(dir, p);
      if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); r.end(); return; }
      r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
    }).listen(0, '127.0.0.1', () => res({ s, url: 'http://127.0.0.1:' + s.address().port + '/' }));
  });
}

function synthSeed() {
  const docs = {};
  docs['sessions/a-01'] = { date: '2026-11-04', plan: 'A', durationSec: 3600, endedAt: 1793807749558, edited: 1793807749558, effort: 7, energy: 4, exs: ['brustpresse'], entries: { brustpresse: { s1: { kg: 40, reps: 10 }, s2: { kg: 40, reps: 9 } } } };
  docs['sessions/b-01'] = { date: '2026-11-06', plan: 'B', durationSec: 3300, endedAt: 1793980000000, edited: 1793980000000, exs: ['beinpresse'], entries: { beinpresse: { s1: { kg: 80, reps: 12 } } } };
  docs['weights/2026-11-01'] = { kg: 78.4, steps: 6000 };
  docs['weights/2026-11-08'] = { kg: 77.9, steps: 7200 };
  docs['girths/2026-11-01'] = { waist: 90 };
  docs['body/profile'] = { age: 22, heightCm: 173, goalKg: 70, paceKg: 0.4, stepsBase: 5000 };
  docs['food/2026-11-05'] = { items: [{ n: 'Skyr', kcal: 120, p: 20 }] };
  docs['meals/m1'] = { name: 'Haferflocken', kcal: 350, p: 14 };
  docs['plan/current'] = { intro: 'Test', notes: ['a'] };
  docs['plan/checks'] = { 'x': true };
  return docs;
}
function loadSeed() {
  if (process.env.SEED && fs.existsSync(process.env.SEED)) {
    const d = JSON.parse(fs.readFileSync(process.env.SEED, 'utf8'));
    // Diese Suite prüft die Programmauswahl: ein schon gewähltes Programm aus den Daten nehmen
    const docs = Object.fromEntries(Object.entries(d.docs).filter(([k]) => !k.startsWith('program/') && k !== 'plan/skip'));
    console.log('Seed: echte Daten (' + Object.keys(docs).length + ' Dokumente)');
    return docs;
  }
  return synthSeed();
}

// Nachbau der Artifact-Datenbank mit ihren Regeln: update verlangt ein vorhandenes Dokument,
// kein __delete__, nur ein Schreibvorgang je Dokument, eingefrorene Schnappschüsse.
const MOCK = `
(function(){
  var store = {}, listeners = [], inflight = {};
  window.__mock = { store: store, violations: [], saved: [], writes: 0, failNext: 0, downloads: true, snapshotsProgram: [] };
  var seed = window.__SEED || {};
  Object.keys(seed).forEach(function(k){ store[k] = JSON.parse(JSON.stringify(seed[k])); });
  function frozen(v){ return v === undefined ? undefined : Object.freeze(JSON.parse(JSON.stringify(v))); }
  function docSnap(p){ var v = store[p]; return { id: p.split('/')[1], exists: v !== undefined, data: function(){ return frozen(v); }, metadata: { fromCache: false, hasPendingWrites: false } }; }
  function colSnap(c){ var docs = []; Object.keys(store).sort().forEach(function(k){ if (k.indexOf(c + '/') === 0 && k.split('/').length === 2) docs.push(docSnap(k)); });
    return { docs: docs, size: docs.length, empty: !docs.length, docChanges: function(){ return []; }, metadata: { fromCache: false, hasPendingWrites: false } }; }
  function fire(paths){
    var cols = {}; paths.forEach(function(p){ cols[p.split('/')[0]] = 1; });
    listeners.slice().forEach(function(l){
      if (l.t === 'c' && cols[l.p]) setTimeout(function(){ if (listeners.indexOf(l) >= 0) { if (l.p === 'program') window.__mock.snapshotsProgram.push(Object.keys(store).filter(function(k){return k.indexOf('program/')===0;}).sort().join(',')); l.cb(colSnap(l.p)); } }, 0);
      if (l.t === 'd' && paths.indexOf(l.p) >= 0) setTimeout(function(){ if (listeners.indexOf(l) >= 0) l.cb(docSnap(l.p)); }, 0);
    });
  }
  function err(code, m){ var e = new Error(m || code); e.code = code; return e; }
  function size(d){ if (JSON.stringify(d).length > 256 * 1024) throw err('invalid_argument', 'zu gross'); }
  function merge(b, o){ var out = Object.assign({}, b); Object.keys(o).forEach(function(k){
      var v = o[k];
      if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) out[k] = merge(out[k], v);
      else out[k] = JSON.parse(JSON.stringify(v)); }); return out; }
  async function write(p, fn){
    if (inflight[p]) window.__mock.violations.push(p);
    inflight[p] = 1;
    try {
      await new Promise(function(r){ setTimeout(r, 2 + Math.random() * 6); });
      if (window.__mock.failNext > 0) { window.__mock.failNext--; throw err('unavailable'); }
      fn(); window.__mock.writes++; fire([p]);
    } finally { inflight[p] = 0; }
  }
  function docRef(p){
    if (p.split('/').length % 2) throw new TypeError('Pfad');
    return {
      id: p.split('/')[1], path: p,
      get: async function(){ await new Promise(function(r){ setTimeout(r, 1); }); return docSnap(p); },
      set: function(d){ return write(p, function(){ size(d); if (!d || typeof d !== 'object' || Array.isArray(d)) throw err('invalid_argument'); store[p] = JSON.parse(JSON.stringify(d)); }); },
      update: function(d){ return write(p, function(){ size(d); if (store[p] === undefined) throw err('invalid_argument', 'update ohne Dokument');
        var s = JSON.stringify(d); if (s.indexOf('__delete__') >= 0) throw err('invalid_argument', '__delete__ unbekannt');
        store[p] = merge(store[p], d); }); },
      delete: function(){ return write(p, function(){ delete store[p]; }); },
      onSnapshot: function(cb){ var l = { t: 'd', p: p, cb: cb }; listeners.push(l); setTimeout(function(){ if (listeners.indexOf(l) >= 0) cb(docSnap(p)); }, 5); return function(){ var i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); }; }
    };
  }
  var db = {
    doc: docRef,
    collection: function(c){
      if (c.split('/').length % 2 === 0) throw new TypeError('Sammlung');
      return {
        path: c,
        doc: function(id){ return docRef(c + '/' + id); },
        get: async function(){ await new Promise(function(r){ setTimeout(r, 1); }); return colSnap(c); },
        onSnapshot: function(cb){ var l = { t: 'c', p: c, cb: cb }; listeners.push(l); setTimeout(function(){ if (listeners.indexOf(l) >= 0) cb(colSnap(c)); }, 5); return function(){ var i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); }; }
      };
    }
  };
  window.claude = { use: async function(n){
    if (n === 'db') return db;
    if (n === 'downloads') {
      if (!window.__mock.downloads) return null;
      return { save: async function(r){
        if (window.__mock.decline) { var e = new Error('declined'); e.code = 'declined'; throw e; }
        window.__mock.saved.push({ filename: r.filename, data: r.data }); return { status: 'saved' }; } };
    }
    return null;
  } };
})();
`;

async function newArtifactPage(browser, base, seed, opts) {
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.addInitScript('window.__SEED = ' + JSON.stringify(seed || {}) + ';' + (opts && opts.noDownloads ? 'window.__NODL = 1;' : ''));
  await page.addInitScript(MOCK);
  if (opts && opts.noDownloads) await page.addInitScript('window.__mock.downloads = false;');
  await page.goto(base);
  await page.waitForFunction(() => document.querySelector('#status') && document.querySelector('#status').dataset.kind === 'ready', null, { timeout: 8000 });
  page.__errors = errors; page.__ctx = ctx;
  return page;
}
const norm = o => JSON.stringify(o, Object.keys(o).sort());
function sameDocs(a, b) {
  const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  if (ka.join() !== kb.join()) return false;
  return ka.every(k => JSON.stringify(sortDeep(a[k])) === JSON.stringify(sortDeep(b[k])));
}
function sortDeep(v) { if (Array.isArray(v)) return v.map(sortDeep); if (v && typeof v === 'object') { const o = {}; Object.keys(v).sort().forEach(k => o[k] = sortDeep(v[k])); return o; } return v; }
const nonProgram = st => { const o = {}; Object.keys(st).filter(k => !k.startsWith('program/')).forEach(k => o[k] = st[k]); return o; };

(async () => {
  const browser = await chromium.launch();
  const art = await serve(DIST), web = await serve(REPO);
  const seed = loadSeed();
  const seedSessions = Object.keys(seed).filter(k => k.startsWith('sessions/')).length;
  let tmp = fs.mkdtempSync('/tmp/tl-test-');

  console.log('\n[1] Artifact startet mit vorhandenen Daten');
  let p = await newArtifactPage(browser, art.url, seed);
  ok(await p.evaluate(() => !!window.__TL_ARTIFACT && !!window.__localdb && !!window.__wrapDb), 'Artifact-Datenschicht aktiv');
  ok((await p.textContent('#cnt-H')).indexOf(String(seedSessions)) === 0 || seedSessions === 0, 'Vergangene zeigt ' + seedSessions + ' Einheiten (' + (await p.textContent('#cnt-H')) + ')');
  ok(await p.isVisible('#progbox'), 'ohne Programm erscheint die Programmauswahl');
  const names = await p.$$eval('#progbox .preset b', els => els.map(e => e.textContent));
  ok(names.join('|') === 'Ganzkörper A/B|Full Body|Upper / Lower|Push / Pull / Legs', 'Voreinstellungen: ' + names.join(', '));

  console.log('\n[2] Programm PPL im Artifact wählen');
  await p.click('#progbox .preset:has-text("Push / Pull / Legs")');
  await p.waitForFunction(() => window.__mock.store['program/meta'] && window.__mock.store['program/w01'], null, { timeout: 5000 });
  let meta = await p.evaluate(() => window.__mock.store['program/meta']);
  ok(meta.preset === 'ppl' && meta.days.length === 6, 'program/meta ist PPL mit 6 Tagen');
  ok(await p.evaluate(() => Object.keys(window.__mock.store).filter(k => k.startsWith('program/')).sort().join()) === 'program/meta,program/w01', 'nur meta und w01 gespeichert');
  await p.waitForSelector('#picker button', { timeout: 5000 });
  const groups = await p.$$eval('#picker button b', els => els.map(e => e.textContent));
  ok(groups.join('|') === 'Push|Pull|Legs', 'drei Gruppen sichtbar: ' + groups.join(', '));
  if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/artifact-ppl.png' });
  await p.click('#picker button:has-text("Push")');
  await p.waitForSelector('#daypick button', { timeout: 5000 });
  const dayNames = await p.$$eval('#daypick button', els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim()));
  ok(dayNames.length === 2 && /Push 1/.test(dayNames[0]) && /Push 2/.test(dayNames[1]), 'Tage der Gruppe Push: ' + dayNames.map(x => x.slice(0, 14)).join(' | '));
  ok(p.__errors.length === 0, 'keine Konsolenfehler bis hierher ' + p.__errors.join(' // '));

  console.log('\n[3] Training im Artifact: Einheit starten, Satz eintragen, beenden');
  const before = await p.evaluate(() => Object.keys(window.__mock.store).filter(k => k.startsWith('sessions/')).length);
  await p.click('#daypick button:has-text("Push 1")');
  await p.click('#new');
  await p.waitForSelector('#cards input', { timeout: 5000 });
  const firstIn = await p.$('#cards input[inputmode="decimal"], #cards input');
  await firstIn.fill('42.5'); await p.keyboard.press('Tab');
  await p.waitForTimeout(400);
  const sess = await p.evaluate(() => { const o = {}; Object.keys(window.__mock.store).filter(k => k.startsWith('sessions/')).forEach(k => o[k] = window.__mock.store[k]); return o; });
  const ids = Object.keys(sess);
  ok(ids.length === before + 1, 'neue Einheit gespeichert (' + before + ' -> ' + ids.length + ')');
  ok(await p.evaluate(() => window.__mock.violations.length) === 0, 'nie zwei Schreibvorgänge gleichzeitig auf dasselbe Dokument');
  await p.click('#end'); await p.click('#end-yes');
  await p.waitForTimeout(500);
  const done = await p.evaluate(id => window.__mock.store[id], ids.filter(k => !seed[k])[0]);
  ok(done && done.status === 'done' && done.endedAt > 0 && done.durationSec >= 0 && done.entries && Object.keys(done.entries).length === 1, 'Einheit beendet und gespeichert (status done, Eintrag vorhanden)');
  ok(p.__errors.length === 0, 'keine Konsolenfehler im Training ' + p.__errors.join(' // '));

  console.log('\n[4] Export im Artifact');
  await p.click('#tab-K');
  await p.waitForSelector('#bk-export', { state: 'visible' });
  ok(await p.isVisible('#bk-copy'), 'Knopf „Als Text kopieren“ ist im Artifact da');
  await p.click('#bk-export');
  await p.waitForFunction(() => window.__mock.saved.length === 1, null, { timeout: 5000 });
  const saved = await p.evaluate(() => window.__mock.saved[0]);
  const file = JSON.parse(saved.data);
  ok(/^trainingslog-backup-\d{4}-\d\d-\d\d\.json$/.test(saved.filename), 'Dateiname ' + saved.filename);
  ok(file.app === 'trainingslog' && file.format === 1 && typeof file.exportedAt === 'string', 'Kopf der Datei im Format 1');
  const storeNow = await p.evaluate(() => window.__mock.store);
  ok(sameDocs(file.docs, nonProgram(storeNow)), 'Datei enthält genau alle Daten ohne Programm (' + Object.keys(file.docs).length + ' Dokumente)');
  ok(file.program && file.program.preset === 'ppl', 'Programm PPL ist in der Datei vermerkt');
  ok(!Object.keys(file.docs).some(k => k.startsWith('program/')), 'program/ steht nicht in docs');
  ok((await p.textContent('#bk-msg')).indexOf('Programm: Push / Pull / Legs') >= 0, 'Meldung nennt das Programm: ' + (await p.textContent('#bk-msg')).slice(0, 90));
  const bkPath = path.join(tmp, saved.filename); fs.writeFileSync(bkPath, saved.data);
  await p.waitForFunction(() => /Letztes Backup/.test(document.querySelector('#bk-info').textContent), null, { timeout: 5000 }).catch(() => {});
  const infoTxt = await p.textContent('#bk-info');
  ok(/in diesem Trainingslog/.test(infoTxt) && /Letztes Backup/.test(infoTxt), 'Info-Text der Artifact-Fassung: ' + infoTxt.slice(0, 70));

  console.log('\n[5] Abgelehnter Download und fehlende Download-Funktion');
  await p.evaluate(() => { window.__mock.decline = true; });
  await p.click('#bk-export'); await p.waitForTimeout(300);
  ok(/Abgebrochen/.test(await p.textContent('#bk-msg')) && await p.evaluate(() => window.__mock.saved.length) === 1, 'abgelehnt: Meldung, nichts gespeichert');
  await p.evaluate(() => { window.__mock.decline = false; window.__mock.downloads = false; });
  await p.click('#bk-export'); await p.waitForTimeout(300);
  ok(await p.isVisible('#bk-text') && JSON.parse(await p.inputValue('#bk-text')).app === 'trainingslog', 'ohne Download-Funktion: Text zum Kopieren steht da');
  await p.click('#bk-copy'); await p.waitForTimeout(300);
  const clip = await p.evaluate(() => navigator.clipboard.readText()).catch(() => null);
  ok(clip === null || JSON.parse(clip).app === 'trainingslog', 'Kopieren in die Zwischenablage ' + (clip === null ? '(im Test nicht lesbar)' : 'klappt'));
  ok(p.__errors.length === 0, 'keine Konsolenfehler im Körper-Reiter und beim Sichern ' + p.__errors.join(' // '));
  if (process.env.SHOTS) { await p.evaluate(() => document.querySelector('#bk-export').scrollIntoView()); await p.screenshot({ path: process.env.SHOTS + '/artifact-backup.png' }); }
  await p.__ctx.close();

  console.log('\n[6] Datei auf der Website einspielen (leere Website)');
  const wctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
  let w = await wctx.newPage(); const werr = [];
  w.on('pageerror', e => werr.push(e.message + ' @ ' + String(e.stack).split('\n').slice(1, 4).join(' | '))); w.on('console', m => { if (m.type() === 'error') werr.push(m.text()); });
  await w.goto(web.url);
  await w.waitForFunction(() => document.querySelector('#status').dataset.kind === 'ready', null, { timeout: 8000 });
  await w.click('#tab-K'); await w.waitForSelector('#bk-import', { state: 'visible' });
  ok(!(await w.isVisible('#bk-copy')), 'Website zeigt den Kopier-Knopf nicht');
  await w.setInputFiles('#bk-file', bkPath);
  await w.waitForFunction(() => /Einträge gefunden/.test(document.querySelector('#bk-msg').textContent), null, { timeout: 5000 });
  ok(/Programm in der Datei: Push \/ Pull \/ Legs/.test(await w.textContent('#bk-msg')), 'Vorschau nennt das Programm');
  await w.click('#bk-import');
  await w.waitForFunction(() => /eingespielt/.test(document.querySelector('#bk-msg').textContent), null, { timeout: 8000 });
  ok(/Programm „Push \/ Pull \/ Legs“ gewählt/.test(await w.textContent('#bk-msg')), 'Website wählt PPL: ' + (await w.textContent('#bk-msg')));
  const wdocs = await w.evaluate(() => window.__localdb.exportAll());
  const expectDocs = JSON.parse(JSON.stringify(file.docs)); // plan/skip + plan/state kommen durch das Wählen dazu, falls nicht in der Datei
  ok(Object.keys(file.docs).every(k => JSON.stringify(sortDeep(wdocs[k])) === JSON.stringify(sortDeep(file.docs[k]))), 'alle ' + Object.keys(file.docs).length + ' Dokumente stimmen auf der Website');
  ok(await w.evaluate(() => window.__tlProgram.active()) === 'ppl', 'Website hat PPL aktiv');
  await w.waitForTimeout(300);
  ok(await w.evaluate(() => document.querySelector('#cnt-H').textContent) !== 'Alle Trainings', 'Verlauf auf der Website gefüllt: ' + (await w.textContent('#cnt-H')));

  console.log('\n[7] Website mit anderem Programm: nichts wird überschrieben');
  await w.evaluate(async () => { await window.__localdb.replaceCollection('program', window.__presets.build('fullbody').docs); });
  await w.waitForFunction(() => window.__tlProgram.active() === 'fullbody', null, { timeout: 3000 });
  await w.setInputFiles('#bk-file', bkPath);
  await w.waitForFunction(() => /Einträge gefunden/.test(document.querySelector('#bk-msg').textContent));
  await w.click('#bk-import');
  await w.waitForFunction(() => /eingespielt/.test(document.querySelector('#bk-msg').textContent), null, { timeout: 8000 });
  ok(/Das Backup nutzt das Programm „Push \/ Pull \/ Legs“/.test(await w.textContent('#bk-msg')), 'Hinweis statt Überschreiben');
  ok(await w.evaluate(() => window.__tlProgram.active()) === 'fullbody', 'Full Body bleibt aktiv');

  console.log('\n[8] Alte Website-Backups (ohne Programm-Vermerk) gehen weiter');
  const old = JSON.parse(saved.data); delete old.program;
  const oldPath = path.join(tmp, 'alt.json'); fs.writeFileSync(oldPath, JSON.stringify(old));
  await w.setInputFiles('#bk-file', oldPath);
  await w.waitForFunction(() => /Einträge gefunden/.test(document.querySelector('#bk-msg').textContent));
  ok(!/Programm in der Datei/.test(await w.textContent('#bk-msg')), 'kein Programmhinweis ohne Vermerk');
  await w.click('#bk-import');
  await w.waitForFunction(() => /eingespielt/.test(document.querySelector('#bk-msg').textContent), null, { timeout: 8000 });
  ok(werr.length === 0, 'Website ohne Konsolenfehler ' + werr.join(' // '));

  console.log('\n[9] Website-Export zurück ins leere Artifact');
  const [dl] = await Promise.all([w.waitForEvent('download'), w.click('#bk-export')]);
  const webFile = path.join(tmp, 'web.json'); await dl.saveAs(webFile);
  const wf = JSON.parse(fs.readFileSync(webFile, 'utf8'));
  ok(wf.program && wf.program.preset === 'fullbody' && wf.format === 1, 'Website-Export vermerkt Full Body');
  p = await newArtifactPage(browser, art.url, {});
  await p.click('#tab-K'); await p.waitForSelector('#bk-import', { state: 'visible' });
  await p.setInputFiles('#bk-file', webFile);
  await p.waitForFunction(() => /Einträge gefunden/.test(document.querySelector('#bk-msg').textContent), null, { timeout: 5000 });
  await p.click('#bk-import');
  await p.waitForFunction(() => /eingespielt/.test(document.querySelector('#bk-msg').textContent), null, { timeout: 15000 });
  const imp = await p.evaluate(() => window.__mock.store);
  ok(Object.keys(wf.docs).every(k => JSON.stringify(sortDeep(imp[k])) === JSON.stringify(sortDeep(wf.docs[k]))), 'alle ' + Object.keys(wf.docs).length + ' Dokumente im Artifact angekommen');
  ok(await p.evaluate(() => window.__tlProgram.active()) === 'fullbody', 'Artifact wählt das Programm aus der Datei');
  await p.__ctx.close();

  console.log('\n[10] Datenschicht: update legt an, __delete__, gleichzeitige Schreibvorgänge, Wiederholung');
  p = await newArtifactPage(browser, art.url, {});
  const r = await p.evaluate(async () => {
    const raw = await window.claude.use('db'), w = window.__wrapDb(raw), out = {};
    await w.doc('plan/skip').update({ d1: { e1: 1, e2: 1 } });
    out.created = JSON.stringify(window.__mock.store['plan/skip']);
    await w.doc('plan/skip').update({ d1: { e1: { __delete__: true } }, d2: { e9: 1 } });
    out.deleted = JSON.stringify(window.__mock.store['plan/skip']);
    await Promise.all([1, 2, 3, 4, 5, 6].map(i => w.doc('plan/state').update({ ['k' + i]: i })));
    out.parallel = Object.keys(window.__mock.store['plan/state']).sort().join();
    out.viol = window.__mock.violations.length;
    window.__mock.failNext = 2;
    await w.doc('plan/state').update({ week: 3 });
    out.retry = window.__mock.store['plan/state'].week;
    out.sentinelFirst = (await w.doc('plan/neu').update({ a: { b: { __delete__: true } }, c: 1 }), JSON.stringify(window.__mock.store['plan/neu']));
    return out;
  });
  ok(r.created === '{"d1":{"e1":1,"e2":1}}', 'update auf fehlendem Dokument legt es an: ' + r.created);
  ok(r.deleted === '{"d1":{"e2":1},"d2":{"e9":1}}', '__delete__ entfernt nur das Feld: ' + r.deleted);
  ok(r.parallel === 'k1,k2,k3,k4,k5,k6' && r.viol === 0, 'sechs gleichzeitige Updates ohne Überschneidung und ohne Verlust');
  ok(r.retry === 3, 'kurzer Fehler (unavailable) wird wiederholt');
  ok(r.sentinelFirst === '{"a":{},"c":1}', '__delete__ auf neuem Dokument: ' + r.sentinelFirst);

  console.log('\n[11] Programmwechsel: nur der fertige Stand erscheint');
  await p.evaluate(async () => { await window.__localdb.replaceCollection('program', window.__presets.build('ppl').docs); });
  await p.waitForFunction(() => window.__tlProgram.active() === 'ppl', null, { timeout: 4000 });
  await p.evaluate(() => { window.__mock.snapshotsProgram.length = 0; });
  await p.evaluate(async () => { await window.__localdb.replaceCollection('program', window.__presets.build('upperlower').docs); });
  await p.waitForFunction(() => window.__tlProgram.active() === 'upperlower', null, { timeout: 4000 });
  ok(await p.evaluate(() => Object.keys(window.__mock.store).filter(k => k.startsWith('program/')).sort().join()) === 'program/meta,program/w01', 'nach dem Wechsel nur meta und w01');
  const mDays = await p.evaluate(() => window.__mock.store['program/meta'].days.map(d => d.name).join());
  ok(mDays === 'Upper A,Lower A,Upper B,Lower B', 'Tage: ' + mDays);
  await p.evaluate(async () => { await window.__localdb.replaceCollection('program', {}); });
  await p.waitForFunction(() => window.__tlProgram.active() === null, null, { timeout: 4000 });
  ok(await p.evaluate(() => Object.keys(window.__mock.store).filter(k => k.startsWith('program/')).length) === 0, 'Programm entfernen löscht alle program/-Dokumente');
  ok(p.__errors.length === 0, 'keine Konsolenfehler ' + p.__errors.join(' // '));
  await p.__ctx.close();

  console.log('\n[12] Ganzkörper A/B: 6 feste Übungen, Isolation abgewählt, 2 Sätze, alte Werte');
  p = await newArtifactPage(browser, art.url, seed);
  await p.click('#progbox .preset:has-text("Ganzkörper A/B")');
  await p.waitForFunction(() => window.__tlProgram.active() === 'gk2', null, { timeout: 5000 });
  if (await p.isVisible('#picker button:has-text("Ganzkörper")')) await p.click('#picker button:has-text("Ganzkörper")');
  await p.waitForSelector('#daypick button', { timeout: 5000 });
  const gkDays = await p.$$eval('#daypick button', els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim()));
  ok(gkDays.length === 2 && /Training A/.test(gkDays[0]) && /Training B/.test(gkDays[1]), 'Training A und B: ' + gkDays.map(x => x.slice(0, 10)).join(' | '));
  await p.click('#daypick button:has-text("Training A")');
  await p.waitForSelector('#custom .xrow');
  const rowsT1 = await p.$$eval('#custom .xrow', els => els.map(e => e.getAttribute('data-s') + ':' + e.querySelector('b').textContent));
  const fixedT1 = rowsT1.filter(r => r.startsWith('y:')).map(r => r.slice(2));
  ok(fixedT1.join('|') === 'Beinpresse|Brustpresse|Latzug|Schulterpresse|Breites Rudern|Hyperextensions', 'Tag 1 fest: ' + fixedT1.join(', '));
  ok(rowsT1.filter(r => r.startsWith('u:')).length === 9, 'Tag 1: 9 Isolationsübungen abgewählt');
  ok(await p.isVisible('#custom .xhead'), 'Überschrift für Isolation sichtbar');
  ok((await p.textContent('#custom .xrow:has-text("Beinpresse") small')).indexOf('2 × 8-12') === 0, 'Liste zeigt 2 × 8-12');
  ok(/^6 Übungen im Plan/.test(await p.textContent('#custom .xcount')), 'Zähler: ' + await p.textContent('#custom .xcount'));
  if (process.env.SHOTS) { await p.evaluate(() => document.querySelector('#custom').scrollIntoView()); await p.screenshot({ path: process.env.SHOTS + '/gk-auswahl.png', fullPage: false }); }
  await p.click('#custom .xrow:has-text("Bizeps Curls") .xb >> nth=0');
  await p.waitForFunction(() => window.__mock.store['plan/skip'] && window.__mock.store['plan/skip']['gk-1'] && window.__mock.store['plan/skip']['gk-1']['bizeps-curls'] === 0, null, { timeout: 3000 });
  ok(true, 'Bizeps Curls per Häkchen dazugenommen (gespeichert als 0)');
  ok(/^7 Übungen im Plan/.test(await p.textContent('#custom .xcount')), 'Zähler jetzt 7');
  await p.click('#custom .xrow:has-text("Latzug") .xb >> nth=1');
  await p.waitForTimeout(300);
  ok(await p.evaluate(() => window.__mock.store['plan/skip']['gk-1']['latzug']) === 1, 'feste Übung lässt sich weiterhin auslassen');
  await p.click('#custom .xrow:has-text("Latzug") .xb >> nth=0');
  await p.waitForTimeout(300);
  await p.click('#new');
  await p.waitForSelector('#cards input', { timeout: 5000 });
  const sid = await p.evaluate(() => Object.keys(window.__mock.store).filter(k => k.startsWith('sessions/') && window.__mock.store[k].prog && window.__mock.store[k].prog.d === 'gk-1' && window.__mock.store[k].status !== 'done')[0]);
  const ses = await p.evaluate(id => window.__mock.store[id], sid);
  ok(ses && ses.slots.length === 7 && ses.slots.every(x => x.ws === 2), 'Einheit mit 7 Übungen, alle mit 2 Arbeitssätzen');
  const setLabels = await p.$$eval('#cards [id^="last-brustpresse-"]', els => els.map(e => e.id.replace('last-brustpresse-', '')));
  ok(setLabels.join() === 'w1,s1,s2', 'Brustpresse: Aufwärmen + 2 Sätze (' + setLabels.join() + ')');
  // Zusatzsatz
  const bpCard = '#cards section:has(#h-brustpresse)';
  await p.click(bpCard + ' .xadd');
  await p.waitForFunction(id => { const s = window.__mock.store[id]; return s.slots.find(x => x.k === 'brustpresse').x === 1; }, sid, { timeout: 3000 });
  await p.waitForSelector('#last-brustpresse-s3', { state: 'attached' });
  let lbl = await p.$$eval('#cards [id^="last-brustpresse-"]', els => els.map(e => e.id.replace('last-brustpresse-', '')));
  ok(lbl.join() === 'w1,s1,s2,s3', 'nach „Satz hinzufügen“: ' + lbl.join());
  ok(await p.isVisible(bpCard + ' .xdel'), 'leerer Zusatzsatz lässt sich entfernen');
  const in3 = await p.$(bpCard + ' input[data-set="s3"][data-f="kg"]');
  await in3.fill('20'); await p.keyboard.press('Tab');
  await p.waitForFunction(id => { const s = window.__mock.store[id]; return s.entries && s.entries.brustpresse && s.entries.brustpresse.s3 && s.entries.brustpresse.s3.kg === 20; }, sid, { timeout: 4000 });
  ok(true, 'Wert im Zusatzsatz gespeichert');
  await p.waitForTimeout(300);
  ok(!(await p.isVisible(bpCard + ' .xdel')), 'Zusatzsatz mit Wert lässt sich nicht entfernen');
  await p.click(bpCard + ' .xadd');
  await p.waitForSelector('#last-brustpresse-s4', { state: 'attached' });
  await p.click(bpCard + ' .xdel');
  await p.waitForFunction(id => window.__mock.store[id].slots.find(x => x.k === 'brustpresse').x === 1, sid, { timeout: 3000 });
  lbl = await p.$$eval('#cards [id^="last-brustpresse-"]', els => els.map(e => e.id.replace('last-brustpresse-', '')));
  ok(lbl.join() === 'w1,s1,s2,s3', 'leerer Satz 4 wieder entfernt, Satz 3 mit Wert bleibt');
  ok(await p.evaluate(() => window.__mock.violations.length) === 0, 'keine gleichzeitigen Schreibvorgänge');
  if (process.env.SHOTS) { await p.evaluate(() => document.querySelector('#h-brustpresse').scrollIntoView()); await p.screenshot({ path: process.env.SHOTS + '/zusatzsatz.png' }); }
  const lastBp = await p.textContent('#last-brustpresse-s1');
  ok(seed['sessions/a-01'] ? lastBp && lastBp !== '–' && lastBp.trim() !== '' : true, 'alte Werte der Brustpresse erscheinen: ' + lastBp);
  const orderB = await p.evaluate(() => window.__presets.build('gk2').docs['program/w01'].days['gk-2'].ex.filter(e => !e.iso).map(e => e.n).join('|'));
  ok(orderB === 'Schrägbankdrücken (Kurzhantel)|Enges Rudern|Pendulum Squats|Beinbeuger|Seitheben|Beinstrecker', 'Training B beginnt mit dem Oberkörper: ' + orderB);
  ok(p.__errors.length === 0, 'keine Konsolenfehler ' + p.__errors.join(' // '));
  await p.__ctx.close();

  if (process.env.XLSX && fs.existsSync(process.env.XLSX)) {
    console.log('\n[13] Excel einlesen im Artifact');
    p = await newArtifactPage(browser, art.url, seed);
    await p.setInputFiles('#prog-file', process.env.XLSX, { force: true }).catch(() => {});
    await p.waitForFunction(() => window.__tlProgram.active() !== null, null, { timeout: 15000 });
    const keys = await p.evaluate(() => Object.keys(window.__mock.store).filter(k => k.startsWith('program/')).sort());
    ok(keys.includes('program/meta') && keys.length >= 2, 'Excel eingelesen: ' + keys.length + ' program-Dokumente');
    const big = await p.evaluate(() => Math.max.apply(null, Object.keys(window.__mock.store).filter(k => k.startsWith('program/')).map(k => JSON.stringify(window.__mock.store[k]).length)));
    ok(big < 256 * 1024, 'größtes Dokument ' + Math.round(big / 1024) + ' KB (Grenze 256 KB)');
    ok(await p.evaluate(() => window.__tlProgram.active()) === '', 'Excel-Programm ohne Voreinstellung');
    await p.click('#tab-K'); await p.click('#bk-export');
    await p.waitForFunction(() => window.__mock.saved.length === 1);
    const ex = JSON.parse(await p.evaluate(() => window.__mock.saved[0].data));
    ok(!ex.program && !Object.keys(ex.docs).some(k => k.startsWith('program/')), 'Excel-Programm steht nicht in der Backup-Datei');
    ok(/Excel ist nicht in der Datei/.test(await p.textContent('#bk-msg')), 'Meldung weist darauf hin');
    ok(p.__errors.length === 0, 'keine Konsolenfehler ' + p.__errors.join(' // '));
    await p.__ctx.close();
  }

  await browser.close(); art.s.close(); web.s.close();
  console.log('\n' + (checks - fails) + ' von ' + checks + ' Prüfungen bestanden' + (fails ? ', ' + fails + ' FEHLER' : '.'));
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
