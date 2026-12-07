/* Datenschicht für die Artifact-Fassung: Die App spricht dieselbe Schnittstelle wie auf der Website
   (collection/doc, onSnapshot, set/update/delete). Hier liegt darunter die Artifact-Datenbank.
   Der Unterschied zur Website steckt in dieser Datei:
   - update legt das Dokument an, wenn es noch fehlt (die Artifact-Datenbank lehnt das ab)
   - { __delete__: true } entfernt ein Feld (die Artifact-Datenbank kennt das nicht)
   - pro Dokument immer nur ein Schreibvorgang gleichzeitig, kurze Wiederholung bei Last
   - Sammlungen am Stück ersetzen und Backup-Hilfen ohne Stapelschreiben, Dokument für Dokument */
(function () {
  'use strict';
  window.__TL_ARTIFACT = true;
  var SEG = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
  var BAD = { '__proto__': 1, 'constructor': 1, 'prototype': 1 };
  var COLS = ['sessions', 'weights', 'girths', 'body', 'food', 'meals', 'plan'];   // alles außer dem Programm
  var raw = null, busyCount = 0, gated = [];
  var chains = Object.create(null);

  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function splitPath(p) {
    var parts = String(p).split('/');
    if (parts.length !== 2 || !SEG.test(parts[0]) || !SEG.test(parts[1])) throw new Error('Ungültiger Pfad');
    return parts;
  }
  function isDel(o) { return !!o && typeof o === 'object' && !Array.isArray(o) && o.__delete__ === true && Object.keys(o).length === 1; }
  function hasDel(o) {
    if (!o || typeof o !== 'object') return false;
    if (isDel(o)) return true;
    if (Array.isArray(o)) return false;
    return Object.keys(o).some(function (k) { return hasDel(o[k]); });
  }
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  // Wie update der Artifact-Datenbank: verschachtelte Objekte verbinden, alles andere ersetzen. Dazu __delete__.
  function deepMerge(base, over) {
    var out = Object.assign({}, base);
    Object.keys(over).forEach(function (k) {
      if (BAD[k]) return;
      var o = over[k];
      if (isDel(o)) { delete out[k]; return; }
      if (isObj(o) && isObj(out[k])) out[k] = deepMerge(out[k], o);
      else out[k] = isObj(o) ? deepMerge({}, o) : clone(o);
    });
    return out;
  }
  function check(data) {
    if (!isObj(data)) throw new Error('Dokument muss ein Objekt sein');
    if (JSON.stringify(data).length > 240000) throw Object.assign(new Error('Dokument zu groß'), { code: 'invalid_argument' });
  }
  function retry(fn) {
    var i = 0;
    return (function go() {
      return fn().catch(function (e) {
        var c = e && e.code;
        if (i < 3 && (c === 'unavailable' || c === 'resource_exhausted')) { i++; return sleep(350 * i + Math.random() * 250).then(go); }
        throw e;
      });
    })();
  }
  function serial(path, fn) {   // ein Schreibvorgang nach dem anderen je Dokument
    var prev = chains[path] || Promise.resolve();
    var p = prev.then(fn, fn);
    chains[path] = p.catch(function () {});
    return p;
  }

  function wrapDoc(d, path) {
    var r = d.doc(path);
    return {
      onSnapshot: function (cb, err) { return r.onSnapshot(cb, err); },
      get: function () { return r.get(); },
      set: function (data) { check(data); return serial(path, function () { return retry(function () { return r.set(data); }); }); },
      update: function (patch) {
        check(patch);
        return serial(path, async function () {
          if (hasDel(patch)) {
            var snap = await retry(function () { return r.get(); });
            var next = snap.exists ? deepMerge(snap.data() || {}, patch) : deepMerge({}, patch);
            return retry(function () { return r.set(next); });
          }
          try { await retry(function () { return r.update(patch); }); }
          catch (e) {
            if (e && e.code === 'invalid_argument') await retry(function () { return r.set(patch); });   // Dokument gab es noch nicht
            else throw e;
          }
        });
      },
      delete: function () { return serial(path, function () { return retry(function () { return r.delete(); }); }); }
    };
  }

  function wrapDb(d) {
    return {
      collection: function (name) {
        if (!SEG.test(String(name))) throw new Error('Ungültiger Sammlungsname');
        var c = d.collection(name);
        return {
          get: function () { return c.get(); },
          onSnapshot: function (cb, err) {
            // Beim Programmwechsel (mehrere Schreibvorgänge) erst den fertigen Stand zeigen, nicht die Zwischenstände
            var held = null, dead = false, gate = name === 'program';
            var off = c.onSnapshot(function (snap) {
              if (dead) return;
              if (gate && busyCount > 0) { held = snap; return; }
              cb(snap);
            }, err);
            if (gate) gated.push({ flush: function () { if (held && !dead) { var s = held; held = null; cb(s); } } });
            return function () { dead = true; off(); };
          }
        };
      },
      doc: function (path) { splitPath(path); return wrapDoc(d, path); }
    };
  }
  function endBusy() {
    busyCount = Math.max(0, busyCount - 1);
    if (!busyCount) gated.forEach(function (g) { g.flush(); });
  }

  async function ready() {
    if (raw) return;
    var d = (window.claude && window.claude.use) ? await window.claude.use('db') : null;
    if (!d) throw new Error('Keine Datenbank');
    raw = d;
  }
  async function readCol(name) {
    var snap = await retry(function () { return raw.collection(name).get(); });
    var out = {};
    snap.docs.forEach(function (x) { out[x.id] = clone(x.data()); });
    return out;
  }

  window.__wrapDb = function (d) { raw = d; return wrapDb(d); };

  window.__localdb = {
    ready: ready,
    busy: function () { return busyCount > 0; },
    exportAll: async function () {
      await ready();
      var docs = {};
      for (var i = 0; i < COLS.length; i++) {
        var col = await readCol(COLS[i]);
        Object.keys(col).sort().forEach(function (id) { docs[COLS[i] + '/' + id] = col[id]; });
      }
      return docs;
    },
    // Überschreibt Dokumente mit gleicher ID, lässt andere unberührt. Dokument für Dokument.
    importDocs: async function (docs, onProgress) {
      await ready();
      var keys = Object.keys(docs);
      keys.forEach(function (k) { splitPath(k); check(docs[k]); });
      var w = wrapDb(raw);
      for (var i = 0; i < keys.length; i++) {
        try { await w.doc(keys[i]).set(clone(docs[keys[i]])); }
        catch (e) { throw Object.assign(e instanceof Error ? e : new Error(String(e && e.message)), { done: i, total: keys.length }); }
        if (onProgress) onProgress(i + 1, keys.length);
      }
      return keys.length;
    },
    count: async function () { var all = await this.exportAll(); return Object.keys(all).length; },
    // Ersetzt alle Dokumente einer Sammlung: erst neue Wochen, dann Kopfdaten, zuletzt Überzähliges löschen.
    replaceCollection: async function (col, docs) {
      if (!SEG.test(String(col))) throw new Error('Ungültiger Sammlungsname');
      await ready();
      var keys = Object.keys(docs), keep = {};
      keys.forEach(function (k) {
        var p = splitPath(k);
        if (p[0] !== col) throw new Error('Ungültiger Pfad');
        check(docs[k]); keep[p[1]] = 1;
      });
      var w = wrapDb(raw), n = 0;
      busyCount++;
      try {
        var order = keys.filter(function (k) { return k !== col + '/meta'; });
        if (docs[col + '/meta']) order.push(col + '/meta');
        for (var i = 0; i < order.length; i++) { await w.doc(order[i]).set(clone(docs[order[i]])); n++; }
        var cur = await readCol(col);
        var stale = Object.keys(cur).filter(function (id) { return !keep[id]; });
        for (var j = 0; j < stale.length; j++) { await w.doc(col + '/' + stale[j]).delete(); n++; }
      } finally { endBusy(); }
      return n;
    },
    requestPersistence: async function () { return false; }
  };
})();
