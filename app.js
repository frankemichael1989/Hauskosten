'use strict';
/* Hauskosten – Kosten für Hauskauf, Renovierung und Garten (PWA, Abgleich über Google Drive).
 * Schwester-App des Haushaltsbuchs: liest dessen Drive-Datei nur, schreibt nie hinein.
 * Rechen- und Abgleichlogik: core.js */

// ───────────────────────── Hilfsfunktionen ─────────────────────────
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
const now = () => Date.now();
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const fmtDate = iso => iso ? iso.split('-').reverse().join('.') : '';
const EUR = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const money = c => EUR.format(c / 100);
const download = (name, text, type) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 4200);
}

// ───────────────────────── Daten ─────────────────────────
const LS = { data: 'haus.data.v1', cid: 'haus.clientId', fileId: 'haus.fileId', theme: 'haus.theme', connected: 'haus.connected', dirty: 'haus.dirty', lastSync: 'haus.lastSync', look: 'haus.look', bgimg: 'haus.bgimg', hbTags: 'haus.hbTags', hbRead: 'haus.hbRead' };
const COLLS = Core.COLLS, parseAmount = Core.parseAmount;
const FILE_NAME = 'Hauskosten-Daten.json';
const FOLDER_NAME = 'Haushaltsbuch';
const HB_FILE = 'Finanzen-Daten.json';
const SWATCHES = ['#007AFF', '#30B455', '#FF9500', '#FF3B30', '#AF52DE', '#5856D6', '#5AC8FA', '#FF6482', '#00C7BE', '#A2845E', '#8E8E93', '#FFCC00'];

// Beide Apps liegen unter derselben Adresse. Ist das Haushaltsbuch auf diesem Gerät eingerichtet, gilt dessen Client-ID gleich mit.
if (localStorage.getItem(LS.cid) === null && localStorage.getItem('fin.clientId')) localStorage.setItem(LS.cid, localStorage.getItem('fin.clientId'));

let db = loadLocal();
let rev = 0;
function loadLocal() {
  try {
    const d = JSON.parse(localStorage.getItem(LS.data));
    if (d) { for (const c of COLLS) d[c] = d[c] || []; return d; }
  } catch (e) { /* ignorieren */ }
  return Core.seed();
}
function saveLocal() { localStorage.setItem(LS.data, JSON.stringify(db)); }
function touch() { rev++; localStorage.setItem(LS.dirty, '1'); saveLocal(); setStatus(); syncSoon(); }
function upsert(coll, obj) { const o = Core.put(db, coll, obj); touch(); return o; }
const act = c => db[c].filter(x => !x.deleted);
const byId = (c, id) => db[c].find(x => x.id === id);
const selTags = () => byId('prefs', 'tags')?.ids || [];
const hbTags = () => { try { return JSON.parse(localStorage.getItem(LS.hbTags) || '[]'); } catch { return []; } };

// ───────────────────────── Dialoge ─────────────────────────
const dlg = $('#dlg'), dlg2 = $('#dlg2');
function confirmDlg(msg, okLabel = 'Löschen') {
  return new Promise(res => {
    dlg2.innerHTML = `<form><h2>Bitte bestätigen</h2><p>${esc(msg)}</p>
      <div class="actions"><button type="button" class="btn" data-x>Abbrechen</button><button class="btn danger">${esc(okLabel)}</button></div></form>`;
    let ok = false;
    dlg2.onclose = () => res(ok);
    $('[data-x]', dlg2).onclick = () => dlg2.close();
    $('form', dlg2).onsubmit = e => { e.preventDefault(); ok = true; dlg2.close(); };
    dlg2.showModal();
  });
}

// ───────────────────────── Hilfen ─────────────────────────
const fmtAmt = c => (c / 100).toFixed(2).replace('.', ',');
const signed = c => c < 0 ? '−' + money(-c) : money(c);
const rootOf = (t, id) => { let p; while ((p = t.parentOf(id))) id = p; return t.byId.get(id); };
const colorOf = (t, id) => (t.byId.has(id) && rootOf(t, id).color) || '#8E8E93';
const titleBar = (t, right = '') => `<div class="navtitle"><h2>${esc(t)}</h2><div class="row">${right}</div></div>`;
const pathText = (t, id) => Core.path(db, id, t).map(n => n.name).join(' › ');
const isOpen = e => e.state !== 'ok';
const STATE_TXT = { new: '', check: 'Betrag geändert, Aufteilung prüfen', lost: 'Projekt gelöscht, bitte neu zuordnen' };
const gonePill = e => e.gone ? ' <span class="pill n">im Haushaltsbuch gelöscht</span>' : '';

let view = 'home', nodeId = null;
const expanded = new Set();
const F = { q: '', root: '', from: '', to: '', limit: 100 };

function nodeOptions(t, sel, { skip = new Set(), allowRoot = false, blank = '' } = {}) {
  const opt = (id, label) => `<option value="${esc(id)}" ${sel === id ? 'selected' : ''}>${esc(label)}</option>`;
  const walk = (id, pre) => t.kids(id).filter(k => !skip.has(k.id)).map(k => opt(k.id, pre + k.name) + walk(k.id, pre + k.name + ' › ')).join('');
  return (blank ? `<option value="">${esc(blank)}</option>` : '') + (allowRoot ? '<option value="">Eigener Hauptbereich</option>' : '')
    + t.kids(null).filter(r => !skip.has(r.id)).map(r => `<optgroup label="${esc(r.name)}">${opt(r.id, r.name + ' (allgemein)')}${walk(r.id, '')}</optgroup>`).join('');
}

function entryRow(e, t, part) {
  const amt = Core.sign(e) * (part ?? e.amount), where = e.parts.length > 1 ? `Aufgeteilt auf ${e.parts.length} Projekte` : e.parts[0] ? pathText(t, e.parts[0].nodeId) : 'Nicht zugeordnet';
  const c = isOpen(e) ? 'var(--yellow)' : esc(colorOf(t, e.parts[0].nodeId));
  return `<li class="item" data-entry="${esc(e.id)}" tabindex="0" role="button"><span class="dot" style="background:${c}"></span><div class="grow"><div class="t">${esc(e.note || e.cat || 'Ohne Notiz')}${gonePill(e)}</div><div class="s">${fmtDate(e.date)} · ${esc(STATE_TXT[e.state] || where)}${e.origin === 'hb' ? ' · Haushaltsbuch' : ''}</div></div><span class="a ${amt < 0 ? 'inc' : 'exp'}">${signed(amt)}</span></li>`;
}
function bindRows(el) {
  $$('[data-entry]', el).forEach(li => {
    li.onclick = () => openEntry(Core.entries(db).find(e => e.id === li.dataset.entry));
    li.onkeydown = ev => { if (ev.key === 'Enter') li.click(); };
  });
}

