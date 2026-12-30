import { useEffect, useState } from "react";
import { hasPerm, staffFetch, useStaff } from "../auth";
import { go } from "../nav";
import { isTraining } from "../training";

type StepId = "details" | "tax" | "items" | "staff" | "device" | "sale";
interface List { steps: Array<{ id: StepId; done: boolean; count?: number }>; done: boolean; dismissed: boolean; serviceMode: "qsr" | "tsr" | "retail" | null }

/** What each step is called, where it is done, and what to say once it is. The server only says which are done. */
const TEXT: Record<StepId, { todo: string; help: string; to: string; go: string; done: (n: number) => string }> = {
  details: { todo: "Add the outlet's address", help: "It prints on the receipt and shows on the customer's page.", to: "/manager", go: "Manager › Outlets", done: () => "Outlet address added" },
  tax: { todo: "Check the tax setup", help: "Confirm GST and service charge with whoever does the shop's books, then record who checked it.", to: "/prices", go: "Prices and menu › Tax", done: () => "Tax setup checked" },
  items: { todo: "Load your items", help: "Import an Excel or CSV file (name, category, price, barcode), or add items one by one.", to: "/prices", go: "Prices and menu › Import", done: (n) => `${n} item${n === 1 ? "" : "s"} loaded` },
  staff: { todo: "Add your staff", help: "Each person gets their own code and PIN, so every sale shows who made it.", to: "/settings", go: "Settings › Staff", done: (n) => `${n} people can sign in` },
  device: { todo: "Set up a till", help: "Make a code here and type it on the device that will be the till.", to: "/devices", go: "Devices", done: (n) => `${n} device${n === 1 ? "" : "s"} set up` },
  sale: { todo: "Make a test sale", help: "Ring up one item and take payment, to see the whole flow once.", to: "/pos", go: "Till", done: () => "First sale made" },
};

/**
 * The new shop's getting-started list (TengSern, 30 Dec 2026: the onboarding process). It shows on Home to the people who set a shop
 * up, until every step is done or they put it away. Each step is judged by the server from what the shop holds; nothing is ticked by hand.
 */
export function GettingStarted() {
  const staff = useStaff();
  const may = hasPerm(staff, "device.manage") && !isTraining();
  const [list, setList] = useState<List | null>(null);
  useEffect(() => {
    if (!may) return setList(null);
    let live = true;
    void staffFetch("/api/onboarding").then(async (r) => { if (live && "res" in r && r.res.ok) setList((await r.res.json()) as List); });
    return () => { live = false; };
  }, [may, staff?.code]);
  if (!may || !list || list.done) return null;

  const left = list.steps.filter((s) => !s.done).length;
  const put = async (dismissed: boolean) => {
    const r = await staffFetch("/api/onboarding", { method: "PUT", body: { dismissed } });
    if ("res" in r && r.res.ok) setList((await r.res.json()) as List);
  };
  // Put away, it is one quiet line, so it can be brought back while steps are still open.
  if (list.dismissed) return <p className="getstarted-min muted">Getting started: {left} step{left === 1 ? "" : "s"} left. <button className="linkish" onClick={() => void put(false)}>Show</button></p>;
  return (
    <section className="getstarted" aria-label="Getting started">
      <div className="gs-head">
        <b>Getting started</b>
        <span className="muted">{left} of {list.steps.length} left{list.serviceMode === "retail" ? " · retail shop" : ""}</span>
        <button className="secondary sm" onClick={() => void put(true)}>Hide this list</button>
      </div>
      <ol>
        {list.steps.map((s) => {
          const t = TEXT[s.id];
          return (
            <li key={s.id} className={s.done ? "done" : ""}>
              <span className="gs-mark" aria-hidden="true">{s.done ? "✓" : ""}</span>
              <span className="gs-text"><b>{s.done ? t.done(s.count ?? 0) : t.todo}</b>{!s.done && <small>{t.help}</small>}</span>
              {!s.done && <button className="secondary sm" onClick={() => go(t.to)}>{t.go}</button>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
