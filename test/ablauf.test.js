// Absprung-Analyse Stufe 1 (ablauf-server.js): Zuordnung der Ablehnungen, Zähler in den
// Bestellwegen, Auswertung der Bestellungen und Feld `ablauf` in GET /api/intern/uebersicht.
// Läuft ohne Datenbank, ohne .env und ohne Netz (Express nur auf 127.0.0.1): npm test
const test    = require('node:test');
const assert  = require('node:assert/strict');
const fs      = require('node:fs');
const path    = require('node:path');
const express = require('express');
const AB = require('../ablauf-server');
const V  = require('../vorbestellung');
const Zeiten = require('../oeffnungszeiten');
const Liefergebiet = require('../liefergebiet');
const { erstellePruefer, lieferFehlertexte, NUR_IM_LADEN_TEXT } = require('../lieferung');
const { webBestellungAusRequest } = require('../bestellung');
const PaypalDirekt = require('../paypal-direkt');
const K  = require('../werkzeug-server');
const WS = require('../werbung-server');

const wurzel = path.join(__dirname, '..');
const lies = f => fs.readFileSync(path.join(wurzel, f), 'utf8');
const GEBIET = Liefergebiet.erstelle(JSON.parse(lies('liefergebiet.json')));
const NUR_IM_LADEN = JSON.parse(lies('Menue/menu.json')).kategorien.flatMap(k => k.items || []).filter(i => i.nur_im_laden).map(i => i.name);
const PRUEFER = erstellePruefer({ gebiet: GEBIET, nurImLadenNamen: NUR_IM_LADEN });
const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const SIEBEN_UHR = new Date('2026-11-19T06:00:00Z');   // Do 07:00 Berlin, Laden zu (Uhrzeit)
const MITTAG     = new Date('2026-11-19T11:00:00Z');   // Do 12:00 Berlin, Laden offen
const k400 = (message, extra) => AB.klasseAusAntwort(400, { message, ...extra });
const zeitFehler = (body, settings, jetzt) => V.pruefeBestellzeit({ body, zustand: V.bestellZustand({ settings, jetzt }), jetzt });

// ─── Zuordnung ──────────────────────────────────────────────────────────────

test('Klassen: genau die neun der Schnittstelle, nicht messbar nur nicht_verfuegbar', () => {
  assert.deepEqual(AB.KLASSEN, ['geschlossen', 'zeit', 'nicht_verfuegbar', 'liefergebiet', 'mindestwert', 'angaben', 'zahlung_aus', 'technisch', 'sonst']);
  assert.deepEqual(AB.NICHT_MESSBAR, ['nicht_verfuegbar']);
  for (const k of AB.NICHT_MESSBAR) assert.ok(AB.KLASSEN.includes(k));
  // Der Server prüft beim Bestellen keine Verfügbarkeit (ausverkauft/gesperrt): kein Zugriff auf
  // die Sammlung availabilities in den drei Bestellwegen – sonst gehört nicht_verfuegbar nicht mehr in NICHT_MESSBAR
  const srv = lies('server.js');
  const wege = srv.slice(srv.indexOf("app.post('/api/orders'"), srv.indexOf("app.post('/api/paypal-capture'"));
  assert.ok(wege.length > 1000);
  assert.doesNotMatch(wege, /Availability|availab/i);
  // Mindestbestellwert, Liefergebiet und Zeit prüft der Server selbst (messbar)
  assert.match(wege, /lieferungAbgelehnt\(req, res\)[\s\S]*lieferungAbgelehnt\(req, res\)[\s\S]*lieferungAbgelehnt\(req, res\)/);
});

test('Zuordnung: Status vor Text – angenommen, 503, 500, andere', () => {
  for (const s of [200, 201, 204, 302]) assert.equal(AB.klasseAusAntwort(s, { message: 'egal' }), null, String(s));
  assert.equal(AB.klasseAusAntwort(503, { message: 'Online-Zahlung ist derzeit nicht möglich.', onlineZahlung: false }), 'zahlung_aus');
  assert.equal(AB.klasseAusAntwort(503, { message: 'PayPal ist derzeit nicht möglich.', paypal: true }), 'zahlung_aus');
  assert.equal(AB.klasseAusAntwort(500, { message: 'Fehler beim Speichern' }), 'technisch');
  assert.equal(AB.klasseAusAntwort(500, { message: 'Stripe Fehler: Cannot read properties of undefined' }), 'technisch');
  assert.equal(AB.klasseAusAntwort(502), 'technisch');
  assert.equal(AB.klasseAusAntwort(404, { message: 'Nicht gefunden' }), 'sonst');
  assert.equal(AB.klasseAusAntwort(413), 'sonst');
  assert.equal(AB.klasseAusAntwort(400, { message: 'Etwas ganz Neues' }), 'sonst');
  assert.equal(AB.klasseAusAntwort(400), 'sonst');
  assert.equal(AB.klasseAusAntwort(400, 'kein Objekt'), 'sonst');
  assert.equal(AB.klasseAusAntwort(undefined), null);
});

test('Zuordnung: echte Texte aus vorbestellung.js (geschlossen, zeit, angaben)', () => {
  const zu = { mode: 'geschlossen', manualOverride: true };
  assert.equal(k400(zeitFehler({ mode: 'abholung' }, zu, MITTAG).fehler), 'geschlossen', 'von Hand geschlossen');
  assert.equal(k400(zeitFehler({ mode: 'abholung' }, { mode: 'neutral', manualOverride: true }, MITTAG).fehler), 'geschlossen', 'neutral');
  const liefAus = zeitFehler({ mode: 'lieferung' }, { deliveryEnabled: false }, MITTAG);
  assert.equal(liefAus.fehler, V.TEXT.lieferungAus);
  assert.equal(k400(liefAus.fehler, { zeiten: liefAus.zeit }), 'geschlossen');
  const abhAus = zeitFehler({ mode: 'abholung' }, { pickupEnabled: false }, MITTAG);
  assert.equal(k400(abhAus.fehler, { zeiten: abhAus.zeit }), 'geschlossen');
  const beideAus = zeitFehler({ mode: 'abholung' }, { pickupEnabled: false, deliveryEnabled: false }, MITTAG);
  assert.equal(k400(beideAus.fehler, { zeiten: beideAus.zeit }), 'geschlossen');
  // Laden nach Uhrzeit zu, ohne Wunschzeit abgeschickt (Seite vor Ladenschluss geöffnet): geschlossen, obwohl zeiten: true
  const ohneZeit = zeitFehler({ mode: 'abholung' }, null, SIEBEN_UHR);
  assert.deepEqual([ohneZeit.fehler, ohneZeit.zeit], [V.TEXT.ohneZeit, true]);
  assert.equal(k400(ohneZeit.fehler, { zeiten: true }), 'geschlossen');
  const keineArt = zeitFehler({ mode: 'drive-in' }, null, MITTAG);
  assert.equal(k400(keineArt.fehler, { zeiten: keineArt.zeit }), 'angaben');
  // Wunschzeit nicht wählbar: Texte aus oeffnungszeiten.js, Kennzeichen zeiten: true
  for (const [wunsch, art] of [['2020-01-01T10:00:00.000Z', 'abholung'], ['2020-01-01T10:00:00.000Z', 'lieferung'], ['kein Datum', 'abholung'], ['x'.repeat(41), 'abholung']]) {
    const r = zeitFehler({ mode: art, wunschzeit: wunsch }, null, MITTAG);
    assert.ok(r.fehler, wunsch);
    assert.equal(r.zeit, true);
    assert.equal(k400(r.fehler, { zeiten: r.zeit }), 'zeit', r.fehler);
    assert.equal(Zeiten.pruefeWunschzeit(wunsch, { jetzt: MITTAG, modus: art }).fehler, r.fehler);
  }
  // alle Texte des Moduls haben eine feste Klasse (nichts landet still in sonst)
  for (const [schl, text] of Object.entries(V.TEXT)) assert.notEqual(k400(text), 'sonst', schl);
});

