/**
 * Create the first staff account (or any later one) straight from the terminal:
 *   DATABASE_URL=... npx tsx src/cli.ts create-staff <code> <name> <cashier|manager|owner> <pin> [phone]
 *   DATABASE_URL=... npx tsx src/cli.ts staff-phone <code> <phone|none>
 * (phone is the number that person signs in with, with its country code, e.g. +6591234567)
 *   DATABASE_URL=... npx tsx src/cli.ts enrollment-code [OUTLET-ID] [testing|reviewer]
 *   DATABASE_URL=... npx tsx src/cli.ts revoke-enrollment-codes OUTLET-ID
 *   DATABASE_URL=... npx tsx src/cli.ts set-device-limit <number|none>   (the licence: how many devices this shop may connect; set by Rezein)
 *   DATABASE_URL=... SECRETS_KEY=... MAILBOX_PASSWORD=... npx tsx src/cli.ts add-mailbox "<name>" <imap-server> <email-address> [port]
 *   DATABASE_URL=... SECRETS_KEY=... OUTLOOK_CLIENT_ID=... npx tsx src/cli.ts add-outlook-mailbox "<name>" <email-address>
 *     (an Outlook.com mailbox: prints a code; the mailbox's owner types it at microsoft.com/devicelogin and signs in. No password is typed here.)
 *   DATABASE_URL=... npx tsx src/cli.ts list-mailboxes
 *   DATABASE_URL=... npx tsx src/cli.ts remove-mailbox <id>
 * (A PayNow alert mailbox is one WE set up, or one a merchant gives us on their own domain for PayNow alerts only. Merchants never enter a mailbox password.)
 * (OUTLET-ID is the short code from Manager > Outlets; left out, the tablet joins the original outlet)
 * prints a one-time code for the very first device. Later codes come from a manager on an enrolled device.
 *
 * Several merchants on one server (tenants.ts):
 *   DATABASE_URL=... npx tsx src/cli.ts add-merchant <id> "<name>" <FIRST-OUTLET-CODE> <web-address> [fastServe|restaurant|delivery]
 *   DATABASE_URL=... npx tsx src/cli.ts list-merchants
 * Every other command works on the server's first merchant unless MERCHANT=<id> is set, e.g.
 *   DATABASE_URL=... MERCHANT=soi19 npx tsx src/cli.ts create-staff OWN "Owner Name" owner <pin>
 *   DATABASE_URL=... MERCHANT=soi19 npx tsx src/cli.ts enrollment-code
 *   DATABASE_URL=... MERCHANT=soi19 npx tsx src/cli.ts import-rewardly MBER=<rewardly outlet id> METRO=<id> [--apply]
 */
import { PRESETS } from "@pos/core";
import { createStaff, setStaffPhone, type Role } from "./auth.js";
import { activeDevices, createEnrollmentCode, deviceLimit, revokeEnrollmentCodes, setDeviceLimit } from "./devices.js";
import { createPool, migrate } from "./db/pool.js";
import { ensureDefaultOutlet } from "./tenant.js";
import { getMerchant, listMerchants, saveMerchant } from "./tenants.js";

const [cmd, code, name, role, pin] = process.argv.slice(2);
const extra = process.argv.slice(3);
const usage = () => {
  console.error("usage: DATABASE_URL=... tsx src/cli.ts set-device-limit <number|none>\n       DATABASE_URL=... tsx src/cli.ts create-staff <code> <name> <cashier|manager|owner> <pin> [phone]\n       DATABASE_URL=... tsx src/cli.ts staff-phone <code> <phone|none>\n       DATABASE_URL=... tsx src/cli.ts enrollment-code");
  process.exit(1);
};
if (!process.env.DATABASE_URL) usage();
const mode = (process.env.POS_MODE ?? "fastServe") as keyof typeof PRESETS;
const FIRST = "bailey-patch";
const db = createPool(process.env.DATABASE_URL!);
await migrate(db);
// Which merchant the command is for: the server's first one, or MERCHANT=<id> for another (it must have been added).
const chosen = process.env.MERCHANT?.trim() && process.env.MERCHANT.trim() !== FIRST ? await getMerchant(db, process.env.MERCHANT.trim()) : null;
if (process.env.MERCHANT?.trim() && process.env.MERCHANT.trim() !== FIRST && !chosen) { console.error(`No merchant "${process.env.MERCHANT}". See: list-merchants`); await db.end(); process.exit(1); }
const config = chosen ? PRESETS[chosen.mode](chosen.id, chosen.name, chosen.outletName) : PRESETS[mode](FIRST, "Bailey & Patch", "Enabling Village");
await ensureDefaultOutlet(db, config.businessId, config.outletName, config.outletName);
const phoneSaid = (r: "ok" | "invalid" | "taken" | "unknown", who: string, phone: string | null) =>
  r === "ok" ? (phone ? `${who} now signs in with ${phone}` : `${who} no longer has a sign-in phone number`) : r === "taken" ? `that number already belongs to someone else: ${who} was left without it` : r === "invalid" ? "that is not a phone number: give it with the country code, like +6591234567" : `no staff member has the code ${who}`;
