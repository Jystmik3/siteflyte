/*
 * siteflyte-converter: turns a flight the portal has uploaded into its packed web formats.
 *
 *   POST /jobs   signed by the portal (signing.ts, key CONVERTER_KEY) with a JobRequest.
 *                Answers 202 at once; Durable Object `Job` named `<jobId>-<attempt>` runs it
 *                in its own container (converter/container). A job from a portal on another
 *                protocol (version.ts) is refused with 409 and this converter's protocol.
 *   GET /version  open: this build's git revision and protocol, nothing else.
 *                Anything else is 404.
 *
 * The container has no internet. Its only ways out are two names this Worker answers:
 *   http://r2/<key>      R2Gateway: GET, PUT, DELETE on the portal bucket, inside the job's own
 *                        folder and its flight's folder (keys.ts jobPrefixes); GET only for
 *                        the list of the site's flights and their published files (readableKey)
 *   http://portal/claim  PortalGateway: signed here and forwarded to the portal
 * so no key or secret ever enters the container.
 */
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { readBoundedText } from "./http";
import {
  claimIsJobs,
  COULD_NOT_START,
  failedStatus,
  GRACE_MS,
  nextStep,
  parseJob,
  TOOK_TOO_LONG,
  type JobRequest,
} from "./job";
import { flightDirs, jobPrefixes, readableKey, scopeKey } from "./keys";
import { sign, verify } from "./signing";
import { PROTOCOL_HEADER, protocolRefusal, version } from "./version";

interface Env {
  BUCKET: R2Bucket;
  JOBS: DurableObjectNamespace<Job>;
  PORTAL_URL: string;
  CONVERTER_KEY?: string;
  SITEFLYTE_REVISION?: string;
}

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("./index");
      durableNamespaces: "Job";
    }
  }
}

const MAX_JOB_BYTES = 256 * 1024;
const MAX_CLAIM_BYTES = 256 * 1024;
const CLAIM_PATH = "/converter/claim";
const MIN = 60 * 1000;
/** The job time limit: the alarm then fails a job that hasn't finished. */
const LIMIT_MS = 60 * MIN;
/**
 * Only a backstop: the alarm stops the container GRACE_MS after its status is final (it may
 * still be retiring old packs then), or at the deadline. The container gets no requests from
 * here once the job runs, so this has to outlast the limit.
 */
const IDLE_MS = LIMIT_MS + 15 * MIN;
/** How long one start may wait for the container's /health. */
const HEALTH_WAIT_MS = 5 * MIN;
/** Starting is tried again until this long after the job came in, then the job fails. */
const START_WINDOW_MS = 10 * MIN;
const RETRY_START_MS = 30 * 1000;

const text = (body: string, status: number) =>
  new Response(body, { status, headers: { "content-type": "text/plain" } });

/** The most flight folders one listing returns (a site has a few hundred at most). */
const MAX_FLIGHT_DIRS = 5000;

/**
 * http://r2/<key> for the container, scoped to `props.prefixes` (jobPrefixes: its job and flight).
 * Read only, it also gets the list of `props.site`'s flight folders (GET sites/<site>/) and
 * their published files (readableKey): a new flight's heights are compared with the previous one's.
 */
export class R2Gateway extends WorkerEntrypoint<Env, { prefixes: string[]; site: string }> {
  async fetch(req: Request): Promise<Response> {
    let raw: string;
    try {
      raw = decodeURIComponent(new URL(req.url).pathname.slice(1));
    } catch {
      return text("Bad key", 400);
    }
    const { prefixes, site } = this.ctx.props;
    const bucket = this.env.BUCKET;
    if (req.method === "GET" && raw === `sites/${site}/`) {
      const dirs: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await bucket.list({ prefix: raw, delimiter: "/", cursor });
        dirs.push(...flightDirs(site, page.delimitedPrefixes));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor && dirs.length < MAX_FLIGHT_DIRS);
      return Response.json(dirs);
    }
    const key =
      scopeKey(prefixes, raw) ??
      (req.method === "GET" ? readableKey(site, raw) : null);
    if (!key) return text("Forbidden", 403);