test('Zuordnung: echte Texte aus lieferung.js (Liefergebiet, Mindestbestellwert, Açaí, Angaben)', () => {
  const lief = (street, house, city, wert = 50, items) => PRUEFER.pruefe({
    mode: 'lieferung', payment: 'bar', subtotal: wert, items: items || [{ name: 'Bowl', price: wert, qty: 1 }],
    customer: { first: 'A', last: 'B', phone: '1', email: 'a@b.de', street, house, city } });
  // Açaí nur im Laden
  assert.ok(NUR_IM_LADEN.length > 0);
  const acai = PRUEFER.pruefe({ mode: 'abholung', items: [{ name: NUR_IM_LADEN[0] + ' Classic', price: 9, qty: 1 }], subtotal: 9 });
  assert.equal(acai.fehler, NUR_IM_LADEN_TEXT);
  assert.equal(k400(acai.fehler), 'nicht_verfuegbar');
  // Adresse fehlt, unbekannt, zu weit, Mindestbestellwert – echte Straße aus liefergebiet.json
  assert.equal(k400(lief('', '', 'Ahaus').fehler), 'angaben');
  assert.equal(k400(lief('Gibtsnichtweg', '1', 'Ahaus').fehler), 'liefergebiet');
  assert.equal(k400(lief('Wallstraße', '7', 'Ahaus', 5).fehler), 'mindestwert');
  assert.ok(lief('Wallstraße', '7', 'Ahaus', 50).ok);
  assert.equal(k400(PRUEFER.pruefe(null).fehler), 'angaben');
  assert.equal(k400(PRUEFER.pruefe([]).fehler), 'angaben');
  // jeder Text des Moduls, auch mit anderer Grenze (die Kilometerzahl steht im Text)
  const erwartet = { 'strasse-fehlt': 'angaben', 'nr-fehlt': 'angaben', 'mehrdeutig': 'angaben',
                     'strasse-unbekannt': 'liefergebiet', 'nr-unbekannt': 'liefergebiet', 'zu-weit': 'liefergebiet' };
  for (const km of [GEBIET.grenzeKm, 9, 12.5, 100]) {
    const texte = lieferFehlertexte(km);
    assert.deepEqual(Object.keys(texte).sort(), Object.keys(erwartet).sort(), 'neuer Fehlerfall in lieferung.js: Klasse festlegen');
    for (const [schl, text] of Object.entries(texte)) assert.equal(k400(text), erwartet[schl], `${schl} bei ${km} km`);
  }
  assert.equal(k400('Diese Adresse können wir leider nicht beliefern.'), 'liefergebiet');
  assert.match(lies('lieferung.js'), /'Diese Adresse können wir leider nicht beliefern\.'/);
  assert.match(lies('lieferung.js'), /'Ungültige Bestellung\.'/);
  // Mindestbestellwert mit verschiedenen Beträgen
  for (const wert of [0, 19.99, 39]) {
    const r = lief('Wallstraße', '7', 'Ahaus', wert);
    if (r.fehler) assert.equal(k400(r.fehler), 'mindestwert', String(wert));
  }
});

test('Zuordnung: echte Texte aus bestellung.js und paypal-direkt.js (angaben)', () => {
  for (const payment of ['stripe', 'karte', undefined]) assert.equal(k400(webBestellungAusRequest({ payment }).fehler), 'angaben');
  const faelle = [
    { items: [], subtotal: 0, total: 1 },
    { items: [{ price: 'x' }], subtotal: 1, total: 1 },
    { items: [{ price: 5, qty: 1 }], subtotal: 4, total: 5 },
    { items: [{ price: 5, qty: 1 }], subtotal: 5, total: 0 },
  ];
  for (const f of faelle) {
    const t = PaypalDirekt.betragPruefen(f);
    assert.ok(t, JSON.stringify(f));
    assert.equal(k400(t), 'angaben', t);
  }
});

test('Zuordnung: echte Antworten der drei Bestellwege in server.js (Status und Kennzeichen)', () => {
  const srv = lies('server.js');
  // 503 nur bei nicht bereiter oder gescheiterter Online-Zahlung, 400 nur aus den Prüfungen, 500 im catch
  assert.match(srv, /if \(!konto\) return res\.status\(503\)\.json\(\{ message: ONLINE_ZAHLUNG_AUS, onlineZahlung: false \}\)/);
  assert.match(srv, /if \(!\(await paypalBereit\(\)\)\) return res\.status\(503\)\.json\(\{ message: PAYPAL_AUS, paypal: false \}\)/);
  assert.match(srv, /res\.status\(400\)\.json\(\{ message: r\.fehler, zeiten: r\.zeit \}\)/);
  assert.match(srv, /if \(r\.fehler\) \{ res\.status\(400\)\.json\(\{ message: r\.fehler \}\); return true; \}/);
  assert.match(srv, /if \(auswahl\.fehler\) return res\.status\(400\)\.json\(\{ message: auswahl\.fehler \}\)/);
  assert.match(srv, /if \(betragFehler\) return res\.status\(400\)\.json\(\{ message: betragFehler \}\)/);
  assert.equal((srv.match(/res\.status\(503\)/g) || []).length, 4, 'neue 503 in server.js: Klasse prüfen');
});

