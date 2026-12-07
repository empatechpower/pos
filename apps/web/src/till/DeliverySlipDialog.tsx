import { useEffect, useRef, useState } from "react";
import { formatMoney, type MenuEntry } from "@pos/core";
import { staffFetch } from "../auth";
import { ProtoDialog } from "../proto/ProtoDialog";

/**
 * Delivery orders from a photo (Q&A H-2). The cashier photographs the delivery platform's slip or screen; the server reads it and matches
 * each line to an item. Nothing is rung up here: "Load into the order" puts the lines on the ticket, where the cashier checks them
 * against the slip and takes payment as usual. Slips sent through Telegram wait in the same list.
 */
export interface SlipLine { name: string; qty: number; options: string[]; note?: string; productId: string | null; productName?: string; suggestions: Array<{ id: string; name: string }> }
export interface Slip { id: string; source: "pos" | "telegram"; platform: string | null; reference: string | null; totalCents: number | null; lines: SlipLine[]; createdAt: number; byName: string | null; usedBefore?: { at: number; orderId: string | null } }
/** One line as the cashier settled it: the item it is (null = left for adding by hand). */
export type SlipPick = { line: SlipLine; productId: string | null };

const when = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
export const slipTitle = (s: Pick<Slip, "platform" | "reference">) => [s.platform, s.reference].filter(Boolean).join(" ") || "Delivery order";

/** A camera photo is several megabytes: shrunk to a size that is still easy to read, as a JPEG. */
async function shrink(file: File): Promise<{ image: string; mime: string }> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  const url = c.toDataURL("image/jpeg", 0.85);
  return { image: url.slice(url.indexOf(",") + 1), mime: "image/jpeg" };
}

