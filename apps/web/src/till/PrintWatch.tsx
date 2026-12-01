import { useEffect, useState } from "react";
import { staffFetch } from "../auth";
import { ProtoModal } from "../proto/ProtoDialog";
import { isTraining } from "../training";
import { decideLocal, useLocalPrintAlerts } from "../offlinePrint";

interface Destination { id: string; name: string; backup: boolean }
interface Alert { id: string; jobId: string; detail: string; docType: string; title: string | null; printerName: string; state: string; error: string; createdAt: number; snoozeUntil: number | null; destinations: Destination[] }

const EVERY_MS = 8000;
const IGNORE_MINUTES = 5;
const hm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * A ticket that did not print interrupts the cashier, who decides what happens next (TengSern, 1 Dec 2026). A ticket counts as printed
 * only when the printer itself confirms it (the handshake); without that, or when the printer cannot be reached, nothing is sent to
 * another printer by itself. The cashier chooses Retry, or Ignore for a few minutes; sending it to another printer or clearing it are
 * there too. Whatever is not settled stays in the alert inbox (the button at the bottom left) until it is cleared. The server logs
 * every decision (server: print.ts, decide).
 */
export function PrintWatch() {
  const [fromServer, setAlerts] = useState<Alert[]>([]);
  // Tickets this till could not print by itself while the server was out of reach (offlinePrint.ts): the same choices, decided here.
  const local = useLocalPrintAlerts();
  const alerts: Alert[] = [...local.map((a): Alert => ({ id: `local:${a.id}`, jobId: a.id, detail: a.detail, docType: "", title: null, printerName: a.printerName, state: a.state, error: "", createdAt: a.createdAt, snoozeUntil: a.snoozeUntil, destinations: [] })), ...fromServer];
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  /** The shop's hub (the device that takes tickets to the printers): shown in the inbox, so its state is never hidden. */
  const [hub, setHub] = useState<{ name: string; lastSeenAt: number; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [, tick] = useState(0);

  const load = async () => {
    if (isTraining()) return;
    const r = await staffFetch("/api/print/inbox");
    if (!("res" in r) || !r.res.ok) return;
    const j = (await r.res.json()) as { alerts: Alert[]; hub?: { name: string; lastSeenAt: number; ok: boolean } | null };
    setAlerts(j.alerts); setHub(j.hub ?? null);
  };
  useEffect(() => {
    void load();
    const t = window.setInterval(() => { void load(); tick((n) => n + 1); }, EVERY_MS);
    return () => window.clearInterval(t);
  }, []);

  const act = async (a: Alert, action: "retry" | "ignore" | "send" | "clear", body: object = {}) => {
    setBusy(true); setProblem("");
    if (a.id.startsWith("local:")) { if (action !== "send") await decideLocal(a.id.slice(6), action); setBusy(false); setMore(false); return; }
    const r = await staffFetch(`/api/print/inbox/${a.id}/${action}`, { body });
    setBusy(false);
    if (!("res" in r)) return setProblem(r.problem);
    if (!r.res.ok && r.res.status !== 404) return setProblem("That could not be done. Try again.");
    setMore(false);
    // Shown at once, before the server is asked again.
    if (action === "send" || action === "clear") setAlerts((l) => l.filter((x) => x.id !== a.id));
    else setAlerts((l) => l.map((x) => (x.id === a.id ? { ...x, snoozeUntil: Date.now() + (action === "retry" ? 60_000 : IGNORE_MINUTES * 60_000) } : x)));
    void load();
  };
  const unconfirmed = (a: Alert) => a.state === "unconfirmed";
  const others = (a: Alert) => (
    <>
      {a.destinations.length > 0 && (
        <>
          <h3>Print it on another printer</h3>
          <div className="choices">{a.destinations.map((d) => <button type="button" key={d.id} disabled={busy} onClick={() => void act(a, "send", { printerId: d.id })}>{d.name}{d.backup ? " (backup)" : ""}</button>)}</div>
        </>
      )}
      <div className="choices"><button type="button" disabled={busy} onClick={() => void act(a, "clear")}>{unconfirmed(a) ? "It printed: clear this" : "No need to print: clear this"}</button></div>
    </>
  );

  // The inbox: everything not settled, with the same choices.
  if (open) return (
    <ProtoModal title={`Alerts (${alerts.length})`} wide extra="printwatch" onClose={() => { setOpen(false); setProblem(""); }}>
      {hub && <p className={hub.ok ? "muted" : "error"} role="status">Hub "{hub.name}": {hub.ok ? "responding" : `not responding since ${hm(hub.lastSeenAt)}. Tickets cannot print until it is back: check it is switched on and connected`}.</p>}
      {alerts.length === 0 && <p className="muted">Nothing is waiting.</p>}
      {alerts.map((a) => (
        <div className="inboxrow" key={a.id}>
          <b>{a.detail}</b>
          <div className="muted">Since {hm(a.createdAt)} · {a.state === "leased" ? "printing now" : a.state === "queued" ? "waiting to print" : unconfirmed(a) ? "sent, but the printer did not confirm it. Look at the printer before printing again" : "not printed"}{a.snoozeUntil && a.snoozeUntil > Date.now() && a.state !== "leased" ? ` · not interrupting until ${hm(a.snoozeUntil)}` : ""}</div>
          <div className="choices">
            <button type="button" className="primary" disabled={busy || a.state === "leased"} onClick={() => void act(a, "retry")}>Retry</button>
            {a.destinations.map((d) => <button type="button" key={d.id} disabled={busy} onClick={() => void act(a, "send", { printerId: d.id })}>Send to {d.name}{d.backup ? " (backup)" : ""}</button>)}
            <button type="button" disabled={busy} onClick={() => void act(a, "clear")}>Clear</button>
          </div>
        </div>
      ))}
      {problem && <div className="error" role="alert">{problem}</div>}
      <div className="actions"><button className="primary" onClick={() => { setOpen(false); setProblem(""); }}>Close</button></div>
    </ProtoModal>
  );

  // The interrupt: the oldest ticket nobody has decided about (or whose ignore has run out).
  const now = Date.now();
  const a = alerts.find((x) => (x.snoozeUntil ?? 0) <= now && x.state !== "leased");
  const waiting = a?.state === "queued";
  const pill = alerts.length > 0 && <button type="button" className={`alertpill ${a ? "" : "quiet"}`} onClick={() => setOpen(true)}>⚠ {alerts.length} alert{alerts.length === 1 ? "" : "s"}</button>;
  if (!a) return pill || null;
  const ignore = () => void act(a, "ignore", { minutes: IGNORE_MINUTES });
  return (
    <>
      {pill}
      <ProtoModal title={waiting ? "Tickets are waiting" : unconfirmed(a) ? "Check the printer" : "Not printed"} extra="confirmdialog printwatch" onClose={ignore}>
        <p><b>{a.detail}</b></p>
 <p className="muted">{waiting
          ? `Check the hub${hub ? ` "${hub.name}"` : ""} is switched on and connected${hub && !hub.ok ? ` (last heard at ${hm(hub.lastSeenAt)})` : ""}, then press Retry. The ticket prints by itself as soon as the hub is back.`
          : unconfirmed(a)
          ? "The ticket was sent, but the printer did not confirm it. Look at the printer: if the ticket is there, clear this; if not, press Retry."
          : "Check the printer is on, has paper and its cover is closed, then press Retry. Nothing has been sent to another printer."}</p>
        {more && others(a)}
        {problem && <div className="error" role="alert">{problem}</div>}
        <div className="actions">
          {!more && <button disabled={busy} onClick={() => setMore(true)}>Other choices</button>}
          <button disabled={busy} onClick={ignore}>Ignore for {IGNORE_MINUTES} min</button>
          <button className="primary" autoFocus disabled={busy} onClick={() => void act(a, "retry")}>{busy ? "Working…" : "Retry"}</button>
        </div>
      </ProtoModal>
    </>
  );
}