// ─── Wer gezählt wird ───────────────────────────────────────────────────────

const anfrage = ({ method = 'POST', pfad = '/api/orders', kopf = {}, body = { payment: 'bar' } } = {}) => {
  const k = { 'user-agent': BROWSER, ...kopf };
  return { method, path: pfad, body, get: n => k[n.toLowerCase()] };
};

test('Gezählt: nur POST auf die drei Bestellwege, ohne Bots, GPC/DNT und Kasse', () => {
  for (const pfad of AB.WEGE) assert.equal(AB.zaehlbar(anfrage({ pfad })), true, pfad);
  assert.equal(AB.zaehlbar(anfrage({ pfad: '/api/orders/' })), true);
  assert.equal(AB.zaehlbar(anfrage({ pfad: '/API/Orders' })), true);
  assert.equal(AB.zaehlbar(anfrage({ method: 'GET' })), false);
  assert.equal(AB.zaehlbar(anfrage({ method: 'OPTIONS' })), false);
  for (const pfad of ['/api/orders/status/abc', '/api/verify-payment', '/api/stripe-webhook', '/api/paypal-capture', '/api/paypal-webhook', '/api/zaehlen', '/api/admin/orders'])
    assert.equal(AB.zaehlbar(anfrage({ pfad })), false, pfad);
  assert.equal(AB.zaehlbar(anfrage({ kopf: { 'sec-gpc': '1' } })), false, 'Sec-GPC: 1');
  assert.equal(AB.zaehlbar(anfrage({ kopf: { dnt: '1' } })), false, 'DNT: 1');
  assert.equal(AB.zaehlbar(anfrage({ kopf: { dnt: '0', 'sec-gpc': '0' } })), true);
  for (const ua of ['', 'curl/8.4.0', 'Googlebot/2.1 (+http://www.google.com/bot.html)', 'python-requests/2.31', 'HeadlessChrome/120'])
    assert.equal(AB.zaehlbar(anfrage({ kopf: { 'user-agent': ua } })), false, ua);
  assert.equal(AB.zaehlbar(anfrage({ body: { payment: 'bar', source: 'pos' } })), false, 'Kasse');
  assert.equal(AB.zaehlbar(anfrage({ body: { payment: 'bar', source: 'web' } })), true);
  assert.equal(AB.zaehlbar(anfrage({ body: undefined })), true);
  assert.equal(AB.zaehlbar(null), false);
});

test('Gespeichert: nur versuche und abgelehnt.<klasse>, nie ein Text', () => {
  assert.deepEqual(AB.zaehlUpdate(null), { $inc: { versuche: 1 } });
  assert.deepEqual(AB.zaehlUpdate('zeit'), { $inc: { versuche: 1, 'abgelehnt.zeit': 1 } });
  assert.deepEqual(AB.zaehlUpdate('Laden zu um 21 Uhr'), { $inc: { versuche: 1, 'abgelehnt.sonst': 1 } });
  assert.deepEqual(AB.zaehlUpdate('__proto__'), { $inc: { versuche: 1, 'abgelehnt.sonst': 1 } });
});

// ─── Zähler in einem echten Express mit nachgebauten Bestellwegen ───────────

function sammlungFake({ fehler } = {}) {
  const aufrufe = [];
  return { aufrufe, col: () => ({
    updateOne(filter, update, opt) {
      aufrufe.push({ filter, update, opt });
      if (fehler === 'wirft') throw new Error('Datenbank weg');
      if (fehler === 'lehnt') return Promise.reject(new Error('Datenbank weg'));
      if (fehler === 'haengt') return new Promise(() => {});
      return Promise.resolve({ acknowledged: true });
    } }) };
}

