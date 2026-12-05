// ═══ ERNEUT BESTELLEN: alte Bestellung → Warenkorb ═══
// Das Kundenkonto (account.html) legt bei "Erneut bestellen" die Positionen der
// alten Bestellung in localStorage "reorderItems" (und die Bestellart in
// "reorderMode") und springt auf die Startseite. index.html liest beides einmal,
// löscht es sofort und baut daraus mit dieser Datei die Warenkorb-Positionen.
//
// Odi's Bowl Ahaus verkauft fast nur zusammengestellte Artikel (Baukasten: Bowl,
// Wrap, siehe baukasten.js). Eine solche Position sieht so aus:
//   name "Bowl (Menü)" oder "Wrap", extraDetails je Schritt eine Zeile
//   "Basic: Basmati-Reis", "Hot Special: Beef Bites, Curry Chicken", ... und beim
//   Menü zuletzt "Getränk: Coca-Cola Zero".
// Daraus wird die Auswahl gegen die heutige Konfiguration (window.BAUKASTEN)
// zurückgelesen und neu bepreist, genau wie baukasten.js rechnet.
//
// Regeln:
// - Preise kommen NIE aus der alten Bestellung, sondern aus der Karte, wie sie
//   jetzt auf der Seite steht (die Seite reicht sie als "karte" herein).
// - Was es nicht mehr gibt, was ausverkauft ist (auch eine einzelne Zutat oder
//   das Menü-Getränk) oder sich nach den heutigen Regeln nicht mehr genauso
//   zusammenstellen lässt (Schritt umbenannt, Pflichtschritt fehlt, zu viele
//   Optionen), fällt als ganze Position weg und landet mit Grund in "fehlt".
//   Die Seite sagt es dem Gast; er stellt den Artikel dann neu zusammen.
// - Açaí-Bowls gibt es in Ahaus nur im Laden (menu.json: nur_im_laden, die Seite
//   reicht die Namen als "nurImLaden" herein, Vergleich per Namensanfang wie in
//   index.html und lieferung.js). Steht eine in einer alten Bestellung, fällt sie
//   weg und landet mit Grund und imLaden: true in "fehlt".
// - Gratisgaben einer früheren Aktion ("… (GRATIS)") fallen still weg; die
//   Aktionslogik der Seite (addFreePizzaIfNeeded) rechnet sie selbst neu.
//
// Reine Funktionen ohne DOM: läuft im Browser (window.Nachbestellen) und unter
// node --test (test/nachbestellen.test.js).
(function (wurzel) {
  'use strict';

  function rund(x) { return Math.round(x * 100) / 100; }
  function text(x) { return typeof x === 'string' ? x.trim() : ''; }
  function hat(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }

  function menge(q) {
    const n = Math.floor(Number(q));
    return Number.isFinite(n) && n >= 1 ? Math.min(n, 99) : 1;
  }

  function extrasNamen(pos) {
    return (Array.isArray(pos.extraDetails) ? pos.extraDetails : [])
      .map(e => text(e && e.name)).filter(Boolean);
  }

  // Schlüssel wie in baukasten.js/speiseInWarenkorb: gleicher Name, gleiche Extras,
  // gleiche Anmerkung = eine Zeile
  function schluessel(i) {
    return i.name + '|' + (i.extraDetails || []).map(e => e.name).join(',') + '|' + (i.note || '');
  }

  // ── Baukasten: dieselbe Rechnung wie baukasten.js ──────────────
  function optionen(schritt) {
    if (Array.isArray(schritt.gruppen)) {
      return schritt.gruppen.flatMap(g => (g.optionen || []).map(n => ({ name: n, zuschlag: g.zuschlag || 0 })));
    }
    return (schritt.optionen || []).map(n => ({ name: n, zuschlag: 0 }));
  }

  function schrittPreis(schritt, gewaehlt) {
    const opt = optionen(schritt);
    let p = gewaehlt.reduce((s, n) => s + ((opt.find(o => o.name === n) || {}).zuschlag || 0), 0);
    if (schritt.inklusive != null && schritt.aufpreis) {
      p += Math.max(0, gewaehlt.length - schritt.inklusive) * schritt.aufpreis;
    }
    return p;
  }

  // "Avocado-Hummus, Mais, Rote Bete" in Optionsnamen zerlegen. Gesucht wird gegen
  // die bekannten Namen (längster zuerst), damit ein Komma in einem Namen nicht stört.
  // Liefert { werte } oder { unbekannt: "<Name>" }.
  function werteLesen(rest, bekannt) {
    const sortiert = bekannt.slice().sort((a, b) => b.length - a.length);
    const werte = [];
    while (rest.length) {
      const o = sortiert.find(n => rest === n || rest.indexOf(n + ', ') === 0);
      if (!o) return { unbekannt: rest.split(', ')[0] };
      werte.push(o);
      rest = rest.slice(o.length + 2);
    }
    return { werte };
  }

  // Welcher Baukasten-Artikel steckt hinter dem Namen? "Bowl", "Wrap (Menü)",
  // "Açaí-Bowl Classic" -> { num, art, groesse, menue } oder null
  function baukastenFinden(name, baukasten) {
    const menue = / \(Menü\)$/.test(name);
    const rumpf = menue ? name.slice(0, -' (Menü)'.length) : name;
    for (const num of Object.keys(baukasten || {})) {
      const art = baukasten[num];
      if (!art || typeof art.name !== 'string') continue;
      if (art.groessen) {
        for (const g of Object.keys(art.groessen)) {
          if (rumpf === art.name + ' ' + g) return { num, art, groesse: g, menue };
        }
      } else if (rumpf === art.name) {
        return { num, art, groesse: null, menue };
      }
    }
    return null;
  }

  const PASST_NICHT = 'die Zusammenstellung passt nicht mehr zur heutigen Karte';
  const NUR_IM_LADEN = 'gibt es nur bei uns im Laden, online nicht bestellbar';

  function nurImLaden(name, namen) {
    return (Array.isArray(namen) ? namen : []).some(n => typeof n === 'string' && n && name.indexOf(n) === 0);
  }

  // Zusammengestellten Artikel nach der heutigen Karte nachbauen:
  // { grund, details } oder { fehlt: "<Grund>" }
  function baukastenBepreisen(treffer, extras, karte) {
    const { num, art, groesse, menue } = treffer;
    const aus = Array.isArray(karte.ausverkauft) ? karte.ausverkauft : [];
    const karteneintrag = Object.keys(karte.artikel || {}).map(k => karte.artikel[k]).find(a => a && a.bk === num);
    if (!karteneintrag) return { fehlt: 'gibt es nicht mehr' };
    if (karteneintrag.ausverkauft) return { fehlt: 'ist gerade ausverkauft' };

    const schritte = Array.isArray(art.schritte) ? art.schritte : [];
    const wahl = schritte.map(() => null);
    let getraenk = null;

    for (const zeile of extras) {
      const i = zeile.indexOf(': ');
      if (i < 1) return { fehlt: PASST_NICHT };
      const titel = zeile.slice(0, i), rest = zeile.slice(i + 2);
      const si = schritte.findIndex(s => s.titel === titel);
      if (si >= 0) {
        if (wahl[si]) return { fehlt: PASST_NICHT };
        const r = werteLesen(rest, optionen(schritte[si]).map(o => o.name));
        if (r.unbekannt) return { fehlt: '„' + r.unbekannt + '“ gibt es nicht mehr' };
        if (new Set(r.werte).size !== r.werte.length) return { fehlt: PASST_NICHT };
        const weg = r.werte.find(n => aus.includes(n));
        if (weg) return { fehlt: '„' + weg + '“ ist gerade ausverkauft' };
        wahl[si] = r.werte;
      } else if (titel === 'Getränk' && menue && getraenk === null) {
        if (!art.menue || !Array.isArray(art.menue.getraenke)) return { fehlt: 'als Menü gibt es das nicht mehr' };
        if (!art.menue.getraenke.includes(rest)) return { fehlt: '„' + rest + '“ gibt es nicht mehr' };
        if (aus.includes(rest)) return { fehlt: '„' + rest + '“ ist gerade ausverkauft' };
        getraenk = rest;
      } else {
        return { fehlt: PASST_NICHT };
      }
    }
    if (menue && getraenk === null) return { fehlt: PASST_NICHT };
    if (menue && !(typeof art.menue.aufpreis === 'number' && art.menue.aufpreis >= 0)) return { fehlt: PASST_NICHT };

    // Regeln der heutigen Karte: Pflichtschritte, Höchstzahl
    for (let si = 0; si < schritte.length; si++) {
      const n = wahl[si] ? wahl[si].length : 0;
      if (n < (schritte[si].min || 0)) return { fehlt: PASST_NICHT };
      if (schritte[si].max && n > schritte[si].max) return { fehlt: PASST_NICHT };
    }

    const grund = groesse ? art.groessen[groesse] : art.preis;
    if (typeof grund !== 'number' || !(grund > 0)) return { fehlt: 'gibt es nicht mehr' };
    const details = [];
    schritte.forEach((s, si) => {
      if (wahl[si] && wahl[si].length) {
        details.push({ name: s.titel + ': ' + wahl[si].join(', '), price: rund(schrittPreis(s, wahl[si])) });
      }
    });
    if (menue) details.push({ name: 'Getränk: ' + getraenk, price: art.menue.aufpreis });
    return { grund, details };
  }

  // Artikel ohne Auswahl (Getränke): { grund, details } oder { fehlt }
  function festBepreisen(name, extras, karte) {
    const a = hat(karte.artikel, name) ? karte.artikel[name] : null;
    if (!a || a.bk) return { fehlt: 'gibt es nicht mehr' };
    if (a.ausverkauft) return { fehlt: 'ist gerade ausverkauft' };
    if (extras.length) return { fehlt: PASST_NICHT };
    if (typeof a.preis !== 'number' || !(a.preis > 0)) return { fehlt: 'gibt es nicht mehr' };
    return { grund: a.preis, details: [] };
  }

  /**
   * @param {Array} positionen  items der alten Bestellung (POST /api/account/reorder/:id)
   * @param {object} karte      von der Seite gelesen (karteLesen in index.html):
   *   { idBasis, baukasten: window.BAUKASTEN, ausverkauft: [Namen], nurImLaden: [Namen],
   *     artikel: { "<Name auf der Karte>": { preis, ausverkauft, bk: "B1"|null } } }
   * @returns {{ korb: Array, fehlt: Array<{name: string, grund: string, imLaden?: true}> }}
   */
  function korbAusBestellung(positionen, karte) {
    const korb = [], fehlt = [];
    const idBasis = Number(karte.idBasis) || 0;
    (Array.isArray(positionen) ? positionen : []).forEach((pos, i) => {
      if (!pos || typeof pos !== 'object') return;
      const name = text(pos.name);
      if (!name) return;
      if (/\(GRATIS\)$/.test(name)) return;           // Gratisgabe einer Aktion
      if (nurImLaden(name, karte.nurImLaden)) { fehlt.push({ name, grund: NUR_IM_LADEN, imLaden: true }); return; }
      const extras = extrasNamen(pos);

      const treffer = baukastenFinden(name, karte.baukasten);
      const preis = treffer ? baukastenBepreisen(treffer, extras, karte) : festBepreisen(name, extras, karte);
      if (preis.fehlt) { fehlt.push({ name, grund: preis.fehlt }); return; }

      const basePreis = rund(preis.grund + preis.details.reduce((s, e) => s + e.price, 0));
      const qty = menge(pos.qty);
      korb.push({
        id: idBasis + i, name, preis: rund(basePreis * qty), basePreis, qty,
        extraDetails: preis.details, note: text(pos.note).slice(0, 150),
      });
    });
    return { korb, fehlt };
  }

  // Neue Positionen in den bestehenden Warenkorb legen: gleiche Zeilen zusammenfassen
  function zusammenfuehren(bestehend, neu) {
    const korb = (Array.isArray(bestehend) ? bestehend : []).slice();
    for (const n of neu) {
      const k = schluessel(n);
      const da = korb.find(i => i && !i.isFree && schluessel(i) === k);
      if (da) {
        da.qty = (da.qty || 1) + n.qty;
        da.preis = rund((da.basePreis || n.basePreis) * da.qty);
      } else {
        korb.push(n);
      }
    }
    return korb;
  }

  const api = { korbAusBestellung, zusammenfuehren };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else wurzel.Nachbestellen = api;
})(typeof window !== 'undefined' ? window : this);
