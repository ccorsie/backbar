import { useEffect, useState } from "react";
import { parsePrice, priceInput } from "@/lib/prices";

/** A price box in the bar's currency. Blank = no price; it reports only prices it accepts (0 or more, to the penny). */
export function PriceField({ value, onChange, currency, label, className = "w-24" }: {
  value: number | null; onChange: (p: number | null) => void; currency: string; label: string; className?: string;
}) {
  const [text, setText] = useState(priceInput(value));
  // Follow changes made elsewhere (the other page, a "Use" suggestion) unless the box already says the same price.
  useEffect(() => { if (parsePrice(text) !== value) setText(priceInput(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const bad = parsePrice(text) === undefined;
  return (
    <span className="inline-flex items-center gap-1">
      <span className="text-muted-foreground" aria-hidden>{currency.trim()}</span>
      <input
        className={`field ${className} ${bad ? "border-destructive" : ""}`} inputMode="decimal" placeholder="—" aria-label={label} aria-invalid={bad || undefined}
        value={text}
        onChange={(e) => { setText(e.target.value); const p = parsePrice(e.target.value); if (p !== undefined) onChange(p); }}
        onBlur={() => { if (!bad) setText(priceInput(value)); }}
      />
    </span>
  );
}
