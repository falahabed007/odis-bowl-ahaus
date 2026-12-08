// Tagesreset (tagesreset.js): Betriebstag mit Wechsel um 04:00 Uhr deutscher Zeit, erster Lauf
// merkt nur, Reset stellt alles auf Automatik, Neustart (kein doppelter Reset, verpasster Termin
// wird nachgeholt), Standardwerte des Ladens (Bestellarten), Urlaub übersteht den Reset und endet
// von selbst, Eingabeprüfung, Laden ohne Liefer-/Abholschalter, Handeingriff beendet den Urlaub.
// Dazu die Einbaustellen in server.js. Läuft ohne Datenbank: npm test
const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('node:fs');
const path   = require('node:path');
const T = require('../tagesreset');
const Vorbestellung = require('../vorbestellung');

const ALLE = ['deliveryEnabled', 'deliveryPausedUntil', 'pickupEnabled'];
const zeit = iso => new Date(iso);

test('Betriebstag: Wechsel um 04:00 Uhr deutscher Zeit, Winter und Sommer', () => {
  // Winter (MEZ, UTC+1): 03:59 Uhr zählt noch zum Vortag, 04:00 Uhr ist der neue Tag
  assert.equal(T.betriebstag(zeit('2026-12-08T02:59:00Z')), '2026-12-07');
  assert.equal(T.betriebstag(zeit('2026-12-08T03:00:00Z')), '2026-12-08');
  // Sommer (MESZ, UTC+2)
  assert.equal(T.betriebstag(zeit('2026-07-15T01:59:00Z')), '2026-07-14');
  assert.equal(T.betriebstag(zeit('2026-07-15T02:00:00Z')), '2026-07-15');
  // Nach Mitternacht, vor 04:00: noch der Vortag; über den Monats- und Jahreswechsel
  assert.equal(T.betriebstag(zeit('2026-12-31T23:30:00Z')), '2026-12-31');   // 00:30 Uhr am 01.01.
  assert.equal(T.betriebstag(zeit('2027-01-01T03:00:00Z')), '2027-01-01');   // 04:00 Uhr
  assert.equal(T.betriebstag(zeit('2026-03-01T01:00:00Z')), '2026-02-28');   // 02:00 Uhr am 01.03.
  // Nächte der Zeitumstellung: nach der Wanduhr, nicht „minus 4 echte Stunden“
  assert.equal(T.betriebstag(zeit('2026-03-29T01:59:00Z')), '2026-03-28');   // 03:59 MESZ
  assert.equal(T.betriebstag(zeit('2026-03-29T02:00:00Z')), '2026-03-29');   // 04:00 MESZ
  assert.equal(T.betriebstag(zeit('2026-10-25T02:59:00Z')), '2026-10-24');   // 03:59 MEZ
  assert.equal(T.betriebstag(zeit('2026-10-25T03:00:00Z')), '2026-10-25');   // 04:00 MEZ
  assert.equal(T.WECHSEL_MINUTEN, 240);
});

test('heuteDeutsch: Kalendertag in Berlin, nicht in UTC', () => {
  assert.equal(T.heuteDeutsch(zeit('2026-12-08T22:59:00Z')), '2026-12-08');
  assert.equal(T.heuteDeutsch(zeit('2026-12-08T23:00:00Z')), '2026-12-09');   // Mitternacht MEZ
  assert.equal(T.heuteDeutsch(zeit('2026-07-14T22:00:00Z')), '2026-07-15');   // Mitternacht MESZ
  assert.equal(T.heuteDeutsch(zeit('2026-07-14T21:59:00Z')), '2026-07-14');
  assert.throws(() => T.heuteDeutsch(new Date('kaputt')), TypeError);
});

test('faellig: erster Lauf merkt nur, neuer Betriebstag setzt zurück, sonst nichts', () => {
  const nacht = zeit('2026-12-09T03:00:00Z');   // 04:00 Uhr am 09.12.
  assert.equal(T.faellig(null, nacht), 'merken', 'kein Settings-Eintrag');
  assert.equal(T.faellig({ manualOverride: true, mode: 'online' }, nacht), 'merken', 'Feld fehlt (Deploy)');
  assert.equal(T.faellig({ zurueckgesetztAm: null }, nacht), 'merken');
  assert.equal(T.faellig({ zurueckgesetztAm: '2026-12-08' }, nacht), 'reset');
  assert.equal(T.faellig({ zurueckgesetztAm: '2026-12-09' }, nacht), null);
  // 03:59 Uhr: noch derselbe Betriebstag
  assert.equal(T.faellig({ zurueckgesetztAm: '2026-12-08' }, zeit('2026-12-09T02:59:00Z')), null);
  // Server lag mehrere Tage still: beim nächsten Lauf genau ein Reset
  assert.equal(T.faellig({ zurueckgesetztAm: '2026-12-01' }, zeit('2026-12-09T12:00:00Z')), 'reset');
});

