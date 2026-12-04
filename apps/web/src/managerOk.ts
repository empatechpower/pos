import { askText, tellNotice } from "./proto/confirm";
import { askApproval, type Approver } from "./discountPolicy";

/**
 * Someone who may not do something on their own asks someone who may, on the same till, without signing out (the Revel model, TengSern
 * 29 Nov 2026: never a dead button). Asks for that person's staff code and PIN, checks them for this permission, and gives who allowed it;
 * null when cancelled or refused (the reason is shown). The server logs every approval.
 */
export async function askManager(permission: string, purpose: string, what: string): Promise<Approver | null> {
  const code = await askText({ title: "Someone who may allow this", message: `${what} needs a manager. Ask one to type their staff code and PIN.`, label: "Their staff code" });
  if (!code) return null;
  const pin = await askText({ title: "Their PIN", message: `${code.toUpperCase()}: type your PIN to allow it.`, label: "PIN", inputMode: "numeric", secret: true });
  if (!pin) return null;
  const r = await askApproval(code, pin, purpose, permission);
  if (!r.ok) { await tellNotice({ title: "Not allowed", message: r.error }); return null; }
  return r.approver;
}

/** The staff code and PIN only, for an action whose own request carries them to the server (cash in or out). */
export async function askManagerCode(what: string): Promise<{ code: string; pin: string } | null> {
  const code = await askText({ title: "Someone who may allow this", message: `${what} needs a manager. Ask one to type their staff code and PIN.`, label: "Their staff code" });
  if (!code) return null;
  const pin = await askText({ title: "Their PIN", message: `${code.toUpperCase()}: type your PIN to allow it.`, label: "PIN", inputMode: "numeric", secret: true });
  return pin ? { code: code.trim(), pin } : null;
}
