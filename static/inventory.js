// Inventory tab: search, cards/table, bulk edit, saved searches, item dialog, verify queue
const S = { q: '', cat: '', sort: 'name', loc: '', review: false, low: false, view: localStorage.invView || 'cards', select: false, sel: new Set() };
let items = [], editing = null, pendingPhotos = [], timer;

function stateToParams() { return Object.fromEntries(Object.entries({ q: S.q, category: S.cat, sort: S.sort, location: S.loc, review: S.review ? '1' : '', low: S.low ? '1' : '' }).filter(([, v]) => v)); }
function applyParams(p = {}) {
  S.q = p.q || ''; S.cat = p.category || ''; S.sort = p.sort || 'name'; S.loc = p.location || ''; S.review = p.review === '1'; S.low = p.low === '1';
  syncControls();
}
function syncControls() {
  $('#search').value = S.q; $('#sortSel').value = S.sort;
  $('#reviewBtn').classList.toggle('on', S.review); $('#lowBtn').classList.toggle('on', S.low);
  $('#selectBtn').classList.toggle('on', S.select);
  $('#viewBtn').textContent = S.view === 'cards' ? '▦ Table' : '▤ Cards';
  $('#locChip').innerHTML = S.loc ? `<span class="chip on" id="locClear" title="Clear location filter">📍 ${esc(S.loc)} ✕</span>` : '';
  if ($('#locClear')) $('#locClear').onclick = () => { S.loc = ''; syncControls(); loadItems(); };
  renderSaved();
}

async function refreshInventoryChrome() {
  const m = await loadMeta();
  $('#reviewBtn').textContent = m.review ? `⚠ Needs review (${m.review})` : '⚠ Needs review';
  $('#lowBtn').textContent = m.low ? `📉 Low stock (${m.low})` : '📉 Low stock';
  $('#catFilter').innerHTML = '<option value="">All categories</option>' + m.categories.map(c => `<option ${c === S.cat ? 'selected' : ''}>${esc(c)}</option>`).join('');
  $('#chips').innerHTML = m.categories.map(c => `<span class="chip ${c === S.cat ? 'on' : ''}" data-c="${esc(c)}">${esc(c)}</span>`).join('');
  $$('.chip[data-c]').forEach(c => c.onclick = () => { S.cat = S.cat === c.dataset.c ? '' : c.dataset.c; $('#catFilter').value = S.cat; refreshInventoryChrome(); loadItems(); });
}

async function loadItems() {
  const qs = new URLSearchParams(stateToParams()).toString();
  const r = await api('/api/search?' + qs);
  items = r.items;
  $('#fuzzyHint').hidden = !r.fuzzy;
  if (r.fuzzy) $('#fuzzyHint').innerHTML = `No exact match for “${esc(S.q)}” – showing similar parts.`;
  renderItems();
}

function renderItems() {
  const box = $('#items');
  box.className = S.view === 'table' ? 'tablewrap' : 'grid';
  if (!items.length) {
    box.className = 'grid';
    box.innerHTML = `<div class="empty">Nothing found.<br>Add parts with “＋ Add part”, or show Claude a photo of a component.</div>`;
    renderBulk(); return;
  }
  box.innerHTML = S.view === 'table' ? tableHtml() : items.map(cardHtml).join('');
  $$('[data-id]', box).forEach(el => {
    const item = items.find(i => i.id === el.dataset.id);
    el.onclick = e => {
      if (e.target.closest('a')) return;
      if (S.select) toggleSel(item.id); else openItem(item);
    };
    const im = $('img.zoomable', el);
    if (im) im.onclick = e => { e.stopPropagation(); openLightbox(im.src, item.name); };
    const cb = $('input.sel', el);
    if (cb) cb.onclick = e => { e.stopPropagation(); toggleSel(item.id, true); };
    $$('.qty button', el).forEach(b => b.onclick = async e => {
      e.stopPropagation();
      item.quantity = Math.max(0, item.quantity + +b.dataset.d); // update immediately so fast clicks are not lost
      $('.qty b', el).textContent = qtyLabel(item);
      $('.qty', el).classList.toggle('low', item.quantity === 0 || (item.min && item.quantity < item.min));
      try { await api('/api/items/' + item.id, 'PUT', { quantity: item.quantity }); loadMeta(); }
      catch (err) { toast('Could not save: ' + err.message); loadItems(); }
    });
  });
  renderBulk();
}

