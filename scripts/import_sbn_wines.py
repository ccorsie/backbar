#!/usr/bin/env python3
"""Build the Six by Nico wine seed from the course-by-course wine list.

    python3 scripts/import_sbn_wines.py "path/to/The Wines.txt"

Writes supabase/seed/six-by-nico-wines.json and prints a check report.

Rules (keep the data honest):
- Every wine, producer, region, course, dish and location comes from the file.
- A wine listed on two courses becomes one wine with two pairings.
- Nothing is guessed. Strength, price, bottle size, tasting notes and allergens
  aren't in the file, so they stay unknown. "All locations" is kept as written.
- The courses are those of American Murder Mystery, confirmed against the public
  menu page (the file itself doesn't name the menu).
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "supabase" / "seed" / "six-by-nico-wines.json"
AMM = "American Murder Mystery"
SOURCE = "The Wines (course-by-course wine list)"


def slug(t):
    t = t.replace("ü", "u")
    return re.sub(r"[^a-z0-9]+", "-", t.lower()).strip("-")


def parse(text):
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    wines, course, dish, i = {}, None, None, 0
    while i < len(lines):
        line = lines[i]
        if re.fullmatch(r"\d{2}", line):
            course, dish = line, lines[i + 1]
            i += 2
        elif " — " in line and course:
            label, origin = line.split(" — ", 1)
            name, producer = label.split(", ", 1)
            region, country = origin.rsplit(", ", 1)
            locations = [x.strip() for x in lines[i + 1].split(",")]
            key = (name, producer)
            wine = wines.setdefault(key, {
                "id": "sbn-wine-" + slug(f"{name} {producer}"), "name": name, "producer": producer,
                "region": region, "country": country, "section": AMM, "tags": ["six-by-nico"],
                "pairings": [], "abv": None, "price": None, "bottleMl": None, "source": SOURCE,
            })
            wine["pairings"].append({"course": course, "dish": dish, "locations": locations})
            i += 2
        else:
            i += 1  # title lines
    return list(wines.values())


def main():
    wines = parse(Path(sys.argv[1]).read_text(encoding="utf-8"))
    OUT.write_text(json.dumps({"wines": wines}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    rows = sum(len(w["pairings"]) for w in wines)
    print(f"{len(wines)} wines, {rows} course pairings -> {OUT.relative_to(ROOT)}")
    for w in wines:
        print(f"  {w['name']} / {w['producer']}: courses {', '.join(p['course'] for p in w['pairings'])}")


if __name__ == "__main__":
    main()
