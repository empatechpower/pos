import { routeParts, go } from "../nav";
import "./waffle-pages.css";

/** What the bar calls each page: the side menu's own words where the page is reached from it. */
const TITLES: Record<string, string> = {
  orders: "ORDERS", reports: "SALES", manager: "MANAGER", prices: "LISTINGS", pricebook: "LISTINGS", settings: "SETTINGS", dashboard: "HOME",
  online: "ONLINE ORDERS", devices: "DEVICES", printers: "PRINTERS", credit: "CREDIT", tabs: "TABS",
};

/**
 * The W-Template's bar on every page outside the checkout (handover §3: sub-screens open under a white bar with a back arrow).
 * The arrow goes back one page, or to the checkout when there is none to go back to; "Checkout" always goes straight there.
 */
export function WaffleBar({ route, staff, connected }: { route: string; staff: string; connected: boolean }) {
  const title = TITLES[routeParts()[0] ?? ""] ?? TITLES[route] ?? "REZEIN";
  return (
    <header className="wt-bar">
      <button className="back" aria-label="Back" onClick={() => (history.length > 1 ? history.back() : go("/pos"))}>←</button>
      <span className="t">{title}</span>
      <span className="sp" />
      <span className="who"><span className={`dot${connected ? " ok" : ""}`} />{connected ? "Online" : "Offline"}{staff ? ` · ${staff}` : ""}</span>
      <a className="chk" href="/pos">Checkout</a>
    </header>
  );
}
