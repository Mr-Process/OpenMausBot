// Wi-Fi and Tailscale: the phone dials ws://<host>:8810/v1/e2e on the device listener.
import { isIP } from "node:net";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import { MAX_RECORD_BYTES, TRANSPORT_DIRECT } from "./noise.ts";
import type { E2EOrigin } from "./origin.ts";
import type { E2ERegistry, LiveRoute } from "./registry.ts";
import { acceptWebSocket } from "./ws-server.ts";

export const E2E_PATH = "/v1/e2e";
export const E2E_PROTOCOL = "omb-e2e.v1";

/** Handshakes one address may start per window: two windows a minute, so 30 a minute. `computerAccept` costs a DH and
 *  one AEAD attempt per candidate psk with no client authentication yet, so an address that is merely on the same Wi-Fi
 *  must not be able to run that in a loop. A network where many phones share one address raises it with
 *  OMB_COMPANION_E2E_HANDSHAKES_PER_MINUTE. */
export const HANDSHAKES_PER_WINDOW = 15;
const WINDOW_MS = 30_000;
const started = new Map<string, { windowStart: number; count: number }>();

/** Half of the per-minute override, or the default when it is unset or not a positive number. */
function limitPerWindow(): number {
  const perMinute = Number(process.env.OMB_COMPANION_E2E_HANDSHAKES_PER_MINUTE);
  return Number.isFinite(perMinute) && perMinute > 0 ? Math.ceil(perMinute / 2) : HANDSHAKES_PER_WINDOW;
}

/** Sliding-window counter per remote address: true while this address is under its rate. */
export function handshakeAllowed(address: string | undefined, now = Date.now(), limit = HANDSHAKES_PER_WINDOW): boolean {
  const key = (address ?? "unknown").replace(/^::ffff:/i, "");
  const windowStart = Math.floor(now / WINDOW_MS) * WINDOW_MS;
  const entry = started.get(key);
  if (!entry || entry.windowStart !== windowStart) {
    // Forget addresses that have not started a handshake in this window, so the map cannot grow without bound.
    if (started.size > 1_024) for (const [other, value] of started) if (value.windowStart !== windowStart) started.delete(other);
    started.set(key, { windowStart, count: 1 });
    return true;
  }
  entry.count += 1;
  return entry.count <= limit;
}

/** Tailscale's CGNAT range 100.64.0.0/10 and its IPv6 prefix fd7a:115c:a1e0::/48. */
export function routeFor(remoteAddress: string | undefined): LiveRoute {
  const address = (remoteAddress ?? "").replace(/^::ffff:/i, "").toLowerCase();
  if (isIP(address) === 4) {
    const [first, second] = address.split(".").map(Number);
    return first === 100 && second >= 64 && second <= 127 ? "tailscale" : "wifi";
  }
  return address.startsWith("fd7a:115c:a1e0:") ? "tailscale" : "wifi";
}

export const isE2EUpgrade = (req: IncomingMessage): boolean => (req.url ?? "").split("?")[0] === E2E_PATH;

/** Refused outright while end-to-end is off, so a phone keeps to the routes it has. */
export function handleDirectUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, registry: E2ERegistry, origin: E2EOrigin): void {
  if (!registry.enabled) return void socket.destroy();
  // Before the upgrade: one address gets a bounded number of handshakes, so the unauthenticated work `computerAccept`
  // does per candidate cannot be run in a loop from a machine on the same Wi-Fi.
  if (!handshakeAllowed(req.socket.remoteAddress, Date.now(), limitPerWindow())) return void socket.destroy();
  const route = routeFor(req.socket.remoteAddress);
  acceptWebSocket(req, socket, head, { protocol: E2E_PROTOCOL, maxPayload: MAX_RECORD_BYTES }, (connection) => {
    const session = registry.accept(connection, TRANSPORT_DIRECT, route, (context) => origin.connect(context));
    return {
      message: (data, binary) => session?.receive(data, binary),
      close: (code) => session?.transportClosed(code),
    };
  });
}
