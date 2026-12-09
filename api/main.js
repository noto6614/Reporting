// Semua API dashboard dalam satu fungsi Vercel. vercel.json mengarahkan /api/* dan /foto/* ke sini.
const crypto = require('crypto');
const {Readable} = require('stream');
const {put, get} = require('@vercel/blob');
const prisma = require('../lib/db');
const V = require('../lib/validate');

const DEFAULT_SETTINGS = {title: 'Smart Factory Optimization', subtitle: 'Report progress project'};
const MAX_PHOTO = 4 * 1024 * 1024;   // batas body fungsi Vercel 4,5 MB; foto sudah dikecilkan di browser
const MAX_JSON = 4 * 1024 * 1024;
const BLOB_ACCESS = process.env.BLOB_ACCESS === 'public' ? 'public' : 'private';
const MODELS = {projects: 'project', tasks: 'task'};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/* ---------- Bantuan HTTP ---------- */
function send(res, status, data, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(data));
}

async function rawBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Ukuran data terlalu besar.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function jsonBody(req) {
  const buf = await rawBody(req, MAX_JSON);
  try { return JSON.parse(buf.toString('utf8') || 'null'); }
  catch { throw new V.Invalid('Data tidak valid.'); }
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/* ---------- Login ---------- */
// Cookie berisi tanda tangan dari PIN, jadi mengganti APP_PIN atau SESSION_SECRET mengeluarkan semua perangkat.
function sessionToken() {
  const pin = process.env.APP_PIN, secret = process.env.SESSION_SECRET;
  if (!pin || !secret) throw new HttpError(500, 'APP_PIN dan SESSION_SECRET belum diatur di Vercel (Settings > Environment Variables).');
  return crypto.createHmac('sha256', secret).update('akses:' + pin).digest('hex');
}

const sameText = (a, b) => {
  const h = s => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
};

const isAuthed = req => sameText(cookies(req).akses || '', sessionToken());

function sessionCookie(value, maxAge) {
  return `akses=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

async function login(req, res) {
  const token = sessionToken();
  const since = new Date(Date.now() - 60_000);
  if (await prisma.loginAttempt.count({where: {at: {gte: since}}}) >= 5) {
    throw new HttpError(429, 'Terlalu banyak percobaan. Tunggu 1 menit.');
  }
  const d = await jsonBody(req);
  if (!sameText(V.text(d, 'pin', 200), process.env.APP_PIN)) {
    await prisma.loginAttempt.create({data: {}});
    await prisma.loginAttempt.deleteMany({where: {at: {lt: new Date(Date.now() - 864e5)}}});
    throw new HttpError(401, 'PIN salah.');
  }
  send(res, 200, {ok: true}, {'Set-Cookie': sessionCookie(token, 31536000)});
}

/* ---------- Data ---------- */
async function load(table) {
  const rows = await prisma[MODELS[table]].findMany({where: {deleted: false}, orderBy: {id: 'asc'}});
  return rows.map(r => ({...r.doc, id: r.id}));
}

async function loadSettings() {
  const row = await prisma.setting.findUnique({where: {id: 1}});
  return {...DEFAULT_SETTINGS, ...(row ? row.doc : {})};
}

async function findDoc(table, id, missing) {
  const row = await prisma[MODELS[table]].findFirst({where: {id, deleted: false}});
  if (!row) throw new V.Invalid(missing);
  return row.doc;
}

function finishDate(t, today) {
  // Catat kapan kerjaan selesai; dihapus lagi kalau dibuka ulang
  if (t.status === 'Selesai') t.finished = t.finished || today;
  else delete t.finished;
  return t;
}

/* ---------- Foto (Vercel Blob) ---------- */
async function uploadPhoto(req, res) {
  const buf = await rawBody(req, MAX_PHOTO);
  if (buf.length < 3 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
    throw new V.Invalid('File ini tidak bisa dibaca sebagai foto. Gunakan JPG, PNG, atau WEBP.');
  }
  const name = crypto.randomUUID().replace(/-/g, '') + '.jpg';
  await put(`foto/${name}`, buf, {access: BLOB_ACCESS, contentType: 'image/jpeg', addRandomSuffix: false, cacheControlMaxAge: 31536000});
  send(res, 201, {file: name});
}

async function servePhoto(res, name) {
  const r = V.isPhoto(name) ? await get(`foto/${name}`, {access: BLOB_ACCESS}) : null;
  if (!r || r.statusCode !== 200) throw new HttpError(404, 'Foto tidak ditemukan.');
  res.statusCode = 200;
  res.setHeader('Content-Type', r.blob.contentType || 'image/jpeg');
  // Nama foto tidak pernah dipakai ulang, jadi aman disimpan lama di browser
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  Readable.fromWeb(r.stream).pipe(res);
}

/* ---------- Pindah data dari versi lokal ---------- */
// Hanya bisa dipakai sekali, saat database masih kosong (lihat tools/migrasi_ke_vercel.py).
async function importData(req, res) {
  const d = await jsonBody(req);
  if (await prisma.project.count() || await prisma.task.count()) {
    throw new V.Invalid('Database Vercel sudah berisi data. Impor hanya bisa dilakukan ke database kosong.');
  }
  const projects = V.list(d && d.projects).map(x => ({...V.cleanProject(x), log: V.list(x.log).filter(V.isObj)}));
  const tasks = V.list(d && d.tasks).map(x => {
    const t = {...V.cleanTask(x), created: V.day(x, 'created') || V.now().date};
    if (x.finished) t.finished = V.day(x, 'finished');
    return finishDate(t, t.created);
  });
  await prisma.$transaction([
    ...projects.map(doc => prisma.project.create({data: {doc}})),
    ...tasks.map(doc => prisma.task.create({data: {doc}})),
    ...(V.isObj(d && d.settings) ? [prisma.setting.upsert({where: {id: 1}, create: {id: 1, doc: settingsDoc(d.settings)}, update: {doc: settingsDoc(d.settings)}})] : []),
  ]);
  send(res, 201, {projects: projects.length, tasks: tasks.length});
}

const settingsDoc = d => ({title: V.text(d, 'title', 120) || DEFAULT_SETTINGS.title, subtitle: V.text(d, 'subtitle', 200)});

/* ---------- Router ---------- */
async function route(req, res, method, parts) {
  const [a, b, c] = parts;
  const id = Number(b);
  const isId = Number.isInteger(id) && id > 0;

  if (a === 'login' && method === 'POST' && !b) return login(req, res);
  if (a === 'logout' && method === 'POST' && !b) return send(res, 200, {ok: true}, {'Set-Cookie': sessionCookie('', 0)});

  if (!isAuthed(req)) throw new HttpError(401, 'Akses belum dibuka. Masukkan PIN.');

  if (a === 'foto' && method === 'GET' && b && !c) return servePhoto(res, b);
  if (a === 'state' && method === 'GET' && !b) {
    const [settings, projects, tasks] = await Promise.all([loadSettings(), load('projects'), load('tasks')]);
    return send(res, 200, {settings, projects, tasks});
  }
  if (a === 'settings' && method === 'PUT' && !b) {
    const doc = settingsDoc(await jsonBody(req));
    await prisma.setting.upsert({where: {id: 1}, create: {id: 1, doc}, update: {doc}});
    return send(res, 200, doc);
  }
  if (a === 'photos' && method === 'POST' && !b) return uploadPhoto(req, res);
  if (a === 'import' && method === 'POST' && !b) return importData(req, res);

  if (a === 'projects' && method === 'POST' && !b) {
    const d = await jsonBody(req);
    const p = V.cleanProject(d);
    p.log = [V.logEntry(p, V.text(d, 'note') || 'Project dibuat')];
    const row = await prisma.project.create({data: {doc: p}});
    return send(res, 201, {...p, id: row.id});
  }
  if (a === 'projects' && method === 'PUT' && isId && !c) {
    const old = await findDoc('projects', id, 'Project ini sudah dihapus.');
    const d = await jsonBody(req);
    const p = V.cleanProject(d), note = V.text(d, 'note');
    p.log = V.list(old.log);
    if (note || p.progress !== old.progress || p.status !== old.status) p.log = [V.logEntry(p, note), ...p.log];
    await prisma.project.update({where: {id}, data: {doc: p}});
    return send(res, 200, {...p, id});
  }

  if (a === 'tasks' && method === 'POST' && !b) {
    const today = V.now().date;
    const t = finishDate({...V.cleanTask(await jsonBody(req)), created: today}, today);
    const row = await prisma.task.create({data: {doc: t}});
    return send(res, 201, {...t, id: row.id});
  }
  if (a === 'tasks' && method === 'PUT' && isId && !c) {
    const old = await findDoc('tasks', id, 'Kerjaan ini sudah dihapus.');
    const t = finishDate({...old, ...V.cleanTask(await jsonBody(req))}, V.now().date);
    await prisma.task.update({where: {id}, data: {doc: t}});
    return send(res, 200, {...t, id});
  }

  // Hapus hanya menyembunyikan data, supaya bisa dibatalkan.
  if (MODELS[a] && isId && ((method === 'DELETE' && !c) || (method === 'PUT' && c === 'restore'))) {
    await prisma[MODELS[a]].updateMany({where: {id}, data: {deleted: method === 'DELETE'}});
    return send(res, 200, {ok: true});
  }

  throw new HttpError(404, 'Alamat tidak ditemukan.');
}

module.exports = async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    // vercel.json mengirim alamat aslinya lewat __route; cadangan: ambil dari path
    const path = url.searchParams.get('__route') ?? url.pathname.replace(/^\/(api\/)?/, '');
    const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] === 'main') parts.shift();
    const method = req.method;
    // Header khusus mencegah situs lain mengirim perubahan ke dashboard ini.
    if (method !== 'GET' && method !== 'HEAD' && req.headers['x-report'] !== '1') throw new HttpError(400, 'Permintaan tidak valid.');
    await route(req, res, method, parts);
  } catch (e) {
    if (e instanceof V.Invalid) return send(res, 400, {error: e.message});
    if (e instanceof HttpError) return send(res, e.status, {error: e.message});
    console.error(e);
    const msg = /DATABASE_URL|Can't reach database|P1001|P1000/.test(String(e && e.message))
      ? 'Database belum terhubung. Periksa DATABASE_URL di Vercel.'
      : /BLOB_READ_WRITE_TOKEN|No token found|Blob/.test(String(e && e.message))
        ? 'Penyimpanan foto belum terhubung. Periksa Vercel Blob dan BLOB_READ_WRITE_TOKEN.'
        : 'Terjadi kesalahan di server. Coba lagi.';
    if (!res.headersSent) send(res, 500, {error: msg});
  }
};
