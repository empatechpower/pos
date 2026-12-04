import { useEffect, useState } from "react";
import { formatMoney, kg, parseKg, weighedPrice, type MenuEntry } from "@pos/core";
import { ProtoModal } from "../proto/ProtoDialog";
import { readScale, scaleSource } from "../scale";

/**
 * Weigh an item sold by weight (its price is per kg). With a scale, the weight is read from it (press Weigh again to read it again); without
 * one, it is typed in kilograms and the line says so. Shows the price before it goes on the order.
 */
export function WeighDialog({ item, perKgCents, onWeighed, onClose }: { item: MenuEntry; perKgCents: number; onWeighed: (grams: number, manual: boolean) => void; onClose: () => void }) {
  const source = scaleSource();
  const [grams, setGrams] = useState<number | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const weigh = async () => { setBusy(true); const r = await readScale(); setBusy(false); if (r) { setGrams(r.grams); setTyped(""); } };
  useEffect(() => { if (source) void weigh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const typedGrams = parseKg(typed);
  const g = typed ? typedGrams : grams;
  const manual = !!typed || !source;
  return (
    <ProtoModal title={`Weigh ${item.name}`} onClose={onClose}>
      <p className="muted">{formatMoney(perKgCents)} per kg. {source === "pretend" ? "Pretend scale (testing): the weight is made up." : "No scale connected: type the weight."}</p>
      {source && <div className="row" style={{ alignItems: "center", gap: 12 }}><b style={{ fontSize: 28 }} aria-live="polite">{grams !== null ? `${kg(grams)} kg` : "—"}</b><button className="secondary" disabled={busy} onClick={() => void weigh()}>{busy ? "Weighing…" : "Weigh again"}</button></div>}
      <label className="field">{source ? "Or type the weight (kg)" : "Weight (kg)"}<input inputMode="decimal" autoFocus={!source} placeholder="0.450" aria-label="Weight in kilograms" value={typed} onChange={(e) => setTyped(e.target.value.replace(/[^\d.,]/g, ""))} /></label>
      {typed && typedGrams === null && <p className="error">Type the weight in kilograms, for example 0.450.</p>}
      <p style={{ fontSize: 20 }}>{g ? <>Price <b>{formatMoney(weighedPrice(g, perKgCents))}</b> <span className="muted">({kg(g)} kg x {formatMoney(perKgCents)}/kg{manual ? ", typed" : ""})</span></> : <span className="muted">Waiting for a weight.</span>}</p>
      <div className="actions"><button onClick={onClose}>Cancel</button><button className="primary" disabled={!g} onClick={() => { if (g) onWeighed(g, manual); }}>Add to order</button></div>
    </ProtoModal>
  );
}