function cardHtml(i) {
  const low = i.min && i.quantity < i.min;
  return `<div class="card click ${i.confidence ? 'c-' + i.confidence : ''} ${S.sel.has(i.id) ? 'picked' : ''}" data-id="${i.id}">
    ${S.select ? `<input type="checkbox" class="sel" ${S.sel.has(i.id) ? 'checked' : ''}>` : ''}
    <div class="top">
      ${i.photo ? `<span class="imgwrap"><img class="zoomable" src="/photos/${esc(i.photo)}" alt="${esc(i.name)}" title="Click to enlarge">${i.photos.length > 1 ? `<i class="more">${i.photos.length}</i>` : ''}</span>` : `<div class="ph">${icon(i.category)}</div>`}
      <div><div class="cat">${esc(i.category || 'Uncategorised')}</div><h3>${esc(i.name)}</h3></div>
    </div>
    ${confBadge(i.confidence)}
    ${i.description ? `<div class="muted">${esc(i.description)}</div>` : ''}
    <div class="specs">${Object.entries(i.specs || {}).map(([k, v]) => `<span class="tag">${esc(k)}: ${esc(v)}</span>`).join('')}</div>
    ${i.location ? `<div class="muted">📍 ${esc(i.location)}</div>` : ''}
    ${i.reserved ? `<div class="muted" title="${esc(i.reserved_by.map(r => r.name + ' ×' + r.qty).join(', '))}">🔒 ${i.reserved} reserved for projects</div>` : ''}
    <div class="qty ${i.quantity === 0 || low ? 'low' : ''}">
      <button data-d="-1" title="Use one">−</button><b>${qtyLabel(i)}</b><button data-d="1" title="Add one">+</button>
      ${low ? `<span class="badge no" title="Minimum is ${i.min}">low</span>` : ''}
      ${i.links?.length ? `<a class="doc" href="${esc(i.links[0])}" target="_blank" rel="noopener" title="Datasheet / link">📄</a>` : ''}
    </div>
  </div>`;
}

function tableHtml() {
  return `<table class="tbl"><thead><tr>${S.select ? '<th></th>' : ''}<th></th><th>Name</th><th>Category</th><th>Qty</th><th>Location</th><th>Confidence</th><th>Price</th></tr></thead><tbody>${items.map(i => `
    <tr class="click ${S.sel.has(i.id) ? 'picked' : ''}" data-id="${i.id}">
      ${S.select ? `<td><input type="checkbox" class="sel" ${S.sel.has(i.id) ? 'checked' : ''}></td>` : ''}
      <td>${i.photo ? `<img class="zoomable thumb" src="/photos/${esc(i.photo)}" alt="">` : icon(i.category)}</td>
      <td><b>${esc(i.name)}</b><div class="muted">${esc(i.description)}</div></td><td>${esc(i.category)}</td>
      <td class="qty ${i.quantity === 0 || (i.min && i.quantity < i.min) ? 'low' : ''}"><b>${qtyLabel(i)}</b>${i.reserved ? ` <small title="reserved">🔒${i.reserved}</small>` : ''}</td>
      <td>${esc(i.location)}</td><td>${confBadge(i.confidence)}</td><td>${i.price ? money(i.price, i.currency) : ''}</td></tr>`).join('')}</tbody></table>`;
}

