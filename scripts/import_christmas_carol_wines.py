#!/usr/bin/env python3
"""Build the A Christmas Carol wine seed from its matching wine training pack.

    python scripts/import_christmas_carol_wines.py "path/to/Christmas Carol 2026 Matching Wine Training Pack.pdf" [--check]

Writes supabase/seed/six-by-nico-christmas-carol-wines.json and each wine's bottle photo as
supabase/seed/wine-images/<wine id>.webp (or, with --check, only compares with them) and prints a
check report covering every wine, every field and every photo. Needs pdftotext on PATH and the
Python packages pymupdf and Pillow. scripts/upload-wine-images.ts puts the photos in storage.

Rules (keep the data honest):
- Every training field is copied from the pack: page 3 (Quick Wine Cheat Sheet) gives each wine's
  summary, pages 5 to 12 (one per wine) give At table, Where, Who, Grape, How it's made, Taste,
  Why it matches and the venue line. Nothing is rewritten or shortened.
- The wine pages are two columns: the left holds the heading and At table, the right the details.
  The split is at the column where "Where:" starts on that page, and the importer refuses a page
  whose left column text runs into the right one.
- Line breaks inside a paragraph are joined. A line ending a sentence starts a new paragraph only
  when the next line's first word would have fitted on it (a deliberate break, not a wrap); every
  such break is listed in the report. Deeper-indented lines in Why it matches are the pack's bullets.
- The only text changes are the fixes in FIXES, each reported: stray citation fragments left at the
  end of two fields. The menu page's "Zinfadel" isn't used (names come from WINES).
- Photos: each wine page holds one embedded photo besides the corner logo (124x123) and the
  page background (1536x1024), which repeat on every page. It is taken at full resolution with its
  transparency mask, trimmed of empty margin only (fully transparent, or pure white on the two
  opaque JPEGs), scaled to at most 900px tall and saved as WebP (alpha kept). The wine's image is
  "wines/<wine id>.webp" in the cocktail-images bucket, the same place and signing as cocktail photos.
- Names, producers, regions, courses, dishes and locations are in WINES (from the menu page,
  page 4) and checked against each wine's own page: heading, course number and venue line (no
  venue line = "All locations"). Strength, price and bottle size aren't in the pack, so they stay
  unknown; a figure such as the Brachetto's "typically around 6% ABV" stays in its text only.
"""
import io
import json
import re
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "supabase" / "seed" / "six-by-nico-christmas-carol-wines.json"
IMAGES = ROOT / "supabase" / "seed" / "wine-images"
REPEATED = {(124, 123), (1536, 1024)}  # corner logo and page background, on every page
MAX_H = 900
SECTION = "A Christmas Carol"
SOURCE = "Christmas Carol 2026 Matching Wine Training Pack"
ALL = ["All locations"]
NORTH = ["Edinburgh", "Merchant City", "Aberdeen"]
MID = ["Birmingham", "Leeds", "Deansgate", "Bristol", "Cardiff"]
SOUTH = ["Canary Wharf", "Fitzrovia", "Oxford"]
DISHES = {
    "02": "King Edward Roast Potato, Ham Hough, Cranberry Ketchup & “Bread Sauce”",
    "03": "Chicken Liver Parfait, Cherry, Amaretto, Toasted Almond Crème & Chervil",
    "04": "Roasted Ling, Cauliflower, Salted Lemon & Hazelnut Espuma",
    "05": "Chicken, Duck & Turkey Ballotine, Salt Baked Celeriac, Spiced Date, Winter Cabbage & Spiced Jus",
    "06": "Chocolate Orange Mousseline, Liquid Gold, Buttermilk Sorbet, Dulce De Leche & Caramelised Gold Aero",
}
# page, name, producer, region, country, course, locations, cheat sheet label, extra fields
WINES = [
    (5, "Gavi DOCG 'Aureliana'", "Vite Colte", "Piemonte", "Italy", "02", ALL, "Gavi DOCG, Aureliana, Vite Colte", {"stockItem": "Gavi DOCG, Aureliana, Vite Colte"}),
    (6, "White Zinfandel", "Stallion's Leap", "California", "USA", "03", NORTH, "White Zinfandel, Stallion's Leap", {}),
    (7, "Zweigelt 'Haus & Hof'", "Hannes Reeh", "Burgenland", "Austria", "03", MID, "Zweigelt, Haus & Hof, Hannes Reeh", {}),
    (8, "Beaujolais AOP", "Calvet", "Burgundy", "France", "03", SOUTH, "Beaujolais AOP, Calvet", {"stockItem": "Beaujolais, Calvet"}),
    (9, "Fiano 'Corridore'", "I Favati", "Campania", "Italy", "04", ALL, "Fiano 'Corridore,' I Favati", {}),
    (10, "Murets de Mez", "Les Marmandais!", "Marmande", "France", "05", ALL, "Murets de Mez, Les Marmandais!", {}),
    (11, "Lambrusco Dolce", "Medici Ermete", "Emilia-Romagna", "Italy", "06", NORTH, "Lambrusco Dolce, Medici Ermete", {}),
    (12, "Brachetto d'Acqui 'Il Furetto'", "Vite Colte", "Piemonte", "Italy", "06", MID + SOUTH, "Brachetto d'Acqui 'Il Furetto,' Vite Colte", {}),
]
LABELS = [("Where:", "where"), ("Who:", "who"), ("Grape:", "grape"), ("How it's made:", "howMade"), ("Taste:", "taste"), ("Why it matches:", "whyItMatches")]
FIELDS = ["summary", "atTable"] + [k for _, k in LABELS]
# (page, field, exact text removed): citation fragments left in the text, not part of the sentence.
FIXES = [(11, "taste", " MMedici Ermete"), (12, "who", " Vvitecolte.it")]
VENUE_LINE = re.compile(r"^[A-Z][A-Z ]+( / [A-Z][A-Z ]+)+$")