test('Ablauf wie im Minuten-Cron: Deploy am Tag kippt nichts, die Nacht danach schon', () => {
  let s = { mode: 'online', manualOverride: true, isOpen: true, deliveryEnabled: false, pickupEnabled: true, deliveryPausedUntil: null };
  const lauf = (iso, autoMode) => {
    const jetzt = zeit(iso);
    const was = T.faellig(s, jetzt);
    if (was === 'merken') s = { ...s, zurueckgesetztAm: T.betriebstag(jetzt) };
    if (was === 'reset') s = { ...s, ...T.resetUpdate({ einstellungen: s, zeit: jetzt, autoMode, felder: ALLE }) };
    return was;
  };
  assert.equal(lauf('2026-12-08T15:00:00Z', 'online'), 'merken');          // Deploy 16:00 Uhr
  assert.equal(s.manualOverride, true, 'bewusst gesetzte Schalter bleiben');
  assert.equal(s.deliveryEnabled, false);
  assert.equal(s.zurueckgesetztAm, '2026-12-08');
  assert.equal(lauf('2026-12-08T23:30:00Z', 'geschlossen'), null);          // 00:30 Uhr
  assert.equal(lauf('2026-12-09T02:59:00Z', 'geschlossen'), null);          // 03:59 Uhr
  assert.equal(lauf('2026-12-09T03:00:00Z', 'geschlossen'), 'reset');       // 04:00 Uhr
  assert.deepEqual([s.manualOverride, s.mode, s.isOpen, s.deliveryEnabled, s.pickupEnabled], [false, 'geschlossen', false, true, true]);
  assert.equal(lauf('2026-12-09T03:01:00Z', 'geschlossen'), null, 'nur einmal je Nacht');
});

test('Reset stellt alles auf Automatik (Liefer-/Abholschalter, Lieferpause, Laden von Hand)', () => {
  const vorher = { mode: 'online', manualOverride: true, isOpen: true, deliveryEnabled: false,
                   deliveryPausedUntil: new Date('2026-12-09T05:00:00Z'), pickupEnabled: false, zurueckgesetztAm: '2026-12-08' };
  const u = T.resetUpdate({ einstellungen: vorher, zeit: zeit('2026-12-09T03:00:00Z'), autoMode: 'geschlossen', felder: ALLE });
  assert.deepEqual(u, { zurueckgesetztAm: '2026-12-09', deliveryEnabled: true, deliveryPausedUntil: null, pickupEnabled: true,
                        manualOverride: false, mode: 'geschlossen', isOpen: false, urlaubBis: null });
  // Läuft der Reset nachgeholt zur Öffnungszeit, gilt der Auto-Modus „online“
  const spaet = T.resetUpdate({ einstellungen: vorher, zeit: zeit('2026-12-09T11:00:00Z'), autoMode: 'online', felder: ALLE });
  assert.equal(spaet.mode, 'online');
  assert.equal(spaet.isOpen, true);
  // Nichts an der Sammlung Availability: das Update kennt nur Settings-Felder
  assert.ok(Object.keys(u).every(k => !/avail|ausverkauft/i.test(k)));
  assert.match(T.resetBericht(vorher, ALLE, zeit('2026-12-09T03:00:00Z')), /Laden von Hand „online“, Lieferung aus, Lieferpause, Abholung aus/);
  assert.equal(T.resetBericht({}, ALLE, zeit('2026-12-09T03:00:00Z')), 'vorher: nichts von Hand');
});

test('Laden ohne Liefer-/Abholschalter: die Felder kommen nicht ins Update', () => {
  const u = T.resetUpdate({ einstellungen: { manualOverride: true, mode: 'online' }, zeit: zeit('2026-12-09T03:00:00Z'), autoMode: 'geschlossen', felder: [] });
  assert.deepEqual(Object.keys(u).sort(), ['isOpen', 'manualOverride', 'mode', 'urlaubBis', 'zurueckgesetztAm']);
  const ohne = T.resetUpdate({ einstellungen: null, zeit: zeit('2026-12-09T03:00:00Z'), autoMode: 'geschlossen' });
  assert.ok(!('deliveryEnabled' in ohne) && !('pickupEnabled' in ohne) && !('deliveryPausedUntil' in ohne));
  // Nur ein Teil der Felder vorhanden
  const teil = T.resetUpdate({ einstellungen: null, zeit: zeit('2026-12-09T03:00:00Z'), autoMode: 'geschlossen', felder: ['pickupEnabled'] });
  assert.equal(teil.pickupEnabled, true);
  assert.ok(!('deliveryEnabled' in teil));
  // schalterFelder aus einem Schema: nur, was es gibt
  const schema = felder => ({ path: f => (felder.includes(f) ? {} : undefined) });
  assert.deepEqual(T.schalterFelder(schema(ALLE)), ALLE);
  assert.deepEqual(T.schalterFelder(schema(['mode', 'manualOverride'])), []);
  assert.deepEqual(T.schalterFelder(null), []);
  // und am echten Schema dieses Ladens
  const mongoose = require('mongoose');
  const echt = new mongoose.Schema({ mode: String, deliveryEnabled: Boolean, deliveryPausedUntil: Date, pickupEnabled: Boolean });
  assert.deepEqual(T.schalterFelder(echt), ALLE);
  assert.deepEqual(T.schalterFelder(new mongoose.Schema({ mode: String })), []);
});

