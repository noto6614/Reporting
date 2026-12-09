'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const STATUS = {'Belum Mulai': ['', '○'], 'On Progress': ['run', '▶'], 'Selesai': ['ok', '✓'], 'Tertunda': ['warn', 'Ⅱ']};
const PRIORITY = ['Tinggi', 'Sedang', 'Rendah'];
let S = {settings: {}, projects: [], tasks: []}, filter = '', draft = null, original = '', busy = 0, slide = 0, slides = [];

/* ---------- Bantuan ---------- */
async function api(method, url, body) {
  const opt = {method, headers: {'X-Report': '1'}};
  if (body instanceof Blob) { opt.body = body; opt.headers['Content-Type'] = 'application/octet-stream'; }
  else if (body) { opt.body = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
  let r;
  try { r = await fetch(url, opt); }
  catch { throw Error('Tidak bisa terhubung ke server. Periksa koneksi internet, lalu coba lagi.'); }
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && url !== '/api/login') { showLogin(); throw Error('Masukkan PIN untuk melanjutkan.'); }
  if (!r.ok) throw Error(data.error || `Permintaan gagal (kode ${r.status}).`);
  return data;
}

/* ---------- Login ---------- */
// Tampil di atas form lain, supaya isian yang belum disimpan tidak hilang
function showLogin() {
  const l = $('login');
  if (l.open) return;
  l.innerHTML = `<form class="login-form"><h1>Masukkan PIN</h1><p>Cukup sekali per perangkat.</p><p class="late" role="alert" id="loginMsg"></p>
    <input name="pin" type="password" autocomplete="current-password" required autofocus aria-label="PIN"><button class="btn">Masuk</button></form>`;
  l.showModal();
}
$('login').addEventListener('cancel', e => e.preventDefault());
$('login').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, b = f.querySelector('button');
  b.disabled = true;
  try {
    await api('POST', '/api/login', {pin: f.pin.value});
    $('login').close();
    await load();
  } catch (err) { $('loginMsg').textContent = err.message; f.pin.select(); }
  finally { b.disabled = false; }
});

/* ---------- Foto ---------- */
// Foto dikecilkan di browser (maks. 1920 px, JPG) supaya cepat diunggah dan muat di batas 4,5 MB Vercel
async function toJpeg(file) {
  let img;
  try { img = await createImageBitmap(file, {imageOrientation: 'from-image'}); }
  catch { throw Error('File ini tidak bisa dibaca sebagai foto. Gunakan JPG, PNG, atau WEBP.'); }
  const k = Math.min(1, 1920 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  img.close?.();
  for (const q of [0.88, 0.75, 0.6]) {
    const b = await new Promise(ok => c.toBlob(ok, 'image/jpeg', q));
    if (b && b.size < 3.9e6) return b;
  }
  throw Error('Ukuran foto terlalu besar.');
}
const uploadPhoto = async file => (await api('POST', '/api/photos', await toJpeg(file))).file;
let toastTimer;
function toast(msg, err, undo) {
  const t = $('toast');
  if (t.matches(':popover-open')) t.hidePopover();
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : '');
  if (undo) { const b = document.createElement('button'); b.textContent = 'Batalkan'; b.onclick = undo; t.append(b); }
  t.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.matches(':popover-open') && t.hidePopover(), undo || err ? 8000 : 3000);
}
const attempt = fn => fn().catch(e => toast(e.message, true));
const midnight = () => new Date(new Date().setHours(0, 0, 0, 0));
const fmt = d => d ? new Date(d + 'T00:00').toLocaleDateString('id-ID', {day: 'numeric', month: 'short', year: 'numeric'}) : 'Belum diisi';
const daysLeft = p => p.due && p.status !== 'Selesai' ? Math.round((new Date(p.due + 'T00:00') - midnight()) / 864e5) : null;
const isLate = p => daysLeft(p) !== null && daysLeft(p) < 0;
const average = ps => ps.length ? Math.round(ps.reduce((a, p) => a + p.progress, 0) / ps.length) : 0;
const byId = id => S.projects.find(p => p.id === +id);
const tag = p => isLate(p) ? '<span class="tag bad">! Terlambat</span>'
  : `<span class="tag ${STATUS[p.status][0]}">${STATUS[p.status][1]} ${p.status}</span>`;
const one = v => `<div class="seg"><i style="--v:${v}%"></i></div>`;
const seg = p => !p.lines.length ? one(p.progress)
  : `<div class="seg">${p.lines.map(l => `<i style="--v:${l.progress}%" title="${esc([l.area, l.line].filter(Boolean).join(' '))}: ${l.progress}%"></i>`).join('')}</div>`;
