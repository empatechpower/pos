import { useEffect, useState } from "react";
import { ADDRESS_CURRENCIES } from "@pos/core";
import { staffFetch } from "../auth";

interface Merchant { id: string; name: string; outletName: string; mode: string; host: string; currency: string; path: string; active: boolean; rewards?: boolean; rewardsLive?: boolean; devices: number; owners: number; running: boolean; keepMonths?: number; taxVerified?: { by: string; firm: string | null; on: string } | null }
const MODES: Array<[string, string]> = [["fastServe", "Quick service (pay first)"], ["restaurant", "Table service (pay after)"], ["delivery", "Delivery"]];

/**
 * Rezein's own screen for putting a merchant in. It shows only to the people Rezein has named for it, in Rezein's own shop; to anyone
 * else, and in every merchant's shop, it is not there. Adding a merchant takes three steps: the merchant itself (its currency, first
 * outlet, and optionally a web address of its own), its first owner, and a one-time code for its first device. It never shows a merchant's orders, sales or menu.
 */
export function MerchantsPanel() {
  const [list, setList] = useState<Merchant[] | null>(null);
  const [byItself, setByItself] = useState(false);
  const [f, setF] = useState({ id: "", name: "", outletName: "", host: "", currency: "sgd", mode: "fastServe" });
  const [owner, setOwner] = useState<{ for: string; code: string; name: string; pin: string } | null>(null);
  const [code, setCode] = useState<{ for: string; code: string; address: string; outlet: string; path?: string } | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const r = await staffFetch("/api/platform/merchants");
    if (!("res" in r) || !r.res.ok) return setList(null);
    const j = (await r.res.json()) as { merchants: Merchant[]; startsByItself: boolean };
    setList(j.merchants); setByItself(j.startsByItself);
  };
  useEffect(() => { void load(); }, []);
  if (!list) return null; // not one of Rezein's named people, or not Rezein's shop: nothing to show

  const said = async (res: Response) => ((await res.json().catch(() => ({}))) as { problems?: string[]; error?: string });
  const run = async (fn: () => Promise<void>) => { setBusy(true); setMsg(""); try { await fn(); } finally { setBusy(false); } };
  const add = () => run(async () => {
    const r = await staffFetch("/api/platform/merchants", { body: f });
    if (!("res" in r)) return setMsg(r.problem);
    if (!r.res.ok) return setMsg(`Not added: ${(await said(r.res)).problems?.join("; ") ?? "check the details"}.`);
    const where = `${location.origin}/${f.currency}/${f.id}/${f.outletName.toLowerCase()}`;
    setMsg(`Added ${f.name}. ${byItself ? "Its shop starts by itself within a minute," : "Restart the server once, and its shop answers"} at ${where}. Next: ${f.host ? `point ${f.host} at this server, then ` : ""}add its owner and its first device below.`);
    setF({ id: "", name: "", outletName: "", host: "", currency: "sgd", mode: "fastServe" }); void load();
  });
  const addOwner = () => run(async () => {
    if (!owner) return;
    const r = await staffFetch(`/api/platform/merchants/${owner.for}/owner`, { body: { code: owner.code, name: owner.name, pin: owner.pin } });
    if (!("res" in r)) return setMsg(r.problem);
    if (!r.res.ok) return setMsg(`Not added: ${(await said(r.res)).problems?.join("; ") ?? "check the details"}.`);
    setMsg(`${owner.name} can now sign in at that merchant's address with the code ${owner.code.toUpperCase()} and the PIN you typed. Ask them to change the PIN.`);
    setOwner(null); void load();
  });
  const deviceCode = (m: Merchant) => run(async () => {
    const r = await staffFetch(`/api/platform/merchants/${m.id}/enrollment-code`, { body: {} });
    if (!("res" in r) || !r.res.ok) return setMsg("A code could not be made.");
    const j = (await r.res.json()) as { code: string; address: string; outlet: string; path?: string };
    setCode({ for: m.id, ...j });
  });
  const toggle = (m: Merchant) => run(async () => {
    const r = await staffFetch(`/api/platform/merchants/${m.id}`, { method: "PUT", body: { active: !m.active } });
    setMsg("res" in r && r.res.ok ? `${m.name} is switched ${m.active ? "off. Its shop stops answering at the next restart of the server" : "on"}.` : "That could not be changed.");
    void load();
  });
  const toggleRewards = (m: Merchant) => run(async () => {
    const r = await staffFetch(`/api/platform/merchants/${m.id}`, { method: "PUT", body: { rewards: !m.rewards } });
    setMsg("res" in r && r.res.ok ? `Rewards for ${m.name} are switched ${m.rewards ? "off" : "on"}${m.rewardsLive && m.running ? "" : ". This takes effect when its shop next starts"}${m.rewards ? "." : ". The shop's owner sets the rules in Settings."}` : "That could not be changed.");
    void load();
  });
  // The storage tier: how long this merchant's documents are kept before the monthly review deletes them (owner, 8 Dec 2026).
  const setStorage = (m: Merchant, months: number) => run(async () => {
    const r = await staffFetch(`/api/platform/merchants/${m.id}/storage`, { method: "PUT", body: { months } });
    setMsg("res" in r && r.res.ok ? `${m.name}'s documents are now kept for ${months} months. The monthly review deletes anything older.` : "That could not be saved.");
    void load();
  });
  const ok = /^[a-z0-9][a-z0-9-]{1,39}$/.test(f.id) && f.name.trim() && f.outletName.trim() && (!f.host || f.host.includes("."));

  return (
    <div className="merchants-panel">
      <h3>Merchants (Rezein)</h3>
      <p className="muted">Each merchant is a separate shop at its own address, {location.origin}/&lt;currency&gt;/&lt;id&gt;/&lt;outlet&gt;: its own menu, staff, devices, outlets and money. This list is Rezein's; a merchant never sees it. Nothing here shows a merchant's orders or sales.</p>
      {list.length === 0 && <p className="muted">No other merchants yet.</p>}
      {list.map((m) => (
        <div className="tab" key={m.id}>
          <div>
            <b>{m.name}</b> <span className="muted">· {location.origin}{m.path}{m.host ? ` and ${m.host}` : ""} · {MODES.find(([k]) => k === m.mode)?.[1] ?? m.mode}{m.active ? "" : " · switched off"}</span>
            <div className={m.active && !m.running ? "error" : "muted"}>{m.active ? (m.running ? "Its shop is answering" : byItself ? "Its shop is starting (within a minute)" : "Its shop starts after the server is next restarted") : "Not running"} · first outlet {m.outletName} · {m.owners} owner{m.owners === 1 ? "" : "s"} · {m.devices} device{m.devices === 1 ? "" : "s"} · {m.taxVerified ? `tax setup verified by ${m.taxVerified.by}${m.taxVerified.firm ? ` (${m.taxVerified.firm})` : ""} on ${m.taxVerified.on}` : "tax setup not verified yet"}</div>
            {code?.for === m.id && <div className="flash codebox"><div>Code for {m.name}'s first device</div><b className="bigcode">{code.code}</b><div className="muted">On that device, open {code.address.startsWith("/") ? `${location.origin}${code.path ?? code.address}/pos` : code.address} and type it. Works once, for 15 minutes. The device joins outlet {code.outlet}.</div></div>}
            {owner?.for === m.id && (
              <div className="row" style={{ marginTop: 8 }}>
                <label className="field">Staff code<input value={owner.code} maxLength={12} onChange={(e) => setOwner({ ...owner, code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })} placeholder="OWN" /></label>
                <label className="field">Name<input value={owner.name} onChange={(e) => setOwner({ ...owner, name: e.target.value })} /></label>
                <label className="field">PIN (6 to 8 digits)<input type="password" inputMode="numeric" autoComplete="new-password" value={owner.pin} maxLength={8} onChange={(e) => setOwner({ ...owner, pin: e.target.value.replace(/\D/g, "") })} /></label>
                <button className="primary sm" disabled={busy || owner.code.length < 2 || !owner.name.trim() || owner.pin.length < 6} onClick={() => void addOwner()}>Add owner</button>
                <button className="secondary sm" onClick={() => setOwner(null)}>Cancel</button>
              </div>
            )}
          </div>
          <div className="tabr">
            <button className="secondary sm" disabled={busy} onClick={() => setOwner({ for: m.id, code: "", name: "", pin: "" })}>Add an owner</button>
            <button className="secondary sm" disabled={busy || !m.active} onClick={() => void deviceCode(m)}>Code for first device</button>
            <button className="secondary sm" disabled={busy} title="Points, stamp card and welcome gifts. The shop's owner then sets the rules in Settings." onClick={() => void toggleRewards(m)}>{m.rewards ? "Rewards: on" : "Rewards: off"}</button>
            <label className="muted" title="How long delivery slips and other stored documents are kept. A review once a month deletes anything older. Audit records are never deleted.">Documents kept{" "}
              <select aria-label={`Documents kept for ${m.name}`} disabled={busy} value={m.keepMonths ?? 6} onChange={(e) => void setStorage(m, Number(e.target.value))}>
                {[...new Set([6, 12, 24, 36, 60, 84, 120, m.keepMonths ?? 6])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n === 6 ? "6 months (standard)" : n % 12 === 0 ? `${n / 12} year${n === 12 ? "" : "s"}` : `${n} months`}</option>)}
              </select>
            </label>
            <button className="secondary sm" disabled={busy} onClick={() => void toggle(m)}>{m.active ? "Switch off" : "Switch on"}</button>
          </div>
        </div>
      ))}
      <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: "12px 0 0" }}>
        <b className="mp-head">Add a merchant</b>
        <div className="row">
          <label className="field">Short id<input value={f.id} maxLength={40} onChange={(e) => setF({ ...f, id: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") })} placeholder="soi19" /><span className="muted" style={{ fontSize: 12 }}>Lower case, never changes.</span></label>
          <label className="field">Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Soi19" /></label>
          <label className="field">First outlet's code<input value={f.outletName} maxLength={40} onChange={(e) => setF({ ...f, outletName: e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, "") })} placeholder="MBER" /></label>
        </div>
        <div className="row">
          <label className="field">Currency<select value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>{ADDRESS_CURRENCIES.map((c) => <option key={c} value={c}>{c.toUpperCase()}</option>)}</select><span className="muted" style={{ fontSize: 12 }}>The first part of its address: /{f.currency}/{f.id || "id"}/{(f.outletName || "outlet").toLowerCase()}</span></label>
          <label className="field">Web address of its own (optional)<input value={f.host} onChange={(e) => setF({ ...f, host: e.target.value.trim().toLowerCase() })} placeholder="leave empty" /><span className="muted" style={{ fontSize: 12 }}>Only if the merchant has its own domain. It must also be pointed at this server (a custom domain on the host, and its DNS record).</span></label>
          <label className="field">Kind of shop<select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>{MODES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></label>
        </div>
        <div className="row"><button className="primary sm" disabled={!ok || busy} onClick={() => void add()}>Add merchant</button></div>
      </fieldset>
      {msg && <div className="flash" role="status">{msg}</div>}
    </div>
  );
}
