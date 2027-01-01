import { useEffect, useMemo, useState } from "react";
import { packEntries, COURSE_NAMES, kitchenLines, kitchenRounds, lineChoiceLines, visibleToKitchen, type BusinessConfig, type Catalog, type OrderLine, type OrderState } from "@pos/core";
import { currentStaff, staffFetch } from "../auth";
import { record } from "../db";
import { keepAwake, setKitchenScreen, useHealth } from "../health";
import { useOrders, useSyncStatus } from "../hooks";
import { DEFAULT_KDS, loadTillSettings, useTillSettings } from "../till/tillSettings";
import { askConfirm } from "../proto/confirm";

const ago = (ts: number, now: number) => {
  const m = Math.max(0, Math.floor((now - ts) / 60000));
  return m < 1 ? "just now" : `${m} min`;
};
const LS_STATION = "pos.kdsStation";
/** The expo (the pass): every station's progress on each order, and the one place an order is handed over. */
const EXPO = "expo";
/** Finished orders stay recallable this long. */
const RECALL_HOURS = 3;
/** Each station's colour: an item a cook has started shows it, at the expo too, so everyone sees who is making what. */
const COLOURS = ["#1e88e5", "#8e24aa", "#00897b", "#f4511e", "#6d4c41", "#3949ab", "#c0a000", "#d81b60"];
const hm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const LS_FILTER = "pos.kdsHide";
const LS_SOUND = "pos.kdsSound";
type Dining = "dine_in" | "takeaway" | "delivery";
const DINING_LABEL: Record<Dining, string> = { dine_in: "Dine in", takeaway: "Take away", delivery: "Delivery" };

/**
 * The ticket header's colour says how the order leaves the kitchen, so staff know at a glance whether to plate or bag it. Fixed colours,
 * like Revel's (not chosen per shop): dine in, take away, delivery, the delivery platforms by name, and anything else.
 */
export function diningColour(o: Pick<OrderState, "fulfilment" | "channelName">): { bg: string; fg: string } {
  const ch = (o.channelName ?? "").toLowerCase();
  if (/grab/.test(ch)) return { bg: "#00b14f", fg: "#ffffff" };
  if (/panda/.test(ch)) return { bg: "#d70f64", fg: "#ffffff" };
  if (/deliveroo/.test(ch)) return { bg: "#00ccbc", fg: "#00302c" };
  if (o.fulfilment === "dine_in") return { bg: "#e6cfa9", fg: "#3d2a12" };
  if (o.fulfilment === "takeaway") return { bg: "#b3e5fc", fg: "#0b3b52" };
  if (o.fulfilment === "delivery") return { bg: "#ffe082", fg: "#4a3800" };
  return { bg: "#b2ebf2", fg: "#00363a" };
}

/** A short chime for a new ticket. The browser allows sound only after the screen has been touched once. */
let audio: AudioContext | null = null;
const unlockSound = () => { try { audio ??= new AudioContext(); void audio.resume(); } catch { /* no sound on this device */ } };
function chime() {
  if (!audio || audio.state !== "running") return;
  const t = audio.currentTime;
  for (const [i, f] of [880, 1320].entries()) {
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = f; o.connect(g); g.connect(audio.destination);
    g.gain.setValueAtTime(0.0001, t + i * 0.18); g.gain.exponentialRampToValueAtTime(0.4, t + i * 0.18 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.3);
    o.start(t + i * 0.18); o.stop(t + i * 0.18 + 0.32);
  }
}
const readLs = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const writeLs = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* not kept */ } };

/**
 * The kitchen display (handout 4.5). It is the same app as the till, on a device set to open here. It shows only what the kitchen has been
 * given: a held line or a course not yet fired does not appear. A station (hot kitchen, bar...) sees the items of its own categories and
 * presses Done for them; when every item is done the order is ready, and the floor marks it served or collected. A course fired later
 * brings the table back.
 *
 * Per item (Revel's KDS, as adapted with TengSern 4 Dec 2026): a cook taps an item to start it (it takes the station's colour) and taps it
 * again when it is made. The Expo tab is the pass: every order with each station's progress, and Served / Collected once all of it is
 * made (or "hand over anyway", asked first). Anything finished by mistake can be recalled for a few hours. Not here, on purpose: items
 * travelling from one screen to the next (Revel's kitchen flows), bump bars, prep-time staggering.
 */
