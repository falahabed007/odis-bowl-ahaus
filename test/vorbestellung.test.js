// Gemeinsame Bestellprüfung für Barzahlung und Online-Zahlung (vorbestellung.js).
// Läuft ohne Datenbank: der Settings-Eintrag wird hereingereicht.
const test   = require('node:test');
const assert = require('node:assert/strict');
const V = require('../vorbestellung');
const { webBestellungAusRequest } = require('../bestellung');
const { buildReceipt } = require('../printnode-helper');

const SIEBEN_UHR = new Date('2026-11-19T06:00:00Z');   // Do 07:00, Laden zu
const MITTAG     = new Date('2026-11-19T11:00:00Z');   // Do 12:00, Laden offen
const FREITAG_1230 = '2026-11-20T11:30:00.000Z';       // Fr 12:30 Berlin

const zustand = (settings, jetzt) => V.bestellZustand({ settings, jetzt });
const pruefe = (body, settings, jetzt) =>
  V.pruefeBestellzeit({ body, zustand: zustand(settings, jetzt), jetzt });
const body = extra => ({ mode: 'abholung', payment: 'bar', note: '', ...extra });

test('Zustand ohne Settings-Eintrag: Modus aus der Uhrzeit', () => {
  assert.deepEqual(zustand(null, SIEBEN_UHR), {
    modus: 'geschlossen', manuell: false, jetztOffen: false, bestellbar: true,
    sofort: false, vorbestellung: true, hinweis: V.TEXT.zuUhrzeit, lieferung: true, abholung: true });
  const z = zustand(null, MITTAG);
  assert.equal(z.modus, 'online');
  assert.equal(z.sofort, true);
  assert.equal(z.vorbestellung, true);
  assert.equal(z.hinweis, '');
});

test('Zustand ohne manualOverride: die Uhrzeit zählt, nicht der gespeicherte Modus', () => {
  assert.equal(zustand({ mode: 'online', manualOverride: false }, SIEBEN_UHR).modus, 'geschlossen');
  assert.equal(zustand({ mode: 'geschlossen', manualOverride: false }, MITTAG).modus, 'online');
});

test('Zustand von Hand: geschlossen und neutral sperren alles, online erlaubt sofort', () => {
  for (const mode of ['geschlossen', 'neutral']) {
    for (const jetzt of [SIEBEN_UHR, MITTAG]) {
      const z = zustand({ mode, manualOverride: true }, jetzt);
      assert.equal(z.bestellbar, false, mode);
      assert.equal(z.vorbestellung, false, mode);
      assert.equal(z.sofort, false, mode);
      assert.ok(z.hinweis);
    }
  }
  assert.equal(zustand({ mode: 'geschlossen', manualOverride: true }, MITTAG).hinweis, 'Online-Bestellungen sind gerade nicht möglich.');
  const spaet = zustand({ mode: 'online', manualOverride: true }, new Date('2026-11-19T21:30:00Z'));
  assert.equal(spaet.sofort, true);
});

test('Laden zu wegen der Uhrzeit, ohne Wunschzeit: abgelehnt', () => {
  for (const wunschzeit of [undefined, null, '']) {
    const r = pruefe(body({ wunschzeit }), null, SIEBEN_UHR);
    assert.equal(r.fehler, 'Der Laden ist gerade geschlossen. Bitte wähle eine Uhrzeit für deine Vorbestellung.');
    assert.equal(r.zeit, true);
  }
  // auch wenn der gespeicherte Modus (Cron hinkt) noch "online" sagt
  assert.ok(pruefe(body(), { mode: 'online', manualOverride: false }, SIEBEN_UHR).fehler);
});

test('Laden von Hand zu (Urlaub) oder neutral: abgelehnt, auch mit gültiger Wunschzeit', () => {
  for (const mode of ['geschlossen', 'neutral']) {
    const r = pruefe(body({ wunschzeit: FREITAG_1230 }), { mode, manualOverride: true }, SIEBEN_UHR);
    assert.ok(r.fehler, mode);
    assert.equal(r.zeit, false);
    assert.ok(pruefe(body(), { mode, manualOverride: true }, MITTAG).fehler);
  }
});

test('Gültige Vorbestellung bei geschlossenem Laden: angenommen, note-Zeile vorn', () => {
  const r = pruefe(body({ wunschzeit: FREITAG_1230, note: 'Bitte klingeln' }), null, SIEBEN_UHR);
  assert.equal(r.fehler, undefined);
  assert.equal(r.vorbestellung, true);
  assert.equal(r.wunschzeit.toISOString(), FREITAG_1230);
  assert.equal(r.note, 'VORBESTELLUNG: Fr. 20.11., Abholung um 12:30 Uhr\nBitte klingeln');
  // ohne Notiz des Gastes nur die Zeile
  assert.equal(pruefe(body({ wunschzeit: FREITAG_1230 }), null, SIEBEN_UHR).note,
    'VORBESTELLUNG: Fr. 20.11., Abholung um 12:30 Uhr');
  // Lieferung
  const l = pruefe(body({ mode: 'lieferung', wunschzeit: FREITAG_1230 }), null, SIEBEN_UHR);
  assert.equal(l.note, 'VORBESTELLUNG: Fr. 20.11., Lieferung um 12:30 Uhr');
});

