import type { Catalog, OptionChoice, OptionGroup } from "@pos/core";
import type { PgCatalogStore } from "./catalog.js";
import type { Db } from "./db/pool.js";
import { saveOutletOverride, loadOutletMenu } from "./outletMenu.js";
import { ensureDefaultOutlet } from "./tenant.js";
import { MAX_IMAGE_BYTES } from "./brand.js";

/**
 * Bringing a merchant's menu over from Rewardly, the ordering system Soi19 uses today (TengSern, 3 Dec 2026: "Recipe same, you can get
 * it from here", with Soi19's Rewardly ordering page). Rewardly's ordering page reads each outlet's menu from a public address
 * (order.rewardly.app/api/menu?outletId=...); that is what is read here, nothing that needs a sign-in.
 *
 * What comes over, for the outlets named: the categories, every item with its dine-in price, its takeaway price (into a "Take away"
 * price list used by the Take away dining option), its add-ons and instructions as option groups, and its photo. The menu is ONE menu for
 * the merchant (the same recipe at every outlet); an item that one outlet does not sell is switched off at that outlet. When the two
 * outlets set up an item's options differently, every option offered at either is kept. Running it again changes only what changed:
 * an item already here is found by its name.
 */

export interface RewardlyValue { name: Record<string, string>; price?: { dine_in?: number; takeout?: number }; max_quantity?: number | null; isActive?: boolean }
export interface RewardlyGroup { name: Record<string, string>; type?: string; min_quantity?: number; max_quantity?: number; modifier_value_list?: RewardlyValue[] }
export interface RewardlyProduct { _id: string; name: Record<string, string>; description?: Record<string, string>; price?: { dine_in?: number; takeout?: number }; is_dine_in?: boolean; is_takeout?: boolean; isShowInOrder?: boolean; image?: string | null; modifier_list?: RewardlyGroup[] }
export interface RewardlyMenu { category_list: Array<{ name: Record<string, string>; product_list: RewardlyProduct[] }> }

export interface PlannedProduct {
  id: string; name: string; category: string; dineCents: number;
  /** Absent: not sold for takeaway. */
  takeCents?: number;
  options: OptionGroup[];
  imageId?: string;
  /** The outlets (our codes) that sell it. */
  outlets: string[];
  description?: string;
}
export interface RewardlyPlan { products: PlannedProduct[]; categories: string[]; notes: string[] }

const en = (n: Record<string, string> | undefined) => (n?.en_US ?? Object.values(n ?? {})[0] ?? "").replace(/\s+/g, " ").trim();
const cents = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 100) : null);
const slug = (s: string, max = 36) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max) || "x";
/** "Curry." is the category "Curry": the full stop some of Soi19's categories carry is not part of the name. */
const cleanCategory = (s: string) => s.replace(/[.\s]+$/, "").trim() || "Other";

/** What loading these outlets' Rewardly menus into this menu would do. Pure. `have` is the menu as it is now. */
/**
 * `o.sameMenu`: every outlet sells every item (TengSern for Soi19: "everything else is the same"), whatever each outlet's Rewardly page
 * happens to list; `o.onlyAt` then keeps a category to some outlets ({ Beer: ["METROPOLIS"] }: "Beer is only on Metropolis").
 */
