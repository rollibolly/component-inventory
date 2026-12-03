// Projects + "What can I build?"
let editingProj = null, projPhoto = null;
const STATUS = { idea: '💡 Idea', planned: '📝 Planned', in_progress: '🔧 In progress', done: '✅ Done' };
const statusSel = (p, cls = '') => `<select class="status s-${p.status} ${cls}" data-st="${p.id}" onclick="event.stopPropagation()">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${p.status === k ? 'selected' : ''}>${v}</option>`).join('')}</select>`;
function bindStatus(root) {
  $$('select[data-st]', root).forEach(s => s.onchange = async () => {
    await api('/api/projects/' + s.dataset.st, 'PUT', { status: s.value });
    toast(s.value === 'in_progress' ? 'Parts reserved for this project' : 'Status updated');
    if (!$('#tab-build').hidden) loadAnalysis(); else loadProjects();
    loadMeta();
  });
}
const reqLabel = r => r.query || (r.matches?.[0]?.name ?? 'exact parts');

// ---------- what can I build
async function loadAnalysis() {
  let list = await api('/api/analysis');
  if ($('#hideDone').checked) list = list.filter(p => p.status !== 'done');
  if (!list.length) { $('#analysis').innerHTML = '<div class="empty">No projects yet. Add some under “Projects”.</div>'; return; }
  $('#analysis').innerHTML = list.map(p => {
    const pct = p.total ? Math.round(100 * p.covered / p.total) : 0;
    const badge = p.can_build ? '<span class="badge ok">✅ Ready to build</span>' : pct > 0 ? `<span class="badge part">${p.covered}/${p.total} covered</span>` : '<span class="badge no">Missing parts</span>';
    return `<div class="card" data-p="${p.id}">
      ${p.photo ? `<img class="pphoto zoomable" src="/photos/${esc(p.photo)}" alt="">` : ''}
      <div class="phead"><h3>${esc(p.name)}</h3>${badge}</div>
      <div class="muted">${esc(p.description)} ${p.difficulty ? '· ' + esc(p.difficulty) : ''}</div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <ul class="reqs">${p.requirements.map((r, n) => {
        const okk = r.have >= r.qty;
        const near = (r.near || []).map(m => `<button type="button" class="linkbtn" data-near="${m.id}" data-req="${n}" title="Use this part for this requirement">use ${esc(m.name)} (${m.quantity})</button>`).join(' ');
        return `<li><span class="${okk ? 'ok-i' : r.optional ? 'opt-i' : 'bad-i'}">${okk ? '✔' : r.optional ? '○' : '✘'}</span>
          <span>${esc(reqLabel(r))} <small>${r.have}/${r.qty}${r.optional ? ' · optional' : ''}${r.note ? ' · ' + esc(r.note) : ''}${r.matches.length ? ' · ' + r.matches.map(m => esc(m.name)).join(', ') : ''}</small>
          ${near ? `<div class="near">Maybe: ${near}</div>` : ''}</span></li>`;
      }).join('')}</ul>
      ${p.steps?.length ? `<div class="muted">Steps: ${p.steps.filter(s => s.done).length}/${p.steps.length} done</div>` : ''}
      <div class="pactions">${statusSel(p)}<span class="spacer"></span>
        ${!p.can_build ? `<button data-shop="${p.id}">🛒 Shopping list</button>` : ''}
        <button data-edit="${p.id}">Open</button></div>
    </div>`;
  }).join('');
  bindStatus($('#analysis'));
  $$('#analysis [data-edit]').forEach(b => b.onclick = async () => openProject((await api('/api/projects')).find(x => x.id === b.dataset.edit)));
  $$('#analysis [data-shop]').forEach(b => b.onclick = () => { localStorage.shopSel = JSON.stringify([b.dataset.shop]); location.hash = '#/shopping'; });
  $$('#analysis img.zoomable').forEach(im => im.onclick = () => openLightbox(im.src, 'Project'));
  $$('#analysis [data-near]').forEach(b => b.onclick = async () => {
    const pid = b.closest('.card').dataset.p;
    const proj = (await api('/api/projects')).find(x => x.id === pid);
    const r = proj.requirements[+b.dataset.req];
    const cur = (r.items?.length ? r.items : (list.find(x => x.id === pid).requirements[+b.dataset.req].matches.map(m => m.id)));
    r.items = [...new Set([...cur, b.dataset.near])];
    await api('/api/projects/' + pid, 'PUT', { requirements: proj.requirements });
    toast('Requirement updated'); loadAnalysis();
  });
}
$('#hideDone').onchange = loadAnalysis;

// ---------- projects list
async function loadProjects() {
  const list = await api('/api/analysis');
  $('#projectList').innerHTML = list.length ? list.map(p => `
    <div class="card click" data-id="${p.id}">
      ${p.photo ? `<img class="pphoto" src="/photos/${esc(p.photo)}" alt="">` : ''}
      <div class="phead"><h3>${esc(p.name)}</h3>${statusSel(p)}</div>
      <div class="muted">${esc(p.description)}</div>
      ${p.steps?.length ? `<div class="bar"><i style="width:${100 * p.steps.filter(s => s.done).length / p.steps.length}%"></i></div><div class="muted">${p.steps.filter(s => s.done).length}/${p.steps.length} steps</div>` : ''}
      <div class="specs">${p.requirements.map(r => `<span class="tag ${r.have >= r.qty ? '' : r.optional ? '' : 'miss'}">${r.qty}× ${esc(reqLabel(r))}</span>`).join('')}</div></div>`).join('')
    : '<div class="empty">No projects yet.</div>';
  bindStatus($('#projectList'));
  $$('#projectList .card').forEach(c => c.onclick = () => openProject(list.find(p => p.id === c.dataset.id)));
}

// ---------- project dialog
function reqRow(r = { query: '', qty: 1 }) {
  const d = document.createElement('div'); d.className = 'reqRow';
  d.dataset.items = JSON.stringify(r.items || []);
  d.innerHTML = `<input class="rq" placeholder="keywords, e.g. servo | motor" value="${esc(r.query)}"><input class="rn" type="number" min="1" value="${r.qty}">
    <label><input type="checkbox" class="ro" ${r.optional ? 'checked' : ''}> opt.</label>
    <button type="button" class="ghost pick" title="Pick exact parts"></button><button type="button" class="ghost rx" title="Remove">✕</button>
    <input class="rnote" placeholder="note (optional)" value="${esc(r.note || '')}">`;
  const upd = () => { $('.pick', d).textContent = '🎯' + (JSON.parse(d.dataset.items).length || ''); };
  upd();
  $('.pick', d).onclick = async () => {
    const ids = await pickItems({ multi: true, selected: JSON.parse(d.dataset.items), title: 'Which exact parts count for this requirement?' });
    if (ids) { d.dataset.items = JSON.stringify(ids); upd(); }
  };
  $('.rx', d).onclick = () => d.remove();
  $('#reqs').appendChild(d);
}
function stepRow(s = { text: '', done: false }) {
  const d = document.createElement('div'); d.className = 'stepRow';
  d.innerHTML = `<input type="checkbox" ${s.done ? 'checked' : ''}><input placeholder="Step…" value="${esc(s.text)}"><button type="button" class="ghost">✕</button>`;
  $('button', d).onclick = () => d.remove();
  $('#steps').appendChild(d);
}
function openProject(p) {
  editingProj = p; projPhoto = null; const f = $('#projForm');
  $('#projTitle').textContent = p ? 'Edit project' : 'New project';
  $('#projDelete').hidden = !p;
  f.name.value = p?.name ?? ''; f.description.value = p?.description ?? ''; f.difficulty.value = p?.difficulty || 'Beginner';
  f.url.value = p?.url ?? ''; f.status.value = p?.status || 'idea'; f.notes.value = p?.notes ?? '';
  const pp = $('#projPhotoPrev'); pp.hidden = !p?.photo; if (p?.photo) pp.src = '/photos/' + p.photo;
  $('#reqs').innerHTML = ''; (p?.requirements?.length ? p.requirements : [undefined]).forEach(r => reqRow(r));
  $('#steps').innerHTML = ''; (p?.steps || []).forEach(s => stepRow(s));
  $('#projDlg').showModal();
}
$('#addProject').onclick = () => openProject(null);
$('#addReq').onclick = () => reqRow();
$('#addStep').onclick = () => stepRow();
$('#projPhotoPrev').onclick = () => openLightbox($('#projPhotoPrev').src, editingProj?.name || 'Project');
$('#projPhoto').onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  projPhoto = await fileToJpeg(file); const p = $('#projPhotoPrev'); p.src = projPhoto.url; p.hidden = false;
};
$('#projForm').addEventListener('submit', async e => {
  if (e.submitter?.value !== 'ok') return;
  const f = e.target;
  const requirements = $$('.reqRow').map(d => ({ query: $('.rq', d).value, qty: +$('.rn', d).value || 1, optional: $('.ro', d).checked, note: $('.rnote', d).value, items: JSON.parse(d.dataset.items) }));
  const steps = $$('.stepRow').map(d => { const [c, t] = $$('input', d); return { text: t.value, done: c.checked }; });
  const body = { name: f.name.value, description: f.description.value, difficulty: f.difficulty.value, url: f.url.value, status: f.status.value, notes: f.notes.value, requirements, steps };
  const saved = editingProj ? await api('/api/projects/' + editingProj.id, 'PUT', body) : await api('/api/projects', 'POST', body);
  if (projPhoto) await api(`/api/projects/${saved.id}/photo`, 'POST', { filename: projPhoto.filename, data: projPhoto.data });
  toast('Saved'); loadMeta();
  if (!$('#tab-build').hidden) loadAnalysis(); else loadProjects();
});
$('#projDelete').onclick = async () => {
  if (!confirm(`Delete “${editingProj.name}”? (You can undo this under History.)`)) return;
  await api('/api/projects/' + editingProj.id, 'DELETE'); $('#projDlg').close(); toast('Deleted');
  if (!$('#tab-build').hidden) loadAnalysis(); else loadProjects();
};
