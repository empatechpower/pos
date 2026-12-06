import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Permission } from "./auth.js";
import { audit } from "./auth.js";
import type { Db } from "./db/pool.js";
import type { Member, MemberStore } from "./members.js";
import { FailureLimiter } from "./rateLimit.js";
import { TabError, type QuoteParams, type TabService } from "./tabs.js";

/** The Tab routes. Customers act with their tab credential (participant id and token together); staff with a staff session on an enrolled device. */
export function registerTabRoutes(app: FastifyInstance, d: {
  db: Db; merchantId: string; tabs: TabService; members?: MemberStore;
  needs: (p: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  outletIds: () => Promise<string[]>;
}) {
  const joinLimit = new FailureLimiter(60, 10 * 60_000);
  const actLimit = new FailureLimiter(1200, 10 * 60_000);
  const limited = (lim: FailureLimiter, req: FastifyRequest, reply: FastifyReply) => {
    if (lim.blocked(req.ip)) { void reply.code(429).send({ error: "too_many_requests" }); return true; }
    lim.fail(req.ip);
    return false;
  };
  const bearer = (req: FastifyRequest) => String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "") || undefined;
  const memberOf = async (req: FastifyRequest): Promise<Member | null> => (d.members ? d.members.fromToken(bearer(req)) : null);
  /** Run a handler, turning a TabError into its answer. */
  const guard = <T>(fn: () => Promise<T>, reply: FastifyReply) => fn().catch((e) => {
    if (e instanceof TabError) return reply.code(e.status).send(e.body);
    throw e;
  });
  const creds = (req: FastifyRequest) => ({ participantId: req.headers["x-tab-participant"], token: req.headers["x-tab-token"] });
  const me = async (req: FastifyRequest) => { const c = creds(req); return d.tabs.authenticate(c.participantId, c.token); };

  // ---- customers --------------------------------------------------------------------------

  /** Whether this outlet runs table service with a shared tab, so the phone knows what to offer. Public. */
  app.get<{ Querystring: { outlet?: string } }>("/api/shop/tab/settings", async (req) => {
    const outlets = await d.outletIds();
    const id = req.query.outlet && outlets.includes(req.query.outlet) ? req.query.outlet : outlets[0] ?? "";
    const s = await d.tabs.outletSettings(id);
    return { outletId: id, tabService: s.tabService };
  });

  app.post<{ Body: { outletId?: string; table?: string; code?: string; displayName?: string; participantId?: string; token?: string } }>("/api/shop/tab/join", async (req, reply) => {
    if (limited(joinLimit, req, reply)) return;
    return guard(async () => {
      const b = req.body ?? {};
      const outlets = await d.outletIds();
      const outletId = b.outletId && outlets.includes(b.outletId) ? b.outletId : outlets[0] ?? "";
      if (!(await d.tabs.outletSettings(outletId)).tabService) return reply.code(400).send({ error: "this_outlet_has_no_tabs" });
      const member = await memberOf(req);
      const r = await d.tabs.join({ outletId, spot: typeof b.table === "string" ? b.table : undefined, code: typeof b.code === "string" ? b.code : undefined, displayName: b.displayName, member, existing: b.participantId && b.token ? { participantId: b.participantId, token: b.token } : undefined });
      return { tabId: r.tabId, participantId: r.participantId, token: r.token, isHost: r.hostId === r.participantId, created: r.created, tab: await d.tabs.view(r.tabId, r.participantId) };
    }, reply);
  });

  app.get("/api/shop/tab", async (req, reply) => {
    if (limited(actLimit, req, reply)) return;
    return guard(async () => { const { person, tabId } = await me(req); const m = await memberOf(req); return d.tabs.view(tabId, person.id, m && person.member_id === m.id ? m : null); }, reply);
  });

  app.post("/api/shop/tab/leave", async (req, reply) => guard(async () => { const { person } = await me(req); await d.tabs.leave(person.id); return { ok: true }; }, reply));

  app.post<{ Params: { lineId: string }; Body: { with?: string[] } }>("/api/shop/tab/lines/:lineId/share", async (req, reply) => guard(async () => {
    const { tabId } = await me(req);
    if (!Array.isArray(req.body?.with)) return reply.code(400).send({ error: "with is a list of people" });
    await d.tabs.shareLine(tabId, req.params.lineId, req.body!.with!.map(String));
    return { ok: true };
  }, reply));

  /** The maths of a payment, frozen. Nothing is reserved yet. */
  app.post<{ Body: QuoteParams }>("/api/shop/tab/quote", async (req, reply) => {
    if (limited(actLimit, req, reply)) return;
    return guard(async () => { const { person, tabId } = await me(req); const m = await memberOf(req); return d.tabs.quote(tabId, person.id, { ...(req.body ?? {}) } as QuoteParams, m && person.member_id === m.id ? m : null); }, reply);
  });

  /**
   * Pay against a quote. The payer is whoever holds the tab credential (and, for credit, the signed-in member): nothing in the body can name another payer.
   */
  app.post<{ Body: { quoteId?: string; method?: string; idempotencyKey?: string; hostKeep?: boolean } & Record<string, unknown> }>("/api/shop/tab/pay", async (req, reply) => {
    if (limited(actLimit, req, reply)) return;
    return guard(async () => {
      const { person, tabId } = await me(req);
      const b = req.body ?? {};
      // The prototype's "{person} pays - simulate his phone" does not exist here: any attempt to name another payer is refused.
      if ("payerId" in b || "payer" in b || "simulateFor" in b || "asPerson" in b) return reply.code(400).send({ error: "payer_is_the_session_identity" });
      const member = await memberOf(req);
      if (member && person.member_id && person.member_id !== member.id) return reply.code(403).send({ error: "not_your_tab_identity" });
      return d.tabs.pay({ tabId, payerId: person.id, quoteId: String(b.quoteId ?? ""), method: String(b.method ?? ""), idempotencyKey: String(b.idempotencyKey ?? ""), hostKeep: b.hostKeep === true, member: person.member_id && member && person.member_id === member.id ? member : null });
    }, reply);
  });

  /** Apply one of my own wallet coupons to the shared bill (D3). Needs the tab credential and my signed-in session. */
  app.post<{ Body: { couponId?: string } }>("/api/shop/tab/coupons", async (req, reply) => guard(async () => {
    const { person, tabId } = await me(req);
    const member = await memberOf(req);
    if (!member) return reply.code(401).send({ error: "sign_in_to_use_coupons" });
    await d.tabs.applyCoupon(tabId, person, member, String(req.body?.couponId ?? ""));
    return { ok: true };
  }, reply));

  /** Put a bounce-back voucher (the code on a receipt) on the shared bill. Needs only the tab credential: a guest can use one. */
  app.post<{ Body: { code?: string } }>("/api/shop/tab/vouchers", async (req, reply) => guard(async () => {
    const { person, tabId } = await me(req);
    await d.tabs.applyVoucher(tabId, person, String(req.body?.code ?? ""));
    return { ok: true };
  }, reply));

  /** Only the person who applied a coupon can take it off. */
  app.delete<{ Params: { id: string } }>("/api/shop/tab/coupons/:id", async (req, reply) => guard(async () => {
    const { person, tabId } = await me(req);
    await d.tabs.removeCoupon(tabId, person, req.params.id);
    return { ok: true };
  }, reply));

  app.post<{ Params: { id: string } }>("/api/shop/tab/payments/:id/cancel", async (req, reply) => guard(async () => {
    const { person, tabId } = await me(req);
    const p = (await d.db.query("SELECT payer_id, status FROM tab_payments WHERE id=$1 AND tab_id=$2", [req.params.id, tabId])).rows[0];
    if (!p || p.payer_id !== person.id) return reply.code(404).send({ error: "payment_not_found" });
    if (p.status === "completed") return reply.code(409).send({ error: "already_paid" });
    return { ok: await d.tabs.release(req.params.id, "cancelled", "cancelled by the payer") };
  }, reply));

  /** "Request the bill" or "Call waiter for help". Once paged, re-taps do nothing; only staff reset it. */
  app.post<{ Body: { kind?: string } }>("/api/shop/tab/page", async (req, reply) => guard(async () => {
    const { tabId } = await me(req);
    const kind = req.body?.kind === "bill" ? "bill" : req.body?.kind === "help" ? "help" : null;
    if (!kind) return reply.code(400).send({ error: "kind is bill or help" });
    await d.tabs.page(tabId, kind);
    return { ok: true };
  }, reply));

  /** A guest who has signed up claims what they earned on this tab. Needs the tab credential AND the signed-in member; single use. */
  app.post("/api/shop/tab/claim", async (req, reply) => guard(async () => {
    const { person } = await me(req);
    const member = await memberOf(req);
    if (!member) return reply.code(401).send({ error: "sign_in_to_claim" });
    const ok = await d.tabs.claimAsMember(person.id, member.id);
    return ok ? { ok: true } : reply.code(409).send({ error: "nothing_to_claim_or_already_claimed" });
  }, reply));

  // ---- staff ------------------------------------------------------------------------------

  const staff = { preHandler: d.needs("wallet.spend") };

  app.get<{ Querystring: { outlet?: string } }>("/api/tabs", staff, async (req) => {
    const r = await d.db.query(
      `SELECT t.id, t.spot, t.code, t.outlet_id, t.released_at, t.bill_requested, t.waiter_paged, t.paged_kind, t.paged_at, t.page_acked_at, t.opened_at,
              (SELECT count(*) FROM tab_participants p WHERE p.tab_id=t.id AND p.left_at IS NULL)::int AS people
       FROM tabs t WHERE t.merchant_id=$1 AND t.status='open' AND ($2::text IS NULL OR t.outlet_id=$2) ORDER BY t.opened_at`, [d.merchantId, req.query.outlet ?? null]);
    const out = [];
    for (const t of r.rows) { const v = (await d.tabs.view(t.id, "")) as { totals: { totalCents: number; paidCents: number; remainingCents: number }; paymentLocked: boolean }; out.push({ id: t.id, spot: t.spot, code: t.code, outletId: t.outlet_id, people: t.people, released: !!t.released_at, billRequested: t.bill_requested, waiterPaged: t.waiter_paged, pagedKind: t.paged_kind, pagedAt: t.paged_at, pageAcknowledged: !!t.page_acked_at, openedAt: t.opened_at, ...v.totals, locked: v.paymentLocked }); }
    return { tabs: out };
  });

  app.get<{ Params: { id: string } }>("/api/tabs/:id", staff, async (req, reply) => guard(() => d.tabs.view(req.params.id, ""), reply));

  /** The waiter releases payment for the table. A round ordered after this starts locked again. */
  app.post<{ Params: { id: string } }>("/api/tabs/:id/release", staff, async (req, reply) => guard(async () => {
    await d.tabs.release_(req.params.id);
    await audit(d.db, d.merchantId, req.staff!.id, "tab.release", { tab: req.params.id });
    return { ok: true };
  }, reply));

  app.post<{ Params: { id: string } }>("/api/tabs/:id/ack-page", staff, async (req, reply) => guard(async () => ({ ok: await d.tabs.acknowledgePage(req.params.id) }), reply));

  app.post<{ Params: { id: string } }>("/api/tabs/:id/reset-page", staff, async (req, reply) => guard(async () => {
    await d.tabs.resetPage(req.params.id);
    await audit(d.db, d.merchantId, req.staff!.id, "tab.reset_page", { tab: req.params.id });
    return { ok: true };
  }, reply));

  /** Cash at the counter is a first-class tab payment: the recorder's identity and the time are kept, and the payer is the person who paid. */
  app.post<{ Params: { id: string }; Body: QuoteParams & { participantId?: string; idempotencyKey?: string } }>("/api/tabs/:id/payments", staff, async (req, reply) => guard(async () => {
    const b = req.body ?? ({} as never);
    const s = await d.tabs.snapshot(req.params.id);
    const payer = s.people.find((p) => p.id === b.participantId) ?? s.people.find((p) => p.id === s.tab.host_id) ?? s.people[0];
    if (!payer) return reply.code(400).send({ error: "nobody_on_this_tab" });
    const q = (await d.tabs.quote(req.params.id, payer.id, { mode: b.mode, forParticipantId: b.forParticipantId, round: b.round, people: b.people, amountCents: b.amountCents })) as { quoteId: string };
    const r = await d.tabs.pay({ tabId: req.params.id, payerId: payer.id, quoteId: q.quoteId, method: "cash", idempotencyKey: String(b.idempotencyKey ?? `staff-${q.quoteId.slice(0, 8)}-${Date.now()}`), asStaff: true, staffId: req.staff!.id });
    await audit(d.db, d.merchantId, req.staff!.id, "tab.cash_payment", { tab: req.params.id, payer: payer.id, amountCents: r.amountCents });
    return r;
  }, reply));

  /** Open a bar tab: a tab with no table, opened by code. Tell the customers the code. */
  app.post<{ Body: { outletId?: string } }>("/api/tabs", staff, async (req, reply) => guard(async () => {
    const outlets = await d.outletIds();
    const outletId = req.body?.outletId && outlets.includes(req.body.outletId) ? req.body.outletId : outlets[0] ?? "";
    if (!(await d.tabs.outletSettings(outletId)).tabService) return reply.code(400).send({ error: "this_outlet_has_no_tabs" });
    const r = await d.tabs.openBar(outletId);
    await audit(d.db, d.merchantId, req.staff!.id, "tab.open_bar", { tab: r.tabId, outletId });
    return r;
  }, reply));

  /** A waiter adds items to a tab: they carry the Staff chip and are Unclaimed until paid for or claimed by the Host. */
  app.post<{ Params: { id: string }; Body: { items?: Array<{ productId?: string; qty?: number }> } }>("/api/tabs/:id/items", staff, async (req, reply) => guard(async () => {
    const items = (Array.isArray(req.body?.items) ? req.body!.items! : []).map((i) => ({ productId: String(i?.productId ?? ""), qty: Number(i?.qty) }));
    if (!items.length) return reply.code(400).send({ error: "items_required" });
    const r = await d.tabs.addStaffItems(req.params.id, items);
    await audit(d.db, d.merchantId, req.staff!.id, "tab.staff_items", { tab: req.params.id, orderId: r.orderId });
    return r;
  }, reply));

  /** The Host takes the staff-added items nobody has paid for onto their own share. */
  app.post("/api/shop/tab/claim-staff-items", async (req, reply) => guard(async () => {
    const { person, tabId } = await me(req);
    return { moved: await d.tabs.claimStaffItems(tabId, person.id) };
  }, reply));

  /** A customer chose "pay at the counter": staff confirm they have been paid. */
  app.post<{ Params: { id: string } }>("/api/tabs/payments/:id/confirm", staff, async (req, reply) => guard(async () => {
    const r = await d.tabs.confirmCash(req.params.id, req.staff!.id);
    if (r === "not_found") return reply.code(404).send({ error: "payment_not_found" });
    if (r === "not_waiting") return reply.code(409).send({ error: "not_waiting_to_be_confirmed" });
    await audit(d.db, d.merchantId, req.staff!.id, "tab.payment_confirmed", { payment: req.params.id });
    return { ok: true };
  }, reply));

  /** Payments whose outcome is not known, with amount, party, reference and age, for staff to resolve from evidence (Addendum 4.3). */
  app.get("/api/tabs/reconciliation", staff, async () => {
    const r = await d.db.query(
      `SELECT p.id, p.tab_id, p.amount_cents, p.method, p.provider_ref, p.created_at, t.spot, pp.display_name AS payer
       FROM tab_payments p JOIN tabs t ON t.id=p.tab_id LEFT JOIN tab_participants pp ON pp.id=p.payer_id
       WHERE t.merchant_id=$1 AND p.status='unknown' ORDER BY p.created_at`, [d.merchantId]);
    return { payments: r.rows.map((x) => ({ id: x.id, tabId: x.tab_id, table: x.spot, party: x.payer, amountCents: x.amount_cents, method: x.method, providerRef: x.provider_ref, ageSeconds: Math.round((Date.now() - new Date(x.created_at).getTime()) / 1000) })) };
  });

  app.post<{ Params: { id: string }; Body: { outcome?: string; evidence?: string } }>("/api/tabs/payments/:id/resolve", staff, async (req, reply) => guard(async () => {
    const outcome = req.body?.outcome;
    const evidence = String(req.body?.evidence ?? "").trim();
    if ((outcome !== "completed" && outcome !== "rejected") || evidence.length < 3) return reply.code(400).send({ error: "outcome is completed or rejected, with the evidence you checked" });
    const p = (await d.db.query("SELECT status FROM tab_payments WHERE id=$1 AND tab_id IN (SELECT id FROM tabs WHERE merchant_id=$2)", [req.params.id, d.merchantId])).rows[0];
    if (!p) return reply.code(404).send({ error: "payment_not_found" });
    if (p.status !== "unknown") return reply.code(409).send({ error: "not_unknown" });
    await d.db.query("UPDATE tab_payments SET note=$2, staff_id=$3 WHERE id=$1", [req.params.id, evidence.slice(0, 300), req.staff!.id]);
    if (outcome === "completed") await d.tabs.complete(req.params.id); else await d.tabs.release(req.params.id, "rejected", evidence);
    await audit(d.db, d.merchantId, req.staff!.id, "tab.payment_resolved", { payment: req.params.id, outcome, evidence });
    return { ok: true };
  }, reply));

  /** While an attempt's outcome is unknown, staff may record a manual payment for the same share. The attempt is flagged, and if it later succeeds that raises a duplicate-payment exception. */
  app.post<{ Params: { id: string }; Body: { reference?: string } }>("/api/tabs/payments/:id/manual", staff, async (req, reply) => guard(async () => {
    const id = await d.tabs.manualForUnknown(req.params.id, req.staff!.id, String(req.body?.reference ?? ""));
    await audit(d.db, d.merchantId, req.staff!.id, "tab.manual_for_unknown", { unknown: req.params.id, manual: id });
    return { ok: true, manualPaymentId: id };
  }, reply));

  const refunds = { preHandler: d.needs("wallet.refund") };

  /** What the provider says about an attempt (a verified webhook, or staff reading the provider's dashboard). Managers and owners only. */
  app.post<{ Params: { id: string }; Body: { outcome?: string; providerRef?: string } }>("/api/tabs/payments/:id/provider-outcome", refunds, async (req, reply) => guard(async () => {
    const outcome = req.body?.outcome;
    if (outcome !== "succeeded" && outcome !== "failed") return reply.code(400).send({ error: "outcome is succeeded or failed" });
    const r = await d.tabs.providerOutcome(req.params.id, outcome, req.body?.providerRef);
    await audit(d.db, d.merchantId, req.staff!.id, "tab.provider_outcome", { payment: req.params.id, outcome, result: r.result });
    return r;
  }, reply));

  app.get("/api/tabs/exceptions", staff, async () => {
    const r = await d.db.query(
      `SELECT e.*, t.spot FROM tab_exceptions e JOIN tabs t ON t.id=e.tab_id WHERE t.merchant_id=$1 AND e.status='open' ORDER BY e.created_at`, [d.merchantId]);
    return { exceptions: r.rows.map((x) => ({ id: x.id, kind: x.kind, tabId: x.tab_id, table: x.spot, paymentId: x.payment_id, relatedPaymentId: x.related_payment_id, amountCents: x.amount_cents, providerRef: x.provider_ref, detail: x.detail, at: x.created_at })) };
  });

  app.post<{ Params: { id: string }; Body: { resolution?: string } }>("/api/tabs/exceptions/:id/resolve", refunds, async (req, reply) => {
    const note = String(req.body?.resolution ?? "").trim();
    if (note.length < 3) return reply.code(400).send({ error: "say_how_it_was_resolved" });
    const r = await d.db.query("UPDATE tab_exceptions SET status='resolved', resolved_at=now(), resolved_by=$2, resolution=$3 WHERE id=$1 AND status='open' AND tab_id IN (SELECT id FROM tabs WHERE merchant_id=$4) RETURNING id", [req.params.id, req.staff!.id, note.slice(0, 300), d.merchantId]);
    if (!r.rowCount) return reply.code(404).send({ error: "exception_not_found" });
    await audit(d.db, d.merchantId, req.staff!.id, "tab.exception_resolved", { exception: req.params.id, note });
    return { ok: true };
  });

  /** A refund of a completed payment, up to what it still has to give back. Rewards it earned are reversed as compensating entries. */
  app.post<{ Params: { id: string }; Body: { amountCents?: number; reason?: string } }>("/api/tabs/payments/:id/refund", refunds, async (req, reply) => guard(async () => {
    const r = await d.tabs.refundPayment(req.params.id, Number(req.body?.amountCents), String(req.body?.reason ?? ""), req.staff!.id);
    await audit(d.db, d.merchantId, req.staff!.id, "tab.refund", { payment: req.params.id, amountCents: req.body?.amountCents, reversedPoints: r.reversedPoints });
    return r;
  }, reply));

  /** Closing a tab that is not fully paid needs staff, with the reason logged. It is never closed or charged automatically. */
  app.post<{ Params: { id: string }; Body: { reason?: string } }>("/api/tabs/:id/close", staff, async (req, reply) => guard(async () => {
    const reason = String(req.body?.reason ?? "").trim();
    if (reason.length < 3) return reply.code(400).send({ error: "a_reason_is_required" });
    if (!(await d.tabs.closeTab(req.params.id, reason))) return reply.code(404).send({ error: "no_open_tab" });
    await audit(d.db, d.merchantId, req.staff!.id, "tab.close", { tab: req.params.id, reason });
    return { ok: true };
  }, reply));

  /** Move the whole tab to another table. The old table, the new one, who and when are kept in the audit log and on each round's order. */
  app.post<{ Params: { id: string }; Body: { spot?: string } }>("/api/tabs/:id/move", staff, async (req, reply) => guard(async () => {
    const r = await d.tabs.moveTable(req.params.id, String(req.body?.spot ?? ""));
    await audit(d.db, d.merchantId, req.staff!.id, "tab.move", { tab: req.params.id, from: r.from, to: r.to });
    return r;
  }, reply));

  // ---- settings ---------------------------------------------------------------------------

  app.get<{ Params: { id: string } }>("/api/outlets/:id/tab-settings", { preHandler: d.needs("device.manage") }, async (req) => d.tabs.outletSettings(req.params.id));
  app.put<{ Params: { id: string }; Body: { tabService?: boolean; allocation?: string } }>("/api/outlets/:id/tab-settings", { preHandler: d.needs("device.manage") }, async (req, reply) => guard(async () => {
    if (!(await d.outletIds()).includes(req.params.id)) return reply.code(404).send({ error: "outlet_not_found" });
    await d.tabs.saveOutletSettings(req.params.id, req.body ?? {});
    await audit(d.db, d.merchantId, req.staff!.id, "outlet.tab_settings", { outlet: req.params.id, ...(req.body ?? {}) });
    return d.tabs.outletSettings(req.params.id);
  }, reply));
}
