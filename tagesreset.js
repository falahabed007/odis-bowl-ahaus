// ─── Tagesreset: jede Nacht alle Hand-Schalter zurück auf Automatik ──────
// Ladeninhaber stellen an der Kasse von Hand um (Laden offen/geschlossen,
// Lieferung aus, Lieferpause, Abholung aus) und vergessen das Zurückstellen.
// Folge: Ein Laden stand nachts um 1 Uhr von Hand auf „offen“.
//
// Entscheidung Abed, 08.12.2026: Jede Nacht geht alles zurück auf Automatik.
// Der Tag wechselt dafür um 04:00 Uhr deutscher Zeit (Betriebstag), sicher nach
// dem letzten Ladenschluss. Zurückgesetzt werden:
//   - manualOverride → false, mode/isOpen → nach Uhrzeit (Auto-Modus)
//   - deliveryEnabled und pickupEnabled → Vorgabe des Ladens (der Standardwert im
//     Schema, also die Bestellarten, die der Laden regulär anbietet; ohne Angabe: an),
//     deliveryPausedUntil → null (Lieferpause endet), aber nur, wenn das Schema
//     des Ladens diese Felder hat (felder, vorgaben)
// NICHT zurückgesetzt wird „ausverkauft“ (Sammlung Availability): Das bleibt,
// bis der Laden den Artikel wieder freigibt.
//
// Urlaub: eigener Schalter „geschlossen bis Datum“ (urlaubBis, JJJJ-MM-TT, letzter
// geschlossener Tag einschließlich). Er übersteht den Reset: Solange er gilt,
// bleibt der Laden von Hand geschlossen (manualOverride + mode 'geschlossen',
// also auch keine Vorbestellung). Am Tag nach urlaubBis endet er beim ersten
// Reset von selbst. Setzt jemand von Hand mode oder manualOverride, endet ein
// laufender Urlaub sofort (der Inhaber ist offenbar zurück).
//
// Erster Lauf: Fehlt zurueckgesetztAm (erster Cron-Lauf nach dem Deploy), wird
// nur der Betriebstag gemerkt, NICHT zurückgesetzt. Sonst kippte ein Deploy
// am Tag die Schalter, die der Laden gerade bewusst gesetzt hat.
//
// Neustart: Der Stand steht nur in der Datenbank (zurueckgesetztAm), nichts im
// Arbeitsspeicher. Ein Neustart am selben Betriebstag setzt deshalb nicht noch
// einmal zurück; lag der Server um 04:00 Uhr still, holt der erste Lauf danach
// den Reset genau einmal nach.
//
// Funktionen ohne eigene Datenbank und ohne Abhängigkeiten, die Uhrzeit und der
// Speicher werden immer übergeben (Tests: test/tagesreset.test.js). Die Datei ist
// in allen Läden gleich; Läden ohne Liefer-/Abholschalter geben felder leer an.
// Einbau in server.js: Stellen mit dem Marker // TAGESRESET.

const ZEITZONE = 'Europe/Berlin';
const WECHSEL_MINUTEN = 4 * 60;          // Betriebstag wechselt um 04:00 Uhr
const URLAUB_HOECHSTENS_TAGE = 60;       // so weit im Voraus darf urlaubBis liegen
const SCHALTER_FELDER = ['deliveryEnabled', 'deliveryPausedUntil', 'pickupEnabled'];
const DATUM_MUSTER = /^\d{4}-\d{2}-\d{2}$/;

