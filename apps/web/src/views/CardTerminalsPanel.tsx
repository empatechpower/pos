import { useEffect, useState } from "react";
import { staffFetch } from "../auth";

interface View {
  canSave: boolean; provider: string;
  keys: { appId: string; mode: "live" | "test"; savedAt: string } | null;
  terminals: Array<{ id: string; name: string; outletId: string; outletName: string; deviceSn: string; savedAt: string }>;
  methods: string[]; refundVia: "terminal" | "account";
  allMethods: Array<{ id: string; label: string; note?: string }>;
  outlets: Array<{ id: string; name: string }>;
}
const blankKeys = { appId: "", privateKeyPem: "", serverPublicPem: "", mode: "live" };
const blankTerminal = { name: "", outletId: "", deviceSn: "", salt: "" };

/**
 * Card terminals: the till sends a payment to the terminal on the counter and waits for it. This is where the owner says who
 * processes each way of paying (TengSern, 22 Dec 2026: the cashier's buttons stay plain; the setup states the provider), saves the
 * provider's keys, and lists the terminals by serial number. Keys and each terminal's secret are kept encrypted and never shown again.
 */
export function CardTerminalsPanel() {
  const [v, setV] = useState<View | null>(null);
  const [paynow, setPaynow] = useState<boolean | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [keys, setKeys] = useState(blankKeys);
  const [adding, setAdding] = useState(false);
  const [t, setT] = useState(blankTerminal);
  const [tested, setTested] = useState<Record<string, { ok: boolean; message: string }>>({});

  useEffect(() => {
    void staffFetch("/api/settings/card-terminals").then(async (x) => { if ("res" in x && x.res.ok) setV((await x.res.json()) as View); });
    void staffFetch("/api/settings/paynow").then(async (x) => { if ("res" in x && x.res.ok) setPaynow(!!((await x.res.json()) as { config: unknown }).config); });
  }, []);
  if (!v) return null;

  /** One change, sent to the server. The answer is the whole setup again, without anything secret in it. */
  const send = async (path: string, method: "PUT" | "POST" | "DELETE", body: object | undefined, done: string): Promise<boolean> => {
    if (busy) return false;
    setBusy(true); setMsg("");
    const x = await staffFetch(`/api/settings/card-terminals${path}`, { method, ...(body ? { body } : {}) });
    setBusy(false);
    if (!("res" in x)) { setMsg("Could not reach the server. Nothing was saved."); return false; }
    const j = (await x.res.json().catch(() => null)) as (View & { message?: string }) | null;
    if (!x.res.ok || !j) { setMsg(x.res.status === 403 ? "Only the brand owner can change these." : `Not saved: ${j?.message ?? "check the boxes"}`); return false; }
    setV(j); setMsg(done);
    return true;
  };
  const test = async (id: string) => {
    setTested((m) => ({ ...m, [id]: { ok: false, message: "Asking YeahPay…" } }));
    const x = await staffFetch(`/api/settings/card-terminals/terminals/${id}/test`, { method: "POST", body: {} });
    const j = "res" in x && x.res.ok ? ((await x.res.json()) as { ok: boolean; message: string }) : { ok: false, message: "Could not reach the server." };
    setTested((m) => ({ ...m, [id]: j }));
  };
  const on = (id: string) => v.methods.includes(id);
  const toggle = (id: string) => void send("/options", "PUT", { methods: on(id) ? v.methods.filter((m) => m !== id) : [...v.methods, id] }, "Saved. Tills pick this up the next time they open the payment screen.");
  const ready = !!v.keys && v.terminals.length > 0;
  const where = v.terminals.length ? v.terminals.map((x) => `"${x.name}"`).join(", ") : "";
  // Who processes each way of paying, as it stands now.
  const who: Array<[string, string]> = [
    ["Cash", "The till (cash drawer)"],
    ["Member credit", "The till (the shop's own member wallet)"],
    ["PayNow QR", paynow === null ? "…" : paynow ? "The shop's own bank account (see PayNow)" : "Not set up (see PayNow)"],
    ["Card", ready && on("card") ? `${v.provider}, on the card terminal ${where}` : "Nobody: the cashier keys the amount into a card machine and the till only records it"],
    ...v.allMethods.filter((m) => m.id !== "card" && on(m.id)).map((m): [string, string] => [m.label, ready ? `${v.provider}, on the card terminal ${where}` : `${v.provider}, once a terminal is set up`]),
  ];

  return (
    <section className="e2e-card" style={{ marginTop: 16 }}>
      <h3>Card terminal</h3>
      <p className="muted">The till sends the amount to the card terminal on the counter, the customer pays there, and the order is marked paid by itself. The terminal uses its own internet (4G or Wi-Fi): no cable and no hub. On the till the buttons are plain ("Card", "WeChat Pay"); who processes each one is stated here.</p>
      {!v.canSave && <div className="flash warn">The server has no key to keep secrets with yet, so nothing can be saved here.</div>}
      {msg && <p className="flash" role="status">{msg}</p>}

      <h4 style={{ marginBottom: 4 }}>Who handles each payment</h4>
      <table className="plain" style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead><tr><th style={{ textAlign: "left", padding: "4px 8px 4px 0" }}>On the till</th><th style={{ textAlign: "left", padding: "4px 0" }}>Handled by</th></tr></thead>
        <tbody>{who.map(([a, b]) => <tr key={a} style={{ borderTop: "1px solid var(--line, #e5e7eb)" }}><td style={{ padding: "6px 8px 6px 0", whiteSpace: "nowrap" }}><b>{a}</b></td><td style={{ padding: "6px 0" }}>{b}</td></tr>)}</tbody>
      </table>

      <h4 style={{ margin: "16px 0 4px" }}>{v.provider} account (Cloud MISPOS)</h4>
      <div className="row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <span className="muted">{v.keys ? `Saved ${new Date(v.keys.savedAt).toLocaleDateString()} · App ID ${v.keys.appId} · ${v.keys.mode === "live" ? "live" : "test system"}` : "Not set up"}</span>
        <span className="row" style={{ gap: 6 }}>
          <button className="secondary sm" disabled={!v.canSave} onClick={() => { setKeysOpen(!keysOpen); setKeys(blankKeys); setMsg(""); }}>{v.keys ? "Replace" : "Set up"}</button>
          {v.keys && <button className="secondary sm" disabled={busy} onClick={() => { if (window.confirm(`Remove this shop's ${v.provider} terminal keys? Tills will stop sending payments to the terminal.`)) void send("/keys", "DELETE", undefined, "The keys were removed."); }}>Remove</button>}
        </span>
      </div>
      {keysOpen && (
        <div style={{ marginTop: 8 }}>
          <p className="muted" style={{ fontSize: 13 }}>From the key files {v.provider} gives the shop. Open each file in a text editor and paste all of it, from the line that starts with -----BEGIN to the line that starts with -----END.</p>
          <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
            <label className="field">App ID<input aria-label="Card terminal: App ID" type="text" autoComplete="off" spellCheck={false} value={keys.appId} onChange={(e) => setKeys({ ...keys, appId: e.target.value })} /></label>
            <label className="field">Live or test<select aria-label="Card terminal: live or test" value={keys.mode} onChange={(e) => setKeys({ ...keys, mode: e.target.value })}><option value="live">live</option><option value="test">test</option></select></label>
          </div>
          <label className="field" style={{ display: "block" }}>Our private key (client private key)
            <textarea aria-label="Card terminal: our private key" rows={4} autoComplete="off" spellCheck={false} style={{ width: "100%", fontFamily: "monospace", fontSize: 12 }} placeholder="-----BEGIN PRIVATE KEY-----" value={keys.privateKeyPem} onChange={(e) => setKeys({ ...keys, privateKeyPem: e.target.value })} />
          </label>
          <label className="field" style={{ display: "block" }}>{v.provider}'s public key (server public key)
            <textarea aria-label="Card terminal: the provider's public key" rows={4} autoComplete="off" spellCheck={false} style={{ width: "100%", fontFamily: "monospace", fontSize: 12 }} placeholder="-----BEGIN PUBLIC KEY-----" value={keys.serverPublicPem} onChange={(e) => setKeys({ ...keys, serverPublicPem: e.target.value })} />
          </label>
          <div className="row" style={{ gap: 8 }}>
            <button className="primary sm" disabled={busy || !keys.appId.trim() || !keys.privateKeyPem.trim() || !keys.serverPublicPem.trim()} onClick={() => void send("/keys", "PUT", keys, "The keys are saved.").then((ok) => { if (ok) { setKeysOpen(false); setKeys(blankKeys); } })}>Save</button>
            <button className="secondary sm" onClick={() => { setKeysOpen(false); setKeys(blankKeys); }}>Cancel</button>
          </div>
        </div>
      )}

      <h4 style={{ margin: "16px 0 4px" }}>Terminals</h4>
      {v.terminals.length === 0 && <p className="muted">None yet. Add each terminal by the serial number on its back label.</p>}
      {v.terminals.map((x) => (
        <div key={x.id} style={{ padding: "8px 0", borderTop: "1px solid var(--line, #e5e7eb)" }}>
          <div className="row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <span><b>{x.name}</b> <span className="muted">· {x.outletName} · SN {x.deviceSn}</span></span>
            <span className="row" style={{ gap: 6 }}>
              <button className="secondary sm" disabled={!v.keys} title={v.keys ? "Asks YeahPay about an order that never was. No money moves and nothing shows on the terminal." : "Save the account's keys first."} onClick={() => void test(x.id)}>Test connection</button>
              <button className="secondary sm" disabled={busy} onClick={() => { if (window.confirm(`Remove the terminal "${x.name}"? Tills at ${x.outletName} will stop sending payments to it.`)) void send(`/terminals/${x.id}`, "DELETE", undefined, `"${x.name}" was removed.`); }}>Remove</button>
            </span>
          </div>
          {tested[x.id] && <p className={tested[x.id]!.ok ? "muted" : "error"} role="status" style={{ margin: "4px 0 0" }}>{tested[x.id]!.message}</p>}
        </div>
      ))}
      {adding ? (
        <div style={{ marginTop: 8 }}>
          <div className="row" style={{ flexWrap: "wrap", gap: 12 }}>
            <label className="field">Name<input aria-label="Terminal: name" type="text" maxLength={40} placeholder="Counter terminal" value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} /></label>
            <label className="field">Outlet<select aria-label="Terminal: outlet" value={t.outletId} onChange={(e) => setT({ ...t, outletId: e.target.value })}><option value="">Choose…</option>{v.outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
            <label className="field">Serial number (SN)<input aria-label="Terminal: serial number" type="text" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={40} placeholder="On the back label" value={t.deviceSn} onChange={(e) => setT({ ...t, deviceSn: e.target.value })} /></label>
            <label className="field">This terminal's secret<input aria-label="Terminal: secret" type="password" autoComplete="off" spellCheck={false} placeholder={`From ${v.provider}`} value={t.salt} onChange={(e) => setT({ ...t, salt: e.target.value })} /></label>
          </div>
          <p className="muted" style={{ fontSize: 13 }}>Each terminal has its own secret (YeahPay calls it the salt, or "secret" in their key file). It is kept encrypted and never shown again. On the terminal itself, Cloud Payment must be switched on in its Settings.</p>
          <div className="row" style={{ gap: 8 }}>
            <button className="primary sm" disabled={busy || !t.name.trim() || !t.outletId || !t.deviceSn.trim() || !t.salt.trim()} onClick={() => void send("/terminals", "POST", t, "The terminal was added. Press Test connection to check it.").then((ok) => { if (ok) { setAdding(false); setT(blankTerminal); } })}>Add terminal</button>
            <button className="secondary sm" onClick={() => { setAdding(false); setT(blankTerminal); }}>Cancel</button>
          </div>
        </div>
      ) : <button className="secondary sm" style={{ marginTop: 8 }} disabled={!v.canSave} onClick={() => { setAdding(true); setT({ ...blankTerminal, outletId: v.outlets.length === 1 ? v.outlets[0]!.id : "" }); setMsg(""); }}>Add a terminal</button>}

      <h4 style={{ margin: "16px 0 4px" }}>What the till sends to the terminal</h4>
      <div className="row" style={{ flexWrap: "wrap", gap: "6px 18px" }}>
        {v.allMethods.map((m) => (
          <label key={m.id} style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
            <input type="checkbox" checked={on(m.id)} disabled={busy} onChange={() => toggle(m.id)} />
            <span>{m.label}{m.note ? <span className="muted"> ({m.note})</span> : null}</span>
          </label>
        ))}
      </div>
      <p className="muted" style={{ fontSize: 13 }}>Each one ticked becomes a button on the payment screen of the tills at an outlet that has a terminal. "PayNow (terminal)" sends PayNow through {v.provider}; leave it off to keep PayNow going straight into the shop's own bank account.</p>

      <label className="field" style={{ display: "block", marginTop: 8 }}>A refund or void of a terminal payment goes
        <select aria-label="How a terminal payment is given back" value={v.refundVia} disabled={busy} onChange={(e) => void send("/options", "PUT", { refundVia: e.target.value }, "Saved.")}>
          <option value="terminal">through the terminal (it shows the refund; nothing to press)</option>
          <option value="account">through the shop's {v.provider} online account (needs its keys under Connected services)</option>
        </select>
      </label>
      <p className="muted" style={{ fontSize: 13 }}>Either way the whole payment is given back: {v.provider} does not refund part of one.</p>
    </section>
  );
}