// ───────────────────────── Startseite ─────────────────────────
function renderHome(el) {
  const t = Core.tree(db), all = Core.entries(db, t), tot = Core.totals(db, t, all), open = all.filter(isOpen), roots = t.kids(null);
  const connected = localStorage.getItem(LS.connected) === '1', max = Math.max(1, ...roots.map(r => tot.get(r.id)));
  let h = '';
  if (!connected) h += `<div class="banner"><span>Verbinde Google Drive, damit PC und Handy zusammenarbeiten und Buchungen aus dem Haushaltsbuch ankommen.</span><button class="btn sm" data-go="settings">Einrichten</button></div>`;
  else if (!selTags().length) h += `<div class="banner"><span>Wähle aus, welche Tags aus dem Haushaltsbuch übernommen werden.</span><button class="btn sm" data-go="settings">Tags wählen</button></div>`;
  h += `<div class="card hero"><small>Gesamtkosten</small><span class="big">${signed(tot.get(null))}</span>
    ${roots.map(r => `<button type="button" class="area" data-node="${esc(r.id)}"><span class="row spread"><b><span class="dot" style="background:${esc(r.color || '#8E8E93')}"></span>${esc(r.name)}</b><span class="am">${signed(tot.get(r.id))}</span></span>
      <span class="bar"><i style="width:${Math.max(0, tot.get(r.id) / max * 100).toFixed(1)}%;background:${esc(r.color || '#8E8E93')}"></i></span></button>`).join('')}</div>`;
  h += `<div class="card" id="inbox"><h2>Neu aus dem Haushaltsbuch${open.length ? ` (${open.length})` : ''}</h2>`;
  h += open.length ? (open.some(e => !Core.counts(e)) ? '<div class="small muted">Neue Beträge zählen erst nach dem Zuordnen in die Gesamtkosten.</div>' : '') + open.map(e => `<div class="inrow"><div class="row"><div class="grow"><div class="t">${esc(e.note || e.cat || 'Ohne Notiz')}${gonePill(e)}</div>
      <div class="small muted">${fmtDate(e.date)}${e.cat ? ' · ' + esc(e.cat) : ''}${e.type === 'income' ? ' · Einnahme, mindert die Kosten' : ''}</div>${STATE_TXT[e.state] ? `<div class="small txt-y">${STATE_TXT[e.state]}</div>` : ''}</div><b class="am">${signed(Core.sign(e) * e.amount)}</b></div>
      <div class="due-actions"><button class="btn sm danger" data-del="${esc(e.id)}">Löschen</button><button class="btn sm primary" data-assign="${esc(e.id)}">${e.state === 'check' ? 'Prüfen' : 'Zuordnen'}</button></div></div>`).join('')
    : `<div class="empty">Alles zugeordnet. Neue Buchungen mit deinen gewählten Tags erscheinen hier.</div>`;
  el.innerHTML = h + '</div>';
  const get = id => Core.entries(db).find(e => e.id === id);
  $$('[data-go]', el).forEach(b => b.onclick = () => go(b.dataset.go));
  $$('[data-node]', el).forEach(b => b.onclick = () => goNode(b.dataset.node));
  $$('[data-assign]', el).forEach(b => b.onclick = () => openEntry(get(b.dataset.assign)));
  $$('[data-del]', el).forEach(b => b.onclick = () => deleteEntry(get(b.dataset.del)));
}

// ───────────────────────── Projekte ─────────────────────────
function treeHtml(t, tot, parent, depth = 0) {
  return t.kids(parent).map(n => {
    const has = t.kids(n.id).length, op = expanded.has(n.id);
    return `<li class="item node" style="padding-left:${Math.min(depth, 8) * 20 + 2}px">${has ? `<button type="button" class="twist ${op ? 'on' : ''}" data-twist="${esc(n.id)}" aria-expanded="${op}" aria-label="${esc(n.name)} ${op ? 'zuklappen' : 'aufklappen'}"><svg class="ic" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button>` : '<span class="twist"></span>'}
      <button type="button" class="nodebtn" data-node="${esc(n.id)}">${depth || parent ? '' : `<span class="dot" style="background:${esc(n.color || '#8E8E93')}"></span>`}<span class="t grow">${esc(n.name)}</span><span class="a ${tot.get(n.id) ? '' : 'muted'}">${signed(tot.get(n.id))}</span></button></li>${has && op ? treeHtml(t, tot, n.id, depth + 1) : ''}`;
  }).join('');
}
function renderProjects(el) {
  const t = Core.tree(db), all = Core.entries(db, t), tot = Core.totals(db, t, all);
  if (nodeId && !t.byId.has(nodeId)) nodeId = null;
  const n = nodeId && t.byId.get(nodeId);
  let h = '';
  if (!n) h = titleBar('Projekte', '<button class="btn sm" id="addnode">Neuer Bereich</button>') + `<div class="card"><ul class="list">${treeHtml(t, tot, null) || '<li class="empty">Noch keine Projekte.</li>'}</ul></div>`;
  else {
    const p = Core.path(db, n.id, t), own = all.filter(e => Core.counts(e) && e.parts.some(x => x.nodeId === n.id));
    h = `<nav class="crumbs" aria-label="Pfad"><button class="link" data-node="">Projekte</button>${p.slice(0, -1).map(x => ` › <button class="link" data-node="${esc(x.id)}">${esc(x.name)}</button>`).join('')}</nav>`
      + titleBar(n.name, '<button class="btn sm" id="editnode">Bearbeiten</button>')
      + `<div class="card hero"><small>Kosten mit allen Unterteilungen</small><span class="big" style="margin-bottom:0">${signed(tot.get(n.id))}</span></div>
      <div class="card"><div class="row spread"><h2 style="margin:0">Unterteilungen</h2><button class="btn sm" id="addnode">Hinzufügen</button></div><ul class="list">${treeHtml(t, tot, n.id) || '<li class="empty">Noch keine Unterteilungen.</li>'}</ul></div>
      <div class="card"><div class="row spread"><h2 style="margin:0">Direkt hier eingetragen</h2><button class="btn sm" id="addcost">Kosten eintragen</button></div><ul class="list">${own.map(e => entryRow(e, t, e.parts.filter(x => x.nodeId === n.id).reduce((s, x) => s + x.amount, 0))).join('') || '<li class="empty">Noch keine Kosten auf dieser Ebene.</li>'}</ul></div>`;
  }
  el.innerHTML = h;
  $$('[data-node]', el).forEach(b => b.onclick = () => goNode(b.dataset.node || null));
  $$('[data-twist]', el).forEach(b => b.onclick = () => { const id = b.dataset.twist; expanded.has(id) ? expanded.delete(id) : expanded.add(id); render(); $(`[data-twist="${CSS.escape(id)}"]`)?.focus(); });
  $('#addnode', el).onclick = () => openNode(null, nodeId);
  if (n) { $('#editnode', el).onclick = () => openNode(n); $('#addcost', el).onclick = () => openEntry(null, n.id); }
  bindRows(el);
}
function goNode(id) { nodeId = id; view = 'projects'; render(); window.scrollTo(0, 0); }

