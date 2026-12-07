import { createConnection } from "node:net";

/**
 * Delivers queued print jobs to network printers. This is the reference for what the hub app does:
 * claim jobs with the device token, write the bytes to the printer's raw port (usually 9100), and
 * report done or failed. The server keeps the jobs and retries, so a printer that is off or out of
 * paper loses nothing.
 *
 * Handshake (TengSern, 1 Dec 2026): a ticket is printed only when the printer says so. For a job that asks for it, the agent first
 * asks the printer whether it is ready (cover closed, paper in), then sends the ticket followed by a status request the printer answers
 * only once it has worked through the ticket. That answer is the handshake. No answer means "unconfirmed": the server then asks the
 * cashier. A printer with its cover open or no paper is reported at once, with nothing sent to it.
 */
export interface AgentJob {
  id: string;
  docType: string;
  attempt: number;
  /** `via`: how the printer is reached. This agent reaches network printers; USB and Bluetooth ones need the Android hub they are attached to. */
  printer: { id: string; name: string; host: string; port: number; via?: "network" | "usb" | "bluetooth" };
  /** Wait for the printer to confirm the ticket. */
  handshake?: boolean;
  payloadBase64: string;
}

/** A sender that says nothing back is taken at its word, as before handshakes; one that reports `acknowledged` is the handshake. */
export type Sender = (host: string, port: number, bytes: Buffer, opts?: { handshake?: boolean; ackMs?: number }) => Promise<void | { acknowledged: boolean }>;

/** The printer answered, and cannot print until a person does something (cover open, no paper). Nothing was sent to it. */
export class PrinterNotReady extends Error {
  needsPerson = true;
}
/** "Are you ready?": DLE EOT 2 (cover, stopped for paper) and DLE EOT 4 (paper sensor). Answered at once by a printer that can. */
export const ASK_READY = Buffer.from([0x10, 0x04, 0x02, 0x10, 0x04, 0x04]);
/** "Tell me when you get here": GS r 1, placed after the ticket, so its answer means the printer has worked through the ticket. */
export const ASK_DONE = Buffer.from([0x1d, 0x72, 0x01]);
/** What a ready-check answer means, or null when the printer is ready. */
export function notReady(offline: number | undefined, paper: number | undefined): string | null {
  if (offline !== undefined && offline & 0x04) return "the printer's cover is open";
  if ((offline !== undefined && offline & 0x20) || (paper !== undefined && (paper & 0x60) === 0x60)) return "the printer is out of paper";
  return null;
}

/** A failure after the connection was made: the printer may already have received the job. */
export class AmbiguousDelivery extends Error {
  ambiguous = true;
}

export const sendRaw: Sender = (host, port, bytes, opts = {}) =>
  new Promise((resolve, reject) => {
    let connected = false;
    let settled = false;
    const ok = (v: void | { acknowledged: boolean }) => { if (!settled) { settled = true; resolve(v); } };
    const fail = (e: Error) => { if (!settled) { settled = true; reject(e instanceof PrinterNotReady ? e : connected ? Object.assign(new AmbiguousDelivery(e.message)) : e); } };
    const sock = createConnection({ host, port, timeout: 5000 });
    sock.once("timeout", () => sock.destroy(new Error(`timed out talking to ${host}:${port}`)));
    sock.once("error", fail);
    if (!opts.handshake) {
      sock.once("connect", () => { connected = true; sock.end(bytes); });
      sock.once("close", (hadError) => !hadError && ok());
      return;
    }
    // With a handshake: is the printer ready, then the ticket, then wait for the printer to say it has worked through it.
    const got: number[] = [];
    let phase: "ready" | "printing" = "ready";
    let timer: NodeJS.Timeout | undefined;
    const print = (talks: boolean) => {
      phase = "printing";
      connected = true; // from here the printer may have the ticket
      got.length = 0;
      if (!talks) { sock.end(bytes); return; } // a printer that answers nothing cannot confirm anything
      sock.write(Buffer.concat([bytes, ASK_DONE]));
      // Long tickets take longer to print: 15 seconds, and one more for every 2,000 bytes, up to a minute.
      timer = setTimeout(() => { sock.destroy(); ok({ acknowledged: false }); }, opts.ackMs ?? Math.min(60_000, 15_000 + Math.floor(bytes.length / 2000) * 1000));
    };
    sock.once("connect", () => {
      sock.setTimeout(0);
      sock.write(ASK_READY);
      timer = setTimeout(() => print(false), 800);
    });
    sock.on("data", (d: Buffer) => {
      got.push(...d);
      if (phase === "ready" && got.length >= 2) {
        clearTimeout(timer);
        const why = notReady(got[0], got[1]);
        if (why) { sock.destroy(); fail(new PrinterNotReady(why)); return; }
        print(true);
      } else if (phase === "printing" && got.length >= 1) {
        clearTimeout(timer);
        sock.end();
        ok({ acknowledged: true });
      }
    });
    // Hung up before the ticket was sent: nothing printed, safe to try again. After it: the ticket went, unconfirmed.
    sock.once("close", () => { clearTimeout(timer); if (phase === "ready") fail(new Error(`${host}:${port} closed the connection`)); else ok({ acknowledged: false }); });
  });