// ---- bulk selection
function toggleSel(id, fromBox) {
  S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id);
  if (fromBox) { const el = $(`[data-id="${id}"]`); if (el) el.classList.toggle('picked', S.sel.has(id)); renderBulk(); } else renderItems();
}
function renderBulk() {
  const b = $('#bulkBar');
  b.hidden = !S.select;
  if (!S.select) return;
  b.innerHTML = `<b>${S.sel.size} selected</b>
    <button id="bAll">Select all shown (${items.length})</button><button id="bNone">Clear</button><span class="spacer"></span>
    <button id="bEdit" class="primary" ${S.sel.size ? '' : 'disabled'}>✎ Edit…</button>
    <button id="bLabels" ${S.sel.size ? '' : 'disabled'}>🏷 Labels</button>
    <button id="bDel" class="danger" ${S.sel.size ? '' : 'disabled'}>🗑 Delete</button>`;
  $('#bAll').onclick = () => { items.forEach(i => S.sel.add(i.id)); renderItems(); };
  $('#bNone').onclick = () => { S.sel.clear(); renderItems(); };
  $('#bEdit').onclick = () => { $('#bulkTitle').textContent = `Edit ${S.sel.size} parts`; $('#bulkForm').reset(); $('#bulkDlg').showModal(); };
  $('#bDel').onclick = async () => {
    if (!confirm(`Delete ${S.sel.size} parts? (You can undo this under History.)`)) return;
    await api('/api/items/bulk', 'POST', { ids: [...S.sel], action: 'delete' });
    S.sel.clear(); toast('Deleted'); refreshInventoryChrome(); loadItems();
  };
  $('#bLabels').onclick = async () => printLabels(await Promise.all([...S.sel].map(async id => { const i = items.find(x => x.id === id); return { title: i.name, sub: i.location, url: await originUrl('item=' + id) }; })));
}
$('#bulkForm').addEventListener('submit', async e => {
  if (e.submitter?.value !== 'ok') return;
  const f = e.target, set = {};
  ['category', 'location', 'unit', 'min'].forEach(k => { if (f[k].value !== '') set[k] = f[k].value; });
  if (f.confidence.value) set.confidence = f.confidence.value === 'none' ? '' : f.confidence.value;
  if (f.confidence.value === 'none') set.verified = today();
  await api('/api/items/bulk', 'POST', { ids: [...S.sel], set, tags_add: f.tags_add.value, tags_remove: f.tags_remove.value });
  toast(`Updated ${S.sel.size} parts`); S.sel.clear(); refreshInventoryChrome(); loadItems();
});
$('#selectBtn').onclick = () => { S.select = !S.select; if (!S.select) S.sel.clear(); syncControls(); renderItems(); };
$('#viewBtn').onclick = () => { S.view = S.view === 'cards' ? 'table' : 'cards'; localStorage.invView = S.view; syncControls(); renderItems(); };

// ---- toolbar
$('#search').oninput = e => { S.q = e.target.value.trim(); clearTimeout(timer); timer = setTimeout(loadItems, 150); };
$('#catFilter').onchange = e => { S.cat = e.target.value; refreshInventoryChrome(); loadItems(); };
$('#sortSel').onchange = e => { S.sort = e.target.value; loadItems(); };
$('#reviewBtn').onclick = () => { S.review = !S.review; syncControls(); loadItems(); };
$('#lowBtn').onclick = () => { S.low = !S.low; syncControls(); loadItems(); };

// ---- saved searches (kept in this browser)
const saved = () => JSON.parse(localStorage.savedSearches || '[]');
function renderSaved() {
  const s = saved();
  $('#savedSel').innerHTML = '<option value="">★ Saved searches…</option>' + s.map((x, n) => `<option value="${n}">${esc(x.name)}</option>`).join('') + (s.length ? '<option value="del">✕ Delete a saved search…</option>' : '');
}
$('#saveSearch').onclick = () => {
  const p = stateToParams();
  if (!Object.keys(p).filter(k => k !== 'sort').length) return toast('Type a search or pick a filter first');
  const name = prompt('Name for this search:', S.q || S.cat || S.loc || 'My search');
  if (!name) return;
  localStorage.savedSearches = JSON.stringify([...saved().filter(x => x.name !== name), { name, p }]);
  renderSaved(); toast('Saved');
};
$('#savedSel').onchange = e => {
  const v = e.target.value, s = saved();
  if (v === 'del') {
    const name = prompt('Delete which saved search?\n' + s.map(x => '• ' + x.name).join('\n'));
    if (name) localStorage.savedSearches = JSON.stringify(s.filter(x => x.name !== name));
  } else if (v !== '') { applyParams(s[+v].p); refreshInventoryChrome(); loadItems(); }
  renderSaved();
};

