// Home, Shopping, Locations, History, Tools
// ---------- Home
async function refreshHome() {
  const s = await api('/api/stats'), root = $('#tab-home');
  const max = Math.max(1, ...Object.values(s.categories).map(c => c.parts));
  const inbox = (await api('/api/meta')).inbox;
  const spent = Object.entries(s.spent).map(([c, v]) => `${v.toFixed(2)} ${c === '?' ? '' : c}`).join(' + ');
  root.innerHTML = `
    <div class="tiles">
      <a class="tile" href="#/inventory"><b>${s.parts}</b><span>part types</span></a>
      <a class="tile ok" href="#/build"><b>${s.ready}</b><span>projects ready to build</span></a>
      <a class="tile ${s.review ? 'warn' : ''}" href="#/inventory?review=1"><b>${s.review}</b><span>to verify</span></a>
      <a class="tile ${s.low.length ? 'bad' : ''}" href="#/inventory?low=1"><b>${s.low.length}</b><span>low on stock</span></a>
      <a class="tile" href="#/tools"><b>${spent || '–'}</b><span>recorded spending (${s.priced} priced)</span></a>
    </div>
    <div class="homegrid">
      <div class="card"><h3>Needs your attention</h3><ul class="reqs">
        ${s.review ? `<li><span class="bad-i">⚠</span><span>${s.review} parts have an uncertain identification <button class="linkbtn" id="hVerify">Verify now</button></span></li>` : '<li><span class="ok-i">✔</span><span>Everything is verified</span></li>'}
        ${s.low.map(i => `<li><span class="bad-i">📉</span><span>${esc(i.name)} <small>${i.quantity} left, minimum ${i.min}</small></span></li>`).join('')}
        ${s.no_location ? `<li><span class="opt-i">📍</span><span>${s.no_location} parts have no storage location <a href="#/locations">Locations</a></span></li>` : ''}
        ${s.open_checkouts ? `<li><span class="opt-i">↗</span><span>${s.open_checkouts} parts are checked out <a href="#/history">History</a></span></li>` : ''}
        ${inbox ? `<li><span class="opt-i">📥</span><span>${inbox} photos waiting in the inbox – ask Claude to “process the inbox” <a href="#/tools">Inbox</a></span></li>` : ''}
      </ul></div>
      <div class="card"><h3>In progress</h3>
        ${s.in_progress.length ? `<ul class="reqs">${s.in_progress.map(n => `<li><span>🔧</span><span>${esc(n)}</span></li>`).join('')}</ul>` : '<div class="muted">No project is marked “In progress”. Mark one to reserve its parts.</div>'}
        <a href="#/build">What can I build →</a></div>
      <div class="card"><h3>Recently added</h3><div class="recent">${s.recent.map(i => `<div class="rc" data-id="${i.id}" title="${esc(i.name)}">${i.photo ? `<img src="/photos/${esc(i.photo)}" alt="">` : `<div class="ph">${icon(i.category)}</div>`}<small>${esc(i.name)}</small></div>`).join('')}</div></div>
      <div class="card"><h3>By category</h3>${Object.entries(s.categories).map(([c, v]) => `<div class="catbar"><span>${esc(c)}</span><div class="bar"><i style="width:${100 * v.parts / max}%"></i></div><small>${v.parts}</small></div>`).join('')}</div>
    </div>`;
  const v = $('#hVerify'); if (v) v.onclick = () => { location.hash = '#/inventory'; setTimeout(startVerify, 200); };
  $$('.rc', root).forEach(el => el.onclick = async () => { const it = (await api('/api/search?q=')).items.find(i => i.id === el.dataset.id); if (it) openItem(it); });
}

