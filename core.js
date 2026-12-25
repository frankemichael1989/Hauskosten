'use strict';
/* Rechen- und Abgleichlogik ohne Oberfläche. Wird im Browser und in den Tests (Node) benutzt.
 *
 * Datenmodell:
 *   nodes    Projekte und Unterteilungen (parentId = null: Hauptbereich)
 *   entries  direkt eingetragene Kosten
 *   hb       Abbild der übernommenen Haushaltsbuch-Buchungen. updatedAt stammt aus dem Haushaltsbuch.
 *   assign   Entscheidungen zu diesen Buchungen (Zuordnung oder gelöscht), gleiche ID wie in hb
 *   prefs    Aussehen, gewählte Tags
 * hb und assign sind getrennt, damit eine Korrektur im Haushaltsbuch nie eine Zuordnung von einem anderen Gerät überschreibt.
 * Beträge sind immer positive Cent-Werte, das Vorzeichen ergibt sich aus type. */
const Core = (() => {
  const COLLS = ['nodes', 'entries', 'hb', 'assign', 'prefs'];
  const MA = ['Material', 'Arbeitskosten'], MAG = [...MA, 'Gerätemiete'];
  const START = [
    ['Hauskauf', '#007AFF', { 'Kaufpreis': [], 'Kaufnebenkosten': ['Notar', 'Grundbuch', 'Grunderwerbsteuer', 'Makler'] }],
    ['Renovierung', '#FF9500', { 'Elektrik': MA, 'Wasser und Abwasser': MA, 'Heizung': MA, 'Trockenbau': MA, 'Malerarbeiten': MA, 'Fußboden': MA, 'Türen und Fenster': MA }],
    ['Smarthome und Netzwerktechnik', '#5856D6', { 'Lichttechnik': [], 'Rollladen': [], 'Zentralen': [], 'Netzwerk': [] }],
    ['Garten', '#30B455', { 'Pflanzen': [], 'Zaun': MAG, 'Terrasse': MAG, 'Einfahrt und Wege': MAG, 'Sauna': [...MAG, 'Bauantrag & Co.'], 'Schwimmteich': [...MAG, 'Pflanzen', 'Technik und Zubehör'] }],
    ['Entsorgung', '#A2845E', { 'Sperrmüll': [], 'Garten- und Grünabfälle': [] }]
  ];
  // Feste IDs und updatedAt = 1, damit die Startliste auf mehreren Geräten nicht doppelt entsteht.
  function seed() {
    const nodes = [];
    START.forEach(([name, color, kids], i) => {
      nodes.push({ id: `p${i}`, name, parentId: null, order: i, color, updatedAt: 1 });
      Object.entries(kids).forEach(([k, subs], j) => {
        nodes.push({ id: `p${i}-${j}`, name: k, parentId: `p${i}`, order: j, updatedAt: 1 });
        subs.forEach((s, l) => nodes.push({ id: `p${i}-${j}-${l}`, name: s, parentId: `p${i}-${j}`, order: l, updatedAt: 1 }));
      });
    });
    return { nodes, entries: [], hb: [], assign: [], prefs: [] };
  }

  function parseAmount(str) {
    let s = String(str).replace(/[€\s]/g, '');
    if (!s) return NaN;
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, ''); // 450.000 sind vierhundertfünfzigtausend
    const n = Number(s);
    return Number.isFinite(n) ? Math.round(n * 100) : NaN;
  }

  function put(db, coll, obj) {
    const i = db[coll].findIndex(x => x.id === obj.id);
    // Immer neuer als der bisherige Stand, auch wenn die Uhr eines anderen Geräts vorgeht.
    const o = { ...obj, updatedAt: Math.max(Date.now(), 2, ((db[coll][i] || {}).updatedAt || 0) + 1) };
    if (i >= 0) db[coll][i] = o; else db[coll].push(o);
    return o;
  }

  function mergeDb(a, b) {
    const out = {}; let localChanged = false, remoteChanged = false;
    for (const c of COLLS) {
      const m = new Map((a[c] || []).map(x => [x.id, x])), bm = new Map((b[c] || []).map(x => [x.id, x]));
      for (const [id, x] of bm) {
        const l = m.get(id);
        if (!l || (x.updatedAt || 0) > (l.updatedAt || 0)) { m.set(id, x); localChanged = true; }
        else if ((x.updatedAt || 0) < (l.updatedAt || 0)) remoteChanged = true;
      }
      for (const id of m.keys()) if (!bm.has(id)) remoteChanged = true;
      out[c] = [...m.values()];
    }
    return { db: out, localChanged, remoteChanged };
  }

  // Gültiger Projektbaum. Unterteilungen gelöschter Projekte fallen weg, Kreise werden aufgebrochen.
  function tree(db) {
    const all = new Map(db.nodes.map(n => [n.id, n])), parent = new Map(), byId = new Map(), kids = new Map();
    for (const n of db.nodes) {
      let dead = false, cur = n, cyc = null; const seen = [];
      while (cur) {
        if (cur.deleted) { dead = true; break; }
        if (seen.includes(cur.id)) { cyc = seen.slice(seen.indexOf(cur.id)); break; }
        seen.push(cur.id);
        if (!cur.parentId) break;
        cur = all.get(cur.parentId);
      }
      if (dead) continue;
      byId.set(n.id, n);
      parent.set(n.id, !n.parentId || !all.has(n.parentId) || (cyc && [...cyc].sort()[0] === n.id) ? null : n.parentId);
    }
    for (const [id, p] of parent) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(byId.get(id)); }
    for (const l of kids.values()) l.sort((a, b) => (a.order || 0) - (b.order || 0) || a.name.localeCompare(b.name, 'de') || (a.id < b.id ? -1 : 1));
    return { byId, parentOf: id => parent.get(id) ?? null, kids: id => kids.get(id) || [] };
  }
  function path(db, id, t = tree(db)) { const p = []; while (id && t.byId.has(id)) { p.unshift(t.byId.get(id)); id = t.parentOf(id); } return p; }
  function subtree(t, id) { const out = [id]; for (const k of t.kids(id)) out.push(...subtree(t, k.id)); return out; }

  // Teilbeträge ergeben immer genau den Gesamtbetrag, auch wenn dieser sich nachträglich geändert hat.
  function fitParts(parts, amount) {
    if (parts.length === 1) return [{ nodeId: parts[0].nodeId, amount }];
    const s = parts.reduce((x, p) => x + p.amount, 0); if (s === amount || !s) return parts;
    let rest = amount;
    return parts.map((p, i) => { const a = i === parts.length - 1 ? rest : Math.round(p.amount * amount / s); rest -= a; return { nodeId: p.nodeId, amount: a }; });
  }
  // state: ok · new (noch nicht zugeordnet) · check (Betrag geändert, Aufteilung prüfen) · lost (Projekt gibt es nicht mehr)
  function entries(db, t = tree(db)) {
    const as = new Map(db.assign.map(a => [a.id, a]));
    const make = (e, parts, origin) => {
      const lost = parts.some(p => !t.byId.has(p.nodeId)), sum = parts.reduce((x, p) => x + p.amount, 0);
      const state = !parts.length ? 'new' : lost ? 'lost' : parts.length > 1 && sum !== e.amount ? 'check' : 'ok';
      return { ...e, origin, state, parts: fitParts(parts, e.amount) };
    };
    return [
      ...db.entries.filter(e => !e.deleted).map(e => make(e, e.parts || [], 'manual')),
      ...db.hb.filter(e => !as.get(e.id)?.dismissed).map(e => make(e, as.get(e.id)?.parts || [], 'hb'))
    ].sort((a, b) => b.date.localeCompare(a.date) || (a.id < b.id ? -1 : 1));
  }
  const dismissed = db => db.assign.filter(a => a.dismissed).map(a => db.hb.find(h => h.id === a.id)).filter(Boolean).sort((a, b) => b.date.localeCompare(a.date));
  const counts = e => e.state === 'ok' || e.state === 'check';
  const sign = e => e.type === 'income' ? -1 : 1;
  // Summe je Projekt einschließlich aller Unterteilungen; Schlüssel null = Gesamt
  function totals(db, t = tree(db), list = entries(db, t)) {
    const m = new Map([[null, 0]]); for (const id of t.byId.keys()) m.set(id, 0);
    for (const e of list) if (counts(e)) for (const p of e.parts) {
      const v = sign(e) * p.amount; m.set(null, m.get(null) + v);
      for (let id = p.nodeId; id; id = t.parentOf(id)) m.set(id, m.get(id) + v);
    }
    return m;
  }

  // Übernimmt getaggte Buchungen. Einmal übernommene bleiben, auch ohne Tag oder nach Löschung im Haushaltsbuch.
  function importHb(db, src, tagIds) {
    const known = new Map(db.hb.map((x, i) => [x.id, i])), want = new Set(tagIds), cats = new Map((src.categories || []).map(c => [c.id, c.name]));
    let changed = false;
    for (const x of src.transactions || []) {
      const i = known.get(x.id), at = Math.max(x.updatedAt || 0, 1), off = !!x.deleted || x.type === 'transfer';
      if (i === undefined) {
        if (off || !(x.tags || []).some(id => want.has(id))) continue;
      } else if (at <= db.hb[i].updatedAt) continue;
      const snap = off ? { ...db.hb[i], gone: true, updatedAt: at }
        : { id: x.id, type: x.type === 'income' ? 'income' : 'expense', amount: x.amount, date: x.date, note: x.note || '', cat: cats.get(x.subId) || cats.get(x.categoryId) || '', gone: false, updatedAt: at };
      if (i === undefined) { known.set(x.id, db.hb.length); db.hb.push(snap); } else db.hb[i] = snap;
      changed = true;
    }
    return changed;
  }

  function countIn(db, id) { const s = new Set(subtree(tree(db), id)); return entries(db).filter(e => e.parts.some(p => s.has(p.nodeId))).length; }
  // Löscht ein Projekt samt Unterteilungen und bucht dessen Kosten auf target um.
  function deleteNode(db, id, target) {
    const ids = subtree(tree(db), id), s = new Set(ids);
    if (target) for (const c of ['entries', 'assign']) for (const e of [...db[c]]) {
      if (e.deleted || e.dismissed || !(e.parts || []).some(p => s.has(p.nodeId))) continue;
      const m = new Map(); for (const p of e.parts) { const n = s.has(p.nodeId) ? target : p.nodeId; m.set(n, (m.get(n) || 0) + p.amount); }
      put(db, c, { ...e, parts: [...m].map(([nodeId, amount]) => ({ nodeId, amount })) });
    }
    for (const n of ids) put(db, 'nodes', { ...db.nodes.find(x => x.id === n), deleted: true });
  }

  function csv(db) {
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`, t = tree(db);
    const rows = [['Datum', 'Art', 'Betrag', 'Bereich', 'Projekt', 'Notiz', 'Herkunft']];
    for (const e of entries(db, t).reverse()) for (const p of e.parts.length && e.state !== 'lost' ? e.parts : [{ nodeId: null, amount: e.amount }]) {
      const names = path(db, p.nodeId, t).map(n => n.name);
      rows.push([e.date.split('-').reverse().join('.'), e.type === 'income' ? 'Gutschrift' : 'Ausgabe', (sign(e) * p.amount / 100).toFixed(2).replace('.', ','), names[0] || 'Nicht zugeordnet', names.join(' › '), e.note || e.cat || '', e.origin === 'hb' ? 'Haushaltsbuch' : 'Direkt eingetragen']);
    }
    return rows.map(r => r.map(q).join(';')).join('\r\n');
  }
  return { COLLS, seed, parseAmount, put, mergeDb, tree, path, subtree, entries, dismissed, counts, sign, totals, importHb, countIn, deleteNode, csv };
})();
if (typeof module !== 'undefined') module.exports = Core;