const formatierer = new Intl.DateTimeFormat('en-US', {
  timeZone: ZEITZONE, hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

const zwei = n => String(n).padStart(2, '0');

function zeitpunkt(zeit) {
  const d = zeit === undefined ? new Date() : new Date(zeit);
  if (Number.isNaN(d.getTime())) throw new TypeError('Ungültiger Zeitpunkt');
  return d;
}

// Kalendertag und Wanduhrzeit in Berlin (Sommerzeit über Intl)
function berlin(zeit) {
  const t = {};
  for (const p of formatierer.formatToParts(zeitpunkt(zeit))) t[p.type] = p.value;
  return { jahr: Number(t.year), monat: Number(t.month), tag: Number(t.day),
           minuten: (Number(t.hour) % 24) * 60 + Number(t.minute) };
}

// Kalendertag + n Tage als JJJJ-MM-TT (reine Kalenderrechnung, ohne Zeitzone)
function tagPlus(jahr, monat, tag, n) {
  const d = new Date(Date.UTC(jahr, monat - 1, tag + n, 12));
  return `${d.getUTCFullYear()}-${zwei(d.getUTCMonth() + 1)}-${zwei(d.getUTCDate())}`;
}

/** Kalendertag JJJJ-MM-TT in deutscher Zeit */
function heuteDeutsch(zeit) {
  const b = berlin(zeit);
  return tagPlus(b.jahr, b.monat, b.tag, 0);
}

/**
 * Betriebstag JJJJ-MM-TT: wechselt um 04:00 Uhr deutscher Wanduhrzeit, davor
 * zählt noch der Vortag. Gerechnet nach der Wanduhr, nicht „jetzt minus 4 Stunden“
 * in echter Zeit: In der Nacht der Zeitumstellung läge das sonst eine Stunde daneben.
 */
function betriebstag(zeit) {
  const b = berlin(zeit);
  return tagPlus(b.jahr, b.monat, b.tag, b.minuten < WECHSEL_MINUTEN ? -1 : 0);
}

// Gültiges Kalenderdatum JJJJ-MM-TT? (kein 31.02.)
function gueltigerTag(wert) {
  if (typeof wert !== 'string' || !DATUM_MUSTER.test(wert)) return false;
  const [j, m, t] = wert.split('-').map(Number);
  return tagPlus(j, m, t, 0) === wert;
}

/** Gilt der Urlaub heute (deutsche Zeit) noch? urlaubBis ist der letzte geschlossene Tag. */
function urlaubAktiv(urlaubBis, zeit) {
  return gueltigerTag(urlaubBis) && heuteDeutsch(zeit) <= urlaubBis;
}

/**
 * Eingabe „geschlossen bis“ prüfen: JJJJ-MM-TT, gültig, nicht vor heute,
 * höchstens 60 Tage voraus.
 * @returns {{ ok: true, bis: string } | { ok: false, meldung: string }}
 */
function urlaubPruefen(wert, zeit) {
  const w = typeof wert === 'string' ? wert.trim() : wert;
  if (typeof w !== 'string' || !DATUM_MUSTER.test(w)) {
    return { ok: false, meldung: 'Bitte das Datum im Format JJJJ-MM-TT angeben, zum Beispiel 2026-12-27.' };
  }
  if (!gueltigerTag(w)) return { ok: false, meldung: `Den Tag ${w} gibt es nicht.` };
  const b = berlin(zeit);
  const heute = tagPlus(b.jahr, b.monat, b.tag, 0);
  if (w < heute) return { ok: false, meldung: 'Das Datum liegt in der Vergangenheit. Der Urlaub muss heute oder später enden.' };
  const grenze = tagPlus(b.jahr, b.monat, b.tag, URLAUB_HOECHSTENS_TAGE);
  if (w > grenze) {
    return { ok: false, meldung: `Höchstens ${URLAUB_HOECHSTENS_TAGE} Tage im Voraus, also spätestens bis ${grenze}.` };
  }
  return { ok: true, bis: w };
}

/**
 * Update für „Urlaub setzen“ (gültiges Datum) oder „Urlaub beenden“ (null oder '').
 * Gemeinsam für PATCH /api/admin/status und PUT /api/intern/urlaub.
 * @returns {{ ok: true, update: object } | { ok: false, meldung: string }}
 */
function urlaubUpdate(wert, { zeit, autoMode }) {
  if (wert === null || wert === '') {
    return { ok: true, update: { urlaubBis: null, manualOverride: false, mode: autoMode, isOpen: autoMode === 'online' } };
  }
  const p = urlaubPruefen(wert, zeit);
  if (!p.ok) return p;
  return { ok: true, update: { urlaubBis: p.bis, manualOverride: true, mode: 'geschlossen', isOpen: false } };
}

/**
 * Urlaubs-Anteil eines PATCH /api/admin/status. Mit urlaubBis: setzen oder beenden.
 * Ohne urlaubBis, aber mit mode oder manualOverride: Handeingriff, ein laufender
 * Urlaub endet. Sonst (z. B. nur der Lieferschalter): nichts.
 * @returns {{ ok: true, update: object } | { ok: false, meldung: string }}
 */
function statusUrlaub(body, { zeit, autoMode }) {
  const b = body && typeof body === 'object' ? body : {};
  if (b.urlaubBis !== undefined) return urlaubUpdate(b.urlaubBis, { zeit, autoMode });
  if (b.mode !== undefined || b.manualOverride !== undefined) return { ok: true, update: { urlaubBis: null } };
  return { ok: true, update: {} };
}

/**
 * Welche Liefer-/Abholschalter hat dieser Laden? Aus dem Mongoose-Schema
 * (schema.path(name) liefert für unbekannte Felder undefined).
 */
function schalterFelder(schema) {
  if (!schema || typeof schema.path !== 'function') return [];
  return SCHALTER_FELDER.filter(f => Boolean(schema.path(f)));
}

/**
 * Welche Bestellarten bietet dieser Laden regulär an? Der Standardwert der beiden
 * Schalter im Mongoose-Schema (default: true/false). Nur ein ausdrückliches false
 * heißt „regulär aus“; fehlt die Angabe, gilt an – so wertet auch vorbestellung.js
 * die Schalter aus (!== false).
 * @returns {{ deliveryEnabled?: boolean, pickupEnabled?: boolean }}
 */
function schalterVorgaben(schema) {
  const v = {};
  for (const f of schalterFelder(schema)) {
    if (f === 'deliveryPausedUntil') continue;   // eine Pause ist nie regulär
    v[f] = schema.path(f).defaultValue !== false;
  }
  return v;
}

// Vorgabe eines Schalters: an, außer der Laden hat ihn regulär aus
const vorgabeAn = (vorgaben, feld) => !(vorgaben && typeof vorgaben === 'object' && vorgaben[feld] === false);

/**
 * Update für das nächtliche Zurücksetzen.
 * @param {{ einstellungen: object|null, zeit: Date, autoMode: string, felder?: string[],
 *           vorgaben?: { deliveryEnabled?: boolean, pickupEnabled?: boolean } }} o
 */
function resetUpdate({ einstellungen, zeit, autoMode, felder = [], vorgaben = {} }) {
  const u = { zurueckgesetztAm: betriebstag(zeit) };
  const f = Array.isArray(felder) ? felder : [];
  if (f.includes('deliveryEnabled')) u.deliveryEnabled = vorgabeAn(vorgaben, 'deliveryEnabled');
  if (f.includes('deliveryPausedUntil')) u.deliveryPausedUntil = null;
  if (f.includes('pickupEnabled')) u.pickupEnabled = vorgabeAn(vorgaben, 'pickupEnabled');
  if (urlaubAktiv(einstellungen && einstellungen.urlaubBis, zeit)) {
    // Urlaub übersteht den Reset: urlaubBis bleibt, wie es ist
    return { ...u, manualOverride: true, mode: 'geschlossen', isOpen: false };
  }
  return { ...u, manualOverride: false, mode: autoMode, isOpen: autoMode === 'online', urlaubBis: null };
}

/**
 * Was ist jetzt zu tun? 'merken' = zurueckgesetztAm fehlt (erster Lauf nach dem
 * Deploy, nur merken), 'reset' = neuer Betriebstag, null = nichts.
 */
function faellig(einstellungen, zeit) {
  const am = einstellungen && einstellungen.zurueckgesetztAm;
  if (!am) return 'merken';
  return am !== betriebstag(zeit) ? 'reset' : null;
}

/**
 * Ein Lauf des Minuten-Crons: merken, zurücksetzen oder nichts. Der Speicher wird
 * übergeben (server.js: Settings in MongoDB, Tests: Arbeitsspeicher):
 *   merken(tag)                     schreibt zurueckgesetztAm (legt den Eintrag an, falls er fehlt)
 *   zuruecksetzen(alterTag, update) schreibt das Update NUR, wenn zurueckgesetztAm noch alterTag
 *                                   ist, und liefert dann den Eintrag, sonst null (ein anderer
 *                                   Lauf, etwa eine zweite Instanz, war schneller)
 * @returns {Promise<{ was: 'merken'|'reset'|null, geschrieben: boolean, update?: object }>}
 */
async function lauf({ einstellungen, zeit, autoMode, felder = [], vorgaben = {}, speicher }) {
  const was = faellig(einstellungen, zeit);
  if (was === 'merken') {
    await speicher.merken(betriebstag(zeit));
    return { was, geschrieben: true };
  }
  if (was !== 'reset') return { was: null, geschrieben: false };
  const update = resetUpdate({ einstellungen, zeit, autoMode, felder, vorgaben });
  const neu = await speicher.zuruecksetzen(einstellungen.zurueckgesetztAm, update);
  return { was, geschrieben: Boolean(neu), update };
}

/** Logzeile: was vor dem Reset von Hand gesetzt war (abweichend von der Vorgabe des Ladens) */
function resetBericht(einstellungen, felder = [], zeit, vorgaben = {}) {
  const s = einstellungen || {};
  const teile = [];
  const anders = (feld, an, aus) => {
    if (!felder.includes(feld) || s[feld] === undefined || s[feld] === null) return;
    const soll = vorgabeAn(vorgaben, feld);
    if ((s[feld] !== false) !== soll) teile.push(soll ? aus : an);
  };
  if (s.manualOverride) teile.push(`Laden von Hand „${s.mode}“`);
  anders('deliveryEnabled', 'Lieferung an', 'Lieferung aus');
  if (felder.includes('deliveryPausedUntil') && s.deliveryPausedUntil
      && new Date(s.deliveryPausedUntil).getTime() > zeitpunkt(zeit).getTime()) teile.push('Lieferpause');
  anders('pickupEnabled', 'Abholung an', 'Abholung aus');
  const urlaub = urlaubAktiv(s.urlaubBis, zeit) ? ` – Urlaub bis ${s.urlaubBis} bleibt`
    : s.urlaubBis ? ` – Urlaub bis ${s.urlaubBis} beendet` : '';
  return (teile.length ? `vorher: ${teile.join(', ')}` : 'vorher: nichts von Hand') + urlaub;
}

module.exports = {
  ZEITZONE, WECHSEL_MINUTEN, URLAUB_HOECHSTENS_TAGE, SCHALTER_FELDER,
  betriebstag, heuteDeutsch, urlaubAktiv, urlaubPruefen, urlaubUpdate, statusUrlaub,
  schalterFelder, schalterVorgaben, resetUpdate, faellig, lauf, resetBericht,
};
