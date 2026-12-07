/* Sichern und Wiederherstellen: Export und Import aller Daten als JSON-Datei.
   Dieselbe Datei gilt für die Website und für die Artifact-Fassung. Zusätzlich vermerkt sie,
   welche Voreinstellung (z. B. PPL) aktiv ist. Beim Einspielen wird sie gewählt, wenn noch kein Programm da ist. */
(function () {
  'use strict';
  var COLS = { sessions: 1, weights: 1, girths: 1, body: 1, food: 1, meals: 1, plan: 1 };
  var SEG = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
  var MAX = 20 * 1024 * 1024;
  var $ = function (s) { return document.querySelector(s); };
  var db = window.__localdb, ART = !!window.__TL_ARTIFACT, pending = null, pendingPreset = '';
  if (!db || !$('#bk-export')) return;

  function lastBackup() { try { return localStorage.getItem('tl-lastbackup'); } catch (e) { return null; } }
  function setLast(d) { try { localStorage.setItem('tl-lastbackup', d); } catch (e) {} }
  function today() { var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; }; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }
  function fmt(d) { var p = d.split('-'); return p[2] + '.' + p[1] + '.' + p[0]; }
  function msg(t, bad) { var m = $('#bk-msg'); m.textContent = t || ''; m.style.color = bad ? 'var(--err)' : ''; }
  function presetName(id) {
    var l = window.__presets ? window.__presets.list : [];
    for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i].name;
    return '';
  }

  async function info() {
    var n = 0; try { n = await db.count(); } catch (e) {}
    var l = lastBackup(), t = n + (n === 1 ? ' Eintrag' : ' Einträge') + (ART ? ' in diesem Trainingslog. ' : ' auf diesem Gerät. ');
    if (l) {
      var days = Math.round((Date.parse(today()) - Date.parse(l)) / 86400000);
      t += 'Letztes Backup: ' + fmt(l) + (days > 14 ? ' (länger als 2 Wochen her, bitte neu sichern).' : '.');
    } else t += n ? 'Noch kein Backup gespeichert, bitte sichere deine Daten.' : 'Noch kein Backup gespeichert.';
    t += ART
      ? ' Die Datei kannst du auf der Website im Reiter Körper unter Sichern & Wiederherstellen einspielen.'
      : ' Das Backup ist eine Datei, die du dir selbst ablegst, zum Beispiel bei den Downloads.';
    $('#bk-info').textContent = t;
  }

  function reset() {
    pending = null; pendingPreset = ''; $('#bk-import').textContent = 'Backup einspielen'; $('#bk-cancel').hidden = true; $('#bk-file').value = '';
  }

  async function buildFile() {
    var docs = await db.exportAll();
    var out = { app: 'trainingslog', format: 1, exportedAt: new Date().toISOString(), docs: docs };
    var tl = window.__tlProgram, act = tl ? tl.active() : null;
    if (act) out.program = { preset: act };
    return { out: out, docs: docs, act: act, name: 'trainingslog-backup-' + today() + '.json' };
  }
  function note(act) {
    if (act) return ' Programm: ' + (presetName(act) || act) + '.';
    return act === '' ? ' Deine eingelesene Excel ist nicht in der Datei, lies sie bei Bedarf neu ein.' : '';
  }

  function showText(json, name) {
    var ta = $('#bk-text'); if (!ta) return;
    ta.value = json; ta.hidden = false;
    msg('Speichern als Datei geht hier nicht. Kopiere den Text (Knopf „Als Text kopieren“) und füge ihn in eine Textdatei namens ' + name + ' ein. Die kannst du auf der Website einspielen.', true);
  }

  $('#bk-export').addEventListener('click', async function () {
    var f = null, json = '';
    try {
      f = await buildFile(); json = JSON.stringify(f.out);
      if (ART) {
        var dl = null; try { dl = await window.claude.use('downloads'); } catch (e) { dl = null; }
        if (!dl) { showText(json, f.name); return; }
        try { await dl.save({ filename: f.name, data: json }); }
        catch (e) {
          if (e && e.code === 'declined') { msg('Abgebrochen. Es wurde nichts gespeichert.'); return; }
          showText(json, f.name); return;
        }
      } else {
        var blob = new Blob([json], { type: 'application/json' });
        var a = document.createElement('a'), u = URL.createObjectURL(blob);
        a.href = u; a.download = f.name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(u); }, 10000);
      }
      var ta = $('#bk-text'); if (ta) ta.hidden = true;
      setLast(today()); msg(Object.keys(f.docs).length + ' Einträge gespeichert in ' + f.name + '.' + note(f.act)); info();
    } catch (e) { msg('Backup fehlgeschlagen.', true); }
  });

  var copyBtn = $('#bk-copy');
  if (copyBtn && ART) {
    copyBtn.hidden = false;
    copyBtn.addEventListener('click', async function () {
      try {
        var f = await buildFile(), json = JSON.stringify(f.out), ok = false;
        try { await navigator.clipboard.writeText(json); ok = true; } catch (e) { ok = false; }
        var ta = $('#bk-text');
        if (ok) { if (ta) ta.hidden = true; setLast(today()); msg('Backup als Text kopiert (' + Object.keys(f.docs).length + ' Einträge).' + note(f.act)); info(); }
        else if (ta) { ta.value = json; ta.hidden = false; ta.focus(); ta.select(); msg('Kopieren ging nicht automatisch. Der Text steht unten, markiere ihn und kopiere ihn von Hand.', true); }
      } catch (e) { msg('Backup fehlgeschlagen.', true); }
    });
  }

  $('#bk-import').addEventListener('click', async function () {
    if (!pending) { msg(''); $('#bk-file').click(); return; }
    var docsIn = pending, preset = pendingPreset, extra = '';
    try {
      var tl = window.__tlProgram;
      if (preset && tl) {
        var act = tl.active();
        if (act === null) { var ok = await tl.apply(preset); extra = ok ? ' Programm „' + presetName(preset) + '“ gewählt.' : ' Das Programm „' + presetName(preset) + '“ konnte nicht gewählt werden, wähle es im Reiter Körper.'; }
        else if (act !== preset) extra = ' Das Backup nutzt das Programm „' + presetName(preset) + '“. Hier ist ein anderes aktiv, wechseln kannst du im Reiter Körper.';
      }
      msg('Spiele ein …');
      var n = await db.importDocs(docsIn, function (i, t) { if (t > 20 && i % 10 === 0) msg('Spiele ein … ' + i + ' von ' + t); });
      reset(); msg(n + ' Einträge eingespielt.' + extra); info();
    } catch (e) {
      reset();
      msg(ART && e && typeof e.done === 'number'
        ? 'Einspielen unterbrochen nach ' + e.done + ' von ' + e.total + ' Einträgen. Spiele dieselbe Datei einfach noch einmal ein.'
        : 'Einspielen fehlgeschlagen.' + (ART ? ' Spiele die Datei noch einmal ein.' : ' Es wurde nichts geändert.'), true);
    }
  });
  $('#bk-cancel').addEventListener('click', function () { reset(); msg('Abgebrochen. Es wurde nichts geändert.'); });

  $('#bk-file').addEventListener('change', async function (ev) {
    var f = ev.target.files && ev.target.files[0];
    if (!f) return;
    if (f.size > MAX) { reset(); msg('Datei ist zu groß.', true); return; }
    try {
      var data = JSON.parse(await f.text());
      if (!data || data.app !== 'trainingslog' || !data.docs || typeof data.docs !== 'object' || Array.isArray(data.docs)) throw new Error('format');
      var keys = Object.keys(data.docs), clean = {};
      keys.forEach(function (k) {
        var p = k.split('/'), v = data.docs[k];
        if (p.length !== 2 || !COLS[p[0]] || !SEG.test(p[1]) || !v || typeof v !== 'object' || Array.isArray(v)) throw new Error('eintrag');
        clean[k] = v;
      });
      if (!keys.length) throw new Error('leer');
      var pre = data.program && typeof data.program.preset === 'string' && presetName(data.program.preset) ? data.program.preset : '';
      var cur = await db.exportAll(), over = keys.filter(function (k) { return cur[k] !== undefined; }).length;
      pending = clean; pendingPreset = pre;
      $('#bk-import').textContent = 'Jetzt einspielen (' + keys.length + ')';
      $('#bk-cancel').hidden = false;
      msg(keys.length + ' Einträge gefunden, davon ' + over + ' vorhandene, die überschrieben werden. Andere Einträge bleiben erhalten.' +
        (pre ? ' Programm in der Datei: ' + presetName(pre) + '.' : '') + ' Tippe auf Jetzt einspielen, um zu bestätigen.');
    } catch (e) { reset(); msg('Das ist keine gültige Backup-Datei dieser App.', true); }
  });

  db.ready().then(info, function () {});
})();