const due = p => `<span class="${isLate(p) ? 'late' : ''}">${fmt(p.due)}</span>`;
const facts = list => `<dl class="facts">${list.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
const lineTable = p => `<div class="scroll"><table><thead><tr><th>Area</th><th>Line</th><th>Progress</th><th>PIC</th><th>Kendala / keterangan</th></tr></thead><tbody>
  ${p.lines.map(l => `<tr><td>${esc(l.area)}</td><td><b>${esc(l.line)}</b></td><td><div class="lp">${one(l.progress)}<b>${l.progress}%</b></div></td><td>${esc(l.pic)}</td><td>${esc(l.problem)}</td></tr>`).join('')}</tbody></table></div>`;
const block = (title, value) => value ? `<section><h3>${title}</h3><p class="text">${esc(value)}</p></section>` : '';

/* ---------- Halaman utama ---------- */
async function load() { S = await api('GET', '/api/state'); render(); }

function render() {
  const ps = S.projects;
  $('title').textContent = document.title = S.settings.title;
  $('subtitle').textContent = S.settings.subtitle;
  const count = {'': ps.length, late: ps.filter(isLate).length};
  for (const s in STATUS) count[s] = ps.filter(p => p.status === s).length;
  $('headline').innerHTML = `<div class="overall"><div class="ring"><svg viewBox="0 0 136 136" aria-hidden="true"><circle cx="68" cy="68" r="60"/>${average(ps) ? `<circle cx="68" cy="68" r="60" pathLength="100" stroke-dasharray="${average(ps)} 100"/>` : ''}</svg><b>${average(ps)}<small>%</small></b></div><span>rata-rata progress semua project</span></div>
    <div class="counts">${[['', 'Semua'], ...Object.keys(STATUS).map(s => [s, s]), ['late', 'Terlambat']].map(([k, l]) =>
      `<button data-act="filter" data-k="${k}" aria-pressed="${filter === k}"><b>${count[k]}</b><span>${l}</span></button>`).join('')}</div>`;
  $('progress').innerHTML = ps.map(p => `<button class="prow" data-act="open" data-id="${p.id}">
      <span><strong>${esc(p.name)}</strong><small>${p.lines.length ? p.lines.length + ' line' : esc(p.category)}</small></span>${seg(p)}<span class="pct">${p.progress}%</span></button>`).join('')
    || '<p class="quiet">Belum ada project.</p>';
  renderAttention();
  const pics = [...new Set(ps.map(p => p.pic).filter(Boolean))].sort(), cur = $('fpic').value;
  $('fpic').innerHTML = '<option value="">Semua PIC</option>' + pics.map(x => `<option>${esc(x)}</option>`).join('');
  $('fpic').value = pics.includes(cur) ? cur : '';
  renderCards();
  renderTasks();
}

function renderAttention() {
  const out = [], ps = S.projects.filter(p => p.status !== 'Selesai');
  const row = (p, cls, label, msg) => `<button class="note" data-act="open" data-id="${p.id}"><span class="tag ${cls}">${label}</span><p>${esc(msg)}</p><small>${esc(p.name)}</small></button>`;
  ps.filter(p => daysLeft(p) !== null && daysLeft(p) <= 14).sort((a, b) => daysLeft(a) - daysLeft(b)).forEach(p => {
    const d = daysLeft(p);
    out.push(d < 0 ? row(p, 'bad', '! Terlambat', `Lewat ${-d} hari dari due date`)
      : row(p, 'warn', 'Due date', d ? `Tinggal ${d} hari lagi` : 'Jatuh tempo hari ini'));
  });
  ps.forEach(p => {
    const same = new Map();   // kendala yang sama di banyak line digabung
    if (p.problem) same.set(p.problem, []);
    p.lines.filter(l => l.problem && l.progress < 100).forEach(l => same.set(l.problem, [...(same.get(l.problem) || []), l.line || l.area]));
    same.forEach((ls, msg) => out.push(row(p, 'run', ls.length > 3 ? `${ls.length} line` : esc(ls.filter(Boolean).join(', ')) || 'Kendala', msg)));
  });
  const noPic = ps.filter(p => !p.pic).length, noDue = ps.filter(p => !p.due).length;
  const missing = [noPic && `${noPic} project belum punya PIC`, noDue && `${noDue} project belum punya due date`].filter(Boolean);
  $('attention').innerHTML = out.join('') + (missing.length ? `<p class="quiet">${missing.join('. ')}.</p>` : '')
    || '<p class="quiet">Tidak ada kendala atau due date yang mendesak.</p>';
}

function renderCards() {
  const q = $('q').value.trim().toLowerCase(), pic = $('fpic').value;
  const list = S.projects.filter(p => (!filter || (filter === 'late' ? isLate(p) : p.status === filter)) && (!pic || p.pic === pic)
    && (!q || [p.name, p.category, p.pic, p.description, p.problem, p.action, ...p.lines.flatMap(l => [l.area, l.line, l.pic, l.problem])].join(' ').toLowerCase().includes(q)));
  const sorts = {id: (a, b) => a.id - b.id, due: (a, b) => (a.due || '9999').localeCompare(b.due || '9999'), low: (a, b) => a.progress - b.progress,
    high: (a, b) => b.progress - a.progress, priority: (a, b) => PRIORITY.indexOf(a.priority) - PRIORITY.indexOf(b.priority)};
  list.sort(sorts[$('sort').value]);
  $('cards').innerHTML = list.map(p => `<button class="card" data-act="open" data-id="${p.id}">
    <div class="cover">${p.photos.length ? `<img src="/foto/${p.photos[0].file}" alt="">` : 'Belum ada foto'}${tag(p)}${p.photos.length > 1 ? `<span class="n">${p.photos.length} foto</span>` : ''}</div>
    <div class="body"><div><span class="cat">${esc(p.category)}</span><h3>${esc(p.name)}</h3></div>
      <div class="meter">${seg(p)}<span class="pct">${p.progress}%</span></div>
      <div class="facts"><div><span>PIC</span><b>${esc(p.pic) || 'Belum diisi'}</b></div><div><span>Due date</span><b class="${isLate(p) ? 'late' : ''}">${fmt(p.due)}</b></div></div>
    </div></button>`).join('') || (S.projects.length
    ? '<div class="empty"><h3>Tidak ada project yang cocok</h3><p>Ubah kata pencarian atau filternya.</p><button class="btn line" data-act="reset">Hapus filter</button></div>'
    : '<div class="empty"><h3>Belum ada project</h3><p>Tambahkan project pertama untuk mulai membuat report.</p><button class="btn" data-act="new">Tambah project</button></div>');
}

/* ---------- Detail ---------- */
function openDetail(id) {
  const p = byId(id), d = $('detail');
  const when = at => new Date(at).toLocaleString('id-ID', {day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'});
  d.innerHTML = `<div class="dhead"><div><span>${esc(p.category)}</span><h2>${esc(p.name)}</h2></div><button class="btn ghost" data-act="close">Tutup</button></div>
  <div class="dbody">
    <div class="big"><b>${p.progress}%</b>${seg(p)}</div>
    ${facts([['Status', tag(p)], ['PIC', esc(p.pic) || 'Belum diisi'], ['Mulai', fmt(p.start)], ['Due date', due(p)], ['Prioritas', p.priority]])}
    ${p.photos.length ? `<section class="gallery">${p.photos.map((f, i) => `<button data-act="zoom" data-id="${p.id}" data-i="${i}"><img src="/foto/${f.file}" alt="${esc(f.caption) || 'Foto project'}">${esc(f.caption)}</button>`).join('')}</section>` : ''}
    ${block('Keterangan', p.description)}${block('Kendala', p.problem)}${block('Tindak lanjut', p.action)}
    ${p.lines.length ? `<section><h3>Progress per line</h3>${lineTable(p)}</section>` : ''}
    ${block('Expected impact', p.impact)}
    <section><h3>Riwayat update</h3><ul class="log">${p.log.map(l => `<li><time>${when(l.at)}</time><b>${l.progress}%</b><span>${esc(l.status)}${l.note ? ': ' + esc(l.note) : ''}</span></li>`).join('')}</ul></section>
  </div>
  <div class="dfoot"><button class="btn danger" data-act="delete" data-id="${p.id}">Hapus project</button><button class="btn" data-act="edit" data-id="${p.id}">Edit / update progress</button></div>`;
  if (!d.open) d.showModal();
  d.scrollTop = 0;
}

/* ---------- Form ---------- */
const blankLine = () => ({area: draft.lines.at(-1)?.area || '', line: '', progress: 0, pic: '', problem: ''});
function openEditor(p) {
  draft = structuredClone(p || {name: '', category: '', description: '', impact: '', status: 'Belum Mulai', priority: 'Sedang', progress: 0, pic: '', start: '', due: '', problem: '', action: '', photos: [], lines: []});
  delete draft.log; draft.note = '';
  const f = (k, label, cls, attr = '') => `<label class="${cls}">${label}<input data-f="${k}" value="${esc(draft[k])}" ${attr}></label>`;
  const area = (k, label) => `<label class="c6">${label}<textarea data-f="${k}">${esc(draft[k])}</textarea></label>`;
  const sel = (k, label, opts) => `<label class="c3">${label}<select data-f="${k}">${opts.map(o => `<option ${o === draft[k] ? 'selected' : ''}>${o}</option>`).join('')}</select></label>`;
  const options = key => [...new Set(S.projects.map(x => x[key]).filter(Boolean))].map(x => `<option value="${esc(x)}">`).join('');
  $('editor').innerHTML = `<form novalidate><div class="dhead"><div><h2>${p ? 'Edit project' : 'Tambah project'}</h2></div><button type="button" class="btn ghost" data-act="close">Batal</button></div>
  <div class="dbody">
    <div class="form">
      ${f('name', 'Nama project', 'c8', 'maxlength="200"')}${f('category', 'Kategori', 'c4', 'list="cats"')}
      ${sel('status', 'Status', Object.keys(STATUS))}${sel('priority', 'Prioritas', PRIORITY)}${f('start', 'Tanggal mulai', 'c3', 'type="date"')}${f('due', 'Due date', 'c3', 'type="date"')}
      ${f('pic', 'PIC / penanggung jawab', 'c4', 'list="pics"')}
      <div class="c8" id="progressField"></div>
      ${area('description', 'Keterangan')}${area('impact', 'Expected impact')}${area('problem', 'Kendala')}${area('action', 'Tindak lanjut')}
      <datalist id="cats">${options('category')}</datalist><datalist id="pics">${options('pic')}</datalist>
    </div>
    <section><h3>Foto</h3><label class="drop" id="drop"><input type="file" id="files" accept="image/*" multiple><strong>Pilih foto</strong><span class="hint">atau tarik foto ke sini, atau tempel dengan Ctrl+V</span></label><div class="eph" id="eph"></div></section>
    <section><h3>Progress per line</h3><p class="hint">Opsional. Kalau diisi, progress project dihitung otomatis dari rata-rata line.</p><div class="scroll" id="elines"></div><button type="button" class="btn line" data-act="addline" style="margin-top:8px">Tambah line</button></section>
    <div class="form"><label class="c12">Catatan update<input data-f="note" placeholder="Contoh: pemasangan kamera selesai. Tersimpan di riwayat update."></label></div>
  </div>
  <div class="dfoot"><button type="button" class="btn line" data-act="close">Batal</button><button class="btn" id="save">Simpan</button></div></form>`;
  drawPhotos(); drawLines();
  original = JSON.stringify(draft);
  $('editor').showModal();
  $('editor').querySelector('[data-f=name]').focus();
  $('editor').scrollTop = 0;
}
function drawProgress() {
  const n = draft.lines.length;
  if (n) draft.progress = draft.lines.every(l => l.progress >= 100) ? 100 : Math.min(99, Math.round(draft.lines.reduce((a, l) => a + l.progress, 0) / n));
  $('progressField').innerHTML = n
    ? `<label>Progress<span class="hint"><b class="pct">${draft.progress}%</b> rata-rata dari ${n} line</span></label>`
    : `<label for="pnum">Progress (%)</label><div class="range"><input type="range" data-f="progress" value="${draft.progress}" aria-label="Geser progress"><input type="number" id="pnum" data-f="progress" min="0" max="100" value="${draft.progress}"></div>`;
}
function drawPhotos() {
  $('eph').innerHTML = draft.photos.map((p, i) => `<div><img src="/foto/${p.file}" alt=""><input data-cap="${i}" value="${esc(p.caption)}" placeholder="Keterangan foto" aria-label="Keterangan foto">
    <div><button type="button" class="mini" data-act="cover" data-i="${i}" ${i ? '' : 'disabled'}>${i ? 'Jadikan sampul' : 'Foto sampul'}</button><button type="button" class="mini del" data-act="delphoto" data-i="${i}">Hapus</button></div></div>`).join('');
}
function drawLines() {
  const c = (l, i, k, label, attr = '') => `<td><input data-line="${i}" data-k="${k}" value="${esc(l[k])}" aria-label="${label}" ${attr}></td>`;
  $('elines').innerHTML = draft.lines.length ? `<table class="lines"><thead><tr><th>Area</th><th>Line</th><th>%</th><th>PIC</th><th>Kendala / keterangan</th><th></th></tr></thead><tbody>${draft.lines.map((l, i) =>
    `<tr>${c(l, i, 'area', 'Area')}${c(l, i, 'line', 'Line')}${c(l, i, 'progress', 'Persentase', 'type="number" min="0" max="100"')}${c(l, i, 'pic', 'PIC')}${c(l, i, 'problem', 'Kendala', 'class="wide"')}<td><button type="button" class="mini del" data-act="delline" data-i="${i}">Hapus</button></td></tr>`).join('')}</tbody></table>` : '';
  drawProgress();
}
function setStatus(s) { draft.status = s; $('editor').querySelector('[data-f=status]').value = s; }
// Status mengikuti progress supaya tidak saling bertentangan
function syncStatus() {
  const v = draft.progress;
  if (v >= 100) setStatus('Selesai');
  else if (draft.status === 'Selesai' || (v > 0 && draft.status === 'Belum Mulai')) setStatus(v > 0 ? 'On Progress' : 'Belum Mulai');
}
async function addPhotos(files) {
  const target = draft;
  busy++; $('save').disabled = true;
  for (const file of files) {
    try {
      const name = await uploadPhoto(file);
      target.photos.push({file: name, caption: ''});
      if (draft === target) drawPhotos();
    } catch (e) { toast(`${file.name}: ${e.message}`, true); }
  }
  busy--;
  if (!busy) $('save').disabled = false;
}
const clamp = v => Math.max(0, Math.min(100, Math.round(+v) || 0));
$('editor').addEventListener('input', e => {
  const t = e.target, d = t.dataset;
  if (d.f === 'progress') {
    draft.progress = clamp(t.value);
    $('editor').querySelectorAll('[data-f=progress]').forEach(x => { if (x !== t) x.value = draft.progress; });
    syncStatus();
  } else if (d.f) {
    draft[d.f] = t.value;
    if (d.f === 'status' && t.value === 'Selesai') {
      if (!draft.lines.length) { draft.progress = 100; drawProgress(); }
      else if (draft.progress < 100) toast('Masih ada line yang belum 100%. Ubah persentase line dulu.', true);
    }
  } else if (d.cap) draft.photos[d.cap].caption = t.value;
  else if (d.line) {
    draft.lines[d.line][d.k] = d.k === 'progress' ? clamp(t.value) : t.value;
    if (d.k === 'progress') { drawProgress(); syncStatus(); }
  }
});
$('editor').addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'files') { addPhotos([...t.files]); t.value = ''; }
  else if (t.type === 'number') t.value = clamp(t.value);
});
$('editor').addEventListener('paste', e => {
  const f = [...e.clipboardData.files].filter(x => x.type.startsWith('image/'));
  if (f.length) { e.preventDefault(); addPhotos(f); }
});
for (const ev of ['dragover', 'dragleave', 'drop']) $('editor').addEventListener(ev, e => {
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  $('drop').classList.toggle('over', ev === 'dragover');
  if (ev === 'drop') addPhotos([...e.dataTransfer.files]);
});
$('editor').addEventListener('submit', e => {
  e.preventDefault();
  if (busy) return;
  if (!draft.name.trim()) { toast('Nama project wajib diisi.', true); $('editor').querySelector('[data-f=name]').focus(); return; }
  $('save').disabled = true;
  attempt(async () => {
    const p = await api(draft.id ? 'PUT' : 'POST', '/api/projects' + (draft.id ? '/' + draft.id : ''), draft);
    $('editor').close();
    await load();
    if ($('detail').open) openDetail(p.id);
    toast('Project tersimpan');
  }).finally(() => { $('save').disabled = false; });
});
const dirty = () => ($('editor').open && JSON.stringify(draft) !== original) || ($('task').open && taskData() !== taskOriginal);
function closeDialog(d) {
  if (['editor', 'task'].includes(d.id) && (busy || dirty()) && !confirm('Perubahan belum disimpan. Tutup form ini?')) return;
  d.close();
}
for (const d of document.querySelectorAll('dialog:not(#login)')) {
  d.addEventListener('cancel', e => { if (e.target === d) { e.preventDefault(); closeDialog(d); } });
  if (!['editor', 'task'].includes(d.id)) d.addEventListener('mousedown', e => { if (e.target === d) closeDialog(d); });
}
addEventListener('beforeunload', e => { if (dirty()) e.preventDefault(); });

/* ---------- Kerjaan singkat ---------- */
let taskId = null, taskOriginal = '', shots = {before: [], after: []};
const SIDES = {before: 'Before', after: 'After'};
const taskData = () => JSON.stringify({...Object.fromEntries(new FormData($('task').querySelector('form'))), ...shots});
function drawShots() {
  for (const k in SIDES) $('shots-' + k).innerHTML = shots[k].map((f, i) => `<div><button type="button" data-act="zoomshot" data-file="${f}"><img src="/foto/${f}" alt="Foto ${SIDES[k]}, ketuk untuk memperbesar"></button><button type="button" class="mini del" data-act="delshot" data-k="${k}" data-i="${i}">Hapus foto</button></div>`).join('');
}
async function addShots(side, files) {
  if (!files.length) return;
  const target = shots;
  busy++; $('saveTask').disabled = true; $('saveTask').textContent = 'Mengunggah foto...';
  for (const file of files) {
    try {
      target[side].push(await uploadPhoto(file));
      if (shots === target) drawShots();
    } catch (err) { toast(err.message, true); }
  }
  busy--;
  if (!busy) { $('saveTask').disabled = false; $('saveTask').textContent = 'Simpan'; }
}
$('task').addEventListener('change', e => {
  const side = e.target.dataset.shot;
  if (!side) return;
  const files = [...e.target.files];
  e.target.value = '';
  addShots(side, files);
});
// Tempel screenshot (Ctrl+V) ke kotak yang sedang dipilih: klik kotak Before/After dulu
let pasteSide = 'before';
function setPasteSide(side) {
  pasteSide = side;
  $('task').querySelectorAll('[data-drop]').forEach(z => z.classList.toggle('target', z.dataset.drop === side));
}
$('task').addEventListener('pointerdown', e => { const z = e.target.closest?.('[data-drop]'); if (z) setPasteSide(z.dataset.drop); });
$('task').addEventListener('focusin', e => { const z = e.target.closest?.('[data-drop]'); if (z) setPasteSide(z.dataset.drop); });
$('task').addEventListener('paste', e => {
  const f = [...e.clipboardData.files].filter(x => x.type.startsWith('image/'));
  if (!f.length) return;
  e.preventDefault();
  addShots(pasteSide, f);
  toast(`Foto ditempel ke ${SIDES[pasteSide]}`);
});
async function pasteFromClipboard(side) {
  setPasteSide(side);
  if (!navigator.clipboard?.read) { toast('Klik kotak ini lalu tekan Ctrl+V untuk menempel foto.'); return; }
  try {
    const files = [];
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find(t => t.startsWith('image/'));
      if (type) files.push(new File([await item.getType(type)], 'tempel.' + type.split('/')[1], {type}));
    }
    if (files.length) addShots(side, files);
    else toast('Clipboard tidak berisi gambar. Screenshot dulu, lalu coba lagi.', true);
  } catch { toast('Browser menolak akses clipboard. Klik kotak ini lalu tekan Ctrl+V.', true); }
}
for (const ev of ['dragover', 'dragleave', 'drop']) $('task').addEventListener(ev, e => {
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();   // foto yang meleset dari kotak tidak boleh menutup form
  const zone = e.target.closest?.('[data-drop]');
  $('task').querySelectorAll('[data-drop]').forEach(z => z.classList.toggle('over', ev === 'dragover' && z === zone));
  if (ev === 'dragover') e.dataTransfer.dropEffect = zone ? 'copy' : 'none';
  if (ev === 'drop' && zone) addShots(zone.dataset.drop, [...e.dataTransfer.files]);
});
$('tstatus').innerHTML = '<option value="">Semua status</option>' + Object.keys(STATUS).map(s => `<option>${s}</option>`).join('');
function taskCard(t, no) {
  const done = t.status === 'Selesai';
  return `<button class="card${done ? ' done' : ''}${no === 1 ? ' next' : ''}" data-act="edittask" data-id="${t.id}"><div class="body">
      <div class="thead">${no ? `<span class="qno" title="Urutan antrian">${no}</span>` : ''}${tag(t)}<span class="cat">${done ? `Selesai ${fmt(t.finished || t.created)}` : `Masuk ${fmt(t.created)}`}</span></div>
      ${no === 1 ? '<span class="now">Kerjakan sekarang</span>' : ''}<h3>${esc(t.name)}</h3>
      <div class="facts"><div><span>Yang request</span><b>${esc(t.requester) || 'Belum diisi'}</b></div><div><span>Yang mengerjakan</span><b>${esc(t.pic) || 'Belum diisi'}</b></div></div>
      ${t.before.length || t.after.length ? `<div class="ba">${Object.entries(SIDES).map(([k, label]) => `<div class="cover">${t[k].length ? `<img src="/foto/${t[k][0]}" alt="">` : 'Belum ada'}<span class="tag">${label}</span>${t[k].length > 1 ? `<span class="n">${t[k].length} foto</span>` : ''}</div>`).join('')}</div>` : ''}
      ${t.note ? `<div class="text">${esc(t.note)}</div>` : ''}</div></button>`;
}
// FIFO: yang masuk duluan dikerjakan duluan. Yang selesai pindah ke daftar terpisah.
function renderTasks() {
  const q = $('tq').value.trim().toLowerCase(), st = $('tstatus').value;
  const queue = S.tasks.filter(t => t.status !== 'Selesai').sort((a, b) => a.id - b.id);
  const done = S.tasks.filter(t => t.status === 'Selesai').sort((a, b) => (b.finished || b.created || '').localeCompare(a.finished || a.created || '') || b.id - a.id);
  $('taskCount').textContent = queue.length || '';
  const show = t => (!st || t.status === st) && (!q || [t.name, t.requester, t.pic, t.note].join(' ').toLowerCase().includes(q));
  const qShown = queue.map((t, i) => [t, i + 1]).filter(([t]) => show(t)), dShown = done.filter(show);
  const filtered = q || st;
  const head = (title, n, sub) => `<div class="qhead"><h2>${title}</h2><span class="count">${n}</span><span class="sub">${sub}</span></div>`;
  let html = '';
  if (!S.tasks.length) html = `<div class="cards"><div class="empty"><h3>Belum ada kerjaan singkat</h3><p>Catat request dari user di sini. Yang masuk duluan dikerjakan duluan.</p><button class="btn" data-act="newtask">Tambah kerjaan</button></div></div>`;
  else if (filtered && !qShown.length && !dShown.length) html = `<div class="cards"><div class="empty"><h3>Tidak ada kerjaan yang cocok</h3><p>Ubah kata pencarian atau pilih "Semua status".</p></div></div>`;
  else {
    if (!filtered || qShown.length) html += head('Antrian kerjaan', queue.length, 'Urut dari yang masuk paling dulu') + `<div class="cards">${qShown.map(([t, no]) => taskCard(t, no)).join('')
      || '<div class="empty"><h3>Semua kerjaan sudah selesai</h3><p>Request baru akan masuk ke urutan paling bawah antrian.</p><button class="btn" data-act="newtask">Tambah kerjaan</button></div>'}</div>`;
    if (dShown.length) html += head('Sudah selesai', done.length, 'Yang terakhir selesai di atas') + `<div class="cards">${dShown.map(t => taskCard(t)).join('')}</div>`;
  }
  $('tasks').innerHTML = html;
}
function openTask(t) {
  taskId = t?.id;
  t ||= {name: '', requester: '', pic: '', note: '', status: 'Belum Mulai', before: [], after: []};
  shots = {before: [...t.before], after: [...t.after]};
  const names = key => [...new Set([...S.tasks.map(x => x[key]), ...(key === 'pic' ? S.projects.map(x => x.pic) : [])].filter(Boolean))].map(x => `<option value="${esc(x)}">`).join('');
  $('task').innerHTML = `<form><div class="dhead"><div><h2>${taskId ? 'Edit kerjaan' : 'Tambah kerjaan'}</h2></div></div><div class="dbody" style="gap:16px">
    <label>Kerjaannya apa<input name="name" required maxlength="200" value="${esc(t.name)}"></label>
    <label>Yang request<input name="requester" maxlength="200" list="treq" autocomplete="off" value="${esc(t.requester)}"></label>
    <label>Yang mengerjakan (PIC)<input name="pic" maxlength="200" list="tpic" autocomplete="off" value="${esc(t.pic)}"></label>
    <label>Status<select name="status">${Object.keys(STATUS).map(s => `<option ${s === t.status ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
    <label>Keterangan<textarea name="note" maxlength="4000">${esc(t.note)}</textarea></label>
    ${Object.entries(SIDES).map(([k, label]) => `<section class="dropzone" data-drop="${k}" tabindex="-1"><h3>Foto ${label}</h3><p class="hint">Tarik foto ke kotak ini, klik Pilih foto, atau klik kotak ini lalu tekan Ctrl+V untuk menempel screenshot.</p><div class="pick"><button type="button" class="btn line" data-act="pasteshot" data-k="${k}">Tempel</button><label class="btn line cam">Ambil foto<input type="file" data-shot="${k}" accept="image/*" capture="environment"></label><label class="btn line">Pilih foto<input type="file" data-shot="${k}" accept="image/jpeg,image/png,image/webp" multiple></label></div><div class="snaps" id="shots-${k}"></div></section>`).join('')}
    <datalist id="treq">${names('requester')}</datalist><datalist id="tpic">${names('pic')}</datalist></div>
    <div class="dfoot">${taskId ? '<button type="button" class="btn danger" data-act="deltask">Hapus</button>' : ''}<button type="button" class="btn line" data-act="close">Batal</button><button class="btn" id="saveTask">Simpan</button></div></form>`;
  drawShots(); setPasteSide('before');
  taskOriginal = taskData();
  $('task').showModal();
}
$('task').addEventListener('submit', e => {
  e.preventDefault();
  if (busy) return;
  $('saveTask').disabled = true;
  attempt(async () => {
    await api(taskId ? 'PUT' : 'POST', '/api/tasks' + (taskId ? '/' + taskId : ''), JSON.parse(taskData()));
    $('task').close(); await load(); toast('Kerjaan tersimpan');
  }).finally(() => { $('saveTask').disabled = false; });
});
$('tq').oninput = $('tstatus').onchange = renderTasks;

/* ---------- Menu ---------- */
// Di HP langsung membuka kerjaan singkat
function showView() {
  const v = ['project', 'kerjaan'].find(x => location.hash === '#' + x) || (matchMedia('(max-width:560px)').matches ? 'kerjaan' : 'project');
  document.querySelectorAll('[data-view]').forEach(el => { el.hidden = el.dataset.view !== v; });
  document.querySelectorAll('.tabs a').forEach(a => a.hash === '#' + v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
}
addEventListener('hashchange', showView);
showView();
// Ambil data terbaru saat kembali ke halaman ini, karena bisa diubah dari HP atau laptop
for (const ev of ['focus', 'visibilitychange']) addEventListener(ev, () => {
  if (!document.hidden && !document.querySelector('dialog[open]') && $('present').hidden) load().catch(() => {});
});
function openPhone() {
  $('phone').innerHTML = `<div class="dhead"><div><h2>Buka di HP</h2></div></div><div class="dbody" style="gap:16px">
    <p>Buka alamat ini di browser HP, dari jaringan mana saja:</p><p class="code">${esc(location.origin)}</p>
    <p>Masuk dengan PIN yang sama. Cukup sekali per HP.</p></div>
    <div class="dfoot"><button class="btn line" data-act="logout">Keluar dari perangkat ini</button><button class="btn" data-act="close">Tutup</button></div>`;
  $('phone').showModal();
}

/* ---------- Unduh PowerPoint ---------- */
// Dibuat di browser, karena hasil fungsi Vercel dibatasi 4,5 MB sedangkan PPT berisi banyak foto.
const loadScript = src => new Promise((ok, fail) => {
  const s = document.createElement('script');
  s.src = src; s.onload = ok; s.onerror = () => fail(Error('Library PowerPoint gagal dimuat. Muat ulang halaman, lalu coba lagi.'));
  document.head.append(s);
});
const BULAN = 'Jan Feb Mar Apr Mei Jun Jul Agu Sep Okt Nov Des'.split(' ');
const tanggal = iso => { if (!iso) return '-'; const [y, m, d] = iso.split('-').map(Number); return `${d} ${BULAN[m - 1]} ${y}`; };
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const short = (s, n) => { s = String(s || '').split(/\s+/).filter(Boolean).join(' '); return s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…'; };
async function photoData(file) {
  const r = await fetch('/foto/' + file);
  if (!r.ok) throw Error('Foto tidak ditemukan');
  const blob = await r.blob(), bm = await createImageBitmap(blob);
  const size = {iw: bm.width, ih: bm.height}; bm.close?.();
  const data = await new Promise((ok, fail) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = fail; fr.readAsDataURL(blob); });
  return {data, ...size};
}
async function exportPptx() {
  if (!window.PptxGenJS) await loadScript('/static/vendor/pptxgen.bundle.js');
  await load();
  const C = {BLUE: '0B4FC4', NAVY: '08245C', INK: '14233F', MUTED: '52617D', PALE: 'F1F6FE', TRACK: 'D5E3F9', WHITE: 'FFFFFF', RED: 'B42318'};
  const ROWS = 18, today = todayIso(), ps = S.projects;
  const late = p => !!p.due && p.status !== 'Selesai' && p.due < today;
  const pptx = new PptxGenJS();
  pptx.defineLayout({name: 'WIDE', width: 13.333, height: 7.5}); pptx.layout = 'WIDE';
  pptx.title = S.settings.title;
  const box = (s, x, y, w, h, fill) => s.addShape(pptx.ShapeType.rect, {x, y, w, h, fill: {color: fill}, line: {color: fill, width: 0}});
  const put = (s, x, y, w, h, t, size = 12, color = C.INK, bold = false, valign = 'top') =>
    s.addText(t, {x, y, w, h, fontSize: size, color, bold, fontFace: 'Segoe UI', margin: 0, valign, fit: 'none'});
  const bar = (s, x, y, w, pct, h = 0.12) => { box(s, x, y, w, h, C.TRACK); if (pct) box(s, x, y, w * pct / 100, h, C.BLUE); };
  const newSlide = (title, sub) => {
    const s = pptx.addSlide();
    box(s, 0, 0, 13.333, 1.05, C.BLUE);
    put(s, 0.45, 0.12, 12.4, 0.5, short(title, 70), 24, C.WHITE, true, 'middle');
    put(s, 0.45, 0.65, 12.4, 0.3, short(sub, 130), 12, C.TRACK);
    return s;
  };
  const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out.length ? out : [[]]; };

  // Ringkasan
  const avg = ps.length ? Math.floor(ps.reduce((a, p) => a + p.progress, 0) / ps.length + 0.5) : 0;
  const done = ps.filter(p => p.status === 'Selesai').length;
  for (const part of chunk(ps, 12)) {
    const s = newSlide(S.settings.title, [S.settings.subtitle, tanggal(today)].filter(Boolean).join('  |  '));
    put(s, 0.45, 1.25, 1.8, 0.8, `${avg}%`, 40, C.BLUE, true);
    put(s, 2.3, 1.42, 10, 0.5, `Rata-rata progress ${ps.length} project\n${done} selesai, ${ps.filter(late).length} terlambat`, 13, C.MUTED);
    part.forEach((p, i) => {
      const y = 2.35 + i * 0.4;
      put(s, 0.45, y, 5, 0.3, short(p.name, 50), 12, C.INK, true);
      bar(s, 5.6, y + 0.07, 3, p.progress);
      put(s, 8.75, y, 0.7, 0.3, `${p.progress}%`, 12, C.INK, true);
      put(s, 9.5, y, 1.2, 0.3, late(p) ? 'Terlambat' : p.status, 11, late(p) ? C.RED : C.MUTED);
      put(s, 10.75, y, 1.25, 0.3, short(p.pic || '-', 15), 11, C.MUTED);
      put(s, 12.0, y, 1.2, 0.3, tanggal(p.due), 11, C.MUTED);
    });
  }

  // Satu slide per project (dipecah kalau line-nya banyak)
  for (const p of ps) {
    const photos = [];
    for (const f of p.photos) {
      if (photos.length === 3) break;
      try { photos.push({...f, ...(await photoData(f.file))}); } catch { /* foto hilang dilewati */ }
    }
    const parts = chunk(p.lines, ROWS);
    parts.forEach((lines, n) => {
      const s = newSlide((parts.length > 1 ? `(${n + 1}/${parts.length}) ` : '') + p.name, p.category);
      if (photos.length) {
        const slot = 5.8 / photos.length;
        photos.forEach((f, i) => {
          const room = slot - (f.caption ? 0.35 : 0.12), k = Math.min(4.2 / f.iw, room / f.ih), top = 1.3 + i * slot;
          s.addImage({data: f.data, x: 0.45, y: top, w: f.iw * k, h: f.ih * k});
          if (f.caption) put(s, 0.45, top + f.ih * k + 0.04, 4.2, 0.25, short(f.caption, 60), 10, C.MUTED);
        });
      }
      const facts = [['Progress', `${p.progress}%`], ['Status', late(p) ? 'Terlambat' : p.status], ['PIC', short(p.pic || '-', 16)], ['Due date', tanggal(p.due)], ['Prioritas', p.priority]];
      facts.forEach(([k, v], i) => {
        put(s, 4.95 + i * 1.6, 1.25, 1.55, 0.2, k, 10, C.MUTED);
        put(s, 4.95 + i * 1.6, 1.44, 1.55, 0.3, v, 13, v === 'Terlambat' ? C.RED : C.NAVY, true);
      });
      bar(s, 4.95, 1.82, 7.93, p.progress);
      let y = 2.15;
      if (lines.length) {
        const small = lines.length > 10, rowH = small ? 5.0 / (lines.length + 1) : 0.36;
        const cell = (text, r) => ({text, options: {fill: {color: r === 0 ? C.BLUE : r % 2 === 0 ? C.PALE : C.WHITE}, color: r === 0 ? C.WHITE : C.INK, bold: r === 0}});
        const rows = [['Area', 'Line', 'Progress', 'PIC', 'Kendala / keterangan'],
          ...lines.map(x => [short(x.area, 13), short(x.line, 10), `${x.progress}%`, short(x.pic, 12), short(x.problem, small ? 62 : 50)])]
          .map((row, r) => row.map(t => cell(t, r)));
        s.addTable(rows, {x: 4.95, y: 2.1, colW: [1.15, 0.95, 0.9, 1.05, 3.88], rowH, fontSize: small ? 9 : 11, fontFace: 'Segoe UI',
          valign: 'middle', margin: [0.01, 0.08, 0.01, 0.08], border: {type: 'solid', pt: 0.5, color: C.TRACK}});
        y = 2.25 + rowH * rows.length;
      }
      // Teks project tampil selama masih ada ruang di bawah tabel
      for (const [label, key] of [['Kendala', 'problem'], ['Tindak lanjut', 'action'], ['Keterangan', 'description'], ['Expected impact', 'impact']]) {
        const body = short(p[key], 300), need = 0.4 + 0.22 * (Math.floor(body.length / 90) + 1);
        if (!body || y + need > 7.4) continue;
        put(s, 4.95, y, 7.9, 0.25, label, 11, C.BLUE, true);
        put(s, 4.95, y + 0.23, 7.9, need - 0.3, body, 12);
        y += need;
      }
    });
  }
  await pptx.writeFile({fileName: `Report Project ${today}.pptx`});
}

/* ---------- Judul report ---------- */
function openSettings() {
  $('settings').innerHTML = `<form><div class="dhead"><div><h2>Judul report</h2></div></div><div class="dbody" style="gap:16px">
    <label>Judul<input name="title" required maxlength="120" value="${esc(S.settings.title)}"></label><label>Subjudul<input name="subtitle" maxlength="200" value="${esc(S.settings.subtitle)}"></label></div>
    <div class="dfoot"><button type="button" class="btn line" data-act="close">Batal</button><button class="btn">Simpan</button></div></form>`;
  $('settings').showModal();
}
$('settings').addEventListener('submit', e => {
  e.preventDefault();
  attempt(async () => { S.settings = await api('PUT', '/api/settings', Object.fromEntries(new FormData(e.target))); $('settings').close(); render(); });
});

/* ---------- Presentasi ---------- */
function startPresent() {
  slides = [null, ...S.projects]; slide = 0;
  $('present').hidden = false; document.body.style.overflow = 'hidden';
  $('present').prepend($('bg'));   // layar penuh hanya menampilkan isi #present
  go(0);
  $('present').requestFullscreen?.().catch(() => {});
}
function stopPresent() {
  document.body.prepend($('bg'));
  $('present').hidden = true; document.body.style.overflow = '';
  if (document.fullscreenElement) document.exitFullscreen();
}
function go(n) { slide = Math.max(0, Math.min(slides.length - 1, slide + n)); drawSlide(); $('present').focus(); }
function drawSlide() {
  const p = slides[slide], ps = S.projects;
  const head = (title, sub, pct) => `<header><div><h2>${esc(title)}</h2><span>${esc(sub)}</span></div><b>${pct}%</b></header>`;
  $('deck').innerHTML = (p ? head(p.name, p.category, p.progress) + `<div class="stage ${p.photos.length ? '' : 'full'}">
      ${p.photos.length ? `<div class="shots">${p.photos.slice(0, 3).map(f => `<figure><img src="/foto/${f.file}" alt="">${f.caption ? `<figcaption>${esc(f.caption)}</figcaption>` : ''}</figure>`).join('')}</div>` : ''}
      <div class="info ${p.lines.length > 12 ? 'dense' : ''}" style="--n:${p.lines.length + 1}">${facts([['Status', tag(p)], ['PIC', esc(p.pic) || 'Belum diisi'], ['Due date', due(p)], ['Prioritas', p.priority]])}
      ${p.lines.length ? lineTable(p) : seg(p)}${block('Kendala', p.problem)}${block('Tindak lanjut', p.action)}${block('Keterangan', p.description)}${block('Expected impact', p.impact)}</div></div>`
    : head(S.settings.title, S.settings.subtitle, average(ps)) + `<div class="stage full"><div class="info" style="gap:0">${ps.map(x => `<div class="prow"><strong>${esc(x.name)}</strong>${seg(x)}<span class="pct">${x.progress}%</span><span>${tag(x)}</span><span>${esc(x.pic) || 'PIC belum diisi'}</span><span>${x.due ? due(x) : 'Tanpa due date'}</span></div>`).join('')}</div></div>`)
    + `<footer><span>${slide + 1} / ${slides.length}</span><button class="btn line" data-act="prev" ${slide ? '' : 'disabled'}>Sebelumnya</button><button class="btn line" data-act="next" ${slide < slides.length - 1 ? '' : 'disabled'}>Berikutnya</button><button class="btn line" data-act="stop">Keluar</button></footer>`;
}
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && !$('present').hidden) stopPresent(); });
document.addEventListener('keydown', e => {
  if ($('present').hidden) return;
  if (e.key === 'Escape') stopPresent();
  else if (['ArrowRight', 'PageDown'].includes(e.key) || (e.key === ' ' && e.target.tagName !== 'BUTTON')) { e.preventDefault(); go(1); }
  else if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); go(-1); }
});