if (cmd === "add-merchant") {
  // code = id, name = name, role = first outlet's code, pin = its own web address or "-" for none, then the mode and the currency
  const own = pin === "-" ? "" : pin;
  const currency = (process.argv[8] ?? "sgd").toLowerCase();
  const problems = code && name && role && pin ? await saveMerchant(db, { id: code, name, outletName: role, host: own, mode: process.argv[7], currency }, FIRST) : ["usage: add-merchant <id> \"<name>\" <FIRST-OUTLET-CODE> <own-web-address or -> [fastServe|restaurant|delivery] [sgd|myr|...]"];
  if (problems.length) console.error(`not added: ${problems.join("; ")}`);
  else {
    await ensureDefaultOutlet(db, code!, role!, role!);
    console.log(`added merchant "${name}" (${code}) at /${currency}/${code}${own ? ` and ${own}` : ""}, first outlet ${role} (/${currency}/${code}/${role!.toLowerCase()}).`);
    console.log(`Next: ${own ? `point ${own} at this server, then ` : ""}make its owner and its first device:`);
    console.log(`  MERCHANT=${code} npx tsx src/cli.ts create-staff OWN "Owner Name" owner <pin>`);
    console.log(`  MERCHANT=${code} npx tsx src/cli.ts enrollment-code`);
    console.log("The server starts the new merchant by itself within a minute.");
  }
} else if (cmd === "list-merchants") {
  console.log(`${FIRST}  (this server's first merchant: every address not listed below)`);
  for (const m of await listMerchants(db)) console.log(`${m.id}  "${m.name}"  /${m.currency}/${m.id}${m.host ? `  ${m.host}` : ""}  ${m.mode}  first outlet ${m.outletName}${m.active ? "" : "  (switched off)"}`);
} else if (cmd === "set-device-limit" && code) {
  const n = code === "none" ? null : Number(code);
  if (n !== null && (!Number.isInteger(n) || n < 1)) usage();
  await setDeviceLimit(db, config.businessId, n);
  console.log(`device limit: ${(await deviceLimit(db, config.businessId)) ?? "none"} · devices connected now: ${await activeDevices(db, config.businessId)}`);
} else if (cmd === "create-staff" && code && name && role && pin) {
  const s = await createStaff(db, { merchantId: config.businessId, code, name, role: role as Role, pin });
  console.log(`created ${s.role} ${s.name} (${s.code})`);
  const phone = process.argv[7];
  if (phone) console.log(phoneSaid(await setStaffPhone(db, config.businessId, s.code, phone), s.code, phone));
} else if (cmd === "staff-phone" && code && name) {
  // code = the staff code, name = the phone number, or "none" to take it away
  const phone = name.toLowerCase() === "none" ? null : name;
  console.log(phoneSaid(await setStaffPhone(db, config.businessId, code, phone), code, phone));
} else if (cmd === "enrollment-code") {
  const testing = extra.includes("testing");
  const reviewer = extra.includes("reviewer");
  const outletId = extra.find((x) => x !== "testing" && x !== "reviewer") ?? config.outletName;
  const known = (await db.query("SELECT 1 FROM outlets WHERE merchant_id=$1 AND id=$2 AND active", [config.businessId, outletId])).rowCount;
  if (!known) {
    console.error(`No open outlet "${outletId}". Add it first under Manager > Outlets.`);
    await db.end();
    process.exit(1);
  }
  const c = await createEnrollmentCode(db, { merchantId: config.businessId, outletId, createdBy: null, testing, reviewer });
  console.log(`for outlet: ${outletId}`);
  console.log(`enrollment code: ${c.code}  (${c.maxUses === 1 ? "one use" : `${c.maxUses} devices`}, expires ${c.expiresAt.toISOString()})`);
} else if (cmd === "add-mailbox" && code && name && role) {
  // code = name of the mailbox, name = the IMAP server, role = its email address, pin = port (default 993). The password comes from the environment, never from the command line.
  const { addMailbox } = await import("./mailboxes.js");
  const m = await addMailbox(db, config.businessId, { label: code, kind: "imap", host: name, port: pin ? Number(pin) : 993, username: role, password: process.env.MAILBOX_PASSWORD });
  console.log(`added mailbox ${m.label} <${m.username}> (id ${m.id}). Merchants point their bank alerts at ${m.username} and choose it in Settings, PayNow.`);
} else if (cmd === "add-outlook-mailbox" && code && name) {
  // code = a name for the mailbox, name = its email address
  const { addMailbox, openMailbox, plainProblem } = await import("./mailboxes.js");
  const { awaitApproval, outlookSettings, startDeviceCode } = await import("./outlookMailbox.js");
  const s = outlookSettings(process.env);
  if (!s) console.error("OUTLOOK_CLIENT_ID is not set. It is the id of Rezein's app registration with Microsoft (personal accounts, public client flows, IMAP.AccessAsUser.All).");
  else {
    try {
      const d = await startDeviceCode(s);
      console.log(`\nOn any phone or computer, open  ${d.verificationUri}\nand type this code:  ${d.userCode}\nThen sign in as ${name} and approve. The code lasts ${Math.round(d.expiresInSeconds / 60)} minutes.\n\nWaiting for the approval...`);
      const refreshToken = await awaitApproval(s, d);
      const m = await addMailbox(db, config.businessId, { label: code, kind: "outlook", username: name, outlook: { ...s, refreshToken } });
      console.log(`Approved. Added mailbox "${m.label}" (${m.username}), id ${m.id}.`);
      // Prove it can actually be read before anyone relies on it.
      try {
        const box = await openMailbox(db, config.businessId, m.id);
        const got = await box!.fetch({ sender: "@", afterMs: Date.now() - 24 * 3_600_000 });
        console.log(`Read the mailbox: ${got.length} message(s) in the last day. It is ready; choose it under PayNow settings.`);
      } catch (e) {
        console.error(`Microsoft approved the sign-in, but the mailbox could not be read: ${plainProblem(e)}\nThe mailbox is saved. If this keeps failing, the mail server or permission may differ for this account: try OUTLOOK_IMAP_HOST=imap-mail.outlook.com, or OUTLOOK_IMAP_SCOPE="https://graph.microsoft.com/IMAP.AccessAsUser.All offline_access", remove this mailbox and add it again.`);
      }
    } catch (e) {
      console.error(`Not added: ${(e as Error).message}`);
    }
  }
} else if (cmd === "list-mailboxes") {
  const { listMailboxes } = await import("./mailboxes.js");
  for (const m of await listMailboxes(db, config.businessId)) console.log(`${m.id}  ${m.label}  <${m.username}>  ${m.host ?? "gmail"}  ${m.lastError ? `problem: ${m.lastError}` : m.lastOkAt ? "working" : "not tested yet"}`);
} else if (cmd === "remove-mailbox" && code) {
  const { removeMailbox } = await import("./mailboxes.js");
  console.log((await removeMailbox(db, config.businessId, code)) ? "removed" : "no such mailbox");
} else if (cmd === "add-sample-bowl") {
  // A build-your-own bowl to try the builder with (kiosk, phone shop and till). Placeholder choices: see sampleBowl.ts.
  const { addSampleBowl, SAMPLE_BOWL } = await import("./sampleBowl.js");
  const problems = await addSampleBowl(db, config.businessId);
  console.log(problems.length ? `not added: ${problems.join("; ")}` : `added "${SAMPLE_BOWL.name}" in the category "${SAMPLE_BOWL.category}". Take it off again with: remove-sample-bowl`);
} else if (cmd === "add-sample-split") {
  // A pizza (toppings on a half) and a cake (a flavour per slice) to try split modifiers with. Placeholder names and prices: see sampleBowl.ts.
  const { addSampleSplit, SAMPLE_SPLIT } = await import("./sampleBowl.js");
  const problems = await addSampleSplit(db, config.businessId);
  console.log(problems.length ? `not added: ${problems.join("; ")}` : `added ${SAMPLE_SPLIT.map((p) => `"${p.name}"`).join(" and ")} in the category "Sample". Take them off again with: remove-sample-split`);
} else if (cmd === "remove-sample-split") {
  const { removeSampleSplit } = await import("./sampleBowl.js");
  console.log(`removed ${await removeSampleSplit(db, config.businessId)} sample item(s)`);
} else if (cmd === "remove-sample-bowl") {
  const { removeSampleBowl } = await import("./sampleBowl.js");
  console.log((await removeSampleBowl(db, config.businessId)) ? "removed the sample bowl" : "there was no sample bowl");
} else if (cmd === "import-rewardly") {
  // import-rewardly MBER=<rewardly outlet id> [METRO=<id> ...] [--apply]: the merchant's menu from its Rewardly ordering page (rewardly.ts).
  const { applyRewardlyPlan, fetchRewardlyMenu, planFromRewardly, REWARDLY_IMAGE } = await import("./rewardly.js");
  const { PgCatalogStore } = await import("./catalog.js");
  // Each outlet as CODE=<rewardly outlet id>, or CODE=<id>:<name> to name an outlet that is made by this.
  const pairs = process.argv.slice(3).filter((a, i, all) => a.includes("=") && all[i - 1] !== "--only").map((a) => { const [k, v = ""] = a.split("="); const [id, ...name] = v.split(":"); return { outlet: k!.trim().toUpperCase(), id: id!.trim(), name: name.join(":").trim() || k!.trim().toUpperCase() }; });
  if (!pairs.length) { console.error("usage: MERCHANT=<id> npx tsx src/cli.ts import-rewardly <OUTLET>=<rewardly outlet id>[:<name>] [<OUTLET>=<id>[:<name>] ...] [--same-menu] [--only <Category>=<OUTLET>,...] [--apply]"); await db.end(); process.exit(1); }
  const store = new PgCatalogStore(db, config.businessId);
  // A merchant added a moment ago has no menu yet (the server makes its empty one when it starts it, within a minute): make it here.
  if (chosen) { const { emptyCatalog } = await import("./tenants.js"); await store.ensureSeeded(emptyCatalog()); }
  const menus = [];
  for (const p of pairs) menus.push({ outlet: p.outlet, menu: await fetchRewardlyMenu(p.id) });
  // --same-menu: every outlet sells everything; --only <Category>=<OUTLET>[,<OUTLET>]: that category at those outlets only.
  const onlyAt: Record<string, string[]> = {};
  process.argv.forEach((a, i) => { if (a === "--only" && process.argv[i + 1]?.includes("=")) { const [c, outs = ""] = process.argv[i + 1]!.split("="); onlyAt[c!.trim()] = outs.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean); } });
  const plan = planFromRewardly(menus, await store.load(), { sameMenu: process.argv.includes("--same-menu"), onlyAt });
  const by = new Map<string, number>(); for (const p of plan.products) by.set(p.category, (by.get(p.category) ?? 0) + 1);
  console.log(`${config.name}: ${plan.products.length} items from Rewardly`);
  for (const [c, n] of by) console.log(`  ${c}: ${n}`);
  for (const p of pairs) { const not = plan.products.filter((x) => !x.outlets.includes(p.outlet)); console.log(`  ${p.outlet} sells ${plan.products.length - not.length}; switched off there: ${not.map((x) => x.name).join(", ") || "none"}`); }
  console.log(`  takeaway price differs on ${plan.products.filter((p) => p.takeCents !== undefined && p.takeCents !== p.dineCents).length} items; not sold for takeaway: ${plan.products.filter((p) => p.takeCents === undefined).map((p) => p.name).join(", ") || "none"}`);
  console.log(`  items with options: ${plan.products.filter((p) => p.options.length).length}; with a photo: ${plan.products.filter((p) => p.imageId).length}`);
  for (const n of plan.notes) console.log(`  note: ${n}`);
  if (!process.argv.includes("--apply")) console.log("Nothing was changed. Run again with --apply to load it.");
  else {
    const getImage = async (id: string) => { const r = await fetch(REWARDLY_IMAGE(id)); return r.ok ? Buffer.from(await r.arrayBuffer()) : null; };
    const said = await applyRewardlyPlan(db, config.businessId, store, plan, { outletNames: Object.fromEntries(pairs.map((p) => [p.outlet, p.name])), getImage });
    console.log(`Done: ${said.join("; ")}.`);
  }
} else if (cmd === "revoke-enrollment-codes" && code) {
  console.log(`ended ${await revokeEnrollmentCodes(db, config.businessId, code)} open code(s) for outlet ${code}`);
} else usage();
await db.end();