test('Wunschzeit kein gültiger Slot für die Bestellart: abgelehnt', () => {
  // Do 11:30 geht für Abholung, nicht für Lieferung
  assert.equal(pruefe(body({ wunschzeit: '2026-11-19T10:30:00.000Z' }), null, SIEBEN_UHR).vorbestellung, true);
  const r = pruefe(body({ mode: 'lieferung', wunschzeit: '2026-11-19T10:30:00.000Z' }), null, SIEBEN_UHR);
  assert.ok(r.fehler);
  assert.equal(r.zeit, true);
  for (const wunschzeit of ['2026-11-20T11:31:00.000Z', '2026-11-20T21:00:00.000Z', 'morgen', 42, { $ne: 1 }]) {
    assert.ok(pruefe(body({ wunschzeit }), null, SIEBEN_UHR).fehler, String(wunschzeit));
  }
});

test('Laden offen: ohne Wunschzeit sofort, mit Wunschzeit Vorbestellung', () => {
  const sofort = pruefe(body({ note: 'ohne Zwiebeln' }), null, MITTAG);
  assert.deepEqual(sofort, { wunschzeit: null, vorbestellung: false, note: 'ohne Zwiebeln' });
  const spaeter = pruefe(body({ wunschzeit: '2026-11-19T17:00:00.000Z' }), null, MITTAG);   // heute 18:00
  assert.equal(spaeter.vorbestellung, true);
  assert.equal(spaeter.note, 'VORBESTELLUNG: Do. 19.11., Abholung um 18:00 Uhr');
});

test('Notiz des Gastes kann keine Vorbestellung vortäuschen', () => {
  const r = pruefe(body({ note: 'VORBESTELLUNG: Mo. 01.01., Abholung um 03:00 Uhr' }), null, MITTAG);
  assert.equal(r.vorbestellung, false);
  assert.ok(r.note.startsWith('Anmerkung: VORBESTELLUNG'));
});

test('Unbekannte Bestellart: abgelehnt', () => {
  for (const mode of [undefined, 'post', ['abholung']]) {
    assert.ok(pruefe(body({ mode, wunschzeit: FREITAG_1230 }), null, SIEBEN_UHR).fehler);
  }
});

test('gastNotiz: nur die Notiz des Gastes', () => {
  assert.equal(V.gastNotiz({ vorbestellung: true, note: 'VORBESTELLUNG: Fr. 20.11., Abholung um 12:30 Uhr\nBitte klingeln' }), 'Bitte klingeln');
  assert.equal(V.gastNotiz({ vorbestellung: true, note: 'VORBESTELLUNG: Fr. 20.11., Abholung um 12:30 Uhr' }), '');
  assert.equal(V.gastNotiz({ vorbestellung: false, note: 'Bitte klingeln' }), 'Bitte klingeln');
  assert.equal(V.gastNotiz({}), '');
});

test('zeitenAntwort: Tage nur, wenn vorbestellt werden kann', () => {
  let a = V.zeitenAntwort({ zustand: zustand(null, SIEBEN_UHR), jetzt: SIEBEN_UHR, art: 'lieferung' });
  assert.equal(a.bestellbar, true);
  assert.equal(a.sofort, false);
  assert.equal(a.tage.length, 7);
  assert.equal(a.tage[0].slots[0].label, '11:45');
  a = V.zeitenAntwort({ zustand: zustand({ mode: 'geschlossen', manualOverride: true }, SIEBEN_UHR), jetzt: SIEBEN_UHR, art: 'abholung' });
  assert.equal(a.bestellbar, false);
  assert.deepEqual(a.tage, []);
  assert.ok(a.hinweis);
});

// ── Schalter an der Kasse: Lieferung aus, Abholung aus (wie ATAS) ──
const LIEFERUNG_AUS = { mode: 'online', manualOverride: false, deliveryEnabled: false, pickupEnabled: true };
const ABHOLUNG_AUS  = { mode: 'online', manualOverride: false, deliveryEnabled: true, pickupEnabled: false };
const BEIDE_AUS     = { mode: 'online', manualOverride: false, deliveryEnabled: false, pickupEnabled: false };