export function planFromRewardly(menus: ReadonlyArray<{ outlet: string; menu: RewardlyMenu }>, have: Pick<Catalog, "products">, o: { sameMenu?: boolean; onlyAt?: Record<string, string[]> } = {}): RewardlyPlan {
  const notes: string[] = [];
  const byName = new Map<string, PlannedProduct>();
  const taken = new Set(have.products.map((p) => p.id));
  const existing = new Map(have.products.map((p) => [p.name.trim().toLowerCase(), p.id]));
  const categories: string[] = [];
  // Options per item, gathered from every outlet before they are made into groups: group name -> choice name -> best seen.
  const raw = new Map<string, Map<string, { group: RewardlyGroup; values: Map<string, RewardlyValue> }>>();
  for (const { outlet, menu } of menus) {
    for (const c of menu.category_list ?? []) {
      const category = cleanCategory(en(c.name));
      for (const p of c.product_list ?? []) {
        const name = en(p.name);
        if (!name || p.isShowInOrder === false) continue;
        const key = name.toLowerCase();
        const dine = cents(p.price?.dine_in);
        if (dine === null || dine < 0) { notes.push(`${name} (${outlet}): it has no dine-in price, so it was left out.`); continue; }
        if (!categories.includes(category)) categories.push(category);
        let item = byName.get(key);
        if (!item) {
          let id = existing.get(key);
          if (!id) { const base = slug(name); id = base; for (let n = 2; taken.has(id); n++) id = `${base}-${n}`; taken.add(id); }
          const take = p.is_takeout === false ? null : cents(p.price?.takeout) ?? dine;
          const description = en(p.description);
          item = { id, name, category, dineCents: dine, ...(take !== null ? { takeCents: take } : {}), options: [], ...(p.image ? { imageId: String(p.image) } : {}), outlets: [], ...(description ? { description } : {}) };
          byName.set(key, item);
        } else {
          const take = p.is_takeout === false ? undefined : cents(p.price?.takeout) ?? dine;
          if (item.dineCents !== dine || item.takeCents !== take) notes.push(`${name}: its price is not the same at every outlet; the price at ${item.outlets[0]} was kept.`);
          if (!item.imageId && p.image) item.imageId = String(p.image);
          if (item.category !== category) { const t = `${name} is under both ${item.category} and ${category} on Rewardly; an item here has one category, so it is under ${item.category}.`; if (!notes.includes(t)) notes.push(t); }
        }
        if (!item.outlets.includes(outlet)) item.outlets.push(outlet);
        const groups = raw.get(key) ?? new Map();
        raw.set(key, groups);
        for (const g of p.modifier_list ?? []) {
          const gname = en(g.name);
          if (!gname) continue;
          const slot = groups.get(gname) ?? { group: g, values: new Map<string, RewardlyValue>() };
          groups.set(gname, slot);
          for (const v of g.modifier_value_list ?? []) {
            const vname = en(v.name);
            if (!vname || v.isActive === false) continue;
            if (!slot.values.has(vname)) slot.values.set(vname, v);
          }
        }
      }
    }
  }
  for (const [key, groups] of raw) {
    const item = byName.get(key);
    if (!item) continue;
    const used = new Set<string>();
    for (const [gname, { group, values }] of groups) {
      if (!values.size) continue;
      let gid = slug(gname, 24); for (let n = 2; used.has(gid); n++) gid = `${slug(gname, 24)}-${n}`; used.add(gid);
      const cids = new Set<string>();
      const choices: Array<OptionChoice & { own: number }> = [...values].map(([vname, v]) => {
        let cid = slug(vname, 30); for (let n = 2; cids.has(cid); n++) cid = `${slug(vname, 30)}-${n}`; cids.add(cid);
        return { id: cid, name: vname, priceCents: Math.max(0, cents(v.price?.dine_in) ?? 0), own: typeof v.max_quantity === "number" && v.max_quantity > 0 ? Math.min(v.max_quantity, 9) : 1 };
      });
      const eachMax = Math.max(...choices.map((c) => c.own));
      const total = typeof group.max_quantity === "number" && group.max_quantity > 0 ? Math.min(group.max_quantity, 20) : undefined;
      const min = typeof group.min_quantity === "number" && group.min_quantity > 0 ? group.min_quantity : 0;
      if (group.type === "single" || (total === 1 && eachMax === 1)) {
        const plain = choices.map(({ own: _o, ...c }) => c);
        item.options.push({ id: gid, name: gname, kind: "single", required: min > 0, choices: min > 0 ? plain.map((c, i) => (i === 0 ? { ...c, default: true } : c)) : plain });
      } else if (eachMax > 1) {
        // Each add-on keeps its own most, as on Rewardly: Add Noodle once, Add Char Siew twice.
        item.options.push({ id: gid, name: gname, kind: "qty", required: false, maxEach: eachMax, ...(total ? { max: Math.max(total, eachMax) } : {}), ...(min ? { min } : {}), choices: choices.map(({ own, ...c }) => (own < eachMax ? { ...c, maxEach: own } : c)) });
      } else {
        item.options.push({ id: gid, name: gname, kind: "multi", required: false, ...(total && total < choices.length ? { max: total } : {}), ...(min ? { min } : {}), choices: choices.map(({ own: _o, ...c }) => c) });
      }
    }
  }
  const products = [...byName.values()];
  const everywhere = menus.map((m) => m.outlet);
  const only = new Map(Object.entries(o.onlyAt ?? {}).map(([c, outs]) => [cleanCategory(c).toLowerCase(), outs.map((x) => x.toUpperCase())]));
  for (const c of only.keys()) if (!products.some((p) => p.category.toLowerCase() === c)) notes.push(`There is no category "${c}" on the menu, so no outlet rule was set for it.`);
  for (const p of products) {
    if (o.sameMenu) p.outlets = [...everywhere];
    const keep = only.get(p.category.toLowerCase());
    if (keep) p.outlets = everywhere.filter((x) => keep.includes(x));
  }
  // Only the categories something is in (a category whose items all sit under another one is not made).
  const usedCategories = categories.filter((c) => products.some((p) => p.category === c));
  return { products, categories: usedCategories, notes };
}

