# Report Project

Dashboard report project dan kerjaan singkat. Berjalan di **Vercel** dengan:

- **Prisma + Postgres** (Prisma Postgres dari Vercel Storage) untuk data
- **Vercel Blob** untuk foto
- Login dengan PIN untuk semua perangkat

## Struktur

| Folder / file | Isi |
|---|---|
| `public/` | Halaman web (HTML, CSS, JS). PowerPoint dibuat di browser. |
| `api/main.js` | Semua API (`/api/*`) dan foto (`/foto/*`) |
| `lib/` | Validasi data dan koneksi Prisma |
| `prisma/schema.prisma` | Skema database. Tabel dibuat otomatis saat deploy. |
| `tools/migrasi_ke_vercel.py` | Memindahkan data versi lokal lama ke Vercel |
| `data-lokal/` | Data versi lokal lama. Tidak ikut git maupun deploy. |

## Deploy ke Vercel

1. **Project Vercel**: impor repo GitHub ini. Framework Preset: **Other** (sudah diatur di `vercel.json`).
2. **Database**: Storage → Create → **Prisma Postgres** → hubungkan ke project. `DATABASE_URL` terisi otomatis.
3. **Foto**: Storage → Create → **Blob**, pilih akses **Private** → hubungkan ke project. `BLOB_READ_WRITE_TOKEN` terisi otomatis.
   Kalau Blob store-nya Public, tambahkan `BLOB_ACCESS=public`.
4. **Settings → Environment Variables**, tambahkan:
   - `APP_PIN`: PIN atau kata sandi untuk masuk (minimal 8 karakter)
   - `SESSION_SECRET`: teks acak panjang, misalnya hasil `python -c "import secrets;print(secrets.token_hex(32))"`
   - `APP_TZ` (opsional): default `Asia/Jakarta`
5. **Redeploy**. Saat build, tabel database dibuat otomatis (`prisma db push`).

Mengganti `APP_PIN` atau `SESSION_SECRET` lalu redeploy akan mengeluarkan semua perangkat yang sudah login.

## Pindahkan data lama (sekali saja)

Setelah deploy berhasil dan dashboard masih kosong:

```
python tools/migrasi_ke_vercel.py https://alamat-anda.vercel.app
```

Skrip menanyakan PIN, mengunggah foto, lalu memindahkan semua project, kerjaan, dan judul report.
Impor hanya bisa dilakukan ke database yang masih kosong.

## Jalan di laptop (opsional)

Butuh Node.js 22 dan Vercel CLI: `npm install`, `vercel link`, `vercel env pull .env`, lalu `vercel dev`.