export function Kitchen({ config, catalog }: { config: BusinessConfig; catalog?: Catalog }) {
  const orders = useOrders();
  const till = useTillSettings();
  const stations = till.stations ?? [];
  const [now, setNow] = useState(Date.now());
  const [opened] = useState(Date.now());
  const [stationId, setStationId] = useState(() => localStorage.getItem(LS_STATION) ?? "");
  const [msg, setMsg] = useState("");
  // This screen's own choices, kept on the device: which dining types it hides, its sound, and the all-day count.
  const [hide, setHide] = useState<Dining[]>(() => { try { return JSON.parse(readLs(LS_FILTER) ?? "[]") as Dining[]; } catch { return []; } });
  const [sound, setSound] = useState(() => readLs(LS_SOUND) === "on");
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [allDay, setAllDay] = useState(false);
  const toggleHide = (d: Dining) => setHide((h) => { const n = h.includes(d) ? h.filter((x) => x !== d) : [...h, d]; writeLs(LS_FILTER, JSON.stringify(n)); return n; });
  const toggleSound = () => { const on = !sound; setSound(on); writeLs(LS_SOUND, on ? "on" : "off"); if (on) { unlockSound(); chime(); } };
  useEffect(() => { void loadTillSettings(); }, []);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(t);
  }, []);
  const expo = stationId === EXPO && stations.length > 0;
  const station = stations.find((s) => s.id === stationId) ?? null;
  const colourOf = (name?: string) => { const i = stations.findIndex((s) => s.name === name); return i >= 0 ? COLOURS[i % COLOURS.length]! : "#455a64"; };
  const pick = (id: string) => { setStationId(id); try { localStorage.setItem(LS_STATION, id); } catch { /* not kept */ } };
  const categoryOf = useMemo(() => new Map((catalog?.products ?? []).map((p) => [p.id, p.category])), [catalog]);
  /** Does this station make this line? With no station chosen, every line is shown. An item whose category no station has still shows everywhere, so it is never lost. */
  const claimed = useMemo(() => new Set(stations.flatMap((s) => s.categories)), [stations]);
  // A silent screen's orders the cashier sent here (see health.ts): this screen shows that station's items as well as its own.
  const { covering } = useHealth();
  const coverAll = covering.some((c) => !c.station || !stations.some((s) => s.id === c.station));
  const covered = useMemo(() => new Set(stations.filter((s) => covering.some((c) => c.station === s.id)).flatMap((s) => s.categories)), [stations, covering]);
  const mine = (l: OrderLine) => { if (!station || coverAll) return true; const c = categoryOf.get(l.productId) ?? ""; return station.categories.includes(c) || covered.has(c) || !claimed.has(c); };
  const who = () => { const s = currentStaff(); return s ? { byName: s.name } : {}; };

  const live = orders.filter((o) => visibleToKitchen(o, config) && !hide.includes(o.fulfilment as Dining)).map((o) => ({ o, k: kitchenLines(o) }));
  const timers = till.kds ?? DEFAULT_KDS;
  const [slowMin, lateMin] = expo ? [timers.expoSlowMin, timers.expoLateMin] : [station?.slowMin ?? timers.slowMin, station?.lateMin ?? timers.lateMin];
  const toneOf = (since: number) => { const m = Math.floor((now - since) / 60000); return m >= lateMin ? "late" : m >= slowMin ? "slow" : ""; };
  const making = live.filter((x) => x.k.toMake.some(mine)).sort((a, b) => (a.o.lastSentAt ?? a.o.openedAt) - (b.o.lastSentAt ?? b.o.openedAt));
  const waiting = live.filter((x) => x.k.ready.length > 0 && x.k.toMake.length === 0);
  // The expo sees every order the kitchen has that is not handed over yet: being made, or made and waiting to go out.
  // This screen's tickets: each order's first send, and anything added afterwards as its own ticket (A012-1, A012-2).
  const tickets = making.flatMap(({ o, k }) => kitchenRounds(o).map((r) => ({ o, k, r, todo: r.lines.filter((l) => !l.readyAt && mine(l)) })).filter((t) => t.todo.length > 0)).sort((a, b) => a.r.sentAt - b.r.sentAt);
  // A new ticket chimes (not the ones already here when the screen opened).
  const ticketKeys = tickets.map((t) => `${t.o.orderId}#${t.r.round}`).join(",");
  const [seenKeys, setSeenKeys] = useState<Set<string> | null>(null);
  useEffect(() => {
    const keys = new Set(ticketKeys ? ticketKeys.split(",") : []);
    if (seenKeys && sound && [...keys].some((k) => !seenKeys.has(k))) { chime(); if (!audio || audio.state !== "running") setSoundBlocked(true); }
    setSeenKeys(keys);
  }, [ticketKeys]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (sound && (!audio || audio.state !== "running")) setSoundBlocked(true); }, [sound]);
  // The all-day count: how many of each item this screen has to make across every open ticket (for batch cooking).
  const allDayRows = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of (expo ? live.flatMap((x) => x.k.toMake) : tickets.flatMap((t) => t.todo))) { const opts = lineChoiceLines(l).join(", "); const key = opts ? `${l.name} (${opts})` : l.name; m.set(key, (m.get(key) ?? 0) + l.qty); }
    return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [ticketKeys, expo, live.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const atPass = live.filter((x) => x.k.toMake.length > 0 || x.k.ready.length > 0).sort((a, b) => (a.o.lastSentAt ?? a.o.openedAt) - (b.o.lastSentAt ?? b.o.openedAt));
  // Finished recently (this screen's items), newest first: what can still be recalled.
  const cutoff = now - RECALL_HOURS * 3_600_000;
  const recent = orders
    .map((o) => ({ o, lines: o.voided || o.stage === "cancelled" ? [] : o.lines.filter((l) => l.qty > 0 && l.readyAt !== undefined && l.readyAt >= cutoff && (expo || mine(l))) }))
    .filter((x) => x.lines.length > 0)
    .sort((a, b) => Math.max(...b.lines.map((l) => l.readyAt!)) - Math.max(...a.lines.map((l) => l.readyAt!)))
    .slice(0, 12);

  // The server is told which orders this screen has, so there is a record of when each one arrived, and it keeps the tablet awake.
  const showing = making.map(({ o }) => `${o.orderId}|${o.lastSentAt ?? o.openedAt}`).join(",");
  useEffect(() => { setKitchenScreen({ station: stationId, seen: making.map(({ o }) => ({ orderId: o.orderId, sentAt: o.lastSentAt ?? o.openedAt })) }); }, [showing, stationId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const sleep = keepAwake(); return () => { sleep(); setKitchenScreen(null); }; }, []);
  // A kitchen that cannot see new orders must know it at a glance.
  const sync = useSyncStatus();
  const lastOk = sync.lastSyncAt ?? opened;
  const noServer = now - lastOk > 25_000 || !sync.online;
  // Through the shop's hub, orders keep arriving with no internet: then it is a notice, not an alarm.
  const viaHub = noServer && sync.local && now - (sync.lastLocalAt ?? 0) < 25_000;
  const cutOff = noServer && !viaHub;

  /** A station finishes its items. When that was the last of the order, the order is ready (the queue screen and the customer are told). */
  async function done(o: OrderState, lines: OrderLine[], all: OrderLine[]) {
    await record(o.orderId, { type: "LinesReady", lineIds: lines.map((l) => l.lineId), ...(station ? { station: station.name } : {}), ...who() });
    if (lines.length === all.length && (o.stage === "open" || o.stage === "preparing")) await record(o.orderId, { type: "StageSet", stage: "ready" });
  }
  /** Tap an item: waiting -> being made (this station's colour) -> made. The last item made makes the order ready. */
  async function tap(o: OrderState, l: OrderLine, all: OrderLine[]) {
    if (l.readyAt) return;
    if (!l.startedAt) {
      await record(o.orderId, { type: "LinesStarted", lineIds: [l.lineId], ...(station ? { station: station.name } : {}), ...who() });
      // The first item started starts the order (the queue screen shows it as being prepared).
      if (o.stage === "open") await record(o.orderId, { type: "StageSet", stage: "preparing" });
      return;
    }
    await done(o, [l], all);
  }
  /** Bring finished items back to the kitchen. */
  async function recall(o: OrderState, lines: OrderLine[]) {
    await record(o.orderId, { type: "LinesRecalled", lineIds: lines.map((l) => l.lineId), ...(station ? { station: station.name } : expo ? { station: "Expo" } : {}), ...who() });
  }
  /** The pass hands the order over. Not everything made yet: asked first, then the rest is marked made by the expo. */
  async function handOver(o: OrderState, k: { toMake: OrderLine[]; ready: OrderLine[] }) {
    if (k.toMake.length) {
      const left = stationsLeft(k.toMake).map(([n, c]) => `${n}: ${c}`).join(", ");
      if (!(await askConfirm({ title: "Not everything is made", message: `Still being made (${left}). Hand it over anyway? Those items will be marked made.`, ok: "Hand over anyway", cancel: "Wait" }))) return;
      await record(o.orderId, { type: "LinesReady", lineIds: k.toMake.map((l) => l.lineId), station: "Expo", ...who() });
      if (o.stage === "open" || o.stage === "preparing") await record(o.orderId, { type: "StageSet", stage: "ready" });
    }
    await served({ ...o, stage: "ready" }, [...k.ready, ...k.toMake]);
  }
  /** Which station makes a line (by its category); "Kitchen" when no station does. */
  const stationOf = (l: OrderLine) => stations.find((s) => s.categories.includes(categoryOf.get(l.productId) ?? ""))?.name ?? "Kitchen";
  const stationsLeft = (lines: OrderLine[]) => [...lines.reduce((m, l) => m.set(stationOf(l), (m.get(stationOf(l)) ?? 0) + 1), new Map<string, number>())];
  async function served(o: OrderState, lines: OrderLine[]) {
    await record(o.orderId, { type: "LinesServed", lineIds: lines.map((l) => l.lineId), ...who() });
    // A table that pays later stays open for its next course; an order already paid for is finished once it is handed over.
    if (o.stage === "ready" && (o.fulfilment !== "dine_in" || config.paymentTiming === "prepay")) await record(o.orderId, { type: "StageSet", stage: "completed" });
  }
  /** How an item shows: waiting, being made (by which station, in its colour), or made. */
  const lineState = (l: OrderLine): LineState => (l.readyAt ? { kind: "made", station: l.readyStation } : l.startedAt ? { kind: "making", station: l.startedStation, colour: colourOf(l.startedStation) } : { kind: "waiting" });
  async function reprint(o: OrderState) {
    setMsg("");
    const r = await staffFetch("/api/print/reprint", { body: { orderId: o.orderId, docType: "kitchen" } });
    setMsg(!("res" in r) ? r.problem : r.res.ok ? `Kitchen ticket for ${o.queueNumber ?? o.spot ?? "the order"} sent to the printer again.` : r.res.status === 401 || r.res.status === 403 ? "Sign in to print a ticket again." : "The ticket could not be printed again. Check the kitchen printer in Printers.");
  }

  return (
    <div className="kds">
      {stations.length > 0 && (
        <div className="kds-stations" role="tablist" aria-label="Station">
          <button role="tab" aria-selected={!station} className={!station ? "on" : ""} onClick={() => pick("")}>All stations</button>
          {stations.map((s, i) => <button key={s.id} role="tab" aria-selected={station?.id === s.id} className={station?.id === s.id ? "on" : ""} onClick={() => pick(s.id)}><span className="kds-dot" style={{ background: COLOURS[i % COLOURS.length] }} />{s.name}</button>)}
          <button role="tab" aria-selected={expo} className={expo ? "on" : ""} onClick={() => pick(EXPO)}>Expo</button>
        </div>
      )}
      <div className="kds-tools" onPointerDown={() => { if (sound) { unlockSound(); setSoundBlocked(false); } }}>
        <button className={sound ? "on" : ""} aria-pressed={sound} onClick={toggleSound}>{sound ? "🔔 Sound on" : "🔕 Sound off"}</button>
        {(Object.keys(DINING_LABEL) as Dining[]).map((d) => <button key={d} className={hide.includes(d) ? "" : "on"} aria-pressed={!hide.includes(d)} onClick={() => toggleHide(d)} style={hide.includes(d) ? undefined : { background: diningColour({ fulfilment: d }).bg, color: diningColour({ fulfilment: d }).fg, borderColor: "transparent" }}>{DINING_LABEL[d]}</button>)}
        <button className={allDay ? "on" : ""} aria-pressed={allDay} onClick={() => setAllDay(!allDay)}>All-day count</button>
      </div>
      {sound && soundBlocked && <p className="kds-covering" role="status" onPointerDown={() => { unlockSound(); setSoundBlocked(false); }}>Tap here once to allow the new-ticket sound on this screen.</p>}
      {hide.length > 0 && <p className="muted note">Hiding {hide.map((d) => DINING_LABEL[d]).join(" and ")} on this screen.</p>}
      {allDay && (
        <div className="kds-allday">
          <b>All-day count{expo ? "" : station ? ` · ${station.name}` : ""}</b>
          {allDayRows.length === 0 ? <span className="muted">Nothing to make.</span> : allDayRows.map(([name, n]) => <span key={name}><b>{n}×</b> {name}</span>)}
        </div>
      )}
      {cutOff && <p className="kds-cutoff" role="alert">Not connected to the server since {new Date(lastOk).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. New orders will not appear here. Check the Wi-Fi; this screen reconnects by itself.</p>}
      {viaHub && <p className="kds-covering" role="status">No internet. Orders are arriving through the shop's hub.</p>}
      {covering.length > 0 && <p className="kds-covering" role="status">Also showing the orders of {covering.map((c) => `"${c.deviceName}"`).join(" and ")}, sent here from the till.</p>}
      {config.paymentTiming === "prepay" && <p className="muted note">Fast serve: orders appear here once they are paid.</p>}
      {msg && <p className="flash" role="status">{msg}</p>}
      {expo ? (
        <>
          <h3>At the pass ({atPass.length})</h3>
          <div className="tickets">
            {atPass.length === 0 && <p className="muted">Nothing in the kitchen.</p>}
            {atPass.map(({ o, k }) => {
              const since = o.lastSentAt ?? o.openedAt;
              const all = [...k.toMake, ...k.ready];
              const roundOf = new Map(kitchenRounds(o).flatMap((r) => r.lines.map((l) => [l.lineId, r.round] as const)));
              const progress = [...new Set(all.map(stationOf))].map((n) => ({ n, made: all.filter((l) => stationOf(l) === n && l.readyAt).length, of: all.filter((l) => stationOf(l) === n).length }));
              return (
                <Ticket key={o.orderId} order={o} since={since} now={now} tone={!k.toMake.length ? "done" : toneOf(since)} lines={all} others={0} doneCount={0} state={(l) => lineState(l)} round={(l) => roundOf.get(l.lineId) ?? 0}>
                  <div className="kds-progress">{progress.map((p) => <span key={p.n} className={p.made === p.of ? "ok" : ""} style={{ borderColor: colourOf(p.n) }}>{p.n} {p.made}/{p.of}{p.made === p.of ? " ✓" : ""}</span>)}</div>
                  <button className={k.toMake.length ? "secondary" : "primary"} onClick={() => void handOver(o, k)}>{o.fulfilment === "dine_in" ? "Served" : "Collected"}</button>
                </Ticket>
              );
            })}
          </div>
        </>
      ) : (
        <>
          <h3>To make{station ? ` · ${station.name}` : ""} ({tickets.length})</h3>
          {tickets.length > 0 && <p className="muted note">Tap an item when you start it, and again when it is made.</p>}
          <div className="tickets">
            {tickets.length === 0 && <p className="muted">Nothing waiting.</p>}
            {tickets.map(({ o, k, r, todo }) => (
              <Ticket key={`${o.orderId}#${r.round}`} order={o} label={r.label} added={r.round > 0} since={r.sentAt} now={now} tone={toneOf(r.sentAt)} lines={todo} others={station ? k.toMake.length - k.toMake.filter(mine).length : 0} doneCount={k.ready.length + k.served.length} state={(l) => lineState(l)} onTap={(l) => void tap(o, l, k.toMake)}>
                <button className="primary" onClick={() => void done(o, todo, k.toMake)}>{station ? "Done" : "Ready"}</button>
                <button className="secondary sm" onClick={() => void reprint(o)}>Reprint</button>
              </Ticket>
            ))}
          </div>
          {!station && (
            <>
              <h3>Ready to go out ({waiting.length})</h3>
              <div className="tickets">
                {waiting.map(({ o, k }) => (
                  <Ticket key={o.orderId} order={o} since={Math.max(...k.ready.map((l) => l.readyAt ?? 0))} now={now} tone="done" lines={k.ready} others={0} doneCount={0}>
                    <button className="secondary" onClick={() => void served(o, k.ready)}>{o.fulfilment === "dine_in" ? "Served" : "Collected"}</button>
                  </Ticket>
                ))}
              </div>
            </>
          )}
        </>
      )}
      {recent.length > 0 && (
        <details className="kds-recent">
          <summary>Recently done ({recent.length}) · recall an order or an item finished by mistake</summary>
          {recent.map(({ o, lines }) => (
            <div key={o.orderId} className="kds-recent-row">
              <b>{o.queueNumber ?? o.spot ?? "—"}</b>
              <span className="muted">done {hm(Math.max(...lines.map((l) => l.readyAt!)))}</span>
              <span className="kds-recent-lines">{lines.map((l) => <button key={l.lineId} className="secondary sm" title="Recall this item" onClick={() => void recall(o, [l])}>↩ {l.qty}× {l.name}</button>)}</span>
              {lines.length > 1 && <button className="secondary sm" onClick={() => void recall(o, lines)}>Recall all</button>}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

type LineState = { kind: "waiting" } | { kind: "making"; station?: string; colour: string } | { kind: "made"; station?: string };

function Ticket({ order, label, added, since, now, tone, lines, others, doneCount, children, state, onTap, round }: { order: OrderState; /** The ticket's number: the order's, or A012-1 for what was added later. */ label?: string; added?: boolean; since: number; now: number; tone: string; lines: OrderLine[]; /** Items other stations still have to make. */ others: number; doneCount: number; children: React.ReactNode; state?: (l: OrderLine) => LineState; onTap?: (l: OrderLine) => void; /** Which send a line came in (the expo marks later ones). */ round?: (l: OrderLine) => number }) {
  const head = diningColour(order);
  return (
    <div className={`ticket ${tone} ${order.stage}`}>
      <div className="th" style={{ background: head.bg, color: head.fg }}>
        <b className="qn">{label ?? order.queueNumber ?? order.spot ?? "—"}</b>
        {added && <span className="kds-added">Added</span>}
        {order.urgent && <span className="kds-urgent">Urgent</span>}
        <span>{order.fulfilment === "dine_in" ? (order.spot ?? order.channelName) : (order.channelName ?? (order.fulfilment === "takeaway" ? "Take away" : "Delivery"))}</span>
        <span className="muted kds-timer">{ago(since, now)}</span>
      </div>
      {order.note && <p style={{ margin: "6px 0", fontWeight: 700, color: "#b00020" }}>NOTE: {order.note}</p>}
      <ul>
        {lines.map((l) => {
          const st = state?.(l) ?? { kind: "waiting" as const };
          return (
          <li key={l.lineId} className={`kds-line ${st.kind}${onTap ? " tappable" : ""}`} style={st.kind === "making" ? { borderLeftColor: st.colour, background: `${st.colour}1f` } : undefined}
            {...(onTap ? { role: "button", tabIndex: 0, onClick: () => onTap(l), onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onTap(l); } }, "aria-label": `${l.qty} ${l.name}: ${st.kind === "making" ? "being made, tap when made" : "tap to start"}` } : {})}>
            {st.kind === "made" ? <span className="kds-tick">✓</span> : null}<b>{l.qty}×</b> {l.name}
            {round && round(l) > 0 ? <span className="kds-added">+{round(l)}</span> : null}
            {st.kind === "making" ? <span className="kds-who" style={{ background: st.colour }}>{st.station ?? "making"}</span> : null}
            {st.kind === "made" && st.station ? <span className="kds-who made">{st.station}</span> : null}
            {l.course ? <span className={`kds-course c${l.course}`}>{COURSE_NAMES[l.course] ?? `Course ${l.course}`}</span> : null}
            {l.seat ? <span className="kds-seat">Seat {l.seat}</span> : null}
            {l.options?.length || l.build ? <small className="optline">{lineChoiceLines(l).join(" · ")}</small> : null}
            {/* Take-away packaging, under its own item (never one count for the order): the container by the merchant's name, and bring-your-own made hard to miss. */}
            {packEntries(l).map((e) => (e.own
              ? <strong key={e.text} style={{ display: "block", marginTop: 4, padding: "3px 8px", borderRadius: 6, background: "#b00020", color: "#fff", fontSize: "1.05em", textTransform: "uppercase", width: "fit-content" }}>{e.text}</strong>
              : <small key={e.text} className="optline" style={{ fontWeight: 700 }}>{e.text}</small>))}
          </li>
          );
        })}
      </ul>
      {(others > 0 || doneCount > 0) && <small className="muted">{[others > 0 ? `${others} more at other stations` : "", doneCount > 0 ? `${doneCount} already done` : ""].filter(Boolean).join(" · ")}</small>}
      <div className="kds-acts">{children}</div>
    </div>
  );
}