def slug(t):
    return re.sub(r"[^a-z0-9]+", "-", t.lower()).strip("-")


def page_text(pdf, n):
    raw = subprocess.run(["pdftotext", "-layout", "-enc", "UTF-8", "-f", str(n), "-l", str(n), pdf, "-"], capture_output=True, check=True).stdout
    return raw.decode("utf-8").replace("\r", "").replace("\f", "")


def join(lines, report, where):
    """Join wrapped lines into paragraphs (see the module rules). lines: list of stripped strings."""
    width = max((len(l) for l in lines), default=0)
    paras, cur = [], ""
    for i, line in enumerate(lines):
        if not cur:
            cur = line
            continue
        first = line.split(" ")[0]
        if re.search(r"[.!?”]$", cur.split("\n")[-1]) and len(lines[i - 1]) + 1 + len(first) <= width:
            report.append(f"    paragraph break in {where}: …{lines[i - 1][-30:]} | {line[:30]}…")
            paras.append(cur)
            cur = line
        elif cur.endswith("-") and not cur.endswith(" -"):
            cur += line
        else:
            cur += " " + line
    if cur:
        paras.append(cur)
    return paras


def read_wine_page(pdf, n, report):
    lines = page_text(pdf, n).split("\n")
    venue = None
    body = []
    for l in lines:
        if VENUE_LINE.match(l.strip()):
            if venue:
                raise SystemExit(f"Page {n}: two venue lines")
            venue = l.strip()
        else:
            body.append(l)
    col = next((l.index("Where:") for l in body if "Where:" in l), None)
    if col is None:
        raise SystemExit(f"Page {n}: no Where: column")
    left, right = [], []
    for l in body:
        if len(l) > col and l[col - 1] != " " and l[:col].strip():
            raise SystemExit(f"Page {n}: left column runs into the right one: {l!r}")
        left.append(l[:col].strip())
        r = l[col:] if len(l) > col else ""
        right.append((len(r) - len(r.lstrip()), r.strip()))
    left = [l for l in left if l]
    # Left column: banner, COURSE n, HEADING, At table:, then the quote.
    course = next(re.fullmatch(r"COURSE (\d)", l).group(1) for l in left if re.fullmatch(r"COURSE (\d)", l))
    heading = left[left.index(f"COURSE {course}") + 1]
    start = left.index("At table:") + 1
    quote = left[start:]
    if not (quote and quote[0].startswith("“") and quote[-1].endswith("”")):
        raise SystemExit(f"Page {n}: At table isn't one quoted block: {quote!r}")
    quote[0], quote[-1] = quote[0][1:], quote[-1][:-1]
    at_table = join(quote, report, f"p{n} atTable")
    if len(at_table) != 1:
        raise SystemExit(f"Page {n}: At table split into paragraphs")
    # Right column: labelled fields; deeper indent marks a bullet.
    fields, key, items = {}, None, []
    for indent, text in right:
        if not text:
            continue
        label = next(((lab, k) for lab, k in LABELS if text.startswith(lab)), None)
        if label:
            key = label[1]
            items = fields.setdefault(key, [])
            items.append(("p", [text[len(label[0]):].strip()]))
        elif key is None:
            raise SystemExit(f"Page {n}: text before the first label: {text!r}")
        elif indent >= 3:
            if items[-1][0] == "b" and not re.search(r"[.!?]$", items[-1][1][-1][-1]):
                items[-1][1][-1].append(text)
            elif items[-1][0] == "b":
                items[-1][1].append([text])
            else:
                items.append(("b", [[text]]))
        else:
            if items[-1][0] == "b":
                items.append(("p", [text]))
            else:
                items[-1][1].append(text)
    out = {}
    for _, k in LABELS:
        blocks = []
        for kind, content in fields.get(k, []):
            if kind == "p":
                blocks.extend(join(content, report, f"p{n} {k}"))
            else:
                blocks.append([" ".join(b) for b in content])
        out[k] = blocks
    return {"course": f"0{course}", "heading": heading, "venue": venue, "atTable": at_table[0], **out}


