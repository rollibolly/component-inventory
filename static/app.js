const $ = (s, r = document) => r.querySelector(s);
const api = async (url, method = 'GET', body) => {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error((await r.json()).error || r.statusText);
  return r.json();
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toast = msg => { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 1800); };
const ICONS = { led: '💡', micro: '🧠', motor: '⚙️', servo: '🦾', sensor: '📡', resistor: '〰️', capacitor: '🔋', display: '🖥️', wire: '🧵', switch: '🔘', battery: '🔋', transistor: '🔻' };
const icon = c => { const k = Object.keys(ICONS).find(k => (c || '').toLowerCase().includes(k)); return k ? ICONS[k] : '🔧'; };

let items = [], cat = '', timer, reviewOnly = false;
const CONF = { high: 'High confidence', medium: 'Medium – please verify', low: 'Low – needs checking' };
const confBadge = c => c ? `<span class="conf ${c}" title="Identification confidence">${CONF[c]}</span>` : '';
function openLightbox(src, caption) {
  $('#lbImg').src = src; $('#lbCap').innerHTML = `${esc(caption)} <a href="${esc(src)}" target="_blank" rel="noopener">open in new tab ↗</a>`;
  if (!$('#lightbox').open) $('#lightbox').showModal();
}
const closeLightbox = () => $('#lightbox').close();
$('#lightbox').addEventListener('close', () => $('#lbImg').removeAttribute('src'));
$('#lightbox').onclick = e => { if (e.target.tagName !== 'A') closeLightbox(); };
$('#itemPhotoPrev').onclick = () => openLightbox($('#itemPhotoPrev').src, editing?.name || 'Photo');
$('#reviewBtn').onclick = () => { reviewOnly = !reviewOnly; $('#reviewBtn').classList.toggle('on', reviewOnly); renderItems(); };
let editing = null, editingProj = null, pendingPhoto = null;

// ---------- tabs
document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
  document.querySelectorAll('nav button').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('main > section').forEach(s => s.hidden = s.id !== 'tab-' + b.dataset.tab);
  if (b.dataset.tab === 'build') loadAnalysis();
  if (b.dataset.tab === 'projects') loadProjects();
});

// ---------- inventory
async function loadItems() {
  const q = $('#search').value.trim();
  items = await api('/api/items?q=' + encodeURIComponent(q) + (cat ? '&category=' + encodeURIComponent(cat) : ''));
  renderItems();
}
async function loadMeta() {
  const m = await api('/api/meta');
  $('#reviewBtn').textContent = m.review ? `⚠ Needs review (${m.review})` : '⚠ Needs review';
  $('#stats').textContent = `${m.count} part types · ${m.units} pieces`;
  $('#catFilter').innerHTML = '<option value="">All categories</option>' + m.categories.map(c => `<option ${c === cat ? 'selected' : ''}>${esc(c)}</option>`).join('');
  $('#catList').innerHTML = m.categories.map(c => `<option value="${esc(c)}">`).join('');
  $('#chips').innerHTML = m.categories.map(c => `<span class="chip ${c === cat ? 'on' : ''}" data-c="${esc(c)}">${esc(c)}</span>`).join('');
  document.querySelectorAll('.chip').forEach(c => c.onclick = () => { cat = cat === c.dataset.c ? '' : c.dataset.c; loadMeta(); loadItems(); });
}
function renderItems() {
  const shown = reviewOnly ? items.filter(i => i.confidence === 'low' || i.confidence === 'medium') : items;
  const all = items; items = shown;
  try { renderCards(); } finally { items = all; }
}
function renderCards() {
  if (!items.length) {
    $('#items').innerHTML = `<div class="empty">Nothing found.<br>Add parts with “＋ Add part”, or show Claude a photo of a component.</div>`;
    return;
  }
  $('#items').innerHTML = items.map(i => `
    <div class="card click ${i.confidence ? 'c-' + i.confidence : ''}" data-id="${i.id}">
      <div class="top">
        ${i.photo ? `<img class="zoomable" src="/photos/${esc(i.photo)}" alt="${esc(i.name)}" title="Click to enlarge">` : `<div class="ph">${icon(i.category)}</div>`}
        <div><div class="cat">${esc(i.category || 'Uncategorised')}</div><h3>${esc(i.name)}</h3></div>
      </div>
      ${confBadge(i.confidence)}
      ${i.description ? `<div class="muted">${esc(i.description)}</div>` : ''}
      <div class="specs">${Object.entries(i.specs || {}).map(([k, v]) => `<span class="tag">${esc(k)}: ${esc(v)}</span>`).join('')}</div>
      ${i.location ? `<div class="muted">📍 ${esc(i.location)}</div>` : ''}
      <div class="qty ${i.quantity === 0 ? 'low' : ''}">
        <button data-d="-1" title="Use one">−</button><b>${i.quantity}</b><button data-d="1" title="Add one">+</button>
      </div>
    </div>`).join('');
  document.querySelectorAll('#items .card').forEach(card => {
    const item = items.find(i => i.id === card.dataset.id);
    card.onclick = () => openItem(item);
    const im = card.querySelector('img.zoomable');
    if (im) im.onclick = e => { e.stopPropagation(); openLightbox(im.src, item.name); };
    card.querySelectorAll('.qty button').forEach(b => b.onclick = async e => {
      e.stopPropagation();
      // update immediately so fast repeated clicks are not lost, then persist
      item.quantity = Math.max(0, item.quantity + +b.dataset.d);
      card.querySelector('.qty b').textContent = item.quantity;
      card.querySelector('.qty').classList.toggle('low', item.quantity === 0);
      try { await api('/api/items/' + item.id, 'PUT', { quantity: item.quantity }); loadMeta(); }
      catch (err) { toast('Could not save: ' + err.message); loadItems(); }
    });
  });
}
$('#search').oninput = () => { clearTimeout(timer); timer = setTimeout(loadItems, 150); };
$('#catFilter').onchange = e => { cat = e.target.value; loadMeta(); loadItems(); };

