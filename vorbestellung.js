// ─── Vorbestellung: wann darf bestellt werden? ───────────────────
// Gemeinsame Prüfung für POST /api/orders (bar), /api/create-stripe-checkout
// und GET /api/zeiten. Reine Funktionen ohne Datenbank: server.js liest den
// Eintrag Settings('restaurant') und reicht ihn herein (Tests:
// test/vorbestellung.test.js). Die Zeiten selbst stehen in oeffnungszeiten.js.
//
// Zustände (Abed, 19.11.2026):
// - online                          → sofort bestellen, Vorbestellung zusätzlich
// - geschlossen wegen der Uhrzeit   → nur Vorbestellung
// - geschlossen von Hand (Urlaub …)
//   oder neutral                    → gar nichts, auch keine Vorbestellung
// Dazu zwei Schalter an der Sunmi-Kasse (wie ATAS): Lieferung aus, Abholung aus.
// Aus heißt ganz aus, auch für Vorbestellungen, bis jemand wieder einschaltet.
// Beides aus wirkt wie „von Hand geschlossen“.
// Die Kassen-App kennt kein eigenes Feld für die Wunschzeit. Damit sie und ihr
// Bon die Vorbestellung trotzdem zeigen, steht sie in der ersten Zeile von note.

const Zeiten = require('./oeffnungszeiten');

const ARTEN = ['abholung', 'lieferung'];
const NOTIZ_PRAEFIX = 'VORBESTELLUNG:';

const TEXT = {
  zuUhrzeit:   'Wir haben gerade geschlossen. Du kannst jetzt vorbestellen – wähle Tag und Uhrzeit.',
  zuVonHand:   'Online-Bestellungen sind gerade nicht möglich.',
  neutral:     'Online-Bestellungen sind gerade nicht möglich – wir arbeiten an unserem Bestellsystem.',
  ohneZeit:    'Der Laden ist gerade geschlossen. Bitte wähle eine Uhrzeit für deine Vorbestellung.',
  keineArt:    'Bitte wähle Abholung oder Lieferung.',
  lieferungAus: 'Wir liefern gerade nicht. Abholung ist möglich – bitte auf Abholung umstellen.',
  abholungAus:  'Abholung ist gerade nicht möglich. Wir liefern aber – bitte auf Lieferung umstellen.',
};

/**
 * Faktischer Stand der beiden Schalter aus der Kasse. Feldnamen wie bei ATAS
 * und Ararat: Die Kassen-App zeigt die Schalter nur, wenn /api/admin/status
 * deliveryEnabled und pickupEnabled mitliefert. Fehlende Felder (alter
 * Settings-Eintrag) zählen als „an“. Die befristete Lieferpause wird beim Lesen
 * ausgewertet, damit sie ohne Cron von selbst abläuft.
 */
function schalterStand(settings, jetzt = new Date()) {
  const s = settings || null;
  const bis = s && s.deliveryPausedUntil ? new Date(s.deliveryPausedUntil) : null;
  const pause = bis !== null && Number.isFinite(bis.getTime()) && bis.getTime() > jetzt.getTime();
  return {
    deliveryEnabled: (s ? s.deliveryEnabled !== false : true) && !pause,
    deliveryPausedUntil: pause ? bis.toISOString() : null,
    pickupEnabled: s ? s.pickupEnabled !== false : true,
  };
}

/**
 * Bestellzustand aus dem Settings-Eintrag. Fehlt er (oder war die Datenbank
 * nicht lesbar: settings = null), gilt der aus der Uhrzeit berechnete Modus.
 * Ohne manualOverride zählt immer die Uhrzeit, nicht der gespeicherte Modus:
 * Den schreibt der Cron erst bis zu eine Minute später.
 */
function bestellZustand({ settings, jetzt }) {
  const manuell = Boolean(settings && settings.manualOverride);
  let modus = Zeiten.modusAusUhrzeit(jetzt);
  if (manuell) {
    modus = settings.mode || (settings.isOpen === false ? 'geschlossen' : 'online');
    if (!['online', 'geschlossen', 'neutral'].includes(modus)) modus = 'geschlossen';
  }
  const jetztOffen = modus === 'online';
  const sch = schalterStand(settings, jetzt);
  const lieferung = sch.deliveryEnabled;
  const abholung = sch.pickupEnabled;
  // Beide Schalter aus: wie von Hand geschlossen, nichts bestellbar
  const beideAus = !lieferung && !abholung;
  const vorbestellung = !beideAus && (modus === 'online' || (modus === 'geschlossen' && !manuell));
  const sofort = jetztOffen && !beideAus;
  const hinweis = modus === 'neutral' ? TEXT.neutral
    : beideAus || (manuell && !jetztOffen) ? TEXT.zuVonHand
    : jetztOffen ? ''
    : TEXT.zuUhrzeit;
  return { modus, manuell, jetztOffen, bestellbar: sofort || vorbestellung,
           sofort, vorbestellung, hinweis, lieferung, abholung };
}

