import { useEffect, useState } from "react";
import { ADDRESS_CURRENCIES } from "@pos/core";
import { staffFetch } from "../auth";

interface Merchant { id: string; name: string; outletName: string; mode: string; serviceMode?: "qsr" | "tsr" | "retail" | null; host: string; currency: string; path: string; active: boolean; rewards?: boolean; rewardsLive?: boolean; devices: number; owners: number; running: boolean; keepMonths?: number; taxVerified?: { by: string; firm: string | null; on: string } | null }
const MODES: Array<[string, string]> = [["fastServe", "Quick service (pay first)"], ["restaurant", "Table service (pay after)"], ["delivery", "Delivery"]];
/** What the person adding a merchant chooses from. Retail is an outlet's way of serving, not a kind of shop of its own, so it is a quick-service shop whose first outlet is set to retail in the same step. */
const KINDS: Array<[string, string]> = [...MODES, ["retail", "Retail or grocery (sells by scanning; no tables or kitchen)"]];
const EMPTY = { id: "", name: "", outletName: "", host: "", currency: "sgd", mode: "fastServe", address: "", uen: "", shiftOff: false };
/** The guided run for one new merchant (onboarding, 30 Dec 2026): after the shop is added, the owner step opens by itself, then the first device's code, then what to pass on. */
interface Wizard { id: string; name: string; where: string; step: 2 | 3; ownerCode?: string; ownerName?: string }

/**
 * Rezein's own screen for putting a merchant in. It shows only to the people Rezein has named for it, in Rezein's own shop; to anyone
 * else, and in every merchant's shop, it is not there. Adding a merchant takes three steps, done in one sitting: the merchant itself (its
 * currency, first outlet, kind of shop, and optionally a web address of its own), its first owner, and a one-time code for its first
 * device; then it shows what to pass on to the merchant. It never shows a merchant's orders, sales or menu.
 */
/** Whether the person signed in is one of Rezein's named people, in Rezein's own shop. Only owners are asked about, and only once each. */
const adminKnown = new Map<string, boolean>();
export function usePlatformAdmin(staff: { code: string; role: string } | null): boolean {
  const [, tick] = useState(0);
  const key = staff && staff.role === "owner" ? staff.code : "";
  useEffect(() => {
    if (!key || adminKnown.has(key)) return;
    let live = true;
    void staffFetch("/api/platform/merchants").then((r) => { adminKnown.set(key, "res" in r && r.res.ok); if (live) tick((n) => n + 1); });
    return () => { live = false; };
  }, [key]);
  return !!key && adminKnown.get(key) === true;
}