// ---------- item dialog
function openItem(item) {
  editing = item; pendingPhoto = null;
  const f = $('#itemForm');
  $('#itemTitle').textContent = item ? 'Edit part' : 'Add part';
  $('#itemDelete').hidden = !item;
  f.name.value = item?.name ?? ''; f.confidence.value = item?.confidence ?? ''; f.category.value = item?.category ?? ''; f.quantity.value = item?.quantity ?? 1;
  f.description.value = item?.description ?? ''; f.location.value = item?.location ?? '';
  f.notes.value = item?.notes ?? ''; f.tags.value = (item?.tags ?? []).join(', ');
  f.specs.value = Object.entries(item?.specs ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n');
  const p = $('#itemPhotoPrev'); p.hidden = !item?.photo; if (item?.photo) p.src = '/photos/' + item.photo;
  $('#itemDlg').showModal();
}
$('#addItem').onclick = () => openItem(null);
$('#itemPhoto').onchange = e => {
  const file = e.target.files[0]; if (!file) return;
  const r = new FileReader();
  r.onload = () => { pendingPhoto = { filename: file.name, data: r.result.split(',')[1] }; const p = $('#itemPhotoPrev'); p.src = r.result; p.hidden = false; };
  r.readAsDataURL(file);
};
$('#itemForm').addEventListener('submit', async e => {
  if (e.submitter?.value !== 'ok') return;
  const f = e.target;
  const specs = {};
  f.specs.value.split('\n').forEach(l => { const [k, ...v] = l.split(':'); if (k.trim() && v.length) specs[k.trim()] = v.join(':').trim(); });
  const body = { name: f.name.value, confidence: f.confidence.value, category: f.category.value, quantity: f.quantity.value, description: f.description.value,
    location: f.location.value, notes: f.notes.value, tags: f.tags.value, specs };
  const saved = editing ? await api('/api/items/' + editing.id, 'PUT', body) : await api('/api/items', 'POST', body);
  if (pendingPhoto) await api(`/api/items/${saved.id}/photo`, 'POST', pendingPhoto);
  toast('Saved'); loadMeta(); loadItems();
});
$('#itemDelete').onclick = async () => {
  if (!confirm(`Delete “${editing.name}”?`)) return;
  await api('/api/items/' + editing.id, 'DELETE'); $('#itemDlg').close(); toast('Deleted'); loadMeta(); loadItems();
};

// ---------- what can I build
async function loadAnalysis() {
  const list = await api('/api/analysis');
  if (!list.length) { $('#analysis').innerHTML = '<div class="empty">No projects yet. Add some under “Projects”.</div>'; return; }
  $('#analysis').innerHTML = list.map(p => {
    const pct = p.total ? Math.round(100 * p.covered / p.total) : 0;
    const badge = p.can_build ? '<span class="badge ok">✅ Ready to build</span>' : pct > 0 ? `<span class="badge part">${p.covered}/${p.total} covered</span>` : '<span class="badge no">Missing parts</span>';
    return `<div class="card">
      <div style="display:flex;justify-content:space-between;gap:8px;align-items:start"><h3>${esc(p.name)}</h3>${badge}</div>
      <div class="muted">${esc(p.description)} ${p.difficulty ? '· ' + esc(p.difficulty) : ''}</div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <ul class="reqs">${p.requirements.map(r => {
        const okk = r.have >= r.qty;
        return `<li><span class="${okk ? 'ok-i' : r.optional ? 'opt-i' : 'bad-i'}">${okk ? '✔' : r.optional ? '○' : '✘'}</span>
          <span>${esc(r.query)} <small>${r.have}/${r.qty}${r.optional ? ' · optional' : ''}${r.note ? ' · ' + esc(r.note) : ''}${r.matches.length ? ' · ' + r.matches.map(m => esc(m.name)).join(', ') : ''}</small></span></li>`;
      }).join('')}</ul></div>`;
  }).join('');
}

// ---------- projects
async function loadProjects() {
  const list = await api('/api/projects');
  $('#projectList').innerHTML = list.length ? list.map(p => `
    <div class="card click" data-id="${p.id}"><h3>${esc(p.name)}</h3>
      <div class="muted">${esc(p.description)}</div>
      <div class="specs">${p.requirements.map(r => `<span class="tag">${r.qty}× ${esc(r.query)}</span>`).join('')}</div></div>`).join('')
    : '<div class="empty">No projects yet.</div>';
  document.querySelectorAll('#projectList .card').forEach(c => c.onclick = () => openProject(list.find(p => p.id === c.dataset.id)));
}
function reqRow(r = { query: '', qty: 1 }) {
  const d = document.createElement('div'); d.className = 'reqRow';
  d.innerHTML = `<input placeholder="keywords, e.g. servo" value="${esc(r.query)}"><input type="number" min="1" value="${r.qty}">
    <label><input type="checkbox" ${r.optional ? 'checked' : ''}> opt.</label><button type="button" class="ghost" title="Remove">✕</button>`;
  d.querySelector('button').onclick = () => d.remove();
  $('#reqs').appendChild(d);
}
function openProject(p) {
  editingProj = p; const f = $('#projForm');
  $('#projTitle').textContent = p ? 'Edit project' : 'New project';
  $('#projDelete').hidden = !p;
  f.name.value = p?.name ?? ''; f.description.value = p?.description ?? ''; f.difficulty.value = p?.difficulty || 'Beginner'; f.url.value = p?.url ?? '';
  $('#reqs').innerHTML = ''; (p?.requirements?.length ? p.requirements : [undefined]).forEach(r => reqRow(r));
  $('#projDlg').showModal();
}
$('#addProject').onclick = () => openProject(null);
$('#addReq').onclick = () => reqRow();
$('#projForm').addEventListener('submit', async e => {
  if (e.submitter?.value !== 'ok') return;
  const f = e.target;
  const requirements = [...document.querySelectorAll('.reqRow')].map(d => {
    const [q, n, o] = d.querySelectorAll('input');
    const old = editingProj?.requirements?.find(x => x.query === q.value.trim());
    return { query: q.value, qty: +n.value || 1, optional: o.checked, note: old?.note };
  });
  const body = { name: f.name.value, description: f.description.value, difficulty: f.difficulty.value, url: f.url.value, requirements };
  editingProj ? await api('/api/projects/' + editingProj.id, 'PUT', body) : await api('/api/projects', 'POST', body);
  toast('Saved'); loadProjects();
});
$('#projDelete').onclick = async () => {
  if (!confirm(`Delete “${editingProj.name}”?`)) return;
  await api('/api/projects/' + editingProj.id, 'DELETE'); $('#projDlg').close(); loadProjects();
};

loadMeta(); loadItems();