    if (req.method === "GET") {
      const obj = await bucket.get(key);
      if (!obj) return text("Not found", 404);
      return new Response(obj.body, {
        headers: {
          "content-length": String(obj.size),
          "content-type":
            obj.httpMetadata?.contentType ?? "application/octet-stream",
        },
      });
    }
    if (req.method === "PUT") {
      // Streamed straight to R2, which needs the length up front.
      const header = req.headers.get("content-length") ?? "";
      if (!/^\d{1,15}$/.test(header))
        return text("Content-Length required", 411);
      const length = Number(header);
      const contentType = req.headers.get("content-type");
      const httpMetadata = contentType ? { contentType } : undefined;
      if (length === 0) {
        await req.body?.cancel();
        await bucket.put(key, "", { httpMetadata });
        return text("ok", 200);
      }
      if (!req.body) return text("Content-Length required", 411);
      const fixed = new FixedLengthStream(length);
      await Promise.all([
        bucket.put(key, fixed.readable, { httpMetadata }),
        req.body.pipeTo(fixed.writable),
      ]);
      return text("ok", 200);
    }
    if (req.method === "DELETE") {
      await bucket.delete(key);
      return new Response(null, { status: 204 });
    }
    return text("Method not allowed", 405);
  }
}

type JobProps = { site: string; jobId: string; attempt: number };

/**
 * http://portal/claim for the container: signs the claim and returns the portal's reply.
 * Scoped to `props` (the container's own job): a claim for any other job is refused.
 */
export class PortalGateway extends WorkerEntrypoint<Env, JobProps> {
  async fetch(req: Request): Promise<Response> {
    if (req.method !== "POST" || new URL(req.url).pathname !== "/claim")
      return text("Not found", 404);
    const key = this.env.CONVERTER_KEY;
    if (!key) return text("The converter has no key", 503);
    const body = await readBoundedText(req, MAX_CLAIM_BYTES);
    if (body instanceof Response) return body;
    let claim: unknown;
    try {
      claim = JSON.parse(body);
    } catch {
      return text("Bad JSON", 400);
    }
    if (!claimIsJobs(claim, this.ctx.props))
      return text("Not this job's claim", 403);
    const url = new URL(CLAIM_PATH, this.env.PORTAL_URL);
    const time = Math.floor(Date.now() / 1000);
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-wdd-time": String(time),
        "x-wdd-sig": await sign(key, time, "POST", url.pathname, body),
      },
      body,
      signal: AbortSignal.timeout(50_000),
    });
    return new Response(res.body, {
      status: res.status,
      headers: {
        "content-type": res.headers.get("content-type") ?? "text/plain",
      },
    });
  }
}

type Stored = {
  job: JobRequest;
  receivedAt: number;
  deadline: number;
  launched: boolean;
  /** When this attempt's status was first seen done or failed (null until then). */
  finalSeenAt: number | null;
};

/**
 * One attempt of one job, with its own container. `start` only records the job and sets an
 * alarm for now, so the portal's POST /jobs is answered at once; the alarm starts the
 * container, waits for /health and POSTs the job to /run. After that it reads status.json
 * every 15 s, pinging the container each time (nextStep in job.ts): GRACE_MS after the status is first seen done or failed it
 * stops the container; when a newer attempt owns the status it stops it at once; at the
 * 60-min deadline it fails the attempt and stops it.
 */
export class Job extends DurableObject<Env> {
  /** "already" if this attempt was started before (the portal retried a slow start). */
  async start(job: JobRequest): Promise<"started" | "already"> {
    const storage = this.ctx.storage;
    if (await storage.get("job")) return "already";
    const now = Date.now();
    await storage.put({
      job,
      receivedAt: now,
      deadline: now + LIMIT_MS,
      launched: false,
      finalSeenAt: null,
    } satisfies Stored);
    await storage.setAlarm(now);
    return "started";
  }

