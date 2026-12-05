// "Erneut bestellen": alte Bestellung → Warenkorb (nachbestellen.js) und wo es in
// index.html hängt. Geprüft gegen die echte Baukasten-Konfiguration aus index.html
// (Ahaus: eigene Preise, eigene Zutaten, Sauce nur eine inklusive, Açaí nur im Laden).
// Läuft ohne Datenbank und Netz: npm test
const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('node:fs');
const path   = require('node:path');
const { korbAusBestellung, zusammenfuehren } = require('../nachbestellen');

const wurzel = path.join(__dirname, '..');
const index  = fs.readFileSync(path.join(wurzel, 'index.html'), 'utf8');
const BAUKASTEN = JSON.parse(/window\.BAUKASTEN = (\{.*\});<\/script>/.exec(index)[1]);

// Karte, wie karteLesen in index.html sie hereinreicht
function karte(mehr = {}) {
  return {
    idBasis: 1000,
    baukasten: BAUKASTEN,
    ausverkauft: [],
    nurImLaden: ['Açaí-Bowl'],
    artikel: {
      'Bowl':               { preis: 12.9, ausverkauft: false, bk: 'B1' },
      'Wrap':               { preis: 8.9,  ausverkauft: false, bk: 'W1' },
      'Açaí-Bowl':          { preis: 7.9,  ausverkauft: false, bk: 'A1' },
      'Coca-Cola Original': { preis: 2.9,  ausverkauft: false, bk: null },
      'Coca-Cola Zero':     { preis: 2.9,  ausverkauft: false, bk: null },
    },
    ...mehr,
  };
}

// So legt baukasten.js eine Bowl in den Warenkorb (bestaetigen)
const bowl = (mehr = {}) => ({
  name: 'Bowl', price: 0.01, qty: 1, note: '',
  extraDetails: [
    { name: 'Basic: Basmati-Reis', price: 0 },
    { name: 'Gemüse & Obst: Brokkoli, Mais, Gurken, Paprika, Edamame, Rote Bete', price: 99 },
    { name: 'Hot Special: Beef Bites, Curry Chicken', price: 0 },
    { name: 'Sauce: Erdnuss, Sriracha Mayo', price: 0 },
    { name: 'Topping: Sesam', price: 0 },
  ],
  ...mehr,
});

test('echte Konfiguration (Ahaus): Bowl, Wrap und Açaí wie erwartet', () => {
  assert.equal(BAUKASTEN.B1.name, 'Bowl');
  assert.equal(BAUKASTEN.B1.preis, 12.9);
  assert.equal(BAUKASTEN.W1.name, 'Wrap');
  assert.equal(BAUKASTEN.W1.preis, 8.9);
  assert.equal(BAUKASTEN.A1.name, 'Açaí-Bowl');
  assert.deepEqual(BAUKASTEN.A1.groessen, { Classic: 7.9, Large: 8.9 });
});

test('Bowl: Auswahl bleibt, Preis nach heutiger Karte (Grundpreis + Aufpreise)', () => {
  const r = korbAusBestellung([bowl({ qty: 2 })], karte());
  assert.deepEqual(r.fehlt, []);
  assert.equal(r.korb.length, 1);
  const p = r.korb[0];
  // 12,90 + 1 Zutat über 5 (1,00) + 1 Hot Special über 1 (2,50) + 1 Sauce über 1 (1,00)
  assert.equal(p.basePreis, 17.4);
  assert.equal(p.preis, 34.8);
  assert.equal(p.qty, 2);
  assert.equal(p.name, 'Bowl');
  assert.deepEqual(p.extraDetails, [
    { name: 'Basic: Basmati-Reis', price: 0 },
    { name: 'Gemüse & Obst: Brokkoli, Mais, Gurken, Paprika, Edamame, Rote Bete', price: 1 },
    { name: 'Hot Special: Beef Bites, Curry Chicken', price: 2.5 },
    { name: 'Sauce: Erdnuss, Sriracha Mayo', price: 1 },
    { name: 'Topping: Sesam', price: 0 },
  ]);
});

test('Bowl als Menü: Getränk bleibt, Menü-Aufpreis aus der Karte', () => {
  const alt = bowl({ name: 'Bowl (Menü)' });
  alt.extraDetails.push({ name: 'Getränk: Coca-Cola Zero', price: 5 });
  const [p] = korbAusBestellung([alt], karte()).korb;
  assert.equal(p.name, 'Bowl (Menü)');
  assert.equal(p.basePreis, 19.4);   // 17,40 + Menü 2,00
  assert.deepEqual(p.extraDetails.at(-1), { name: 'Getränk: Coca-Cola Zero', price: 2 });
});

