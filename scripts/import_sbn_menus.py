#!/usr/bin/env python3
"""Build the Six by Nico menu seed from the source workbook.

    python3 scripts/import_sbn_menus.py "path/to/SBN Cocktail Master.xlsx"

Writes supabase/seed/six-by-nico.json and prints a check report.

Rules (keep the data honest):
- Every drink, ingredient, amount, supplier, allergen, method and glass/garnish
  comes from the workbook, or (for A Christmas Carol) from the public menu page.
- Only clean-ups: trimmed spaces, obvious capital-letter typos in drink and
  ingredient names, course labels moved from the name into a tag.
- Nothing is guessed. Missing amounts use unit "tbc"; prices, bottle sizes and
  ABV are left unknown (null) because the workbook has none.
- The seed lives outside src/ so internal specs are never bundled into the
  public website.
"""
import json
import re
import sys
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "supabase" / "seed" / "six-by-nico.json"
WORKBOOK_NAME = "SBN Cocktail Master.xlsx"

VENUE = "Six by Nico"
AMM = "American Murder Mystery"
GP = "Guilty Pleasures"
XMAS = "A Christmas Carol"

# Obvious capital-letter typos only. Spelling of products is left as written.
NAME_FIXES = {
    "Apple CIder Spritz": "Apple Cider Spritz",
    "Blueberry pancake": "Blueberry Pancake",
    "Peach cooler": "Peach Cooler",
    "TIpsy Margarita": "Tipsy Margarita",
    "Root Beer float": "Root Beer Float",
    "Pumpkin spice espresso": "Pumpkin Spice Espresso",
}
ING_FIXES = {"GInger Beer": "Ginger Beer", "LIme": "Lime", "Crosship CItrus": "Crosship Citrus", "Lime juice ": "Lime juice"}
GLASS_FIXES = {"wine glass": "Wine", "highball": "Highball", "nick nora": "Nick & Nora", "nick & nora": "Nick & Nora",
               "coupe": "Coupe", "rocks": "Rocks", "teacup and saucer": "Teacup and saucer"}


def clean(v):
    return re.sub(r"\s+", " ", str(v)).strip() if v not in (None, "") else ""


def slug(t):
    return re.sub(r"(^-|-$)", "", re.sub(r"[^a-z0-9]+", "-", t.lower()))


def existing_ingredients():
    src = (ROOT / "src" / "lib" / "cocktails.ts").read_text()
    return {n.lower(): n for n in re.findall(r'\{ name: "([^"]+)", category:', src)}


EXISTING = existing_ingredients()


def split_name(raw):
    """'Peach cooler (C1)' -> ('Peach Cooler', 'Cocktail 1')."""
    text = clean(raw)
    course = None
    m = re.match(r"^(.*?)\s*\(([^)]*)\)\s*$", text)
    if m:
        text, label = m.group(1).strip(), m.group(2).strip()
        n = re.match(r"^(?:c|cocktail|cokctail)\s*(\d+)$", label, re.I)
        course = f"Cocktail {n.group(1)}" if n else label.title()
    return NAME_FIXES.get(text, text), course


def ingredient(raw_name, raw_amount, supplier=""):
    """Turn a workbook line into a recipe line without inventing measures."""
    name = ING_FIXES.get(raw_name if raw_name in ING_FIXES else clean(raw_name), clean(raw_name))
    note = None
    if name.endswith("*"):
        name, note = name.rstrip("*").strip(), "Marked * in source workbook"
    unit, amount = "ml", raw_amount
    low = name.lower()
    if low.startswith("top with "):
        name, unit, amount = name[9:].strip().capitalize(), "top", 1
    elif re.match(r"^bar ?spoon ", low):
        name, unit = re.sub(r"^bar ?spoon ", "", name, flags=re.I).strip().capitalize(), "barspoon"
    elif low.startswith("pinch "):
        name, unit = name[6:].strip().capitalize(), "pinch"
    elif low in ("mint", "mint leaf", "coriander leaf"):
        name, unit = name.split()[0].capitalize(), "leaf"
    elif low.startswith("small frozen blended tomato"):
        unit = "pc"
    if isinstance(amount, str):
        m = re.match(r"^(\d+(?:\.\d+)?)\s*slices?$", amount.strip(), re.I)
        if m:
            amount, unit = float(m.group(1)), "slice"
        else:
            raise ValueError(f"Unrecognised amount {amount!r} for {name}")
    if amount in (None, ""):
        amount, unit = 0, "tbc"
    name = EXISTING.get(name.lower(), name)
    line = {"name": name, "amount": float(amount), "unit": unit}
    if supplier:
        line["supplier"] = clean(supplier)
    if note:
        line["note"] = note
    return line


