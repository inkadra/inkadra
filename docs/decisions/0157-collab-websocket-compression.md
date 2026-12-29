# 0157 · Stateless compression on the collaboration WebSocket

Accepted, 2026-12-29.

## Context

Opening a large board without a local copy transfers its full Yjs state over `/collab` in one
`SyncStep2` frame. A 5,000-card board weighs about 1.58 MB uncompressed on the wire; on a 10 Mbps
link that transfer adds over a second before the board becomes usable. Ordinary edits and presence
messages are a few hundred bytes each and gain nothing from compression.

## Decision

Enable RFC 7692 `permessage-deflate` in `createCollabServer` (`apps/server/src/collab.ts`), the
repository's only WebSocket endpoint, with fixed settings and no configuration flag:

- **Stateless in both directions** (`serverNoContextTakeover: true`,
  `clientNoContextTakeover: true`). The LZ77 window is reset after every message on both sides, so
  no message shares compression state with an earlier or later one.
- **1 KiB threshold** (`threshold: 1024`). With `serverNoContextTakeover`, `ws` skips zlib for any
  outgoing frame smaller than 1 KiB: awareness ticks, keepalives, notices and single-card edits go
  out uncompressed (`RSV1 = 0`).
- **Fast level and bounded concurrency** (`zlibDeflateOptions: { level: 1, memLevel: 7 }`,
  `concurrencyLimit: 10`). Level 1 cuts a 5,000-card `SyncStep2` by ~76% in a few milliseconds on
  libuv's thread pool; `memLevel: 7` trims per-connection deflate memory without affecting ratio or
  negotiation; `concurrencyLimit: 10` caps simultaneous zlib jobs through `ws`'s own limiter.
- **Bidirectional negotiation, post-decompression size cap.** RFC 7692 has no parameter to allow
  only server-to-client compression, and Chromium compresses outgoing frames once the extension is
  negotiated; rejecting incoming compressed frames would break browsers. `ws` checks `maxPayload`
  (16 MiB, 1 MiB in demo mode) incrementally on decompressed bytes during inflate and across
  fragments, closing oversized messages with status `1009` before they reach Hocuspocus.
- **Broad offer acceptance.** `serverMaxWindowBits` and `clientMaxWindowBits` are left unset so
  `ws` accepts any valid RFC 7692 offer without rejecting clients with HTTP 400. Clients that do
  not offer `permessage-deflate` (older versions, scripts, or native clients that omit it) connect
  uncompressed as before.

## Consequences

- Large board syncs shrink by ~73–76% on the wire; small edits pay zero compression CPU or
  event-loop delay.
- **Memory cost.** Even with `noContextTakeover`, `ws` keeps each connection's zlib deflate/inflate
  handles allocated and calls `reset()` between messages until the socket closes, costing roughly
  ~470–510 KiB of server RSS per connection that has exchanged compressed frames (~90–100 MiB at
  200 active connections; ~8–12 KiB while idle). Memory is released on close and reused across
  connection waves.
- **Residual side-channel risk.** Because both directions are stateless and `/collab` carries no
  cookies, session secrets or cross-board data—every frame belongs to one board the authenticated
  account is already authorized to read, and personal tokens sent in the initial auth frame never
  share a message or compression context with board content—no secret is compressed alongside
  attacker-controlled text across messages. Within a single `SyncStep2`, board content is shared
  only among authorized members and sent only when a client lacks a local copy, so the remaining
  compressed-length leakage to a passive TLS observer is acceptable.
- **Reverse proxies.** Caddy, Traefik and Nginx in `deploy/proxy/` forward `Sec-WebSocket-Extensions`
  and compressed frames without extra configuration, as do proxies that terminate HTTP/2 Extended
  CONNECT (RFC 8441) and upgrade to HTTP/1.1 upstream.
