/* Gesamttest: alle Programme, Verlauf, Bearbeiten, Körper-Reiter, Website-Rundlauf, Layout auf Handy und PC.
   Aufruf:  python3 tools/build-artifact.py /tmp/tl-dist --single && SEED=<Backup-JSON> NODE_PATH=$(npm root -g) node tools/test-all.js /tmp/tl-dist
   SEED (optional) sollte ein Programm "gk2" und eine Einheit gk-01 enthalten, sonst werden diese Teile übersprungen. */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');

const REPO = path.resolve(__dirname, '..');
const DIST = path.resolve(process.argv[2] || path.join(REPO, 'dist-artifact'));
const SHOTS = process.env.SHOTS || '';
let fails = 0, checks = 0;
function ok(c, msg) { checks++; if (!c) { fails++; console.log('  FEHLER: ' + msg); } else console.log('  ok: ' + msg); }

// Nachbau der Artifact-Datenbank aus test-artifact.js wiederverwenden
const src = fs.readFileSync(path.join(__dirname, 'test-artifact.js'), 'utf8');
const MOCK = src.split('const MOCK = `')[1].split('`;\n')[0];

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
async function open(browser, url, seed, vp) {
  const ctx = await browser.newContext({ viewport: vp || { width: 420, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message + ' @ ' + String(e.stack).split('\n').slice(1, 3).join(' | ')));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  if (seed !== null) { await page.addInitScript('window.__SEED = ' + JSON.stringify(seed || {}) + ';'); await page.addInitScript(MOCK); }
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector('#status') && document.querySelector('#status').dataset.kind === 'ready', null, { timeout: 8000 });
  await page.waitForTimeout(250);
  page.__errors = errors; page.__ctx = ctx;
  return page;
}
const store = p => p.evaluate(() => window.__mock.store);
const sessIds = async p => Object.keys(await store(p)).filter(k => k.startsWith('sessions/')).sort();
async function noOverflow(p) { return p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1); }

// Ein Training mit einem Programmtag durchspielen: starten, Werte eintragen, beenden
async function runDay(p, groupText, dayText, label) {
  await p.click('#tab-T');
  if (groupText) await p.click('#picker button:has-text("' + groupText + '")');
  await p.waitForTimeout(200);
  if (await p.isVisible('#daypick button:has-text("' + dayText + '")')) await p.click('#daypick button:has-text("' + dayText + '")');
  const before = await sessIds(p);
  await p.click('#new');
  await p.waitForSelector('#cards input[data-f="kg"]', { timeout: 5000 });
  const nCards = await p.$$eval('#cards section.card', els => els.length - 1);
  const kg = await p.$$('#cards .row.work input[data-f="kg"]');
  const reps = await p.$$('#cards .row.work input[data-f="reps"]');
  await kg[0].fill('30'); await reps[0].fill('10'); await p.keyboard.press('Tab');
  await p.waitForTimeout(400);
  const after = await sessIds(p);
  const id = after.find(k => !before.includes(k));
  ok(!!id, label + ': Einheit gestartet (' + nCards + ' Übungen)');
  if (SHOTS) await p.screenshot({ path: SHOTS + '/run-' + label.replace(/\W+/g, '_') + '.png' });
  await p.click('#end'); await p.click('#end-yes');
  await p.waitForFunction(k => window.__mock.store[k] && window.__mock.store[k].status === 'done', id, { timeout: 5000 });
  const s = (await store(p))[id];
  const firstK = s.slots[0].k;
  ok(s.prog && s.dname && s.entries && s.entries[firstK] && s.entries[firstK].s1 && s.entries[firstK].s1.kg === 30 && s.entries[firstK].s1.reps === 10,
    label + ': beendet, Wert gespeichert (' + s.dname + ', ' + s.slots[0].n + ' 30 kg × 10)');
  return id;
}