// Bestellwege wie in server.js: dieselben Prüfungen in derselben Reihenfolge, Antworten wie dort
async function laden({ sammlung, uhr, mongoose, zustand = { settings: null, jetzt: MITTAG }, stripeBereit = true }) {
  const app = express();
  app.use(express.json());
  app.use(AB.zaehler({ sammlung, uhr, mongoose }));
  const gespeichert = [];
  const pruefen = (req, res) => {
    const r = V.pruefeBestellzeit({ body: req.body, zustand: V.bestellZustand(zustand), jetzt: zustand.jetzt });
    if (r.fehler) { res.status(400).json({ message: r.fehler, zeiten: r.zeit }); return null; }
    const l = PRUEFER.pruefe(req.body);
    if (l.fehler) { res.status(400).json({ message: l.fehler }); return null; }
    return r;
  };
  app.post('/api/orders', (req, res) => {
    try {
      if (!pruefen(req, res)) return;
      const a = webBestellungAusRequest(req.body);
      if (a.fehler) return res.status(400).json({ message: a.fehler });
      if (req.body.kaputt) throw new Error('Speichern');
      gespeichert.push({ ...a.felder });
      res.status(201).json({ orderNum: 1001, statusToken: 't', order: a.felder });
    } catch (e) { res.status(500).json({ message: 'Fehler beim Speichern' }); }
  });
  app.post('/api/create-stripe-checkout', (req, res) => {
    if (!stripeBereit) return res.status(503).json({ message: 'Online-Zahlung ist derzeit nicht möglich.', onlineZahlung: false });
    if (!pruefen(req, res)) return;
    gespeichert.push({ payment: 'stripe' });
    res.json({ url: 'https://checkout.stripe.test/x', orderNum: 1002, statusToken: 't' });
  });
  app.get('/api/orders/status/:t', (req, res) => res.status(404).json({ message: 'Nicht gefunden' }));
  const s = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const basis = `http://127.0.0.1:${s.address().port}`;
  async function bestellen(body, { pfad = '/api/orders', kopf = {} } = {}) {
    const r = await fetch(basis + pfad, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': BROWSER, ...kopf }, body: JSON.stringify(body) });
    return { status: r.status, d: await r.json() };
  }
  return { s, basis, bestellen, gespeichert };
}
const kurz = () => new Promise(r => setTimeout(r, 20));
const BAR = extra => ({ mode: 'abholung', payment: 'bar', items: [{ name: 'Bowl', price: 12, qty: 1 }], subtotal: 12, serviceFee: 0.99,
                        customer: { first: 'A', last: 'B', phone: '1', email: 'a@b.de' }, ...extra });

test('Zähler: je Aufruf versuche +1, bei Ablehnung die Klasse; Antwort unverändert', async () => {
  const f = sammlungFake();
  const t = await laden({ sammlung: f.col, uhr: () => new Date('2026-12-09T11:00:00Z') });
  try {
    const ok = await t.bestellen(BAR());
    assert.equal(ok.status, 201);
    assert.equal(ok.d.orderNum, 1001);
    const art = await t.bestellen(BAR({ mode: 'drive-in' }));
    assert.deepEqual(art, { status: 400, d: { message: V.TEXT.keineArt, zeiten: false } });
    const acai = await t.bestellen(BAR({ items: [{ name: NUR_IM_LADEN[0], price: 9, qty: 1 }] }));
    assert.equal(acai.d.message, NUR_IM_LADEN_TEXT);
    const weit = await t.bestellen(BAR({ mode: 'lieferung', customer: { street: 'Gibtsnichtweg', house: '1', city: 'Ahaus' } }));
    assert.equal(weit.status, 400);
    const mbw = await t.bestellen(BAR({ mode: 'lieferung', subtotal: 5, items: [{ name: 'Bowl', price: 5, qty: 1 }], customer: { street: 'Wallstraße', house: '7', city: 'Ahaus' } }));
    assert.match(mbw.d.message, /Mindestbestellwert/);
    const zahlart = await t.bestellen(BAR({ payment: 'karte' }));
    assert.equal(zahlart.status, 400);
    const kaputt = await t.bestellen(BAR({ kaputt: true }));
    assert.equal(kaputt.status, 500);
    const stripe = await t.bestellen(BAR({ payment: 'stripe' }), { pfad: '/api/create-stripe-checkout' });
    assert.equal(stripe.status, 200);
    await kurz();
    assert.deepEqual(f.aufrufe.map(a => a.update.$inc), [
      { versuche: 1 },
      { versuche: 1, 'abgelehnt.angaben': 1 },
      { versuche: 1, 'abgelehnt.nicht_verfuegbar': 1 },
      { versuche: 1, 'abgelehnt.liefergebiet': 1 },
      { versuche: 1, 'abgelehnt.mindestwert': 1 },
      { versuche: 1, 'abgelehnt.angaben': 1 },
      { versuche: 1, 'abgelehnt.technisch': 1 },
      { versuche: 1 },
    ]);
    for (const a of f.aufrufe) {
      assert.deepEqual(a.filter, { _id: '2026-12-09' });
      assert.deepEqual(a.opt, { upsert: true });
      assert.deepEqual(Object.keys(a.update), ['$inc']);
    }
    // andere Wege und Methoden: nichts
    await fetch(t.basis + '/api/orders/status/abc', { headers: { 'User-Agent': BROWSER } });
    await kurz();
    assert.equal(f.aufrufe.length, 8);
  } finally { t.s.close(); }
});

test('Zähler: geschlossen, Zeit und Online-Zahlung aus über die echten Wege', async () => {
  const f = sammlungFake();
  const zu = await laden({ sammlung: f.col, zustand: { settings: { mode: 'geschlossen', manualOverride: true }, jetzt: MITTAG }, stripeBereit: false });
  const nachts = await laden({ sammlung: f.col, zustand: { settings: null, jetzt: SIEBEN_UHR } });
  try {
    assert.equal((await zu.bestellen(BAR())).status, 400);
    assert.equal((await zu.bestellen(BAR({ payment: 'stripe' }), { pfad: '/api/create-stripe-checkout' })).status, 503);
    assert.equal((await nachts.bestellen(BAR())).d.message, V.TEXT.ohneZeit);
    assert.equal((await nachts.bestellen(BAR({ wunschzeit: '2020-01-01T10:00:00.000Z' }))).d.zeiten, true);
    await kurz();
    assert.deepEqual(f.aufrufe.map(a => a.update.$inc), [
      { versuche: 1, 'abgelehnt.geschlossen': 1 },
      { versuche: 1, 'abgelehnt.zahlung_aus': 1 },
      { versuche: 1, 'abgelehnt.geschlossen': 1 },
      { versuche: 1, 'abgelehnt.zeit': 1 },
    ]);
  } finally { zu.s.close(); nachts.s.close(); }
});

test('Zähler: Sec-GPC, DNT, Bots und Kasse werden nicht gezählt – die Bestellung läuft wie immer', async () => {
  const f = sammlungFake();
  const t = await laden({ sammlung: f.col });
  try {
    assert.equal((await t.bestellen(BAR(), { kopf: { 'Sec-GPC': '1' } })).status, 201);
    assert.equal((await t.bestellen(BAR({ mode: 'drive-in' }), { kopf: { 'Sec-GPC': '1' } })).status, 400);
    assert.equal((await t.bestellen(BAR({ mode: 'drive-in' }), { kopf: { DNT: '1' } })).status, 400);
    assert.equal((await t.bestellen(BAR(), { kopf: { 'User-Agent': 'curl/8.4.0' } })).status, 201);
    // Kasse: die Route setzt source ohnehin auf web (bestellung.js), gezählt wird sie trotzdem nicht
    assert.equal((await t.bestellen(BAR({ source: 'pos' }))).status, 201);
    await kurz();
    assert.equal(f.aufrufe.length, 0);
    assert.equal(t.gespeichert.length, 3);
    assert.equal(t.gespeichert[2].source, 'web');
  } finally { t.s.close(); }
});

test('Zähler: Datenbank weg oder Fehler – Bestellung unverändert, nichts wartet auf den Zähler', async () => {
  for (const fehler of ['wirft', 'lehnt', 'haengt']) {
    const f = sammlungFake({ fehler });
    const t = await laden({ sammlung: f.col });
    try {
      const r = await t.bestellen(BAR());
      assert.equal(r.status, 201, fehler);
      assert.equal(r.d.orderNum, 1001);
      assert.equal((await t.bestellen(BAR({ mode: 'drive-in' }))).status, 400, fehler);
      await kurz();
      assert.equal(f.aufrufe.length, 2, fehler);
    } finally { t.s.close(); }
  }
  // ohne Verbindung (readyState ≠ 1): gar kein Schreibversuch, nichts gepuffert
  const f = sammlungFake();
  const t = await laden({ sammlung: f.col, mongoose: { connection: { readyState: 0 } } });
  try {
    assert.equal((await t.bestellen(BAR())).status, 201);
    await kurz();
    assert.equal(f.aufrufe.length, 0);
  } finally { t.s.close(); }
  // uhr wirft: trotzdem weiter
  const t2 = await laden({ sammlung: f.col, uhr: () => { throw new Error('kaputt'); } });
  try { assert.equal((await t2.bestellen(BAR())).status, 201); } finally { t2.s.close(); }
});

test('Zähler: next() sofort, geschrieben erst nach der Antwort (kein await im Bestellweg)', () => {
  const f = sammlungFake({ fehler: 'haengt' });
  const mw = AB.zaehler({ sammlung: f.col, uhr: () => new Date('2026-12-09T11:00:00Z') });
  const { EventEmitter } = require('node:events');
  const res = new EventEmitter();
  res.statusCode = 200; res.headersSent = false; res.writableFinished = false;
  res.json = function (b) { this.gesendet = b; return this; };
  let weiter = 0;
  const vorher = Date.now();
  mw(anfrage(), res, () => { weiter++; });
  assert.equal(weiter, 1, 'next() synchron');
  assert.ok(Date.now() - vorher < 50);
  assert.equal(f.aufrufe.length, 0, 'vor der Antwort wird nichts geschrieben');
  res.statusCode = 400; res.json({ message: V.TEXT.zuVonHand }); assert.deepEqual(res.gesendet, { message: V.TEXT.zuVonHand });
  res.headersSent = true; res.writableFinished = true;
  res.emit('finish'); res.emit('close');
  assert.equal(f.aufrufe.length, 1, 'genau einmal, auch wenn finish und close kommen');
  assert.deepEqual(f.aufrufe[0].update.$inc, { versuche: 1, 'abgelehnt.geschlossen': 1 });
  // Verbindung abgebrochen, bevor geantwortet wurde: nur der Versuch
  const res2 = new EventEmitter();
  res2.statusCode = 200; res2.headersSent = false; res2.writableFinished = false; res2.json = () => res2;
  mw(anfrage(), res2, () => {});
  res2.emit('close');
  assert.deepEqual(f.aufrufe[1].update.$inc, { versuche: 1 });
  // Middleware wirft nie, auch nicht bei kaputter Anfrage
  let n = 0;
  mw({ method: 'POST', path: '/api/orders', get() { throw new Error('x'); } }, res, () => { n++; });
  mw(undefined, res, () => { n++; });
  assert.equal(n, 2);
});

test('Tagesgrenze Europe/Berlin: 23:59 und 00:01, Winter- und Sommerzeit', () => {
  const faelle = [
    ['2026-12-09T22:59:00Z', '2026-12-09'],   // 23:59 MEZ
    ['2026-12-09T23:01:00Z', '2026-12-10'],   // 00:01 MEZ
    ['2026-07-01T21:59:00Z', '2026-07-01'],   // 23:59 MESZ
    ['2026-07-01T22:01:00Z', '2026-07-02'],   // 00:01 MESZ
    ['2026-03-28T22:59:00Z', '2026-03-28'],   // Nacht der Umstellung auf Sommerzeit
    ['2026-03-28T23:01:00Z', '2026-03-29'],
    ['2026-10-24T21:59:00Z', '2026-10-24'],   // Nacht der Umstellung auf Winterzeit (noch MESZ)
    ['2026-10-24T22:01:00Z', '2026-10-25'],
  ];
  for (const [iso, tag] of faelle) {
    const f = sammlungFake();
    const { EventEmitter } = require('node:events');
    const res = new EventEmitter(); res.statusCode = 201; res.headersSent = true; res.writableFinished = true; res.json = () => res;
    AB.zaehler({ sammlung: f.col, uhr: () => new Date(iso) })(anfrage(), res, () => {});
    res.emit('finish');
    assert.deepEqual(f.aufrufe[0].filter, { _id: tag }, iso);
  }
});

test('server.js: Zähler hängt vor allen Bestellwegen und nach express.json, ohne await', () => {
  const srv = lies('server.js');
  const anschluss = srv.indexOf("app.use(require('./ablauf-server').zaehler({ mongoose }));");
  assert.ok(anschluss > 0, 'Anschluss fehlt');
  assert.ok(srv.indexOf('app.use(express.json());') < anschluss);
  for (const weg of AB.WEGE) {
    const i = srv.indexOf(`app.post('${weg}'`);
    assert.ok(i > anschluss, weg);
  }
  assert.equal(srv.split("require('./ablauf-server')").length - 1, 1, 'nur der eine Anschluss in server.js');
  const modul = lies('ablauf-server.js');
  const zaehlerTeil = modul.slice(modul.indexOf('function zaehler('), modul.indexOf('// ─── Auswertung'));
  assert.doesNotMatch(zaehlerTeil, /\bawait\b/);
  assert.doesNotMatch(modul, /req\.ip|x-forwarded-for|console\.log/i);
});

// ─── Auswertung der Bestellungen ────────────────────────────────────────────

const JETZT = new Date('2026-12-09T18:00:00Z');
const vor = min => new Date(JETZT.getTime() - min * 60000);
const best = (payment, mode, status, paymentStatus, alterMin = 120, extra = {}) =>
  ({ payment, mode, status, paymentStatus, createdAt: vor(alterMin), source: 'web', ...extra });
const auswerten = orders => AB.bestellungenAuswerten(orders.map(o => AB.gruppeAusBestellung(o, JETZT)));
const summeOk = b => { for (const m of ['lieferung', 'abholung']) { const o = b.online[m];
  assert.equal(o.begonnen, o.bezahlt + o.ausstehend + o.nicht_bezahlt + o.storniert, m); } };

test('Bestellungen: vor Ort (bar, alte Karte) angenommen und storniert', () => {
  const b = auswerten([
    best('bar', 'lieferung', 'pending', 'unpaid'), best('bar', 'lieferung', 'delivered', 'paid'),
    best('bar', 'lieferung', 'cancelled', 'unpaid'), best('bar', 'abholung', 'confirmed', 'unpaid'),
    best('karte', 'abholung', 'ready', 'unpaid'),
  ]);
  assert.deepEqual(b.vorort, { lieferung: { angenommen: 2, storniert: 1 }, abholung: { angenommen: 2, storniert: 0 } });
  assert.deepEqual(b.online.lieferung, { begonnen: 0, bezahlt: 0, ausstehend: 0, nicht_bezahlt: 0, storniert: 0 });
});

test('Bestellungen online: bezahlt, ausstehend, nicht bezahlt, storniert – mit 60-Minuten-Grenze', () => {
  const orders = [
    best('stripe', 'lieferung', 'pending', 'paid'),                 // Webhook: bezahlt, wartet auf den Laden
    best('stripe', 'lieferung', 'confirmed', 'paid'),               // vom Laden oder Auto-Annahme bestätigt
    best('paypal', 'lieferung', 'delivered', 'paid'),
    best('stripe', 'lieferung', 'awaiting_payment', 'pending', 5),  // eben begonnen
    best('stripe', 'lieferung', 'awaiting_payment', 'pending', 59.99),
    best('stripe', 'lieferung', 'awaiting_payment', 'pending', 60), // genau 60 Min.: nicht mehr ausstehend
    best('stripe', 'lieferung', 'awaiting_payment', 'pending', 600),
    best('stripe', 'lieferung', 'cancelled', 'pending'),            // checkout.session.expired
    best('paypal', 'abholung', 'cancelled', 'pending', 90, { zahlungAbgelaufen: true }),   // PayPal-Wachhund
    best('stripe', 'abholung', 'cancelled', 'refunded'),            // bezahlt, storniert, erstattet
    best('paypal', 'abholung', 'cancelled', 'paid'),                // bezahlt, storniert, Erstattung fehlgeschlagen
    best('stripe', 'abholung', 'delivered', 'refunded'),            // erstattet (Zahlstatus von Hand)
    best('stripe', 'abholung', 'pending', 'paid', 1),
  ];
  const b = auswerten(orders);
  assert.deepEqual(b.online.lieferung, { begonnen: 8, bezahlt: 3, ausstehend: 2, nicht_bezahlt: 3, storniert: 0 });
  assert.deepEqual(b.online.abholung, { begonnen: 5, bezahlt: 1, ausstehend: 0, nicht_bezahlt: 1, storniert: 3 });
  summeOk(b);
  // die Grenze selbst
  assert.equal(AB.zuordnen(AB.gruppeAusBestellung(best('stripe', 'abholung', 'awaiting_payment', 'pending', 59.98), JETZT))[2], 'ausstehend');
  assert.equal(AB.zuordnen(AB.gruppeAusBestellung(best('stripe', 'abholung', 'awaiting_payment', 'pending', 60), JETZT))[2], 'nicht_bezahlt');
  assert.equal(AB.AUSSTEHEND_MS, 60 * 60 * 1000);
});

test('Bestellungen: Summenregel bei vielen zufälligen Ständen, unbekannte Werte zählen nicht', () => {
  const STATUS = ['awaiting_payment', 'pending', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled', undefined];
  const ZAHL = ['unpaid', 'paid', 'pending', 'refunded', undefined];
  const orders = [];
  let n = 0;
  for (const payment of ['stripe', 'paypal', 'bar'])
    for (const mode of ['lieferung', 'abholung'])
      for (const s of STATUS) for (const z of ZAHL) for (const alter of [1, 61]) { orders.push(best(payment, mode, s, z, alter)); n++; }
  const b = auswerten(orders);
  summeOk(b);
  const gesamt = ['lieferung', 'abholung'].reduce((s, m) => s + b.online[m].begonnen + b.vorort[m].angenommen + b.vorort[m].storniert, 0);
  assert.equal(gesamt, n, 'jede Bestellung genau einmal');
  // unbekannte Zahl- oder Lieferart: nicht gezählt
  const leer = auswerten([best('gutschein', 'abholung', 'pending', 'paid'), best('stripe', 'tisch', 'pending', 'paid'), best('stripe', undefined, 'pending', 'paid')]);
  assert.deepEqual(leer, AB.bestellungenAuswerten([]));
});

test('Wiederholter Webhook ändert die Zahlen nicht (nur der Stand der Bestellungen zählt)', () => {
  // Webhook-Verarbeitung wie in server.js: nur aus awaiting_payment, atomar
  const webhookBezahlt = (orders, sessionId) => {
    const o = orders.find(x => x.stripeSessionId === sessionId && x.status === 'awaiting_payment');
    if (o) Object.assign(o, { paymentStatus: 'paid', status: 'pending' });
  };
  const webhookAbgelaufen = (orders, sessionId) => {
    const o = orders.find(x => x.stripeSessionId === sessionId && x.status === 'awaiting_payment');
    if (o) o.status = 'cancelled';
  };
  const orders = [best('stripe', 'lieferung', 'awaiting_payment', 'pending', 10, { stripeSessionId: 'cs_1' }),
                  best('stripe', 'abholung', 'awaiting_payment', 'pending', 40, { stripeSessionId: 'cs_2' })];
  const vorher = auswerten(orders);
  assert.equal(vorher.online.lieferung.ausstehend, 1);
  webhookBezahlt(orders, 'cs_1');
  webhookAbgelaufen(orders, 'cs_2');
  const einmal = auswerten(orders);
  for (let i = 0; i < 3; i++) { webhookBezahlt(orders, 'cs_1'); webhookAbgelaufen(orders, 'cs_2'); webhookAbgelaufen(orders, 'cs_1'); }
  assert.deepEqual(auswerten(orders), einmal);
  assert.equal(einmal.online.lieferung.bezahlt, 1);
  assert.equal(einmal.online.abholung.nicht_bezahlt, 1);
  // dieselbe Auswertung zweimal: dasselbe Ergebnis (rein lesend)
  assert.deepEqual(auswerten(orders), auswerten(orders));
  assert.match(lies('server.js'), /findOneAndUpdate\(\s*\{ stripeSessionId: s\.id, status: 'awaiting_payment' \}/);
});

test('Aggregation: ohne Kasse, createdAt im Zeitraum, Grenze „jünger als 60 Minuten“', () => {
  const z = { von: '2026-12-01', bis: '2026-12-09', start: new Date('2026-11-30T23:00:00Z'), ende: new Date('2026-12-09T23:00:00Z') };
  const p = AB.bestellPipeline(z, JETZT);
  assert.deepEqual(p[0], { $match: { source: { $ne: 'pos' }, createdAt: { $gte: z.start, $lt: z.ende } } });
  assert.deepEqual(p[1].$group._id.frisch, { $gt: ['$createdAt', new Date('2026-12-09T17:00:00Z')] });
  assert.deepEqual(Object.keys(p[1].$group._id), ['payment', 'mode', 'status', 'paymentStatus', 'frisch']);
  assert.deepEqual(p[1].$group.n, { $sum: 1 });
  assert.equal(p.length, 2, 'nur lesen: kein $out, kein $merge');
  // Gruppen, wie Mongo sie liefert ({ _id: {…}, n })
  const b = AB.bestellungenAuswerten([
    { _id: { payment: 'stripe', mode: 'lieferung', status: 'pending', paymentStatus: 'paid', frisch: false }, n: 4 },
    { _id: { payment: 'stripe', mode: 'lieferung', status: 'awaiting_payment', paymentStatus: 'pending', frisch: true }, n: 2 },
    { _id: { payment: 'bar', mode: 'abholung', status: 'cancelled', paymentStatus: 'unpaid', frisch: false }, n: 3 },
  ]);
  assert.deepEqual(b.online.lieferung, { begonnen: 6, bezahlt: 4, ausstehend: 2, nicht_bezahlt: 0, storniert: 0 });
  assert.deepEqual(b.vorort.abholung, { angenommen: 0, storniert: 3 });
});

// ─── Feld ablauf ────────────────────────────────────────────────────────────

// Genau die Form der Schnittstelle (schnittstelle-stufe1.md), Schlüssel in dieser Reihenfolge
const FORM = {
  version: 1, zaehlerSeit: null, versuche: 0,
  abgelehnt: { geschlossen: 0, zeit: 0, nicht_verfuegbar: 0, liefergebiet: 0, mindestwert: 0, angaben: 0, zahlung_aus: 0, technisch: 0, sonst: 0 },
  nichtMessbar: ['nicht_verfuegbar'],
  bestellungen: {
    vorort: { lieferung: { angenommen: 0, storniert: 0 }, abholung: { angenommen: 0, storniert: 0 } },
    online: { lieferung: { begonnen: 0, bezahlt: 0, ausstehend: 0, nicht_bezahlt: 0, storniert: 0 },
              abholung: { begonnen: 0, bezahlt: 0, ausstehend: 0, nicht_bezahlt: 0, storniert: 0 } },
  },
};
const schluessel = o => (o && typeof o === 'object' && !Array.isArray(o)
  ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, schluessel(v)])) : typeof o);

