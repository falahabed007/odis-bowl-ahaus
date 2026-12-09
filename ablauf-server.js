// ─── Absprung-Analyse Stufe 1: Bestellablauf zählen (nur Server, wird nicht ausgeliefert) ──
// Verbindlich: „Absprung-Analyse Stufe 1 – Schnittstelle Laden-Server → Zahlen-Werkzeug“
// (claude-wissen/arbeit/absprung-analyse-2026-12/schnittstelle-stufe1.md, Stand 09.12.2026).
// Liefert das Feld `ablauf` der Antwort von GET /api/intern/uebersicht (werkzeug-server.js).
//
// 1. Zähler (neu geschrieben): Je Aufruf eines Bestellwegs für Web-Bestellungen
//      POST /api/orders                  (Zahlung vor Ort, bar)
//      POST /api/create-stripe-checkout  (Online-Zahlung Stripe)
//      POST /api/create-paypal-order     (Online-Zahlung PayPal, falls eingerichtet)
//    zählt der Server `versuche` +1 und bei Ablehnung `abgelehnt.<klasse>` +1. Nicht gezählt:
//    Kasse (source: 'pos'), Sec-GPC: 1 oder DNT: 1, offensichtliche Bots (Z.istBot wie in
//    zaehlung-server.js), andere Methoden und Adressen.
//    Sammlung "bestellablauf", je Kalendertag (Europe/Berlin, Tag des Eingangs der Anfrage) ein
//    Dokument { _id: "JJJJ-MM-TT", versuche: n, abgelehnt: { <klasse>: n } }. Geschrieben wird
//    EINMAL je Anfrage, erst nachdem die Antwort an den Gast raus ist (res 'finish'), per $inc mit
//    upsert, ohne darauf zu warten; Fehler werden still geschluckt, ohne Datenbank wird nicht
//    gezählt (nicht gepuffert). So kann das Zählen eine Bestellung weder verzögern noch verändern
//    noch scheitern lassen. Gespeichert wird nie ein Fehlertext, keine IP, keine Kennung, keine Uhrzeit.
//
//    Zuordnung der Ablehnung (klasseAusAntwort): Die Bestellwege lehnen an mehreren Stellen ab
//    (bestellzeitPruefen/vorbestellung.js, lieferungAbgelehnt/lieferung.js, bestellung.js,
//    PaypalDirekt.betragPruefen, 503/500 in server.js). Damit dort keine Geschäftslogik umgebaut
//    werden muss, liest der Zähler nur die Antwort mit: zuerst der HTTP-Status (503 → zahlung_aus,
//    sonst ≥ 500 → technisch), dann bei 400 der genaue Text gegen die exportierten Texte der
//    prüfenden Module (Vorbestellung.TEXT, lieferFehlertexte, NUR_IM_LADEN_TEXT), dann das
//    vorhandene Kennzeichen `zeiten: true` (Wunschzeit nicht wählbar) und zuletzt wenige feste
//    Texte ohne Export (Mindestbestellwert, Zahlart, Warenkorb), jeweils mit Tests gegen die
//    echten Texte (test/ablauf.test.js). Alles andere ist `sonst`.
//
//    Nicht messbar (NICHT_MESSBAR): `nicht_verfuegbar`. Ausverkauft/gesperrt (Sammlung
//    availabilities) und „nicht mehr auf der Karte“ prüft nur die Bestellseite im Browser; der
//    Server prüft beim Bestellen keine Verfügbarkeit. Er lehnt nur Açaí („nur im Laden“) ab –
//    diese Fälle landen unter nicht_verfuegbar, die Zahl ist laut Schnittstelle aber ohne Aussage.
//    Mindestbestellwert, Liefergebiet, Zeit und Schalter prüft der Server selbst (messbar).
//
// 2. Bestellungen (nur lesend, keine neuen Schreibvorgänge): Aggregation über die Sammlung der
//    Bestellungen, createdAt im Zeitraum, ohne Kasse (source 'pos'). Zuordnung (zuordnen):
//      vorort  = payment 'bar' (und alte 'karte'): storniert = status 'cancelled', sonst angenommen
//      online  = payment 'stripe' | 'paypal', in dieser Reihenfolge:
//        paymentStatus 'refunded'                       → storniert (bezahlt, dann erstattet)
//        status 'cancelled' und paymentStatus 'paid'    → storniert (bezahlt, dann storniert;
//                                                          Erstattung fehlgeschlagen oder ausstehend)
//        status 'cancelled' sonst                       → nicht_bezahlt (Stripe-Sitzung abgelaufen:
//                                                          checkout.session.expired setzt cancelled;
//                                                          PayPal-Wachhund nach 60 Min. zahlungAbgelaufen;
//                                                          vom Laden vor der Zahlung storniert)
//        status 'awaiting_payment', jünger als 60 Min. → ausstehend
//        status 'awaiting_payment', 60 Min. oder älter → nicht_bezahlt (Stripe schließt die Zahlseite
//                                                          nach 31 Min., der Wachhund holt bezahlte bis
//                                                          2 Std. nach; kommt die Zahlung später doch,
//                                                          wechselt die Bestellung beim Lesen nach bezahlt)
//        jeder andere Status (pending … delivered)      → bezahlt (diese Status erreicht eine
//                                                          Online-Bestellung nur über die Zahlungs-
//                                                          bestätigung: Webhook, verify-payment,
//                                                          Wachhund, PayPal-Abgleich, recover)
//      begonnen = bezahlt + ausstehend + nicht_bezahlt + storniert (jede Bestellung genau einmal).
//    Unbekannte Zahlart oder Lieferart: nicht gezählt. Weil nur der Stand der Bestellungen gelesen
//    wird, ändert ein wiederholter Webhook nichts an den Zahlen. Bestellungen werden in diesem
//    Server nirgends gelöscht (Stand 09.12.2026): Abgelaufene und abgebrochene bleiben als
//    'cancelled' stehen, `nicht_bezahlt` ist vollständig.
//
// Anschluss in server.js (Marker OPT:ABLAUF), nach app.use(express.json()) und vor den Bestellwegen:
//   app.use(require('./ablauf-server').zaehler({ mongoose }));
// Lesen in werkzeug-server.js (mongoSpeicher.ablauf): require('./ablauf-server').lesen({ mongoose, Order, z, jetzt })
const Z = require('./zaehlung');
const Vorbestellung = require('./vorbestellung');
const { lieferFehlertexte, NUR_IM_LADEN_TEXT } = require('./lieferung');

