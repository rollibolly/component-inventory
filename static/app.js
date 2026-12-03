// Router + start-up. Hash forms: #/tab?params  |  #item=<id>  |  #loc=<path>  (the last two come from QR labels)
const TABS = { home: refreshHome, inventory: null, build: () => loadAnalysis(), projects: () => loadProjects(), shopping: loadShopping, locations: loadLocations, history: loadHistory, tools: loadTools };

async function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith('item=')) {
    const it = (await api('/api/search?q=')).items.find(i => i.id === h.slice(5));
    history.replaceState(null, '', '#/inventory'); show('inventory');
    if (it) openItem(it); else toast('That part no longer exists');
    return;
  }
  if (h.startsWith('loc=')) { location.hash = '#/inventory?location=' + encodeURIComponent(h.slice(4)); return; }
  const [path, qs = ''] = h.replace(/^\//, '').split('?');
  const tab = TABS[path] !== undefined ? path : 'home';
  show(tab, Object.fromEntries(new URLSearchParams(qs)));
}
function show(tab, params) {
  $$('nav button').forEach(x => x.classList.toggle('active', x.dataset.tab === tab));
  $$('main > section').forEach(s => s.hidden = s.id !== 'tab-' + tab);
  if (tab === 'inventory') { if (params) applyParams(params); refreshInventoryChrome(); loadItems(); }
  else if (TABS[tab]) TABS[tab]();
}
$$('nav button').forEach(b => b.onclick = () => { const t = '#/' + b.dataset.tab; if (location.hash === t) route(); else location.hash = t; });
window.addEventListener('hashchange', route);
syncControls();
loadMeta();
route();