test('ablauf: leer genau die Form der Schnittstelle, Schlüssel in fester Reihenfolge', () => {
  const a = AB.ablaufBauen({ zaehlerSeit: null, tage: [], gruppen: [] });
  assert.deepEqual(a, FORM);
  assert.equal(JSON.stringify(a), JSON.stringify(FORM));
});

test('ablauf: Tagessummen, alte Bestellungen ohne Zähler, nur Zahlen und Listenwerte', () => {
  // alte Bestellungen von vor dem Start der Zähler: in bestellungen, aber nicht in versuche
  const alt = AB.ablaufBauen({ zaehlerSeit: null, tage: [],
    gruppen: [best('bar', 'abholung', 'delivered', 'paid'), best('stripe', 'lieferung', 'delivered', 'paid')].map(o => AB.gruppeAusBestellung(o, JETZT)) });
  assert.equal(alt.versuche, 0);
  assert.equal(alt.zaehlerSeit, null);
  assert.equal(alt.bestellungen.vorort.abholung.angenommen, 1);
  assert.equal(alt.bestellungen.online.lieferung.bezahlt, 1);
  // Zähler zweier Tage, mit Müll in der Datenbank
  const a = AB.ablaufBauen({ zaehlerSeit: '2026-12-10', gruppen: [],
    tage: [
      { _id: '2026-12-10', versuche: 7, abgelehnt: { geschlossen: 2, zeit: 1, technisch: 1 } },
      { _id: '2026-12-11', versuche: 5, abgelehnt: { liefergebiet: 1, sonst: 1, __proto__x: 9, fremd: 'Max Muster', mindestwert: -3, angaben: 'x' }, name: 'Max', ip: '1.2.3.4' },
      null, 'kaputt',
    ] });
  assert.equal(a.versuche, 12);
  assert.deepEqual(a.abgelehnt, { ...FORM.abgelehnt, geschlossen: 2, zeit: 1, technisch: 1, liefergebiet: 1, sonst: 1 });
  assert.equal(a.zaehlerSeit, '2026-12-10');
  assert.equal(AB.ablaufBauen({ zaehlerSeit: 'Montag', tage: [], gruppen: [] }).zaehlerSeit, null);
  assert.equal(AB.ablaufBauen({ zaehlerSeit: 20261210, tage: [], gruppen: [] }).zaehlerSeit, null);
  // keine IDs, Namen, Adressen, Texte: alle Blätter Zahlen, außer version/zaehlerSeit/nichtMessbar
  const g = AB.ablaufBauen({ zaehlerSeit: '2026-12-10', tage: [{ versuche: 1 }],
    gruppen: [{ _id: { payment: 'stripe', mode: 'lieferung', status: 'pending', paymentStatus: 'paid', frisch: false, customer: 'Max', orderNum: 1001 }, n: 1, email: 'a@b.de' }] });
  assert.deepEqual(schluessel(g), { ...schluessel(FORM), zaehlerSeit: 'string', nichtMessbar: 'object' });
  const json = JSON.stringify(g);
  for (const verboten of ['Max', '1001', 'a@b.de', 'customer', 'orderNum', 'email', 'message', 'ip', '_id']) assert.ok(!json.includes(verboten), verboten);
});