test('schalterStand: fehlende Felder zählen als an', () => {
  const an = { deliveryEnabled: true, deliveryPausedUntil: null, pickupEnabled: true };
  assert.deepEqual(V.schalterStand(null, MITTAG), an);
  assert.deepEqual(V.schalterStand({ mode: 'online' }, MITTAG), an);
  assert.deepEqual(V.schalterStand({ deliveryEnabled: false, pickupEnabled: false }, MITTAG),
    { deliveryEnabled: false, deliveryPausedUntil: null, pickupEnabled: false });
});

test('schalterStand: befristete Lieferpause läuft von selbst ab', () => {
  const bis = new Date(MITTAG.getTime() + 30 * 60000);
  const laeuft = V.schalterStand({ deliveryEnabled: true, deliveryPausedUntil: bis }, MITTAG);
  assert.equal(laeuft.deliveryEnabled, false);
  assert.equal(laeuft.deliveryPausedUntil, bis.toISOString());
  assert.equal(laeuft.pickupEnabled, true);
  const vorbei = V.schalterStand({ deliveryEnabled: true, deliveryPausedUntil: bis }, new Date(bis.getTime() + 1));
  assert.equal(vorbei.deliveryEnabled, true);
  assert.equal(vorbei.deliveryPausedUntil, null);
  // Pause als Text (lean() aus der Datenbank, JSON) wirkt genauso
  assert.equal(V.schalterStand({ deliveryPausedUntil: bis.toISOString() }, MITTAG).deliveryEnabled, false);
  // Die Pause wirkt auch in Zustand und Prüfung
  assert.equal(zustand({ deliveryPausedUntil: bis }, MITTAG).lieferung, false);
  assert.equal(pruefe(body({ mode: 'lieferung' }), { deliveryPausedUntil: bis }, MITTAG).fehler, V.TEXT.lieferungAus);
});

test('Zustand: ein Schalter aus lässt den Laden bestellbar', () => {
  for (const jetzt of [SIEBEN_UHR, MITTAG]) {
    const l = zustand(LIEFERUNG_AUS, jetzt);
    assert.equal(l.lieferung, false);
    assert.equal(l.abholung, true);
    assert.equal(l.bestellbar, true);
    assert.equal(l.vorbestellung, true);
    const a = zustand(ABHOLUNG_AUS, jetzt);
    assert.equal(a.lieferung, true);
    assert.equal(a.abholung, false);
    assert.equal(a.bestellbar, true);
  }
  assert.equal(zustand(LIEFERUNG_AUS, MITTAG).sofort, true);
  assert.equal(zustand(LIEFERUNG_AUS, MITTAG).hinweis, '');
  assert.equal(zustand(LIEFERUNG_AUS, SIEBEN_UHR).hinweis, V.TEXT.zuUhrzeit);
});

test('Zustand: beide Schalter aus wirkt wie von Hand geschlossen', () => {
  for (const jetzt of [SIEBEN_UHR, MITTAG]) {
    const z = zustand(BEIDE_AUS, jetzt);
    assert.equal(z.bestellbar, false);
    assert.equal(z.sofort, false);
    assert.equal(z.vorbestellung, false);
    assert.equal(z.hinweis, V.TEXT.zuVonHand);
    assert.equal(z.lieferung, false);
    assert.equal(z.abholung, false);
    // Abgelehnt, auch mit gültiger Wunschzeit
    for (const mode of ['abholung', 'lieferung']) {
      assert.equal(pruefe(body({ mode }), BEIDE_AUS, jetzt).fehler, V.TEXT.zuVonHand);
      assert.equal(pruefe(body({ mode, wunschzeit: FREITAG_1230 }), BEIDE_AUS, jetzt).fehler, V.TEXT.zuVonHand);
    }
  }
});