/** Rezein's own page (/merchants): the merchants on this server and the guided run that adds one. */
export function MerchantsPanel() {
  const [list, setList] = useState<Merchant[] | null>(null);
  const [asked, setAsked] = useState(false);
  const [byItself, setByItself] = useState(false);
  const [f, setF] = useState(EMPTY);
  const [wiz, setWiz] = useState<Wizard | null>(null);
  const [owner, setOwner] = useState<{ for: string; code: string; name: string; pin: string } | null>(null);
  const [code, setCode] = useState<{ for: string; code: string; address: string; outlet: string; path?: string } | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const r = await staffFetch("/api/platform/merchants");
    setAsked(true);
    if (!("res" in r) || !r.res.ok) return setList(null);
    const j = (await r.res.json()) as { merchants: Merchant[]; startsByItself: boolean };
    setList(j.merchants); setByItself(j.startsByItself);
  };
  useEffect(() => { void load(); }, []);
  // Not one of Rezein's named people, or not Rezein's shop: the page says so and shows nothing else.
  if (!list) return asked ? <div className="credit"><h2>Merchants</h2><p className="muted">This page is for Rezein's own people. <a href="/dashboard">Back to Home</a></p></div> : null;

  const said = async (res: Response) => ((await res.json().catch(() => ({}))) as { problems?: string[]; error?: string });
  const run = async (fn: () => Promise<void>) => { setBusy(true); setMsg(""); try { await fn(); } finally { setBusy(false); } };
  const add = () => run(async () => {
    const retail = f.mode === "retail";
    const r = await staffFetch("/api/platform/merchants", { body: { ...f, mode: retail ? "fastServe" : f.mode, ...(retail ? { serviceMode: "retail" } : {}) } });
    if (!("res" in r)) return setMsg(r.problem);
    if (!r.res.ok) return setMsg(`Not added: ${(await said(r.res)).problems?.join("; ") ?? "check the details"}.`);
    const where = `${location.origin}/${f.currency}/${f.id}/${f.outletName.toLowerCase()}`;
    setMsg(`Added ${f.name}. ${byItself ? "Its shop starts by itself within a minute," : "Restart the server once, and its shop answers"} at ${where}. ${f.host ? `Point ${f.host} at this server. ` : ""}Step 2: add its owner.`);
    setWiz({ id: f.id, name: f.name, where, step: 2 }); setOwner({ for: f.id, code: "OWN", name: "", pin: "" }); setCode(null);
    setF(EMPTY); void load();
  });
  const addOwner = () => run(async () => {
    if (!owner) return;
    const r = await staffFetch(`/api/platform/merchants/${owner.for}/owner`, { body: { code: owner.code, name: owner.name, pin: owner.pin } });
    if (!("res" in r)) return setMsg(r.problem);
    if (!r.res.ok) return setMsg(`Not added: ${(await said(r.res)).problems?.join("; ") ?? "check the details"}.`);
    setMsg(`${owner.name} can now sign in at that merchant's address with the code ${owner.code.toUpperCase()} and the PIN you typed. Ask them to change the PIN.`);
    // In the guided run the first device's code follows at once, so the three steps are one sitting.
    if (wiz?.id === owner.for) {
      const c = await staffFetch(`/api/platform/merchants/${owner.for}/enrollment-code`, { body: {} });
      if ("res" in c && c.res.ok) setCode({ for: owner.for, ...((await c.res.json()) as { code: string; address: string; outlet: string; path?: string }) });
      setWiz({ ...wiz, step: 3, ownerCode: owner.code.toUpperCase(), ownerName: owner.name });
    }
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
  // What to pass on to the merchant once the three steps are done. The PIN is never in it: it goes to the owner directly.
  const handover = wiz?.step === 3 ? [
    `${wiz.name} is ready on Rezein.`,
    `Shop address: ${wiz.where}`,
    `Till: ${wiz.where}/pos`,
    `Owner signs in with the code ${wiz.ownerCode} (${wiz.ownerName}); the PIN is given separately.`,
    ...(code?.for === wiz.id ? [`Code for the first device: ${code.code} (works once, for 15 minutes; a new one can be made any time).`] : []),
    `Next: sign in and follow "Getting started" on Home.`,
  ].join("\n") : "";
  const ok = /^[a-z0-9][a-z0-9-]{1,39}$/.test(f.id) && f.name.trim() && f.outletName.trim() && (!f.host || f.host.includes("."));

  return (
    <div className="credit merchants-panel">
      <h2>Merchants</h2>
      <p className="muted">Each merchant is a separate shop at its own address, {location.origin}/&lt;currency&gt;/&lt;id&gt;/&lt;outlet&gt;: its own menu, staff, devices, outlets and money. This list is Rezein's; a merchant never sees it. Nothing here shows a merchant's orders or sales.</p>
      {list.length === 0 && <p className="muted">No other merchants yet.</p>}
      {list.map((m) => (
        <div className="tab" key={m.id}>
          <div>
            <b>{m.name}</b> <span className="muted">· {location.origin}{m.path}{m.host ? ` and ${m.host}` : ""} · {m.serviceMode === "retail" ? "Retail (sells by scanning)" : MODES.find(([k]) => k === m.mode)?.[1] ?? m.mode}{m.active ? "" : " · switched off"}</span>
            <div className={m.active && !m.running ? "error" : "muted"}>{m.active ? (m.running ? "Its shop is answering" : byItself ? "Its shop is starting (within a minute)" : "Its shop starts after the server is next restarted") : "Not running"} · first outlet {m.outletName} · {m.owners} owner{m.owners === 1 ? "" : "s"} · {m.devices} device{m.devices === 1 ? "" : "s"} · {m.taxVerified ? `tax setup verified by ${m.taxVerified.by}${m.taxVerified.firm ? ` (${m.taxVerified.firm})` : ""} on ${m.taxVerified.on}` : "tax setup not verified yet"}</div>
            {code?.for === m.id && <div className="flash codebox"><div>Code for {m.name}'s first device</div><b className="bigcode">{code.code}</b><div className="muted">On that device, open {code.address.startsWith("/") ? `${location.origin}${code.path ?? code.address}/pos` : code.address} and type it. Works once, for 15 minutes. The device joins outlet {code.outlet}.</div></div>}
            {wiz?.id === m.id && wiz.step === 3 && (
              <div className="mp-hand">
                <b>Step 4: pass this on to {m.name}</b>
                <pre className="mp-handover">{handover}</pre>
                <div className="row">
                  <button className="secondary sm" onClick={() => void navigator.clipboard?.writeText(handover).then(() => setMsg("Copied."), () => setMsg("Could not copy; select the text instead."))}>Copy</button>
                  <button className="secondary sm" onClick={() => { setWiz(null); setCode(null); }}>Done</button>
                </div>
              </div>
            )}
            {owner?.for === m.id && (
              <div className="row" style={{ marginTop: 8 }}>
                <label className="field">Staff code<input value={owner.code} maxLength={12} onChange={(e) => setOwner({ ...owner, code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })} placeholder="OWN" /></label>
                <label className="field">Name<input value={owner.name} onChange={(e) => setOwner({ ...owner, name: e.target.value })} /></label>
                <label className="field">PIN (6 to 8 digits)<input type="password" inputMode="numeric" autoComplete="new-password" value={owner.pin} maxLength={8} onChange={(e) => setOwner({ ...owner, pin: e.target.value.replace(/\D/g, "") })} /></label>
                <button className="primary sm" disabled={busy || owner.code.length < 2 || !owner.name.trim() || owner.pin.length < 6} onClick={() => void addOwner()}>Add owner</button>
                <button className="secondary sm" onClick={() => { setOwner(null); if (wiz?.id === m.id) setWiz(null); }}>{wiz?.id === m.id ? "Later" : "Cancel"}</button>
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
        <ol className="mp-steps" aria-label="Steps">
          {["1 · The shop", "2 · Its owner", "3 · First device", "4 · Hand over"].map((label, i) => { const at = wiz ? (wiz.step === 2 ? 1 : 3) : 0; return <li key={label} className={i === at ? "on" : i < at ? "done" : ""}>{i < at ? "✓ " : ""}{label}</li>; })}
        </ol>
        <div className="row">
          <label className="field">Short id<input value={f.id} maxLength={40} onChange={(e) => setF({ ...f, id: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") })} placeholder="soi19" /><span className="muted" style={{ fontSize: 12 }}>Lower case, never changes.</span></label>
          <label className="field">Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Soi19" /></label>
          <label className="field">First outlet's code<input value={f.outletName} maxLength={40} onChange={(e) => setF({ ...f, outletName: e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, "") })} placeholder="MBER" /></label>
        </div>
        <div className="row">
          <label className="field">Currency<select value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>{ADDRESS_CURRENCIES.map((c) => <option key={c} value={c}>{c.toUpperCase()}</option>)}</select><span className="muted" style={{ fontSize: 12 }}>The first part of its address: /{f.currency}/{f.id || "id"}/{(f.outletName || "outlet").toLowerCase()}</span></label>
          <label className="field">Web address of its own (optional)<input value={f.host} onChange={(e) => setF({ ...f, host: e.target.value.trim().toLowerCase() })} placeholder="leave empty" /><span className="muted" style={{ fontSize: 12 }}>Only if the merchant has its own domain. It must also be pointed at this server (a custom domain on the host, and its DNS record).</span></label>
          <label className="field">Kind of shop<select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>{KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></label>
        </div>
        <div className="row">
          <label className="field">First outlet's address (optional)<input value={f.address} maxLength={200} onChange={(e) => setF({ ...f, address: e.target.value })} placeholder="138 Pasir Ris Street 11 #01-207, Singapore 510138" /><span className="muted" style={{ fontSize: 12 }}>Prints on the receipt. The owner can change it later.</span></label>
          <label className="field">UEN (optional)<input value={f.uen} maxLength={20} onChange={(e) => setF({ ...f, uen: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })} /></label>
        </div>
        <div className="row">
          <label className="field">Shift open / close<select value={f.shiftOff ? "off" : "on"} onChange={(e) => setF({ ...f, shiftOff: e.target.value === "off" })}><option value="on">On (the usual)</option><option value="off">Off</option></select><span className="muted" style={{ fontSize: 12 }}>On: a cashier opens a shift with a float before the first payment and closes it with a count. Off: the till takes payment without one. The owner can change it later under Shifts.</span></label>
        </div>
        <div className="row"><button className="primary sm" disabled={!ok || busy} onClick={() => void add()}>Add merchant</button></div>
      </fieldset>
      {msg && <div className="flash" role="status">{msg}</div>}
    </div>
  );
}