function openNode(n, parentId = null) {
  const t = Core.tree(db), curParent = n ? t.parentOf(n.id) : parentId;
  let color = n?.color || SWATCHES[t.kids(null).length % SWATCHES.length];
  dlg.innerHTML = `<form autocomplete="off"><h2>${n ? 'Projekt bearbeiten' : curParent ? 'Neue Unterteilung' : 'Neuer Bereich'}</h2>
    <label>Name<input name="name" value="${esc(n?.name || '')}" maxlength="80"></label>
    <label>Liegt unter<select name="parent">${nodeOptions(t, curParent, { allowRoot: true, skip: new Set(n ? Core.subtree(t, n.id) : []) })}</select></label>
    <div id="colorbox"><label>Farbe</label><div class="chips swatches">${SWATCHES.map(c => `<button type="button" class="sw" data-c="${c}" style="background:${c}" aria-label="Farbe ${c}"></button>`).join('')}</div></div>
    ${n ? '<label>Reihenfolge</label><div class="row" style="margin-top:4px"><button type="button" class="btn sm" data-mv="-1">Nach oben</button><button type="button" class="btn sm" data-mv="1">Nach unten</button></div>' : ''}
    <div class="err" role="alert"></div><div class="actions">${n ? '<button type="button" class="btn danger left" id="ndel">Löschen</button>' : ''}<button type="button" class="btn" data-x>Abbrechen</button><button class="btn primary">Speichern</button></div></form>`;
  const f = $('form', dlg), mark = () => { $('#colorbox', dlg).hidden = !!f.parent.value; $$('.sw', dlg).forEach(b => b.style.boxShadow = b.dataset.c === color ? '0 0 0 3px var(--primary)' : ''); };
  $$('.sw', dlg).forEach(b => b.onclick = () => { color = b.dataset.c; mark(); });
  f.parent.onchange = mark; mark();
  $('[data-x]', dlg).onclick = () => dlg.close();
  $$('[data-mv]', dlg).forEach(b => b.onclick = () => {
    const sib = Core.tree(db).kids(curParent), i = sib.findIndex(x => x.id === n.id), j = i + +b.dataset.mv;
    if (j < 0 || j >= sib.length) return toast(j < 0 ? 'Steht schon ganz oben.' : 'Steht schon ganz unten.');
    [sib[i], sib[j]] = [sib[j], sib[i]];
    sib.forEach((x, k) => { if (x.order !== k) Core.put(db, 'nodes', { ...x, order: k }); });
    touch(); render(); toast(`„${n.name}" steht jetzt an Stelle ${j + 1}.`);
  });
  const del = $('#ndel', dlg); if (del) del.onclick = () => openDeleteNode(n);
  f.onsubmit = ev => {
    ev.preventDefault();
    const name = f.name.value.trim(), parent = f.parent.value || null;
    if (!name) { $('.err', dlg).textContent = 'Bitte einen Namen eingeben.'; return f.name.focus(); }
    const cur = n ? byId('nodes', n.id) : { id: uid() }, sib = Core.tree(db).kids(parent);
    const order = n && parent === curParent ? cur.order : Math.max(-1, ...sib.map(x => x.order || 0)) + 1;
    upsert('nodes', { ...cur, name, parentId: parent, order, color: parent ? undefined : color, deleted: false });
    if (parent) expanded.add(parent);
    dlg.close(); render();
  };
  dlg.showModal(); f.name.focus();
}
function openDeleteNode(n) {
  const t = Core.tree(db), subs = Core.subtree(t, n.id), cnt = Core.countIn(db, n.id);
  dlg.innerHTML = `<form><h2>„${esc(n.name)}" löschen</h2>
    <p>${subs.length > 1 ? `Die ${subs.length - 1} Unterteilungen darin werden mitgelöscht.` : 'Das Projekt wird gelöscht.'}${cnt ? ` Es enthält ${cnt} ${cnt === 1 ? 'Eintrag' : 'Einträge'}. Wohin sollen diese Kosten?` : ''}</p>
    ${cnt ? `<label>Kosten verschieben nach<select name="target">${nodeOptions(t, null, { skip: new Set(subs), blank: 'Bitte wählen …' })}</select></label>` : ''}
    <div class="err" role="alert"></div><div class="actions"><button type="button" class="btn" data-x>Abbrechen</button><button class="btn danger">Löschen</button></div></form>`;
  const f = $('form', dlg);
  $('[data-x]', dlg).onclick = () => dlg.close();
  f.onsubmit = ev => {
    ev.preventDefault();
    if (cnt && !f.target.value) { $('.err', dlg).textContent = 'Bitte ein Ziel für die Kosten wählen.'; return; }
    nodeId = t.parentOf(n.id); Core.deleteNode(db, n.id, cnt ? f.target.value : null);
    touch(); dlg.close(); render(); toast(`„${n.name}" gelöscht.`);
  };
}