test('Wrap: ab der 4. Zutat +1 €', () => {
  const r = korbAusBestellung([{
    name: 'Wrap', price: 1, qty: 1, extraDetails: [
      { name: 'Basic: Krautsalat', price: 0 },
      { name: 'Gemüse & Obst: Mais, Gurken, Paprika, Kimchi', price: 0 },
      { name: 'Hot Special: Crispy Chicken', price: 0 },
    ],
  }], karte());
  assert.deepEqual(r.fehlt, []);
  assert.equal(r.korb[0].basePreis, 9.9);   // Ahaus: Wrap 8,90 + 1,00
});

test('Açaí-Bowl (nur im Laden) → weg, mit eigenem Grund', () => {
  const alt = [{ name: 'Açaí-Bowl Large', qty: 1, extraDetails: [{ name: 'Sauce: Choco', price: 0 }] },
               { name: 'Açaí-Bowl Classic', qty: 2, extraDetails: [] }];
  const r = korbAusBestellung(alt, karte());
  assert.equal(r.korb.length, 0);
  assert.deepEqual(r.fehlt, [
    { name: 'Açaí-Bowl Large', grund: 'gibt es nur bei uns im Laden, online nicht bestellbar', imLaden: true },
    { name: 'Açaí-Bowl Classic', grund: 'gibt es nur bei uns im Laden, online nicht bestellbar', imLaden: true },
  ]);
  // Bowl daneben kommt trotzdem
  assert.equal(korbAusBestellung([alt[0], bowl()], karte()).korb.length, 1);
});

test('Açaí-Bowl ohne Laden-Sperre: Preis der Größe (Ahaus), Aufpreise je Schritt', () => {
  const [p] = korbAusBestellung([{
    name: 'Açaí-Bowl Large', price: 1, qty: 1, extraDetails: [
      { name: 'Sauce: Choco', price: 0 },
      { name: 'Layer: Granola, Oreo Crumbles, Chia-Pudding', price: 0 },
      { name: 'Toppings: Banane, Kiwi, Erdbeere', price: 0 },
    ],
  }], karte({ nurImLaden: [] })).korb;
  assert.equal(p.name, 'Açaí-Bowl Large');
  assert.equal(p.basePreis, 9.9);   // 8,90 + 1 Layer über 2
});

test('Größe, die es nicht mehr gibt → weg', () => {
  const r = korbAusBestellung([{ name: 'Açaí-Bowl Mini', qty: 1, extraDetails: [] }], karte({ nurImLaden: [] }));
  assert.equal(r.korb.length, 0);
  assert.deepEqual(r.fehlt, [{ name: 'Açaí-Bowl Mini', grund: 'gibt es nicht mehr' }]);
});

test('ausverkaufte Zutat → ganze Bowl weg, mit Zutat im Grund', () => {
  const r = korbAusBestellung([bowl()], karte({ ausverkauft: ['Mais'] }));
  assert.equal(r.korb.length, 0);
  assert.deepEqual(r.fehlt, [{ name: 'Bowl', grund: '„Mais“ ist gerade ausverkauft' }]);
});

test('Zutat, die es nicht mehr gibt → weg', () => {
  const alt = bowl();
  alt.extraDetails[3] = { name: 'Sauce: Cinnamon Plum, Erdnuss', price: 0 };
  // In Ahaus am 19.11.2026 aus der Frische-Theke gestrichen
  const hummus = bowl();
  hummus.extraDetails[1] = { name: 'Gemüse & Obst: Avocado-Hummus, Mais', price: 0 };
  const r = korbAusBestellung([alt, hummus], karte());
  assert.equal(r.korb.length, 0);
  assert.equal(r.fehlt[0].grund, '„Cinnamon Plum“ gibt es nicht mehr');
  assert.equal(r.fehlt[1].grund, '„Avocado-Hummus“ gibt es nicht mehr');
});

