/**
 * The keys of the orders placed from this device. The server opens an order's own pages (status, cancel, change table, pay) only to its
 * id and its key together, or to the signed-in member who placed it (specification section 17). No personal data is kept here: the
 * order's id, its key and when it was placed. The last five are kept, for a week.
 */
const LS_KEYS = "shop.orderKeys";
const LS_MEMBER = "shop.member";
const KEEP_MS = 7 * 24 * 3600 * 1000;
type Kept = { id: string; k: string; at: number };

function kept(): Kept[] {
  try {
    const now = Date.now();
    return (JSON.parse(localStorage.getItem(LS_KEYS) ?? "[]") as Kept[]).filter((x) => x && typeof x.id === "string" && typeof x.k === "string" && now - x.at < KEEP_MS);
  } catch { return []; }
}

export function rememberOrderKey(id: string, key: string | undefined): void {
  if (!key) return;
  try { localStorage.setItem(LS_KEYS, JSON.stringify([{ id, k: key, at: Date.now() }, ...kept().filter((x) => x.id !== id)].slice(0, 5))); } catch { /* storage may be blocked: the order still shows until the page is left */ }
  memory.set(id, key);
}

// Kept in memory as well, so an order placed where storage is blocked can still be followed until the page is closed.
const memory = new Map<string, string>();

/** What to send with a request about one order: its key when this device placed it, and the member's sign-in when there is one. */
export function orderHeaders(id: string, extra: Record<string, string> = {}): Record<string, string> {
  const key = memory.get(id) ?? kept().find((x) => x.id === id)?.k;
  let member: string | null = null;
  try { member = localStorage.getItem(LS_MEMBER); } catch { /* none */ }
  return { ...extra, ...(key ? { "x-order-key": key } : {}), ...(member ? { authorization: `Bearer ${member}` } : {}) };
}