// ───────────────────────── Kosten eintragen und zuordnen ─────────────────────────
async function deleteEntry(e) {
  const hb = e.origin === 'hb';
  if (!await confirmDlg(hb ? 'Eintrag aus der Haus-App löschen? Im Haushaltsbuch bleibt die Buchung stehen. Unter Einstellungen kannst du sie zurückholen.' : 'Diesen Eintrag löschen?')) return false;
  if (hb) upsert('assign', { id: e.id, dismissed: true, parts: [] }); else upsert('entries', { ...byId('entries', e.id), deleted: true });
  render(); toast('Eintrag gelöscht.'); return true;
}
function openEntry(e, presetNode = '') {
  const t = Core.tree(db), hb = e?.origin === 'hb';
  let type = e?.type || 'expense', parts = ((e && byId(hb ? 'assign' : 'entries', e.id)?.parts) || []).map(p => ({ nodeId: t.byId.has(p.nodeId) ? p.nodeId : '', txt: fmtAmt(p.amount) }));
  if (!parts.length) parts = [{ nodeId: presetNode, txt: '' }];
  dlg.innerHTML = `<form autocomplete="off"><h2>${hb ? 'Buchung zuordnen' : e ? 'Kosten bearbeiten' : 'Kosten eintragen'}</h2>
    ${hb ? `<div class="srcbox"><b class="bignum">${signed(Core.sign(e) * e.amount)}</b><div>${esc(e.note || e.cat || 'Ohne Notiz')}</div><div class="small muted">${fmtDate(e.date)}${e.cat ? ' · ' + esc(e.cat) : ''} · Betrag, Datum und Notiz änderst du im Haushaltsbuch.</div>${e.gone ? '<div class="small txt-y">Diese Buchung wurde im Haushaltsbuch gelöscht.</div>' : ''}</div>`
      : `<div class="seg exp-inc" style="margin-top:8px"><button type="button" data-t="expense">Ausgabe</button><button type="button" data-t="income">Gutschrift</button></div>
    <label>Betrag (€)<input name="amount" inputmode="decimal" placeholder="0,00" value="${e ? fmtAmt(e.amount) : ''}"></label>
    <label>Datum<input type="date" name="date" value="${esc(e?.date || today())}"></label>
    <label>Notiz<input name="note" value="${esc(e?.note || '')}" placeholder="z. B. Rechnung Elektriker"></label>`}
    <div id="parts"></div><div class="row spread wrap" style="margin-top:10px"><button type="button" class="btn sm" id="split">Auf mehrere Projekte aufteilen</button><span class="small" id="rest" role="status"></span></div>
    <div class="err" role="alert"></div><div class="actions">${e ? '<button type="button" class="btn danger left" id="edel">Löschen</button>' : ''}<button type="button" class="btn" data-x>Abbrechen</button><button class="btn primary">Speichern</button></div></form>`;
  const f = $('form', dlg), total = () => hb ? e.amount : parseAmount(f.amount.value), sumParts = () => parts.reduce((s, p) => s + (parseAmount(p.txt) || 0), 0);
  const showRest = () => {
    const r = (total() || 0) - sumParts(), el = $('#rest', dlg);
    el.textContent = parts.length < 2 ? '' : r === 0 ? 'Vollständig verteilt' : r > 0 ? `Noch ${money(r)} zu verteilen` : `${money(-r)} zu viel verteilt`;
    el.className = 'small ' + (r === 0 ? 'good' : 'bad');
  };
  const draw = () => {
    const many = parts.length > 1;
    $('#parts', dlg).innerHTML = parts.map((p, i) => `<div class="part ${many ? 'many' : ''}"><label>${many ? `Projekt ${i + 1}` : 'Projekt'}<select data-i="${i}">${nodeOptions(t, p.nodeId, { blank: 'Bitte wählen …' })}</select></label>
      ${many ? `<label>Anteil (€)<input data-a="${i}" inputmode="decimal" value="${esc(p.txt)}" placeholder="0,00"></label><button type="button" class="icon-btn" data-rm="${i}" aria-label="Projekt ${i + 1} entfernen">×</button>` : ''}</div>`).join('');
    $$('[data-i]', dlg).forEach(s => s.onchange = () => { parts[s.dataset.i].nodeId = s.value; });
    $$('[data-a]', dlg).forEach(x => x.oninput = () => { parts[x.dataset.a].txt = x.value; showRest(); });
    $$('[data-rm]', dlg).forEach(b => b.onclick = () => { parts.splice(+b.dataset.rm, 1); draw(); });
    $('#split', dlg).textContent = many ? 'Weiteres Projekt' : 'Auf mehrere Projekte aufteilen';
    showRest();
  };
  $('#split', dlg).onclick = () => {
    if (parts.length === 1) parts[0].txt = '';
    const r = (total() || 0) - sumParts();
    parts.push({ nodeId: '', txt: parts.length > 1 && r > 0 ? fmtAmt(r) : '' }); draw();
    $$(parts.length === 2 ? '[data-a]' : '[data-i]', dlg)[parts.length === 2 ? 0 : parts.length - 1].focus();
  };
  if (!hb) {
    const mark = () => $$('[data-t]', dlg).forEach(b => b.classList.toggle('on', b.dataset.t === type));
    $$('[data-t]', dlg).forEach(b => b.onclick = () => { type = b.dataset.t; mark(); }); mark();
    f.amount.oninput = showRest;
  }
  f.oninput = () => { $('.err', dlg).textContent = ''; };
  draw();
  $('[data-x]', dlg).onclick = () => dlg.close();
  const del = $('#edel', dlg); if (del) del.onclick = async () => { if (await deleteEntry(e)) dlg.close(); };
  f.onsubmit = ev => {
    ev.preventDefault();
    const err = m => { $('.err', dlg).textContent = m; }, amount = total();
    if (!(amount > 0)) return err('Bitte einen Betrag größer als 0 eingeben.');
    if (!hb && !f.date.value) return err('Bitte ein Datum wählen.');
    if (parts.some(p => !p.nodeId)) return err('Bitte ein Projekt wählen.');
    const out = parts.map(p => ({ nodeId: p.nodeId, amount: parts.length === 1 ? amount : parseAmount(p.txt) }));
    if (out.some(p => !(p.amount > 0))) return err('Jeder Anteil muss größer als 0 sein.');
    if (new Set(out.map(p => p.nodeId)).size < out.length) return err('Ein Projekt ist doppelt gewählt.');
    if (out.reduce((s, p) => s + p.amount, 0) !== amount) return err('Die Anteile ergeben zusammen nicht den Gesamtbetrag.');
    if (hb) upsert('assign', { id: e.id, dismissed: false, parts: out });
    else upsert('entries', { id: e?.id || uid(), type, amount, date: f.date.value, note: f.note.value.trim(), parts: out, deleted: false });
    dlg.close(); render(); toast(hb ? 'Zugeordnet.' : 'Gespeichert.');
  };
  dlg.showModal(); (hb ? $('[data-i]', dlg) : f.amount).focus();
}