// ─── Neustart: der Stand steht nur in der Datenbank ─────────────────────────
// Speicher im Arbeitsspeicher, wie server.js ihn auf MongoDB baut (tagesresetPruefen).
// Jeder „Prozess“ liest frisch aus dem Speicher und merkt sich selbst nichts.
function speicherImSpeicher(start) {
  const sp = { doc: start ? { ...start } : null, schreibvorgaenge: 0 };
  sp.merken = async tag => { sp.doc = { ...(sp.doc || {}), zurueckgesetztAm: tag }; sp.schreibvorgaenge++; };
  sp.zuruecksetzen = async (alterTag, update) => {
    if (!sp.doc || sp.doc.zurueckgesetztAm !== alterTag) return null;
    sp.doc = { ...sp.doc, ...update }; sp.schreibvorgaenge++;
    return { ...sp.doc };
  };
  // ein Lauf des Minuten-Crons in einem frisch gestarteten Prozess
  sp.cron = (iso, autoMode = 'geschlossen', vorgaben = { deliveryEnabled: true, pickupEnabled: true }) =>
    T.lauf({ einstellungen: sp.doc ? { ...sp.doc } : null, zeit: zeit(iso), autoMode, felder: ALLE, vorgaben, speicher: sp });
  return sp;
}

test('Neustart am selben Betriebstag: kein zweiter Reset, Schalter von heute bleiben', async () => {
  const sp = speicherImSpeicher({ mode: 'online', manualOverride: true, isOpen: true, deliveryEnabled: false, pickupEnabled: true,
                                  deliveryPausedUntil: null, urlaubBis: null, zurueckgesetztAm: '2026-12-08' });
  assert.equal((await sp.cron('2026-12-09T03:00:00Z')).was, 'reset');                 // 04:00 Uhr
  assert.deepEqual([sp.doc.manualOverride, sp.doc.deliveryEnabled, sp.doc.zurueckgesetztAm], [false, true, '2026-12-09']);
  // 12:00 Uhr: der Laden stellt die Lieferung von Hand aus und schließt von Hand
  Object.assign(sp.doc, { deliveryEnabled: false, manualOverride: true, mode: 'geschlossen', isOpen: false });
  const vorher = { ...sp.doc }, schreib = sp.schreibvorgaenge;
  // Neustarts um 12:05, 18:00, 23:59 und 03:59 Uhr (Deploy, Absturz): derselbe Betriebstag
  for (const iso of ['2026-12-09T11:05:00Z', '2026-12-09T17:00:00Z', '2026-12-09T22:59:00Z', '2026-12-10T02:59:00Z']) {
    assert.deepEqual(await sp.cron(iso, 'online'), { was: null, geschrieben: false }, iso);
  }
  assert.deepEqual(sp.doc, vorher, 'nichts angefasst');
  assert.equal(sp.schreibvorgaenge, schreib);
  // die nächste Nacht setzt wieder zurück
  assert.equal((await sp.cron('2026-12-10T03:00:00Z')).was, 'reset');
  assert.deepEqual([sp.doc.manualOverride, sp.doc.mode, sp.doc.deliveryEnabled], [false, 'geschlossen', true]);
});

test('Neustart über 04:00 Uhr hinweg: der erste Lauf danach holt den Reset genau einmal nach', async () => {
  const start = { mode: 'online', manualOverride: true, isOpen: true, deliveryEnabled: false, pickupEnabled: false,
                  deliveryPausedUntil: new Date('2026-12-09T20:00:00Z'), urlaubBis: null, zurueckgesetztAm: '2026-12-08' };
  // Server stand von 03:50 bis 04:10 Uhr still
  const kurz = speicherImSpeicher(start);
  assert.equal((await kurz.cron('2026-12-09T02:50:00Z')).was, null);                  // 03:50 Uhr, letzter Lauf vorher
  const nach = await kurz.cron('2026-12-09T03:10:00Z');                               // 04:10 Uhr, erster Lauf danach
  assert.deepEqual([nach.was, nach.geschrieben], ['reset', true]);
  assert.deepEqual([kurz.doc.manualOverride, kurz.doc.mode, kurz.doc.deliveryEnabled, kurz.doc.pickupEnabled, kurz.doc.deliveryPausedUntil],
                   [false, 'geschlossen', true, true, null]);
  assert.equal((await kurz.cron('2026-12-09T03:11:00Z')).was, null, 'nur einmal');
  // Server lag drei Tage still und startet mittags: ein Reset, Modus nach der Uhrzeit von jetzt
  const lang = speicherImSpeicher(start);
  const spaet = await lang.cron('2026-12-11T11:30:00Z', 'online');                    // 12:30 Uhr am 11.12.
  assert.equal(spaet.was, 'reset');
  assert.deepEqual([lang.doc.zurueckgesetztAm, lang.doc.mode, lang.doc.isOpen, lang.doc.manualOverride], ['2026-12-11', 'online', true, false]);
  assert.equal(lang.schreibvorgaenge, 1);
  assert.equal((await lang.cron('2026-12-11T11:31:00Z', 'online')).was, null);
});

