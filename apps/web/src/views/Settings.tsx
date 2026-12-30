import { useEffect, useMemo, useRef, useState } from "react";
import { askConfirm } from "../proto/confirm";
import { scaleSource, setPretendScale } from "../scale";
import { formatMoney, type Catalog } from "@pos/core";
import { deviceRole, setDeviceRole } from "../device";
import { go } from "../nav";
import { hasPerm, staffFetch, useStaff } from "../auth";
import { usePlatformAdmin } from "./MerchantsPanel";
import { TEXT_SCALE, setPref, usePrefs } from "../prefs";
import { ACTION_POOL, DEFAULT_KDS, TENDER_POOL, actionsPref, tendersPref, arrangeAll, isHidden, loadTillSettings, saveTill, useTillSettings, type ArrangePref, type CustomAction, type CustomTender, type KdsTimers, type KitchenStation, type TillSettings } from "../till/tillSettings";
import { appVersion, checkForUpdate, useUpdatePending } from "../pwaUpdate";
import { FloorPanel } from "./FloorPanel";
import { ShiftsPanel } from "./ShiftsPanel";
import { TrainingPanel } from "./TrainingPanel";
import { DiscountPolicyPanel } from "./DiscountPolicyPanel";
import { PaynowPanel } from "./PaynowPanel";
import { CardTerminalsPanel } from "./CardTerminalsPanel";
import { isTraining } from "../training";
import { getDeviceCode, setDeviceCode } from "../db";
import { atBase } from "../base";
import { setLayout } from "../prefs";
import { READY_LOOKS, lookOf } from "../looks";
import { loadFloor, saveFloor, useFloor, type FloorSettings } from "../floor";
import { loadShiftRequired, useShiftSettings, type ShiftSettings } from "../shift";
import { paySentence, sayPayment, setPaySound, simulatePayment, usePaySound } from "../paySound";

type Section = "station" | "selling" | "menu" | "training" | "about";

/** A list of things to show or hide and put in order, with a switch and up/down on each. */
/** Your own sign-in phone number. It needs your PIN, because it opens your account. */
function PhoneSignIn() {
  const [phone, setPhone] = useState("");
  const [pin, setPin] = useState("");
  const [note, setNote] = useState("");
  async function save(next: string | null) {
    setNote("");
    const r = await staffFetch("/api/auth/phone", { method: "PUT", body: { phone: next, pin } });
    setPin("");
    if (!("res" in r)) return setNote(r.problem);
    const j = await r.res.json().catch(() => ({})) as { phone?: string | null; message?: string; error?: string };
    if (r.res.ok) { setNote(j.phone ? `Saved. You can now sign in with ${j.phone} and your PIN.` : "Removed. Phone sign-in is off for you."); setPhone(""); }
    else setNote(r.res.status === 401 ? "That PIN is not right." : r.res.status === 409 ? "That number is already used by someone else." : j.message ?? "That is not saved. Check the number and your PIN.");
  }
  return (
    <>
      <h3>Phone sign-in</h3>
      <p className="muted">Sign in with your phone number and PIN instead of a staff code. Use the country code, like +65 8111 1111.</p>
      <div className="row">
        <label className="field">Phone number<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+65 8111 1111" /></label>
        <label className="field">Your PIN<input type="password" inputMode="numeric" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} /></label>
        <button className="primary sm" disabled={!phone || pin.length < 4} onClick={() => void save(phone)}>Save number</button>
        <button className="secondary sm" disabled={pin.length < 4} onClick={() => void save(null)}>Remove my number</button>
      </div>
      {note && <p role="status" className="muted">{note}</p>}
    </>
  );
}

function Arrange({ title, help, pool, pref, onChange }: { title: string; help: string; pool: Array<{ id: string; label: string; note?: string; optional?: boolean }>; pref: ArrangePref; onChange: (p: ArrangePref) => void }) {
  const rows = arrangeAll(pool, pref);
  const move = (i: number, d: number) => { const ids = rows.map((r) => r.id); const j = i + d; if (j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j]!, ids[i]!]; onChange({ ...pref, order: ids }); };
  // An optional item (a tender most shops do not use) is off until switched on; the rest are on until hidden.
  const toggle = (r: { id: string; optional?: boolean }) => {
    const order = rows.map((x) => x.id), shown = pref.shown ?? [];
    if (r.optional) onChange({ ...pref, order, hidden: pref.hidden.filter((x) => x !== r.id), shown: isHidden(r, pref) ? [...shown.filter((x) => x !== r.id), r.id] : shown.filter((x) => x !== r.id) });
    else onChange({ ...pref, order, hidden: pref.hidden.includes(r.id) ? pref.hidden.filter((x) => x !== r.id) : [...pref.hidden, r.id] });
  };
  return (
    <section className="e2e-card" style={{ marginTop: 16 }}>
      <h3>{title}</h3>
      <p className="muted">{help}</p>
      {rows.map((r, i) => (
        <div className="arr-row" key={r.id}>
          <label><input type="checkbox" aria-label={`Show ${r.label}`} checked={!isHidden(r, pref)} onChange={() => toggle(r)} /> {r.label}{r.note ? <span className="muted"> · {r.note}</span> : null}</label>
          <button className="secondary sm" aria-label={`Move ${r.label} up`} disabled={i === 0} onClick={() => move(i, -1)}>▲</button>
          <button className="secondary sm" aria-label={`Move ${r.label} down`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}>▼</button>
        </div>
      ))}
    </section>
  );
}

/**
 * Station: this device says a PayNow payment aloud when the bank's email arrives. On a demonstration server there is also a stand-in for the bank.
 */
/**
 * Station: payment terminals paired with this till. The first kind is the Rezein Soundbox, a spare phone or tablet at the counter that
 * shows the customer the PayNow QR and says the amount when the money arrives. Pairing: the Soundbox shows a six-digit code, typed here.
 */
/**
 * The till's camera reading the Soundbox's pairing QR (handbook 5.1 step 2). It uses the browser's own QR reader; where a browser has
 * none, or the camera is refused, it says so and the six digits are typed as before. The picture never leaves the device.
 */
