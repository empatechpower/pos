import { useEffect, useState } from "react";
import { formatMoney } from "@pos/core";
import { hasPerm, staffFetch, useStaff } from "../auth";

interface Config { ttlSeconds: number; standaloneMaxCents: number; standaloneWhenPaired: boolean; language: "en" | "zh"; announceTwice: boolean; volume: number; newQrChime: boolean; holdSeconds: number }
interface Check { outletId: string | null; displayName: string; accountEnding: string | null; hasMailbox: boolean; verifiedAt: number | null }
const day = (t: number) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Singapore" });

/**
 * The shop's Soundbox settings (Virtual Soundbox handbook v1.0, section 11): one set for every Soundbox of the shop, read by the
 * Soundboxes themselves. An owner changes them; a manager sees them. Above them, the one thing that silently breaks a Soundbox: the
 * bank not sending alerts for small payments, which is checked by a real one-cent payment and shown here until it has been done.
 */
export function SoundboxPanel() {
  const staff = useStaff();
  const [c, setC] = useState<Config | null>(null);
  const [checks, setChecks] = useState<Check[]>([]);
  const [max, setMax] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const owner = !!staff && hasPerm(staff, "staff.manage");

  const load = async () => {
    const r = await staffFetch("/api/settings/soundbox");
    if (!("res" in r) || !r.res.ok) return;
    const j = (await r.res.json()) as { config: Config; alertChecks?: Check[] };
    setC(j.config); setMax((j.config.standaloneMaxCents / 100).toFixed(2)); setChecks(j.alertChecks ?? []);
  };
  useEffect(() => { void load(); }, []);
  if (!c) return null;

  const maxCents = Math.round(Number(max) * 100);
  const ok = Number.isInteger(c.ttlSeconds) && c.ttlSeconds >= 120 && c.ttlSeconds <= 300 && Number.isInteger(maxCents) && maxCents >= 1 && c.volume >= 0 && c.volume <= 100 && c.holdSeconds >= 3 && c.holdSeconds <= 30;
  const save = async () => {
    setBusy(true); setMsg("");
    const r = await staffFetch("/api/settings/soundbox", { method: "PUT", body: { ...c, standaloneMaxCents: maxCents } });
    setBusy(false);
    if (!("res" in r)) return setMsg(r.problem);
    if (!r.res.ok) return setMsg(r.res.status === 403 ? "Only an owner can change these." : `Not saved: ${((await r.res.json().catch(() => ({}))) as { error?: string }).error ?? "check the values"}.`);
    setMsg("Saved. Each Soundbox takes the new settings within a few seconds."); void load();
  };
  const set = (p: Partial<Config>) => setC({ ...c, ...p });
  const unproven = checks.filter((k) => !k.verifiedAt);

  return (
    <>
      <h3>Soundbox</h3>
      <p className="muted">A spare phone or tablet at the counter that shows the PayNow QR and says the amount aloud when the money arrives. A Soundbox is added on a till, under Settings, Soundbox. These settings are for every Soundbox of the shop.</p>
      {checks.length === 0 && <div className="error" role="status">PayNow is not set up yet, so a Soundbox cannot make a QR. Set it up under PayNow, above.</div>}
      {unproven.map((k) => (
        <div className="error" role="status" key={`${k.outletId ?? "shop"}-${k.accountEnding ?? ""}`}>
          {k.hasMailbox
            ? `Not checked yet: ${k.displayName}${k.accountEnding ? ` (account ending ${k.accountEnding})` : ""}. The bank must send an alert for every payment, however small, or the Soundbox stays silent for it. With UOB, set the eAlert threshold to S$0.01, then pay the S$0.01 test QR (PayNow, Show test QR) from a real banking app. This warning clears by itself when that alert arrives.`
            : `${k.displayName}: no bank alert sender is set under PayNow, so payments are not confirmed automatically and a Soundbox will never announce them.`}
        </div>
      ))}
      {checks.filter((k) => k.verifiedAt).map((k) => <p className="muted" key={`ok-${k.outletId ?? "shop"}`}>Bank alerts checked for {k.displayName}{k.accountEnding ? ` (account ending ${k.accountEnding})` : ""}: a S$0.01 alert arrived on {day(k.verifiedAt!)}.</p>)}
      <fieldset disabled={!owner || busy} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="row">
          <label className="field">QR time limit (seconds)<input type="number" min={120} max={300} step={10} value={c.ttlSeconds} onChange={(e) => set({ ttlSeconds: Number(e.target.value) })} /><span className="muted" style={{ fontSize: 12 }}>120 to 300. The countdown the customer sees.</span></label>
          <label className="field">Most a keypad payment may be (S$)<input inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value.replace(/[^0-9.]/g, ""))} /><span className="muted" style={{ fontSize: 12 }}>A guard against a slipped finger. Now {formatMoney(c.standaloneMaxCents)}. A payment sent from the till is not held to it.</span></label>
        </div>
        <div className="row">
          <label className="field">Volume ({c.volume}%)<input type="range" min={0} max={100} step={5} value={c.volume} onChange={(e) => set({ volume: Number(e.target.value) })} /></label>
          <label className="field">"Payment received" stays for (seconds)<input type="number" min={3} max={30} value={c.holdSeconds} onChange={(e) => set({ holdSeconds: Number(e.target.value) })} /></label>
        </div>
        <label className="inline"><input type="checkbox" checked={c.announceTwice} onChange={(e) => set({ announceTwice: e.target.checked })} /> Say the amount twice (for a noisy shop)</label>
        <label className="inline"><input type="checkbox" checked={c.newQrChime} onChange={(e) => set({ newQrChime: e.target.checked })} /> A short tone when a new QR appears</label>
        <label className="inline"><input type="checkbox" checked={c.standaloneWhenPaired} onChange={(e) => set({ standaloneWhenPaired: e.target.checked })} /> The keypad stays usable while the Soundbox is paired with a till</label>
        <label className="field">Announcement language
          <select value={c.language} onChange={(e) => set({ language: e.target.value === "zh" ? "zh" : "en" })}>
            <option value="en">English: "PayNow received. Twelve dollars and fifty cents."</option>
            <option value="zh">Mandarin (draft wording): "PayNow 收款，十二元五角。"</option>
          </select>
          <span className="muted" style={{ fontSize: 12 }}>The Mandarin wording is a draft: have a native speaker listen to it (Test on the Soundbox) before using it in a shop. A Soundbox with no Chinese voice says the amount in English.</span>
        </label>
        {owner && <div className="row"><button className="primary sm" disabled={!ok || busy} onClick={() => void save()}>Save</button></div>}
      </fieldset>
      {!owner && <p className="muted">Only an owner can change these.</p>}
      {msg && <div className="flash" role="status">{msg}</div>}
    </>
  );
}