test('Erster Start nach dem Deploy (Feld fehlt) und Neustart gleich danach: nur merken, nichts kippt', async () => {
  // Eintrag von vor dem Deploy: ohne zurueckgesetztAm und ohne urlaubBis
  const alt = { mode: 'geschlossen', manualOverride: true, isOpen: false, deliveryEnabled: false, pickupEnabled: true, deliveryPausedUntil: null };
  const sp = speicherImSpeicher(alt);
  assert.deepEqual(await sp.cron('2026-12-08T15:00:00Z', 'online'), { was: 'merken', geschrieben: true });   // 16:00 Uhr
  assert.deepEqual(sp.doc, { ...alt, zurueckgesetztAm: '2026-12-08' }, 'nur der Betriebstag kommt dazu');
  assert.equal((await sp.cron('2026-12-08T15:01:00Z', 'online')).was, null, 'Neustart eine Minute später');
  // Deploy nachts um 02:00 Uhr: gemerkt wird der Betriebstag (Vortag), um 04:00 Uhr folgt der erste Reset
  const nachts = speicherImSpeicher(alt);
  await nachts.cron('2026-12-09T01:00:00Z');
  assert.equal(nachts.doc.zurueckgesetztAm, '2026-12-08');
  assert.equal(nachts.doc.manualOverride, true);
  assert.equal((await nachts.cron('2026-12-09T03:00:00Z')).was, 'reset');
  assert.equal(nachts.doc.manualOverride, false);
  // Ganz ohne Eintrag (leere Datenbank): merken legt ihn an
  const leer = speicherImSpeicher(null);
  assert.equal((await leer.cron('2026-12-08T15:00:00Z')).was, 'merken');
  assert.deepEqual(leer.doc, { zurueckgesetztAm: '2026-12-08' });
});

test('Zwei Instanzen zur selben Minute (Neustart mit Überlappung): nur eine setzt zurück', async () => {
  const sp = speicherImSpeicher({ mode: 'online', manualOverride: true, isOpen: true, deliveryEnabled: false, pickupEnabled: true,
                                  deliveryPausedUntil: null, urlaubBis: null, zurueckgesetztAm: '2026-12-08' });
  const gelesen = { ...sp.doc };                    // beide haben denselben alten Stand gelesen
  const o = { einstellungen: gelesen, zeit: zeit('2026-12-09T03:00:00Z'), autoMode: 'geschlossen', felder: ALLE, speicher: sp };
  const erste = await T.lauf(o);
  // dazwischen stellt der Laden etwas von Hand um – die zweite Instanz darf das nicht überschreiben
  sp.doc.deliveryEnabled = false;
  const zweite = await T.lauf(o);
  assert.deepEqual([erste.was, erste.geschrieben], ['reset', true]);
  assert.deepEqual([zweite.was, zweite.geschrieben], ['reset', false]);
  assert.equal(sp.doc.deliveryEnabled, false);
  assert.equal(sp.schreibvorgaenge, 1);
});

