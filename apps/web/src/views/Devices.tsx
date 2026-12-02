import { DisplayLink } from "./DisplayLink";
import { askConfirm } from "../proto/confirm";
import { PaynowPanel } from "./PaynowPanel";
import { SoundboxPanel } from "./SoundboxPanel";
import { MerchantsPanel } from "./MerchantsPanel";
import { UnassignedPanel } from "./UnassignedPanel";
import { ShiftsPanel } from "./ShiftsPanel";
import { FloorPanel } from "./FloorPanel";
import { DiscountPolicyPanel } from "./DiscountPolicyPanel";
import { TrainingPanel } from "./TrainingPanel";
import { useEffect, useState } from "react";
import { hasPerm, authHeader, useStaff } from "../auth";
import { serverVersion } from "../pwaUpdate";

interface Row {
  id: string;
  name: string;
  active: boolean;
  created_at: string;
  last_seen_at: string | null;
  outlet_id?: string;
  wipe_requested?: boolean;
  app_version?: string | null;
  kds_beat_at?: string | null;
  command?: string | null;
  command_at?: string | null;
  command_by?: string | null;
  command_seen_at?: string | null;
  command_done_at?: string | null;
  command_last?: string | null;
}
interface Incident { id: string; deviceName: string; silentSince: number; openedAt: number; waiting: number; retries: number; status: string; resolvedAt: number | null; resolvedBy: string | null; targetName: string | null; permanent: boolean | null }
interface Divert { deviceId: string; deviceName: string; targetKind: string; targetName: string; until: number | null; by: string; screenBack: boolean }
const at = (t: number | string) => new Date(t).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const lasted = (i: Incident) => { const s = Math.max(0, Math.round(((i.resolvedAt ?? Date.now()) - i.silentSince) / 1000)); return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`; };
interface OutletRow { id: string; name: string }

const ago = (iso: string | null) => {
  if (!iso) return "never";
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} d ago`;
};

