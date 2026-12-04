/**
 * The shop's scale, for items sold by weight. TengSern, 30 Nov 2026: the scale is an IP scale on the shop's network, read by the hub, which
 * hands the weight to the till. That driver waits for the scale vendor's SDK; until then this module offers:
 *  - "pretend": a pretend scale on this device, for testing and demos (Settings > Station). Every reading says so.
 *  - none: the weight is typed at the till, and the line is marked "typed".
 * The weigh dialog asks this module only, so the real scale slots in here without changing the till.
 */
export type ScaleSource = "pretend" | null;
export interface ScaleReading { grams: number; stable: boolean; source: Exclude<ScaleSource, null> }
const LS = "pos.pretendScale";

export const scaleSource = (): ScaleSource => { try { return localStorage.getItem(LS) === "on" ? "pretend" : null; } catch { return null; } };
export const setPretendScale = (on: boolean) => { try { if (on) localStorage.setItem(LS, "on"); else localStorage.removeItem(LS); } catch { /* not kept */ } };

/** Read the scale: what is on it now. The pretend scale gives a steady weight between 0.150 and 1.850 kg. Null when there is no scale. */
export async function readScale(): Promise<ScaleReading | null> {
  if (scaleSource() !== "pretend") return null;
  await new Promise((r) => setTimeout(r, 400)); // a real scale takes a moment to settle
  return { grams: 150 + Math.floor(Math.random() * 1700), stable: true, source: "pretend" };
}