  async alarm(): Promise<void> {
    const s = await this.stored();
    if (!s) return;
    if (!s.launched) return this.launch(s);
    // Once final, the status needn't be read again: only the grace period is left.
    const status = s.finalSeenAt === null ? await this.readStatus(s.job) : null;
    const now = Date.now();
    const next = nextStep(s, status, s.job, now);
    if (next.do === "wait") {
      if (next.finalSeenAt !== s.finalSeenAt)
        await this.ctx.storage.put("finalSeenAt", next.finalSeenAt);
      await this.ctx.storage.setAlarm(next.at);
      await this.ping(); // after the next alarm is set: a hung ping can't end the polling
    } else if (next.do === "stop") {
      await this.stop();
    } else {
      await this.endAndStop(s.job, TOOK_TOO_LONG);
    }
  }

  private async readStatus(job: JobRequest): Promise<unknown> {
    const obj = await this.env.BUCKET.get(statusKey(job));
    try {
      return obj ? await obj.json() : null;
    } catch {
      return null;
    }
  }

  /** Talks to the container so Cloudflare keeps it running (see POLL_MS). Never throws. */
  private async ping(): Promise<void> {
    try {
      const c = this.ctx.container;
      if (!c?.running) return;
      const res = await c.getTcpPort(8080).fetch("http://container/health", {
        signal: AbortSignal.timeout(5000),
      });
      await res.body?.cancel();
    } catch {}
  }

  private async stop(): Promise<void> {
    const c = this.ctx.container;
    if (c?.running) await c.destroy();
  }

  /**
   * Fails the attempt from outside (end). If it turns out to have just finished, its
   * container still gets its grace period instead of being stopped.
   */
  private async endAndStop(job: JobRequest, message: string): Promise<void> {
    if (await this.end(job, message)) {
      const now = Date.now();
      await this.ctx.storage.put("finalSeenAt", now);
      await this.ctx.storage.setAlarm(now + GRACE_MS);
    }
  }

  private async stored(): Promise<Stored | null> {
    const m = await this.ctx.storage.get<unknown>([
      "job",
      "receivedAt",
      "deadline",
      "launched",
      "finalSeenAt",
    ]);
    const job = m.get("job") as JobRequest | undefined;
    if (!job) return null;
    return {
      job,
      receivedAt: m.get("receivedAt") as number,
      deadline: m.get("deadline") as number,
      launched: m.get("launched") === true,
      finalSeenAt: (m.get("finalSeenAt") as number | undefined) ?? null,
    };
  }