test('Pflichtschritt fehlt (Hot Special) oder Schritt unbekannt → weg', () => {
  const ohne = bowl();
  ohne.extraDetails.splice(2, 1);
  const umbenannt = bowl();
  umbenannt.extraDetails[0] = { name: 'Grundlage: Basmati-Reis', price: 0 };
  const zweiBasics = bowl();
  zweiBasics.extraDetails[0] = { name: 'Basic: Basmati-Reis, Bulgur', price: 0 };
  const r = korbAusBestellung([ohne, umbenannt, zweiBasics], karte());
  assert.equal(r.korb.length, 0);
  assert.equal(r.fehlt.length, 3);
  assert.equal(r.fehlt[0].grund, 'die Zusammenstellung passt nicht mehr zur heutigen Karte');
  assert.equal(r.fehlt[1].grund, 'die Zusammenstellung passt nicht mehr zur heutigen Karte');
  // "Bulgur" ist keine Basic-Option
  assert.equal(r.fehlt[2].grund, '„Bulgur“ gibt es nicht mehr');
});

test('Menü: Getränk ausverkauft, Getränk fehlt, Getränk ohne Menü → weg', () => {
  const menue = g => { const b = bowl({ name: 'Bowl (Menü)' }); if (g) b.extraDetails.push({ name: 'Getränk: ' + g, price: 2 }); return b; };
  const ohneMenue = bowl();
  ohneMenue.extraDetails.push({ name: 'Getränk: Coca-Cola Zero', price: 2 });
  const r = korbAusBestellung([menue('Coca-Cola Zero'), menue(null), ohneMenue, menue('Fanta')],
    karte({ ausverkauft: ['Coca-Cola Zero'] }));
  assert.equal(r.korb.length, 0);
  assert.deepEqual(r.fehlt.map(f => f.grund), [
    '„Coca-Cola Zero“ ist gerade ausverkauft',
    'die Zusammenstellung passt nicht mehr zur heutigen Karte',
    'die Zusammenstellung passt nicht mehr zur heutigen Karte',
    '„Fanta“ gibt es nicht mehr',
  ]);
});

test('Bowl selbst ausverkauft oder nicht mehr auf der Karte → weg', () => {
  const k = karte();
  k.artikel.Bowl = { ...k.artikel.Bowl, ausverkauft: true };
  assert.deepEqual(korbAusBestellung([bowl()], k).fehlt, [{ name: 'Bowl', grund: 'ist gerade ausverkauft' }]);
  delete k.artikel.Bowl;
  assert.deepEqual(korbAusBestellung([bowl()], k).fehlt, [{ name: 'Bowl', grund: 'gibt es nicht mehr' }]);
});

test('Gruppenzuschlag (z. B. Fleisch +1,50) wird wie in baukasten.js gerechnet', () => {
  const bk = { X1: { name: 'Test', preis: 10, schritte: [
    { titel: 'Hot Special', min: 1, inklusive: 1, aufpreis: 2.5,
      gruppen: [{ titel: 'Vegan', optionen: ['Tofu'] }, { titel: 'Fleisch', zuschlag: 1.5, optionen: ['Huhn'] }] },
  ] } };
  const r = korbAusBestellung([{ name: 'Test', qty: 1, extraDetails: [{ name: 'Hot Special: Huhn, Tofu', price: 0 }] }],
    { idBasis: 1, baukasten: bk, ausverkauft: [], artikel: { Test: { preis: 10, bk: 'X1', ausverkauft: false } } });
  assert.equal(r.korb[0].basePreis, 14);   // 10 + 1,50 Fleisch + 2,50 zweites Hot Special
});

test('Getränk: Preis aus der Karte, ausverkauft oder unbekannt → weg', () => {
  const r = korbAusBestellung([
    { name: 'Coca-Cola Original', price: 0.01, qty: 3, extraDetails: [], note: '' },
    { name: 'Coca-Cola Zero', price: 2.9, qty: 1, extraDetails: [] },
    { name: 'Pizza Margherita', price: 7, qty: 1, extraDetails: [] },
  ], karte({ artikel: { ...karte().artikel, 'Coca-Cola Zero': { preis: 2.9, ausverkauft: true, bk: null } } }));
  assert.equal(r.korb.length, 1);
  assert.equal(r.korb[0].basePreis, 2.9);
  assert.equal(r.korb[0].preis, 8.7);
  assert.deepEqual(r.fehlt, [
    { name: 'Coca-Cola Zero', grund: 'ist gerade ausverkauft' },
    { name: 'Pizza Margherita', grund: 'gibt es nicht mehr' },
  ]);
});