export function DeliverySlipDialog({ menu, busyOrder, onLoad, onClose }: {
  /** What this till sells on delivery orders, for picking an item by hand. */
  menu: MenuEntry[];
  /** Why a slip cannot be loaded right now (an order is already on the ticket); empty when it can. */
  busyOrder: string;
  /** Put the slip on the ticket. Returns the lines that could not go on by themselves, in words. */
  onLoad: (slip: Slip, picks: SlipPick[]) => string[];
  onClose: () => void;
}) {
  const [ready, setReady] = useState<boolean | null>(null);
  const [slips, setSlips] = useState<Slip[]>([]);
  const [picks, setPicks] = useState<Record<string, Record<number, string>>>({});
  const [msg, setMsg] = useState("");
  const [reading, setReading] = useState(false);
  const [loaded, setLoaded] = useState<{ title: string; byHand: string[] } | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const refresh = async () => {
    const r = await staffFetch("/api/delivery/slips");
    if (!("res" in r)) return setMsg(r.problem);
    if (!r.res.ok) return setMsg("Could not get the delivery slips.");
    const j = (await r.res.json()) as { ready: boolean; slips: Slip[] };
    setReady(j.ready); setSlips(j.slips);
  };
  useEffect(() => { void refresh(); }, []);

  const snap = async (f: File) => {
    setMsg(""); setReading(true);
    try {
      const r = await staffFetch("/api/delivery/slips", { body: await shrink(f) });
      if (!("res" in r)) return setMsg(r.problem);
      if (r.res.ok) {
        const j = (await r.res.json()) as { slip: Slip; again: boolean };
        if (j.again) setMsg("That slip was already read. It is the one in the list.");
        return void refresh();
      }
      setMsg(r.res.status === 422 ? "Could not read a delivery order from that photo. Take it again: closer, straight on, with the whole order in view." : r.res.status === 409 ? "Reading delivery slips is not switched on for this shop." : r.res.status === 413 ? "That photo is too big." : "Could not read that photo.");
    } catch {
      setMsg("That file is not a photo this till can open.");
    } finally { setReading(false); }
  };

  const chosen = (s: Slip, i: number) => picks[s.id]?.[i] ?? s.lines[i]!.productId ?? "";
  const load = async (s: Slip) => {
    if (busyOrder) return setMsg(busyOrder);
    const byHand = onLoad(s, s.lines.map((line, i) => ({ line, productId: chosen(s, i) || null })));
    // Told to the server so no other till loads it too, and so the same order number is recognised if it is photographed again.
    await staffFetch(`/api/delivery/slips/${s.id}/used`, { body: {} });
    setLoaded({ title: slipTitle(s), byHand });
  };
  const dismiss = async (s: Slip) => { await staffFetch(`/api/delivery/slips/${s.id}/dismiss`, { body: {} }); void refresh(); };

  if (loaded) return (
    <div className="proto protohead"><ProtoDialog title="Delivery Slips" onClose={onClose}>
      <p role="status"><b>{loaded.title}</b> is on the ticket. Check it against the slip before taking payment.</p>
      {loaded.byHand.length > 0 && <>
        <p><b>Add these by hand:</b></p>
        <ul>{loaded.byHand.map((t, i) => <li key={i}>{t}</li>)}</ul>
      </>}
      <div className="actions"><button className="primary" onClick={onClose}>Done</button></div>
    </ProtoDialog></div>
  );

  return (
    <div className="proto protohead"><ProtoDialog title="Delivery Slips" extra="splitdialog" onClose={onClose}>
      {ready === false && <p className="muted">Reading delivery slips from a photo is not switched on for this shop yet. Enter delivery orders by hand for now.</p>}
      {ready && <>
        <p className="muted">Photograph the delivery platform's slip or its order screen. The order is read and shown here for you to check; nothing is rung up until you load it and take payment. A photo sent to the Telegram bot with the caption “delivery” lands here too.</p>
        <input ref={file} type="file" accept="image/*" capture="environment" hidden aria-label="Photo of a delivery slip" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void snap(f); }} />
        <div className="actions" style={{ justifyContent: "flex-start" }}><button className="primary" disabled={reading} onClick={() => file.current?.click()}>{reading ? "Reading…" : "Take a photo"}</button></div>
      </>}
      {msg && <p className="flash" role="alert">{msg}</p>}
      {ready && slips.length === 0 && !reading && <p className="muted">No slips are waiting.</p>}
      {slips.map((s) => (
        <div key={s.id} className="settingsgroup" style={{ display: "block" }} aria-label={`Slip ${slipTitle(s)}`}>
          <p style={{ margin: "0 0 6px" }}><b>{slipTitle(s)}</b> <span className="muted">· {s.source === "telegram" ? "sent by Telegram" : "photographed here"}{s.byName ? ` by ${s.byName}` : ""} at {when(s.createdAt)}{s.totalCents !== null ? ` · total on the slip ${formatMoney(s.totalCents)}` : ""}</span></p>
          {s.usedBefore && <p className="flash" role="alert">An order with this number was already entered at {when(s.usedBefore.at)}. Load it only if this really is another order.</p>}
          {s.lines.map((l, i) => (
            <div key={i} className="row" style={{ alignItems: "center", gap: 8, margin: "4px 0" }}>
              <span style={{ flex: 1 }}>{l.qty} × {l.name}{l.options.length ? <i className="muted"> · {l.options.join(", ")}</i> : null}{l.note ? <i className="muted"> · “{l.note}”</i> : null}</span>
              <select aria-label={`Item for ${l.name}`} value={chosen(s, i)} onChange={(e) => setPicks((p) => ({ ...p, [s.id]: { ...(p[s.id] ?? {}), [i]: e.target.value } }))} style={{ maxWidth: 260 }}>
                <option value="">{l.productId ? "Leave it out" : "Not matched: pick the item"}</option>
                {l.suggestions.filter((x) => menu.some((m) => m.id === x.id)).map((x) => <option key={`s${x.id}`} value={x.id}>{x.name}</option>)}
                {menu.filter((m) => !l.suggestions.some((x) => x.id === m.id)).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </div>
          ))}
          <div className="actions"><button onClick={() => void dismiss(s)}>Throw away</button><button className="primary" disabled={!!busyOrder} title={busyOrder || undefined} onClick={() => void load(s)}>Load into the order</button></div>
        </div>
      ))}
      {busyOrder && slips.length > 0 && <p className="muted">{busyOrder}</p>}
      <div className="actions"><button onClick={onClose}>Close</button></div>
    </ProtoDialog></div>
  );
}