// ───────────────────────── Kostenliste ─────────────────────────
function renderCosts(el) {
  const t = Core.tree(db);
  el.innerHTML = `<div class="card"><div class="filters costf"><input class="full" id="fq" type="search" aria-label="Suchen" placeholder="Suchen: Notiz, Projekt, Betrag …" value="${esc(F.q)}">
    <select id="fr" class="full" aria-label="Bereich"><option value="">Alle Bereiche</option>${t.kids(null).map(r => `<option value="${esc(r.id)}" ${F.root === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
    <input id="ff" type="date" value="${F.from}" aria-label="Von"><input id="ft" type="date" value="${F.to}" aria-label="Bis"></div><div class="small muted" id="csum" style="margin-top:10px"></div></div><div class="card" id="clist"></div>`;
  const bind = (id, k, ev) => { $(id, el)[ev] = x => { F[k] = x.target.value; F.limit = 100; updateCosts(); }; };
  bind('#fq', 'q', 'oninput'); bind('#fr', 'root', 'onchange'); bind('#ff', 'from', 'onchange'); bind('#ft', 'to', 'onchange');
  updateCosts();
}
function updateCosts() {
  const t = Core.tree(db), q = F.q.toLowerCase(), inRoot = p => t.byId.has(p.nodeId) && rootOf(t, p.nodeId).id === F.root;
  const list = Core.entries(db, t).filter(e => (!F.root || e.parts.some(inRoot)) && (!F.from || e.date >= F.from) && (!F.to || e.date <= F.to)
    && (!q || [e.note, e.cat, fmtAmt(e.amount), ...e.parts.map(p => pathText(t, p.nodeId))].join(' ').toLowerCase().includes(q)));
  const share = e => F.root ? e.parts.filter(inRoot).reduce((s, p) => s + p.amount, 0) : e.amount;
  $('#csum').textContent = `${list.length} ${list.length === 1 ? 'Eintrag' : 'Einträge'} · zugeordnet ${signed(list.filter(Core.counts).reduce((s, e) => s + Core.sign(e) * share(e), 0))}`;
  const box = $('#clist');
  box.innerHTML = list.length ? `<ul class="list">${list.slice(0, F.limit).map(e => entryRow(e, t, share(e))).join('')}</ul>${list.length > F.limit ? '<div style="text-align:center;margin-top:10px"><button class="btn" id="more">Mehr anzeigen</button></div>' : ''}` : '<div class="empty">Keine Kosten gefunden.</div>';
  bindRows(box); const m = $('#more', box); if (m) m.onclick = () => { F.limit += 200; updateCosts(); };
}

// ───────────────────────── Einstellungen ─────────────────────────
let hbError = '';
function renderSettings(el) {
  const cid = localStorage.getItem(LS.cid) || '', connected = localStorage.getItem(LS.connected) === '1', last = localStorage.getItem(LS.lastSync), read = localStorage.getItem(LS.hbRead);
  const sel = new Set(selTags()), tags = hbTags().filter(x => !x.deleted || sel.has(x.id)), dis = Core.dismissed(db);
  el.innerHTML = `<div class="card"><h2>Abgleich mit Google Drive</h2>
    <div class="small muted">Nimm dieselbe Client-ID wie im Haushaltsbuch. Du findest sie dort unter Einstellungen. Nur mit ihr darf diese App die Haushaltsbuch-Datei lesen. Deine Hauskosten liegen in der eigenen Datei „${FILE_NAME}" im Ordner „${FOLDER_NAME}".</div>
    <label>Client-ID<input id="cid" placeholder="123456-abc.apps.googleusercontent.com" value="${esc(cid)}"></label>
    <div class="actions" style="justify-content:flex-start"><button class="btn primary" id="connect">${connected ? 'Jetzt abgleichen' : 'Mit Google verbinden'}</button>${connected ? '<button class="btn danger" id="disconnect">Trennen</button>' : ''}</div>
    <div class="small muted" style="margin-top:8px">${last ? 'Letzter Abgleich: ' + new Date(+last).toLocaleString('de-DE') : 'Noch nicht abgeglichen.'}</div><div class="small err">${esc(lastError)}</div></div>
    <div class="card"><h2>Übernahme aus dem Haushaltsbuch</h2>
    <div class="small muted">Buchungen mit mindestens einem dieser Tags erscheinen auf der Startseite. Wählst du einen Tag ab, bleiben bereits übernommene Einträge erhalten.</div>
    <div class="chips" id="tags">${tags.map(x => `<button type="button" class="tagchip ${sel.has(x.id) ? 'on' : ''}" aria-pressed="${sel.has(x.id)}" data-id="${esc(x.id)}">#${esc(x.name)}${x.deleted ? ' (gelöscht)' : ''}</button>`).join('') || `<span class="small muted">${read ? 'Im Haushaltsbuch gibt es noch keine Tags. Lege dort beim Buchen einen an, zum Beispiel #Haus.' : 'Die Tags erscheinen hier nach dem ersten Abgleich.'}</span>`}</div>
    <div class="small muted" style="margin-top:8px">${read ? 'Zuletzt gelesen: ' + new Date(+read).toLocaleString('de-DE') : ''}</div><div class="small err">${esc(hbError)}</div>
    ${dis.length ? `<h3>Gelöschte Buchungen</h3><ul class="list">${dis.map(x => `<li class="item" style="cursor:default"><div class="grow"><div class="t">${esc(x.note || x.cat || 'Ohne Notiz')}</div><div class="s">${fmtDate(x.date)} · ${money(x.amount)}</div></div><button class="btn sm" data-back="${esc(x.id)}">Zurückholen</button></li>`).join('')}</ul>` : ''}</div>
    ${lookCardHtml(getLook().theme)}
    <div class="card"><h2>Export und Sicherung</h2><div class="small muted">Die CSV-Datei öffnest du in Excel. Die Sicherung enthält alles. Beim Laden wird sie mit den vorhandenen Daten zusammengeführt.</div>
    <div class="actions" style="justify-content:flex-start"><button class="btn" id="csv">Für Excel exportieren</button><button class="btn" id="jsonout">Sicherung speichern</button><label class="btn filebtn">Sicherung laden<input type="file" id="jsonin" accept=".json,application/json" hidden></label></div></div>`;
  $('#connect', el).onclick = () => {
    const v = $('#cid', el).value.trim();
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(v)) return toast('Die Client-ID endet auf .apps.googleusercontent.com.');
    if (v !== cid) token = null;
    localStorage.setItem(LS.cid, v); hbLast = 0; sync(true);
  };
  const dc = $('#disconnect', el); if (dc) dc.onclick = () => { localStorage.removeItem(LS.connected); token = null; setStatus(); render(); toast('Getrennt. Deine Daten bleiben auf diesem Gerät.'); };
  $$('#tags [data-id]', el).forEach(b => b.onclick = () => {
    sel.has(b.dataset.id) ? sel.delete(b.dataset.id) : sel.add(b.dataset.id);
    hbLast = 0; upsert('prefs', { id: 'tags', ids: [...sel] }); render();
  });
  $$('[data-back]', el).forEach(b => b.onclick = () => { upsert('assign', { id: b.dataset.back, dismissed: false, parts: [] }); render(); toast('Die Buchung liegt wieder auf der Startseite.'); });
  $('#theme', el).onchange = e => { saveLook({ theme: e.target.value }); applyTheme(); };
  bindLook(el);
  $('#csv', el).onclick = () => download(`Hauskosten-${today()}.csv`, '\ufeff' + Core.csv(db), 'text/csv;charset=utf-8');
  $('#jsonout', el).onclick = () => download(`Hauskosten-Sicherung-${today()}.json`, payload(), 'application/json');
  $('#jsonin', el).onchange = async e => {
    let p; try { p = JSON.parse(await e.target.files[0].text()); } catch { return toast('Das ist keine gültige Sicherung.'); }
    if (p?.app !== 'hauskosten') return toast('Das ist keine Sicherung der Haus-App.');
    for (const c of COLLS) p[c] = Array.isArray(p[c]) ? p[c] : [];
    db = Core.mergeDb(db, p).db; touch(); applyTheme(); render(); toast('Sicherung geladen.');
  };
}

// ───────────────────────── Rendern und Navigation ─────────────────────────
const VIEWS = { home: renderHome, projects: renderProjects, costs: renderCosts, settings: renderSettings };
const TITLES = { home: 'Übersicht', costs: 'Kosten', settings: 'Einstellungen' };
function render() {
  const el = $('#main'); VIEWS[view](el);
  if (TITLES[view]) el.insertAdjacentHTML('afterbegin', titleBar(TITLES[view]));
  $$('#nav button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  const n = Core.entries(db).filter(isOpen).length, badge = $('#inBadge'); badge.hidden = !n; badge.textContent = n;
}
function go(v) { view = v; nodeId = null; render(); window.scrollTo(0, 0); }
$$('#nav button').forEach(b => b.onclick = () => go(b.dataset.view));
$('#fab').onclick = () => openEntry(null, view === 'projects' && nodeId ? nodeId : '');
function applyTheme() {
  const t = getLook().theme;
  if (t === 'system') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t);
  applyLook();
}
$('#themeBtn').onclick = () => { saveLook({ theme: isDark() ? 'light' : 'dark' }); applyTheme(); if (view === 'settings') render(); };

// ───────────────────────── Google Drive Sync ─────────────────────────
let token = null, tokenExp = 0, tokenClient = null, syncing = false, pendingSync = false, syncTimer = null, status = 'off', lastError = '';
const gisReady = () => !!(window.google && google.accounts && google.accounts.oauth2);

function getToken() {
  return new Promise((resolve, reject) => {
    if (token && Date.now() < tokenExp - 60000) return resolve(token);
    if (!gisReady()) return reject(Object.assign(new Error('Google-Anmeldung nicht erreichbar (offline?).'), { soft: true }));
    const cid = localStorage.getItem(LS.cid);
    if (!cid) return reject(new Error('Keine Client-ID hinterlegt.'));
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: cid, scope: 'https://www.googleapis.com/auth/drive.file',
      callback: r => {
        if (r.error) return reject(Object.assign(new Error(r.error_description || r.error), { needLogin: true }));
        token = r.access_token; tokenExp = Date.now() + (r.expires_in || 3600) * 1000;
        localStorage.setItem(LS.connected, '1'); resolve(token);
      },
      error_callback: er => reject(Object.assign(new Error(er.type === 'popup_closed' ? 'Anmeldung abgebrochen.' : 'Anmeldefenster konnte nicht geöffnet werden.'), { needLogin: true }))
    });
    tokenClient.requestAccessToken({ prompt: '' });
  });
}
async function gfetch(url, opts = {}) {
  const t = await getToken();
  const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + t } });
  if (r.status === 401) { token = null; }
  if (!r.ok) { const txt = await r.text().catch(() => ''); throw Object.assign(new Error(`Drive-Fehler ${r.status}: ${txt.slice(0, 160)}`), { status: r.status }); }
  return r;
}
async function findFile() {
  const q = encodeURIComponent(`name='${FILE_NAME}' and trashed=false`);
  const r = await gfetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,modifiedTime)&orderBy=modifiedTime%20desc&spaces=drive`);
  return (await r.json()).files?.[0]?.id || null;
}
const payload = () => JSON.stringify({ app: 'hauskosten', version: 1, savedAt: new Date().toISOString(), ...db });
async function getFolder() {
  const q = encodeURIComponent(`name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const found = (await (await gfetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`)).json()).files?.[0];
  if (found) return found.id;
  const r = await gfetch('https://www.googleapis.com/drive/v3/files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }) });
  return (await r.json()).id;
}
async function createFile() {
  const b = 'haus' + uid();
  let parents; try { parents = [await getFolder()]; } catch (e) { parents = undefined; } // Ordner ist nur Ordnung, kein Muss
  const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: FILE_NAME, mimeType: 'application/json', parents })}\r\n--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${payload()}\r\n--${b}--`;
  const r = await gfetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body });
  return (await r.json()).id;
}
async function uploadFile(id) {
  await gfetch(`https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: payload() });
}
async function downloadFile(id) {
  const r = await gfetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`);
  const d = await r.json(); for (const c of COLLS) d[c] = Array.isArray(d[c]) ? d[c] : []; return d;
}

// Liest die Haushaltsbuch-Datei (nur lesend) und übernimmt getaggte Buchungen.
let hbLast = 0;
async function readHb() {
  if (now() - hbLast < 30000) return false;
  const find = async () => (await (await gfetch(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(`name='${HB_FILE}' and trashed=false`)}&fields=files(id)&orderBy=modifiedTime%20desc&spaces=drive`)).json()).files?.[0]?.id;
  // Die ID aus dem Haushaltsbuch auf diesem Gerät gilt zuerst, sonst Suche nach Name, sonst die gemerkte ID (Datei umbenannt).
  const ids = [() => localStorage.getItem('fin.fileId'), find, () => byId('prefs', 'hbfile')?.fileId];
  let src = null, fid = null;
  for (const get of ids) {
    fid = await get(); if (!fid) continue;
    try { src = await (await gfetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fid)}?alt=media`)).json(); break; }
    catch (e) { if (e.status !== 404) throw e; }
  }
  if (!src || !Array.isArray(src.transactions)) throw new Error('Die Haushaltsbuch-Datei wurde nicht gefunden. Prüfe, ob beide Apps dieselbe Client-ID nutzen und das Haushaltsbuch schon abgeglichen hat.');
  let changed = Core.importHb(db, src, selTags());
  if (byId('prefs', 'hbfile')?.fileId !== fid) { Core.put(db, 'prefs', { id: 'hbfile', fileId: fid }); changed = true; }
  localStorage.setItem(LS.hbTags, JSON.stringify((src.tags || []).map(({ id, name, deleted }) => ({ id, name, deleted: !!deleted }))));
  localStorage.setItem(LS.hbRead, String(now())); hbLast = now();
  if (changed) saveLocal();
  return changed;
}

async function sync(interactive = false) {
  if (!localStorage.getItem(LS.cid)) { if (interactive) toast('Bitte zuerst die Client-ID eintragen.'); return setStatus(); }
  if (!interactive && localStorage.getItem(LS.connected) !== '1') return setStatus();
  if (!navigator.onLine) return setStatus('offline');
  if (syncing) { pendingSync = true; return; }
  syncing = true; lastError = ''; setStatus('syncing');
  if (interactive) hbLast = 0;
  try {
    await getToken();
    let fid = localStorage.getItem(LS.fileId) || await findFile(), remote = null;
    if (fid) {
      try { remote = await downloadFile(fid); }
      catch (e) { if (e.status === 404) { localStorage.removeItem(LS.fileId); fid = await findFile(); remote = fid ? await downloadFile(fid) : null; } else throw e; }
    }
    const myRev = rev; let upload = !localStorage.getItem(LS.lastSync), changed = false;
    if (remote) { const m = Core.mergeDb(db, remote); db = m.db; saveLocal(); changed = m.localChanged; upload = upload || m.remoteChanged; }
    // Ein Problem mit der Haushaltsbuch-Datei darf den eigenen Abgleich nicht aufhalten.
    try { hbError = ''; if (await readHb()) changed = upload = true; }
    catch (e) { if (e.needLogin || e.status === 401 || e instanceof TypeError) throw e; hbError = e.message; }
    if (changed) { applyTheme(); if (view !== 'settings') render(); }
    if (!remote) fid = await createFile(); else if (upload) await uploadFile(fid);
    localStorage.setItem(LS.fileId, fid);
    if (rev === myRev) localStorage.removeItem(LS.dirty);
    localStorage.setItem(LS.lastSync, String(now())); lastBeat = now();
    syncing = false; setStatus('ok');
  } catch (e) {
    syncing = false;
    if (e.needLogin || e.status === 401) setStatus('need', e.message);
    else if (e.soft || !navigator.onLine || e instanceof TypeError) setStatus('offline', e.soft ? e.message : undefined);
    else setStatus('err', e.message);
  }
  if (view === 'settings') { const a = document.activeElement; if (a?.id !== 'cid') render(); } else if (view === 'home') render();
  if (pendingSync) { pendingSync = false; syncSoon(); }
}
let lastBeat = 0;
function syncSoon(ms = 1500) { clearTimeout(syncTimer); syncTimer = setTimeout(() => sync(false), ms); }
function setStatus(s, msg) {
  if (s) status = s;
  if (msg !== undefined) lastError = msg;
  const connected = localStorage.getItem(LS.connected) === '1', hasCid = !!localStorage.getItem(LS.cid), dirty = !!localStorage.getItem(LS.dirty);
  let txt, cls = '';
  if (!hasCid) { txt = 'Nur auf diesem Gerät'; }
  else if (!connected && status !== 'syncing') { txt = 'Nicht verbunden'; cls = 'warn'; }
  else if (status === 'syncing') txt = 'Gleiche ab …';
  else if (status === 'idle') { txt = dirty ? 'Änderungen warten' : 'Mit Drive verbunden'; if (dirty) cls = 'warn'; }
  else if (status === 'need') { txt = 'Bitte anmelden'; cls = 'warn'; }
  else if (status === 'err') { txt = 'Abgleich fehlgeschlagen'; cls = 'err'; }
  else if (status === 'offline') { txt = dirty ? 'Offline, Änderungen warten' : 'Offline'; cls = 'warn'; }
  else if (dirty) { txt = 'Wird gesendet …'; cls = 'warn'; }
  else { txt = 'Alles abgeglichen'; cls = 'ok'; }
  const chip = $('#syncChip'); chip.innerHTML = `<span class="sd"></span>${esc(txt)}`; chip.className = 'chip ' + cls; chip.title = lastError || '';
}
$('#syncChip').onclick = () => {
  if (!localStorage.getItem(LS.cid)) return go('settings');
  if (status === 'err' && lastError) toast(lastError);
  sync(true);
};
window.gisLoaded = () => sync(false);
window.addEventListener('online', () => sync(false));
window.addEventListener('offline', () => setStatus('offline'));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { if (now() - lastBeat > 30000) sync(false); render(); } });

// ───────────────────────── Glaseffekt und Hintergrund ─────────────────────────
const BG_PRESETS = {
  plain: ['Einfarbig', null, null],
  neutral: ['Neutral',
    'radial-gradient(800px 520px at 85% -5%, rgba(255,255,255,.95), transparent 65%), radial-gradient(700px 500px at 0% 70%, rgba(255,255,255,.55), transparent 70%), linear-gradient(160deg,#eceef3,#dce0e8)',
    'radial-gradient(800px 520px at 85% -5%, rgba(140,150,170,.26), transparent 65%), radial-gradient(700px 500px at 0% 70%, rgba(110,120,140,.16), transparent 70%), linear-gradient(160deg,#0c0d10,#181a1f)'],
  nebel: ['Nebel', 'linear-gradient(160deg,#e3ecf7,#c9d8ec 55%,#dbe2ee)', 'linear-gradient(160deg,#0b1424,#16263d 55%,#0f1a2c)'],
  salbei: ['Salbei', 'linear-gradient(160deg,#e4ede6,#cbdccf 55%,#e0e8de)', 'linear-gradient(160deg,#0b1812,#17291f 55%,#0e1b14)'],
  sand: ['Sand', 'linear-gradient(160deg,#f1e9de,#e3d7c7 55%,#eee5d8)', 'linear-gradient(160deg,#1a1511,#2a221b 55%,#1c1712)'],
  graphit: ['Graphit', 'linear-gradient(160deg,#dcdee3,#c4c7ce 55%,#d6d8dd)', 'linear-gradient(160deg,#040405,#17181b 55%,#0a0a0c)'],
  aurora: ['Aurora', 'radial-gradient(500px 420px at 85% 8%, rgba(90,200,250,.55), transparent 70%), radial-gradient(520px 460px at 5% 60%, rgba(255,149,0,.3), transparent 70%), linear-gradient(155deg,#cfe0ff,#e3d6ff 55%,#ffd8e6)',
    'radial-gradient(500px 420px at 85% 8%, rgba(60,140,230,.5), transparent 70%), radial-gradient(520px 460px at 5% 60%, rgba(190,90,60,.3), transparent 70%), linear-gradient(155deg,#0b2a66,#3d1f80 55%,#7a2459)']
};
const LOOK_DEFAULT = { glass: true, a: 40, blur: 24, bg: 'neutral', color: '#7f9cc7' };
function getLook() {
  let legacy = {}; try { legacy = JSON.parse(localStorage.getItem(LS.look) || '{}'); } catch { /* ignorieren */ }
  const { id, updatedAt, deleted, ...rest } = act('prefs').find(x => x.id === 'look') || {};
  return { ...LOOK_DEFAULT, theme: localStorage.getItem(LS.theme) || 'system', image: localStorage.getItem(LS.bgimg) || '', ...legacy, ...rest };
}
// Das Aussehen liegt als Eintrag "prefs/look" in den Daten und wird deshalb mit Google Drive auf alle Geräte abgeglichen.
function saveLook(patch) { upsert('prefs', { ...getLook(), ...patch, id: 'look', deleted: false }); }
const isDark = () => { const t = getLook().theme; return t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches); };
function bgFill(L, dark) {
  if (L.bg === 'color') return dark
    ? `linear-gradient(160deg, color-mix(in srgb, ${L.color} 30%, #000), color-mix(in srgb, ${L.color} 14%, #000))`
    : `linear-gradient(160deg, color-mix(in srgb, ${L.color} 28%, #fff), color-mix(in srgb, ${L.color} 52%, #fff))`;
  if (L.bg === 'image') {
    const img = L.image;
    if (img) return `linear-gradient(${dark ? 'rgba(0,0,0,.4),rgba(0,0,0,.4)' : 'rgba(255,255,255,.2),rgba(255,255,255,.2)'}), url("${img}")`;
    return null;
  }
  const p = BG_PRESETS[L.bg]; return p ? (dark ? p[2] : p[1]) : null;
}
function applyLook(preview) {
  const L = preview || getLook(), r = document.documentElement, fill = bgFill(L, isDark());
  r.dataset.glass = L.glass ? 'on' : 'off';
  r.style.setProperty('--ga', (0.95 - L.a * 0.0065).toFixed(3));
  r.style.setProperty('--blur', L.blur + 'px');
  if (fill) { r.style.setProperty('--bgfill', fill); r.dataset.bg = 'on'; } else { r.style.removeProperty('--bgfill'); r.dataset.bg = 'off'; }
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyLook());
function lookCardHtml(theme) {
  const L = getLook(), dark = isDark();
  const opts = Object.entries(BG_PRESETS).map(([k, p]) => {
    const st = p[1] ? `background:${dark ? p[2] : p[1]}` : 'background:var(--bg)';
    return `<button type="button" class="bgopt ${L.bg === k ? 'on' : ''}" data-bg="${k}"><i style="${st}"></i>${p[0]}</button>`;
  }).join('');
  const hasImg = !!L.image;
  return `<div class="card"><h2>Darstellung</h2>
    <label>Design<select id="theme">${[['system', 'Wie Gerät'], ['light', 'Hell'], ['dark', 'Dunkel']].map(([k, v]) => `<option value="${k}" ${theme === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <label>Glaseffekt</label>
    <div class="seg" id="glassseg"><button type="button" data-g="1" class="${L.glass ? 'on' : ''}">An</button><button type="button" data-g="0" class="${L.glass ? '' : 'on'}">Aus</button></div>
    <div id="glassopts" ${L.glass ? '' : 'hidden'}>
      <label>Durchsichtigkeit<div class="rng"><input type="range" id="lk-a" min="0" max="80" value="${L.a}"><output id="lk-ao">${L.a} %</output></div></label>
      <label>Unschärfe<div class="rng"><input type="range" id="lk-b" min="0" max="40" value="${L.blur}"><output id="lk-bo">${L.blur} px</output></div></label>
    </div>
    <label>Hintergrund</label>
    <div class="bgopts">${opts}
      <button type="button" class="bgopt ${L.bg === 'color' ? 'on' : ''}" data-bg="color"><i style="background:linear-gradient(160deg,${esc(L.color)},color-mix(in srgb, ${esc(L.color)} 40%, ${dark ? '#000' : '#fff'}))"></i>Eigene Farbe</button>
      <button type="button" class="bgopt ${L.bg === 'image' ? 'on' : ''}" data-bg="image"><i style="${hasImg ? `background-image:url('${L.image}')` : 'background:var(--soft)'}"></i>Eigenes Bild</button>
    </div>
    <div id="bgextra" style="margin-top:10px">
      ${L.bg === 'color' ? `<label style="margin:0">Farbe wählen<input type="color" id="lk-c" value="${esc(L.color)}"></label>` : ''}
      ${L.bg === 'image' ? `<div class="actions" style="justify-content:flex-start;margin-top:0"><label class="btn" style="margin:0;font-size:1rem">Bild auswählen<input type="file" id="lk-img" accept="image/*" hidden></label>${hasImg ? '<button type="button" class="btn danger" id="lk-imgdel">Bild entfernen</button>' : ''}</div>` : ''}
    </div>
    <div class="small muted" style="margin-top:10px">Diese Einstellungen gelten auf allen Geräten, die mit Google Drive verbunden sind. Bei „Aus" sind alle Flächen undurchsichtig.</div></div>`;
}
function bindLook(el) {
  const upd = patch => { saveLook(patch); applyLook(); };
  $$('#glassseg button', el).forEach(b => b.onclick = () => { upd({ glass: b.dataset.g === '1' }); render(); });
  // Beim Ziehen nur die Vorschau ändern, gespeichert (und abgeglichen) wird erst beim Loslassen.
  const a = $('#lk-a', el); if (a) { a.oninput = () => { $('#lk-ao', el).textContent = a.value + ' %'; applyLook({ ...getLook(), a: +a.value }); }; a.onchange = () => upd({ a: +a.value }); }
  const bl = $('#lk-b', el); if (bl) { bl.oninput = () => { $('#lk-bo', el).textContent = bl.value + ' px'; applyLook({ ...getLook(), blur: +bl.value }); }; bl.onchange = () => upd({ blur: +bl.value }); }
  $$('.bgopt', el).forEach(b => b.onclick = () => {
    upd({ bg: b.dataset.bg });
    if (b.dataset.bg === 'image' && !getLook().image) toast('Wähle unten ein Bild aus.');
    render();
  });
  const c = $('#lk-c', el); if (c) { c.oninput = () => applyLook({ ...getLook(), color: c.value }); c.onchange = () => upd({ color: c.value }); }
  const fi = $('#lk-img', el);
  if (fi) fi.onchange = () => {
    const file = fi.files[0]; if (!file) return;
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, 1200 / Math.max(img.width, img.height)), cv = document.createElement('canvas');
      cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height); URL.revokeObjectURL(url);
      try { upd({ bg: 'image', image: cv.toDataURL('image/jpeg', 0.72) }); render(); }
      catch { toast('Das Bild ist zu groß für den Gerätespeicher. Nimm ein kleineres.'); }
    };
    img.onerror = () => toast('Das Bild konnte nicht gelesen werden.');
    img.src = url;
  };
  const fd = $('#lk-imgdel', el); if (fd) fd.onclick = () => { localStorage.removeItem(LS.bgimg); upd({ bg: 'neutral', image: '' }); render(); };
}

// ───────────────────────── Start ─────────────────────────
applyTheme();
render();
setStatus(navigator.onLine ? 'idle' : 'offline');
if (gisReady()) sync(false); else if (!navigator.onLine) setStatus('offline');
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  // Kommt eine neue App-Version, einmal automatisch neu laden, damit alte Geräte sofort aufholen.
  const hadController = !!navigator.serviceWorker.controller; let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js').catch(() => { });
}
