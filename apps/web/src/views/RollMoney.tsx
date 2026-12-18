import { useEffect, useRef, useState } from "react";
import { formatMoney } from "@pos/core";

const LIFT_MS = 800;

/**
 * An amount that changes with a small lift, landing on the new value at once. It used to count through the amounts in between
 * (800 ms in steps, from the prototype); the boss's check on 18 Dec 2026 read those in-between amounts as wrong totals, so a
 * price on screen is now only ever a real one. Every price that can change on screen goes through this one component. With
 * reduced motion there is no lift.
 */
export function RollMoney({ cents }: { cents: number }) {
  const [moving, setMoving] = useState(false);
  const [bump, setBump] = useState(0); // a new value restarts the lift
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    setMoving(true);
    setBump((n) => n + 1);
    const t = window.setTimeout(() => setMoving(false), LIFT_MS);
    return () => window.clearTimeout(t);
  }, [cents]);
  return <span key={bump} className={moving ? "roll-money moving" : "roll-money"}>{formatMoney(cents)}</span>;
}
