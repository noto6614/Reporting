"""Dashboard report project (lokal). Jalankan lewat "Buka Dashboard.bat"."""
import io
import json
import os
import re
import secrets
import socket
import sqlite3
import threading
import time
import uuid
import webbrowser
from datetime import date, datetime
from pathlib import Path

from flask import Flask, abort, jsonify, redirect, request, send_file, send_from_directory
from PIL import Image, ImageOps

from export_pptx import build_pptx

BASE = Path(__file__).resolve().parent
DATA = Path(os.environ.get("REPORT_DATA", BASE / "data"))
PHOTOS = DATA / "foto"
ACCESS = DATA / "akses.json"  # PIN untuk HP. Hapus file ini lalu jalankan ulang untuk ganti PIN.
PORT = int(os.environ.get("REPORT_PORT", 8765))
STATUSES = ("Belum Mulai", "On Progress", "Selesai", "Tertunda")
PRIORITIES = ("Tinggi", "Sedang", "Rendah")
DEFAULT_SETTINGS = {"title": "Smart Factory Optimization", "subtitle": "Report progress project"}

app = Flask(__name__, static_folder="static")
app.config["MAX_CONTENT_LENGTH"] = 40 * 1024 * 1024
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0


class Invalid(ValueError):
    pass


def db():
    con = sqlite3.connect(DATA / "report.db")
    con.row_factory = sqlite3.Row
    return con


def init():
    PHOTOS.mkdir(parents=True, exist_ok=True)
    con = db()
    with con:
        con.execute("CREATE TABLE IF NOT EXISTS projects("
                    "id INTEGER PRIMARY KEY AUTOINCREMENT, doc TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)")
        con.execute("CREATE TABLE IF NOT EXISTS tasks("
                    "id INTEGER PRIMARY KEY AUTOINCREMENT, doc TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)")
        con.execute("CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1), doc TEXT NOT NULL)")
    con.close()
    if not ACCESS.exists():
        ACCESS.write_text(json.dumps({"pin": f"{secrets.randbelow(10**6):06}", "token": secrets.token_hex(32)}))


def query(sql, args=()):
    con = db()
    try:
        with con:
            cur = con.execute(sql, args)
            return cur.fetchall(), cur.lastrowid
    finally:
        con.close()


def load(table):
    rows, _ = query(f"SELECT id, doc FROM {table} WHERE deleted=0 ORDER BY id")
    return [{**json.loads(r["doc"]), "id": r["id"]} for r in rows]


def load_settings():
    rows, _ = query("SELECT doc FROM settings WHERE id=1")
    return {**DEFAULT_SETTINGS, **(json.loads(rows[0]["doc"]) if rows else {})}


def text(d, key, limit=4000):
    return str(d.get(key) or "").strip()[:limit]


def percent(v):
    try:
        return max(0, min(100, round(float(v or 0))))
    except (TypeError, ValueError, OverflowError):
        raise Invalid("Persentase harus berupa angka 0 sampai 100.")


def day(d, key):
    v = text(d, key)
    if v:
        try:
            date.fromisoformat(v)
        except ValueError:
            raise Invalid("Format tanggal tidak valid.")
    return v


def is_photo(name):
    return bool(re.fullmatch(r"[0-9a-f]{32}\.jpg", str(name)))


def clean(d):
    """Validasi data dari form menjadi dokumen project yang rapi."""
    if not isinstance(d, dict):
        raise Invalid("Data tidak valid.")
    p = {k: text(d, k) for k in ("name", "category", "description", "impact", "pic", "problem", "action")}
    if not p["name"]:
        raise Invalid("Nama project wajib diisi.")
    p["status"] = d.get("status") if d.get("status") in STATUSES else STATUSES[0]
    p["priority"] = d.get("priority") if d.get("priority") in PRIORITIES else "Sedang"
    p["start"], p["due"] = day(d, "start"), day(d, "due")
    if p["start"] and p["due"] and p["due"] < p["start"]:
        raise Invalid("Due date tidak boleh sebelum tanggal mulai.")
    p["lines"] = []
    for x in d.get("lines") or []:
        line = {k: text(x, k, 500) for k in ("area", "line", "pic", "problem")}
        line["progress"] = percent(x.get("progress"))
        if any(line.values()):
            p["lines"].append(line)
    p["photos"] = [{"file": x["file"], "caption": text(x, "caption", 300)} for x in d.get("photos") or []
                   if is_photo(x.get("file"))]
    if p["lines"]:
        total, n = sum(x["progress"] for x in p["lines"]), len(p["lines"])
        # 99,6% tidak boleh tampil sebagai 100% selama masih ada line yang belum selesai
        p["progress"] = 100 if total == 100 * n else min(99, int(total / n + 0.5))
    else:
        p["progress"] = percent(d.get("progress"))
    if p["status"] == "Selesai" and p["progress"] < 100:
        raise Invalid("Status Selesai hanya bisa dipakai kalau progress sudah 100%.")
    return p