test('Neustart im Urlaub: Urlaub bleibt über Neustarts und Resets, endet nach dem Enddatum', async () => {
  const sp = speicherImSpeicher({ mode: 'geschlossen', manualOverride: true, isOpen: false, deliveryEnabled: true, pickupEnabled: true,
                                  deliveryPausedUntil: null, urlaubBis: '2026-12-27', zurueckgesetztAm: '2026-12-24' });
  // Server stand vom 24. bis 26.12. still, Neustart mittags zur Öffnungszeit
  assert.equal((await sp.cron('2026-12-26T11:00:00Z', 'online')).was, 'reset');
  assert.deepEqual([sp.doc.manualOverride, sp.doc.mode, sp.doc.isOpen, sp.doc.urlaubBis], [true, 'geschlossen', false, '2026-12-27']);
  assert.equal((await sp.cron('2026-12-26T12:00:00Z', 'online')).was, null);
  // letzter Urlaubstag (27.12.), Neustart um 20:00 Uhr: weiter zu
  await sp.cron('2026-12-27T03:00:00Z');
  assert.equal((await sp.cron('2026-12-27T19:00:00Z', 'online')).was, null);
  assert.deepEqual([sp.doc.manualOverride, sp.doc.mode, sp.doc.urlaubBis], [true, 'geschlossen', '2026-12-27']);
  // 28.12., 04:00 Uhr: Urlaub vorbei, Automatik
  assert.equal((await sp.cron('2026-12-28T03:00:00Z')).was, 'reset');
  assert.deepEqual([sp.doc.manualOverride, sp.doc.mode, sp.doc.urlaubBis], [false, 'geschlossen', null]);
  // und der Laden öffnet danach nach Uhrzeit
  const z = Vorbestellung.bestellZustand({ settings: sp.doc, jetzt: zeit('2026-12-28T11:00:00Z') });   // Mo. 12:00 Uhr
  assert.deepEqual([z.bestellbar, z.sofort, z.manuell], [true, true, false]);
});

// ─── Bestehende Standardwerte ───────────────────────────────────────────────
// Das Settings-Schema, wie es in server.js steht (ohne den Server zu starten)
function echtesSchema() {
  const mongoose = require('mongoose');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const m = /const settingsSchema = (new mongoose\.Schema\(\{[\s\S]*?\n\}\));/.exec(server);
  assert.ok(m, 'settingsSchema in server.js gefunden');
  return new Function('mongoose', `return ${m[1]};`)(mongoose);
}

test('Standardwerte Ahaus: regulär Lieferung und Abholung, keine Pause – genau dahin geht der Reset', () => {
  const schema = echtesSchema();
  assert.deepEqual(T.schalterFelder(schema), ALLE);
  assert.deepEqual(T.schalterVorgaben(schema), { deliveryEnabled: true, pickupEnabled: true });
  // die bisherigen Standardwerte des Schemas sind unverändert
  const std = f => schema.path(f).defaultValue;
  assert.deepEqual([std('mode'), std('manualOverride'), std('isOpen'), std('deliveryEnabled'), std('deliveryPausedUntil'), std('pickupEnabled')],
                   ['online', false, true, true, null, true]);
  assert.deepEqual([std('zurueckgesetztAm'), std('urlaubBis')], [null, null], 'neue Felder: leer');
  // passt zu den Stammdaten: Abholung an, Lieferung nach Fahrstrecke
  const stamm = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'stammdaten.json'), 'utf8'));
  assert.equal(stamm.abholung, true);
  assert.match(stamm.lieferorte, /Lieferung nach Fahrstrecke/);
  // server.js gibt genau diese Vorgaben an den Reset
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /const TAGESRESET_VORGABEN = Tagesreset\.schalterVorgaben\(settingsSchema\);/);
  assert.match(server, /Tagesreset\.lauf\(\{\s*einstellungen: s, zeit: jetzt, autoMode: calcAutoMode\(\), felder: TAGESRESET_FELDER, vorgaben: TAGESRESET_VORGABEN,/);
  const u = T.resetUpdate({ einstellungen: { manualOverride: true, mode: 'online', deliveryEnabled: false, pickupEnabled: false,
                                             deliveryPausedUntil: new Date('2026-12-09T20:00:00Z'), zurueckgesetztAm: '2026-12-08' },
                            zeit: zeit('2026-12-09T03:00:00Z'), autoMode: 'geschlossen', felder: T.schalterFelder(schema), vorgaben: T.schalterVorgaben(schema) });
  assert.deepEqual([u.deliveryEnabled, u.pickupEnabled, u.deliveryPausedUntil], [true, true, null]);
  // Für Gäste nach dem Reset: zur Öffnungszeit beides sofort bestellbar
  const z = Vorbestellung.bestellZustand({ settings: u, jetzt: zeit('2026-12-09T11:00:00Z') });   // Mi. 12:00 Uhr
  assert.deepEqual([z.sofort, z.lieferung, z.abholung, z.manuell], [true, true, true, false]);
});