function PairScanner({ onCode, onProblem }: { onCode: (code: string) => void; onProblem: (msg: string) => void }) {
  const video = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    let stream: MediaStream | null = null, timer = 0, done = false;
    const Detector = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => { detect: (v: HTMLVideoElement) => Promise<Array<{ rawValue: string }>> } }).BarcodeDetector;
    if (!Detector || !navigator.mediaDevices?.getUserMedia) { onProblem("This browser cannot read a QR with the camera. Type the six digits shown on the Soundbox."); return; }
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
        if (done) { stream.getTracks().forEach((t) => t.stop()); return; }
        const v = video.current!;
        v.srcObject = stream; await v.play();
        const reader = new Detector({ formats: ["qr_code"] });
        timer = window.setInterval(async () => {
          try {
            const digits = (await reader.detect(v)).map((x) => x.rawValue.replace(/\D/g, "")).find((x) => x.length === 6);
            if (digits && !done) { done = true; onCode(digits); }
          } catch { /* a frame that could not be read: the next one is tried */ }
        }, 300);
      } catch { if (!done) onProblem("The camera could not be used (it may need to be allowed for this page). Type the six digits shown on the Soundbox."); }
    })();
    return () => { done = true; window.clearInterval(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="settingsgroup"><video ref={video} muted playsInline aria-label="Camera: point it at the Soundbox's QR" style={{ width: 280, maxWidth: "100%", borderRadius: 12, background: "#000" }} /><span className="muted">Point the camera at the QR on the Soundbox.</span></div>;
}

function Terminals({ onMsg }: { onMsg: (m: string) => void }) {
  const [list, setList] = useState<Array<{ id: string; name: string; kind: string; online: boolean }>>([]);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const load = async () => { const r = await staffFetch("/api/terminals"); if ("res" in r && r.res.ok) setList(((await r.res.json()) as { terminals: Array<{ id: string; name: string; kind: string; online: boolean }> }).terminals); };
  useEffect(() => { void load(); const t = window.setInterval(() => void load(), 5000); return () => window.clearInterval(t); }, []);
  const [scanning, setScanning] = useState(false);
  const pair = async (scanned?: string) => {
    setBusy(true);
    const r = await staffFetch("/api/terminals/pair", { body: { code: scanned ?? code } });
    setBusy(false);
    if (!("res" in r)) return onMsg(r.problem);
    const j = (await r.res.json().catch(() => ({}))) as { name?: string; error?: string };
    if (r.res.ok) { setCode(""); onMsg(`Soundbox "${j.name}" is paired with this till. PayNow payments taken here now show on it as well.`); void load(); return; }
    onMsg(j.error === "other_outlet" ? "That Soundbox belongs to another outlet." : j.error === "licence_full" ? "This shop's licence has no room for another device. Disconnect one under Devices first." : j.error === "cannot_pair_itself" ? "A till cannot be its own Soundbox." : r.res.status === 429 ? "Too many tries. Wait a few minutes." : "That code is not right, was used already, or has run out. Get a new one on the Soundbox.");
  };
  const resetPin = async (id: string, name: string) => {
    const r = await staffFetch(`/api/terminals/${id}/reset-pin`, { body: {} });
    onMsg("res" in r && r.res.ok ? `The settings PIN on "${name}" is reset. It asks for a new one the next time Settings is opened there${list.find((t) => t.id === id)?.online ? "" : " (once it is connected again)"}.` : "res" in r && r.res.status === 403 ? "Only a manager can reset a Soundbox's settings PIN." : "Could not reset the PIN.");
  };
  const unpair = async (id: string, name: string) => { const r = await staffFetch(`/api/terminals/${id}/unpair`, { body: {} }); onMsg("res" in r && r.res.ok ? `"${name}" is no longer paired with this till.` : "Could not unpair it."); void load(); };
  return (
    <>
      <h3>Soundbox</h3>
      <p className="muted">A spare phone or tablet at the counter that shows the customer the PayNow QR and says the amount aloud when the money arrives. On that device, open <b>{location.origin}{atBase("/soundbox")}</b>. It shows a QR and a six-digit code: scan the QR with this till's camera, or type the code here.</p>
      {list.map((t) => (
        <div className="settingsgroup" key={t.id}>
          <span><b>{t.name}</b> · {t.online ? "connected" : "not connected (PayNow QRs show on this till only)"}</span>
          <button title="The device forgets its settings PIN and asks for a new one. For when the PIN is forgotten." onClick={() => void resetPin(t.id, t.name)}>Reset settings PIN</button>
          <button onClick={() => void unpair(t.id, t.name)}>Unpair</button>
        </div>
      ))}
      <div className="settingsgroup">
        <input aria-label="Soundbox pairing code" inputMode="numeric" placeholder="6-digit code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value.replace(/[^0-9 ]/g, ""))} style={{ width: 150 }} />
        <button className="primary" disabled={busy || code.replace(/\D/g, "").length !== 6} onClick={() => void pair()}>{list.length ? "Pair another Soundbox" : "Add Soundbox"}</button>
        <button disabled={busy} onClick={() => setScanning(!scanning)}>{scanning ? "Stop camera" : "Scan its QR"}</button>
      </div>
      {scanning && <PairScanner onCode={(c) => { setScanning(false); setCode(c); void pair(c); }} onProblem={(m) => { setScanning(false); onMsg(m); }} />}
    </>
  );
}

function PaymentSound({ onMsg }: { onMsg: (m: string) => void }) {
  const ps = usePaySound();
  const [amount, setAmount] = useState("12.50");
  const cents = Math.round(Number(amount) * 100);
  const test = () => { if (!sayPayment(1250)) onMsg("Tap the screen once more, then press Test again: the browser allows sound only after a touch."); };
  return (
    <>
      <h3>Payment sound</h3>
      <p className="muted">When the bank's PayNow email arrives, this device plays a chime and says the amount, for example "{paySentence(1250)}" It works while the app is open on this screen. {ps.canSpeak ? "" : "This browser has no voice, so only the chime plays."}</p>
      <div className="choices" role="group" aria-label="Payment sound" style={{ marginTop: "0.625em" }}>
        <button className={ps.on ? "selected" : ""} aria-pressed={ps.on} onClick={() => setPaySound(true)}>On</button>
        <button className={!ps.on ? "selected" : ""} aria-pressed={!ps.on} onClick={() => setPaySound(false)}>Off</button>
      </div>
      <div className="settingsgroup">
        <button onClick={test}>Test the sound</button>
      </div>
      {ps.simulator && (
        <>
          <p className="muted">Demonstration only: send the email UOB would send for a payment of this amount. It goes through the same matching as a real one.</p>
          <div className="settingsgroup">
            <input aria-label="Simulated amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} style={{ width: 110 }} />
            <button className="primary" disabled={!Number.isInteger(cents) || cents <= 0} onClick={() => void simulatePayment({ amountCents: cents }).then((e) => onMsg(e ?? "Simulated UOB email sent."))}>Send a simulated UOB payment</button>
          </div>
        </>
      )}
    </>
  );
}

/**
 * Settings as a full screen with a rail (Q18): Station (this person's own choices), Selling (what the shop's till shows and how it behaves),
 * Menu & prices, Training and About. Sections that change the shop's setup are for managers.
 */
/**
 * What cashiers and managers may do without a manager (handout 4.10: per-permission gates). The owner ticks; the server enforces it.
 * A change reaches a person the next time they sign in.
 */
type CustomRole = { id: string; name: string; base: "cashier" | "manager"; perms: string[] };
type PermOption = { id: string; label: string; help: string; roles: Array<"cashier" | "manager">; family: "till" | "office" };
type PermView = { roles: { cashier: string[]; manager: string[] }; custom: CustomRole[]; options: PermOption[] };

/**
 * What staff may do (the Revel model, TengSern 29 Nov 2026): roles across the top (Cashier, Manager, and the shop's own named roles such as
 * Supervisor), permissions down the side in two groups, on the till and in the back office. Where a box is empty the till asks for the code
 * and PIN of someone who may, never a dead button. Each tick saves at once and applies the next time that person signs in.
 */
function PermissionsCard() {
  const [v, setV] = useState<PermView | null>(null);
  const [msg, setMsg] = useState("");
  const [newRole, setNewRole] = useState<{ name: string; base: "cashier" | "manager" } | null>(null);
  useEffect(() => { void staffFetch("/api/settings/permissions").then(async (r) => { if ("res" in r && r.res.ok) setV((await r.res.json()) as PermView); }); }, []);
  if (!v) return null;
  const put = async (body: object, ok: string) => {
    const r = await staffFetch("/api/settings/permissions", { method: "PUT", body });
    if (!("res" in r)) return setMsg(r.problem);
    const j = (await r.res.json().catch(() => ({}))) as PermView & { error?: string };
    if (!r.res.ok) return setMsg(r.res.status === 403 ? "Only the brand owner can change what staff may do." : `Not saved: ${j.error ?? "try again"}.`);
    setV(j); setMsg(ok);
    window.dispatchEvent(new Event("pos:roles-changed")); // the Staff list below shows the roles as they are now
  };
  const toggle = (role: "cashier" | "manager", id: string) => void put({ [role]: v.roles[role].includes(id) ? v.roles[role].filter((x) => x !== id) : [...v.roles[role], id] }, "Saved. It applies the next time that person signs in.");
  const toggleCustom = (rid: string, id: string) => void put({ custom: v.custom.map((r) => (r.id === rid ? { ...r, perms: r.perms.includes(id) ? r.perms.filter((x) => x !== id) : [...r.perms, id] } : r)) }, "Saved. It applies the next time that person signs in.");
  const addRole = () => {
    if (!newRole?.name.trim()) return;
    // A new role starts with what its base has now.
    void put({ custom: [...v.custom, { name: newRole.name.trim(), base: newRole.base, perms: v.roles[newRole.base].filter((p) => v.options.some((o) => o.id === p)) }] }, `${newRole.name.trim()} added. Tick what it may do, then give it to people under Staff.`);
    setNewRole(null);
  };
  const removeRole = async (r: CustomRole) => {
    if (!(await askConfirm({ title: `Remove the role ${r.name}?`, message: `People who have it go back to ${r.base === "manager" ? "Manager" : "Cashier"}.`, ok: "Remove", cancel: "Keep" }))) return;
    void put({ custom: v.custom.filter((x) => x.id !== r.id) }, `${r.name} removed.`);
  };
  const columns: Array<{ key: string; label: string; base: "cashier" | "manager"; has: (id: string) => boolean; flip: (id: string) => void; custom?: CustomRole }> = [
    { key: "cashier", label: "Cashier", base: "cashier", has: (id) => v.roles.cashier.includes(id), flip: (id) => toggle("cashier", id) },
    { key: "manager", label: "Manager", base: "manager", has: (id) => v.roles.manager.includes(id), flip: (id) => toggle("manager", id) },
    ...v.custom.map((r) => ({ key: r.id, label: r.name, base: r.base, has: (id: string) => r.perms.includes(id), flip: (id: string) => toggleCustom(r.id, id), custom: r })),
  ];
  const family = (f: "till" | "office", title: string) => (
    <>
      <tr><th colSpan={columns.length + 1} style={{ textAlign: "left", paddingTop: 14 }}>{title}</th></tr>
      {v.options.filter((o) => o.family === f).map((o) => (
        <tr key={o.id} style={{ borderTop: "1px solid var(--line)" }}>
          <td style={{ padding: "8px 0" }}>{o.label}{o.help ? <div className="muted" style={{ fontSize: ".85em" }}>{o.help}</div> : null}</td>
          {columns.map((c) => <td key={c.key} style={{ textAlign: "center" }}>{o.roles.includes(c.base) ? <input type="checkbox" aria-label={`${c.label}: ${o.label}`} checked={c.has(o.id)} onChange={() => c.flip(o.id)} /> : <span className="muted" title="Not for this role">—</span>}</td>)}
        </tr>
      ))}
    </>
  );
  return (
    <section className="e2e-card" style={{ marginTop: 16 }}>
      <h3>What staff may do</h3>
      <p className="muted">Tick what each role may do on its own. Where a box is empty, the till asks for the code and PIN of someone who may. The owner may always do everything. Add a role of your own (Supervisor, Barista…) for people between Cashier and Manager.</p>
      {msg && <p className="flash" role="status">{msg}</p>}
      <div style={{ overflowX: "auto" }}>
        <table className="perm-table" style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr><th style={{ textAlign: "left" }}>Permission</th>{columns.map((c) => <th key={c.key}>{c.label}{c.custom ? <><div className="muted" style={{ fontSize: ".75em", fontWeight: 400 }}>like {c.base === "manager" ? "Manager" : "Cashier"}</div><button className="secondary sm" style={{ marginTop: 4 }} aria-label={`Remove the role ${c.label}`} onClick={() => void removeRole(c.custom!)}>Remove</button></> : null}</th>)}</tr></thead>
          <tbody>
            {family("till", "On the till")}
            {family("office", "Back office")}
          </tbody>
        </table>
      </div>
      {newRole ? (
        <div className="row" style={{ marginTop: 10, gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <input aria-label="New role name" placeholder="e.g. Supervisor" maxLength={30} value={newRole.name} onChange={(e) => setNewRole({ ...newRole, name: e.target.value })} />
          <select aria-label="New role based on" value={newRole.base} onChange={(e) => setNewRole({ ...newRole, base: e.target.value as "cashier" | "manager" })}><option value="cashier">based on Cashier</option><option value="manager">based on Manager</option></select>
          <button className="primary sm" disabled={!newRole.name.trim()} onClick={addRole}>Add role</button>
          <button className="secondary sm" onClick={() => setNewRole(null)}>Cancel</button>
        </div>
      ) : v.custom.length < 12 && <button className="secondary sm" style={{ marginTop: 10 }} onClick={() => setNewRole({ name: "", base: "cashier" })}>Add a role…</button>}
      <OnePerson options={v.options} roles={v.roles} custom={v.custom} />
    </section>
  );
}

/**
 * The shop's staff: who they are, their role, and adding someone. The owner types the new person's PIN here (it is kept only as a hash) and
 * tells them; they can change it later. Changing a role applies the next time that person signs in.
 */
function StaffCard() {
  type Person = { id: string; code: string; name: string; role: string; roleId: string | null; outletId: string | null; active: boolean };
  const [people, setPeople] = useState<Person[]>([]);
  const [custom, setCustom] = useState<CustomRole[]>([]);
  const [outlets, setOutlets] = useState<Array<{ id: string; name: string }>>([]);
  const [f, setF] = useState<{ name: string; code: string; pin: string; role: string; outletId: string; phone: string } | null>(null);
  const [msg, setMsg] = useState("");
  const load = async () => {
    const [a, b, c] = await Promise.all([staffFetch("/api/staff"), staffFetch("/api/settings/permissions"), staffFetch("/api/outlets")]);
    if ("res" in a && a.res.ok) setPeople(((await a.res.json()) as { staff: Person[] }).staff.filter((p) => p.active));
    if ("res" in b && b.res.ok) setCustom(((await b.res.json()) as PermView).custom ?? []);
    if ("res" in c && c.res.ok) { const j = (await c.res.json()) as { outlets?: Array<{ id: string; name: string }> } | Array<{ id: string; name: string }>; setOutlets(Array.isArray(j) ? j : j.outlets ?? []); }
  };
  useEffect(() => { void load(); const on = () => void load(); window.addEventListener("pos:roles-changed", on); return () => window.removeEventListener("pos:roles-changed", on); }, []);
  const roleOf = (p: Person) => (p.roleId && custom.some((r) => r.id === p.roleId) ? p.roleId : p.role);
  const roleName = (id: string) => custom.find((r) => r.id === id)?.name ?? (id === "manager" ? "Manager" : id === "owner" ? "Owner" : "Cashier");
  const setRole = async (p: Person, role: string) => {
    const r = await staffFetch(`/api/staff/${p.id}/role`, { method: "PUT", body: { role } });
    if (!("res" in r)) return setMsg(r.problem);
    if (!r.res.ok) return setMsg(r.res.status === 403 ? "Only the owner can change roles." : "That was not saved.");
    setMsg(`${p.name} is now ${roleName(role)}. It applies the next time they sign in.`);
    void load();
  };
  const add = async () => {
    if (!f) return;
    const r = await staffFetch("/api/staff", { body: { name: f.name.trim(), code: f.code.trim().toUpperCase(), pin: f.pin, role: f.role, ...(f.outletId ? { outletId: f.outletId } : {}), ...(f.phone.trim() ? { phone: f.phone.trim() } : {}) } });
    if (!("res" in r)) return setMsg(r.problem);
    const j = (await r.res.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!r.res.ok) return setMsg(`Not added: ${j.message ?? j.error ?? "check the details"}.`);
    setMsg(`${f.name.trim()} added as ${roleName(f.role)}. They sign in with the code ${f.code.trim().toUpperCase()} and the PIN you chose; tell them in person.`);
    setF(null); void load();
  };
  const pinOk = (pin: string, role: string) => /^\d{4,8}$/.test(pin) && (custom.find((r) => r.id === role)?.base ?? role) !== "owner";
  return (
    <section className="e2e-card" style={{ marginTop: 16 }}>
      <h3>Staff</h3>
      <p className="muted">Everyone who signs in, and their role. Change a role here; what each role may do is set in the table above.</p>
      {msg && <p className="flash" role="status">{msg}</p>}
      {people.map((p) => (
        <div className="arr-row" key={p.id}>
          <label style={{ flex: 1 }}><b>{p.name}</b> <span className="muted">· {p.code}{p.outletId ? ` · ${outlets.find((o) => o.id === p.outletId)?.name ?? p.outletId} only` : ""}</span></label>
          {p.role === "owner" ? <span className="muted">Owner</span> : (
            <select aria-label={`${p.name}: role`} value={roleOf(p)} onChange={(e) => void setRole(p, e.target.value)}>
              <option value="cashier">Cashier</option>
              <option value="manager">Manager</option>
              {custom.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          )}
        </div>
      ))}
      {f ? (
        <div className="row" style={{ marginTop: 10, gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
          <label className="field">Name<input value={f.name} maxLength={40} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="field">Staff code<input value={f.code} maxLength={12} placeholder="e.g. AMY" onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })} /></label>
          <label className="field">PIN (4 to 8 digits)<input type="password" inputMode="numeric" autoComplete="new-password" value={f.pin} maxLength={8} onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, "") })} /></label>
          <label className="field">Role<select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="cashier">Cashier</option><option value="manager">Manager</option>{custom.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
          {outlets.length > 1 && <label className="field">Outlet<select value={f.outletId} onChange={(e) => setF({ ...f, outletId: e.target.value })}><option value="">Every outlet</option>{outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>}
          <label className="field">Phone (optional)<input value={f.phone} placeholder="+65 8111 1111" onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
          <button className="primary sm" disabled={!f.name.trim() || f.code.length < 2 || !pinOk(f.pin, f.role)} onClick={() => void add()}>Add</button>
          <button className="secondary sm" onClick={() => setF(null)}>Cancel</button>
        </div>
      ) : <button className="secondary sm" style={{ marginTop: 10 }} onClick={() => setF({ name: "", code: "", pin: "", role: "cashier", outletId: "", phone: "" })}>Add a person…</button>}
    </section>
  );
}

/** One person who differs from their role: for each permission, follow the role, always allow, or never allow. */
function OnePerson({ options, roles, custom = [] }: { options: Array<{ id: string; label: string }>; roles: { cashier: string[]; manager: string[] }; custom?: CustomRole[] }) {
  type Person = { id: string; name: string; role: string; roleId?: string | null; active: boolean; allow: string[]; deny: string[] };
  const [people, setPeople] = useState<Person[]>([]);
  const [id, setId] = useState("");
  const [msg, setMsg] = useState("");
  const load = async () => { const r = await staffFetch("/api/staff"); if ("res" in r && r.res.ok) setPeople(((await r.res.json()) as { staff: Person[] }).staff.filter((p) => p.active && (p.role === "cashier" || p.role === "manager"))); };
  useEffect(() => { void load(); }, []);
  const who = people.find((p) => p.id === id);
  const set = async (perm: string, how: "role" | "allow" | "deny") => {
    if (!who) return;
    const allow = who.allow.filter((x) => x !== perm), deny = who.deny.filter((x) => x !== perm);
    if (how === "allow") allow.push(perm);
    if (how === "deny") deny.push(perm);
    const r = await staffFetch(`/api/staff/${who.id}/permissions`, { method: "PUT", body: { allow, deny } });
    if (!("res" in r)) return setMsg(r.problem);
    if (!r.res.ok) return setMsg(r.res.status === 403 ? "Only the owner can change what a person may do." : "That was not saved.");
    setMsg(`Saved for ${who.name}. It applies the next time they sign in.`);
    void load();
  };
  const changed = (p: Person) => p.allow.length + p.deny.length;
  return (
    <div style={{ marginTop: 18 }}>
      <h3>One person different from their role</h3>
      <p className="muted">For a senior cashier who may refund, or a new manager who may not yet change prices. Everything not set here follows the person's role above.</p>
      <label className="field">Person
        <select aria-label="Person" value={id} onChange={(e) => { setId(e.target.value); setMsg(""); }}>
          <option value="">Choose a person…</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name} · {custom.find((r) => r.id === p.roleId)?.name ?? p.role}{changed(p) ? ` · ${changed(p)} of their own` : ""}</option>)}
        </select>
      </label>
      {msg && <p className="flash" role="status">{msg}</p>}
      {who && options.map((o) => {
        const how = who.deny.includes(o.id) ? "deny" : who.allow.includes(o.id) ? "allow" : "role";
        const named = custom.find((r) => r.id === who.roleId && r.base === who.role);
        const byRole = (named ? named.perms : roles[who.role as "cashier" | "manager"] ?? []).includes(o.id);
        return (
          <div className="arr-row" key={o.id}>
            <label style={{ flex: 1 }}>{o.label}</label>
            <select aria-label={`${who.name}: ${o.label}`} value={how} onChange={(e) => void set(o.id, e.target.value as "role" | "allow" | "deny")}>
              <option value="role">As their role ({byRole ? "yes" : "no"})</option>
              <option value="allow">Always yes</option>
              <option value="deny">Always no</option>
            </select>
          </div>
        );
      })}
    </div>
  );
}

