import { useEffect, useRef, useState } from "react";
import { staffFetch } from "../auth";
import { ProtoModal } from "../proto/ProtoDialog";
import { isTraining } from "../training";

interface Destination { kind: "printer" | "screen"; id: string; name: string }
interface Incident { id: string; deviceId: string; deviceName: string; station: string | null; silentSince: number; waiting: number; unshown: number; retries: number; destinations: Destination[] }
interface Divert { deviceId: string; deviceName: string; targetKind: string; targetName: string; until: number | null; by: string; screenBack: boolean }

const EVERY_MS = 10_000;
/** "Later" asks again after this long: the incident stays open (and logged) until the screen is back or its orders are sent elsewhere. */
const SNOOZE_MS = 120_000;
const hm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const orders = (n: number) => `${n} order${n === 1 ? "" : "s"}`;

/**
 * A kitchen screen has stopped responding while orders are waiting for it: the cashier is asked what to do (TengSern, 1 Dec 2026).
 * Nothing is sent elsewhere by itself, because losing a kitchen screen changes how the kitchen works. Retry comes first. Only after a
 * retry may the cashier choose where its orders go, a printer or another kitchen screen, for today only or permanently. The server
 * logs every step and alerts managers (server: kds.ts).
 */
export function KdsWatch() {
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [diverts, setDiverts] = useState<Divert[]>([]);
  const snoozed = useRef(new Map<string, number>());
  const keptBack = useRef(new Set<string>());
  const [, redraw] = useState(0);
  const [busy, setBusy] = useState(false);
  /** What the last button press came to, shown until the cashier presses OK. */
  const [result, setResult] = useState<{ title: string; text: string } | null>(null);
  const [tried, setTried] = useState<Record<string, boolean>>({});
  const [target, setTarget] = useState("");
  const [permanent, setPermanent] = useState(false);
  const [problem, setProblem] = useState("");

  const load = async () => {
    if (isTraining()) return;
    const r = await staffFetch("/api/kds/watch");
    if (!("res" in r) || !r.res.ok) return;
    const j = (await r.res.json()) as { incidents: Incident[]; diverts: Divert[] };
    setIncidents(j.incidents); setDiverts(j.diverts);
  };
  useEffect(() => {
    void load();
    const t = window.setInterval(() => { void load(); redraw((n) => n + 1); }, EVERY_MS);
    return () => window.clearInterval(t);
  }, []);

  if (result) return (
    <ProtoModal title={result.title} extra="confirmdialog kdswatch" onClose={() => setResult(null)}>
      <p>{result.text}</p>
      <div className="actions"><button className="primary" autoFocus onClick={() => setResult(null)}>OK</button></div>
    </ProtoModal>
  );

  const inc = incidents.find((i) => (snoozed.current.get(i.id) ?? 0) < Date.now());
  if (inc) {
    const later = () => { snoozed.current.set(inc.id, Date.now() + SNOOZE_MS); setProblem(""); redraw((n) => n + 1); };
    const name = `"${inc.deviceName}"${inc.station ? ` (${inc.station})` : ""}`;
    const retried = inc.retries > 0 || !!tried[inc.id];
    const retry = async () => {
      setBusy(true); setProblem("");
      const r = await staffFetch(`/api/kds/incidents/${inc.id}/retry`, { body: {} });
      setBusy(false);
      if (!("res" in r)) return setProblem(r.problem);
      if (r.res.status === 404) { void load(); return; }
      if (!r.res.ok) return setProblem("The retry could not be done. Try again.");
      const back = ((await r.res.json()) as { back: boolean }).back;
      setTried((t) => ({ ...t, [inc.id]: true }));
      if (back) { setIncidents((l) => l.filter((x) => x.id !== inc.id)); setResult({ title: "The kitchen screen is back", text: `${name} is responding again. Its orders are showing on it.` }); }
      void load();
    };
    const send = async () => {
      const d = inc.destinations.find((x) => `${x.kind}:${x.id}` === target);
      if (!d) return;
      setBusy(true); setProblem("");
      const r = await staffFetch(`/api/kds/incidents/${inc.id}/divert`, { body: { kind: d.kind, id: d.id, permanent } });
      setBusy(false);
      if (!("res" in r)) return setProblem(r.problem);
      if (!r.res.ok) { void load(); return setProblem(r.res.status === 409 ? "Press Retry first, then choose where to send the orders." : "That could not be done. Try again."); }
      const j = (await r.res.json()) as { printed: number };
      setIncidents((l) => l.filter((x) => x.id !== inc.id)); setTarget(""); setPermanent(false);
      setResult({
        title: "Orders sent elsewhere",
        text: `The orders of ${name} now go to ${d.kind === "printer" ? "printer" : "kitchen screen"} "${d.name}", ${permanent ? "until someone stops it (Devices)" : "for today only"}.${d.kind === "printer" ? ` ${j.printed} ticket${j.printed === 1 ? "" : "s"} printed now for the orders already waiting.` : ""} Tell the kitchen. This has been logged and the managers have been told.`,
      });
      void load();
    };
    return (
      <ProtoModal title="Kitchen screen not responding" extra="confirmdialog kdswatch" onClose={later}>
        <p>Kitchen screen {name} has not responded since {hm(inc.silentSince)}. {orders(inc.waiting)} {inc.waiting === 1 ? "is" : "are"} waiting for it{inc.unshown > 0 ? `, ${inc.unshown} of which never reached it` : ""}.</p>
        {!retried && <p className="muted">Check that the tablet is switched on, awake and connected to the Wi-Fi, then press Retry. Nothing has been sent anywhere else.</p>}
        {retried && (
          <>
            <p><b>Still no response.</b> You can keep trying, or send its orders somewhere else. The kitchen then works from there, so tell them first.</p>
            {inc.destinations.length === 0
              ? <p className="muted">There is no printer and no other kitchen screen to send to. Tell the kitchen each order by hand until the screen is back.</p>
              : (
                <>
                  <h3>Send its orders to</h3>
                  <div className="choices">{inc.destinations.map((d) => { const k = `${d.kind}:${d.id}`; return <button type="button" key={k} className={target === k ? "selected" : ""} aria-pressed={target === k} onClick={() => setTarget(k)}>{d.kind === "printer" ? "Printer" : "Screen"} · {d.name}</button>; })}</div>
                  <h3>For how long</h3>
                  <div className="choices">
                    <label><input type="checkbox" checked={!permanent} onChange={() => setPermanent(false)} /> Today only</label>
                    <label><input type="checkbox" checked={permanent} onChange={() => setPermanent(true)} /> Permanent (until someone stops it)</label>
                  </div>
                </>
              )}
          </>
        )}
        {problem && <div className="error" role="alert">{problem}</div>}
        <div className="actions">
          <button disabled={busy} onClick={later}>{retried ? "Keep waiting" : "Later"}</button>
          <button className={retried ? "" : "primary"} disabled={busy} autoFocus={!retried} onClick={() => void retry()}>{busy ? "Checking…" : retried ? "Retry again" : "Retry"}</button>
          {retried && inc.destinations.length > 0 && <button className="primary" disabled={busy || !target} onClick={() => void send()}>Send there</button>}
        </div>
      </ProtoModal>
    );
  }

  // The screen is back while its orders still go elsewhere: the cashier decides whether to stop.
  const back = diverts.find((d) => d.screenBack && !keptBack.current.has(d.deviceId));
  if (back) {
    const keep = () => { keptBack.current.add(back.deviceId); redraw((n) => n + 1); };
    const stop = async () => {
      setBusy(true);
      const r = await staffFetch(`/api/kds/diverts/${back.deviceId}/stop`, { body: {} });
      setBusy(false);
      keptBack.current.add(back.deviceId);
      setResult("res" in r && r.res.ok
        ? { title: "Back to the kitchen screen", text: `Orders go to kitchen screen "${back.deviceName}" again, and no longer to "${back.targetName}". Tell the kitchen.` }
        : { title: "Not changed", text: "That could not be done. You can stop it from the Devices screen." });
      void load();
    };
    return (
      <ProtoModal title="The kitchen screen is back" extra="confirmdialog kdswatch" onClose={keep}>
        <p>Kitchen screen "{back.deviceName}" is responding again. Its orders are still going to "{back.targetName}" ({back.until ? "today only" : "permanent"}, set by {back.by}).</p>
        <div className="actions"><button disabled={busy} onClick={keep}>Keep sending there</button><button className="primary" disabled={busy} onClick={() => void stop()}>Stop sending there</button></div>
      </ProtoModal>
    );
  }
  return null;
}