const SAMMLUNG = 'bestellablauf';
const VERSION = 1;
const KLASSEN = ['geschlossen', 'zeit', 'nicht_verfuegbar', 'liefergebiet', 'mindestwert', 'angaben', 'zahlung_aus', 'technisch', 'sonst'];
const NICHT_MESSBAR = ['nicht_verfuegbar'];
const WEGE = ['/api/orders', '/api/create-stripe-checkout', '/api/create-paypal-order'];
const AUSSTEHEND_MS = 60 * 60 * 1000;
const VORORT = ['bar', 'karte'];
const ONLINE = ['stripe', 'paypal'];
const ARTEN = ['lieferung', 'abholung'];
const TAG_MUSTER = /^\d{4}-\d{2}-\d{2}$/;

// ─── Zuordnung einer Ablehnung ────────────────────────────────────────────

const T = Vorbestellung.TEXT;
// Texte, die genau so aus den prüfenden Modulen kommen (exportiert, also nie eine Abschrift)
const GENAU = new Map([
  [T.zuUhrzeit, 'geschlossen'], [T.zuVonHand, 'geschlossen'], [T.neutral, 'geschlossen'],
  [T.lieferungAus, 'geschlossen'], [T.abholungAus, 'geschlossen'],
  // ohne Wunschzeit bestellt, während der Laden zu ist (z. B. Seite vor Ladenschluss geöffnet)
  [T.ohneZeit, 'geschlossen'],
  [T.keineArt, 'angaben'],
  [NUR_IM_LADEN_TEXT, 'nicht_verfuegbar'],
  // feste Texte ohne Export (Tests prüfen sie gegen die echten Funktionen)
  ['Ungültige Bestellung.', 'angaben'],                                   // lieferung.js: Rumpf kein Objekt
  ['Diese Adresse können wir leider nicht beliefern.', 'liefergebiet'],   // lieferung.js: Rückfalltext
  ['Diese Zahlart ist hier nicht möglich.', 'angaben'],                   // bestellung.js
  ['Der Warenkorb ist leer.', 'angaben'],                                 // paypal-direkt.js betragPruefen
  ['Ungültiger Warenkorb. Bitte lade die Seite neu.', 'angaben'],
  ['Der Warenkorb hat sich geändert. Bitte lade die Seite neu und versuche es erneut.', 'angaben'],
  ['Ungültiger Bestellbetrag.', 'angaben'],
]);

