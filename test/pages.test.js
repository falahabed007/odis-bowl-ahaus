// GitHub Pages (.github/workflows/deploy.yml): veröffentlicht wird nur eine Erlaubt-Liste, nicht
// das ganze Repo (seit 07.12.2026, wie La Sonne). Prüft, dass alles, was die vier Seiten laden,
// auf der Liste steht, und Servercode, Daten, Rechtstext-Quellen und Skripte nicht.
const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('node:fs');
const path   = require('node:path');

const wurzel = path.join(__dirname, '..');
const yml = fs.readFileSync(path.join(wurzel, '.github', 'workflows', 'deploy.yml'), 'utf8');
const SEITEN = ['index.html', 'account.html', 'impressum.html', 'datenschutz.html'];
const lies = f => fs.readFileSync(path.join(wurzel, f), 'utf8');

function liste() {
  const dateien = /for f in ([\s\S]*?); do/.exec(yml);
  const ordner  = /for d in ([\s\S]*?); do/.exec(yml);
  assert.ok(dateien && ordner, 'Erlaubt-Liste im Workflow nicht gefunden');
  const teile = t => t.replace(/\\\n/g, ' ').split(/\s+/).filter(Boolean);
  return { dateien: teile(dateien[1]), ordner: teile(ordner[1]) };
}

// Lokale Pfade, die eine Seite lädt: src/href-Attribute, fetch('…') und 'img/…'-Pfade im Skript
function geladen(datei) {
  const html = lies(datei);
  const pfade = new Set();
  for (const m of html.matchAll(/\b(?:src|href)\s*=\s*["']([^"'#][^"']*)["']/g)) pfade.add(m[1]);
  for (const m of html.matchAll(/\bfetch\(\s*['"]([^'"]+)['"]/g)) pfade.add(m[1]);
  for (const m of html.matchAll(/['"]((?:img|fonts|vendor)\/[^'"]+)['"]/g)) pfade.add(m[1]);
  return [...pfade]
    .filter(p => !/^(https?:|mailto:|tel:|javascript:|data:|\/\/)/.test(p))
    .filter(p => !p.includes('${') && !p.includes("' +") && !p.endsWith('/'))
    .map(p => p.split(/[?#]/)[0]).filter(Boolean);
}

test('Workflow lädt nur _site hoch, nicht das ganze Repo', () => {
  assert.match(yml, /upload-pages-artifact@v3\s*\n\s*with:\s*\n\s*path: '_site'/);
  assert.doesNotMatch(yml, /path: '\.'/);
});

test('alles, was die vier Seiten laden, steht auf der Erlaubt-Liste und liegt im Repo', () => {
  const { dateien, ordner } = liste();
  for (const s of SEITEN) assert.ok(dateien.includes(s), s);
  for (const f of ['CNAME', 'config.js', 'manifest.webmanifest', 'robots.txt', 'sitemap.xml', 'liefergebiet.json']) assert.ok(dateien.includes(f), f);
  for (const s of SEITEN) {
    for (const p of geladen(s)) {
      const drin = dateien.includes(p) || ordner.some(o => p.startsWith(o + '/'));
      assert.ok(drin, `${s} lädt ${p}, der Workflow veröffentlicht es nicht`);
      assert.ok(fs.existsSync(path.join(wurzel, p)), `${p} fehlt im Repo`);
    }
  }
  // Symbole aus dem Manifest
  for (const i of JSON.parse(lies('manifest.webmanifest')).icons) assert.ok(ordner.some(o => i.src.startsWith(o + '/')), i.src);
  // Logo der Seiten nach dem Klick auf einen Mail-Link kommt von der Bestellseite (werbung-server.js)
  const seo = require('../stammdaten.json').seo;
  assert.ok(ordner.some(o => seo.logo.startsWith(o + '/')), seo.logo);
  for (const f of dateien) assert.ok(fs.existsSync(path.join(wurzel, f)), `${f} fehlt im Repo`);
  for (const o of ordner) assert.ok(fs.statSync(path.join(wurzel, o)).isDirectory(), `${o} ist kein Ordner`);
});

test('JS im Hauptordner: veröffentlicht genau dann, wenn eine Seite es einbindet', () => {
  const { dateien } = liste();
  const eingebunden = new Set(SEITEN.flatMap(geladen).filter(p => p.endsWith('.js')));
  for (const f of fs.readdirSync(wurzel).filter(f => f.endsWith('.js'))) {
    assert.equal(dateien.includes(f), eingebunden.has(f), `${f}: ${eingebunden.has(f) ? 'wird eingebunden, fehlt auf der Liste' : 'wird nicht eingebunden, darf nicht auf die Liste'}`);
  }
});

test('Servercode, Daten, Rechtstext-Quellen, Skripte und Tests sind nicht öffentlich', () => {
  const { dateien, ordner } = liste();
  const alles = [...dateien, ...ordner];
  const verboten = ['server.js', 'package.json', 'package-lock.json', 'stammdaten.json', 'HERKUNFT.txt', 'env-example.txt',
    'bestellung.js', 'kasse.js', 'kundenkonto.js', 'auto-annahme.js', 'oeffnungszeiten.js', 'vorbestellung.js',
    'printnode-helper.js', 'stripe-direkt.js', 'paypal-direkt.js', 'umsatzsteuer.js', 'berichte-pdf.js', 'lieferung.js',
    'zaehlung-server.js', 'ablauf-server.js', 'seo-einsetzen.js', 'app-symbole.py', 'werbung-server.js', 'werkzeug-server.js', 'bestellmails.js', 'tagesreset.js',
    'Menue', 'recht', 'test', 'liefergebiet', 'node_modules', '.github', '.git', '.env', '.'];
  for (const v of verboten) assert.ok(!alles.includes(v), `${v} darf nicht auf die Liste`);
  // In den veröffentlichten Ordnern bleiben nur Bilder, Stile und Schriften (QUELLEN.md, sorten.py fliegen raus)
  assert.match(yml, /find _site\/img _site\/fonts _site\/vendor -type f ! \\\( -name '\*\.png'[\s\S]*-name '\*\.woff2' \\\) -print -delete/);
  const erlaubt = /\.(png|jpe?g|webp|svg|css|woff2)$/i;
  const raus = ordner.flatMap(o => fs.readdirSync(path.join(wurzel, o), { recursive: true }).filter(f => !erlaubt.test(f) && fs.statSync(path.join(wurzel, o, f)).isFile()));
  for (const f of raus) assert.match(f, /\.(md|py)$/, `${f}: unbekannter Dateityp in einem veröffentlichten Ordner`);
});
