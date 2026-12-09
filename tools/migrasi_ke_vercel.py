"""Pindahkan data dashboard versi lokal (data-lokal/) ke dashboard di Vercel.

Cara pakai (sekali saja, setelah deploy berhasil dan database Vercel masih kosong):
    python tools/migrasi_ke_vercel.py https://alamat-anda.vercel.app

PIN ditanyakan saat skrip berjalan. Hanya memakai library bawaan Python.
"""
import getpass
import json
import os
import sqlite3
import sys
import urllib.error
import urllib.request
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data-lokal"
MAX_PHOTO = 4 * 1024 * 1024


def main():
    if len(sys.argv) != 2:
        sys.exit("Pakai: python tools/migrasi_ke_vercel.py https://alamat-anda.vercel.app")
    base = sys.argv[1].rstrip("/")
    db = DATA / "report.db"
    if not db.exists():
        sys.exit(f"Database lama tidak ditemukan: {db}")

    con = sqlite3.connect(db)
    con.row_factory = sqlite3.Row
    rows = lambda table: [json.loads(r["doc"]) for r in con.execute(f"SELECT doc FROM {table} WHERE deleted=0 ORDER BY id")]
    projects, tasks = rows("projects"), rows("tasks")
    s = con.execute("SELECT doc FROM settings WHERE id=1").fetchone()
    settings = json.loads(s["doc"]) if s else None
    con.close()
    print(f"Ditemukan {len(projects)} project dan {len(tasks)} kerjaan.")

    cookie = {}

    def call(path, body, content_type="application/json"):
        headers = {"X-Report": "1", "Content-Type": content_type}
        if cookie:
            headers["Cookie"] = cookie["v"]
        req = urllib.request.Request(base + path, data=body, method="POST", headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                if r.headers.get("Set-Cookie"):
                    cookie["v"] = r.headers["Set-Cookie"].split(";")[0]
                return json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read()).get("error")
            except ValueError:
                msg = None
            sys.exit(f"Gagal di {path}: {msg or e}")

    pin = os.environ.get("REPORT_PIN") or getpass.getpass("PIN dashboard Vercel: ")
    call("/api/login", json.dumps({"pin": pin}).encode())

    # Unggah foto yang masih dipakai, lalu ganti namanya dengan nama baru dari Vercel
    renamed = {}

    def move(name):
        if name not in renamed:
            f = DATA / "foto" / name
            if not f.exists() or f.stat().st_size > MAX_PHOTO:
                print(f"  Foto dilewati (hilang atau lebih dari 4 MB): {name}")
                renamed[name] = None
            else:
                renamed[name] = call("/api/photos", f.read_bytes(), "application/octet-stream")["file"]
                print(f"  Foto {len(renamed)} terunggah")
        return renamed[name]

    for p in projects:
        p["photos"] = [{**x, "file": move(x["file"])} for x in p.get("photos", []) if move(x["file"])]
    for t in tasks:
        for k in ("before", "after"):
            t[k] = [move(x) for x in t.get(k, []) if move(x)]

    result = call("/api/import", json.dumps({"projects": projects, "tasks": tasks, "settings": settings}).encode())
    print(f"Selesai: {result['projects']} project dan {result['tasks']} kerjaan dipindahkan ke {base}")


if __name__ == "__main__":
    main()
