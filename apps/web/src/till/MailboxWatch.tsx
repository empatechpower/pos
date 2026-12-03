import { useEffect, useState } from "react";
import { staffFetch } from "../auth";
import { isTraining } from "../training";

interface Problem { mailboxId: string; label: string; since: number; cause: string; covered: boolean }
const EVERY_MS = 30_000;
const hm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * While the bank's PayNow alerts for this outlet cannot be read (the alert mailbox stopped signing in: server mailboxHealth.ts), PayNow
 * payments are not confirmed by themselves. The till says so for as long as it lasts, so the cashier checks the customer's phone instead
 * of waiting at the counter for a confirmation that will not come. It goes away by itself when the mailbox works again. A mailbox whose
 * pair still covers the payments changes nothing at the counter, so it is not shown here (managers are told).
 */
export function MailboxWatch() {
  const [problems, setProblems] = useState<Problem[]>([]);
  useEffect(() => {
    let stop = false;
    const load = async () => {
      if (isTraining()) return;
      const r = await staffFetch("/api/paynow/mailbox-problems");
      if (stop || !("res" in r) || !r.res.ok) return;
      setProblems(((await r.res.json()) as { problems: Problem[] }).problems.filter((p) => !p.covered));
    };
    void load();
    const t = window.setInterval(() => void load(), EVERY_MS);
    return () => { stop = true; window.clearInterval(t); };
  }, []);
  if (!problems.length) return null;
  const since = Math.min(...problems.map((p) => p.since));
  return (
    <div className="flash warn" role="alert" style={{ position: "sticky", top: 0, zIndex: 40, margin: 0, borderRadius: 0 }}>
      <b>PayNow is not confirming payments by itself</b> (since {hm(since)}). Before handing anything over, check that the customer's phone shows the payment as successful, then press Confirm PayNow received. Your manager has been told.
    </div>
  );
}