// ---- item dialog
function galleryHtml(photos, name) {
  return photos.map((p, n) => `<span class="gthumb"><img class="zoomable" src="${esc(p.startsWith('data:') ? p : '/photos/' + p)}" alt="${esc(name)}" data-n="${n}"><button type="button" class="gx" data-n="${n}" title="Remove photo">✕</button></span>`).join('');
}
let galleryPhotos = []; // existing file names, then pending data URLs
function renderGallery() {
  $('#gallery').innerHTML = galleryHtml(galleryPhotos, editing?.name || 'Photo');
  $$('#gallery img').forEach(im => im.onclick = () => openLightbox(im.src, editing?.name || 'Photo'));
  $$('#gallery .gx').forEach(b => b.onclick = () => {
    const n = +b.dataset.n, p = galleryPhotos[n];
    if (p.startsWith('data:')) pendingPhotos = pendingPhotos.filter(x => x.url !== p);
    galleryPhotos.splice(n, 1); renderGallery();
  });
}

async function openItem(item, preset = {}) {
  editing = item; pendingPhotos = [];
  const f = $('#itemForm');
  $('#itemTitle').textContent = item ? 'Edit part' : 'Add part';
  $('#itemDelete').hidden = !item; $('#itemLabel').hidden = !item; $('#itemExtra').hidden = !item; $('#dupBox').hidden = true;
  const v = { ...(item || { quantity: 1, unit: 'pcs', min: 0 }), ...preset };
  f.name.value = v.name ?? ''; f.confidence.value = v.confidence ?? ''; f.category.value = v.category ?? ''; f.quantity.value = v.quantity ?? 1;
  f.unit.value = v.unit || 'pcs'; f.approx.checked = !!v.approx; f.min.value = v.min || 0;
  f.description.value = v.description ?? ''; f.location.value = v.location ?? '';
  f.notes.value = v.notes ?? ''; f.tags.value = (v.tags ?? []).join(', ');
  f.price.value = v.price ?? ''; f.currency.value = v.currency ?? '';
  f.links.value = (v.links ?? []).join('\n');
  f.specs.value = Object.entries(v.specs ?? {}).map(([k, x]) => `${k}: ${x}`).join('\n');
  galleryPhotos = [...(item?.photos || [])]; renderGallery();
  if (item) {
    const l = { ...datasheetLinks(item.name) };
    $('#itemLinks').innerHTML = Object.entries(l).map(([k, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">🔎 ${k}</a>`).join(' · ');
    $('#reservedInfo').textContent = item.reserved ? `🔒 ${item.reserved} reserved: ${item.reserved_by.map(r => `${r.name} (${r.qty})`).join(', ')}` : '';
    $('#verifiedInfo').textContent = item.verified ? `Verified on ${item.verified}` : (item.confidence ? 'Not verified yet' : '');
    $('#coQty').value = 1; $('#coProject').value = '';
    api('/api/projects').then(ps => $('#projList').innerHTML = ps.map(p => `<option value="${esc(p.name)}">`).join(''));
    loadCheckouts();
  }
  $('#itemDlg').showModal();
}
async function loadCheckouts() {
  const all = (await api('/api/checkouts')).filter(c => c.item === editing.id && c.qty - c.returned - c.used > 0);
  $('#coList').innerHTML = all.map(c => `<div class="coRow"><span>${c.qty - c.returned - c.used} out${c.project ? ' for <b>' + esc(c.project) + '</b>' : ''} <small class="muted">${fmtTime(c.ts)}</small></span>
    <button type="button" data-co="${c.id}" data-act="return">Return</button><button type="button" data-co="${c.id}" data-act="used" title="Used up in the project">Used up</button></div>`).join('');
  $$('#coList button').forEach(b => b.onclick = async () => {
    const r = await api(`/api/checkouts/${b.dataset.co}/return`, 'POST', b.dataset.act === 'used' ? { used: true } : {});
    toast(b.dataset.act === 'used' ? 'Marked as used' : 'Returned');
    editing = (await api('/api/search?q=')).items.find(i => i.id === editing.id) || editing;
    $('#itemForm').quantity.value = editing.quantity; loadCheckouts(); loadItems(); loadMeta();
  });
}
$('#coBtn').onclick = async () => {
  try {
    await api(`/api/items/${editing.id}/checkout`, 'POST', { qty: +$('#coQty').value || 1, project: $('#coProject').value });
    editing = (await api('/api/search?q=')).items.find(i => i.id === editing.id) || editing;
    $('#itemForm').quantity.value = editing.quantity; toast('Taken – stock reduced'); loadCheckouts(); loadItems(); loadMeta();
  } catch (e) { toast(e.message); }
};
$('#itemLabel').onclick = async () => printLabels([{ title: editing.name, sub: editing.location, url: await originUrl('item=' + editing.id) }]);
$('#addItem').onclick = () => openItem(null);
$('#itemPhoto').onchange = async e => {
  for (const file of e.target.files) { const p = await fileToJpeg(file); pendingPhotos.push(p); galleryPhotos.push(p.url); }
  e.target.value = ''; renderGallery();
};

// duplicate detection while typing a new name
let dupTimer;
$('#itemForm').name.addEventListener('input', e => {
  if (editing) return;
  clearTimeout(dupTimer);
  dupTimer = setTimeout(async () => {
    const sim = await api('/api/similar?name=' + encodeURIComponent(e.target.value));
    const box = $('#dupBox');
    box.hidden = !sim.length;
    box.innerHTML = sim.length ? `<b>You may already have this:</b>` + sim.map(s => `<div class="dupRow"><span>${esc(s.name)} <small class="muted">× ${s.quantity}</small></span>
      <button type="button" data-id="${s.id}">Add ${esc($('#itemForm').quantity.value || 1)} to it instead</button></div>`).join('') : '';
    $$('button', box).forEach(b => b.onclick = async () => {
      const ex = sim.find(s => s.id === b.dataset.id);
      await api('/api/items/' + ex.id, 'PUT', { quantity: ex.quantity + (+$('#itemForm').quantity.value || 1) });
      $('#itemDlg').close(); toast('Quantity increased'); refreshInventoryChrome(); loadItems();
    });
  }, 250);
});

async function saveItem(f) {
  const specs = {};
  f.specs.value.split('\n').forEach(l => { const [k, ...v] = l.split(':'); if (k.trim() && v.length) specs[k.trim()] = v.join(':').trim(); });
  const body = {
    name: f.name.value, confidence: f.confidence.value, category: f.category.value, quantity: f.quantity.value, unit: f.unit.value,
    approx: f.approx.checked, min: f.min.value, description: f.description.value, location: f.location.value, notes: f.notes.value,
    tags: f.tags.value, specs, price: f.price.value, currency: f.currency.value, links: f.links.value,
  };
  if (editing) {
    body.photos = galleryPhotos.filter(p => !p.startsWith('data:'));
    if (editing.confidence && !f.confidence.value && !editing.verified) body.verified = today();
  }
  const saved = editing ? await api('/api/items/' + editing.id, 'PUT', body) : await api('/api/items', 'POST', body);
  for (const p of pendingPhotos) await api(`/api/items/${saved.id}/photo`, 'POST', { filename: p.filename, data: p.data });
  return saved;
}
$('#itemForm').addEventListener('submit', async e => {
  if (e.submitter?.value !== 'ok') return;
  if (!editing && !$('#dupBox').hidden && !confirm('You may already have a similar part. Add it anyway?')) { e.preventDefault(); return; }
  try { await saveItem(e.target); toast('Saved'); refreshInventoryChrome(); loadItems(); if (typeof refreshHome === 'function') refreshHome(); }
  catch (err) { toast('Could not save: ' + err.message); }
});
$('#itemDelete').onclick = async () => {
  if (!confirm(`Delete “${editing.name}”? (You can undo this under History.)`)) return;
  await api('/api/items/' + editing.id, 'DELETE'); $('#itemDlg').close(); toast('Deleted'); refreshInventoryChrome(); loadItems();
};

// ---- verify queue: go through uncertain parts one at a time
let vq = [], vi = 0, vTotal = 0;
async function startVerify() {
  const r = await api('/api/search?review=1&sort=confidence');
  vq = r.items; vTotal = vq.length; vi = 0;
  if (!vq.length) return toast('Nothing to verify 🎉');
  $('#verifyDlg').showModal(); showVerify();
}
function showVerify() {
  const body = $('#verifyBody');
  if (vi >= vq.length) {
    body.innerHTML = `<div class="empty"><h2>All done 🎉</h2><p>Reviewed ${vTotal} parts.</p><button class="primary" id="vClose">Close</button></div>`;
    $('#vClose').onclick = () => { $('#verifyDlg').close(); refreshInventoryChrome(); loadItems(); };
    return;
  }
  const i = vq[vi];
  body.innerHTML = `<div class="vhead"><b>Verify ${vi + 1} / ${vq.length}</b><span class="bar" style="flex:1"><i style="width:${100 * vi / vq.length}%"></i></span><button class="ghost" id="vX">✕</button></div>
    <div class="vmain">
      ${i.photo ? `<img class="zoomable vimg" src="/photos/${esc(i.photo)}" alt="">` : `<div class="ph big">${icon(i.category)}</div>`}
      <div class="vinfo">
        <div class="cat">${esc(i.category)}</div><h2>${esc(i.name)}</h2>${confBadge(i.confidence)}
        <div class="muted">${esc(i.description)}</div>
        <div class="specs">${Object.entries(i.specs || {}).map(([k, v]) => `<span class="tag">${esc(k)}: ${esc(v)}</span>`).join('')}</div>
        ${i.notes ? `<div class="vnote">📝 ${esc(i.notes)}</div>` : ''}
        <label class="inline">Count: <input id="vQty" type="number" min="0" value="${i.quantity}" style="width:90px"></label>
      </div>
    </div>
    <div class="vbtns"><button id="vEdit">✎ Edit…</button><button id="vSkip">Skip →</button><button class="primary" id="vOk">✔ Looks right</button></div>
    <div class="muted" style="text-align:center;margin-top:8px">Keys: Enter = looks right · S = skip · E = edit</div>`;
  $('#vX').onclick = () => { $('#verifyDlg').close(); refreshInventoryChrome(); loadItems(); };
  const im = $('.vimg', body); if (im) im.onclick = () => openLightbox(im.src, i.name);
  $('#vOk').onclick = async () => {
    await api('/api/items/' + i.id, 'PUT', { confidence: '', verified: today(), quantity: +$('#vQty').value });
    vi++; showVerify();
  };
  $('#vSkip').onclick = () => { vi++; showVerify(); };
  $('#vEdit').onclick = () => { $('#verifyDlg').close(); verifyAfterEdit = true; openItem(i); };
}
let verifyAfterEdit = false;
$('#itemDlg').addEventListener('close', () => {
  if (verifyAfterEdit) { verifyAfterEdit = false; vi++; $('#verifyDlg').showModal(); showVerify(); }
});
$('#verifyDlg').addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' && e.key !== 'Enter') return;
  if (e.key === 'Enter') { e.preventDefault(); $('#vOk')?.click(); }
  if (e.key.toLowerCase() === 's') $('#vSkip')?.click();
  if (e.key.toLowerCase() === 'e') $('#vEdit')?.click();
});
$('#verifyBtn').onclick = startVerify;