/** The shop's own ways to pay: a delivery platform, a gift certificate, a house account. Each is recorded under its name, like Card. */
function CustomTendersEditor({ tenders, onSave }: { tenders: CustomTender[]; onSave: (t: CustomTender[]) => void }) {
  const [name, setName] = useState("");
  const taken = tenders.some((t) => t.name.toLowerCase() === name.trim().toLowerCase());
  return (
    <section className="e2e-card" style={{ marginTop: 16 }}>
      <h3>Your own payment types</h3>
      <p className="muted">For money that reaches you another way: a delivery platform (GrabFood, foodpanda), a gift certificate, a house account. The till records the payment under this name and does not charge anything. Tick Voucher for a paper or app voucher taken as payment; give it a value (a $2 voucher) or leave the value empty when the amount differs each time. A voucher never gives change. Each one appears under Payment options below, where it can be hidden or moved.</p>
      {tenders.map((t) => <div className="arr-row" key={t.id}><label style={{ flex: 1 }}>{t.name}</label><label className="muted" style={{ display: "flex", alignItems: "center", gap: 6 }}><input type="checkbox" checked={!!t.voucher} onChange={(e) => onSave(tenders.map((x) => (x.id === t.id ? { id: x.id, name: x.name, ...(e.target.checked ? { voucher: true } : {}) } : x)))} />Voucher</label>{t.voucher && <label className="muted" style={{ display: "flex", alignItems: "center", gap: 6 }}>worth S$<input style={{ width: 70 }} inputMode="decimal" aria-label={`Face value of ${t.name}`} placeholder="any" defaultValue={t.valueCents ? (t.valueCents / 100).toFixed(2) : ""} onBlur={(e) => { const c = Math.round(Number(e.target.value || 0) * 100); if (c !== (t.valueCents ?? 0)) onSave(tenders.map((x) => (x.id === t.id ? { id: x.id, name: x.name, voucher: true, ...(c > 0 ? { valueCents: c } : {}) } : x))); }} /></label>}<button className="secondary sm" aria-label={`Remove payment type ${t.name}`} onClick={() => onSave(tenders.filter((x) => x.id !== t.id))}>Remove</button></div>)}
      {tenders.length < 12 && (
        <div className="row" style={{ marginTop: 8 }}>
          <input aria-label="New payment type name" placeholder="e.g. GrabFood" maxLength={30} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="secondary sm" disabled={!name.trim() || taken} onClick={() => { onSave([...tenders, { id: `ct-${Date.now().toString(36)}`, name: name.trim() }]); setName(""); }}>Add payment type</button>
        </div>
      )}
      <p className="muted">Removing one does not change past sales: each payment keeps the name it was taken under.</p>
    </section>
  );
}

