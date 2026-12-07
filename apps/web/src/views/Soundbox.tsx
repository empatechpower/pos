import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { formatMoney } from "@pos/core";
import { announcePayment, chime, deviceInfo, hasNativeVoice, nativeKeepAwake, speak, unlockSound, useAnnouncer } from "../announcer";
import { adoptLinkedDevice, deviceHeader, getDeviceState } from "../device";
import { keepAwake } from "../health";
import { apiUrl } from "../base";
import { appVersion } from "../pwaUpdate";
import "../soundbox.css";

/**
 * The Rezein Soundbox (Virtual Soundbox handbook v1.0): a spare phone or tablet at the counter that shows a PayNow QR and says the
 * amount aloud when the money arrives. It starts a payment two ways: the merchant keys an amount on its keypad, or the till it is
 * paired with sends one, and then it shows the QR without being touched.
 *
 * The rules it keeps (handbook section 2): the QR is made by the server; a payment is paid only when the server says so, never from a
 * timer or a tap; and it never shows two live QRs. The order of what it shows is: a payment from the till, then its own keypad
 * payment, then the keypad. Nobody signs in on it: it is one of the shop's devices, paired by a code the till types in.
 */
interface Payment {
  paymentId: string; state: "LIVE" | "PAID" | "EXPIRED" | "CANCELLED" | "SUPERSEDED"; amountCents: number; reference: string; issuedAt: number; expiresAt: number;
  source: "POS" | "SELF"; orderLabel: string | null; payload?: string; payerName?: string | null; paidAt?: number; tookOver?: boolean;
}
interface Config { ttlSeconds: number; standaloneMaxCents: number; standaloneWhenPaired: boolean; language: "en" | "zh"; announceTwice: boolean; volume: number; newQrChime: boolean; holdSeconds: number }
interface ServerState { now: number; device: { id: string; name: string; merchantName: string; outletName: string }; pairing: { posName: string } | null; paynowReady: boolean; displayName: string | null; config: Config; payment: Payment | null; pinResetAt?: number }
type Link = "ok" | "retrying" | "offline";

const EVERY_MS = 1200;
const LS_ANNOUNCED = "soundbox.announced";
const LS_PIN = "soundbox.pin";
/** The manager's PIN reset this device last acted on (a time from the server). */
const LS_PIN_RESET = "soundbox.pinResetSeen";
const announced = (): string[] => { try { return JSON.parse(localStorage.getItem(LS_ANNOUNCED) ?? "[]") as string[]; } catch { return []; } };
const markAnnounced = (id: string) => { try { localStorage.setItem(LS_ANNOUNCED, JSON.stringify([...announced(), id].slice(-50))); } catch { /* said once this session anyway */ } };
const post = (path: string, body: object = {}) => fetch(path, { method: "POST", headers: { "content-type": "application/json", ...deviceHeader() }, body: JSON.stringify(body) });

/** The amount as typed on the keypad ("12.5", "0.50", "7"), in cents; null when it is not an amount yet. */
export function keyedCents(typed: string): number | null {
  if (!/^\d{0,7}(\.\d{0,2})?$/.test(typed) || typed === "" || typed === ".") return null;
  const [d = "0", c = ""] = typed.split(".");
  const cents = Number(d || "0") * 100 + Number((c + "00").slice(0, 2));
  return cents > 0 ? cents : null;
}
/** One key press on the keypad. No more than two decimal places, no second point, no leading zeros piling up. */
export function pressKey(typed: string, key: string): string {
  if (key === "C") return "";
  if (key === "⌫") return typed.slice(0, -1);
  if (key === ".") return typed.includes(".") ? typed : (typed || "0") + ".";
  const next = typed === "0" && key !== "00" ? key : typed + key;
  if (typed === "" && key === "00") return "0";
  return /^\d{0,7}(\.\d{0,2})?$/.test(next) ? next : typed;
}