def method_type(text):
    """The first technique the method mentions: shake(r), mixing glass/stir for, or build/pour."""
    t = text.lower()
    hits = [(m.start(), kind) for kind, pat in (("Shake", r"shake"), ("Stir", r"mixing glass|\bstir for\b"), ("Build", r"\bbuild\b|\bpour\b"))
            for m in [re.search(pat, t)] if m]
    return min(hits)[1] if hits else ("Build" if t else "")


def glass_garnish(text):
    parts = [clean(p) for p in clean(text).split("/", 1)]
    glass = GLASS_FIXES.get(parts[0].lower(), parts[0]) if parts and parts[0] else ""
    garnish = parts[1] if len(parts) > 1 else ""
    return glass, garnish


def allergens(value):
    v = clean(value)
    if not v:
        return None  # not recorded in source
    if v.upper() == "N/A":
        return []
    return [a.strip().capitalize() for a in re.split(r",|&| and ", v) if a.strip()]


def read_alcoholic(ws, section, allergen_cols, supplier_col, sheet):
    drinks, cur, pending = [], None, []
    for r in range(2, ws.max_row + 1):
        a = ws.cell(r, 1).value
        b, c = ws.cell(r, 2).value, ws.cell(r, 3).value
        if clean(a):
            name, course = split_name(a)
            method = clean(ws.cell(r, 8).value)
            glass, garnish = glass_garnish(ws.cell(r, 9).value or "")
            alg = None
            for col in allergen_cols:
                alg = allergens(ws.cell(r, col).value)
                if alg is not None:
                    break
            cur = {"id": f"sbn-{slug(section)}-{slug(name)}", "name": name, "section": section, "glass": glass,
                   "garnish": garnish, "method": method_type(method), "steps": method,
                   "tags": ["six-by-nico"] + ([course.lower()] if course else []), "ingredients": [],
                   "source": f"{WORKBOOK_NAME} · sheet '{sheet}' row {r}", "custom": True}
            if alg is not None:
                cur["allergens"] = alg
            drinks.append(cur)
        if clean(a):
            pending = []
        if cur and clean(b):
            # A blank line between two ingredients of the same drink is a gap in the source.
            cur.setdefault("gaps", []).extend(pending)
            pending = []
            cur["ingredients"].append(ingredient(b, c, ws.cell(r, supplier_col).value))
        elif cur:
            pending.append(r)
    return drinks


def read_non_alc(ws, sheet):
    drinks = []
    for name_col, section in ((1, AMM), (5, GP)):
        cur, pending = None, []
        for r in range(2, ws.max_row + 1):
            a = ws.cell(r, name_col).value
            b, c = ws.cell(r, name_col + 1).value, ws.cell(r, name_col + 2).value
            if clean(a):
                name, course = split_name(a)
                name = f"{name} (Non-Alc)"
                cur = {"id": f"sbn-{slug(section)}-{slug(name)}", "name": name, "section": section, "glass": "",
                       "garnish": "", "method": "", "steps": "",
                       "tags": ["six-by-nico", "non-alcoholic"] + ([course.lower()] if course else []),
                       "ingredients": [], "source": f"{WORKBOOK_NAME} · sheet '{sheet}' row {r}", "custom": True,
                       "specNote": "Source lists ingredients and amounts only: no method, glass, garnish or allergens."}
                drinks.append(cur)
            if clean(a):
                pending = []
            if cur and clean(b):
                cur.setdefault("gaps", []).extend(pending)
                pending = []
                cur["ingredients"].append(ingredient(b, c))
            elif cur:
                pending.append(r)
    return drinks