function mongoFake({ zaehler = [], gruppen = [] } = {}) {
  const abfragen = [];
  const col = {
    find(filter, opt) {
      abfragen.push({ filter, opt });
      let docs = zaehler.slice();
      if (filter._id && filter._id.$gte) docs = docs.filter(d => d._id >= filter._id.$gte && d._id <= filter._id.$lte);
      const c = { sort: s => { docs.sort((a, b) => (a._id < b._id ? -s._id : s._id)); return c; },
                  limit: n => { docs = docs.slice(0, n); return c; },
                  toArray: async () => (opt && opt.projection ? docs.map(d => ({ _id: d._id })) : docs) };
      return c;
    },
  };
  let pipeline;
  return { abfragen, pipeline: () => pipeline,
    mongoose: { connection: { collection: name => { assert.equal(name, AB.SAMMLUNG); return col; } } },
    Order: { aggregate: p => { pipeline = p; return Promise.resolve(gruppen); } } };
}

test('lesen: erster Zählertag überhaupt, Zähler im Zeitraum, Bestellungen per Aggregation', async () => {
  const m = mongoFake({
    zaehler: [{ _id: '2026-12-12', versuche: 4, abgelehnt: { zeit: 1 } }, { _id: '2026-12-10', versuche: 2 }, { _id: '2026-12-20', versuche: 9 }],
    gruppen: [{ _id: { payment: 'paypal', mode: 'abholung', status: 'cancelled', paymentStatus: 'pending', frisch: false }, n: 2 }],
  });
  const z = { von: '2026-12-11', bis: '2026-12-15', start: new Date('2026-12-10T23:00:00Z'), ende: new Date('2026-12-15T23:00:00Z') };
  const a = await AB.lesen({ mongoose: m.mongoose, Order: m.Order, z, jetzt: JETZT });
  assert.equal(a.zaehlerSeit, '2026-12-10', 'unabhängig vom Zeitraum');
  assert.equal(a.versuche, 4);
  assert.equal(a.abgelehnt.zeit, 1);
  assert.deepEqual(a.bestellungen.online.abholung, { begonnen: 2, bezahlt: 0, ausstehend: 0, nicht_bezahlt: 2, storniert: 0 });
  assert.deepEqual(m.pipeline(), AB.bestellPipeline(z, JETZT));
  const leer = await AB.lesen({ mongoose: mongoFake().mongoose, Order: mongoFake().Order, z, jetzt: JETZT });
  assert.deepEqual(leer, FORM);
});

