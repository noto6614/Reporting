// Validasi data dari form menjadi dokumen yang rapi (sama dengan aturan versi lokal).
const STATUSES = ['Belum Mulai', 'On Progress', 'Selesai', 'Tertunda'];
const PRIORITIES = ['Tinggi', 'Sedang', 'Rendah'];
const TZ = process.env.APP_TZ || 'Asia/Jakarta';

class Invalid extends Error {}

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = v => (Array.isArray(v) ? v : []);
const text = (d, key, limit = 4000) => String((isObj(d) && d[key]) || '').trim().slice(0, limit);

function percent(v) {
  const n = Number(v || 0);
  if (!Number.isFinite(n)) throw new Invalid('Persentase harus berupa angka 0 sampai 100.');
  return Math.max(0, Math.min(100, Math.round(n)));
}

function day(d, key) {
  const v = text(d, key);
  if (v) {
    const ok = /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
    if (!ok) throw new Invalid('Format tanggal tidak valid.');
  }
  return v;
}

const isPhoto = name => /^[0-9a-f]{32}\.jpg$/.test(String(name));

// Waktu sekarang di zona waktu kantor (server Vercel memakai UTC)
function now() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  return {date, at: `${date}T${p.hour}:${p.minute}`};
}

function cleanProject(d) {
  if (!isObj(d)) throw new Invalid('Data tidak valid.');
  const p = {};
  for (const k of ['name', 'category', 'description', 'impact', 'pic', 'problem', 'action']) p[k] = text(d, k);
  if (!p.name) throw new Invalid('Nama project wajib diisi.');
  p.status = STATUSES.includes(d.status) ? d.status : STATUSES[0];
  p.priority = PRIORITIES.includes(d.priority) ? d.priority : 'Sedang';
  p.start = day(d, 'start');
  p.due = day(d, 'due');
  if (p.start && p.due && p.due < p.start) throw new Invalid('Due date tidak boleh sebelum tanggal mulai.');
  p.lines = [];
  for (const x of list(d.lines)) {
    const line = {};
    for (const k of ['area', 'line', 'pic', 'problem']) line[k] = text(x, k, 500);
    line.progress = percent(isObj(x) ? x.progress : 0);
    if (Object.values(line).some(Boolean)) p.lines.push(line);
  }
  p.photos = list(d.photos).filter(x => isObj(x) && isPhoto(x.file)).map(x => ({file: x.file, caption: text(x, 'caption', 300)}));
  if (p.lines.length) {
    const total = p.lines.reduce((a, x) => a + x.progress, 0), n = p.lines.length;
    // 99,6% tidak boleh tampil sebagai 100% selama masih ada line yang belum selesai
    p.progress = total === 100 * n ? 100 : Math.min(99, Math.floor(total / n + 0.5));
  } else {
    p.progress = percent(d.progress);
  }
  if (p.status === 'Selesai' && p.progress < 100) throw new Invalid('Status Selesai hanya bisa dipakai kalau progress sudah 100%.');
  return p;
}

function logEntry(p, note) {
  return {at: now().at, progress: p.progress, status: p.status, note};
}

function cleanTask(d) {
  if (!isObj(d)) throw new Invalid('Data tidak valid.');
  const t = {};
  for (const k of ['name', 'requester', 'pic', 'note']) t[k] = text(d, k);
  if (!t.name) throw new Invalid('Nama kerjaan wajib diisi.');
  t.status = STATUSES.includes(d.status) ? d.status : STATUSES[0];
  for (const k of ['before', 'after']) t[k] = list(d[k]).filter(isPhoto);
  return t;
}

module.exports = {Invalid, STATUSES, isObj, list, text, day, isPhoto, now, cleanProject, cleanTask, logEntry};
