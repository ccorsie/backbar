import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";

export const Route = createFileRoute("/_authenticated/calculators")({
  head: () => meta("Calculators", "Syrup, dilution and batching calculators for your home bar."),
  component: Calculators,
});

const Num = ({ label, v, set }: { label: string; v: number; set: (n: number) => void }) => (
  <label className="block"><span className="label">{label}</span><input type="number" className="field mt-1 w-full" value={v} onChange={(e) => set(+e.target.value)} /></label>
);
const Out = ({ label, v }: { label: string; v: string }) => (
  <div className="flex justify-between border-t border-border pt-2"><span className="text-muted-foreground">{label}</span><span className="font-display text-xl text-primary">{v}</span></div>
);

function Calculators() {
  const [water, setWater] = useState(500); const [ratio, setRatio] = useState(1);
  const [ml, setMl] = useState(90); const [abv, setAbv] = useState(30); const [dil, setDil] = useState(25);
  const [batchMl, setBatchMl] = useState(100); const [serves, setServes] = useState(10);
  const [spiritMl, setSpiritMl] = useState(700); const [spiritAbv, setSpiritAbv] = useState(40); const [targetAbv, setTargetAbv] = useState(20);
  const finalVol = ml * (1 + dil / 100);
  return (
    <main className="mx-auto max-w-5xl px-5 py-10">
      <PageTitle title="Calculators" sub="Handy maths for syrups, dilution and batching." />
      <div className="grid gap-4 md:grid-cols-2">
        <section className="panel space-y-3">
          <h2 className="font-display text-2xl">Simple syrup</h2>
          <Num label="Water (ml)" v={water} set={setWater} />
          <Num label="Sugar : water ratio" v={ratio} set={setRatio} />
          <Out label="Sugar needed" v={`${Math.round(water * ratio)} g`} />
          <Out label="Approx. yield" v={`${Math.round(water + water * ratio * 0.62)} ml`} />
        </section>
        <section className="panel space-y-3">
          <h2 className="font-display text-2xl">Dilution & strength</h2>
          <Num label="Drink volume before ice (ml)" v={ml} set={setMl} />
          <Num label="Strength before ice (%)" v={abv} set={setAbv} />
          <Num label="Dilution (%) — stir ~20, shake ~25" v={dil} set={setDil} />
          <Out label="Final volume" v={`${Math.round(finalVol)} ml`} />
          <Out label="Final strength" v={`${((ml * abv) / finalVol).toFixed(1)}%`} />
        </section>
        <section className="panel space-y-3">
          <h2 className="font-display text-2xl">Batching</h2>
          <Num label="One drink, no water (ml)" v={batchMl} set={setBatchMl} />
          <Num label="Servings" v={serves} set={setServes} />
          <Out label="Batch volume" v={`${batchMl * serves} ml`} />
          <Out label="Water to add (20%)" v={`${Math.round(batchMl * serves * 0.2)} ml`} />
        </section>
        <section className="panel space-y-3">
          <h2 className="font-display text-2xl">Liqueur maker</h2>
          <Num label="Spirit (ml)" v={spiritMl} set={setSpiritMl} />
          <Num label="Spirit strength (%)" v={spiritAbv} set={setSpiritAbv} />
          <Num label="Target strength (%)" v={targetAbv} set={setTargetAbv} />
          <Out label="Syrup / water to add" v={`${Math.max(0, Math.round((spiritMl * spiritAbv) / (targetAbv || 1) - spiritMl))} ml`} />
        </section>
      </div>
    </main>
  );
}
