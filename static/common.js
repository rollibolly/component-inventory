// Shared helpers
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const api = async (url, method = 'GET', body) => {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let toastTimer;
const toast = (msg, ms = 2000) => { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms); };
const today = () => new Date().toISOString().slice(0, 10);
const ICONS = { led: '💡', micro: '🧠', motor: '⚙️', servo: '🦾', sensor: '📡', resistor: '〰️', capacitor: '🔋', display: '🖥️', wire: '🧵', switch: '🔘', battery: '🔋', transistor: '🔻' };
const icon = c => { const k = Object.keys(ICONS).find(k => (c || '').toLowerCase().includes(k)); return k ? ICONS[k] : '🔧'; };
const CONF = { high: 'High confidence', medium: 'Medium – please verify', low: 'Low – needs checking' };
const confBadge = c => c ? `<span class="conf ${c}" title="Identification confidence">${CONF[c]}</span>` : '';
const qtyLabel = i => `${i.approx ? '~' : ''}${i.quantity}${i.unit && i.unit !== 'pcs' ? ' ' + i.unit : ''}`;
const money = (v, cur) => `${v.toFixed(2)}${cur ? ' ' + cur : ''}`;
const fmtTime = ts => new Date(ts * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const searchLinks = q => ({
  Google: 'https://www.google.com/search?q=' + encodeURIComponent(q + ' buy'),
  AliExpress: 'https://www.aliexpress.com/wholesale?SearchText=' + encodeURIComponent(q),
  Mouser: 'https://www.mouser.com/c/?q=' + encodeURIComponent(q),
});
const datasheetLinks = n => ({
  Datasheet: 'https://www.google.com/search?q=' + encodeURIComponent(n + ' datasheet'),
  Pinout: 'https://www.google.com/search?tbm=isch&q=' + encodeURIComponent(n + ' pinout'),
});

// ---- lightbox
function openLightbox(src, caption) {
  $('#lbImg').src = src;
  $('#lbCap').innerHTML = `${esc(caption)} <a href="${esc(src)}" target="_blank" rel="noopener">open in new tab ↗</a>`;
  if (!$('#lightbox').open) $('#lightbox').showModal();
}
$('#lightbox').addEventListener('close', () => $('#lbImg').removeAttribute('src'));
$('#lightbox').onclick = e => { if (e.target.tagName !== 'A') $('#lightbox').close(); };

// ---- photos: shrink in the browser (max 900px JPEG) before uploading; originals are not kept
async function fileToJpeg(file, max = 900) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const url = c.toDataURL('image/jpeg', 0.82);
  return { filename: file.name.replace(/\.\w+$/, '') + '.jpg', data: url.split(',')[1], url };
}

// ---- info / QR labels
let INFO = null;
const info = async () => INFO || (INFO = await api('/api/info'));
async function printLabels(list) {
  if (!list.length) return toast('Nothing to label');
  const svgs = await Promise.all(list.map(l => fetch('/api/qr?text=' + encodeURIComponent(l.url)).then(r => r.text())));
  $('#printArea').innerHTML = `<div class="labels">${list.map((l, n) => `<div class="label">${svgs[n]}<div class="lt"><b>${esc(l.title)}</b><small>${esc(l.sub || '')}</small></div></div>`).join('')}</div>`;
  document.body.classList.add('printing');
  setTimeout(() => window.print(), 100);
}
function printHtml(html) {
  $('#printArea').innerHTML = html;
  document.body.classList.add('printing');
  setTimeout(() => window.print(), 100);
}
window.addEventListener('afterprint', () => { document.body.classList.remove('printing'); $('#printArea').innerHTML = ''; });
async function originUrl(hash) { const i = await info(); return `http://${i.ip}:${i.port}/#${hash}`; }

// ---- generic part picker (single or multiple)
function pickItems({ multi = false, selected = [], title = 'Pick parts' } = {}) {
  return new Promise(resolve => {
    const dlg = $('#pickDlg'), sel = new Set(selected);
    $('#pickTitle').textContent = title;
    $('#pickSearch').value = '';
    let t;
    const render = async () => {
      const r = await api('/api/search?q=' + encodeURIComponent($('#pickSearch').value.trim()));
      $('#pickList').innerHTML = r.items.slice(0, 80).map(i => `<label class="pickrow"><input type="${multi ? 'checkbox' : 'radio'}" name="pick" value="${i.id}" ${sel.has(i.id) ? 'checked' : ''}>
        <span>${esc(i.name)} <small class="muted">${esc(i.category)} · ${qtyLabel(i)}</small></span></label>`).join('') || '<div class="empty">No parts found</div>';
      $$('#pickList input').forEach(c => c.onchange = () => { if (!multi) sel.clear(); c.checked ? sel.add(c.value) : sel.delete(c.value); });
    };
    $('#pickSearch').oninput = () => { clearTimeout(t); t = setTimeout(render, 150); };
    dlg.onclose = () => resolve(dlg.returnValue === 'ok' ? [...sel] : null);
    dlg.returnValue = '';
    render(); dlg.showModal();
  });
}

// ---- shared data (categories, locations, projects names)
const META = { categories: [], locations: [] };
async function loadMeta() {
  const m = await api('/api/meta');
  Object.assign(META, m);
  $('#stats').innerHTML = `${m.count} part types · ${m.units} pieces` + (m.review ? ` · <a href="#/inventory?review=1">⚠ ${m.review} to verify</a>` : '') + (m.low ? ` · <a href="#/inventory?low=1">📉 ${m.low} low</a>` : '');
  $('#catList').innerHTML = m.categories.map(c => `<option value="${esc(c)}">`).join('');
  $('#locList').innerHTML = m.locations.map(c => `<option value="${esc(c)}">`).join('');
  return m;
}
