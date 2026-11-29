# 0143 · The authorization response names its issuer (RFC 9207)

Proposed, 2026-11-29: a draft until the maintainer approves it. Builds on
[0035](0035-request-origins-and-canonical-links.md) (an instance answers on several addresses) and
[0137](0137-clipper-token-scope.md) (the official apps' authorization with a code and PKCE).

## Context

The official apps sign in with an authorization code and PKCE: the app opens `/authorize` on the
server the person chose, the server sends the browser back to the app's redirect address with
`code` and `state`, and the app exchanges the code at that server. The redirect does not say which
server answered. A server the person chose that is malicious can send the browser on to an honest
server's `/authorize` with the same PKCE challenge and `state`; the honest server's code then
reaches the app, which exchanges it at the malicious server together with the verifier (the OAuth
mix-up). RFC 9207 closes it: the authorization response carries the issuer, and the client
refuses a response from another issuer than the one it asked.

## Decision

1. Both answers of the `/authorize` page, the code (`POST /app-authorizations`) and the refusal
   (`POST /app-authorizations/deny`), add `iss` to `redirectTo`, next to `code` or `error` and
   `state`.
2. `iss` is the **origin of the address the person's browser authorized on**: the request's
   `Origin` when it is one of this server's own addresses (the request origin of 0035 or the
   origin of `PUBLIC_URL`, the only ones the CSRF check lets through), else the origin the request
   came to. It is not always `PUBLIC_URL`: one instance answers on its public address and on LAN
   or Tailscale ones (0035), and an app signed in through one of them must find that one. There is
   no authorization server metadata document; the issuer is that origin, with no path.
3. Servers that send it advertise `authorization-response-iss`
   (`AUTHORIZATION_RESPONSE_ISS_CAPABILITY` in packages/shared) on `GET /instance/version`. As
   RFC 9207 §2.4 asks, a client refuses, and exchanges nothing, a response whose `iss` is not the
   origin it opened `/authorize` on, whether or not that server advertised the capability; and a
   response without `iss` from a server that advertised it. A response without `iss` from a
   server without the capability is taken as before.
4. The exchange (`POST /app-authorizations/token`) does not change.

## Consequences

- A malicious server can no longer make such a client exchange the code of an honest server of
  this version: that server's `iss` names the honest origin, which the client compares whatever
  the malicious server advertised. An honest server of an older version sends no `iss`, so the
  mix-up stays possible against it until it is upgraded.
- An app configured with an address that the server or its proxy redirects to another origin
  (`http` to `https`, or another host name) sees that other origin as `iss` and must refuse; it
  says which address answered, so the person can sign in with it.
- **Sign-in through a secondary address fails closed.** Google, SSO and magic links work on
  `PUBLIC_URL` only (0035: their buttons are hidden elsewhere, their links and callbacks point
  there): started from a LAN or Tailscale address, the person ends on the public address, where
  the authorization is made, so `iss` is the public origin and an app that opened `/authorize` on
  the LAN address refuses. The person signs in with the public address, or
  with a password on the LAN one. A client must not accept `PUBLIC_URL`, or any origin a server
  advertises, as another valid issuer: a malicious server could advertise the honest one.
- **Plain HTTP.** On an `http` address (a LAN one) someone on the network path can read or change
  the redirect and the exchange, `iss` included; `iss` protects against a malicious server, not
  against that network (0035 already says HTTP exposes credentials in clear text).
- No schema change, no migration, no new endpoint; `redirectTo` was already documented as the
  redirect address with parameters added, and clients that do not read `iss` ignore it. The
  Clipper may check it too, in a later change.