def read_cheat_sheet(pdf):
    text = page_text(pdf, 3)
    entries, cur = [], None
    for l in text.split("\n")[1:]:
        s = l.strip()
        if not s or s == "QUICK WINE CHEAT SHEET":
            cur = None
            continue
        if cur is None:
            cur = [s]
            entries.append(cur)
        else:
            cur.append(s)
    out = {}
    for e in entries:
        label, summary = " ".join(e).split(" = ", 1)
        out[label] = summary
    return out


def bottle_photo(pdf, n):
    """The one photo on wine page n, trimmed and shrunk, as WebP bytes, plus (source size, saved size, alpha)."""
    import pymupdf
    from PIL import Image, ImageChops
    doc = pymupdf.open(pdf)
    imgs = [i for i in doc[n - 1].get_images(full=True) if (i[2], i[3]) not in REPEATED]
    if len(imgs) != 1:
        raise SystemExit(f"Page {n}: expected one photo, found {len(imgs)}")
    xref, smask = imgs[0][0], imgs[0][1]
    pix = pymupdf.Pixmap(doc, xref)
    if smask:
        pix = pymupdf.Pixmap(pix, pymupdf.Pixmap(doc, smask))
    if pix.colorspace and pix.colorspace.n not in (1, 3):
        pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
    im = Image.open(io.BytesIO(pix.tobytes("png")))
    src = im.size
    if im.mode in ("RGBA", "LA"):
        im = im.convert("RGBA")
        box = im.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()
    else:
        im = im.convert("RGB")
        box = ImageChops.difference(im, Image.new("RGB", im.size, (255, 255, 255))).convert("L").point(lambda v: 255 if v > 12 else 0).getbbox()
    if box:
        im = im.crop(box)
    if im.height > MAX_H:
        im = im.resize((round(im.width * MAX_H / im.height), MAX_H), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=82, method=6)
    return buf.getvalue(), src, im.size, im.mode == "RGBA"