// Liefergebiet: Texte aus lieferFehlertexte(grenzeKm), die Kilometerzahl als Platzhalter
const LIEFER_KLASSE = { 'strasse-fehlt': 'angaben', 'nr-fehlt': 'angaben', 'mehrdeutig': 'angaben',
                        'strasse-unbekannt': 'liefergebiet', 'nr-unbekannt': 'liefergebiet', 'zu-weit': 'liefergebiet' };
const LIEFER_MUSTER = (() => {
  const PLATZ = '\u0000KM\u0000';
  const texte = lieferFehlertexte(PLATZ);
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return Object.keys(texte).map(k => ({
    klasse: LIEFER_KLASSE[k] || 'sonst',
    muster: new RegExp('^' + texte[k].split(PLATZ).map(esc).join('\\d+(?:,\\d+)?') + '$'),
  }));
})();
const MINDESTWERT_MUSTER = /^Der Mindestbestellwert für Lieferung an diese Adresse beträgt /;

/**
 * Klasse einer Antwort eines Bestellwegs.
 * @param {number} status  HTTP-Status der Antwort
 * @param {object} [body]  JSON-Rumpf der Antwort ({ message, zeiten, … }), nur gelesen
 * @returns {string|null}  null = angenommen (kein Fehlerstatus), sonst eine der KLASSEN
 */
function klasseAusAntwort(status, body) {
  const s = Number(status);
  if (!Number.isFinite(s) || s < 400) return null;
  if (s === 503) return 'zahlung_aus';   // Stripe/PayPal nicht bereit oder Zahlung nicht anlegbar
  if (s >= 500) return 'technisch';
  if (s !== 400) return 'sonst';
  const b = body && typeof body === 'object' ? body : {};
  const text = typeof b.message === 'string' ? b.message.trim() : '';
  if (GENAU.has(text)) return GENAU.get(text);
  for (const l of LIEFER_MUSTER) if (l.muster.test(text)) return l.klasse;
  if (MINDESTWERT_MUSTER.test(text)) return 'mindestwert';
  if (b.zeiten === true) return 'zeit';   // pruefeBestellzeit: Wunschzeit nicht (mehr) wählbar
  return 'sonst';
}

// ─── Zähler ───────────────────────────────────────────────────────────────

const wegAus = pfad => String(pfad || '').toLowerCase().replace(/\/+$/, '');