test('Standardwerte: Laden, der eine Bestellart regulär nicht anbietet, bekommt sie nachts nicht eingeschaltet', () => {
  const mongoose = require('mongoose');
  const nurAbholung = new mongoose.Schema({ deliveryEnabled: { type: Boolean, default: false }, deliveryPausedUntil: { type: Date, default: null },
                                            pickupEnabled: { type: Boolean, default: true } });
  assert.deepEqual(T.schalterVorgaben(nurAbholung), { deliveryEnabled: false, pickupEnabled: true });
  // der Laden hatte für einen Abend die Lieferung von Hand eingeschaltet und die Abholung aus
  const u = T.resetUpdate({ einstellungen: { deliveryEnabled: true, pickupEnabled: false, zurueckgesetztAm: '2026-12-08' }, zeit: zeit('2026-12-09T03:00:00Z'),
                            autoMode: 'geschlossen', felder: ALLE, vorgaben: T.schalterVorgaben(nurAbholung) });
  assert.deepEqual([u.deliveryEnabled, u.pickupEnabled, u.deliveryPausedUntil], [false, true, null]);
  assert.match(T.resetBericht({ deliveryEnabled: true, pickupEnabled: false }, ALLE, zeit('2026-12-09T03:00:00Z'), T.schalterVorgaben(nurAbholung)),
               /^vorher: Lieferung an, Abholung aus$/);
  // Ohne Standardwert im Schema und ohne Angabe: an (wie vorbestellung.js mit !== false)
  assert.deepEqual(T.schalterVorgaben(new mongoose.Schema({ deliveryEnabled: Boolean, pickupEnabled: Boolean })), { deliveryEnabled: true, pickupEnabled: true });
  assert.deepEqual(T.schalterVorgaben(new mongoose.Schema({ mode: String })), {});
  assert.deepEqual(T.schalterVorgaben(null), {});
  for (const v of [undefined, null, {}, 'kaputt']) {
    const ohne = T.resetUpdate({ einstellungen: null, zeit: zeit('2026-12-09T03:00:00Z'), autoMode: 'geschlossen', felder: ALLE, vorgaben: v });
    assert.deepEqual([ohne.deliveryEnabled, ohne.pickupEnabled], [true, true], String(v));
  }
});