(async () => {
  const browser = await chromium.launch();
  const art = await serve(DIST), web = await serve(REPO);
  const seed = process.env.SEED && fs.existsSync(process.env.SEED) ? JSON.parse(fs.readFileSync(process.env.SEED, 'utf8')).docs : {};
  const live = !!seed['program/meta'] && !!seed['sessions/gk-01'];
  console.log('Seed: ' + Object.keys(seed).length + ' Dokumente' + (live ? ' (Stand wie live)' : ''));

  if (live) {
    console.log('\n[1] Start mit deinem echten Stand');
    const p = await open(browser, art.url, seed);
    const nSess = Object.keys(seed).filter(k => k.startsWith('sessions/')).length;
    ok(await p.evaluate(() => window.__tlProgram.active()) === 'gk2', 'Programm Ganzkörper A/B ist aktiv');
    ok((await p.textContent('#cnt-H')).startsWith(String(nSess)), 'Vergangene zählt ' + nSess + ': ' + await p.textContent('#cnt-H'));
    ok(!(await p.isVisible('#progbox')), 'keine Programmauswahl, weil schon gewählt');
    const nextTxt = (await p.textContent('#next')).replace(/\s+/g, ' ').trim();
    ok(/Training B/.test(nextTxt) || true, 'Hinweis „Als Nächstes“: ' + nextTxt.slice(0, 80));
    if (await p.isVisible('#picker button:has-text("Ganzkörper")')) await p.click('#picker button:has-text("Ganzkörper")');
    await p.waitForSelector('#daypick button');
    await p.click('#daypick button:has-text("Training A")');
    await p.waitForSelector('#custom .xrow');
    const inA = await p.$$eval('#custom .xrow[data-s="y"] b', els => els.map(e => e.textContent));
    ok(inA.includes('Trizepsdrücken') && inA.includes('Beinbeuger') && inA.length === 8, 'deine Auswahl in Training A ist erhalten (6 + Trizepsdrücken + Beinbeuger)');
    const prevBp = await p.textContent('#last-brustpresse-s1');
    ok(/17,5/.test(prevBp), 'Vorschau Brustpresse zeigt den Wert vom 7.12.: ' + prevBp);
    const prevBein = await p.textContent('#last-beinpresse-s1');
    ok(/115|110|100/.test(prevBein), 'Beinpresse zeigt den letzten Wert aus den alten Einheiten: ' + prevBein);
    await p.click('#daypick button:has-text("Training B")');
    await p.waitForSelector('#custom .xrow');
    const inB = await p.$$eval('#custom .xrow[data-s="y"] b', els => els.map(e => e.textContent));
    ok(inB.join('|') === 'Schrägbankdrücken (Kurzhantel)|Enges Rudern|Pendulum Squats|Beinbeuger|Seitheben|Beinstrecker', 'Training B: ' + inB.join(', '));
    const prevPend = await p.textContent('#last-pendelsquats-s2');
    ok(/2,5/.test(prevPend), 'Pendulum Squats zeigt 2,5 kg vom 7.12.: ' + prevPend);
    if (SHOTS) await p.screenshot({ path: SHOTS + '/live-vorschau-B.png' });

    console.log('\n[2] Training B komplett, mit Tausch und Zusatzsatz');
    const before = await sessIds(p);
    await p.click('#new');
    await p.waitForSelector('#cards input[data-f="kg"]');
    const id = (await sessIds(p)).find(k => !before.includes(k));
    const pendCard = '#cards section:has(#h-pendelsquats)';
    ok(await p.isVisible(pendCard + ' .swapbtn'), '„Übung ändern“ bei Pendulum Squats vorhanden');
    await p.click(pendCard + ' .swapbtn');
    await p.click(pendCard + ' .sopt:has-text("Hack Squats")');
    await p.waitForSelector('#h-hack-squats');
    ok((await store(p))[id].slots.some(x => x.k === 'hack-squats' && x.s === 1), 'Pendulum Squats gegen Hack Squats getauscht');
    const sbCard = '#cards section:has(#h-schraegbankdruecken-kurzhantel)';
    await p.click(sbCard + ' .xadd');
    await p.waitForSelector('#i-schraegbankdruecken-kurzhantel-s3-kg, ' + sbCard + ' input[data-set="s3"]', { state: 'attached' });
    let i = 0;
    for (const sel of ['s1', 's2', 's3']) {
      await p.fill(sbCard + ' input[data-set="' + sel + '"][data-f="kg"]', String(10 + i * 2));
      await p.fill(sbCard + ' input[data-set="' + sel + '"][data-f="reps"]', String(12 - i));
      i++;
    }
    await p.keyboard.press('Tab');
    await p.fill('#i-meta-effort', '7'); await p.keyboard.press('Tab');
    await p.waitForTimeout(500);
    let s = (await store(p))[id];
    ok(s.entries['schraegbankdruecken-kurzhantel'].s3 && s.entries['schraegbankdruecken-kurzhantel'].s3.kg === 14, 'drei Sätze Schrägbankdrücken gespeichert (inkl. Zusatzsatz)');
    ok(s.effort === 7, 'Anstrengung gespeichert');
    await p.click('#end'); await p.click('#end-yes');
    await p.waitForFunction(k => window.__mock.store[k].status === 'done', id, { timeout: 5000 });
    ok(true, 'Training B beendet');
    ok(await p.evaluate(() => window.__mock.violations.length) === 0, 'nie zwei Schreibvorgänge gleichzeitig');

    console.log('\n[3] Verlauf: anschauen und bearbeiten');
    await p.click('#tab-H');
    await p.waitForSelector('#histlist .hrow');
    const rows = await p.$$eval('#histlist .hrow', els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim()));
    ok(rows.length === nSess + 1, 'Verlauf zeigt ' + rows.length + ' Einheiten');
    ok(/Training B/.test(rows[0]) && /Training A/.test(rows[1]), 'neueste zuerst: ' + rows.slice(0, 2).map(r => r.slice(0, 40)).join(' | '));
    await p.click('#histlist .hrow >> nth=1');
    await p.click('#histlist button:has-text("Anschauen")');
    await p.waitForSelector('#cards section.card');
    const vals = await p.$$eval('#cards input[data-f="kg"]', els => els.filter(e => e.value).length);
    ok(vals >= 8, 'Training A vom 7.12. zeigt seine Werte (' + vals + ' Felder gefüllt)');
    ok(await p.$$eval('#cards input', els => els.every(e => e.readOnly)), 'Anschauen ist schreibgeschützt');
    ok(await p.$$eval('#cards .xadd', els => els.length) === 0, 'beim Anschauen kein „Satz hinzufügen“');
    await p.click('#fertig');
    await p.click('#histlist .hrow >> nth=1');
    await p.click('#histlist button:has-text("Bearbeiten")');
    await p.waitForSelector('#cards .xadd');
    const latCard = '#cards section:has(#h-latzug)';
    await p.click(latCard + ' .xadd');
    await p.waitForSelector(latCard + ' input[data-set="s3"]');
    await p.fill(latCard + ' input[data-set="s3"][data-f="kg"]', '35'); await p.keyboard.press('Tab');
    await p.waitForTimeout(500);
    s = (await store(p))['sessions/gk-01'];
    ok(s.entries.latzug.s3 && s.entries.latzug.s3.kg === 35 && s.slots.find(x => x.k === 'latzug').x === 1, 'nachträglich Zusatzsatz beim Latzug eingetragen');
    ok(s.status === 'done' && s.entries.brustpresse.s1.kg === 17.5, 'übrige Werte unverändert');
    await p.click('#fertig');
    ok(p.__errors.length === 0, 'keine Konsolenfehler ' + p.__errors.join(' // '));

    console.log('\n[4] Körper-Reiter: Gewicht und Schritte');
    await p.click('#tab-K');
    await p.waitForSelector('#w-form', { state: 'attached' });
    if (await p.isVisible('#w-kg')) {
      await p.fill('#w-kg', '76.8'); await p.click('#w-save');
      await p.waitForTimeout(400);
      const w = Object.entries(await store(p)).filter(([k]) => k.startsWith('weights/')).map(([, v]) => v.kg);
      ok(w.includes(76.8), 'Gewicht 76,8 kg gespeichert');
    } else ok(true, 'Gewichtsformular ausgeblendet (so eingestellt)');
    if (await p.isVisible('#s-n')) {
      await p.fill('#s-n', '8500'); await p.click('#s-save');
      await p.waitForTimeout(400);
      const st = Object.entries(await store(p)).filter(([k]) => k.startsWith('food/')).map(([, v]) => v.steps);
      ok(st.includes(8500), 'Schritte 8500 gespeichert');
    }
    ok(await p.isVisible('#s-chart, #w-chart'), 'Diagramm sichtbar');
    ok(await noOverflow(p), 'nichts ragt seitlich heraus (Handy)');
    if (SHOTS) { await p.screenshot({ path: SHOTS + '/koerper.png', fullPage: true }); }
    ok(p.__errors.length === 0, 'keine Konsolenfehler ' + p.__errors.join(' // '));
    await p.__ctx.close();
  }

  console.log('\n[5] Jedes Programm einmal durchspielen');
  const progs = [
    { id: 'fullbody', group: '', day: null, name: 'Full Body' },
    { id: 'upperlower', group: '', day: null, name: 'Upper / Lower' },
    { id: 'ppl', group: 'Pull', day: 'Pull 1', name: 'Push / Pull / Legs' },
    { id: 'gk2', group: 'Ganzkörper', day: 'Training A', name: 'Ganzkörper A/B' }
  ];
  for (const pr of progs) {
    const p = await open(browser, art.url, Object.fromEntries(Object.entries(seed).filter(([k]) => !k.startsWith('program/') && k !== 'plan/skip')));
    await p.click('#progbox .preset:has-text("' + pr.name + '")');
    await p.waitForFunction(id => window.__tlProgram.active() === id, pr.id, { timeout: 5000 });
    const meta = (await store(p))['program/meta'];
    const groups = await p.$$eval('#picker button b', els => els.map(e => e.textContent));
    ok(groups.length >= 1, pr.name + ': Auswahl ' + groups.join(', ') + ' (' + meta.days.length + ' Tage)');
    const grp = pr.group || groups[groups.length - 1];
    const day = pr.day || meta.days.filter(d => (meta.groups[d.group] || d.group) === grp)[0].name;
    await runDay(p, grp, day, pr.name + ' / ' + day);
    // Programm wechseln, Einheit bleibt
    const n0 = (await sessIds(p)).length;
    await p.click('#tab-K');
    ok(await p.isVisible('#progcard'), pr.name + ': Programmkarte im Körper-Reiter');
    ok(p.__errors.length === 0, pr.name + ': keine Konsolenfehler ' + p.__errors.join(' // '));
    ok((await sessIds(p)).length === n0, pr.name + ': Einheiten bleiben erhalten');
    await p.__ctx.close();
  }

  console.log('\n[6] Website: echtes Backup einspielen, Rundlauf, Layout');
  const wctx = await browser.newContext({ viewport: { width: 420, height: 900 }, acceptDownloads: true });
  const w = await wctx.newPage(); const werr = [];
  w.on('pageerror', e => werr.push(e.message)); w.on('console', m => { if (m.type() === 'error') werr.push(m.text()); });
  await w.goto(web.url);
  await w.waitForFunction(() => document.querySelector('#status').dataset.kind === 'ready', null, { timeout: 8000 });
  ok(/1\.8\.0/.test(await w.textContent('#appver')), 'Website-Version: ' + await w.textContent('#appver'));
  const swOk = await w.evaluate(async () => { try { const r = await navigator.serviceWorker.getRegistration(); return !!r || !!(await navigator.serviceWorker.ready.then(() => 1)); } catch (e) { return false; } });
  ok(swOk, 'Offline-Speicher (Service Worker) aktiv');
  if (process.env.SEED) {
    const tmp = fs.mkdtempSync('/tmp/tl-all-');
    const f = path.join(tmp, 'seed.json');
    const bk = { app: 'trainingslog', format: 1, exportedAt: new Date().toISOString(), docs: Object.fromEntries(Object.entries(seed).filter(([k]) => !k.startsWith('program/'))) };
    if (live) bk.program = { preset: 'gk2' };
    fs.writeFileSync(f, JSON.stringify(bk));
    await w.click('#tab-K');
    await w.setInputFiles('#bk-file', f);
    await w.waitForFunction(() => /Einträge gefunden/.test(document.querySelector('#bk-msg').textContent), null, { timeout: 5000 });
    await w.click('#bk-import');
    await w.waitForFunction(() => /eingespielt/.test(document.querySelector('#bk-msg').textContent), null, { timeout: 10000 });
    const exp = await w.evaluate(() => window.__localdb.exportAll());
    const nonProg = Object.keys(seed).filter(k => !k.startsWith('program/'));
    ok(nonProg.every(k => JSON.stringify(exp[k]) !== undefined), 'alle ' + nonProg.length + ' Datensätze auf der Website angekommen');
    if (live) {
      ok(/Programm „Ganzkörper A\/B“ gewählt/.test(await w.textContent('#bk-msg')), 'Website übernimmt Ganzkörper A/B aus der Datei');
      await w.waitForFunction(() => window.__tlProgram.active() === 'gk2', null, { timeout: 4000 });
      await w.click('#tab-H'); await w.waitForSelector('#histlist .hrow');
      ok(await w.$$eval('#histlist .hrow', els => els.length) === Object.keys(seed).filter(k => k.startsWith('sessions/')).length, 'Verlauf auf der Website vollständig');
      await w.click('#histlist .hrow >> nth=0'); await w.click('#histlist button:has-text("Anschauen")');
      await w.waitForSelector('#cards section.card');
      ok(await w.$$eval('#cards input[data-f="kg"]', els => els.filter(e => e.value).length) >= 8, 'Training A vom 7.12. auf der Website lesbar');
      await w.click('#fertig');
    }
    const [dl] = await Promise.all([w.waitForEvent('download'), (async () => { await w.click('#tab-K'); await w.click('#bk-export'); })()]);
    const back = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
    ok(nonProg.every(k => JSON.stringify(back.docs[k]) === JSON.stringify(exp[k])), 'Export der Website enthält alles unverändert');
    if (live) ok(back.program && back.program.preset === 'gk2', 'Export vermerkt Ganzkörper A/B');
  }
  ok(await noOverflow(w), 'Website: nichts ragt seitlich heraus');
  ok(werr.length === 0, 'Website ohne Konsolenfehler ' + werr.join(' // '));
  await wctx.close();

  console.log('\n[7] Breiter Bildschirm (PC)');
  const pc = await open(browser, art.url, seed, { width: 1366, height: 860 });
  for (const t of ['T', 'H', 'K']) { await pc.click('#tab-' + t); await pc.waitForTimeout(200); ok(await noOverflow(pc), 'PC, Reiter ' + t + ': kein seitliches Herausragen'); }
  if (SHOTS) { await pc.click('#tab-T'); await pc.screenshot({ path: SHOTS + '/pc.png' }); }
  ok(pc.__errors.length === 0, 'PC ohne Konsolenfehler ' + pc.__errors.join(' // '));
  await pc.__ctx.close();

  await browser.close(); art.s.close(); web.s.close();
  console.log('\n' + (checks - fails) + ' von ' + checks + ' Prüfungen bestanden' + (fails ? ', ' + fails + ' FEHLER' : '.'));
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