/** Soll diese Anfrage gezählt werden? (Bestellweg, kein Bot, kein GPC/DNT, keine Kasse) */
function zaehlbar(req) {
  if (!req || req.method !== 'POST' || !WEGE.includes(wegAus(req.path))) return false;
  const kopf = n => (typeof req.get === 'function' ? req.get(n) : undefined);
  if (Z.istBot(kopf('user-agent'))) return false;
  if (Z.nichtZaehlenKopf(kopf('sec-gpc'), kopf('dnt'))) return false;   // Wunsch des Gastes
  const b = req.body;
  if (b && typeof b === 'object' && b.source === 'pos') return false;   // Kasse zählt nicht
  return true;
}

/** $inc für einen Versuch; nur feste Schlüssel, nie ein Text aus der Anfrage */
function zaehlUpdate(klasse) {
  const inc = { versuche: 1 };
  if (klasse) inc[`abgelehnt.${KLASSEN.includes(klasse) ? klasse : 'sonst'}`] = 1;
  return { $inc: inc };
}

/**
 * Express-Middleware für alle Anfragen (app.use). Hält nichts auf: next() kommt sofort,
 * gezählt wird nach der Antwort.
 * @param {object} o  mongoose (Verbindung) oder sammlung () => Collection (Tests); uhr () => Date
 */
function zaehler({ mongoose, sammlung, uhr = () => new Date() } = {}) {
  const col = sammlung || (() => mongoose.connection.collection(SAMMLUNG));
  const bereit = () => !mongoose || mongoose.connection.readyState === 1;
  return function ablaufZaehlen(req, res, next) {
    try {
      if (zaehlbar(req)) {
        const tag = Z.tagesSchluessel(uhr());
        let rumpf;
        const json = res.json;
        res.json = function ablaufJson(b) {
          try { if (rumpf === undefined) rumpf = b; } catch { /* still */ }
          return json.apply(this, arguments);
        };
        let fertig = false;
        const schreiben = () => {
          if (fertig) return;
          fertig = true;
          try {
            // ohne fertige Antwort (Verbindung abgebrochen): nur der Versuch
            const klasse = res.writableFinished === false && !res.headersSent ? null : klasseAusAntwort(res.statusCode, rumpf);
            if (!bereit()) return;   // ohne Datenbank: nicht zählen, nicht puffern
            const p = col().updateOne({ _id: tag }, zaehlUpdate(klasse), { upsert: true });
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch { /* zählen darf nie stören */ }
        };
        res.once('finish', schreiben);
        res.once('close', schreiben);
      }
    } catch { /* zählen darf nie stören */ }
    next();
  };
}

// ─── Auswertung ───────────────────────────────────────────────────────────

const zahl = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);

function leereBestellungen() {
  const vorort = () => ({ angenommen: 0, storniert: 0 });
  const online = () => ({ begonnen: 0, bezahlt: 0, ausstehend: 0, nicht_bezahlt: 0, storniert: 0 });
  return { vorort: { lieferung: vorort(), abholung: vorort() }, online: { lieferung: online(), abholung: online() } };
}

/**
 * Wohin gehört eine Bestellung (bzw. eine Gruppe gleicher Bestellungen)?
 * @param {{ payment, mode, status, paymentStatus, frisch }} g  frisch = jünger als 60 Minuten
 * @returns {[string, string, string]|null}  [vorort|online, lieferung|abholung, feld]
 */
function zuordnen(g) {
  if (!g || !ARTEN.includes(g.mode)) return null;
  if (VORORT.includes(g.payment)) return ['vorort', g.mode, g.status === 'cancelled' ? 'storniert' : 'angenommen'];
  if (!ONLINE.includes(g.payment)) return null;
  let feld;
  if (g.paymentStatus === 'refunded') feld = 'storniert';
  else if (g.status === 'cancelled') feld = g.paymentStatus === 'paid' ? 'storniert' : 'nicht_bezahlt';
  else if (g.status === 'awaiting_payment') feld = g.frisch === true ? 'ausstehend' : 'nicht_bezahlt';
  else feld = 'bezahlt';
  return ['online', g.mode, feld];
}

