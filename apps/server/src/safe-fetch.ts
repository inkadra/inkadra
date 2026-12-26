import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/**
 * Fetching addresses given by users, without letting them reach the server's own network
 * (SSRF). Every hop, redirects included, must be http(s) on the default port and resolve only
 * to public addresses; the connection uses the address that was checked, so a second DNS
 * answer cannot swap it.
 */

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  // IPv4-compatible (::a.b.c.d) and the unspecified and loopback addresses.
  ['::', 96],
  ['::1', 128],
  // IPv4-translated (RFC 2765 SIIT): reserved, not globally routable.
  ['::ffff:0:0:0', 96],
  ['100::', 64],
  // Local-use NAT64 (RFC 8215): the network's own translator, to any IPv4 address it chooses.
  ['64:ff9b:1::', 48],
  // Teredo and 6to4 tunnel an IPv4 address that could be internal.
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(net, prefix, 'ipv6');

/** Parses a validated IPv6 address (including trailing dotted IPv4) into eight 16-bit groups. */
function parseIPv6(address: string): Uint16Array | null {
  const parts = address.toLowerCase().split('::');
  if (parts.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i] ?? '';
      if (token.includes('.')) {
        if (i !== tokens.length - 1 || isIP(token) !== 4) return null;
        const octets = token.split('.').map((n) => Number.parseInt(n, 10));
        out.push(
          ((octets[0] ?? 0) << 8) | (octets[1] ?? 0),
          ((octets[2] ?? 0) << 8) | (octets[3] ?? 0),
        );
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };
  const left = parsePart(parts[0] ?? '');
  const right = parts.length === 2 ? parsePart(parts[1] ?? '') : [];
  if (!left || !right) return null;
  if (parts.length === 1) return left.length === 8 ? Uint16Array.from(left) : null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return Uint16Array.from([...left, ...Array<number>(missing).fill(0), ...right]);
}

/** IPv4 carried inside an IPv4-mapped (::ffff:0:0/96) or well-known NAT64 (64:ff9b::/96) address. */
function embeddedV4(groups: Uint16Array): string | null {
  const mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  const nat64 =
    groups[0] === 0x0064 &&
    groups[1] === 0xff9b &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0;
  if (!mapped && !nat64) return null;
  const hi = groups[6] ?? 0;
  const lo = groups[7] ?? 0;
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) {
    if (blocked.check(address, 'ipv6')) return false;
    const groups = parseIPv6(address);
    if (!groups) return false;
    const v4 = embeddedV4(groups);
    return v4 ? !blocked.check(v4, 'ipv4') : true;
  }
  return false;
}

export class FetchRefused extends Error {}

export interface SafeFetchOptions {
  /** Largest body accepted, or a limit per content type (a page needs far less than an image). */
  maxBytes: number | ((contentType: string) => number);
  /** Return a bounded prefix for selected content types instead of rejecting oversized bodies. */
  truncate?: boolean | ((contentType: string) => boolean);
  timeoutMs?: number;
  maxRedirects?: number;
  /** Accept only these content types (prefix match). */
  accept: string[];
  /** A form or JSON to send (Turnstile's check); redirects are then never followed. */
  method?: 'GET' | 'POST';
  body?: string;
  bodyType?: string;
  /** Tests only: extra addresses that may be reached, on any port. */
  allowAddresses?: string[];
}

export interface SafeResponse {
  url: string;
  contentType: string;
  body: Buffer;
  truncated?: boolean;
}

const allowed = (address: string, extra: string[]) =>
  extra.includes(address) || isPublicAddress(address);

function checkedLookup(extra: string[]): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, '', 0);
      const list = addresses as LookupAddress[];
      const bad = list.find((a) => !allowed(a.address, extra));
      const first = list[0];
      if (bad || !first) {
        return callback(new FetchRefused(`${hostname} is not a public address`), '', 0);
      }
      if ((options as { all?: boolean }).all) return callback(null, list as never);
      callback(null, first.address, first.family);
    });
  };
}

