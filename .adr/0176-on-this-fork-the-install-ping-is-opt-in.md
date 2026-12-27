# 0176: on this fork the install ping is opt-in

- **Status:** Accepted for this fork (2026-12-27)
- **Date:** 2026-12-27
- **Shipped in:** pending
- **Relates to:** [ADR 0129](./0129-an-anonymous-install-count-on-by-default.md) (upstream's daily
  ping, on by default), [ADR 0134](./0134-the-trouble-tally-names-the-dialog-by-a-hash-of-its-key-hint-row.md)
  (the trouble tally the ping carries), [ADR 0034](./0034-collie-collects-nothing-and-opt-in-is-the-ceiling.md)
  (upstream's earlier promise that opt-in is the ceiling).
- **Trail:** operator decision of 2026-12-27, taken while adopting upstream 1.27.4 ·
  `bridge/telemetry.ts` (`telemetryState`) · `bridge/config-schema.ts` (`telemetry`) ·
  `web/src/components/telemetry-settings-card.tsx` · `docs/security.md` → "What leaves your machine" ·
  [`docs/adoption/v1.27.4.md`](../docs/adoption/v1.27.4.md)

## Context

Upstream 1.27.0 added a daily anonymous ping to its own server, `ping.colliepwa.dev`, on by default
(ADR 0129). It counts upstream's installs and how often a trouble card showed.

This fork is not upstream's install base. A fork install that pinged by default would send its
version, operating system, install kind and crew role to a server this fork does not run, without
the person having chosen it.

## Decision

**On this fork the ping is off until someone turns it on.** With no switch set, `telemetryState`
answers off, decided by `default`. Upstream answers on at the same place.

Everything else is upstream's, unchanged:

- Any one of these turns it on: the Telemetry switch in Settings on the phone, `COLLIE_TELEMETRY=1`,
  or `telemetry = true` in `config.toml`.
- Every off switch still wins over an on switch: `DO_NOT_TRACK`, `COLLIE_TELEMETRY=0`,
  `telemetry = false`, the phone's off, `CI`, an update mirror, a development build.
- What a ping carries, where it goes, the 24 hour wait before the first one and the contract in
  `telemetry/README.md` are as ADR 0129 and ADR 0134 describe.

The phone's one-time notice is shown only when the ping is on by default, so it does not appear on
this fork. The Settings card says "Off, the default. Turn it on with the switch."

## Consequences

- A fork install sends nothing to `ping.colliepwa.dev` unless its operator opts in.
- Upstream's tests that pin "on with nothing set" expect off here, and the tests that need a ping
  to go out opt in with `COLLIE_TELEMETRY=1`.
- An install that turned the ping on from the phone before this change keeps it on: the phone's
  choice is stored and still decides.