export interface AgentOptions {
  baseUrl: string;
  deviceToken: string;
  send?: Sender;
}

/**
 * Tell the server how a job went. If this call is lost after a successful print, the lease runs out
 * and the job is parked as "unconfirmed" (never reprinted on its own), so it is retried and any final failure is shouted about.
 */
async function report(baseUrl: string, token: string, jobId: string, outcome: "done" | "failed", error?: string, ambiguous = false, extra: { acknowledged?: boolean; needsPerson?: boolean } = {}): Promise<void> {
  const body = outcome === "failed" ? JSON.stringify({ error: error ?? "unknown error", ...(ambiguous ? { ambiguous: true } : {}), ...(extra.needsPerson ? { needsPerson: true } : {}) })
    : extra.acknowledged !== undefined ? JSON.stringify({ acknowledged: extra.acknowledged }) : undefined;
  const headers: Record<string, string> = { "x-device-token": token, ...(body ? { "content-type": "application/json" } : {}) };
  let last = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`${baseUrl}/api/print/jobs/${jobId}/${outcome}`, { method: "POST", headers, body });
      if (res.ok) return;
      last = `HTTP ${res.status}`;
      if (res.status === 404) return; // the server no longer has it leased: nothing to report
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 200 * attempt));
  }
  console.error(`print agent: could not report job ${jobId} as ${outcome} (${last}). It may print again.`);
}

/** One pass: claim, deliver each job in order, report. Returns how many were delivered. */
export async function runAgentOnce({ baseUrl, deviceToken, send = sendRaw }: AgentOptions): Promise<{ delivered: number; failed: number }> {
  const headers = { "content-type": "application/json", "x-device-token": deviceToken };
  const res = await fetch(`${baseUrl}/api/print/claim`, { method: "POST", headers, body: JSON.stringify({ limit: 10 }) });
  if (!res.ok) throw new Error(`claim failed (${res.status})`);
  const { jobs } = (await res.json()) as { jobs: AgentJob[] };
  let delivered = 0;
  let failed = 0;
  // A printer that failed is skipped for the rest of this pass, so its later jobs do not jump the queue.
  const broken = new Set<string>();
  for (const job of jobs) {
    if (broken.has(job.printer.id)) {
      await report(baseUrl, deviceToken, job.id, "failed", "earlier job to this printer failed");
      failed++;
      continue;
    }
    try {
      if (job.printer.via && job.printer.via !== "network") throw new Error(`this print agent reaches network printers only; a ${job.printer.via === "usb" ? "USB" : "Bluetooth"} printer prints through the hub app it is attached to`);
      const r = await send(job.printer.host, job.printer.port, Buffer.from(job.payloadBase64, "base64"), { handshake: job.handshake === true });
      await report(baseUrl, deviceToken, job.id, "done", undefined, false, r && job.handshake ? { acknowledged: r.acknowledged } : {});
      delivered++;
    } catch (err) {
      broken.add(job.printer.id);
      await report(baseUrl, deviceToken, job.id, "failed", err instanceof Error ? err.message : String(err), err instanceof AmbiguousDelivery, { needsPerson: err instanceof PrinterNotReady });
      failed++;
    }
  }
  return { delivered, failed };
}

export function startAgent(opts: AgentOptions, everyMs = 2000): () => void {
  let stopped = false;
  const tick = async () => {
    if (stopped) return;
    try {
      await runAgentOnce(opts);
    } catch (err) {
      console.error("print agent:", err instanceof Error ? err.message : err);
    }
    if (!stopped) timer = setTimeout(() => void tick(), everyMs);
  };
  let timer = setTimeout(() => void tick(), 0);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