/** Gruppen der Aggregation (oder einzelne Bestellungen mit n: 1) → bestellungen der Schnittstelle */
function bestellungenAuswerten(gruppen) {
  const b = leereBestellungen();
  for (const roh of gruppen || []) {
    const g = roh && roh._id && typeof roh._id === 'object' ? { ...roh._id, n: roh.n } : roh;
    const ziel = zuordnen(g);
    if (!ziel) continue;
    const n = g.n === undefined ? 1 : zahl(g.n);
    const [art, modus, feld] = ziel;
    b[art][modus][feld] += n;
    if (art === 'online') b[art][modus].begonnen += n;
  }
  return b;
}

/** Eine Bestellung als Gruppe, wie die Aggregation sie bildet (für Tests und Nachrechnungen) */
function gruppeAusBestellung(o, jetzt) {
  return { payment: o.payment, mode: o.mode, status: o.status, paymentStatus: o.paymentStatus,
           frisch: new Date(o.createdAt).getTime() > jetzt.getTime() - AUSSTEHEND_MS, n: 1 };
}

/** Aggregation über die Bestellungen im Zeitraum { start, ende }, ohne Kasse */
function bestellPipeline(z, jetzt) {
  const grenze = new Date(jetzt.getTime() - AUSSTEHEND_MS);
  return [
    { $match: { source: { $ne: 'pos' }, createdAt: { $gte: z.start, $lt: z.ende } } },
    { $group: { _id: { payment: '$payment', mode: '$mode', status: '$status', paymentStatus: '$paymentStatus',
                       frisch: { $gt: ['$createdAt', grenze] } }, n: { $sum: 1 } } },
  ];
}

/**
 * Feld `ablauf` der Übersicht.
 * @param {object} o  zaehlerSeit (erster _id überhaupt oder null), tage (Zählerdokumente im
 *                    Zeitraum), gruppen (Aggregation der Bestellungen)
 */
function ablaufBauen({ zaehlerSeit, tage, gruppen }) {
  const abgelehnt = Object.fromEntries(KLASSEN.map(k => [k, 0]));
  let versuche = 0;
  for (const t of tage || []) {
    if (!t || typeof t !== 'object') continue;
    versuche += zahl(t.versuche);
    const a = t.abgelehnt && typeof t.abgelehnt === 'object' ? t.abgelehnt : {};
    for (const k of KLASSEN) abgelehnt[k] += zahl(a[k]);
  }
  return {
    version: VERSION,
    zaehlerSeit: typeof zaehlerSeit === 'string' && TAG_MUSTER.test(zaehlerSeit) ? zaehlerSeit : null,
    versuche,
    abgelehnt,
    nichtMessbar: NICHT_MESSBAR.slice(),
    bestellungen: bestellungenAuswerten(gruppen),
  };
}

/** Liest Zähler und Bestellungen (nur lesend) für den Zeitraum z = { von, bis, start, ende } */
async function lesen({ mongoose, Order, z, jetzt = new Date() }) {
  const col = mongoose.connection.collection(SAMMLUNG);
  const [erster, tage, gruppen] = await Promise.all([
    col.find({ _id: { $type: 'string' } }, { projection: { _id: 1 } }).sort({ _id: 1 }).limit(1).toArray(),
    col.find({ _id: { $gte: z.von, $lte: z.bis } }).toArray(),
    Order.aggregate(bestellPipeline(z, jetzt)),
  ]);
  return ablaufBauen({ zaehlerSeit: erster.length ? erster[0]._id : null, tage, gruppen });
}

module.exports = {
  SAMMLUNG, VERSION, KLASSEN, NICHT_MESSBAR, WEGE, AUSSTEHEND_MS,
  klasseAusAntwort, zaehlbar, zaehlUpdate, zaehler,
  zuordnen, bestellungenAuswerten, gruppeAusBestellung, bestellPipeline, ablaufBauen, lesen,
};
