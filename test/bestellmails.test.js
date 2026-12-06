// Bestellmails (bestellmails.js): Angaben des Gastes werden vor dem Einsetzen ins HTML maskiert,
// sonst bleiben die Mails wie bisher; im Protokoll keine volle Kundenadresse. Ohne Datenbank: npm test
const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('node:fs');
const path   = require('node:path');
const M = require('../bestellmails');

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

const BOESE = '<script>alert(1)</script>';
function bestellung(extra = {}) {
  return {
    orderNum: 1042, mode: 'lieferung', payment: 'bar', paymentStatus: 'unpaid', source: 'web',
    customer: { first: 'Lea', last: 'Test', phone: '0171 1234567', email: 'lea@example.org', street: 'Marktstraße', house: '12', city: 'Ahaus' },
    items: [{ name: 'Bowl', price: 13.9, qty: 2, note: 'ohne Zwiebeln', extraDetails: [{ name: 'Basic: Basmati-Reis', price: 0 }, { name: 'Sauce: Erdnuss, Sriracha Mayo', price: 1 }] }],
    subtotal: 27.8, deliveryFee: 1.5, serviceFee: 0.99, discount: 0, total: 30.29, note: 'Bitte klingeln', ...extra,
  };
}
const boeseBestellung = () => bestellung({
  customer: { first: BOESE, last: '<b>T</b>', phone: '<i>1</i>', email: 'x@y.de', street: '<img src=x onerror=1>', house: '"1"', city: "'Ort'" },
  items: [{ name: '<b>Pizza</b>', price: 7.5, qty: 1, note: '</em><script>x</script>', extraDetails: [{ name: '"><svg onload=1>', price: 1 }] }],
  note: '<a href="https://boese.example">Klick</a>',
});

test('Bestätigungsmail: wie bisher, Angaben des Gastes maskiert', () => {
  const gut = M.bestaetigungHtml(bestellung(), 30, 'Enthaltene MwSt.: 7 % 1,98 €');
  assert.match(gut, /Hallo <strong>Lea<\/strong>, deine Bestellung ist in der Küche!/);
  assert.match(gut, /Marktstraße 12, Ahaus/);
  assert.match(gut, /2×<\/td><td style="padding:4px 8px">Bowl <em>\(ohne Zwiebeln\)<\/em>/);
  assert.match(gut, /↳ Sauce: Erdnuss, Sriracha Mayo \(\+1,00€\)/);
  assert.match(gut, /Voraussichtlich ~30 Minuten/);
  assert.match(gut, /📝 Anmerkung: Bitte klingeln/);
  assert.match(gut, /30,29 €/);
  assert.match(gut, /Odi’s Bowl Ahaus · Wallstraße 7 · 48683 Ahaus · Tel: 02561 8916861/);
  // Steuerzeile (umsatzsteuer.js) bleibt unter der Summe
  assert.match(gut, /<div style="color:#666;font-size:12px;margin:6px 0 0">Enthaltene MwSt\.: 7 % 1,98 €<\/div>/);
  assert.doesNotMatch(M.bestaetigungHtml(bestellung(), 30), /font-size:12px;margin:6px 0 0/);
  assert.match(M.bestaetigungHtml(bestellung({ mode: 'abholung' }), 20), /Wallstraße 7, 48683 Ahaus/);
  const b = M.bestaetigungHtml(boeseBestellung(), 30);
  for (const roh of [BOESE, '<b>Pizza</b>', '<img src=x', '<svg', '<script>x', '<a href="https://boese']) assert.ok(!b.includes(roh), roh);
  assert.ok(b.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(b.includes('&lt;b&gt;Pizza&lt;/b&gt;'));
  assert.ok(b.includes('&lt;img src=x onerror=1&gt; &quot;1&quot;, &#39;Ort&#39;'));
});

test('Restaurant-Mail: wie bisher, Angaben des Gastes maskiert', () => {
  const gut = M.restaurantHtml(bestellung(), 'Enthaltene MwSt.: 7 % 1,98 €');
  assert.match(gut, /^<pre style="font-family:monospace;font-size:13px">BESTELLUNG #1042 · ONLINE/);
  assert.match(gut, /Kunde:  Lea Test\nTel:    0171 1234567\nAdresse: Marktstraße 12, Ahaus/);
  assert.match(gut, /2× Bowl \(ohne Zwiebeln\)\n   ↳ Basic: Basmati-Reis\n   ↳ Sauce: Erdnuss, Sriracha Mayo \(\+1\.00€\)/);
  assert.match(gut, /GESAMT:        30\.29 €\nEnthaltene MwSt\.: 7 % 1,98 €\n/);
  assert.match(gut, /Anmerkung: Bitte klingeln<\/pre>$/);
  const b = M.restaurantHtml(boeseBestellung());
  for (const roh of [BOESE, '<b>', '<i>', '<img', '<svg', '<a href']) assert.ok(!b.includes(roh), roh);
  assert.match(b, /Kunde:  &lt;script&gt;/);
});

test('Stornomail: wie bisher, Name und Grund maskiert', () => {
  const gut = M.stornoHtml(bestellung({ payment: 'stripe', paymentStatus: 'refunded' }), 'Ausverkauft');
  assert.match(gut, /Hallo <strong>Lea<\/strong>, deine Bestellung wurde leider storniert\./);
  assert.match(gut, /<strong>Grund:<\/strong> Ausverkauft/);
  assert.match(gut, /Der Betrag von 30,29 € wird in 5–10 Werktagen zurückgebucht\./);
  assert.match(gut, /Bei Fragen: <strong>02561 8916861<\/strong>/);
  assert.doesNotMatch(M.stornoHtml(bestellung(), ''), /Grund:|Rückerstattung/);
  const b = M.stornoHtml(boeseBestellung(), '<b>weil</b>');
  assert.ok(!b.includes(BOESE) && !b.includes('<b>weil</b>'));
  assert.ok(b.includes('&lt;b&gt;weil&lt;/b&gt;'));
});

test('server.js: alle drei Mails über bestellmails.js, im Protokoll nur gekürzte Adressen', () => {
  assert.match(server, /html: Bestellmails\.bestaetigungHtml\(order, mins, ustZeile\)/);
  assert.match(server, /html: Bestellmails\.restaurantHtml\(order, ustMailZeile\(order\)\)/);
  assert.match(server, /html: Bestellmails\.stornoHtml\(order, reason\)/);
  assert.doesNotMatch(server, /console\.[a-z]+\([^\n]*customer\??\.email\}/);
  assert.match(server, /Bestellmails\.kurzAdresse\(order\.customer\.email\)/);
  assert.equal(M.kurzAdresse('lea@example.org'), 'l***@example.org');
  assert.equal(M.h(`<'&">`), '&lt;&#39;&amp;&quot;&gt;');
});
