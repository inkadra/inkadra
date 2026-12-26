import { hostname } from 'node:os';
import type { ServerRole } from '@inkadra/shared';
import type { Logger } from 'pino';
import * as Y from 'yjs';
import { ChildSampler } from './children.ts';
import {
  type ContainerReading,
  GpuWindow,
  gpuPercent,
  readContainer,
  readGpu,
} from './resources.ts';
import {
  type BeatStores,
  type MonitorStore,
  type Point,
  type PresenceBoard,
  processKey,
  TIERS,
  type Tier,
} from './store.ts';

export const SAMPLE_MS = TIERS.raw.step * 1000;

/**
 * GPU use is measured over this window, not between two samples: on an N100 a saturated engine's
 * counter advanced in bursts (likely i915 with GuC, which adds a context's time when it leaves the
 * engine), so 5 s readings went ~97 % and ~3 % in turns.
 */
export const GPU_WINDOW_MS = 20_000;

/**
 * Whether a finished API request counts as a response time: JSON answers, 204s and server
 * errors of requests without a file in their body. A body other than JSON (tus PATCH chunks,
 * multipart clips, zip imports, feedback attachments) takes as long as the transfer (#745).
 */
export function recordsLatency(requestType: string, responseType: string, status: number) {
  const body = requestType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (body && body !== 'application/json') return false;
  return status >= 500 || status === 204 || responseType.startsWith('application/json');
}

/**
 * Response times of the web role between two samples. Only JSON answers of the API count:
 * uploads, downloads and video streams take as long as the file, not as the server.
 */
export class LatencyRecorder {
  private times: number[] = [];
  private requests = 0;
  private errors = 0;

  record(ms: number, status: number) {
    this.requests += 1;
    if (status >= 500) this.errors += 1;
    // shortcut: past 10 000 answers in 5 s the rest only count; a reservoir would keep them fair.
    if (this.times.length < 10_000) this.times.push(ms);
  }

  take(): { p95: number | null; req: number; err: number } {
    const sorted = this.times.sort((a, b) => a - b);
    const p95 = sorted.length ? (sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null) : null;
    const out = { p95, req: this.requests, err: this.errors };
    this.times = [];
    this.requests = 0;
    this.errors = 0;
    return out;
  }
}

/**
 * Board stores of the collaboration server since the last heartbeat (#902): how long each took,
 * and how long it waited for a pooled database connection before its transaction began.
 */
export class StoreRecorder {
  private totals: number[] = [];
  private waitMax = 0;

  record(waitMs: number, totalMs: number) {
    // shortcut: past 10 000 stores in 5 s the rest are dropped; nothing near that was measured.
    if (this.totals.length >= 10_000) return;
    this.totals.push(totalMs);
    this.waitMax = Math.max(this.waitMax, waitMs);
  }

  take(): BeatStores | undefined {
    const sorted = this.totals.sort((a, b) => a - b);
    const out = sorted.length
      ? {
          n: sorted.length,
          p95: sorted[Math.ceil(sorted.length * 0.95) - 1]!,
          max: sorted[sorted.length - 1]!,
          waitMax: this.waitMax,
        }
      : undefined;
    this.totals = [];
    this.waitMax = 0;
    return out;
  }
}

/**
 * Encoded size of the open board documents (#911): what the boards themselves weigh, without the
 * sockets, clients and garbage that the memory of the process also holds. Each size is kept
 * until the document's state vector changes, so an idle board is not encoded every 5 s.
 * shortcut: a deletion leaves the state vector as it is, so a board keeps its older, slightly
 * larger size until the next insertion; switch to the document's `update` event if that matters.
 */
export class DocSizes {
  private known = new WeakMap<Y.Doc, { sv: string; bytes: number }>();

  /** A size just measured elsewhere (a board store encodes the whole board): not encoded again. */
  measured(doc: Y.Doc, bytes: number) {
    this.known.set(doc, { sv: Buffer.from(Y.encodeStateVector(doc)).toString('base64'), bytes });
  }

  total(docs: Iterable<Y.Doc>): number {
    let bytes = 0;
    for (const doc of docs) {
      const sv = Buffer.from(Y.encodeStateVector(doc)).toString('base64');
      let size = this.known.get(doc);
      if (size?.sv !== sv) {
        size = { sv, bytes: Y.encodeStateAsUpdate(doc).byteLength };
        this.known.set(doc, size);
      }
      bytes += size.bytes;
    }
    return bytes;
  }
}

/** Averages of the raw samples for the coarser tiers; the slowest p95, the sum of requests. */
export class Bucket {
  private points: Point[] = [];
  constructor(
    readonly tier: Tier,
    private start = 0,
  ) {}

  /** Adds a point; returns the average of the previous slice when this one starts a new one. */
  add(point: Point): Point | null {
    const step = TIERS[this.tier].step * 1000;
    const start = Math.floor(point.t / step) * step;
    let done: Point | null = null;
    if (start !== this.start && this.points.length) done = average(this.points, this.start);
    if (start !== this.start) {
      this.points = [];
      this.start = start;
    }
    this.points.push(point);
    return done;
  }
}

const mean = (values: Array<number | null | undefined>) => {
  const known = values.filter((v): v is number => typeof v === 'number');
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
};