function checkUrl(raw: string, extra: string[]): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchRefused('Not a valid address.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new FetchRefused('Only http and https addresses can be fetched.');
  if (url.username || url.password)
    throw new FetchRefused('Addresses with credentials are refused.');
  if (url.port && extra.length === 0)
    throw new FetchRefused('Only the standard ports are allowed.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !allowed(host, extra)) throw new FetchRefused('Not a public address.');
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host))
    throw new FetchRefused('Not a public address.');
  return url;
}

function once(url: URL, opts: SafeFetchOptions, deadline: number) {
  return new Promise<{
    status: number;
    location?: string;
    contentType: string;
    body: Buffer;
    truncated?: boolean;
  }>((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      url,
      {
        method: opts.method ?? 'GET',
        lookup: checkedLookup(opts.allowAddresses ?? []),
        headers: {
          'user-agent': 'InkadraLinkPreview/1.0 (+https://github.com/inkadra/inkadra)',
          accept: opts.accept.map((a) => `${a}*`).join(', '),
          'accept-encoding': 'identity',
          ...(opts.body === undefined
            ? {}
            : {
                'content-type': opts.bodyType ?? 'application/octet-stream',
                'content-length': String(Buffer.byteLength(opts.body)),
              }),
        },
        timeout: Math.max(1, deadline - Date.now()),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const contentType = String(res.headers['content-type'] ?? '').toLowerCase();
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({
            status,
            location: res.headers.location,
            contentType,
            body: Buffer.alloc(0),
          });
        }
        if (status !== 200) {
          res.resume();
          return reject(new FetchRefused(`The page answered ${status}.`));
        }
        if (!opts.accept.some((a) => contentType.startsWith(a))) {
          res.resume();
          return reject(new FetchRefused(`Unexpected content type ${contentType || 'none'}.`));
        }
        const maxBytes =
          typeof opts.maxBytes === 'function' ? opts.maxBytes(contentType) : opts.maxBytes;
        const truncate =
          typeof opts.truncate === 'function' ? opts.truncate(contentType) : opts.truncate;
        const length = Number(res.headers['content-length'] ?? 0);
        if (length > maxBytes && !truncate) {
          res.destroy();
          return reject(new FetchRefused('The response is too large.'));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          if (size + chunk.length > maxBytes && truncate) {
            chunks.push(chunk.subarray(0, maxBytes - size));
            resolve({ status, contentType, body: Buffer.concat(chunks), truncated: true });
            res.destroy();
            return;
          }
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy();
            reject(new FetchRefused('The response is too large.'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ status, contentType, body: Buffer.concat(chunks) }));
        // A connection cut mid-body: as unreadable as one that never answered.
        res.on('error', (err) => reject(new FetchRefused(`Could not fetch: ${err.message}`)));
      },
    );
    const tooLong = () => req.destroy(new FetchRefused('The page took too long to answer.'));
    req.on('timeout', tooLong);
    // The socket timeout above only covers silence; this one covers slow trickles too.
    const timer = setTimeout(tooLong, Math.max(1, deadline - Date.now()));
    req.on('close', () => clearTimeout(timer));
    req.on('error', (err) =>
      reject(
        err instanceof FetchRefused ? err : new FetchRefused(`Could not fetch: ${err.message}`),
      ),
    );
    req.end(opts.body);
  });
}

export async function safeFetch(raw: string, opts: SafeFetchOptions): Promise<SafeResponse> {
  const deadline = Date.now() + (opts.timeoutMs ?? 5000);
  const maxRedirects = opts.maxRedirects ?? 3;
  let url = checkUrl(raw, opts.allowAddresses ?? []);
  for (let hop = 0; ; hop++) {
    const res = await once(url, opts, deadline);
    if (res.status < 300 || res.status >= 400)
      return {
        url: url.toString(),
        contentType: res.contentType,
        body: res.body,
        truncated: res.truncated ?? false,
      };
    if (hop >= maxRedirects || opts.body !== undefined)
      throw new FetchRefused('Too many redirects.');
    if (!res.location) throw new FetchRefused('Redirect without a location.');
    url = checkUrl(new URL(res.location, url).toString(), opts.allowAddresses ?? []);
  }
}