# Public menu page, checked 2 Nov 2026. Ingredients are headline only: no measures.
XMAS_URL = "https://www.sixbynico.co.uk/christmas-carol/"
XMAS_DRINKS = [
    ("Fezziwig's Fig Punch", ["Bourbon", "Fig Jam", "Lemon"]),
    ("Very Merry Cherry & Almond Sour", ["Cherry Brandy", "Amaretto", "Cherry Soda"]),
    ("S-Pear Scrooge", ["Pear Liqueur", "Triple Sec"]),
    ("Mrs Cratchit's Christmas Pudding Float", ["Cognac", "Pedro Ximénez", "Dark Muscovado", "Cardamom", "Vanilla Crème Float"]),
    ("Baileys Espresso Martini", ["Baileys", "Frangelico", "Espresso", "Toasted Marshmallow"]),
]


def christmas():
    out = []
    for name, ings in XMAS_DRINKS:
        out.append({"id": f"sbn-{slug(XMAS)}-{slug(name)}", "name": name, "section": XMAS, "glass": "", "garnish": "",
                    "method": "", "steps": "", "tags": ["six-by-nico", "christmas"],
                    "ingredients": [{"name": EXISTING.get(i.lower(), i), "amount": 0.0, "unit": "tbc"} for i in ings],
                    "source": f"Six by Nico public menu, {XMAS_URL} (16 Nov – 3 Jan)", "custom": True,
                    "specNote": "Public menu lists headline ingredients only. Measures, method, glass, garnish and allergens to be added from the approved spec."})
    return out


def main(path):
    wb = openpyxl.load_workbook(path, data_only=True)
    drinks = (read_alcoholic(wb["AMM"], AMM, (12, 4), 5, "AMM")
              + read_alcoholic(wb["Guilty Pleasures"], GP, (4,), 5, "Guilty Pleasures")
              + read_non_alc(wb["AMMGuilty Pleasures Non-Alc"], "AMMGuilty Pleasures Non-Alc")
              + christmas())
    ids = [d["id"] for d in drinks]
    assert len(ids) == len(set(ids)), "duplicate drink ids"
    report = {}
    for d in drinks:
        gaps = d.pop("gaps", [])
        if gaps:
            d["specNote"] = (d.get("specNote", "") + f" Blank ingredient row in source (row {', '.join(map(str, gaps))}).").strip()
    # One spelling per ingredient: the first one met in the workbook ("Cherry Syrup" / "Cherry syrup").
    first = {}
    for d in drinks:
        for i in d["ingredients"]:
            i["name"] = first.setdefault(i["name"].lower(), i["name"])
    names = sorted({i["name"] for d in drinks for i in d["ingredients"]})
    new = [n for n in names if n.lower() not in EXISTING]
    seed = {
        "venue": {"name": VENUE, "menus": [AMM, GP, XMAS]},
        "sections": [AMM, GP, XMAS],
        "cocktails": drinks,
        # Unknown cost/size/strength stay null; the app shows them as "—" until filled in.
        "ingredients": [{"name": n, "category": "Uncategorised", "abv": None, "price": None, "bottleMl": None} for n in new],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(seed, indent=2, ensure_ascii=False) + "\n")
    for d in drinks:
        report.setdefault(d["section"], []).append(d)
    for sec, ds in report.items():
        print(f"\n{sec}: {len(ds)} drinks")
        for d in ds:
            alg = d.get("allergens")
            alg_s = "not recorded" if alg is None else (", ".join(alg) or "none (N/A)")
            print(f"  - {d['name']:<45} {len(d['ingredients'])} ingr · {d['method'] or '—':<5} · {d['glass'] or '—'} / {d['garnish'] or '—'} · allergens: {alg_s}"
                  + (f"  [{d['specNote']}]" if 'Blank' in d.get('specNote', '') else ""))
    print(f"\n{len(names)} ingredient names; {len(names) - len(new)} matched existing; {len(new)} new (no price/size/ABV).")
    print(f"Wrote {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else WORKBOOK_NAME)
