'use strict';
const test = require('node:test'), eq = require('node:assert').deepStrictEqual, ok = require('node:assert').ok;
const C = require('../core.js');
const fresh = () => C.seed();
const tx = (id, o = {}) => ({ id, type: 'expense', amount: 1000, date: '2026-05-01', note: 'Kabel', categoryId: 'c1', tags: ['t1'], updatedAt: 100, ...o });
const hb = (...t) => ({ transactions: t, tags: [], categories: [{ id: 'c1', name: 'Wohnen' }] });
const nid = (db, ...names) => { let p = null; for (const n of names) p = db.nodes.find(x => x.parentId === p && x.name === n).id; return p; };
const entry = (db, id) => C.entries(db).find(e => e.id === id);

test('Beträge: Tausenderpunkte, Komma, Punkt', () => {
  eq(['450.000', '1.234,56', '12,5', '12.50', '1.250.000', '84,90 €', '1234'].map(C.parseAmount), [45000000, 123456, 1250, 1250, 125000000, 8490, 123400]);
  ok(Number.isNaN(C.parseAmount('abc'))); ok(Number.isNaN(C.parseAmount('')));
});
test('Startliste vollständig, IDs eindeutig und stabil', () => {
  const a = fresh(), b = fresh(); eq(a.nodes, b.nodes); eq(new Set(a.nodes.map(n => n.id)).size, a.nodes.length);
  eq(a.nodes.filter(n => !n.parentId).map(n => n.name), ['Hauskauf', 'Renovierung', 'Smarthome und Netzwerktechnik', 'Garten', 'Entsorgung']);
  nid(a, 'Hauskauf', 'Kaufnebenkosten', 'Makler'); nid(a, 'Garten', 'Schwimmteich', 'Technik und Zubehör'); nid(a, 'Garten', 'Sauna', 'Bauantrag & Co.');
  nid(a, 'Renovierung', 'Wasser und Abwasser', 'Arbeitskosten');
});
test('Übernahme: mehrere Tags, nur passende, keine gelöschten oder Umbuchungen', () => {
  const db = fresh();
  ok(C.importHb(db, hb(tx('a'), tx('b', { tags: ['t2'] }), tx('c', { tags: ['x'] }), tx('d', { deleted: true }), tx('e', { type: 'transfer' })), ['t1', 't2']));
  eq(C.entries(db).map(e => [e.id, e.state]).sort(), [['a', 'new'], ['b', 'new']]);
  ok(!C.importHb(db, hb(tx('a'), tx('b', { tags: ['t2'] })), ['t1', 't2']));
});
test('Tag entfernt: Eintrag bleibt; Korrektur kommt an; Löschung bleibt mit Hinweis', () => {
  const db = fresh(), n = nid(db, 'Renovierung', 'Elektrik', 'Material');
  C.importHb(db, hb(tx('a')), ['t1']); C.put(db, 'assign', { id: 'a', parts: [{ nodeId: n, amount: 1000 }] });
  C.importHb(db, hb(tx('a', { tags: [], amount: 1500, updatedAt: 200 })), ['t1']);
  eq([entry(db, 'a').amount, entry(db, 'a').state, entry(db, 'a').parts], [1500, 'ok', [{ nodeId: n, amount: 1500 }]]);
  C.importHb(db, hb(tx('a', { tags: [], amount: 1500, deleted: true, updatedAt: 300 })), ['t1']);
  eq([entry(db, 'a').gone, entry(db, 'a').amount], [true, 1500]);
  eq(C.totals(db).get(nid(db, 'Renovierung')), 1500);
});
test('In der Haus-App gelöscht: kommt auch nach Korrektur nicht wieder', () => {
  const db = fresh(); C.importHb(db, hb(tx('a')), ['t1']); C.put(db, 'assign', { id: 'a', dismissed: true, parts: [] });
  C.importHb(db, hb(tx('a', { amount: 5, updatedAt: 500 })), ['t1']); eq(C.entries(db).length, 0); eq(C.dismissed(db).length, 1);
});
test('Zuordnung und Korrektur auf zwei Geräten gehen beim Abgleich nicht verloren', () => {
  const a = fresh(); C.importHb(a, hb(tx('a')), ['t1']); const b = structuredClone(a);
  const n = nid(a, 'Garten', 'Zaun'); C.put(a, 'assign', { id: 'a', parts: [{ nodeId: n, amount: 1000 }] });
  C.importHb(b, hb(tx('a', { amount: 2000, updatedAt: 1e15 })), ['t1']);
  for (const m of [C.mergeDb(a, b).db, C.mergeDb(b, a).db]) eq([entry(m, 'a').state, entry(m, 'a').parts], ['ok', [{ nodeId: n, amount: 2000 }]]);
});
test('Aufteilung: Summen, Betragsänderung verlangt Prüfung und bleibt centgenau', () => {
  const db = fresh(), n1 = nid(db, 'Renovierung', 'Elektrik'), n2 = nid(db, 'Renovierung', 'Malerarbeiten');
  C.importHb(db, hb(tx('a', { amount: 20000 })), ['t1']); C.put(db, 'assign', { id: 'a', parts: [{ nodeId: n1, amount: 12000 }, { nodeId: n2, amount: 8000 }] });
  let t = C.totals(db); eq([t.get(n1), t.get(n2), t.get(nid(db, 'Renovierung')), t.get(null)], [12000, 8000, 20000, 20000]);
  C.importHb(db, hb(tx('a', { amount: 9999, updatedAt: 200 })), ['t1']); eq(entry(db, 'a').state, 'check'); eq(C.totals(db).get(null), 9999);
});
test('Einnahmen mindern Kosten', () => {
  const db = fresh(), n = nid(db, 'Garten');
  C.put(db, 'entries', { id: 'm1', type: 'expense', amount: 5000, date: '2026-01-01', note: '', parts: [{ nodeId: n, amount: 5000 }] });
  C.put(db, 'entries', { id: 'm2', type: 'income', amount: 2000, date: '2026-01-01', note: '', parts: [{ nodeId: n, amount: 2000 }] });
  eq(C.totals(db).get(null), 3000);
});
test('Projekt löschen verschiebt Kosten samt Unterebenen', () => {
  const db = fresh(), el = nid(db, 'Renovierung', 'Elektrik'), mat = nid(db, 'Renovierung', 'Elektrik', 'Material'), arb = nid(db, 'Renovierung', 'Elektrik', 'Arbeitskosten'), hz = nid(db, 'Renovierung', 'Heizung');
  C.put(db, 'entries', { id: 'm', type: 'expense', amount: 300, date: '2026-01-01', note: '', parts: [{ nodeId: mat, amount: 100 }, { nodeId: arb, amount: 200 }] });
  eq(C.countIn(db, el), 1); C.deleteNode(db, el, hz);
  eq(entry(db, 'm').parts, [{ nodeId: hz, amount: 300 }]); ok(!C.tree(db).byId.has(mat)); eq(C.totals(db).get(null), 300);
});
test('Zuordnung auf anderswo gelöschtes Projekt landet wieder im Eingang', () => {
  const db = fresh(), n = nid(db, 'Garten', 'Zaun', 'Material');
  C.put(db, 'entries', { id: 'm', type: 'expense', amount: 300, date: '2026-01-01', note: '', parts: [{ nodeId: n, amount: 300 }] });
  db.nodes.find(x => x.id === nid(db, 'Garten', 'Zaun')).deleted = true; eq(entry(db, 'm').state, 'lost'); eq(C.totals(db).get(null), 0);
});
test('Beliebig tief, Kreise durch gleichzeitiges Verschieben zerstören nichts', () => {
  const db = fresh(); let p = null; for (let i = 0; i < 40; i++) { C.put(db, 'nodes', { id: 'n' + i, name: 'N' + i, parentId: p, order: 1 }); p = 'n' + i; }
  C.put(db, 'entries', { id: 'm', type: 'expense', amount: 7, date: '2026-01-01', note: '', parts: [{ nodeId: 'n39', amount: 7 }] });
  eq(C.totals(db).get('n0'), 7); eq(C.path(db, 'n39').length, 40);
  db.nodes.find(x => x.id === 'n0').parentId = 'n39'; eq(C.totals(db).get(null), 7); eq(C.tree(db).byId.size, db.nodes.length);
});
test('CSV: eine Zeile je Teil', () => {
  const db = fresh(); C.put(db, 'entries', { id: 'm', type: 'income', amount: 300, date: '2026-01-02', note: 'a"b', parts: [{ nodeId: nid(db, 'Hauskauf', 'Kaufpreis'), amount: 300 }] });
  eq(C.csv(db).split('\r\n')[1], '"02.01.2026";"Gutschrift";"-3,00";"Hauskauf";"Hauskauf › Kaufpreis";"a""b";"Direkt eingetragen"');
});
