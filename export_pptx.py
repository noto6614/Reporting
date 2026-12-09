"""Membuat file PowerPoint dari data dashboard."""
from datetime import date

from PIL import Image
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Inches, Pt

BLUE, NAVY, INK, MUTED = "0B4FC4", "08245C", "14233F", "52617D"
PALE, TRACK, WHITE, RED = "F1F6FE", "D5E3F9", "FFFFFF", "B42318"
BULAN = "Jan Feb Mar Apr Mei Jun Jul Agu Sep Okt Nov Des".split()
ROWS_PER_SLIDE = 18


def rgb(h):
    return RGBColor.from_string(h)


def tanggal(iso):
    if not iso:
        return "-"
    d = date.fromisoformat(iso)
    return f"{d.day} {BULAN[d.month - 1]} {d.year}"


def late(p):
    return bool(p["due"]) and p["status"] != "Selesai" and p["due"] < date.today().isoformat()


def short(s, n):
    s = " ".join(s.split())
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def box(s, x, y, w, h, fill):
    r = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(x), Inches(y), Inches(w), Inches(h))
    r.fill.solid()
    r.fill.fore_color.rgb = rgb(fill)
    r.line.fill.background()
    r.shadow.inherit = False


def put(s, x, y, w, h, t, size=12, color=INK, bold=False):
    tf = s.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h)).text_frame
    tf.word_wrap = True
    tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = 0
    tf.text = t
    for para in tf.paragraphs:
        para.font.size, para.font.bold, para.font.name = Pt(size), bold, "Segoe UI"
        para.font.color.rgb = rgb(color)


def bar(s, x, y, w, pct, h=0.12):
    box(s, x, y, w, h, TRACK)
    if pct:
        box(s, x, y, w * pct / 100, h, BLUE)


def table(s, x, y, widths, rows, row_h, size):
    t = s.shapes.add_table(len(rows), len(widths), Inches(x), Inches(y), Inches(sum(widths)),
                           Inches(row_h * len(rows))).table
    for i, w in enumerate(widths):
        t.columns[i].width = Inches(w)
    for r, row in enumerate(rows):
        t.rows[r].height = Inches(row_h)
        for c, v in enumerate(row):
            cell = t.cell(r, c)
            cell.text = v
            cell.vertical_anchor = MSO_ANCHOR.MIDDLE
            cell.margin_top = cell.margin_bottom = Inches(0.01)
            cell.margin_left = cell.margin_right = Inches(0.08)
            cell.fill.solid()
            cell.fill.fore_color.rgb = rgb(BLUE if r == 0 else PALE if r % 2 == 0 else WHITE)
            for para in cell.text_frame.paragraphs:
                para.font.size, para.font.bold, para.font.name = Pt(size), r == 0, "Segoe UI"
                para.font.color.rgb = rgb(WHITE if r == 0 else INK)


def new_slide(prs, title, sub):
    s = prs.slides.add_slide(prs.slide_layouts[5])
    box(s, 0, 0, 13.333, 1.05, BLUE)
    # Judul memakai placeholder supaya muncul di outline PowerPoint
    t = s.shapes.title
    t.left, t.top, t.width, t.height = Inches(0.45), Inches(0.12), Inches(12.4), Inches(0.5)
    t.text_frame.text = short(title, 70)
    t.text_frame.vertical_anchor = MSO_ANCHOR.MIDDLE
    t.text_frame.margin_left = 0
    para = t.text_frame.paragraphs[0]
    para.alignment = PP_ALIGN.LEFT
    para.font.size, para.font.bold, para.font.name = Pt(24), True, "Segoe UI"
    para.font.color.rgb = rgb(WHITE)
    s.shapes._spTree.append(t._element)  # pindahkan ke atas pita biru
    put(s, 0.45, 0.65, 12.4, 0.3, short(sub, 130), 12, TRACK)
    return s


def photo_column(s, photos, folder, x, y, w, h):
    photos = [p for p in photos if (folder / p["file"]).exists()][:3]
    if not photos:
        return
    slot = h / len(photos)
    for i, p in enumerate(photos):
        with Image.open(folder / p["file"]) as im:
            iw, ih = im.size
        room = slot - (0.35 if p["caption"] else 0.12)
        k = min(w / iw, room / ih)
        top = y + i * slot
        s.shapes.add_picture(str(folder / p["file"]), Inches(x), Inches(top), Inches(iw * k), Inches(ih * k))
        if p["caption"]:
            put(s, x, top + ih * k + 0.04, w, 0.25, short(p["caption"], 60), 10, MUTED)