export function average(points: Point[], t: number): Point {
  const p95s = points.map((p) => p.p95).filter((v): v is number => typeof v === 'number');
  const people = points.map((p) => p.people).filter((v): v is number => typeof v === 'number');
  return {
    t,
    g: mean(points.map((p) => p.g)),
    c: mean(points.map((p) => p.c)) ?? 0,
    cc: mean(points.map((p) => p.cc)) ?? 0,
    m: Math.round(mean(points.map((p) => p.m)) ?? 0),
    ml: points.at(-1)?.ml ?? null,
    rx: mean(points.map((p) => p.rx)),
    tx: mean(points.map((p) => p.tx)),
    pc: mean(points.map((p) => p.pc)) ?? 0,
    pm: Math.round(mean(points.map((p) => p.pm)) ?? 0),
    ...(points.some((p) => p.req !== undefined)
      ? {
          // shortcut: the slowest p95 of the slice, not a true p95 over it; good enough for a chart.
          p95: p95s.length ? Math.max(...p95s) : null,
          req: points.reduce((s, p) => s + (p.req ?? 0), 0),
          err: points.reduce((s, p) => s + (p.err ?? 0), 0),
        }
      : {}),
    ...(people.length ? { people: Math.max(...people) } : {}),
    ...machineOf(points.at(-1)?.box, points.at(-1)?.hc, points.at(-1)?.hm),
  };
}

const machineOf = (box: string | null | undefined, hc?: boolean, hm?: boolean) =>
  box ? { box, hc: hc ?? false, hm: hm ?? false } : {};

/** A sample from two readings `ms` apart; GPU use from an older reading when given. */
export function pointFrom(
  t: number,
  ms: number,
  before: { container: ContainerReading; cpu: NodeJS.CpuUsage },
  after: { container: ContainerReading; cpu: NodeJS.CpuUsage; rss: number },
): Point {
  const seconds = ms / 1000;
  const rate = (a: number | null, b: number | null) =>
    a === null || b === null || b < a ? null : (b - a) / seconds;
  const cpuUsec = after.container.cpuUsec - before.container.cpuUsec;
  const processUsec = after.cpu.user + after.cpu.system - (before.cpu.user + before.cpu.system);
  return {
    t,
    g: gpuPercent(before.container.gpu, after.container.gpu, ms),
    c: Math.max(0, cpuUsec / 1e6 / seconds),
    cc: after.container.cores,
    m: after.container.memory,
    ml: after.container.memoryLimit,
    rx: rate(before.container.rx, after.container.rx),
    tx: rate(before.container.tx, after.container.tx),
    pc: Math.max(0, processUsec / 1e6 / seconds),
    pm: after.rss,
    ...machineOf(after.container.machine, after.container.hostCores, after.container.hostMemory),
  };
}

/**
 * Every 5 s: a sample of this process and its container, pushed to the three tiers, and a
 * heartbeat that tells the web role this role is alive (#514).
 */
export function startSampler(opts: {
  role: ServerRole;
  store: MonitorStore;
  log: Pick<Logger, 'warn'>;
  latency?: LatencyRecorder;
  presence?: () => PresenceBoard[];
  stores?: StoreRecorder;
  /** Encoded bytes of the boards in `presence` (#911). */
  boardBytes?: () => number;
  officeOnly?: boolean;
  intervalMs?: number;
}) {
  const host = hostname();
  const startedAt = Date.now();
  const key = processKey({ role: opts.role, host });
  const buckets = [new Bucket('m1'), new Bucket('m10')];
  let previous: { container: ContainerReading; cpu: NodeJS.CpuUsage; at: number } | null = null;
  const interval = opts.intervalMs ?? SAMPLE_MS;
  const gpuWindow = new GpuWindow(GPU_WINDOW_MS);
  const tools = new ChildSampler();
  let failing = false;
  const who = {
    role: opts.role,
    host,
    startedAt,
    ...(opts.officeOnly ? { officeOnly: true } : {}),
  };

  async function sample() {
    const at = Date.now();
    const container = await readContainer();
    if (opts.role !== 'collab') container.gpu = await readGpu();
    const gpu = gpuWindow.sample(container.gpu, at);
    const cpu = process.cpuUsage();
    const rss = process.memoryUsage.rss();
    const presence = opts.presence?.();
    const children = await tools.sample(at);
    const stores = opts.stores?.take();
    const boardBytes = opts.boardBytes?.();
    if (previous) {
      const point = pointFrom(at, at - previous.at, previous, { container, cpu, rss });
      point.g = gpu;
      if (opts.latency) Object.assign(point, opts.latency.take());
      if (presence) point.people = new Set(presence.flatMap((b) => b.users)).size;
      await opts.store.push('raw', key, point);
      for (const bucket of buckets) {
        const done = bucket.add(point);
        if (done) await opts.store.push(bucket.tier, key, done);
      }
      await opts.store.beat({
        ...who,
        at,
        cpu: point.pc,
        memory: rss,
        ...(presence ? { presence } : {}),
        ...(boardBytes !== undefined ? { boardBytes } : {}),
        ...(stores ? { stores } : {}),
        ...(children.length ? { children } : {}),
      });
    } else {
      await opts.store.beat({ ...who, at, cpu: 0, memory: rss });
    }
    previous = { container, cpu, at };
  }

  const tick = () =>
    sample().then(
      () => {
        failing = false;
      },
      (err) => {
        // Once per outage: Valkey down is already a problem of its own.
        if (!failing) opts.log.warn({ err }, 'server sample not saved');
        failing = true;
      },
    );
  void tick();
  const timer = setInterval(tick, interval);
  timer.unref();
  return { stop: () => clearInterval(timer), sample: tick };
}
