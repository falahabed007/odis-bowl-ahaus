// ─── Bestellmails: HTML der Bestätigungs-, Restaurant- und Stornomail (nur Server) ─────────
// Aus server.js herausgelöst, damit sich die Mails ohne Datenbank prüfen lassen
// (test/bestellmails.test.js). Aufbau und Wortlaut wie bisher bei Odi’s Bowl Ahaus (samt
// Steuerzeile aus umsatzsteuer.js, die server.js als ustZeile hereinreicht); neu ist nur, dass
// alles, was vom Gast kommt (Name, Telefon, Adresse, Artikelnamen und Extras, Anmerkungen) und der
// Stornogrund vor dem Einsetzen ins HTML maskiert wird (h). Zahlen, Bestellnummer und Texte des
// Servers bleiben, wie sie sind. Bon und Kasse (printnode-helper.js, kasse.js) laufen nicht hierüber.
//
// Anschluss in server.js: sendConfirmationEmail, sendRestaurantEmail, sendCancellationEmail
// (html: Bestellmails.…Html(…)).
const Zeiten = require('./oeffnungszeiten');
const Vorbestellung = require('./vorbestellung');

/** Text für HTML maskieren */
function h(x) {
  return String(x === undefined || x === null ? '' : x)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const cleanName = n => n.replace(/[A-Z0-9](,[A-Z0-9])+$/, '').trimEnd();

// Vorbestellung: Tag und Uhrzeit statt "in ca. X Minuten" (vorbestellung.js)
const istVorbestellung = order => Boolean(order && order.vorbestellung && order.wunschzeit);

/** HTML der Bestätigungsmail an den Gast (nach der Annahme durch den Laden) */
function bestaetigungHtml(order, mins, ustZeile = '') {
  const m    = mins || order.prepTime || (order.mode==='lieferung'?45:20);
  const vor  = istVorbestellung(order);
  const wann = vor ? Zeiten.zeitText(order.wunschzeit) : '';
  const notiz = Vorbestellung.gastNotiz(order);
  const addr = order.mode==='lieferung'
    ? `${order.customer.street} ${order.customer.house}, ${order.customer.city}`
    : 'Wallstraße 7, 48683 Ahaus';
  const rows = (order.items||[]).map(i => {
    const extras = (i.extraDetails||[]).map(e => `<div style="font-size:11px;color:#888;padding-left:8px">↳ ${h(e.name)}${e.price>0?' (+'+e.price.toFixed(2).replace('.',',')+'€)':''}</div>`).join('');
    return `<tr><td style="padding:4px 8px;vertical-align:top">${h(i.qty)}×</td><td style="padding:4px 8px">${h(cleanName(i.name))}${i.note?' <em>('+h(i.note)+')</em>':''}${extras}</td><td style="padding:4px 8px;text-align:right;vertical-align:top">${(i.price*i.qty).toFixed(2).replace('.',',')} €</td></tr>`;
  }).join('');
  return `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto">
        <div style="background:#0a1e47;color:#fff;padding:22px;text-align:center">
          <h1 style="margin:0;font-size:22px">🍕 Odi’s Bowl Ahaus</h1>
          <p style="margin:4px 0 0;opacity:.8;font-size:13px">Wallstraße 7 · 48683 Ahaus</p>
        </div>
        <div style="padding:26px 22px">
          <h2 style="color:#0a1e47;margin:0 0 14px">${vor?'Vorbestellung':'Bestellung'} #${order.orderNum} bestätigt ✅</h2>
          <p>Hallo <strong>${h(order.customer.first)}</strong>, ${vor
            ? `wir haben deine Vorbestellung angenommen und machen sie zur gewünschten Zeit fertig.`
            : 'deine Bestellung ist in der Küche!'}</p>
          <div style="background:#fff8f0;border-left:4px solid #d4a76a;padding:12px 16px;border-radius:0 8px 8px 0;margin:14px 0">
            <p style="margin:0 0 4px;font-weight:bold">${order.mode==='lieferung'?'🛵 Lieferung':'🏃 Abholung'}</p>
            <p style="margin:0;font-size:13px;color:#666">${h(addr)}</p>
            <p style="margin:4px 0 0;font-size:15px;font-weight:bold;color:#0a1e47">${vor
              ? `📅 ${order.mode==='lieferung'?'Lieferung':'Abholung'} am ${wann.replace(', ', ' um ')}`
              : `⏱ Voraussichtlich ~${m} Minuten`}</p>
          </div>
          <table style="width:100%;border-collapse:collapse;font-size:13px;margin:14px 0">
            <thead><tr style="border-bottom:2px solid #eee"><th align="left" style="padding:4px 8px">Menge</th><th align="left" style="padding:4px 8px">Artikel</th><th align="right" style="padding:4px 8px">Preis</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
          <div style="border-top:1px solid #eee;padding-top:10px;font-size:13px">
            <div style="display:flex;justify-content:space-between;color:#666;margin:3px 0"><span>Zwischensumme</span><span>${(order.subtotal||0).toFixed(2).replace('.',',')} €</span></div>
            ${order.discount>0?`<div style="display:flex;justify-content:space-between;color:#2e7d32;margin:3px 0"><span>Rabatt</span><span>\u2212${order.discount.toFixed(2)} \u20ac</span></div>`:''}
            ${order.deliveryFee>0?`<div style="display:flex;justify-content:space-between;color:#666;margin:3px 0"><span>Liefergebühr</span><span>${order.deliveryFee.toFixed(2).replace('.',',')} €</span></div>`:''}
            <div style="display:flex;justify-content:space-between;color:#666;margin:3px 0"><span>Servicegebühr</span><span>${(order.serviceFee||0.99).toFixed(2).replace('.',',')} €</span></div>
            <div style="display:flex;justify-content:space-between;font-weight:bold;font-size:15px;border-top:2px solid #0a1e47;padding-top:8px;margin-top:6px"><span>Gesamt</span><span style="color:#0a1e47">${(order.total||0).toFixed(2).replace('.',',')} €</span></div>
            ${ustZeile?`<div style="color:#666;font-size:12px;margin:6px 0 0">${ustZeile}</div>`:''}
          </div>
          <p style="font-size:13px;color:#666;margin-top:14px">
            Zahlung: ${order.payment==='stripe'?'💳 Online (Stripe)':order.payment==='paypal'?'💙 PayPal':order.payment==='karte'?'💳 EC-Karte':'💵 Barzahlung'} ·
            ${order.paymentStatus==='paid'?'✅ Bereits bezahlt':'💵 Bitte bereithalten'}
          </p>
          ${notiz?`<p style="background:#fff3ea;padding:10px;border-radius:6px;font-size:13px">📝 Anmerkung: ${h(notiz)}</p>`:''}
        </div>
        <div style="background:#f7f3ee;padding:14px;text-align:center;font-size:11px;color:#999">Odi’s Bowl Ahaus · Wallstraße 7 · 48683 Ahaus · Tel: 02561 8916861</div>
      </div>`;
}

/** HTML der Mail an den Laden (Klartext in <pre>) */
function restaurantHtml(order, ustZeile = '') {
  const vor   = istVorbestellung(order);
  const art   = order.mode==='lieferung'?'Lieferung':'Abholung';
  const wann  = vor ? Zeiten.zeitText(order.wunschzeit) : '';
  const notiz = Vorbestellung.gastNotiz(order);
  const items = (order.items||[]).map(i=>{
    const base = `${h(i.qty)}× ${h(cleanName(i.name))}${i.note?' ('+h(i.note)+')':''}`;
    const extras = (i.extraDetails||[]).map(e=>`   ↳ ${h(e.name)}${e.price>0?' (+'+e.price.toFixed(2)+'€)':''}`).join('\n');
    return extras ? base+'\n'+extras : base;
  }).join('\n');
  return `<pre style="font-family:monospace;font-size:13px">BESTELLUNG #${order.orderNum} · ${order.source==='pos'?'POS':'ONLINE'}
═══════════════════════════════
${vor?`📅 VORBESTELLUNG: ${art} am ${wann.replace(', ', ' um ')}
═══════════════════════════════
`:''}Art:    ${order.mode==='lieferung'?'🛵 LIEFERUNG':'🏃 ABHOLUNG'}
Kunde:  ${h(order.customer?.first)} ${h(order.customer?.last)}
Tel:    ${h(order.customer?.phone||'–')}
${order.mode==='lieferung'?`Adresse: ${h(order.customer?.street)} ${h(order.customer?.house)}, ${h(order.customer?.city)}`:''}

ARTIKEL:
${items}

Zwischensumme: ${(order.subtotal||0).toFixed(2)} €
${order.discount>0?`Rabatt: -${order.discount.toFixed(2)} €\n`:''}${order.deliveryFee?`Liefergebühr:  ${order.deliveryFee.toFixed(2)} €`:''}
Servicegebühr: ${(order.serviceFee||0.99).toFixed(2)} €
GESAMT:        ${(order.total||0).toFixed(2)} €
${ustZeile}

Zahlung: ${order.payment==='stripe'?'KREDITKARTE':order.payment==='paypal'?'PAYPAL':order.payment==='karte'?'EC-KARTE':'BAR'} – ${order.paymentStatus==='paid'?'✅ BEZAHLT':'❌ NOCH OFFEN'}
${notiz?`Anmerkung: ${h(notiz)}`:''}</pre>`;
}

/** HTML der Stornomail an den Gast */
function stornoHtml(order, reason) {
  const isOnlineRefund = ['stripe','paypal'].includes(order.payment) && order.paymentStatus === 'refunded';
  const refundHtml = isOnlineRefund
    ? `<div style="background:#e8f5e9;border:1px solid #a5d6a7;border-radius:8px;padding:12px;margin:14px 0">
        <strong style="color:#2e7d32">💸 Rückerstattung eingeleitet</strong><br>
        <span style="font-size:13px;color:#555">Der Betrag von ${(order.total||0).toFixed(2).replace('.',',')} € wird in 5–10 Werktagen zurückgebucht.</span>
       </div>` : '';
  return `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto">
        <div style="background:#0a1e47;color:#fff;padding:22px;text-align:center"><h1 style="margin:0">🍕 Odi’s Bowl Ahaus</h1></div>
        <div style="padding:26px 22px">
          <h2>Bestellung #${order.orderNum} storniert</h2>
          <p>Hallo <strong>${h(order.customer.first)}</strong>, deine Bestellung wurde leider storniert.</p>
          ${reason?`<div style="background:#fff3ea;border-radius:8px;padding:12px;margin:14px 0"><strong>Grund:</strong> ${h(reason)}</div>`:''}
          ${refundHtml}
          <p>Bei Fragen: <strong>02561 8916861</strong></p>
        </div>
      </div>`;
}

/** "abed@fluevate.de" → "a***@fluevate.de" (Protokoll ohne volle Kundenadresse) */
function kurzAdresse(email) {
  const e = String(email || '');
  const at = e.lastIndexOf('@');
  return at < 1 ? '***' : e[0] + '***' + e.slice(at);
}

module.exports = { h, cleanName, istVorbestellung, bestaetigungHtml, restaurantHtml, stornoHtml, kurzAdresse };