/* ---------- Latar bergerak ---------- */
function setMotion(on) {
  document.documentElement.classList.toggle('still', !on);
  $('motion').textContent = on ? 'Hentikan gerakan latar' : 'Jalankan gerakan latar';
}
let saved = null;
try { saved = localStorage.getItem('motion'); } catch { /* penyimpanan browser dimatikan */ }
setMotion(saved ? saved === 'on' : !matchMedia('(prefers-reduced-motion: reduce)').matches);

/* ---------- Tombol ---------- */
const actions = {
  new: () => openEditor(), open: d => openDetail(d.id), edit: d => openEditor(byId(d.id)), settings: openSettings,
  close: (d, el) => closeDialog(el.closest('dialog')),
  filter: d => { filter = filter === d.k ? '' : d.k; render(); },
  reset: () => { filter = $('q').value = $('fpic').value = ''; render(); },
  motion: () => {
    const on = document.documentElement.classList.contains('still');
    setMotion(on);
    try { localStorage.setItem('motion', on ? 'on' : 'off'); } catch { /* tetap jalan tanpa tersimpan */ }
  },
  phone: openPhone,
  logout: () => attempt(async () => {
    await api('POST', '/api/logout');
    document.querySelectorAll('dialog[open]').forEach(x => x.close());
    S = {settings: {}, projects: [], tasks: []};
    showLogin();
  }),
  pptx: (d, el) => {
    el.disabled = true; el.textContent = 'Membuat PPT...';
    attempt(exportPptx).finally(() => { el.disabled = false; el.textContent = 'Unduh PPT'; });
  },
  newtask: () => openTask(), edittask: d => openTask(S.tasks.find(t => t.id === +d.id)),
  delshot: d => { shots[d.k].splice(d.i, 1); drawShots(); },
  pasteshot: d => pasteFromClipboard(d.k),
  zoomshot: d => {
    $('lightbox').innerHTML = `<img src="/foto/${d.file}" alt=""><p></p><button class="btn white" data-act="close">Tutup</button>`;
    $('lightbox').showModal();
  },
  deltask: () => attempt(async () => {
    const id = taskId;
    if (!confirm('Hapus kerjaan ini?')) return;
    await api('DELETE', '/api/tasks/' + id);
    $('task').close(); await load();
    toast('Kerjaan dihapus.', false, () => attempt(async () => { await api('PUT', `/api/tasks/${id}/restore`); await load(); toast('Kerjaan dikembalikan'); }));
  }),
  present: startPresent, stop: stopPresent, next: () => go(1), prev: () => go(-1),
  addline: () => { draft.lines.push(blankLine()); drawLines(); syncStatus(); $('elines').querySelector('tbody tr:last-child [data-k=line]').focus(); },
  delline: d => { draft.lines.splice(d.i, 1); drawLines(); syncStatus(); },
  delphoto: d => { draft.photos.splice(d.i, 1); drawPhotos(); },
  cover: d => { draft.photos.unshift(...draft.photos.splice(d.i, 1)); drawPhotos(); },
  zoom: d => {
    const f = byId(d.id).photos[d.i];
    $('lightbox').innerHTML = `<img src="/foto/${f.file}" alt="${esc(f.caption)}"><p>${esc(f.caption)}</p><button class="btn white" data-act="close">Tutup</button>`;
    $('lightbox').showModal();
  },
  delete: d => attempt(async () => {
    const name = byId(d.id).name;
    if (!confirm(`Hapus project "${name}"?`)) return;
    await api('DELETE', '/api/projects/' + d.id);
    $('detail').close(); await load();
    toast(`"${name}" dihapus.`, false, () => attempt(async () => { await api('PUT', `/api/projects/${d.id}/restore`); await load(); toast('Project dikembalikan'); }));
  }),
};
document.addEventListener('click', e => { const el = e.target.closest('[data-act]'); if (el) actions[el.dataset.act](el.dataset, el); });
$('q').oninput = $('fpic').onchange = $('sort').onchange = renderCards;
attempt(load);
