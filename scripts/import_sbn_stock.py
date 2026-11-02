#!/usr/bin/env python3
"""Build a site's stock seed from a Six by Nico stock count workbook.

    python3 scripts/import_sbn_stock.py "path/to/Aberdeen.xlsx"

Writes supabase/seed/six-by-nico-stock-aberdeen.json and prints a check report.
Uses only the standard library.

Rules (keep the data honest):
- Prices, sizes, quantities, suppliers and codes come from the workbook.
- An item updates an existing ingredient only when listed in MATCH: the same
  product, or the one stocked product that clearly fills a general ingredient.
  Recipes keep the general name; the brand is stored as `product`. Anything with
  several possible brands stays a separate entry until someone chooses.
- Repeated items become one entry. The price comes from the row with a counted
  quantity and the counts are added together.
- Pack prices become per-bottle prices, because cost maths works per bottle.
- A blank quantity means out of stock (0): the sheet values those rows at 0 and
  the owner confirmed it. Strength is only taken from a percentage printed in
  the item name. Nothing else is guessed.
"""
import datetime
import json
import posixpath
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "supabase" / "seed" / "six-by-nico-stock-aberdeen.json"
LOCATION = "Aberdeen"
SHEET = "StockCount"
SKIP_ROWS = {7: "Cook Book is not a drink or ingredient"}
WINE_MENU = "Stock wines"  # not a menu: see STOCK_WINES in src/lib/wines.ts
M = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"

# Workbook row -> existing ingredient it updates.
MATCH = {
    9: "Prosecco", 53: "Vanilla vodka", 60: "Sailor Jerry", 73: "Aperol", 74: "Baileys", 75: "Triple Sec",
    77: "Coffee Liqueur", 78: "Limoncello", 82: "Campari", 83: "Frangelico", 85: "Sweet Vermouth", 86: "Orange Bitters",
    107: "Ginger Ale", 108: "Ginger Beer", 112: "Grapefruit Soda", 117: "Angostura Bitters", 118: "Foamer",
    123: "Peach syrup", 124: "Dark Rum", 125: "Gingerbread Syrup", 135: "Orgeat",
    # House picks chosen by the owner where several brands could fit.
    44: "Gin", 103: "Cola", 109: "Tonic Water", 116: "Soda Water", 120: "Vodka",
}
# The same item listed more than once: every repeat row points at its group.
REPEATS = [(44, 119, 149), (73, 144), (77, 148), (82, 127, 157), (110, 153), (116, 159), (120, 147), (121, 140), (122, 143), (124, 142), (128, 160)]
# Sizes where the item name and the unit column disagree; the name is used.
SIZE_FROM_NAME = {131: 1750, 139: 750}
# Rows with no unit, sized by the owner: the usual 70cl bottle, and a 200ml soda.
OWNER_SIZES = {145: 700, 146: 700, 150: 700, 151: 700, 152: 700, 154: 700, 155: 700, 156: 700, 158: 200}
CATEGORIES = {
    "SPARKLING": "Wine / Sparkling", "WHITE WINE": "Wine / White", "RED WINE": "Wine / Red", "ROSE": "Wine / Rosé",
    "ORANGE": "Wine / Orange", "Matching Wine - CIRCUS": "Wine / Circus matching", "GIN": "Spirits / Gin",
    "VODKA": "Spirits / Vodka", "RUM": "Spirits / Rum", "WHISKEY": "Spirits / Whiskey", "TEQUILA/MEZCAL": "Spirits / Agave",
    "COGNAC": "Spirits / Brandy", "LIQUEUR": "Liqueurs / Other", "BEER & CIDER": "Beer & Cider", "SOFT DRINKS": "Mixers",
    "WATER": "Water",
}
# Mixed sections of the sheet (cocktail list, aperitifs) have no usable category.
ROW_CATEGORIES = {
    84: "Liqueurs / Other", 86: "Bitters", 87: "Bitters", 116: "Mixers", 117: "Bitters", 118: "Other", 120: "Spirits / Vodka",
    121: "Liqueurs / Other", 122: "Spirits / Agave", 123: "Syrups", 124: "Spirits / Rum", 125: "Syrups", 126: "Wine / Fortified",
    128: "Wine / Fortified", 129: "Liqueurs / Other", 130: "Liqueurs / Other", 131: "Mixers", 132: "Liqueurs / Other",
    133: "Liqueurs / Other", 134: "Liqueurs / Other", 135: "Syrups", 136: "Liqueurs / Other", 137: "Liqueurs / Other",
    138: "Syrups", 139: "Spirits / Rum", 141: "Liqueurs / Other", 145: "Liqueurs / Other", 146: "Liqueurs / Other",
    150: "Wine / Fortified", 151: "Wine / Fortified", 152: "Spirits / Gin", 154: "Syrups", 155: "Liqueurs / Other",
    156: "Liqueurs / Other", 158: "Mixers", 83: "Liqueurs / Other", 82: "Liqueurs / Bitter", 85: "Wine / Fortified",
}
NAME_FIXES = {"GInger": "Ginger", "pinot Grigio": "Pinot Grigio"}