// ---------- Shopping list
const shopSel = () => new Set(JSON.parse(localStorage.shopSel || '[]'));
const shopDone = () => new Set(JSON.parse(localStorage.shopDone || '[]'));
async function loadShopping() {
  const root = $('#tab-shopping');
  const projects = (await api('/api/analysis')).filter(p => p.status !== 'done');
  const sel = shopSel();
  let list = [];
  if (sel.size) list = await api('/api/shopping?projects=' + [...sel].join(','));
  const missing = list.filter(e => e.missing > 0), have = list.filter(e => e.missing === 0), done = shopDone();
  const key = e => (e.items.join(',') || e.query).toLowerCase();
  root.innerHTML = `
    <p class="hint">Tick the projects you want to build. The list merges what is missing across all of them, taking your stock and reserved parts into account.</p>
    <div class="chips" id="shopProjects">${projects.map(p => `<span class="chip ${sel.has(p.id) ? 'on' : ''}" data-p="${p.id}">${esc(p.name)} ${p.can_build ? '✅' : ''}</span>`).join('')}</div>
    ${!sel.size ? '<div class="empty">Pick one or more projects above.</div>' : `
    <div class="toolbar"><h3 style="margin:0;flex:1">To buy (${missing.length})</h3><button id="shCopy">📋 Copy list</button><button id="shPrint">🖨 Print</button></div>
    ${missing.length ? `<table class="tbl"><thead><tr><th></th><th>Part</th><th>Need</th><th>Have</th><th>Buy</th><th>For</th><th>Search</th></tr></thead><tbody>
      ${missing.map(e => `<tr class="${done.has(key(e)) ? 'struck' : ''}"><td><input type="checkbox" data-k="${esc(key(e))}" ${done.has(key(e)) ? 'checked' : ''}></td>
        <td><b>${esc(e.label || e.query)}</b>${e.optional ? ' <small class="muted">optional</small>' : ''}${e.notes.length ? `<div class="muted">${esc(e.notes.join('; '))}</div>` : ''}</td>
        <td>${e.need}</td><td>${e.have}</td><td><b>${e.missing}</b></td><td class="muted">${esc(e.projects.join(', '))}</td>
        <td class="links">${Object.entries(searchLinks(e.label || e.query)).map(([k, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${k}</a>`).join(' · ')}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">🎉 You have everything for the selected projects.</div>'}
    ${have.length ? `<details><summary>Already covered (${have.length})</summary><ul class="reqs">${have.map(e => `<li><span class="ok-i">✔</span><span>${esc(e.label || e.query)} <small>${e.need} needed, ${e.have} in stock</small></span></li>`).join('')}</ul></details>` : ''}`}`;
  $$('#shopProjects .chip').forEach(c => c.onclick = () => { const s = shopSel(); s.has(c.dataset.p) ? s.delete(c.dataset.p) : s.add(c.dataset.p); localStorage.shopSel = JSON.stringify([...s]); loadShopping(); });
  $$('input[data-k]', root).forEach(c => c.onchange = () => { const d = shopDone(); c.checked ? d.add(c.dataset.k) : d.delete(c.dataset.k); localStorage.shopDone = JSON.stringify([...d]); c.closest('tr').classList.toggle('struck', c.checked); });
  const text = () => missing.map(e => `- ${e.missing} × ${e.label || e.query}${e.optional ? ' (optional)' : ''}  [${e.projects.join(', ')}]`).join('\n');
  if ($('#shCopy')) { $('#shCopy').onclick = async () => { await navigator.clipboard.writeText('Shopping list\n' + text()); toast('Copied'); };
    $('#shPrint').onclick = () => printHtml(`<h2>Shopping list</h2><table class="tbl"><tbody>${missing.map(e => `<tr><td>☐</td><td>${e.missing} ×</td><td>${esc(e.label || e.query)}</td><td>${esc(e.projects.join(', '))}</td></tr>`).join('')}</tbody></table>`); }
}

// ---------- Locations
let locSel = '';
async function loadLocations() {
  const root = $('#tab-locations'), d = await api('/api/locations');
  root.innerHTML = `<div class="split"><div class="card tree"><h3>Storage</h3>
      ${d.nodes.map(n => `<div class="node ${n.path === locSel ? 'on' : ''}" data-p="${esc(n.path)}" style="padding-left:${n.depth * 18 + 8}px">${n.depth ? '↳ ' : '🗄 '}${esc(n.name)} <small>${n.parts}</small></div>`).join('') || '<div class="muted">No locations yet. Give parts a location like “Shelf A / Box 2”.</div>'}
      ${d.unplaced ? `<div class="node unplaced" data-p="">❓ No location <small>${d.unplaced}</small></div>` : ''}
      <div style="margin-top:10px"><input id="newLoc" placeholder="New location, e.g. Shelf B / Box 1"><button id="addLoc" style="margin-top:6px">＋ Add location</button></div></div>
    <div id="locDetail" class="card"></div></div>`;
  $$('.node', root).forEach(n => n.onclick = () => { locSel = n.dataset.p; showLocation(d.nodes.find(x => x.path === locSel), d); $$('.node', root).forEach(x => x.classList.toggle('on', x === n)); });
  $('#addLoc').onclick = async () => { if (!$('#newLoc').value.trim()) return; await api('/api/locations', 'PUT', { path: $('#newLoc').value, note: '' }); locSel = $('#newLoc').value; loadLocations(); loadMeta(); };
  const cur = d.nodes.find(x => x.path === locSel);
  if (cur || locSel === '') showLocation(cur, d); else $('#locDetail').innerHTML = '<div class="muted">Pick a location on the left.</div>';
}
async function showLocation(n, d) {
  const box = $('#locDetail');
  if (!n) { // unplaced
    const r = await api('/api/search?sort=name'); const un = r.items.filter(i => !i.location);
    box.innerHTML = `<h3>No location</h3><p class="hint">Give these a location so you can find them.</p>${miniList(un)}`; bindMini(box, un); return;
  }
  const r = await api('/api/search?location=' + encodeURIComponent(n.path));
  box.innerHTML = `<div class="phead"><h3>📍 ${esc(n.path)}</h3><span class="muted">${n.parts} part types</span></div>
    ${n.photo ? `<img class="locphoto zoomable" src="/photos/${esc(n.photo)}" alt="">` : ''}
    <label class="inline" style="margin:8px 0">Note <input id="locNote" value="${esc(n.note)}" placeholder="e.g. top shelf, left of the printer"></label>
    <div class="toolbar"><button id="locSave">Save note</button><label class="photoBtn" style="margin:0">📷 Shelf photo<input type="file" id="locPhoto" accept="image/*" hidden></label>
      <button id="locRename">✎ Rename / move</button><button id="locLabel">🏷 Label</button><button id="locShow">Open in inventory</button></div>
    ${miniList(r.items)}`;
  bindMini(box, r.items);
  const im = $('.locphoto', box); if (im) im.onclick = () => openLightbox(im.src, n.path);
  $('#locSave').onclick = async () => { await api('/api/locations', 'PUT', { path: n.path, note: $('#locNote').value }); toast('Saved'); };
  $('#locPhoto').onchange = async e => { const p = await fileToJpeg(e.target.files[0]); await api('/api/locations', 'PUT', { path: n.path, filename: p.filename, data: p.data }); loadLocations(); };
  $('#locRename').onclick = async () => {
    const to = prompt('New name / path for this location (items inside move with it):', n.path);
    if (!to || to === n.path) return;
    await api('/api/locations/rename', 'POST', { from: n.path, to }); locSel = to; toast('Renamed'); loadLocations(); loadMeta();
  };
  $('#locLabel').onclick = async () => printLabels([{ title: n.path, sub: n.note || n.parts + ' part types', url: await originUrl('loc=' + encodeURIComponent(n.path)) }]);
  $('#locShow').onclick = () => { location.hash = '#/inventory?location=' + encodeURIComponent(n.path); };
}
const miniList = list => list.length ? `<div class="mini">${list.map(i => `<div class="mrow click" data-id="${i.id}">${i.photo ? `<img src="/photos/${esc(i.photo)}" alt="">` : `<span class="ph s">${icon(i.category)}</span>`}<span>${esc(i.name)}</span><small class="muted">${esc(i.location && i.location !== locSel ? i.location : '')}</small><b>${qtyLabel(i)}</b></div>`).join('')}</div>` : '<div class="muted">Nothing stored here yet.</div>';
const bindMini = (box, list) => $$('.mrow', box).forEach(r => r.onclick = () => openItem(list.find(i => i.id === r.dataset.id)));

// ---------- History + checkouts
async function loadHistory() {
  const [hist, co] = await Promise.all([api('/api/history?limit=100'), api('/api/checkouts')]);
  const open = co.filter(c => c.qty - c.returned - c.used > 0);
  const describe = h => h.changes.slice(0, 3).map(c => {
    if (c.op !== 'update') return '';
    const keys = Object.keys(c.after).filter(k => JSON.stringify(c.after[k]) !== JSON.stringify(c.before[k]) && !['photos'].includes(k));
    return keys.map(k => k === 'quantity' ? `quantity ${c.before.quantity} → ${c.after.quantity}` : k).join(', ');
  }).filter(Boolean).join(' | ');
  $('#tab-history').innerHTML = `
    ${open.length ? `<h3>Checked out (${open.length})</h3><div class="mini">${open.map(c => `<div class="mrow"><span><b>${c.qty - c.returned - c.used}</b> × ${esc(c.item_name)}${c.project ? ' → ' + esc(c.project) : ''} <small class="muted">${fmtTime(c.ts)}</small></span><span class="spacer"></span>
      <button data-co="${c.id}" data-act="return">Return</button><button data-co="${c.id}" data-act="used">Used up</button></div>`).join('')}</div>` : ''}
    <h3>Change history</h3><p class="hint">Every change made here is logged. Undo puts the part or project back the way it was before that change.</p>
    <div class="mini">${hist.map(h => `<div class="mrow ${h.undone ? 'struck' : ''}"><span><b>${esc(h.label)}</b> ${h.changes.length > 1 ? `<small class="muted">(${h.changes.length} changes)</small>` : ''}
      <div class="muted">${fmtTime(h.ts)}${describe(h) ? ' · ' + esc(describe(h)) : ''}</div></span><span class="spacer"></span>
      ${h.undone ? '<small class="muted">undone</small>' : `<button data-undo="${h.id}">↩ Undo</button>`}</div>`).join('') || '<div class="empty">No changes recorded yet.</div>'}</div>`;
  $$('#tab-history [data-undo]').forEach(b => b.onclick = async () => { await api(`/api/history/${b.dataset.undo}/undo`, 'POST', {}); toast('Undone'); loadHistory(); loadMeta(); });
  $$('#tab-history [data-co]').forEach(b => b.onclick = async () => { await api(`/api/checkouts/${b.dataset.co}/return`, 'POST', b.dataset.act === 'used' ? { used: true } : {}); loadHistory(); loadMeta(); });
}

// ---------- Tools
async function loadTools() {
  const [inf, inbox] = await Promise.all([info(), api('/api/inbox')]);
  const upUrl = `http://${inf.ip}:${inf.port}/upload.html`;
  const qr = await fetch('/api/qr?text=' + encodeURIComponent(upUrl)).then(r => r.text());
  $('#tab-tools').innerHTML = `
  <div class="homegrid">
    <div class="card"><h3>📥 Photo inbox</h3>
      <p class="muted">Photos sent from your phone wait here. Tell Claude “process the inbox” and it will identify and add them.</p>
      ${inbox.length ? `<div class="mini">${inbox.map(f => `<div class="mrow"><img class="zoomable" src="/inbox/${esc(f.file)}" alt=""><span>${esc(f.note) || '<small class="muted">no note</small>'}</span><span class="spacer"></span>
        <button data-att="${esc(f.file)}">Attach to part…</button><button data-del="${esc(f.file)}" class="danger">✕</button></div>`).join('')}</div>` : '<div class="muted">Inbox is empty.</div>'}
    </div>
    <div class="card"><h3>📱 Phone upload</h3>
      <div class="qrbox">${qr}<div><p class="muted">Scan with your phone to send photos straight to the inbox.</p><code>${esc(upUrl)}</code>
      ${inf.lan ? '<p class="ok-i">Network access is on.</p>' : '<p class="bad-i">Your phone can only reach this if the app was started with <b>--lan</b> (use start-lan.bat).</p>'}</div></div></div>
    <div class="card"><h3>📤 Export</h3><div class="stack">
      <a class="btn" href="/api/export.csv">Download inventory (CSV, opens in Excel)</a>
      <button id="tCopy">Copy inventory + projects for a web chat…</button>
      <button id="tPrint">🖨 Print inventory sheet</button>
      <button id="tLabels">🏷 Print location labels</button></div></div>
    <div class="card"><h3>📦 Backup &amp; import</h3><div class="stack">
      <a class="btn" href="/api/backup.zip">⬇ One-click backup (zip: data + photos)</a>
      <label class="btn">⬆ Import CSV<input type="file" id="tImport" accept=".csv,text/csv" hidden></label>
      <p class="muted">Import matches by id or name: existing parts are updated, new ones added. You can undo it under History.</p></div></div>
  </div>`;
  $$('#tab-tools [data-del]').forEach(b => b.onclick = async () => { await api('/api/inbox/' + encodeURIComponent(b.dataset.del), 'DELETE'); loadTools(); loadMeta(); });
  $$('#tab-tools [data-att]').forEach(b => b.onclick = async () => {
    const ids = await pickItems({ title: 'Attach the photo to which part?' });
    if (!ids || !ids.length) return;
    await api(`/api/inbox/${encodeURIComponent(b.dataset.att)}/attach`, 'POST', { item: ids[0] }); toast('Photo attached'); loadTools(); loadMeta();
  });
  $$('#tab-tools img.zoomable').forEach(im => im.onclick = () => openLightbox(im.src, 'Inbox photo'));
  $('#tImport').onchange = async e => {
    const text = await e.target.files[0].text();
    try { const r = await api('/api/import', 'POST', { csv: text }); toast(`Imported: ${r.created} new, ${r.updated} updated`, 3500); loadMeta(); }
    catch (err) { toast(err.message, 4000); }
    e.target.value = '';
  };
  $('#tCopy').onclick = async () => {
    const md = await fetch('/api/export.md').then(r => r.text());
    await navigator.clipboard.writeText('Here is my electronics parts inventory and my project list. Suggest projects I could build with what I have, and which cheap extra parts would unlock the most new projects.\n\n' + md);
    toast('Copied – paste it into any chat', 3000);
  };
  $('#tPrint').onclick = async () => {
    const r = await api('/api/search?sort=category');
    printHtml(`<h2>Component inventory – ${today()}</h2><table class="tbl"><thead><tr><th>Part</th><th>Category</th><th>Qty</th><th>Location</th></tr></thead><tbody>${r.items.map(i => `<tr><td>${esc(i.name)}</td><td>${esc(i.category)}</td><td>${qtyLabel(i)}</td><td>${esc(i.location)}</td></tr>`).join('')}</tbody></table>`);
  };
  $('#tLabels').onclick = async () => {
    const d = await api('/api/locations');
    printLabels(await Promise.all(d.nodes.map(async n => ({ title: n.path, sub: n.parts + ' part types', url: await originUrl('loc=' + encodeURIComponent(n.path)) }))));
  };
}