  private async launch(s: Stored): Promise<void> {
    const { job } = s;
    let refused: string | null = null;
    try {
      const c = this.container();
      if (!c.running) {
        const exports = this.ctx.exports;
        // Set up the way out before the container starts, as in the proven spike.
        const ways = [
          c.interceptOutboundHttp(
            "r2",
            exports.R2Gateway({
              props: {
                prefixes: jobPrefixes(job.site, job.jobId, job.dir),
                site: job.site,
              },
            }),
          ),
          c.interceptOutboundHttp("portal", exports.PortalGateway({
              props: { site: job.site, jobId: job.jobId, attempt: job.attempt },
            })),
        ];
        c.start({
          image: c.images.base,
          instance: "standard-4",
          enableInternet: false,
        });
        await Promise.all(ways);
      }
      await c.setInactivityTimeout(IDLE_MS);
      const port = c.getTcpPort(8080);
      await healthy(port);
      const res = await port.fetch("http://container/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(job),
      });
      const reply = await res.text();
      // 409 with this job: a run started by an earlier try of this alarm.
      if (res.status === 202 || (res.status === 409 && runs(reply, job))) {
        await this.ctx.storage.put("launched", true);
        const next = nextStep(s, null, job, Date.now());
        await this.ctx.storage.setAlarm(next.do === "wait" ? next.at : Date.now());
        return;
      }
      if (res.status === 400) refused = reply;
      else throw new Error(`/run answered ${res.status}: ${reply.slice(0, 200)}`);
    } catch (e) {
      console.error(`job ${job.jobId}-${job.attempt}: start failed`, e);
      if (Date.now() - s.receivedAt < START_WINDOW_MS) {
        await this.ctx.storage.setAlarm(Date.now() + RETRY_START_MS);
        return;
      }
    }
    if (refused) console.error(`job ${job.jobId}-${job.attempt}: refused`, refused);
    await this.endAndStop(
      job,
      refused ? "The converter couldn't read this job." : COULD_NOT_START,
    );
  }

  /**
   * Ends an attempt from outside: writes a failed status.json unless the attempt finished
   * (or a newer one owns the status), and stops the container unless this attempt finished.
   * Returns whether it had finished.
   */
  private async end(job: JobRequest, message: string): Promise<boolean> {
    const key = statusKey(job);
    const bucket = this.env.BUCKET;
    let finished = false;
    // Conditional on the status not changing under us (the container may write it meanwhile).
    for (let i = 0; i < 3; i++) {
      const obj = await bucket.get(key);
      let current: unknown = null;
      try {
        current = obj ? await obj.json() : null;
      } catch {}
      const c = current as { attempt?: unknown; state?: unknown } | null;
      finished =
        c?.attempt === job.attempt &&
        (c.state === "done" || c.state === "failed");
      const next = failedStatus(current, job, message, new Date().toISOString());
      if (!next) break;
      const put = await bucket.put(key, JSON.stringify(next), {
        httpMetadata: { contentType: "application/json" },
        ...(obj ? { onlyIf: { etagMatches: obj.etag } } : {}),
      });
      if (put) break;
    }
    if (!finished) await this.stop();
    return finished;
  }

  private container(): Container {
    const c = this.ctx.container;
    if (!c) throw new Error("No container on this Durable Object");
    return c;
  }
}

const statusKey = (job: JobRequest) =>
  `sites/${job.site}/jobs/${job.jobId}/status.json`;

/** Waits until the container's /health answers 200, up to HEALTH_WAIT_MS. */
async function healthy(port: Fetcher): Promise<void> {
  const until = Date.now() + HEALTH_WAIT_MS;
  while (Date.now() < until) {
    try {
      const r = await port.fetch("http://container/health", {
        signal: AbortSignal.timeout(2000),
      });
      await r.body?.cancel();
      if (r.ok) return;
    } catch {}
    await scheduler.wait(1000);
  }
  throw new Error("the container never became healthy");
}

/** Whether a 409 from /run is about this job (the container runs one job at a time). */
function runs(reply: string, job: JobRequest): boolean {
  try {
    return (JSON.parse(reply) as { jobId?: unknown }).jobId === job.jobId;
  } catch {
    return false;
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/version")
      return Response.json(version(env), { headers: { "cache-control": "no-store" } });
    if (req.method !== "POST" || url.pathname !== "/jobs")
      return text("Not found", 404);
    const body = await readBoundedText(req, MAX_JOB_BYTES);
    if (body instanceof Response) return body;
    const signed = await verify(env.CONVERTER_KEY ?? "", {
      method: req.method,
      pathname: url.pathname,
      body,
      time: req.headers.get("x-wdd-time"),
      sig: req.headers.get("x-wdd-sig"),
    });
    if (!signed) return text("Unauthorized", 401);
    const refused = protocolRefusal(req.headers.get(PROTOCOL_HEADER), env);
    if (refused) return refused;
    let job: JobRequest | null = null;
    try {
      job = parseJob(JSON.parse(body));
    } catch {}
    if (!job) return text("Not a job", 400);
    const name = `${job.jobId}-${job.attempt}`;
    const started = await env.JOBS.getByName(name).start(job);
    return Response.json({ job: name, started, ...version(env) }, { status: 202 });
  },
} satisfies ExportedHandler<Env>;