/** The shop's own buttons (handout 4.11): a name, a colour, an icon and a web address, shown on the action strip, the dashboard, or both. */
function CustomActionsEditor({ actions, onSave }: { actions: CustomAction[]; onSave: (a: CustomAction[]) => void }) {
  const blank = { label: "", icon: "↗", color: "#1b9bd8", url: "https://", where: "dashboard" as CustomAction["where"] };
  const [d, setD] = useState(blank);
  const okUrl = /^https?:\/\/[^\s.]+\.[^\s]+$/i.test(d.url.trim());
  return (
    <section className="e2e-card" style={{ marginTop: 16 }}>
      <h3>Your own buttons</h3>
      <p className="muted">A button that opens a web page in a new tab: a supplier's ordering page, a delivery platform's merchant screen, a staff handbook. Only web addresses can be opened.</p>
      {actions.map((a) => (
        <div className="arr-row" key={a.id}>
          <label style={{ flex: 1 }}><span style={{ color: a.color, fontWeight: 700 }}>{a.icon}</span> {a.label} <span className="muted">· {a.where === "both" ? "Strip and dashboard" : a.where === "strip" ? "Action strip" : "Dashboard"} · {a.url.replace(/^https?:\/\//, "").slice(0, 40)}</span></label>
          <button className="secondary sm" aria-label={`Remove button ${a.label}`} onClick={() => onSave(actions.filter((x) => x.id !== a.id))}>Remove</button>
        </div>
      ))}
      {actions.length < 12 && (
        <div className="row" style={{ marginTop: 8, flexWrap: "wrap", gap: 8 }}>
          <input aria-label="Button name" placeholder="Name" maxLength={24} value={d.label} onChange={(e) => setD({ ...d, label: e.target.value })} />
          <input aria-label="Button icon" placeholder="Icon" maxLength={2} style={{ width: 60 }} value={d.icon} onChange={(e) => setD({ ...d, icon: e.target.value })} />
          <input aria-label="Button colour" type="color" value={d.color} onChange={(e) => setD({ ...d, color: e.target.value })} />
          <input aria-label="Button web address" placeholder="https://..." style={{ flex: 1, minWidth: 200 }} maxLength={500} value={d.url} onChange={(e) => setD({ ...d, url: e.target.value })} />
          <select aria-label="Where the button shows" value={d.where} onChange={(e) => setD({ ...d, where: e.target.value as CustomAction["where"] })}><option value="dashboard">Dashboard</option><option value="strip">Action strip</option><option value="both">Both</option></select>
          <button className="secondary sm" disabled={!d.label.trim() || !okUrl} onClick={() => { onSave([...actions, { id: `ca-${Date.now().toString(36)}`, label: d.label.trim(), icon: d.icon.trim() || "↗", color: d.color, url: d.url.trim(), where: d.where }]); setD(blank); }}>Add button</button>
        </div>
      )}
    </section>
  );
}

/** Link the signed-in person's own Telegram, so they can sign in at any till by scanning its QR (which also clocks them in). */
function TelegramLink() {
  const [code, setCode] = useState<{ code: string; bot: string | null; minutes: number } | null>(null);
  const [msg, setMsg] = useState("");
  const make = async () => {
    setMsg("");
    const r = await staffFetch("/api/telegram/link-code", { method: "POST" });
    if (!("res" in r)) return setMsg(r.problem);
    if (r.res.status === 404) return setMsg("Telegram is not set up for this shop yet.");
    if (!r.res.ok) return setMsg("A code could not be made just now.");
    setCode((await r.res.json()) as { code: string; bot: string | null; minutes: number });
  };
  return (
    <>
      <h3>Sign in with Telegram</h3>
      <p className="muted">Link your Telegram once. After that, scan the QR on any till's sign-in screen to sign in and clock in, with no PIN.</p>
      <div className="row"><button className="secondary sm" onClick={() => void make()}>Link my Telegram</button></div>
      {code && <p role="status">Open Telegram, find {code.bot ? <b>@{code.bot}</b> : "the shop's bot"} and send it: <b>/link {code.code}</b><span className="muted"> · works once, for {code.minutes} minutes</span></p>}
      {msg && <p className="muted" role="alert">{msg}</p>}
    </>
  );
}

/** How long member credit lasts, how long it can be brought back, and the smallest top-up (the owner's rules of 25 Nov 2026, as settings). */
/** Google and Microsoft sign-in for customers of the online shop and kiosk: one switch each, off until the owner turns it on. */
/**
 * The shop's own accounts with outside services (Google and Microsoft sign-in, YeahPay, Stripe, Resend). The owner types the keys here;
 * the server keeps them encrypted and never sends them back, so a saved key is shown only as "saved".
 */
function ProvidersCard() {
  type P = { id: string; title: string; fields: Array<{ key: string; label: string; secret: boolean; optional?: boolean; choices?: string[] }>; state: "own" | "server" | "none"; savedAt?: string; shown?: Record<string, string>; unreadable?: boolean };
  type View = { canSave: boolean; addresses: Record<string, string>; providers: P[] };
  const [v, setV] = useState<View | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => void staffFetch("/api/settings/providers").then(async (x) => { if ("res" in x && x.res.ok) setV((await x.res.json()) as View); });
  useEffect(load, []);
  if (!v) return null;
  const send = async (p: P, method: "PUT" | "DELETE") => {
    if (busy) return;
    if (method === "DELETE" && !window.confirm(`Remove this shop's own ${p.title} keys?`)) return;
    setBusy(true);
    const x = await staffFetch(`/api/settings/providers/${p.id}`, { method, ...(method === "PUT" ? { body: form } : {}) });
    setBusy(false);
    if (!("res" in x)) return setMsg("Could not reach the server. Nothing was saved.");
    const j = (await x.res.json().catch(() => null)) as (View & { message?: string }) | null;
    if (!x.res.ok) return setMsg(x.res.status === 403 ? "Only the brand owner can change these." : `Not saved: ${j?.message ?? "check the boxes"}`);
    setV(j); setOpen(null); setForm({});
    window.dispatchEvent(new Event("pos:providers")); // the Qlub card shows once its keys are saved
    setMsg(method === "PUT" ? `${p.title}: saved and in use from now.` : `${p.title}: this shop's own keys were removed.`);
  };
  const said = (p: P) => p.unreadable ? "Saved, but the server can no longer read it (its secrets key changed). Type the keys in again." : p.state === "own" ? `This shop's own, saved ${p.savedAt ? new Date(p.savedAt).toLocaleDateString() : ""}${Object.values(p.shown ?? {}).length ? ` (${Object.values(p.shown ?? {}).join(", ")})` : ""}` : p.state === "server" ? "Using the one set on the server" : "Not set up";
  return (
    <section className="e2e-card" style={{ marginTop: 16 }}>
      <h3>Connected services</h3>
      <p className="muted">This shop's own accounts for customer sign-in, online payment and email. Keys typed here are kept encrypted and are never shown again, not even to you; to change one, type it in again.</p>
      {!v.canSave && <div className="flash warn">The server has no key to keep secrets with yet, so nothing can be saved here.</div>}
      {msg && <p className="flash" role="status">{msg}</p>}
      {v.providers.map((p) => (
        <div key={p.id} style={{ padding: "8px 0", borderTop: "1px solid var(--line, #e5e7eb)" }}>
          <div className="row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <span><b>{p.title}</b> <span className={p.unreadable ? "error" : "muted"}>· {said(p)}</span></span>
            <span className="row" style={{ gap: 6 }}>
              <button className="secondary sm" disabled={!v.canSave} onClick={() => { setOpen(open === p.id ? null : p.id); setForm(p.fields.some((f) => f.choices) ? Object.fromEntries(p.fields.filter((f) => f.choices).map((f) => [f.key, f.choices![0]!])) : {}); setMsg(""); }}>{p.state === "own" || p.unreadable ? "Replace" : "Set up"}</button>
              {(p.state === "own" || p.unreadable) && <button className="secondary sm" disabled={busy} onClick={() => void send(p, "DELETE")}>Remove</button>}
            </span>
          </div>
          {open === p.id && (
            <div style={{ marginTop: 8 }}>
              {v.addresses[p.id] && <p className="muted" style={{ fontSize: 13 }}>Give this address to the service when it asks where to send people or payment results: <code>{v.addresses[p.id]}</code></p>}
              <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
                {p.fields.map((f) => (
                  <label className="field" key={f.key}>{f.label}
                    {f.choices
                      ? <select aria-label={`${p.title}: ${f.label}`} value={form[f.key] ?? f.choices[0]} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}>{f.choices.map((c) => <option key={c} value={c}>{c}</option>)}</select>
                      : <input aria-label={`${p.title}: ${f.label}`} type={f.secret ? "password" : "text"} autoComplete="off" spellCheck={false} value={form[f.key] ?? ""} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />}
                  </label>
                ))}
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button className="primary sm" disabled={busy || p.fields.some((f) => !f.optional && !(form[f.key] ?? "").trim())} onClick={() => void send(p, "PUT")}>Save</button>
                <button className="secondary sm" onClick={() => { setOpen(null); setForm({}); }}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}

/**
 * Qlub, outlet by outlet: guests pay at the table from their phone, or online customers are sent to Qlub's page. Both off until switched on.
 * Shows only once the Qlub keys are saved above.
 */
function QlubCard() {
  type Row = { id: string; name: string; payAtTable: boolean; redirect: boolean; code?: string; payMinutes: number };
  type View = { ready: boolean; redirectReady: boolean; address: string; outlets: Row[] };
  const [v, setV] = useState<View | null>(null);
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const load = () => void staffFetch("/api/settings/qlub").then(async (x) => { if ("res" in x && x.res.ok) setV((await x.res.json()) as View); });
  useEffect(() => { load(); window.addEventListener("pos:providers", load); return () => window.removeEventListener("pos:providers", load); }, []);
  if (!v?.ready) return null;
  const save = async (o: Row, patch: Partial<Row>) => {
    const x = await staffFetch(`/api/settings/qlub/${encodeURIComponent(o.id)}`, { method: "PUT", body: patch });
    if (!("res" in x)) return setMsg("Could not reach the server. Nothing was saved.");
    const j = (await x.res.json().catch(() => null)) as (View & { message?: string }) | null;
    if (!x.res.ok) return setMsg(`Not saved: ${j?.message ?? "please try again"}`);
    setV(j); setMsg(`${o.name}: saved.`);
    if (patch.payAtTable !== undefined) void loadFloor();
  };
  return (
    <section className="e2e-card" style={{ marginTop: 16 }}>
      <h3>Qlub</h3>
      <p className="muted">Pay at Table: staff key in the order and press Release Bill, then the guests scan the table's Qlub QR and pay. QR ordering: customers who order on your own page pay on Qlub's page. An order that is not paid in time is cancelled by itself and never reaches the kitchen. Qlub's table IDs must be the same as your table names.</p>
      {msg && <p className="flash" role="status">{msg}</p>}
      {v.outlets.map((o) => (
        <div key={o.id} className="row" style={{ padding: "8px 0", borderTop: "1px solid var(--line, #e5e7eb)", gap: 16, flexWrap: "wrap", alignItems: "center" }}>
          <b style={{ minWidth: 120 }}>{o.name}</b>
          <label className="row" style={{ gap: 6, alignItems: "center" }}><input type="checkbox" aria-label={`${o.name}: Pay at Table`} checked={o.payAtTable} onChange={(e) => void save(o, { payAtTable: e.target.checked })} />Pay at Table</label>
          <label className="row" style={{ gap: 6, alignItems: "center" }} title={v.redirectReady ? undefined : "Add Qlub's redirect key under Connected services first"}><input type="checkbox" aria-label={`${o.name}: QR ordering`} checked={o.redirect} disabled={!v.redirectReady && !o.redirect} onChange={(e) => void save(o, { redirect: e.target.checked })} />QR ordering</label>
          <label className="field">Qlub restaurant code
            <span className="row" style={{ gap: 6 }}>
              <input aria-label={`${o.name}: Qlub restaurant code`} placeholder={o.id} autoComplete="off" spellCheck={false} value={codes[o.id] ?? o.code ?? ""} onChange={(e) => setCodes({ ...codes, [o.id]: e.target.value })} />
              <button className="secondary sm" disabled={(codes[o.id] ?? o.code ?? "").trim() === (o.code ?? "")} onClick={() => void save(o, { code: (codes[o.id] ?? "").trim() })}>Save</button>
            </span>
          </label>
          {o.redirect && (
            <label className="field" title="An online order that is not paid in this time is cancelled. The kitchen never gets it.">Time to pay online
              <select aria-label={`${o.name}: time to pay online`} value={o.payMinutes} onChange={(e) => void save(o, { payMinutes: Number(e.target.value) })}>
                {[...new Set([5, 10, 15, 20, 30, 60, 120, o.payMinutes])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m} minutes</option>)}
              </select>
            </label>
          )}
        </div>
      ))}
    </section>
  );
}

function SigninCard() {
  const [v, setV] = useState<{ google: boolean; microsoft: boolean; ready: { google: boolean; microsoft: boolean } } | null>(null);
  const [msg, setMsg] = useState("");
  useEffect(() => { void staffFetch("/api/settings/signin").then(async (x) => { if ("res" in x && x.res.ok) setV(await x.res.json()); }); }, []);
  if (!v) return null;
  const set = async (k: "google" | "microsoft", on: boolean) => {
    const x = await staffFetch("/api/settings/signin", { method: "PUT", body: { [k]: on } });
    if ("res" in x && x.res.ok) { setV(await x.res.json()); setMsg("Saved."); } else setMsg("res" in x && x.res.status === 403 ? "Only the brand owner can change sign-in." : "Could not save. Try again.");
  };
  const row = (k: "google" | "microsoft", name: string) => (
    <label className="row" style={{ gap: 8, alignItems: "center" }}>
      <input type="checkbox" aria-label={`${name} sign-in`} checked={v[k]} onChange={(e) => void set(k, e.target.checked)} />
      <span>{name}{v[k] && !v.ready[k] ? <span className="muted"> · switched on, but not showing yet: this server has no {name} app registration</span> : !v.ready[k] ? <span className="muted"> · needs a {name} app registration on the server first</span> : null}</span>
    </label>
  );
  return (
    <section className="e2e-card" style={{ marginTop: 16 }}>
      <h3>Customer sign-in</h3>
      <p className="muted">Customers sign in with their phone number. These add a "Continue with" button to the online shop. Both are off unless switched on here.</p>
      {msg && <p className="flash" role="status">{msg}</p>}
      {row("google", "Google")}
      {row("microsoft", "Microsoft")}
    </section>
  );
}
function CreditRulesCard() {
  const [r, setR] = useState<{ validityDays: string; reinstateDays: string; min: string; bonusPct: string; bonusMin: string } | null>(null);
  const [msg, setMsg] = useState("");
  useEffect(() => { void staffFetch("/api/settings/credit").then(async (x) => { if ("res" in x && x.res.ok) { const j = (await x.res.json()) as { validityDays: number; reinstateDays: number; minTopupCents: number; bonusPct?: number; bonusMinCents?: number }; setR({ validityDays: String(j.validityDays), reinstateDays: String(j.reinstateDays), min: (j.minTopupCents / 100).toFixed(2), bonusPct: String(j.bonusPct ?? 0), bonusMin: ((j.bonusMinCents ?? 0) / 100).toFixed(2) }); } }); }, []);
  if (!r) return null;
  const save = async () => {
    const x = await staffFetch("/api/settings/credit", { method: "PUT", body: { validityDays: Math.round(Number(r.validityDays)), reinstateDays: Math.round(Number(r.reinstateDays)), minTopupCents: Math.round(Number(r.min) * 100), bonusPct: Math.round(Number(r.bonusPct)), bonusMinCents: Math.round(Number(r.bonusMin) * 100) } });
    setMsg("res" in x && x.res.ok ? "Saved." : "res" in x && x.res.status === 403 ? "Only the brand owner can change the credit rules." : "Check the numbers: days and the bonus percentage are whole numbers (the bonus 0 to 100), and the top-ups are amounts.");
  };
  return (
    <section className="e2e-card" style={{ marginTop: 16 }}>
      <h3>Member credit</h3>
      <p className="muted">Credit is valid for a time counted from the member's last top-up. After that it cannot be spent, but a top-up within the reinstatement time brings the whole balance back. Past that, it is written off at their next top-up.</p>
      {msg && <p className="flash" role="status">{msg}</p>}
      <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
        <label className="field">Valid for (days after the last top-up; 0 = never expires)<input aria-label="Credit valid for days" inputMode="numeric" value={r.validityDays} onChange={(e) => setR({ ...r, validityDays: e.target.value.replace(/\D/g, "") })} /></label>
        <label className="field">Can be brought back for (days after expiry)<input aria-label="Credit reinstatement days" inputMode="numeric" value={r.reinstateDays} onChange={(e) => setR({ ...r, reinstateDays: e.target.value.replace(/\D/g, "") })} /></label>
        <label className="field">Smallest top-up (S$)<input aria-label="Smallest top-up" inputMode="decimal" value={r.min} onChange={(e) => setR({ ...r, min: e.target.value.replace(/[^\d.]/g, "") })} /></label>
      </div>
      <p className="muted">Top-up bonus: extra credit given on top of what the member pays. {Number(r.bonusPct) > 0 ? `Now: a top-up of ${formatMoney(Math.round(Number(r.bonusMin) * 100))} or more gets ${r.bonusPct}% more (a S$100.00 top-up gives ${formatMoney(10000 + Math.floor(100 * Number(r.bonusPct)))} of credit).` : "Now: no bonus."} A top-up is a deposit, not a sale: it is never counted in the sales reports, and the bonus is listed apart from what was paid.</p>
      <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
        <label className="field">Bonus (% of the top-up; 0 = none)<input aria-label="Top-up bonus percent" inputMode="numeric" value={r.bonusPct} onChange={(e) => setR({ ...r, bonusPct: e.target.value.replace(/\D/g, "") })} /></label>
        <label className="field">Smallest top-up that gets the bonus (S$)<input aria-label="Smallest top-up for the bonus" inputMode="decimal" value={r.bonusMin} onChange={(e) => setR({ ...r, bonusMin: e.target.value.replace(/[^\d.]/g, "") })} /></label>
      </div>
      <div className="row"><button className="primary sm" onClick={() => void save()}>Save</button></div>
    </section>
  );
}

/**
 * The shop's own loyalty rules (TengSern, 17 Nov 2026): points with a minimum purchase and an expiry, and a stamp card that can be tied
 * to items and can expire. Shown only where the platform has switched rewards on for this merchant.
 */
function RewardsCard() {
  type Form = { pointsEnabled: boolean; rate: string; min: string; days: string; welcomePoints: string; welcomeVoucher: string; cardOn: boolean; target: string; cardMin: string; title: string; reward: string; items: string[]; cats: string[]; cardDays: string; forItems: boolean };
  const [f, setF] = useState<Form | null>(null);
  const [menu, setMenu] = useState<{ products: Array<{ id: string; name: string; category: string }> }>({ products: [] });
  const [msg, setMsg] = useState("");
  useEffect(() => {
    void staffFetch("/api/settings/rewards").then(async (x) => {
      if (!("res" in x) || !x.res.ok) return;
      const j = (await x.res.json()) as { allowed: boolean; rewards: { pointsEnabled: boolean; earnPointsPerDollar: number; pointsMinSpendCents?: number; pointsValidDays?: number; welcomePoints: number; welcomeVoucherCents: number; stampCard: { enabled: boolean; target: number; minPaidCents: number; rewardTitle: string; rewardCents: number; productIds?: string[]; categories?: string[]; validDays?: number; rewardForItems?: boolean } } };
      if (!j.allowed) return;
      const r = j.rewards, c = r.stampCard;
      setF({ pointsEnabled: r.pointsEnabled, rate: String(r.earnPointsPerDollar), min: ((r.pointsMinSpendCents ?? 0) / 100).toFixed(2), days: String(r.pointsValidDays ?? 0), welcomePoints: String(r.welcomePoints), welcomeVoucher: (r.welcomeVoucherCents / 100).toFixed(2), cardOn: c.enabled, target: String(c.target), cardMin: (c.minPaidCents / 100).toFixed(2), title: c.rewardTitle, reward: (c.rewardCents / 100).toFixed(2), items: c.productIds ?? [], cats: c.categories ?? [], cardDays: String(c.validDays ?? 0), forItems: c.rewardForItems === true });
    });
    void fetch("/api/catalog").then((r) => r.json()).then((c: { products?: Array<{ id: string; name: string; category: string }> }) => setMenu({ products: c.products ?? [] })).catch(() => undefined);
  }, []);
  if (!f) return null;
  const cents = (v: string) => Math.round(Number(v || 0) * 100);
  const whole = (v: string) => Math.round(Number(v || 0));
  const digits = (v: string) => v.replace(/\D/g, "");
  const money = (v: string) => v.replace(/[^\d.]/g, "");
  const categories = [...new Set(menu.products.map((p) => p.category))].sort();
  const nameOf = (id: string) => menu.products.find((p) => p.id === id)?.name ?? id;
  const byItem = f.items.length > 0 || f.cats.length > 0;
  const save = async () => {
    const x = await staffFetch("/api/settings/rewards", { method: "PUT", body: {
      pointsEnabled: f.pointsEnabled, earnPointsPerDollar: Number(f.rate || 0), pointsMinSpendCents: cents(f.min), pointsValidDays: whole(f.days), welcomePoints: whole(f.welcomePoints), welcomeVoucherCents: cents(f.welcomeVoucher),
      stampCard: { enabled: f.cardOn, target: whole(f.target), minPaidCents: cents(f.cardMin), rewardTitle: f.title, rewardCents: cents(f.reward), productIds: f.items, categories: f.cats, validDays: whole(f.cardDays), rewardForItems: f.forItems && byItem },
    } });
    if (!("res" in x)) return setMsg("Could not reach the server. Nothing was saved.");
    if (x.res.ok) return setMsg("Saved. The new rules apply from the next order.");
    const j = (await x.res.json().catch(() => null)) as { message?: string } | null;
    setMsg(x.res.status === 403 ? "Only the brand owner can change the rewards rules." : `Not saved: ${j?.message ?? "check the numbers"}.`);
  };
  return (
    <section className="e2e-card" style={{ marginTop: 16 }}>
      <h3>Rewards: points and stamp card</h3>
      {msg && <p className="flash" role="status">{msg}</p>}
      <label className="row" style={{ gap: 8, alignItems: "center" }}><input type="checkbox" aria-label="Points on" checked={f.pointsEnabled} onChange={(e) => setF({ ...f, pointsEnabled: e.target.checked })} /> Members earn points</label>
      <p className="muted">{f.pointsEnabled ? `Now: ${f.rate || 0} point(s) for every S$1.00 paid${cents(f.min) > 0 ? `, on orders of ${formatMoney(cents(f.min))} or more` : ""}. ${whole(f.days) > 0 ? `Points lapse ${whole(f.days)} days after the member last earned any; earning again keeps them all.` : "Points never expire."}` : "Points are off: nobody earns or spends them."}</p>
      <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
        <label className="field">Points for every S$1 paid<input aria-label="Points per dollar" inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: money(e.target.value) })} /></label>
        <label className="field">Smallest purchase that earns points (S$; 0 = any)<input aria-label="Minimum purchase for points" inputMode="decimal" value={f.min} onChange={(e) => setF({ ...f, min: money(e.target.value) })} /></label>
        <label className="field">Points last (days after the last earning; 0 = never expire)<input aria-label="Points valid days" inputMode="numeric" value={f.days} onChange={(e) => setF({ ...f, days: digits(e.target.value) })} /></label>
      </div>
      <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
        <label className="field">Welcome points for a new member<input aria-label="Welcome points" inputMode="numeric" value={f.welcomePoints} onChange={(e) => setF({ ...f, welcomePoints: digits(e.target.value) })} /></label>
        <label className="field">Welcome voucher for a new member (S$; 0 = none)<input aria-label="Welcome voucher" inputMode="decimal" value={f.welcomeVoucher} onChange={(e) => setF({ ...f, welcomeVoucher: money(e.target.value) })} /></label>
      </div>
      <label className="row" style={{ gap: 8, alignItems: "center", marginTop: 12 }}><input type="checkbox" aria-label="Stamp card on" checked={f.cardOn} onChange={(e) => setF({ ...f, cardOn: e.target.checked })} /> Stamp card</label>
      {f.cardOn && <>
        <p className="muted">{byItem ? `One stamp for each of these bought on a paid order: ${[...f.cats.map((c) => `everything in ${c}`), ...f.items.map(nameOf)].join(", ")}.` : "One stamp for each paid order."} {whole(f.target)} stamps fill the card and give a voucher of {formatMoney(cents(f.reward))}{f.forItems && byItem ? " good for those items only" : ""}. {whole(f.cardDays) > 0 ? `A card not stamped for ${whole(f.cardDays)} days starts again from nothing.` : "Stamps never expire."}</p>
        <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
          <label className="field">Stamps to fill the card<input aria-label="Stamps to fill the card" inputMode="numeric" value={f.target} onChange={(e) => setF({ ...f, target: digits(e.target.value) })} /></label>
          <label className="field">Smallest order that earns stamps (S$; 0 = any)<input aria-label="Minimum order for stamps" inputMode="decimal" value={f.cardMin} onChange={(e) => setF({ ...f, cardMin: money(e.target.value) })} /></label>
          <label className="field">Stamps last (days after the last stamp; 0 = never expire)<input aria-label="Stamp valid days" inputMode="numeric" value={f.cardDays} onChange={(e) => setF({ ...f, cardDays: digits(e.target.value) })} /></label>
        </div>
        <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
          <label className="field">Reward's name<input aria-label="Stamp reward name" value={f.title} maxLength={60} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
          <label className="field">Reward voucher (S$)<input aria-label="Stamp reward amount" inputMode="decimal" value={f.reward} onChange={(e) => setF({ ...f, reward: money(e.target.value) })} /></label>
        </div>
        <div className="row" style={{ flexWrap: "wrap", gap: 12, alignItems: "flex-end" }}>
          <label className="field">Only these categories earn stamps<select aria-label="Add a stamp category" value="" onChange={(e) => e.target.value && !f.cats.includes(e.target.value) && setF({ ...f, cats: [...f.cats, e.target.value] })}><option value="">Add a category…</option>{categories.filter((c) => !f.cats.includes(c)).map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
          <label className="field">Only these items earn stamps<select aria-label="Add a stamp item" value="" onChange={(e) => e.target.value && !f.items.includes(e.target.value) && setF({ ...f, items: [...f.items, e.target.value] })}><option value="">Add an item…</option>{menu.products.filter((p) => !f.items.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        </div>
        {byItem && <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
          {f.cats.map((c) => <button key={`c-${c}`} className="chip" aria-label={`Remove category ${c}`} onClick={() => setF({ ...f, cats: f.cats.filter((x) => x !== c) })}>{c} (category) ✕</button>)}
          {f.items.map((id) => <button key={id} className="chip" aria-label={`Remove item ${nameOf(id)}`} onClick={() => setF({ ...f, items: f.items.filter((x) => x !== id) })}>{nameOf(id)} ✕</button>)}
        </div>}
        {byItem && <label className="row" style={{ gap: 8, alignItems: "center" }}><input type="checkbox" aria-label="Reward for the card's items only" checked={f.forItems} onChange={(e) => setF({ ...f, forItems: e.target.checked })} /> The reward voucher is good for these items only</label>}
      </>}
      <div className="row" style={{ marginTop: 8 }}><button className="primary sm" onClick={() => void save()}>Save</button></div>
    </section>
  );
}

/** Kitchen stations: a name and the menu categories it makes. The kitchen display can then show one station's work. */
/**
 * Kitchen screen timers: after how many minutes a ticket turns amber, then red. For every screen, the expo's own pair (the pass can wait
 * longer than a cook), and any station that needs its own (a grill is slower than the drinks counter). Saved when a box is left.
 */
function KdsTimersEditor({ timers, stations, onSave, onStations }: { timers: KdsTimers; stations: KitchenStation[]; onSave: (t: KdsTimers) => void; onStations: (s: KitchenStation[]) => void }) {
  const [t, setT] = useState(timers);
  const [problem, setProblem] = useState("");
  useEffect(() => setT(timers), [timers]);
  const pair = (label: string, slow: number | undefined, late: number | undefined, set: (slow: number | undefined, late: number | undefined) => void, optional = false) => (
    <div className="row" style={{ alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      <span style={{ minWidth: 140 }}>{label}</span>
      amber after <input type="number" min={1} max={240} style={{ width: 70 }} aria-label={`${label}: amber after minutes`} placeholder={optional ? String(t.slowMin) : undefined} defaultValue={slow ?? ""} onBlur={(e) => set(e.target.value ? Number(e.target.value) : undefined, late)} />
      min, red after <input type="number" min={1} max={240} style={{ width: 70 }} aria-label={`${label}: red after minutes`} placeholder={optional ? String(t.lateMin) : undefined} defaultValue={late ?? ""} onBlur={(e) => set(slow, e.target.value ? Number(e.target.value) : undefined)} /> min
    </div>
  );
  const ok = (slow?: number, late?: number) => slow !== undefined && late !== undefined && Number.isInteger(slow) && Number.isInteger(late) && slow >= 1 && late <= 240 && slow < late;
  return (
    <section className="e2e-card" style={{ marginTop: 16 }}>
      <h3>Kitchen screen timers</h3>
      <p className="muted">How long a ticket waits before it turns amber, then red. The expo has its own, usually longer. A station left empty uses the first line.</p>
      {problem && <div className="flash warn">{problem}</div>}
      {pair("Every screen", t.slowMin, t.lateMin, (slow, late) => { if (!ok(slow, late)) return setProblem("Amber must come before red, both between 1 and 240 minutes."); setProblem(""); const n = { ...t, slowMin: slow!, lateMin: late! }; setT(n); onSave(n); })}
      {pair("Expo", t.expoSlowMin, t.expoLateMin, (slow, late) => { if (!ok(slow, late)) return setProblem("Amber must come before red, both between 1 and 240 minutes."); setProblem(""); const n = { ...t, expoSlowMin: slow!, expoLateMin: late! }; setT(n); onSave(n); })}
      {stations.map((st) => <div key={st.id}>{pair(st.name, st.slowMin, st.lateMin, (slow, late) => {
        if (slow === undefined && late === undefined) { setProblem(""); return onStations(stations.map((x) => (x.id === st.id ? { id: x.id, name: x.name, categories: x.categories } : x))); }
        if (!ok(slow, late)) return setProblem(`${st.name}: give both minutes, amber before red (or leave both empty).`);
        setProblem(""); onStations(stations.map((x) => (x.id === st.id ? { ...x, slowMin: slow, lateMin: late } : x)));
      }, true)}</div>)}
    </section>
  );
}

function StationsEditor({ stations, categories, onSave }: { stations: KitchenStation[]; categories: string[]; onSave: (s: KitchenStation[]) => void }) {
  const [name, setName] = useState("");
  const takenBy = (c: string, except: string) => stations.find((s) => s.id !== except && s.categories.includes(c))?.name;
  return (
    <section className="e2e-card" style={{ marginTop: 16 }}>
      <h3>Kitchen stations</h3>
      <p className="muted">Where each kind of item is made (hot kitchen, bar, pass). On the kitchen display, a station sees only its own items. With no stations, the display shows everything on one screen.</p>
      {stations.map((s) => (
        <div key={s.id} style={{ borderTop: "1px solid var(--line)", padding: "10px 0" }}>
          <div className="row"><strong style={{ flex: 1 }}>{s.name}</strong><button className="secondary sm" aria-label={`Remove station ${s.name}`} onClick={() => onSave(stations.filter((x) => x.id !== s.id))}>Remove</button></div>
          <div className="row" style={{ flexWrap: "wrap", gap: 10 }}>
            {categories.map((c) => { const other = takenBy(c, s.id); return (
              <label key={c} title={other ? `Made at ${other}` : undefined}><input type="checkbox" aria-label={`${s.name} makes ${c}`} checked={s.categories.includes(c)} disabled={!!other} onChange={(e) => onSave(stations.map((x) => (x.id === s.id ? { ...x, categories: e.target.checked ? [...x.categories, c] : x.categories.filter((y) => y !== c) } : x)))} /> {c}{other ? <span className="muted"> ({other})</span> : null}</label>
            ); })}
          </div>
        </div>
      ))}
      {stations.length < 8 && (
        <div className="row" style={{ marginTop: 8 }}>
          <input aria-label="New station name" placeholder="e.g. Bar" maxLength={30} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="secondary sm" disabled={!name.trim() || stations.some((s) => s.name.toLowerCase() === name.trim().toLowerCase())} onClick={() => { onSave([...stations, { id: `st-${Date.now().toString(36)}`, name: name.trim(), categories: [] }]); setName(""); }}>Add station</button>
        </div>
      )}
    </section>
  );
}

/**
 * Merchant settings, in the prototype's own markup (proto-reference/index.html, setSelling): the shop-wide switches for selling, in one group.
 * Each saves as it is changed. The prototype's six come first, in its order; ours follow (a shift before selling, courses, the overdue time).
 */
function MerchantSettings({ till, save }: { till: TillSettings; save: (patch: Partial<TillSettings>) => Promise<void> }) {
  const floor = useFloor();
  const shifts = useShiftSettings();
  const [lock, setLock] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  useEffect(() => { void loadShiftRequired(); void loadFloor(); }, []);
  const shift = async (patch: Partial<ShiftSettings>) => {
    const r = await staffFetch("/api/settings/shifts", { method: "PUT", body: patch });
    setMsg("res" in r && r.res.ok ? "Saved." : "Only a manager can change this.");
    await loadShiftRequired();
  };
  const table = async (patch: Partial<FloorSettings>) => setMsg((await saveFloor(patch)) ?? "Saved.");
  const note = (t: string) => <span className="muted" style={{ display: "block", fontSize: "0.75em" }}>{t}</span>;
  return (
    <>
      <h3>Merchant settings</h3>
      {msg && <div className="floormsg" role="status">{msg}</div>}
      <div className="settingsgroup">
        <label className="row"><span>Dashboard after sign-in{note("Show the dashboard home screen after sign-in. Turn off to go straight to the order screen.")}</span><input type="checkbox" aria-label="Dashboard after sign-in" checked={till.dashboard} onChange={(e) => void save({ dashboard: e.target.checked })} /></label>
        <label className="row"><span>Formal Day-End close{note("Run a Day-End close as well as each shift's own close. The button is under Shifts and drawers below.")}</span><input type="checkbox" aria-label="Formal Day-End close" checked={shifts.dayEnd} onChange={(e) => void shift({ dayEnd: e.target.checked })} /></label>
        <label className="field">Variance at close
          <select aria-label="Variance at close" value={shifts.variancePolicy} onChange={(e) => void shift({ variancePolicy: e.target.value as ShiftSettings["variancePolicy"] })}>
            <option value="proceed">Close proceeds · variance on Z</option>
            <option value="managerpin">Manager PIN for variance</option>
            <option value="blocked">Blocked until balanced</option>
          </select>
        </label>
        <label className="row"><span>Blind count{note("A cashier counts the drawer without being shown what it should hold. Managers still see it, and the shift report shows everything once the drawer is counted.")}</span><input type="checkbox" aria-label="Blind count" checked={shifts.blindCount} onChange={(e) => void shift({ blindCount: e.target.checked })} /></label>
        <label className="row"><span>Manager approves every shift close{note("A cashier closing a shift always needs a manager's code and PIN, even when the drawer balances. Off: a manager is asked only when the drawer does not balance.")}</span><input type="checkbox" aria-label="Manager approves every shift close" checked={shifts.closeNeedsManager} onChange={(e) => void shift({ closeNeedsManager: e.target.checked })} /></label>
        <label className="field">Parked orders at shift close
          <select aria-label="Parked orders at shift close" value={shifts.parkedCarry} onChange={(e) => void shift({ parkedCarry: e.target.value as ShiftSettings["parkedCarry"] })}>
            <option value="manager">A manager approves carrying them over</option>
            <option value="cashier">The cashier may carry them over</option>
          </select>
        </label>
        <label className="field">Promotion with a total limit, till offline
          <select aria-label="Promotion with a total limit, till offline" value={shifts.offlineLimitedPromos} onChange={(e) => void shift({ offlineLimitedPromos: e.target.value as ShiftSettings["offlineLimitedPromos"] })}>
            <option value="give">Still give it (the limit may be passed)</option>
            <option value="hold">Hold it until the till is online</option>
          </select>
        </label>
        <label className="field">Auto-lock after (minutes, 0 = never)<input type="number" min={0} max={240} aria-label="Auto-lock after minutes" value={lock ?? String(shifts.lockMinutes)} onChange={(e) => setLock(e.target.value)} onBlur={() => { if (lock === null) return; const n = Math.min(240, Math.max(0, parseInt(lock || "0", 10) || 0)); setLock(null); if (n !== shifts.lockMinutes) void shift({ lockMinutes: n }); }} /></label>
        <label className="field">Removing a ticket item by sliding
          <select aria-label="Removing a ticket item by sliding" value={till.lineRemove} onChange={(e) => void save({ lineRemove: e.target.value as "bin" | "swipe" })}>
            <option value="bin">Show a bin button · tap it to remove</option>
            <option value="swipe">Slide all the way · removes at once</option>
          </select>
        </label>
        <label className="row"><span>Allow split bill{note("Cashiers can split a bill into separate checks — evenly, manually, by item or by seat — on the payment screen.")}</span><input type="checkbox" aria-label="Allow split bill" checked={floor.splitBill} onChange={(e) => void table({ splitBill: e.target.checked })} /></label>
        <label className="row"><span>Shift before selling{note("A shift must be open before a payment can be taken.")}</span><input type="checkbox" aria-label="Shift before selling" checked={shifts.required} onChange={(e) => void shift({ required: e.target.checked })} /></label>
        <label className="row"><span>Serve in courses{note("Starter, Main, Dessert: Send fires the first, Fire Course sends the next.")}</span><input type="checkbox" aria-label="Serve in courses" checked={floor.courses} onChange={(e) => void table({ courses: e.target.checked })} /></label>
        <label className="field">Flag a table as overdue after (minutes)<input type="number" min={1} max={600} aria-label="Overdue after minutes" defaultValue={floor.overdueMinutes} key={floor.overdueMinutes} onBlur={(e) => { const n = Number(e.target.value); if (n && n !== floor.overdueMinutes) void table({ overdueMinutes: n }); }} /></label>
      </div>
    </>
  );
}

export function Settings({ catalog }: { catalog?: Catalog | null } = {}) {
  const [pretend, setPretend] = useState(() => scaleSource() === "pretend");
  const staff = useStaff();
  const platformAdmin = usePlatformAdmin(staff);
  const prefs = usePrefs();
  const till = useTillSettings();
  const updateReady = useUpdatePending();
  const [section, setSection] = useState<Section>("station");
  const [msg, setMsg] = useState("");
  const [checking, setChecking] = useState(false);
  const [letter, setLetter] = useState(getDeviceCode());
  const [role, setRole] = useState(deviceRole());
  /** Whether the action and payment lists being edited are the shop's or this till's own. */
  const [scope, setScope] = useState<"shop" | "till">("shop");
  const categories = useMemo(() => [...new Set((catalog?.products ?? []).map((p) => p.category))].sort(), [catalog]);
  useEffect(() => { void loadTillSettings(); }, [staff?.code]);
  if (!staff) return <div className="credit"><h2>Settings</h2><p className="muted">Sign in to change settings. <a href="/login">Sign in</a></p></div>;
  const manager = staff.role !== "cashier";
  // Each section opens for whoever the shop allows to do what it holds (the owner's choices under "What staff may do").
  const maySell = hasPerm(staff, "device.manage"), mayMenu = hasPerm(staff, "catalog.manage");
  const save = async (patch: Partial<TillSettings>) => { const e = await saveTill(patch); setMsg(e ?? "Saved."); };
  const sections: Array<[Section, string, boolean]> = [["station", "Station", true], ["selling", "Selling", maySell], ["menu", "Menu & prices", mayMenu], ["training", "Training", manager], ["about", "About", true]];

  const pick = <T extends string>(options: ReadonlyArray<readonly [T, string]>, current: T, onPick: (v: T) => void) => (
    <div className="choices" style={{ marginTop: "0.625em" }}>{options.map(([k, l]) => <button key={k} className={current === k ? "selected" : ""} aria-pressed={current === k} onClick={() => onPick(k)}>{l}</button>)}</div>
  );
  // The frame, the rail and the Station and About sections are the prototype's own markup (proto-reference/index.html: renderSettings, setStation, setAbout).
  return (
    <div className="proto protohead setscreen">
      <div className="setwrap">
      <nav className="setrail" aria-label="Settings sections">
        {sections.filter(([, , ok]) => ok).map(([k, l]) => <button key={k} className={section === k ? "selected" : ""} aria-current={section === k ? "page" : undefined} onClick={() => { setSection(k); setMsg(""); }}>{l}</button>)}
        <button className="setback" onClick={() => (window.history.length > 1 ? window.history.back() : go("/dashboard"))}>← Back</button>
      </nav>
      <main className="setmain">
        {isTraining() && <p className="trainnote">You are in TRAINING MODE — these settings apply to the practice data only.</p>}
        {msg && <div className="floormsg" role="status">{msg}</div>}
        {section === "station" && (
          <>
            <h3>Scale</h3>
            <p className="muted">For items sold by weight. Until the shop's scale is connected (through the hub), the weight is typed at the till. A pretend scale on this device makes up weights, for testing and demos only.</p>
            {pick([["off", "No scale (type the weight)"], ["pretend", "Pretend scale (testing)"]] as const, pretend ? "pretend" : "off", (v) => { setPretendScale(v === "pretend"); setPretend(v === "pretend"); })}
            <h3>Menu panel: Left / Right</h3>
            <p className="muted">Saved to your profile · {staff.name}</p>
            {pick([["left", "Left"], ["right", "Right"]] as const, prefs.menuSide, (v) => void setPref("menuSide", v))}
            <h3>Text size</h3>
            <p className="muted">Saved to your sign-in — each user keeps their own size. Standard is 20% bigger than the original size.</p>
            {pick([["compact", "Compact"], ["standard", "Standard"], ["large", "Large"], ["xl", "Extra large"]] as const, prefs.textSize, (v) => void setPref("textSize", v))}
            {READY_LOOKS.length > 1 && (
              <>
                <h3>Look</h3>
                <p className="muted">The interface style you work in. It changes your screens only.</p>
                {pick(READY_LOOKS.map((l) => [l.id, l.name] as const), lookOf(prefs.look), (v) => void setPref("look", v))}
              </>
            )}
            <h3>Menu layout</h3>
            <p className="muted">{prefs.layout ? "You are using your own layout." : till.layout ? "You are using the shop's layout." : "The menu is laid out automatically."} Arrange the tiles and pages, and put a shortcut in any empty cell. On the till you can also press and hold a tile.</p>
            <div className="settingsgroup">
              <button className="primary" onClick={() => go("/pos?edit=layout")}>Edit my menu layout</button>
              {prefs.layout && <button onClick={() => void setLayout(null).then((e) => setMsg(e ?? "Back to the shop's layout."))}>Reset my layout</button>}
            </div>
            <h3>This device</h3>
            <p className="muted">A kitchen display is this same app on a screen in the kitchen: it opens on the kitchen's orders after sign-in.</p>
            {pick([["till", "Till"], ["kitchen", "Kitchen display"]] as const, role, (r) => { setDeviceRole(r); setRole(r); setMsg(r === "kitchen" ? "This device is now a kitchen display." : "This device is now a till."); })}
            <PaymentSound onMsg={setMsg} />
            <Terminals onMsg={setMsg} />
            <h3>This till's letter</h3>
            <p className="muted">Each till has its own letter so queue numbers never clash when tills are offline.</p>
            {pick([["A", "A"], ["B", "B"], ["C", "C"], ["D", "D"]] as const, letter as "A" | "B" | "C" | "D", (c) => { setDeviceCode(c); setLetter(c); })}
            <div className="setours"><TelegramLink /><PhoneSignIn /></div>
          </>
        )}
        {section === "selling" && maySell && (
          <>
          <MerchantSettings till={till} save={save} />
          <div className="setours">
            <section className="e2e-card" style={{ marginTop: 16 }}>
              <h3>Lists for every till, or this till only</h3>
              <p className="muted">The two lists marked below (Order actions and Payment options) are the shop's. A till can keep its own: for example a bar till without Table Map, or a delivery counter with only GrabFood and Card.</p>
              <div className="row">
                <button className={scope === "shop" ? "primary sm" : "secondary sm"} aria-pressed={scope === "shop"} onClick={() => setScope("shop")}>Every till</button>
                <button className={scope === "till" ? "primary sm" : "secondary sm"} aria-pressed={scope === "till"} onClick={() => setScope("till")}>This till only</button>
                {till.thisTill && <button className="secondary sm" onClick={() => { void save({ thisTill: null }); setScope("shop"); }}>Use the shop's lists on this till</button>}
              </div>
              <p className="muted">{till.thisTill ? `This till has its own ${[till.thisTill.actions ? "order actions" : "", till.thisTill.tenders ? "payment options" : ""].filter(Boolean).join(" and ")}.` : "This till uses the shop's lists."}{scope === "till" ? " Changes below are for this till only." : " Changes below are for every till that has no list of its own."}</p>
            </section>
            <CustomActionsEditor actions={till.customActions ?? []} onSave={(a) => void save({ customActions: a })} />
            <Arrange title={scope === "till" ? "Order actions · this till" : "Order actions · every till"} help="Which buttons show on the till's action strip, and in what order. Pay is always there." pool={[...ACTION_POOL, ...(till.customActions ?? []).filter((a) => a.where !== "dashboard").map((a) => ({ id: a.id, label: a.label, note: "Your own button" }))]} pref={scope === "till" ? actionsPref(till) : till.actions} onChange={(p) => void save(scope === "till" ? { thisTill: { ...(till.thisTill ?? {}), actions: p } } : { actions: p })} />
            <CustomTendersEditor tenders={till.customTenders ?? []} onSave={(t) => void save({ customTenders: t })} />
            {staff.role === "owner" && <PermissionsCard />}
            {staff.role === "owner" && <StaffCard />}
            {staff.role === "owner" && <CreditRulesCard />}
            {staff.role === "owner" && <RewardsCard />}
            {staff.role === "owner" && <SigninCard />}
            {staff.role === "owner" && <ProvidersCard />}
            {staff.role === "owner" && <QlubCard />}
            <StationsEditor stations={till.stations ?? []} categories={categories} onSave={(s) => void save({ stations: s })} />
            <KdsTimersEditor timers={till.kds ?? DEFAULT_KDS} stations={till.stations ?? []} onSave={(kds) => void save({ kds })} onStations={(s) => void save({ stations: s })} />
            <Arrange title={scope === "till" ? "Payment options · this till" : "Payment options · every till"} help="Which ways to pay show on the payment panel, and in what order." pool={[...TENDER_POOL, ...(till.customTenders ?? []).map((t) => ({ id: t.id, label: t.name, note: "Your own payment type" }))]} pref={scope === "till" ? tendersPref(till) : till.tenders} onChange={(p) => void save(scope === "till" ? { thisTill: { ...(till.thisTill ?? {}), tenders: p } } : { tenders: p })} />
            <FloorPanel />
            <ShiftsPanel />
            <DiscountPolicyPanel />
            <PaynowPanel />
            {staff.role === "owner" && <CardTerminalsPanel />}
          </div>
          </>
        )}
        {section === "menu" && mayMenu && (
          <>
            <h3>Menu & prices</h3>
            <p className="muted">Items, prices, dining options and the printers that take the orders.</p>
            <div className="settingsgroup"><button onClick={() => go("/prices")}>Prices and menu</button><button onClick={() => go("/printers")}>Printers</button><button onClick={() => go("/devices")}>Devices</button>{platformAdmin && <button onClick={() => go("/merchants")}>Merchants (Rezein)</button>}</div>
            {till.layout && <><h3>Shop menu layout</h3><p className="muted">The shop has its own standard layout. People who have not made their own see it.</p><button onClick={async () => { if (await askConfirm({ title: "Reset the shop layout?", message: "Go back to the automatic layout for everyone who has no layout of their own?", ok: "Reset to automatic", cancel: "Keep layout" })) void save({ layout: null }); }}>Reset to automatic</button></>}
          </>
        )}
        {section === "training" && manager && <div className="setours"><TrainingPanel /></div>}
        {section === "about" && (
          <>
            <h3>App version</h3>
            <div className="settingsgroup">
              <div className="row"><span>Rezein</span><strong>{appVersion()}</strong></div>
              {isTraining() && <p className="muted">This till is in practice mode.</p>}
              <p className="muted">Updates are never automatic. When a new version is ready, the app shows a notice and you choose when to update.</p>
              <div className="actions">
                {updateReady && <strong>A new version is ready.</strong>}
                <button disabled={checking} onClick={async () => { setChecking(true); const ready = await checkForUpdate(); setChecking(false); setMsg(ready ? "A new version is ready. Use the notice at the top." : "You are on the latest version."); }}>{checking ? "Checking…" : "Check for updates"}</button>
              </div>
            </div>
          </>
        )}
      </main>
      </div>
    </div>
  );
}