def read_sheet(path, title):
    z = zipfile.ZipFile(path)
    shared = ["".join(t.text or "" for t in si.iter(M + "t")) for si in ET.fromstring(z.read("xl/sharedStrings.xml"))]
    rels = {r.get("Id"): r.get("Target") for r in ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))}
    sheet = next(s for s in ET.fromstring(z.read("xl/workbook.xml")).find(M + "sheets") if s.get("name") == title)
    target = rels[sheet.get(R + "id")].lstrip("/")
    root = ET.fromstring(z.read(target if target.startswith("xl/") else posixpath.join("xl", target)))
    rows = {}
    for row in root.iter(M + "row"):
        cells = {}
        for c in row.findall(M + "c"):
            v = c.find(M + "v")
            if v is not None and v.text not in (None, ""):
                cells[re.match(r"[A-Z]+", c.get("r")).group()] = shared[int(v.text)] if c.get("t") == "s" else v.text
        rows[int(row.get("r"))] = cells
    return rows


def number(v):
    return float(v) if v not in (None, "") else None


def clean_name(text):
    text = re.sub(r"\s+", " ", text).strip()
    text = re.sub(r"[, ]+\d+(?:\.\d+)?\s*(?:cl|ml)$", "", text, flags=re.I)
    text = re.sub(r"\s+1L PET$", "", text)
    for bad, good in NAME_FIXES.items():
        text = text.replace(bad, good)
    return text


def pack(unit):
    """"24x330ml" -> (24, 330). Blank -> (1, None)."""
    m = re.fullmatch(r"(\d+)x(\d+(?:\.\d+)?)(ml|cl|L)", (unit or "").strip())
    if not m:
        return 1, None
    return int(m[1]), float(m[2]) * {"ml": 1, "cl": 10, "L": 1000}[m[3]]


def abv_from_name(text):
    m = re.search(r"(\d+(?:\.\d+)?)%", text)
    return float(m[1]) if m else None


def wine_fields(text):
    """Only Circus rows spell out producer and origin; other rows keep the full description as the name."""
    m = re.fullmatch(r"(.+?)\s*\n?\(([^()]+), ([^(),]+)\)", text.strip(), re.S)
    if not m:
        return {"name": clean_name(text), "producer": "", "region": "", "country": ""}
    name, producer = clean_name(m[1]).rsplit(", ", 1)
    return {"name": name, "producer": producer, "region": m[2].strip(), "country": m[3].strip()}


def main():
    sheet = read_sheet(sys.argv[1], SHEET)
    as_of = (datetime.date(1899, 12, 30) + datetime.timedelta(days=int(float(sheet[4]["C"])))).isoformat()
    source = f"{LOCATION} stock count, week ending {as_of}"
    group_of = {r: g for g in REPEATS for r in g}
    rows = [r for r in sorted(sheet) if r >= 7 and sheet[r].get("G")]
    items, used = [], set()
    for r in rows:
        if r in SKIP_ROWS or r in used:
            continue
        group = group_of.get(r, (r,))
        used.update(group)
        counted = [g for g in group if sheet[g].get("I")]
        main_row = counted[0] if counted else group[0]
        c = sheet[main_row]
        category_key = (c.get("D") or "").strip()
        count, ml = pack(next((sheet[g].get("H") for g in group if sheet[g].get("H")), None))
        pack_price = number(c.get("J"))
        ml = SIZE_FROM_NAME.get(main_row) or OWNER_SIZES.get(main_row) or ml
        product = clean_name(c["G"])
        qty = round(sum(number(sheet[g]["I"]) for g in counted), 3) if counted else 0.0
        item = {
            "rows": list(group), "product": product, "updates": MATCH.get(main_row) or MATCH.get(group[0]),
            "category": ROW_CATEGORIES.get(main_row) or ROW_CATEGORIES.get(group[0]) or CATEGORIES.get(category_key, "Other"),
            "price": round(pack_price / count, 4), "bottleMl": ml, "abv": abv_from_name(product),
            "supplier": (c.get("E") or "").strip() or None,
            "itemCode": code if (code := (c.get("F") or "").strip()) and " " not in code else None,
            "qty": qty, "unit": (c.get("H") or "").strip() or None,
        }
        if category_key in ("SPARKLING", "WHITE WINE", "RED WINE", "ROSE", "ORANGE", "Matching Wine - CIRCUS"):
            fields = wine_fields(c["G"])
            item["product"] = ", ".join(x for x in (fields["name"], fields["producer"]) if x)
            item["wine"] = {**fields, "section": WINE_MENU, "tags": [category_key.title().replace("Matching Wine - Circus", "Circus matching").strip().lower()], "source": source}
        items.append(item)
    OUT.write_text(json.dumps({"location": LOCATION, "asOf": as_of, "source": source, "skipped": SKIP_ROWS, "items": items}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"{len(rows)} rows -> {len(items)} items ({sum(1 for i in items if i['updates'])} update existing, {sum(1 for i in items if not i['updates'])} new, {sum(1 for i in items if 'wine' in i)} wines), in stock {sum(1 for i in items if i['qty'] > 0)}")
    print("value check:", round(sum(number(sheet[r].get("K")) or 0 for r in rows), 3), "workbook says", sheet[5]["K"])


if __name__ == "__main__":
    main()