// ─── GET /api/intern/uebersicht ─────────────────────────────────────────────

const SCHLUESSEL = 'k'.repeat(40);
async function werkzeug(ablauf) {
  const app = express();
  app.use(express.json());
  const jetzt = new Date('2026-12-09T17:00:00Z');
  const speicher = {
    besucherTage: async () => [], bestellungenIm: async () => [{ createdAt: jetzt, total: 10 }],
    werbeZahlen: async () => ({ bestaetigt: 0, offen: 0, abgemeldet: 0 }), liste: async () => [],
    ...(ablauf ? { ablauf } : {}),
  };
  const werbung = { laden: WS.ladenAus(require('../stammdaten.json')), beiAbmeldung() {}, mailwegDa: () => false };
  K(app, { express, mongoose: null, Order: null, werbung, FRONTEND: 'https://odis-ahaus.com', env: { WERKZEUG_SCHLUESSEL: SCHLUESSEL }, speicher, uhr: () => jetzt, pause: 0 });
  const s = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const r = await fetch(`http://127.0.0.1:${s.address().port}/api/intern/uebersicht?von=2026-12-01&bis=2026-12-09`, { headers: { Authorization: 'Bearer ' + SCHLUESSEL } });
  const d = await r.json();
  s.close();
  return { status: r.status, d };
}