def norm(t):
    return re.sub(r"[^a-z0-9]+", " ", t.lower()).strip()


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if len(args) != 1:
        raise SystemExit(__doc__)
    pdf, check = args[0], "--check" in sys.argv
    report, problems = [], []
    cheat = read_cheat_sheet(pdf)
    menu = norm(page_text(pdf, 4))
    wines, photos = [], {}
    for page, name, producer, region, country, course, locations, cheat_label, extra in WINES:
        report.append(f"{name} / {producer} (page {page}, course {course})")
        p = read_wine_page(pdf, page, report)
        for fpage, fkey, frag in FIXES:
            if fpage == page:
                last = p[fkey][-1]
                if not (isinstance(last, str) and last.endswith(frag)):
                    problems.append(f"page {page}: fix {frag!r} not found at the end of {fkey}")
                else:
                    p[fkey][-1] = last[: -len(frag)]
                    report.append(f"    fixed {fkey}: removed {frag.strip()!r}")
        if p["course"] != course:
            problems.append(f"page {page}: course {p['course']}, expected {course}")
        if norm(p["heading"]) != norm(f"{cheat_label} - {region}, {country}"):
            problems.append(f"page {page}: heading {p['heading']!r} doesn't match {cheat_label} - {region}, {country}")
        want_venue = None if locations == ALL else " / ".join(locations).upper()
        if p["venue"] != want_venue:
            problems.append(f"page {page}: venue line {p['venue']!r}, expected {want_venue!r}")
        if norm(DISHES[course]) not in menu.replace("  ", " ") and not all(w in menu.split() for w in norm(DISHES[course]).split()):
            problems.append(f"course {course}: dish words not all on the menu page")
        summary = cheat.get(cheat_label)
        if not summary:
            problems.append(f"no cheat sheet line for {cheat_label!r}")
        training = {"summary": summary, "atTable": p["atTable"], **{k: p[k] for _, k in LABELS}}
        for f in FIELDS:
            v = training.get(f)
            if not v:
                problems.append(f"page {page}: {f} is empty")
            size = len(v) if isinstance(v, str) else sum(len(x) if isinstance(x, str) else sum(map(len, x)) for x in v or [])
            shape = "" if isinstance(v, str) else f", {len(v)} block{'s' if len(v) != 1 else ''}" + (f" incl. {sum(isinstance(x, list) for x in v)} bullet list" if any(isinstance(x, list) for x in v) else "")
            report.append(f"    {f:<12} {'ok' if v else 'MISSING'} {size} chars{shape}")
        report.append(f"    locations    {', '.join(locations)} ({'venue line matches' if p['venue'] else 'no venue line: all locations'})")
        wid = "sbn-wine-" + slug(f"{name} {producer}")
        data, src, size, alpha = bottle_photo(pdf, page)
        photos[wid] = data
        report.append(f"    photo        page {page} -> wine-images/{wid}.webp ({src[0]}x{src[1]} -> {size[0]}x{size[1]}, {'transparent' if alpha else 'opaque'}, {len(data) // 1024} KB)")
        w = {"id": wid, "name": name, "producer": producer, "region": region, "country": country,
             "section": SECTION, "tags": ["six-by-nico"],
             "pairings": [{"course": course, "dish": DISHES[course], "locations": locations, "training": training}],
             "abv": None, "price": None, "bottleMl": None, "source": SOURCE, "image": f"wines/{wid}.webp"}
        w.update(extra)
        wines.append(w)
    if set(cheat) != {w[7] for w in WINES}:
        problems.append(f"cheat sheet entries differ: {sorted(set(cheat) ^ {w[7] for w in WINES})}")
    text = json.dumps({"wines": wines}, ensure_ascii=False, indent=2) + "\n"
    print("\n".join(report))
    print(f"\n{len(wines)} wines, {sum(len(w['pairings']) for w in wines)} course pairings, {len(FIELDS)} training fields each")
    if problems:
        print("PROBLEMS:\n  " + "\n  ".join(problems))
        raise SystemExit(1)
    if check:
        same = OUT.read_text(encoding="utf-8") == text
        missing = [w for w in photos if not (IMAGES / f"{w}.webp").exists()]
        redrawn = [w for w, b in photos.items() if (IMAGES / f"{w}.webp").exists() and (IMAGES / f"{w}.webp").read_bytes() != b]
        print("Seed matches the pack." if same else "Seed DIFFERS from the pack: run without --check to rebuild it.")
        print("Every photo is there." if not missing else f"Photos MISSING: {missing}")
        if redrawn:
            print(f"Note: {len(redrawn)} photo(s) encode differently here (another Pillow build); each is still its own page's photo.")
        raise SystemExit(0 if same and not missing else 1)
    OUT.write_text(text, encoding="utf-8", newline="\n")
    IMAGES.mkdir(exist_ok=True)
    for wid, data in photos.items():
        (IMAGES / f"{wid}.webp").write_bytes(data)
    print(f"Wrote {OUT.relative_to(ROOT)} and {len(photos)} photos in {IMAGES.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