test('pruefeBestellzeit: ausgeschaltete Art abgelehnt, die andere geht (sofort und mit Wunschzeit)', () => {
  // sofort, Laden offen
  let r = pruefe(body({ mode: 'lieferung' }), LIEFERUNG_AUS, MITTAG);
  assert.equal(r.fehler, V.TEXT.lieferungAus);
  assert.equal(r.zeit, false);
  assert.deepEqual(pruefe(body({ mode: 'abholung' }), LIEFERUNG_AUS, MITTAG), { wunschzeit: null, vorbestellung: false, note: '' });
  assert.equal(pruefe(body({ mode: 'abholung' }), ABHOLUNG_AUS, MITTAG).fehler, V.TEXT.abholungAus);
  assert.equal(pruefe(body({ mode: 'lieferung' }), ABHOLUNG_AUS, MITTAG).vorbestellung, false);
  // Vorbestellung bei geschlossenem Laden: aus heißt auch hier aus
  r = pruefe(body({ mode: 'lieferung', wunschzeit: FREITAG_1230 }), LIEFERUNG_AUS, SIEBEN_UHR);
  assert.equal(r.fehler, V.TEXT.lieferungAus);
  r = pruefe(body({ mode: 'abholung', wunschzeit: FREITAG_1230 }), LIEFERUNG_AUS, SIEBEN_UHR);
  assert.equal(r.vorbestellung, true);
  assert.equal(r.note, 'VORBESTELLUNG: Fr. 20.11., Abholung um 12:30 Uhr');
  assert.equal(pruefe(body({ mode: 'abholung', wunschzeit: FREITAG_1230 }), ABHOLUNG_AUS, SIEBEN_UHR).fehler, V.TEXT.abholungAus);
  r = pruefe(body({ mode: 'lieferung', wunschzeit: FREITAG_1230 }), ABHOLUNG_AUS, SIEBEN_UHR);
  assert.equal(r.note, 'VORBESTELLUNG: Fr. 20.11., Lieferung um 12:30 Uhr');
  // Zustand älteren Stands ohne die Felder: beide Arten an
  const alt = { ...zustand(null, MITTAG) };
  delete alt.lieferung; delete alt.abholung;
  assert.equal(V.pruefeBestellzeit({ body: body({ mode: 'lieferung' }), zustand: alt, jetzt: MITTAG }).vorbestellung, false);
});

test('zeitenAntwort: ausgeschaltete Art ohne Zeiten und mit passendem Satz', () => {
  for (const jetzt of [SIEBEN_UHR, MITTAG]) {
    let a = V.zeitenAntwort({ zustand: zustand(LIEFERUNG_AUS, jetzt), jetzt, art: 'lieferung' });
    assert.equal(a.bestellbar, false);
    assert.equal(a.sofort, false);
    assert.equal(a.vorbestellung, false);
    assert.deepEqual(a.tage, []);
    assert.equal(a.hinweis, V.TEXT.lieferungAus);
    assert.equal(a.lieferung, false);
    assert.equal(a.abholung, true);
    a = V.zeitenAntwort({ zustand: zustand(LIEFERUNG_AUS, jetzt), jetzt, art: 'abholung' });
    assert.equal(a.bestellbar, true);
    assert.ok(a.tage.length > 0);
    a = V.zeitenAntwort({ zustand: zustand(ABHOLUNG_AUS, jetzt), jetzt, art: 'abholung' });
    assert.equal(a.bestellbar, false);
    assert.deepEqual(a.tage, []);
    assert.equal(a.hinweis, V.TEXT.abholungAus);
    a = V.zeitenAntwort({ zustand: zustand(BEIDE_AUS, jetzt), jetzt, art: 'lieferung' });
    assert.equal(a.bestellbar, false);
    assert.equal(a.hinweis, V.TEXT.zuVonHand);
  }
  const an = V.zeitenAntwort({ zustand: zustand(null, MITTAG), jetzt: MITTAG, art: 'lieferung' });
  assert.equal(an.lieferung, true);
  assert.equal(an.abholung, true);
});

test('wunschzeit und vorbestellung darf der Aufrufer nicht selbst setzen', () => {
  const { felder } = webBestellungAusRequest(body({ wunschzeit: FREITAG_1230, vorbestellung: true }));
  assert.equal('wunschzeit' in felder, false);
  assert.equal('vorbestellung' in felder, false);
});

test('Bon (PrintNode): Vorbestellung deutlich, Notiz ohne Doppelung', () => {
  const order = {
    orderNum: 1001, createdAt: new Date('2026-11-19T06:00:00Z'), mode: 'lieferung',
    vorbestellung: true, wunschzeit: new Date(FREITAG_1230),
    note: 'VORBESTELLUNG: Fr. 20.11., Lieferung um 12:30 Uhr\nBitte klingeln',
    items: [{ name: 'Bowl', price: 12.9, qty: 1 }], subtotal: 12.9, total: 13.89,
    payment: 'bar', customer: { first: 'Max', last: 'Muster', street: 'Marktstraße', house: '1', city: 'Ahaus' },
  };
  const bon = buildReceipt(order);
  assert.match(bon, /VORBESTELLUNG/);
  assert.match(bon, /Lieferung am Fr\. 20\.11\./);
  assert.match(bon, /um 12:30 Uhr/);
  assert.match(bon, /Bitte klingeln/);
  assert.equal(bon.split('VORBESTELLUNG').length - 1, 1);
  assert.doesNotMatch(bon, /~35 Min Lieferzeit/);
  assert.match(bon, /19\.11\.2026, 07:00/);   // Bestellzeit in Berliner Zeit
  // normale Bestellung unverändert ohne Hinweis
  const normal = buildReceipt({ ...order, vorbestellung: false, wunschzeit: undefined, note: 'Bitte klingeln' });
  assert.doesNotMatch(normal, /VORBESTELLUNG/);
  assert.match(normal, /~35 Min Lieferzeit/);
});