/** Erste Zeile für note, Kasse und Bon: "VORBESTELLUNG: Fr. 20.11., Abholung um 12:30 Uhr" */
function notizZeile(wunschzeit, art) {
  const [tag, uhr] = Zeiten.zeitText(wunschzeit).split(', ');
  return `${NOTIZ_PRAEFIX} ${tag}, ${art === 'lieferung' ? 'Lieferung' : 'Abholung'} um ${uhr}`;
}

/** Die Notiz des Gastes ohne die Vorbestellungszeile (für Mails, Bon, Re-Order) */
function gastNotiz(order) {
  const note = String((order && order.note) || '');
  if (!order || !order.vorbestellung) return note;
  const zeilen = note.split('\n');
  if (zeilen[0].startsWith(NOTIZ_PRAEFIX)) zeilen.shift();
  return zeilen.join('\n').trim();
}

/**
 * Die gemeinsame Prüfung beider Bestellwege.
 * @param {{ body: object, zustand: object, jetzt: Date }} o
 * @returns {{ fehler: string, zeit: boolean }
 *         | { wunschzeit: Date|null, vorbestellung: boolean, note: string }}
 */
function pruefeBestellzeit({ body, zustand, jetzt }) {
  const b = body && typeof body === 'object' ? body : {};
  if (!zustand.bestellbar) return { fehler: zustand.hinweis || TEXT.zuVonHand, zeit: false };
  const art = b.mode;
  if (!ARTEN.includes(art)) return { fehler: TEXT.keineArt, zeit: false };
  // Schalter an der Kasse: gilt für sofort und für Vorbestellungen. Fehlt das
  // Feld im Zustand (älterer Aufrufer), zählt die Art als „an“.
  if (art === 'lieferung' && zustand.lieferung === false) return { fehler: TEXT.lieferungAus, zeit: false };
  if (art === 'abholung' && zustand.abholung === false) return { fehler: TEXT.abholungAus, zeit: false };

  // Die Notiz des Gastes: nie mit einer Zeile beginnen lassen, die wie unsere aussieht
  let gast = typeof b.note === 'string' ? b.note.trim() : '';
  if (/^\s*vorbestellung/i.test(gast)) gast = 'Anmerkung: ' + gast;

  const roh = b.wunschzeit;
  const ohneZeit = roh === undefined || roh === null || roh === '';
  if (ohneZeit) {
    if (!zustand.sofort) return { fehler: TEXT.ohneZeit, zeit: true };
    return { wunschzeit: null, vorbestellung: false, note: gast };
  }
  if (!zustand.vorbestellung) return { fehler: zustand.hinweis || TEXT.zuVonHand, zeit: false };
  const r = Zeiten.pruefeWunschzeit(roh, { jetzt, modus: art });
  if (!r.ok) return { fehler: r.fehler, zeit: true };
  const zeile = notizZeile(r.zeitpunkt, art);
  return { wunschzeit: r.zeitpunkt, vorbestellung: true, note: gast ? `${zeile}\n${gast}` : zeile };
}

/**
 * Antwort für GET /api/zeiten. Ist die angefragte Art an der Kasse aus, ist für
 * sie nichts bestellbar: Auch eine noch offene Seite älteren Stands sperrt dann
 * die Kasse und zeigt den passenden Satz (sie zeigt hinweis, wenn bestellbar false ist).
 */
function zeitenAntwort({ zustand, jetzt, art }) {
  const lieferung = zustand.lieferung !== false;
  const abholung = zustand.abholung !== false;
  const artAus = (art === 'lieferung' && !lieferung) || (art === 'abholung' && !abholung);
  // Beide aus: bestellbar ist schon false, der Hinweis „nicht möglich“ bleibt
  const nurArtAus = artAus && zustand.bestellbar;
  const vorbestellung = zustand.vorbestellung && !artAus;
  return {
    modus: zustand.modus,
    manuell: zustand.manuell,
    jetztOffen: zustand.jetztOffen,
    bestellbar: zustand.bestellbar && !artAus,
    sofort: zustand.sofort && !artAus,
    vorbestellung,
    hinweis: nurArtAus ? (art === 'lieferung' ? TEXT.lieferungAus : TEXT.abholungAus) : zustand.hinweis,
    art,
    lieferung,
    abholung,
    tage: vorbestellung ? Zeiten.slots({ jetzt, modus: art }) : [],
  };
}

module.exports = { ARTEN, NOTIZ_PRAEFIX, TEXT, bestellZustand, schalterStand, pruefeBestellzeit, notizZeile, gastNotiz, zeitenAntwort };