export const REWARDLY_MENU = (outletId: string) => `https://order.rewardly.app/api/menu?outletId=${encodeURIComponent(outletId)}`;
export const REWARDLY_IMAGE = (imageId: string) => `https://api.rewardly.app/api/image/${encodeURIComponent(imageId)}`;

export async function fetchRewardlyMenu(outletId: string, get: typeof fetch = fetch): Promise<RewardlyMenu> {
  if (!/^[a-f0-9]{24}$/i.test(outletId)) throw new Error(`"${outletId}" is not a Rewardly outlet id (24 letters and digits, from the outlet's ordering page)`);
  const r = await get(REWARDLY_MENU(outletId));
  if (!r.ok) throw new Error(`Rewardly answered ${r.status} for outlet ${outletId}`);
  const j = (await r.json()) as { data?: RewardlyMenu };
  if (!j.data || !Array.isArray(j.data.category_list)) throw new Error(`Rewardly sent no menu for outlet ${outletId}`);
  return j.data;
}

/**
 * A photo small enough for the menu (300 KB at most). Rewardly keeps some as large PNGs (600-800 KB); those are made at most 800 px
 * across and saved as JPEG on white, which keeps them sharp on a phone. Null when it cannot be read as a picture.
 */
export async function fitPhoto(bytes: Buffer, maxBytes = MAX_IMAGE_BYTES): Promise<Buffer | null> {
  if (bytes.length <= maxBytes) return bytes;
  try {
    const { createCanvas, loadImage } = await import("@napi-rs/canvas");
    const img = await loadImage(bytes);
    for (const side of [800, 640, 480]) {
      const k = Math.min(1, side / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
      const c = createCanvas(w, h);
      const g = c.getContext("2d");
      g.fillStyle = "#ffffff"; g.fillRect(0, 0, w, h);
      g.drawImage(img, 0, 0, w, h);
      for (const q of [85, 75, 65]) { const out = await c.encode("jpeg", q); if (out.length <= maxBytes) return out; }
    }
  } catch { /* not a picture this can read */ }
  return null;
}

export const TAKEAWAY_BOOK_NAME = "Take away";

/**
 * Write the plan into the merchant's menu: the outlets (made when missing, named as on Rewardly), a "Take away" price list for the
 * Take away dining option, the items, which outlet sells what, and the photos. Returns what was done, in words.
 */
export async function applyRewardlyPlan(db: Db, merchantId: string, store: PgCatalogStore, plan: RewardlyPlan, o: { outletNames: Record<string, string>; getImage?: (id: string) => Promise<Buffer | null> }): Promise<string[]> {
  const said: string[] = [];
  for (const [code, name] of Object.entries(o.outletNames)) await ensureDefaultOutlet(db, merchantId, code, name);
  let cat = await store.load();
  // Takeaway prices: a price list of their own, used by every Take away dining option.
  const needsBook = plan.products.some((p) => p.takeCents !== undefined && p.takeCents !== p.dineCents) || plan.products.some((p) => p.takeCents === undefined);
  let bookId: string | undefined = cat.pricebooks.find((b) => b.name.toLowerCase() === TAKEAWAY_BOOK_NAME.toLowerCase())?.id;
  if (needsBook && !bookId) {
    const made = await store.createPricebook(TAKEAWAY_BOOK_NAME, "hide");
    if (!made.ok) throw new Error(`the Take away price list could not be made: ${made.problems.join("; ")}`);
    cat = await store.load();
    bookId = cat.pricebooks.find((b) => b.name === TAKEAWAY_BOOK_NAME)?.id;
    said.push("made the price list \"Take away\" (items not sold for takeaway are hidden there)");
  }
  if (bookId) {
    for (const ch of cat.channels.filter((c) => c.kind === "takeaway")) {
      if (!cat.assignments.some((a) => a.channelId === ch.id && !a.outletId && a.pricebookId === bookId)) { const r = await store.assign(bookId, undefined, ch.id); if (!r.ok) throw new Error(r.problems.join("; ")); said.push(`the dining option "${ch.name}" now uses the Take away prices`); }
    }
  }
  const r = await store.importProducts(plan.products.map((p) => ({
    id: p.id, name: p.name, category: p.category, priceCents: p.dineCents, options: p.options, ...(p.description ? { description: p.description } : {}),
    ...(bookId && p.takeCents !== undefined ? { bookPrices: { [bookId]: p.takeCents } } : {}),
  })));
  if (!r.ok) throw new Error(`the menu was not changed: ${r.problems.slice(0, 5).join("; ")}`);
  said.push(`${plan.products.length} items in ${plan.categories.length} categories (${Number(r.detail.created ?? 0)} new)`);
  // An item not sold at an outlet is switched off there; one that is sold there is switched back on.
  const outlets = Object.keys(o.outletNames);
  for (const code of outlets) {
    const now = (await loadOutletMenu(db, merchantId, code)).menu;
    let off = 0;
    for (const p of plan.products) {
      const want = !p.outlets.includes(code);
      const cur = now[p.id] ?? {};
      if (!!cur.off === want) continue;
      const next = { ...cur }; if (want) next.off = true; else delete next.off;
      await saveOutletOverride(db, merchantId, code, p.id, next);
      if (want) off++;
    }
    if (off) said.push(`${off} item${off === 1 ? "" : "s"} switched off at ${code}, which does not sell ${off === 1 ? "it" : "them"}`);
  }
  if (o.getImage) {
    let photos = 0; const skipped: string[] = [];
    const current = await store.load();
    for (const p of plan.products) {
      if (!p.imageId || current.products.find((x) => x.id === p.id)?.imageVersion) continue; // a photo already here is kept
      const got = await o.getImage(p.imageId).catch(() => null);
      const bytes = got ? await fitPhoto(got) : null;
      if (!bytes) { skipped.push(p.name); continue; }
      const s = await store.setImage(p.id, bytes);
      if (s.ok) photos++; else skipped.push(p.name);
    }
    if (photos) said.push(`${photos} photo${photos === 1 ? "" : "s"}`);
    if (skipped.length) said.push(`no photo for ${skipped.length} item${skipped.length === 1 ? "" : "s"} (${skipped.slice(0, 5).join(", ")}${skipped.length > 5 ? ", ..." : ""})`);
  }
  return said;
}
