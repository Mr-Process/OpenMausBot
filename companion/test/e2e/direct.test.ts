import { describe, expect, it, vi } from "vitest";

import { handshakeAllowed, HANDSHAKES_PER_WINDOW } from "../../src/e2e/direct.ts";

const ADDRESS = "192.168.1.50";
const OTHER = "192.168.1.51";

/** `computerAccept` costs a DH and one AEAD attempt per candidate psk before the client is authenticated, so an
 *  address on the same Wi-Fi must not be able to start handshakes in a loop. */
describe("the direct route's per-address handshake limit", () => {
  it("lets one address through up to the window's rate and refuses the rest", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-17T10:00:00Z"));
      for (let attempt = 1; attempt <= HANDSHAKES_PER_WINDOW; attempt += 1) expect(handshakeAllowed(ADDRESS), `attempt ${attempt}`).toBe(true);
      expect(handshakeAllowed(ADDRESS)).toBe(false);
      expect(handshakeAllowed(OTHER), "another address has its own count").toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts again in the next window, so a refused address recovers", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-17T10:00:00Z"));
      for (let attempt = 0; attempt <= HANDSHAKES_PER_WINDOW; attempt += 1) handshakeAllowed(ADDRESS);
      expect(handshakeAllowed(ADDRESS)).toBe(false);
      vi.setSystemTime(new Date("2026-10-17T10:00:30Z"));
      expect(handshakeAllowed(ADDRESS)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads an IPv4-mapped address as the address it stands for", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-17T10:00:00Z"));
      for (let attempt = 0; attempt < HANDSHAKES_PER_WINDOW; attempt += 1) handshakeAllowed(ADDRESS);
      expect(handshakeAllowed(`::ffff:${ADDRESS}`)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