def log_entry(p, note):
    return {"at": datetime.now().isoformat(timespec="minutes"), "progress": p["progress"],
            "status": p["status"], "note": note}


@app.errorhandler(Invalid)
def on_invalid(e):
    return jsonify(error=str(e)), 400


@app.errorhandler(413)
def on_too_big(_):
    return jsonify(error="Ukuran foto terlalu besar (maksimal 40 MB)."), 413


# ---------- Akses dari HP ----------
LOGIN = """<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Masuk</title>
<link rel="stylesheet" href="/static/style.css"></head><body class="login"><form class="panel" method="post" action="/masuk">
<h1>Masukkan PIN</h1><p>Klik "Buka di HP" pada dashboard di laptop untuk melihat PIN.</p>%s
<input name="pin" inputmode="numeric" maxlength="6" autocomplete="off" required autofocus aria-label="PIN">
<button class="btn">Masuk</button></form></body></html>"""
wrong_pins = []
pin_lock = threading.Lock()


def access():
    return json.loads(ACCESS.read_text())


def is_local():
    return request.remote_addr == "127.0.0.1"


def lan_ip():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("10.255.255.255", 1))  # hanya memilih jaringan, tidak mengirim data
            return s.getsockname()[0]
        except OSError:
            return None


@app.before_request
def guard():
    # Hanya localhost atau alamat IP, supaya situs lain tidak bisa menyamar lewat nama domain.
    if not re.fullmatch(r"(localhost|\d+\.\d+\.\d+\.\d+)(:\d+)?", request.host):
        abort(400)
    if is_local() or request.endpoint in ("static", "login"):
        return None
    if secrets.compare_digest(request.cookies.get("akses", "").encode(), access()["token"].encode()):
        return None
    if request.path.startswith("/api/"):
        return jsonify(error="Akses belum dibuka. Muat ulang halaman, lalu masukkan PIN."), 401
    return LOGIN % "", 401


@app.post("/masuk")
def login():
    with pin_lock:
        now = time.monotonic()
        wrong_pins[:] = [t for t in wrong_pins if now - t < 60]
        if len(wrong_pins) >= 5:
            return LOGIN % '<p class="late">Terlalu banyak percobaan. Tunggu 1 menit.</p>', 429
        a = access()
        if not secrets.compare_digest(request.form.get("pin", "").strip().encode(), a["pin"].encode()):
            wrong_pins.append(now)
            return LOGIN % '<p class="late">PIN salah.</p>', 401
    r = redirect("/", 303)
    r.set_cookie("akses", a["token"], max_age=31536000, httponly=True, samesite="Lax")
    return r


@app.get("/")
def index():
    return app.send_static_file("index.html")


@app.get("/foto/<name>")
def photo(name):
    return send_from_directory(PHOTOS, name, max_age=31536000)


@app.get("/api/state")
def state():
    ip = lan_ip() if is_local() else None
    phone = {"url": f"http://{ip}:{PORT}", "pin": access()["pin"]} if ip else None
    return jsonify(settings=load_settings(), projects=load("projects"), tasks=load("tasks"), phone=phone)


@app.put("/api/settings")
def save_settings():
    d = request.get_json()
    doc = {"title": text(d, "title", 120) or DEFAULT_SETTINGS["title"], "subtitle": text(d, "subtitle", 200)}
    query("INSERT INTO settings VALUES(1,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc", (json.dumps(doc),))
    return jsonify(doc)


@app.post("/api/projects")
def create():
    d = request.get_json()
    p = clean(d)
    p["log"] = [log_entry(p, text(d, "note") or "Project dibuat")]
    _, pid = query("INSERT INTO projects(doc) VALUES(?)", (json.dumps(p),))
    return jsonify({**p, "id": pid}), 201


