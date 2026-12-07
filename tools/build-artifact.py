#!/usr/bin/env python3
"""Baut aus den Dateien der Website die Artifact-Fassung (Ordner dist-artifact).
Aufruf: python3 tools/build-artifact.py [Zielordner]
Unterschiede zur Website: Datenschicht artifactdb.js statt localdb.js, kein Service Worker, keine
Manifest-Datei, keine eigene Content-Security-Policy (die setzt der Artifact-Server)."""
import os, re, shutil, sys

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(root, 'dist-artifact')
if os.path.isdir(out):
    shutil.rmtree(out)
os.makedirs(os.path.join(out, 'fonts'))

def rd(n):
    return open(os.path.join(root, n), encoding='utf-8').read()

def sub(s, old, new, label):
    assert s.count(old) == 1, 'Ersetzung nicht eindeutig: ' + label
    return s.replace(old, new)

html = rd('index.html')
html = re.sub(r'<meta http-equiv="Content-Security-Policy"[^>]*>\n', '', html, count=1)
assert 'Content-Security-Policy' not in html
html = sub(html, '<link rel="manifest" href="manifest.webmanifest">\n', '', 'manifest')
html = sub(html, '<link rel="icon" href="icons/icon-192.png" type="image/png">\n', '', 'icon')
html = sub(html, '<script src="localdb.js"></script>', '<script src="artifactdb.js"></script>', 'localdb')
html = sub(html, '<script src="boot.js"></script>', '<script src="boot-artifact.js"></script>', 'boot')
html = sub(html, 'Alle Daten bleiben nur auf diesem Gerät.', 'Die Daten liegen in diesem Trainingslog und sind auf jedem Gerät dieselben.', 'footer')
open(os.path.join(out, 'index.html'), 'w', encoding='utf-8').write(html)

boot = """/* Artifact-Fassung: zeigt die Version an. Kein Service Worker, das übernimmt der Artifact-Server. */
(function () {
  'use strict';
  var v = document.getElementById('appver');
  if (v && self.APP_VERSION) v.textContent = 'Version ' + self.APP_VERSION + ' (Artifact).';
})();
"""
open(os.path.join(out, 'boot-artifact.js'), 'w', encoding='utf-8').write(boot)

for n in ['app.css', 'app.js', 'presets.js', 'xlsx.js', 'backup.js', 'artifactdb.js', 'version.js']:
    shutil.copy(os.path.join(root, n), os.path.join(out, n))
for n in os.listdir(os.path.join(root, 'fonts')):
    if n.endswith('.woff2'):
        shutil.copy(os.path.join(root, 'fonts', n), os.path.join(out, 'fonts', n))

total = 0
for d, _, fs in os.walk(out):
    for f in fs:
        total += os.path.getsize(os.path.join(d, f))
print('Artifact-Fassung in', out, '-', total // 1024, 'KB')