/** Managers and owners: add a device (one-time code), see what's enrolled, remove a lost one. */
export function Devices() {
  const staff = useStaff();
  const [rows, setRows] = useState<Row[]>([]);
  const [licence, setLicence] = useState<{ limit: number | null; active: number } | null>(null);
  const [latest, setLatest] = useState<string | null>(null);
  const [code, setCode] = useState<{ code: string; reissueFor?: string; testing?: boolean; outlet?: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [outlets, setOutlets] = useState<OutletRow[]>([]);
  const [outletId, setOutletId] = useState("");
  const [kds, setKds] = useState<{ incidents: Incident[]; diverts: Divert[]; silentSeconds: number }>({ incidents: [], diverts: [], silentSeconds: 45 });

  const load = async () => {
    const res = await fetch("/api/devices", { headers: authHeader() }).catch(() => null);
    if (res?.ok) { const j = (await res.json()) as { devices: Row[]; limit?: number | null; active?: number }; setRows(j.devices); setLicence({ limit: j.limit ?? null, active: j.active ?? j.devices.filter((d) => d.active).length }); }
    const k = await fetch("/api/kds/incidents", { headers: authHeader() }).catch(() => null);
    if (k?.ok) setKds((await k.json()) as { incidents: Incident[]; diverts: Divert[]; silentSeconds: number });
  };
  /** Leave an instruction for a device: it reloads, or reinstalls the app from the server, the next time it checks in with nothing to interrupt. */
  async function tell(r: Row, command: "reload" | "reinstall") {
    const ask = command === "reload"
      ? { title: "Reload this device?", message: `"${r.name}" reloads the app within about 10 seconds if it is on and connected. A till with items on the order waits until that order is finished. Nothing stored on it is lost.`, ok: "Reload", cancel: "Cancel" }
      : { title: "Reinstall the app on this device?", message: `"${r.name}" throws away its saved copy of the app and takes a fresh one from the server, within about 10 seconds if it is on and connected. Its orders, sign-in and settings are kept. A till with items on the order waits until that order is finished.`, ok: "Reinstall", cancel: "Cancel" };
    if (!(await askConfirm(ask))) return;
    const res = await fetch(`/api/devices/${r.id}/command`, { method: "POST", headers: { "content-type": "application/json", ...authHeader() }, body: JSON.stringify({ command }) }).catch(() => null);
    setMsg(res?.ok ? `${r.name} has been asked to ${command}. This screen shows when it has done it.` : "Could not send that to the device.");
    void load();
  }
  async function stopDivert(d: Divert) {
    if (!(await askConfirm({ title: "Stop sending elsewhere?", message: `Orders of kitchen screen "${d.deviceName}" stop going to "${d.targetName}". Make sure the kitchen screen is working, and tell the kitchen.`, ok: "Stop", cancel: "Keep" }))) return;
    const res = await fetch(`/api/kds/diverts/${d.deviceId}/stop`, { method: "POST", headers: { "content-type": "application/json", ...authHeader() }, body: "{}" }).catch(() => null);
    setMsg(res?.ok ? `Orders go to "${d.deviceName}" again.` : "Could not stop that.");
    void load();
  }
  const kdsLine = (r: Row) => {
    if (!r.active || !r.kds_beat_at) return null;
    const secs = Math.round((Date.now() - new Date(r.kds_beat_at).getTime()) / 1000);
    if (secs > 86_400) return null;
    return secs <= kds.silentSeconds ? <div className="muted">Kitchen screen · responding</div> : <div className="error" role="status">Kitchen screen · not responding since {at(r.kds_beat_at)}</div>;
  };
  const commandLine = (r: Row) => {
    if (r.command) return <div className="muted" role="status">Asked to {r.command} by {r.command_by ?? "a manager"} at {r.command_at ? at(r.command_at) : ""} · {r.command_seen_at ? "received, waiting for the order on it to finish" : "not received yet (the device is off or not connected)"}</div>;
    if (r.command_last && r.command_done_at && Date.now() - new Date(r.command_done_at).getTime() < 3_600_000) return <div className="muted">Did the {r.command_last} at {at(r.command_done_at)}</div>;
    return null;
  };
  useEffect(() => {
    if (!staff) return;
    void load();
    void serverVersion().then(setLatest);
    void (async () => {
      const res = await fetch("/api/outlets", { headers: authHeader() }).catch(() => null);
      if (res?.ok) {
        const list = ((await res.json()) as { outlets: OutletRow[] }).outlets;
        setOutlets(list);
        setOutletId((cur) => cur || list[0]?.id || "");
      }
    })();
    const t = window.setInterval(() => void load(), 8000); // a device enrolling elsewhere shows up on its own
    return () => window.clearInterval(t);
  }, [staff]);

  if (!staff) return <div className="credit"><h2>Devices</h2><p className="muted">Sign in as a manager or owner to manage devices. <a href="/login">Sign in</a></p></div>;
  if (!hasPerm(staff, "device.manage")) return <div className="credit"><h2>Devices</h2><p className="muted">Only managers and owners can manage devices.</p></div>;

  const outletName = (id?: string) => outlets.find((o) => o.id === id)?.name ?? id ?? "";
  async function makeCode(deviceId?: string, testing = false, forOutlet?: string) {
    setMsg(null);
    // A new device joins the outlet chosen above; a device being re-enrolled stays at its own outlet.
    const chosen = forOutlet ?? (outlets.length > 1 ? outletId : undefined);
    const res = await fetch("/api/devices/enrollment", { method: "POST", headers: { "content-type": "application/json", ...authHeader() }, body: JSON.stringify({ deviceId, testing, ...(chosen ? { outletId: chosen } : {}) }) }).catch(() => null);
    if (res?.ok) setCode({ code: ((await res.json()) as { code: string }).code, reissueFor: deviceId, testing, outlet: chosen });
    else setMsg("Could not create a code. Check the connection and your sign-in.");
  }

  async function revoke(r: Row, reset = false) {
    const ask = reset
      ? { title: "Disconnect and reset?", message: `"${r.name}" stops working straight away. The next time it reaches the server, its browser clears this app's copy and everything the app kept there, then opens fresh on the latest version, ready to be set up again. Orders on it that were not sent yet are lost. Use this for a device stuck on an old version, or one that is lost.`, ok: "Disconnect and reset", cancel: "Keep" }
      : { title: "Disconnect this device?", message: `"${r.name}" stops working straight away. What is on it stays on it, and is sent once it is set up again.`, ok: "Disconnect", cancel: "Keep" };
    if (!(await askConfirm(ask))) return;
    const res = await fetch(`/api/devices/${r.id}/revoke`, { method: "POST", headers: { "content-type": "application/json", ...authHeader() }, body: JSON.stringify({ reset }) }).catch(() => null);
    setMsg(res?.ok ? (reset ? `${r.name} disconnected. It resets the next time it is opened with a connection.` : `${r.name} disconnected.`) : "Could not disconnect that device (you can't disconnect the one you're using).");
    void load();
  }

  return (
    <div className="credit">
      <h2>Devices</h2>
      <DisplayLink />
      {outlets.length > 1 && (
        <label className="cust" style={{ marginBottom: 8 }}>
          <span>Which outlet is the device for?</span>
          <select value={outletId} onChange={(e) => setOutletId(e.target.value)}>
            {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
      )}
      {licence && <p className="muted" role="status">{licence.limit !== null ? `${licence.active} of ${licence.limit} devices connected (your licence).` : `${licence.active} devices connected.`} A new device can also be approved by an owner or manager signing in on it.</p>}
      <button className="primary" onClick={() => void makeCode()}>Add a device</button>{" "}
      <button className="secondary" onClick={() => void makeCode(undefined, true)}>Code for testing many devices</button>
      {code && (
        <div className="flash codebox">
          <div>{code.reissueFor ? "Re-enrollment code" : "Enrollment code"}{code.outlet ? ` · ${outletName(code.outlet)}` : ""}</div>
          <b className="bigcode">{code.code}</b>
          <div className="muted">{code.testing ? "Type it on each device you want to add. Works for up to 25 devices and expires in 4 hours. Use it for testing only." : "Type it on the new device. Works once, expires in 15 minutes."}</div>
        </div>
      )}
      {msg && <div className="flash">{msg}</div>}
      {rows.map((r) => (
        <div className="tab" key={r.id}>
          <div>
            <b>{r.name}</b> {!r.active && <span className="muted">· {r.wipe_requested ? "disconnected, resets when next opened" : "disconnected"}</span>}
            <div className="muted">{outlets.length > 1 && r.outlet_id ? `${outletName(r.outlet_id)} · ` : ""}last seen {ago(r.last_seen_at)}{r.app_version ? ` · version ${r.app_version}` : ""}</div>
            {r.active && latest && r.app_version && r.app_version !== latest && (
              <div className="error" role="status">Behind: the latest is {latest}. It updates by itself the next time it is opened with nothing on the order; if it stays behind, use Disconnect and reset.</div>
            )}
            {kdsLine(r)}
            {commandLine(r)}
          </div>
          <div className="tabr">
            {r.active && <button className="secondary sm" onClick={() => void tell(r, "reload")}>Reload</button>}
            {r.active && <button className="secondary sm" onClick={() => void tell(r, "reinstall")}>Reinstall</button>}
            {!r.active && <button className="secondary sm" onClick={() => void makeCode(r.id, false, r.outlet_id)}>Re-enrol</button>}
            {r.active && <button className="secondary sm" onClick={() => void revoke(r)}>Disconnect</button>}
            {!r.wipe_requested && <button className="secondary sm" onClick={() => void revoke(r, true)}>Disconnect and reset</button>}
          </div>
        </div>
      ))}
      {(kds.diverts.length > 0 || kds.incidents.length > 0) && (
        <>
          <h3>Kitchen screens</h3>
          {kds.diverts.map((d) => (
            <div className="tab" key={d.deviceId}>
              <div>
                <b>Orders of "{d.deviceName}" are going to {d.targetKind === "printer" ? "printer" : "kitchen screen"} "{d.targetName}"</b>
                <div className="muted">{d.until ? `Today only, until ${at(d.until)}` : "Permanent, until someone stops it"} · set by {d.by}{d.screenBack ? " · the screen is responding again" : ""}</div>
              </div>
              <div className="tabr"><button className="secondary sm" onClick={() => void stopDivert(d)}>Stop</button></div>
            </div>
          ))}
          <p className="muted">Every time a kitchen screen stopped responding with orders waiting. The cashier is asked what to do; nothing is sent elsewhere by itself.</p>
          {kds.incidents.map((i) => (
            <div className="tab" key={i.id}>
              <div>
                <b>{i.deviceName}</b> <span className="muted">· silent from {at(i.silentSince)} · {i.waiting} order{i.waiting === 1 ? "" : "s"} waiting</span>
                <div className={i.status === "open" ? "error" : "muted"}>
                  {i.status === "open" ? `Still not responding (${lasted(i)}). The till is asking the cashier. Retries: ${i.retries}.`
                    : i.status === "recovered" ? `Came back by itself after ${lasted(i)}. Retries: ${i.retries}.`
                    : `${i.resolvedBy ?? "A cashier"} sent its orders to "${i.targetName}" (${i.permanent ? "permanent" : "today only"}) after ${lasted(i)} and ${i.retries} retr${i.retries === 1 ? "y" : "ies"}.`}
                </div>
              </div>
            </div>
          ))}
        </>
      )}
      <PaynowPanel />
      <SoundboxPanel />
      <ShiftsPanel />
      <FloorPanel />
      <DiscountPolicyPanel />
      <TrainingPanel />
      <UnassignedPanel />
      <MerchantsPanel />
    </div>
  );
}
