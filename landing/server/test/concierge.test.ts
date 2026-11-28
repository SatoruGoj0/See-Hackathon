// SEE Guide meetup ideas without an AI provider (the fallback ranking). No database needed.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PartnerVenue } from "../src/clients.ts";
import { createConcierge } from "../src/concierge.ts";

const venue = (n: number): PartnerVenue => ({
  partner_id: `p${n}`, name: `Cafe ${n}`, partner_type: "meeting", city: "Tbilisi", district: "Vake",
  tags: ["coffee"], supported_intentions: ["friendship"], min_group_size: 4, max_group_size: 6,
  price_tier: "moderate", is_pilot_partner: true, address: `${n} Street`,
});

describe("SEE Guide meetup ideas", () => {
  const concierge = createConcierge({ provider: null, apiKey: null, model: "", baseUrl: null, timeoutMs: 1000 });
  const ask = (exclude: string[] = []) =>
    concierge.suggestSpaceMeetups({
      space: { id: "s", name: "Space", mode: "friendship" },
      spaceDetail: null,
      cityPartners: [1, 2, 3, 4, 5, 6, 7].map(venue),
      tbilisiEvents: [],
      members: [],
      exclude,
    });
  const keys = (r: Awaited<ReturnType<typeof ask>>) => r.suggestions.map((s) => `partner:${s.partner_id}`);

  it("shows different ideas after a refresh, then starts over", async () => {
    const first = keys(await ask());
    assert.equal(first.length, 3);
    const second = keys(await ask(first));
    assert.equal(second.length, 3);
    assert.ok(second.every((k) => !first.includes(k)), "a refresh skips what was shown");
    const third = keys(await ask([...first, ...second]));
    assert.deepEqual(third, ["partner:p7"], "only the one left");
    const all = [1, 2, 3, 4, 5, 6, 7].map((n) => `partner:p${n}`);
    assert.deepEqual(keys(await ask(all)), first, "everything shown: start over");
  });
});