test('Standardwerte: steht nichts von Hand, ändert der Reset für Gäste nichts', () => {
  // Eintrag im Normalzustand, zu jeder Tageszeit: Zustand vor und nach dem Reset gleich
  for (const [iso, autoMode] of [['2026-12-09T03:00:00Z', 'geschlossen'], ['2026-12-09T11:00:00Z', 'online'], ['2026-12-09T21:30:00Z', 'geschlossen']]) {
    const jetzt = zeit(iso);
    const vorher = { mode: autoMode, manualOverride: false, isOpen: autoMode === 'online', deliveryEnabled: true, deliveryPausedUntil: null,
                     pickupEnabled: true, urlaubBis: null, zurueckgesetztAm: '2026-12-08' };
    const u = T.resetUpdate({ einstellungen: vorher, zeit: jetzt, autoMode, felder: ALLE, vorgaben: { deliveryEnabled: true, pickupEnabled: true } });
    const nachher = { ...vorher, ...u };
    assert.deepEqual({ ...nachher, zurueckgesetztAm: null }, { ...vorher, zurueckgesetztAm: null }, `${iso}: nur der Betriebstag ändert sich`);
    assert.deepEqual(Vorbestellung.bestellZustand({ settings: nachher, jetzt }), Vorbestellung.bestellZustand({ settings: vorher, jetzt }));
    assert.deepEqual(Vorbestellung.schalterStand(nachher, jetzt), { deliveryEnabled: true, deliveryPausedUntil: null, pickupEnabled: true });
  }
  // Ausverkauft (Sammlung Availability) kennt das Modul gar nicht
  const quelle = fs.readFileSync(path.join(__dirname, '..', 'tagesreset.js'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(quelle, /Availability|available|itemName/);
});

test('Urlaub übersteht den Reset und endet am Tag nach urlaubBis von selbst', () => {
  let s = { mode: 'geschlossen', manualOverride: true, isOpen: false, urlaubBis: '2026-12-27', zurueckgesetztAm: '2026-12-20',
            deliveryEnabled: false, pickupEnabled: true };
  const nacht = (iso, autoMode = 'geschlossen') => {
    const jetzt = zeit(iso);
    if (T.faellig(s, jetzt) === 'reset') s = { ...s, ...T.resetUpdate({ einstellungen: s, zeit: jetzt, autoMode, felder: ALLE }) };
  };
  nacht('2026-12-21T03:00:00Z');
  assert.deepEqual([s.manualOverride, s.mode, s.isOpen, s.urlaubBis], [true, 'geschlossen', false, '2026-12-27']);
  assert.equal(s.deliveryEnabled, true, 'Liefer-/Abholschalter gehen trotzdem zurück');
  nacht('2026-12-27T03:00:00Z');                    // letzter Urlaubstag
  assert.equal(s.urlaubBis, '2026-12-27');
  assert.equal(s.manualOverride, true);
  assert.equal(T.urlaubAktiv(s.urlaubBis, zeit('2026-12-27T22:59:00Z')), true);    // 23:59 Uhr am 27.
  assert.equal(T.urlaubAktiv(s.urlaubBis, zeit('2026-12-27T23:00:00Z')), false);   // 00:00 Uhr am 28.
  nacht('2026-12-28T03:00:00Z');                    // 04:00 Uhr am 28.: Urlaub vorbei
  assert.deepEqual([s.manualOverride, s.mode, s.urlaubBis], [false, 'geschlossen', null]);
  assert.match(T.resetBericht({ urlaubBis: '2026-12-27' }, ALLE, zeit('2026-12-28T03:00:00Z')), /Urlaub bis 2026-12-27 beendet/);
  assert.match(T.resetBericht({ urlaubBis: '2026-12-27' }, ALLE, zeit('2026-12-21T03:00:00Z')), /Urlaub bis 2026-12-27 bleibt/);
  // Kaputter Wert gilt nicht als Urlaub
  for (const w of [null, undefined, '', '27.12.2026', '2026-02-30', 20261227]) assert.equal(T.urlaubAktiv(w, zeit('2026-12-21T12:00:00Z')), false, String(w));
});

test('Urlaub heißt für Gäste: nichts bestellbar, auch keine Vorbestellung', () => {
  const u = T.urlaubUpdate('2026-12-27', { zeit: zeit('2026-12-20T12:00:00Z'), autoMode: 'online' });
  assert.equal(u.ok, true);
  // Sonntag 20.12., 13:00 Uhr (geöffnet laut Uhrzeit) und Montag 22.12., 08:00 Uhr (zu laut Uhrzeit)
  for (const iso of ['2026-12-20T13:00:00Z', '2026-12-22T07:00:00Z']) {
    const z = Vorbestellung.bestellZustand({ settings: u.update, jetzt: zeit(iso) });
    assert.equal(z.bestellbar, false, iso);
    assert.equal(z.vorbestellung, false, iso);
    assert.equal(z.manuell, true, iso);
    const r = Vorbestellung.pruefeBestellzeit({ body: { mode: 'abholung', wunschzeit: '2026-12-29T12:00:00.000Z' }, zustand: z, jetzt: zeit(iso) });
    assert.ok(r.fehler, 'Vorbestellung wird abgelehnt');
  }
});

test('Eingabeprüfung „geschlossen bis“', () => {
  const jetzt = zeit('2026-12-08T12:00:00Z');
  assert.deepEqual(T.urlaubPruefen('2026-12-08', jetzt), { ok: true, bis: '2026-12-08' }, 'heute geht');
  assert.deepEqual(T.urlaubPruefen(' 2026-12-24 ', jetzt), { ok: true, bis: '2026-12-24' });
  assert.deepEqual(T.urlaubPruefen('2027-02-06', jetzt), { ok: true, bis: '2027-02-06' }, 'genau 60 Tage');
  const fehler = {
    '2027-02-07': /60 Tage.*2027-02-06/,
    '2026-12-07': /Vergangenheit/,
    '2026-02-30': /gibt es nicht/,
    '2026-13-01': /gibt es nicht/,
    '24.12.2026': /JJJJ-MM-TT/,
    '2026-12-8': /JJJJ-MM-TT/,
    '': /JJJJ-MM-TT/,
  };
  for (const [w, m] of Object.entries(fehler)) {
    const r = T.urlaubPruefen(w, jetzt);
    assert.equal(r.ok, false, w);
    assert.match(r.meldung, m, w);
  }
  for (const w of [null, undefined, 20261224, {}, ['2026-12-24']]) assert.equal(T.urlaubPruefen(w, jetzt).ok, false, String(w));
  // 00:30 Uhr am 09.12. (Berlin) ist „heute“ schon der 09.: der 08. ist Vergangenheit
  assert.equal(T.urlaubPruefen('2026-12-08', zeit('2026-12-08T23:30:00Z')).ok, false);
});

test('urlaubUpdate und statusUrlaub: setzen, beenden, Handeingriff beendet den Urlaub', () => {
  const o = { zeit: zeit('2026-12-08T12:00:00Z'), autoMode: 'online' };
  assert.deepEqual(T.urlaubUpdate('2026-12-24', o).update, { urlaubBis: '2026-12-24', manualOverride: true, mode: 'geschlossen', isOpen: false });
  for (const w of [null, '']) {
    assert.deepEqual(T.urlaubUpdate(w, o).update, { urlaubBis: null, manualOverride: false, mode: 'online', isOpen: true });
  }
  assert.deepEqual(T.urlaubUpdate(null, { ...o, autoMode: 'geschlossen' }).update.isOpen, false);
  assert.equal(T.urlaubUpdate('2020-01-01', o).ok, false);
  // PATCH /api/admin/status
  assert.deepEqual(T.statusUrlaub({ urlaubBis: '2026-12-24' }, o).update.urlaubBis, '2026-12-24');
  assert.equal(T.statusUrlaub({ urlaubBis: 'morgen' }, o).ok, false);
  // urlaubBis hat Vorrang vor mode/manualOverride im selben Rumpf
  assert.deepEqual(T.statusUrlaub({ mode: 'online', manualOverride: true, urlaubBis: '2026-12-24' }, o).update.mode, 'geschlossen');
  // Handeingriff ohne urlaubBis: Urlaub endet
  assert.deepEqual(T.statusUrlaub({ mode: 'online', manualOverride: true }, o).update, { urlaubBis: null });
  assert.deepEqual(T.statusUrlaub({ manualOverride: false }, o).update, { urlaubBis: null });
  // Nur Liefer-/Abholschalter: Urlaub bleibt
  assert.deepEqual(T.statusUrlaub({ deliveryEnabled: false }, o).update, {});
  assert.deepEqual(T.statusUrlaub({ pickupEnabled: true, deliveryPauseMinutes: 30 }, o).update, {});
  assert.deepEqual(T.statusUrlaub(undefined, o).update, {});
});

test('Einbau in server.js: Schema, Cron vor manualOverride, Status-Routen (Marker TAGESRESET)', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /zurueckgesetztAm:\s*\{ type: String, default: null \}/);
  assert.match(server, /urlaubBis:\s*\{ type: String, default: null \}/);
  assert.match(server, /const TAGESRESET_FELDER = Tagesreset\.schalterFelder\(settingsSchema\);/);
  assert.ok((server.match(/\/\/ TAGESRESET/g) || []).length >= 6, 'Marker an den Einbaustellen');
  // Im Minuten-Cron: Tagesreset vor der manualOverride-Prüfung, eigener try/catch
  const cron = /cron\.schedule\('\* \* \* \* \*', async \(\) => \{([\s\S]*?)\n\}\);/.exec(server.slice(server.indexOf('async function tagesresetPruefen')));
  assert.ok(cron, 'Minuten-Cron nach tagesresetPruefen');
  const rumpf = cron[1];
  assert.ok(rumpf.indexOf('tagesresetPruefen(') > -1);
  assert.ok(rumpf.indexOf('tagesresetPruefen(') < rumpf.indexOf('s.manualOverride) return'));
  assert.match(rumpf, /try \{ if \(await tagesresetPruefen\(s, new Date\(\)\)\) return; \}\s*catch \(e\)/);
  assert.equal((server.match(/cron\.schedule\('\* \* \* \* \*'/g) || []).length, 2, 'kein neuer Cron (Auto-Status und Auto-Annahme wie bisher)');
  // PATCH: Urlaub vor dem isOpen-Abgleich und vor dem Schreiben, 400 bei falscher Eingabe
  const patch = server.slice(server.indexOf("app.patch('/api/admin/status'"), server.indexOf("app.get('/api/admin/status'"));
  assert.ok(patch.indexOf('Tagesreset.statusUrlaub(req.body') < patch.indexOf("update.isOpen = update.mode === 'online'"));
  assert.ok(patch.indexOf('Tagesreset.statusUrlaub(req.body') < patch.indexOf('findByIdAndUpdate'));
  assert.match(patch, /status\(400\)\.json\(\{ message: urlaub\.meldung \}\)/);
  assert.match(patch, /urlaubBis: s\.urlaubBis \|\| null/);
  // GET-Routen liefern urlaubBis, öffentlich nur, solange der Urlaub gilt
  const adminGet = server.slice(server.indexOf("app.get('/api/admin/status'"), server.indexOf("app.get('/api/availability'"));
  assert.match(adminGet, /urlaubBis: \(s && s\.urlaubBis\) \|\| null/);
  const oeffentlich = server.slice(server.indexOf("app.get('/api/status'"), server.indexOf("app.get('/api/zeiten'"));
  assert.match(oeffentlich, /Tagesreset\.urlaubAktiv\(s\.urlaubBis, new Date\(\)\) \? s\.urlaubBis : null/);
  // Availability (ausverkauft) bleibt unberührt
  const reset = server.slice(server.indexOf('async function tagesresetPruefen'), server.indexOf("cron.schedule('* * * * *'", server.indexOf('async function tagesresetPruefen')));
  assert.doesNotMatch(reset, /Availability/);
});

test('Bestellseite: „Betriebsferien bis TT.MM.JJJJ“ im Hinweis „von Hand geschlossen“', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /const ub = \/\^\(\\d\{4\}\)-\(\\d\{2\}\)-\(\\d\{2\}\)\$\/\.exec\(statusData\.urlaubBis \|\| ''\);/);
  assert.match(html, /'Betriebsferien bis ' \+ ub\[3\] \+ '\.' \+ ub\[2\] \+ '\.' \+ ub\[1\]/);
  assert.match(html, /showClosedBanner\(art, ferien\);/);
  assert.match(html, /Online-Bestellungen sind gerade nicht möglich\.' \+ \(zusatz \? ' ' \+ zusatz : ''\) \+ '<\/span>'/);
});