def summary(prs, settings, projects):
    avg = int(sum(p["progress"] for p in projects) / len(projects) + 0.5) if projects else 0
    done = sum(p["status"] == "Selesai" for p in projects)
    chunks = [projects[i:i + 12] for i in range(0, len(projects), 12)] or [[]]
    for chunk in chunks:
        today = tanggal(date.today().isoformat())
        s = new_slide(prs, settings["title"], "  |  ".join(filter(None, [settings["subtitle"], today])))
        put(s, 0.45, 1.25, 1.8, 0.8, f"{avg}%", 40, BLUE, True)
        put(s, 2.3, 1.42, 10, 0.5, f"Rata-rata progress {len(projects)} project\n"
            f"{done} selesai, {sum(map(late, projects))} terlambat", 13, MUTED)
        for i, p in enumerate(chunk):
            y = 2.35 + i * 0.4
            put(s, 0.45, y, 5, 0.3, short(p["name"], 50), 12, INK, True)
            bar(s, 5.6, y + 0.07, 3, p["progress"])
            put(s, 8.75, y, 0.7, 0.3, f"{p['progress']}%", 12, INK, True)
            put(s, 9.5, y, 1.2, 0.3, "Terlambat" if late(p) else p["status"], 11, RED if late(p) else MUTED)
            put(s, 10.75, y, 1.25, 0.3, short(p["pic"] or "-", 15), 11, MUTED)
            put(s, 12.0, y, 1.2, 0.3, tanggal(p["due"]), 11, MUTED)


def project_slides(prs, p, folder):
    chunks = [p["lines"][i:i + ROWS_PER_SLIDE] for i in range(0, len(p["lines"]), ROWS_PER_SLIDE)] or [[]]
    for n, lines in enumerate(chunks):
        title = (f"({n + 1}/{len(chunks)}) " if len(chunks) > 1 else "") + p["name"]
        s = new_slide(prs, title, p["category"])
        photo_column(s, p["photos"], folder, 0.45, 1.3, 4.2, 5.8)
        facts = [("Progress", f"{p['progress']}%"), ("Status", "Terlambat" if late(p) else p["status"]),
                 ("PIC", short(p["pic"] or "-", 16)), ("Due date", tanggal(p["due"])), ("Prioritas", p["priority"])]
        for i, (k, v) in enumerate(facts):
            put(s, 4.95 + i * 1.6, 1.25, 1.55, 0.2, k, 10, MUTED)
            put(s, 4.95 + i * 1.6, 1.44, 1.55, 0.3, v, 13, RED if v == "Terlambat" else NAVY, True)
        bar(s, 4.95, 1.82, 7.93, p["progress"])
        y = 2.15
        if lines:
            small = len(lines) > 10
            row_h = 5.0 / (len(lines) + 1) if small else 0.36
            rows = [["Area", "Line", "Progress", "PIC", "Kendala / keterangan"]]
            rows += [[short(x["area"], 13), short(x["line"], 10), f"{x['progress']}%", short(x["pic"], 12),
                      short(x["problem"], 62 if small else 50)] for x in lines]
            table(s, 4.95, 2.1, [1.15, 0.95, 0.9, 1.05, 3.88], rows, row_h, 9 if small else 11)
            y = 2.25 + row_h * len(rows)
        # Teks project tampil selama masih ada ruang di bawah tabel
        for label, key in (("Kendala", "problem"), ("Tindak lanjut", "action"), ("Keterangan", "description"),
                           ("Expected impact", "impact")):
            body = short(p[key], 300)
            need = 0.4 + 0.22 * (len(body) // 90 + 1)
            if not body or y + need > 7.4:
                continue
            put(s, 4.95, y, 7.9, 0.25, label, 11, BLUE, True)
            put(s, 4.95, y + 0.23, 7.9, need - 0.3, body, 12)
            y += need


def build_pptx(settings, projects, folder):
    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    summary(prs, settings, projects)
    for p in projects:
        project_slides(prs, p, folder)
    return prs