export function Soundbox() {
  const sound = useAnnouncer();
  const [s, setS] = useState<ServerState | null>(null);
  const [link, setLink] = useState<Link>("retrying");
  const [blocked, setBlocked] = useState<"" | "unpaired" | "revoked">(getDeviceState().token ? "" : "unpaired");
  const [typed, setTyped] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [qr, setQr] = useState<{ id: string; img: string } | null>(null);
  /** What the screen shows after a payment ended: paid (S3), expired (S4) or cancelled (S5), until it goes back to the keypad. */
  const [ended, setEnded] = useState<{ kind: "paid" | "expired" | "cancelled"; p: Payment; silent?: boolean } | null>(null);
  const [panel, setPanel] = useState<"" | "pin" | "settings" | "pair">("");
  const [tick, setTick] = useState(0);
  const [idleSince, setIdleSince] = useState(Date.now());
  const shown = useRef<string | null>(null); // the payment this screen has had live
  const skew = useRef(0); // server clock minus this device's
  const fails = useRef(0);
  const endTimer = useRef<number | undefined>(undefined);

  const backToKeypad = () => { window.clearTimeout(endTimer.current); setEnded(null); shown.current = null; setQr(null); setTyped(""); setIdleSince(Date.now()); };

  // ---- what to show: the server's live stream tells this screen the moment it changes (handbook 9.4); asking by itself is the safety
  // net: about once a second while the stream is down, every ten seconds while it is up. Either way the server knows it is there. ----
  const streamLive = useRef(false);
  const lastState = useRef(0);
  const apply = (j: ServerState) => {
    skew.current = j.now - Date.now();
    fails.current = 0;
    lastState.current = Date.now();
    // A manager reset the settings PIN from the back office: forget it, so the next visit to Settings asks for a new one.
    if (j.pinResetAt) {
      try {
        if (j.pinResetAt > Number(localStorage.getItem(LS_PIN_RESET) ?? 0)) { localStorage.removeItem(LS_PIN); localStorage.setItem(LS_PIN_RESET, String(j.pinResetAt)); setPanel((p) => (p === "pin" || p === "settings" ? "" : p)); }
      } catch { /* storage is off: there is no saved PIN to forget */ }
    }
    setLink("ok"); setBlocked(""); setS(j);
  };
  const load = async () => {
    if (!getDeviceState().token) { setBlocked("unpaired"); return; }
    try {
      const r = await fetch("/api/terminal/state", { headers: deviceHeader(), cache: "no-store" });
      if (r.status === 401) { setBlocked("revoked"); setS(null); return; }
      if (!r.ok) throw new Error(String(r.status));
      apply((await r.json()) as ServerState);
    } catch {
      fails.current++;
      setLink(fails.current > 4 ? "offline" : "retrying");
    }
  };
  useEffect(() => {
    void load();
    const t = window.setInterval(() => {
      setTick((n) => n + 1);
      if (!streamLive.current || Date.now() - lastState.current > 10_000) void load();
    }, EVERY_MS);
    const sleep = keepAwake(); nativeKeepAwake(true);
    // The live stream: a one-time ticket, then the state as it changes. On any break it is opened again after 1, 2, 4... up to 30 seconds.
    let es: EventSource | null = null, stop = false, wait = 1000, retryAt: number | undefined;
    const retry = () => { if (stop) return; window.clearTimeout(retryAt); retryAt = window.setTimeout(() => void open(), wait); wait = Math.min(wait * 2, 30_000); };
    const open = async () => {
      if (stop) return;
      // Not paired yet: look again shortly (pairing hands this phone its token), without the growing wait.
      if (!getDeviceState().token) { window.clearTimeout(retryAt); retryAt = window.setTimeout(() => void open(), 2000); return; }
      try {
        const r = await fetch("/api/terminal/stream-ticket", { method: "POST", headers: deviceHeader() });
        if (!r.ok) throw new Error(String(r.status));
        const { ticket } = (await r.json()) as { ticket: string };
        if (stop) return;
        es = new EventSource(apiUrl(`/api/terminal/stream?ticket=${encodeURIComponent(ticket)}`));
        es.addEventListener("state", (e) => { streamLive.current = true; wait = 1000; try { apply(JSON.parse((e as MessageEvent).data) as ServerState); } catch { /* the next one comes in seconds */ } });
        es.addEventListener("revoked", () => { streamLive.current = false; es?.close(); setBlocked("revoked"); setS(null); });
        es.onerror = () => { streamLive.current = false; es?.close(); es = null; retry(); };
      } catch { retry(); }
    };
    void open();
    return () => { stop = true; window.clearTimeout(retryAt); es?.close(); window.clearInterval(t); sleep(); nativeKeepAwake(false); };
  }, []);

  // ---- reacting to what the server says: the QR, and the one moment a payment is announced ----
  const p = s?.payment ?? null;
  const serverNow = Date.now() + skew.current;
  useEffect(() => {
    if (!p) return;
    if (p.state === "LIVE") {
      if (shown.current !== p.paymentId) {
        // A new payment takes the screen at once, whatever was on it (a payment from the till wins over the keypad's own).
        window.clearTimeout(endTimer.current); setEnded(null); setPanel(""); setMsg("");
        shown.current = p.paymentId;
        setQr(null);
        if (p.payload) void QRCode.toDataURL(p.payload, { margin: 4, width: 520, errorCorrectionLevel: "M" }).then((img) => setQr({ id: p.paymentId, img }));
        if (s?.config.newQrChime) chime("new_qr", (s?.config.volume ?? 80) / 100);
        void post("/api/terminal/ack", { paymentId: p.paymentId, event: "shown" }).catch(() => undefined);
      }
      return;
    }
    // A payment that ended. Only one this screen was showing, or one paid in the last minute that was never announced (the page was
    // reloaded, or the connection came back after the money did).
    const mine = shown.current === p.paymentId || (p.state === "PAID" && serverNow - (p.paidAt ?? 0) < 60_000 && !announced().includes(p.paymentId));
    if (!mine || ended?.p.paymentId === p.paymentId) return;
    setQr(null);
    if (p.state === "PAID") {
      const first = !announced().includes(p.paymentId);
      let spoke = true;
      if (first) {
        // Said once, however the news arrived.
        markAnnounced(p.paymentId);
        spoke = announcePayment(p.amountCents, { volume: s?.config.volume, twice: s?.config.announceTwice, lang: s?.config.language });
        void post("/api/terminal/ack", { paymentId: p.paymentId, event: spoke ? "announced" : "announce_failed" }).catch(() => undefined);
      }
      setEnded({ kind: "paid", p, silent: !spoke });
      // No voice: the screen must make up for it, so it stays three times as long (handbook 8.3.7).
      endTimer.current = window.setTimeout(backToKeypad, (spoke ? (s?.config.holdSeconds ?? 5) : 15) * 1000);
    } else if (p.state === "CANCELLED") {
      setEnded({ kind: "cancelled", p });
      endTimer.current = window.setTimeout(backToKeypad, 2000);
    } else if (p.state === "EXPIRED") {
      setEnded({ kind: "expired", p });
    }
  }, [p?.paymentId, p?.state]); // eslint-disable-line react-hooks/exhaustive-deps

  const live = p?.state === "LIVE" && shown.current === p.paymentId && !ended ? p : null;
  const left = live ? Math.max(0, Math.ceil((live.expiresAt - serverNow) / 1000)) : 0;
  // At zero the QR comes off the screen at once, without waiting for the server to say so.
  const ranOut = !!live && left <= 0;
  void tick;

  // ---- what the merchant does ----
  const charge = async () => {
    const cents = keyedCents(typed);
    if (!cents || busy) return;
    unlockSound();
    setBusy(true); setMsg("");
    try {
      const r = await post("/api/terminal/charge", { amountCents: cents });
      const j = (await r.json().catch(() => ({}))) as { error?: string; maxCents?: number };
      if (!r.ok) setMsg(j.error === "over_keypad_limit" || j.error === "amount_not_allowed" ? `The most this keypad takes is ${formatMoney(j.maxCents ?? s?.config.standaloneMaxCents ?? 0)}.` : j.error === "paynow_not_set_up" ? "PayNow is not set up for this shop yet." : j.error === "pos_payment_showing" ? "A payment from the till is on screen." : j.error === "keypad_off_while_paired" ? "The keypad is switched off while this Soundbox is paired with a till." : "The QR could not be made. Try again.");
      else { setTyped(""); await load(); }
    } catch { setMsg("Offline. A QR cannot be made right now."); }
    setBusy(false);
  };
  const cancel = async (id: string) => { setBusy(true); await post(`/api/terminal/payments/${id}/cancel`).catch(() => undefined); await load(); setBusy(false); };
  const again = async (id: string) => {
    setBusy(true);
    const r = await post(`/api/terminal/payments/${id}/regenerate`).catch(() => null);
    if (!r?.ok) setMsg("A new QR could not be made."); else { setEnded(null); shown.current = null; }
    await load(); setBusy(false);
  };

  // ---- screens ----
  const dot = <span className={`sb-dot ${link}`} title={link === "ok" ? "Connected" : link === "retrying" ? "Reconnecting" : "Offline"} aria-label={link === "ok" ? "Connected" : link === "retrying" ? "Reconnecting" : "Offline"} />;
  const frame = (cls: string, body: React.ReactNode) => <div className={`soundbox ${cls}`} onPointerDown={() => { unlockSound(); setIdleSince(Date.now()); }}>{body}</div>;

  if (panel === "pair" || blocked === "unpaired") return frame("sb-plain", <Pairing known={!!getDeviceState().token} onDone={() => { setPanel(""); setBlocked(""); void load(); }} onBack={blocked === "unpaired" ? undefined : () => setPanel("settings")} />);
  if (blocked === "revoked") return frame("sb-plain", (
    <div className="sb-center">
      <h1>This Soundbox was disconnected</h1>
      <p>The shop removed this device. To use it again, pair it with a till.</p>
      <button className="sb-big" onClick={() => { try { localStorage.removeItem("pos.deviceToken"); } catch { /* ignore */ } location.reload(); }}>Pair with a till</button>
      <small className="sb-code">DEVICE_REVOKED</small>
    </div>
  ));
  if (!s) return frame("sb-plain", <div className="sb-center"><h1>Rezein Soundbox</h1><p>{link === "offline" ? "Offline. Check the internet connection." : "Starting…"}</p></div>);
  if (panel === "pin") return frame("sb-plain", <PinGate onOk={() => setPanel("settings")} onBack={() => setPanel("")} />);
  if (panel === "settings") return frame("sb-plain", <SettingsPanel s={s} onPair={() => setPanel("pair")} onBack={() => { setPanel(""); void load(); }} />);

  // The browser has not been touched yet, so it may not make sound. Said plainly, never hidden (handbook 4: PWA unlock rule).
  if (!sound.unlocked) return frame("sb-plain", (
    <div className="sb-center">
      <h1>Rezein Soundbox</h1>
      <p>This browser stays silent until it has been touched once.</p>
      {/* On the press itself: the touch that unlocks the sound also redraws this screen away, so a later "click" would never arrive. */}
      <button className="sb-big" onPointerDown={() => { unlockSound(); window.setTimeout(() => { chime("success", s.config.volume / 100); window.setTimeout(() => speak("Soundbox ready.", { volume: s.config.volume / 100 }), 500); }, 50); }}>Tap to enable sound</button>
    </div>
  ));

  if (ended?.kind === "paid") return frame("sb-paid", (
    <div className="sb-center" onClick={backToKeypad}>
      <div className="sb-tick" aria-hidden>✓</div>
      <div className="sb-amount">{formatMoney(ended.p.amountCents)}</div>
      <h1>Payment received</h1>
      {ended.p.orderLabel && <p>Order {ended.p.orderLabel}</p>}
      {ended.p.payerName && <small>{ended.p.payerName}</small>}
      {ended.silent && <small>The voice could not be used on this device.</small>}
    </div>
  ));
  if (ended?.kind === "cancelled") return frame("sb-plain", <div className="sb-center"><h1>Payment cancelled</h1></div>);
  if (ended?.kind === "expired" || ranOut) {
    const e = ended?.p ?? live!;
    return frame("sb-plain", (
      <div className="sb-center">
        <h1>QR expired</h1>
        <p>No payment was taken on this QR.</p>
        <div className="sb-amount small">{formatMoney(e.amountCents)}</div>
        {msg && <p className="sb-msg" role="alert">{msg}</p>}
        <div className="sb-row">
          <button className="sb-big ghost" disabled={busy} onClick={() => { if (ranOut && !ended) void cancel(e.paymentId).then(backToKeypad); else backToKeypad(); }}>Cancel</button>
          <button className="sb-big" disabled={busy || link !== "ok"} onClick={() => void again(e.paymentId)}>New QR</button>
        </div>
      </div>
    ));
  }

  if (live) return frame("sb-qr", (
    <>
      {link !== "ok" && <div className="sb-banner amber" role="status">Connection lost. Confirmation may be delayed.</div>}
      {live.tookOver && <div className="sb-banner" role="status">Payment from the till. The previous QR was cancelled.</div>}
      <div className="sb-qrside">
        {qr?.id === live.paymentId ? <img className="sb-qrimg" src={qr.img} alt="PayNow QR" /> : <div className="sb-qrimg wait" />}
      </div>
      <div className="sb-info">
        <div className="sb-name">{s.displayName ?? s.device.merchantName}</div>
        <div className="sb-amount">{formatMoney(live.amountCents)}</div>
        {live.orderLabel && <div className="sb-order">Order {live.orderLabel}</div>}
        <p className="sb-how">Scan with any banking app · PayNow</p>
        <div className="sb-count" role="timer" aria-label={`${left} seconds left`}>
          <div className="sb-bar"><span style={{ width: `${Math.max(0, Math.min(100, ((live.expiresAt - serverNow) / (live.expiresAt - live.issuedAt)) * 100))}%` }} /></div>
          <b>{left}</b> seconds left
        </div>
        <button className="sb-big ghost" disabled={busy} onClick={() => void cancel(live.paymentId)}>Cancel</button>
        <small className="sb-ref">{live.reference}</small>
      </div>
    </>
  ));

  if (!s.paynowReady) return frame("sb-plain", (
    <div className="sb-center">
      <h1>PayNow is not set up</h1>
      <p>The shop's PayNow details have not been entered yet. An owner sets them in the POS under Devices, PayNow.</p>
      <small className="sb-code">PAYNOW_NOT_CONFIGURED</small>
    </div>
  ));

  const keypadOff = !s.config.standaloneWhenPaired && !!s.pairing;
  // After five minutes with nothing happening the keypad dims to the shop's name and the time; a touch, or a payment from the till, wakes it.
  if (Date.now() - idleSince > 5 * 60_000 && !typed) return frame("sb-saver", (
    <div className="sb-center">
      <h1>{s.device.merchantName}</h1>
      <p>Rezein Soundbox</p>
      <div className="sb-clock">{new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</div>
    </div>
  ));
  const cents = keyedCents(typed);
  return frame("sb-keys", (
    <>
      <header className="sb-top">
        <div><b>{s.device.merchantName}</b><span>{s.device.outletName}</span></div>
        <div className="sb-status">{dot}<span>{s.pairing ? `Paired to ${s.pairing.posName}` : "Not paired"}</span><button className="sb-gear" aria-label="Settings" onClick={() => setPanel("pin")}>⚙</button></div>
      </header>
      <div className="sb-display" aria-live="polite">{typed ? `S$${typed}` : <span className="muted">S$0.00</span>}</div>
      {link === "offline" ? <p className="sb-msg" role="alert">Offline. A QR cannot be made right now.</p> : msg ? <p className="sb-msg" role="alert">{msg}</p> : s.pairing ? <p className="sb-hint">Waiting for the till…</p> : <p className="sb-hint">&nbsp;</p>}
      {keypadOff ? <p className="sb-hint">The keypad is switched off while this Soundbox is paired with a till.</p> : (
        <div className="sb-pad">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0", "."].map((k) => <button key={k} onClick={() => { setMsg(""); setTyped((t) => pressKey(t, k)); }}>{k}</button>)}
          <button className="alt" onClick={() => setTyped((t) => pressKey(t, "C"))}>Clear</button>
          <button className="alt" aria-label="Backspace" onClick={() => setTyped((t) => pressKey(t, "⌫"))}>⌫</button>
          <button className="go" disabled={!cents || busy || link === "offline"} onClick={() => void charge()}>{busy ? "…" : "Show QR"}</button>
        </div>
      )}
    </>
  ));
}

/** The pairing code as a QR (handbook 5.1 step 1). It holds the six digits and nothing else, so a till's camera or a hand scanner both read it. */
function PairQr({ code }: { code: string }) {
  const [img, setImg] = useState("");
  useEffect(() => { void QRCode.toDataURL(code, { margin: 3, width: 260, errorCorrectionLevel: "M" }).then(setImg).catch(() => setImg("")); }, [code]);
  return img ? <img src={img} alt="Pairing QR" width={220} height={220} style={{ background: "#fff", borderRadius: 12, margin: "8px auto", display: "block" }} /> : null;
}

/** Pair with a till: this screen shows a six-digit code for ten minutes; a cashier scans or types it on the till. Nobody signs in here. */
function Pairing({ known, onDone, onBack }: { known: boolean; onDone: () => void; onBack?: () => void }) {
  const [sess, setSess] = useState<{ id: string; secret: string; code: string; expiresAt: number } | null>(null);
  const [state, setState] = useState<"asking" | "waiting" | "expired" | "failed">("asking");
  const [, tick] = useState(0);
  const begin = async () => {
    setState("asking");
    try {
      const r = await fetch("/api/terminal/pairing-session", { method: "POST", headers: { "content-type": "application/json", ...(known ? deviceHeader() : {}) }, body: "{}" });
      if (!r.ok) return setState("failed");
      setSess((await r.json()) as { id: string; secret: string; code: string; expiresAt: number }); setState("waiting");
    } catch { setState("failed"); }
  };
  useEffect(() => { void begin(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!sess || state !== "waiting") return;
    const t = window.setInterval(async () => {
      tick((n) => n + 1);
      try {
        const r = await fetch(`/api/terminal/pairing-session/${sess.id}?secret=${encodeURIComponent(sess.secret)}`, { cache: "no-store" });
        if (!r.ok) return;
        const j = (await r.json()) as { state: string; deviceId?: string; deviceToken?: string };
        if (j.state === "EXPIRED") setState("expired");
        if (j.state === "PAIRED") {
          // A phone that was not one of the shop's devices is given its own token here, once.
          if (j.deviceToken && j.deviceId) await adoptLinkedDevice(j.deviceToken, j.deviceId);
          window.clearInterval(t);
          chime("success"); window.setTimeout(() => speak("Soundbox ready."), 500);
          onDone();
        }
      } catch { /* keep asking */ }
    }, 2000);
    return () => window.clearInterval(t);
  }, [sess?.id, state]); // eslint-disable-line react-hooks/exhaustive-deps
  const mins = sess ? Math.max(0, Math.ceil((sess.expiresAt - Date.now()) / 60000)) : 0;
  return (
    <div className="sb-center">
      <h1>Pair with a till</h1>
      {state === "waiting" && sess && (
        <>
          <p>On the till, open Settings, Devices, Add Soundbox. Scan this with the till's camera, or type the code.</p>
          <PairQr code={sess.code} />
          <div className="sb-paircode" aria-label={`Pairing code ${sess.code.split("").join(" ")}`}>{sess.code.slice(0, 3)} {sess.code.slice(3)}</div>
          <p className="sb-hint">Good for {mins} more minute{mins === 1 ? "" : "s"}, and for one use.</p>
        </>
      )}
      {state === "asking" && <p>Getting a code…</p>}
      {state === "expired" && <><p>That code ran out.</p><button className="sb-big" onClick={() => void begin()}>Get a new code</button></>}
      {state === "failed" && <><p>A code could not be fetched. Check the internet connection.</p><button className="sb-big" onClick={() => void begin()}>Try again</button></>}
      {onBack && <button className="sb-big ghost" onClick={onBack}>Back</button>}
    </div>
  );
}

/** Settings are behind a four-digit PIN chosen on first use. Taking money on the keypad is never behind a PIN. */
function PinGate({ onOk, onBack }: { onOk: () => void; onBack: () => void }) {
  const saved = (() => { try { return localStorage.getItem(LS_PIN); } catch { return null; } })();
  const [pin, setPin] = useState("");
  const [wrong, setWrong] = useState(false);
  const press = (k: string) => {
    const next = k === "⌫" ? pin.slice(0, -1) : (pin + k).slice(0, 4);
    setPin(next); setWrong(false);
    if (next.length < 4) return;
    if (!saved) { try { localStorage.setItem(LS_PIN, next); } catch { /* asked again next time */ } onOk(); }
    else if (saved === next) onOk();
    else { setWrong(true); setPin(""); }
  };
  return (
    <div className="sb-center">
      <h1>{saved ? "Settings PIN" : "Choose a settings PIN"}</h1>
      <p>{saved ? "Enter the four digits." : "Four digits. It protects pairing and settings on this device only."}</p>
      <div className="sb-pindots" aria-label={`${pin.length} of 4 digits entered`}>{[0, 1, 2, 3].map((i) => <span key={i} className={i < pin.length ? "on" : ""} />)}</div>
      {wrong && <p className="sb-msg" role="alert">That is not the PIN.</p>}
      <div className="sb-pad pin">{["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((k) => <button key={k} onClick={() => press(k)}>{k}</button>)}<button className="alt" onClick={onBack}>Back</button><button onClick={() => press("0")}>0</button><button className="alt" aria-label="Backspace" onClick={() => press("⌫")}>⌫</button></div>
    </div>
  );
}

function SettingsPanel({ s, onPair, onBack }: { s: ServerState; onPair: () => void; onBack: () => void }) {
  const [msg, setMsg] = useState("");
  const test = () => { unlockSound(); const ok = announcePayment(1250, { volume: s.config.volume, twice: s.config.announceTwice, lang: s.config.language }); setMsg(ok ? (s.config.language === "zh" ? "You should hear: PayNow 收款，十二元五角。 (In English if this device has no Chinese voice.)" : "You should hear: PayNow received. Twelve dollars and fifty cents.") : "This device has no voice. Payments will show on screen with three chimes."); };
  const unpair = async () => { const r = await post("/api/terminal/unpair").catch(() => null); setMsg(r?.ok ? "Unpaired. The keypad still works." : "Could not unpair."); };
  return (
    <div className="sb-center sb-settings">
      <h1>Soundbox settings</h1>
      <p><b>{s.device.name}</b> · {s.device.merchantName}, {s.device.outletName}</p>
      <p>{s.pairing ? `Paired to ${s.pairing.posName}.` : "Not paired with a till. The keypad works on its own."}</p>
      <div className="sb-row">
        <button className="sb-big" onClick={test}>Test the sound</button>
        <button className="sb-big ghost" onClick={onPair}>{s.pairing ? "Pair with another till" : "Pair with a till"}</button>
        {s.pairing && <button className="sb-big ghost" onClick={() => void unpair()}>Unpair</button>}
      </div>
      {msg && <p className="sb-hint" role="status">{msg}</p>}
      <p className="sb-hint">Volume {s.config.volume}% · QR time limit {s.config.ttlSeconds} seconds · {s.config.announceTwice ? "Says the amount twice" : "Says the amount once"} · {hasNativeVoice() ? "Rezein app voice" : "Browser voice"}. These are set for the whole shop in the POS.</p>
      <small className="sb-code">{appVersion()} · {deviceInfo().slice(0, 90)}</small>
      <button className="sb-big ghost" onClick={onBack}>Done</button>
    </div>
  );
}