test('Gratisgabe einer Aktion fällt still weg, Kaputtes wird übergangen', () => {
  const r = korbAusBestellung([
    { name: 'Pizza Margherita 22 cm (GRATIS)', price: 0, qty: 1 },
    null, 'x', { name: '' }, { qty: 2 },
  ], karte());
  assert.deepEqual(r, { korb: [], fehlt: [] });
  assert.deepEqual(korbAusBestellung(null, karte()), { korb: [], fehlt: [] });
});

test('Format wie der gemerkte Warenkorb (odisahaus_warenkorb), Anmerkung bleibt', () => {
  const [p] = korbAusBestellung([bowl({ note: ' ohne Zwiebeln ', _id: 'x', qty: 500 })], karte()).korb;
  assert.deepEqual(Object.keys(p).sort(), ['basePreis', 'extraDetails', 'id', 'name', 'note', 'preis', 'qty']);
  assert.equal(typeof p.id, 'number');
  assert.equal(p.note, 'ohne Zwiebeln');
  assert.equal(p.qty, 99);
  // korbLaden in index.html behält nur Einträge mit Name (Text) und Preis (Zahl), ohne isFree
  assert.ok(typeof p.name === 'string' && typeof p.preis === 'number' && !p.isFree);
  assert.match(index, /warenkorb = g\.artikel\.filter\(i => i && typeof i\.name === 'string' && typeof i\.preis === 'number' && !i\.isFree\);/);
});

test('zusammenfuehren: gleiche Zeile erhöht die Menge, andere Auswahl bleibt eigene Zeile', () => {
  const [a] = korbAusBestellung([bowl()], karte()).korb;
  const bestehend = [{ ...a, id: 1, qty: 1, preis: a.basePreis }, { id: 2, name: 'Gratis', preis: 0, isFree: true }];
  const anders = { ...a, id: 3, note: 'scharf' };
  const korb = zusammenfuehren(bestehend, [{ ...a, qty: 2, preis: a.basePreis * 2 }, anders]);
  assert.equal(korb.length, 3);
  assert.equal(korb[0].qty, 3);
  assert.equal(korb[0].preis, 52.2);
  assert.equal(korb[2].note, 'scharf');
  assert.equal(bestehend[0].qty, 3);   // dieselben Objekte wie im Warenkorb der Seite
});

// ─── Wo es hängt (nur gelesen, ohne Browser) ───
test('baukasten.js schreibt die Auswahl so, wie nachbestellen.js sie liest', () => {
  const bk = fs.readFileSync(path.join(wurzel, 'baukasten.js'), 'utf8');
  assert.match(bk, /extraDetails\.push\(\{ name: `\$\{s\.titel\}: \$\{w\.join\(', '\)\}`, price: schrittPreis\(s, w\) \}\)/);
  assert.match(bk, /extraDetails\.push\(\{ name: `Getränk: \$\{zustand\.getraenk\}`, price: art\.menue\.aufpreis \}\)/);
  assert.match(bk, /art\.name \+ \(zustand\.groesse \? ' ' \+ zustand\.groesse : ''\) \+ \(zustand\.menue \? ' \(Menü\)' : ''\)/);
});

test('index.html liest reorderItems einmal, löscht sie und legt die Positionen in den Warenkorb', () => {
  assert.match(index, /<script src="nachbestellen\.js"><\/script>/);
  const teil = index.slice(index.indexOf('ERNEUT BESTELLEN (aus dem Kundenkonto)'));
  assert.match(teil, /localStorage\.removeItem\(EINTRAEGE\)/);
  assert.match(teil, /localStorage\.removeItem\(ART\)/);
  assert.match(teil, /EINTRAEGE = 'reorderItems', ART = 'reorderMode'/);
  assert.match(teil, /Nachbestellen\.korbAusBestellung\(g\.items, karteLesen\(/);
  assert.match(teil, /addFreePizzaIfNeeded\(\);\s*renderWarenkorb\(\);/);
  // Açaí-Sperre der Seite geht mit (dieselbe Liste wie lieferHindernis und der Server)
  assert.match(teil, /nurImLaden: typeof NUR_IM_LADEN_NAMEN !== 'undefined' \? NUR_IM_LADEN_NAMEN/);
  // nachbestellen.js nach baukasten.js, damit window.BAUKASTEN und die Seite fertig sind
  assert.ok(index.indexOf('<script src="nachbestellen.js">') > index.indexOf('<script src="baukasten.js">'));
});