@app.put("/api/projects/<int:pid>")
def update(pid):
    rows, _ = query("SELECT doc FROM projects WHERE id=? AND deleted=0", (pid,))
    if not rows:
        abort(404)
    old, d = json.loads(rows[0]["doc"]), request.get_json()
    p, note = clean(d), text(d, "note")
    p["log"] = old["log"]
    if note or (p["progress"], p["status"]) != (old["progress"], old["status"]):
        p["log"] = [log_entry(p, note)] + p["log"]
    query("UPDATE projects SET doc=? WHERE id=?", (json.dumps(p), pid))
    return jsonify({**p, "id": pid})


def clean_task(d):
    if not isinstance(d, dict):
        raise Invalid("Data tidak valid.")
    t = {k: text(d, k) for k in ("name", "requester", "pic", "note")}
    if not t["name"]:
        raise Invalid("Nama kerjaan wajib diisi.")
    t["status"] = d.get("status") if d.get("status") in STATUSES else STATUSES[0]
    for k in ("before", "after"):
        t[k] = [x for x in d.get(k) or [] if is_photo(x)]
    return t


@app.post("/api/tasks")
def create_task():
    t = {**clean_task(request.get_json()), "created": date.today().isoformat()}
    if t["status"] == "Selesai":
        t["finished"] = t["created"]
    _, tid = query("INSERT INTO tasks(doc) VALUES(?)", (json.dumps(t),))
    return jsonify({**t, "id": tid}), 201


@app.put("/api/tasks/<int:tid>")
def update_task(tid):
    rows, _ = query("SELECT doc FROM tasks WHERE id=? AND deleted=0", (tid,))
    if not rows:
        raise Invalid("Kerjaan ini sudah dihapus.")
    t = {**json.loads(rows[0]["doc"]), **clean_task(request.get_json())}
    # Catat kapan kerjaan selesai; dihapus lagi kalau dibuka ulang
    if t["status"] == "Selesai":
        t.setdefault("finished", date.today().isoformat())
    else:
        t.pop("finished", None)
    query("UPDATE tasks SET doc=? WHERE id=?", (json.dumps(t), tid))
    return jsonify({**t, "id": tid})


# Hapus hanya menyembunyikan data, supaya bisa dibatalkan.
@app.delete("/api/<any(projects,tasks):table>/<int:rid>")
def delete(table, rid):
    query(f"UPDATE {table} SET deleted=1 WHERE id=?", (rid,))
    return jsonify(ok=True)


@app.put("/api/<any(projects,tasks):table>/<int:rid>/restore")
def restore(table, rid):
    query(f"UPDATE {table} SET deleted=0 WHERE id=?", (rid,))
    return jsonify(ok=True)


def store_photo(source):
    try:
        im = ImageOps.exif_transpose(Image.open(source)).convert("RGBA")
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise Invalid("File ini tidak bisa dibaca sebagai foto. Gunakan JPG, PNG, atau WEBP.")
    im.thumbnail((1920, 1920))
    flat = Image.new("RGB", im.size, "white")
    flat.paste(im, mask=im.getchannel("A"))
    name = uuid.uuid4().hex + ".jpg"
    flat.save(PHOTOS / name, quality=88)
    return name


@app.post("/api/photos")
def upload():
    # Header khusus mencegah situs lain mengirim file ke dashboard ini.
    if request.headers.get("X-Report") != "1" or "file" not in request.files:
        abort(400)
    return jsonify(file=store_photo(request.files["file"].stream)), 201


@app.get("/api/export.pptx")
def export():
    buf = io.BytesIO()
    build_pptx(load_settings(), load("projects"), PHOTOS).save(buf)
    buf.seek(0)
    return send_file(buf, as_attachment=True, download_name=f"Report Project {date.today():%Y-%m-%d}.pptx")


if __name__ == "__main__":
    url = f"http://localhost:{PORT}"
    with socket.socket() as s:
        s.settimeout(1)
        running = s.connect_ex(("127.0.0.1", PORT)) == 0
    if running:
        print("Dashboard sudah berjalan, membuka browser...")
        webbrowser.open(url)
    else:
        init()
        print(f"\n  Dashboard aktif di {url}\n  Dari HP: http://{lan_ip()}:{PORT}  PIN: {access()['pin']}\n  Biarkan jendela ini terbuka. Tutup jendela untuk mematikan.\n", flush=True)
        if not os.environ.get("REPORT_NO_BROWSER"):
            threading.Timer(1, webbrowser.open, (url,)).start()
        app.run(host="0.0.0.0", port=PORT, threaded=True)