test('Übersicht: Feld ablauf genau nach Schnittstelle, alle bisherigen Felder unverändert', async () => {
  let gefragt;
  const m = mongoFake({
    zaehler: [{ _id: '2026-12-08', versuche: 3, abgelehnt: { geschlossen: 1 } }],
    gruppen: [{ _id: { payment: 'stripe', mode: 'lieferung', status: 'pending', paymentStatus: 'paid', frisch: false }, n: 1 },
              { _id: { payment: 'bar', mode: 'abholung', status: 'delivered', paymentStatus: 'unpaid', frisch: false }, n: 2 }],
  });
  const { status, d } = await werkzeug((z, jetzt) => { gefragt = { z, jetzt }; return AB.lesen({ mongoose: m.mongoose, Order: m.Order, z, jetzt }); });
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(d), ['laden', 'zeitraum', 'besucher', 'bestellungen', 'quoten', 'werbung', 'ablauf']);
  assert.deepEqual(d.bestellungen, { anzahl: 1, umsatz: 10, quellen: { unbekannt: { anzahl: 1, umsatz: 10 } } });
  assert.deepEqual(gefragt.z.von, '2026-12-01');
  assert.deepEqual(gefragt.jetzt, new Date('2026-12-09T17:00:00Z'));
  const erwartet = JSON.parse(JSON.stringify(FORM));
  erwartet.zaehlerSeit = '2026-12-08';
  erwartet.versuche = 3;
  erwartet.abgelehnt.geschlossen = 1;
  erwartet.bestellungen.online.lieferung = { begonnen: 1, bezahlt: 1, ausstehend: 0, nicht_bezahlt: 0, storniert: 0 };
  erwartet.bestellungen.vorort.abholung = { angenommen: 2, storniert: 0 };
  assert.deepEqual(d.ablauf, erwartet);
  assert.equal(JSON.stringify(d.ablauf), JSON.stringify(erwartet), 'auch die Reihenfolge der Schlüssel');
});

test('Übersicht: ablauf nicht lesbar → nur dieses Feld fehlt, Antwort 200', async () => {
  const fehler = console.error;
  console.error = () => {};
  try {
    for (const kaputt of [async () => { throw new Error('Datenbank weg'); }, () => { throw new Error('sofort'); }]) {
      const { status, d } = await werkzeug(kaputt);
      assert.equal(status, 200);
      assert.deepEqual(Object.keys(d), ['laden', 'zeitraum', 'besucher', 'bestellungen', 'quoten', 'werbung']);
    }
  } finally { console.error = fehler; }
});

test('Werkzeug-Speicher auf MongoDB liest ablauf über ablauf-server.js', () => {
  const sp = K.mongoSpeicher({ mongoose: null, Order: null, werbung: { speicher: {} } });
  assert.equal(typeof sp.ablauf, 'function');
  assert.match(lies('werkzeug-server.js'), /ablauf: \(z, jetzt\) => AB\.lesen\(\{ mongoose, Order, z, jetzt \}\)/);
});

// ─── Datenschutztext ────────────────────────────────────────────────────────

test('Datenschutz: Absatz „Auswertung des Bestellvorgangs“ direkt nach der Besucherzählung, an allen Stellen', () => {
  const stellen = [['recht/ergaenzungen-datenschutz.html', /<h3>/], ['datenschutz.html', /<h3>/], ['account.html', /<h4 /], ['index.html', /<h4 /]];
  for (const [datei] of stellen) {
    const html = lies(datei);
    const a = html.indexOf('Besucherzählung ohne Cookies<');
    const b = html.indexOf('Auswertung des Bestellvorgangs<');
    const c = html.indexOf('Angebote per E-Mail<');
    assert.ok(a > 0 && b > a && c > b, `${datei}: Reihenfolge Besucherzählung → Auswertung → Angebote`);
    assert.equal(html.split('Auswertung des Bestellvorgangs<').length - 1, 1, `${datei}: genau einmal`);
    const abschnitt = html.slice(b, c);
    for (const muss of [/nicht angenommen werden konnte und aus welchem Grund/, /Laden geschlossen/, /Speise nicht verfügbar/, /technischer Fehler/,
      /Online-Zahlungen begonnen und abgeschlossen/, /nur Tagessummen ohne Namen, Adresse, IP-Adresse oder Bestellnummer/,
      /keine Profile einzelner Gäste/, /Fehler zu finden und den Bestellvorgang zu verbessern/, /Art\. 6 Abs\. 1 lit\. f DSGVO/,
      /„Global Privacy Control“ oder „Do Not Track“/, /abgelehnte Bestellversuche/,
      /Abed Rachman Falah \/ FlueVate, Zur Goldbrede 30, 59269 Beckum, als Auftragsverarbeiter/]) {
      assert.match(abschnitt, muss, `${datei}: ${muss}`);
    }
    assert.doesNotMatch(abschnitt, /\[|TODO|XXX|Platzhalter/, `${datei}: kein Platzhalter`);
  }
});
