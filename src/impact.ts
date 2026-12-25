import { z } from "zod";

const ledger = "https://bluelifecommons.org/impact";
export const summaryUrl = ledger + "/summary.json";
const units = new Map([
  ["ocean_plastic_kg", "kg"],
  ["shoreline_plastic_kg", "kg"],
  ["river_plastic_kg", "kg"],
  ["coral_survivors_12m", "colonies"],
  ["whale_risk_actions", "actions"],
  ["fish_surveys", "surveys"],
  ["habitat_restored_ha", "ha"],
]);

const httpsUrl = z.string().max(2048).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password &&
      !url.search && !url.hash && url.href === value;
  } catch {
    return false;
  }
});
const amount = z.number().finite().nonnegative();
const receipt = z.object({
  eventId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,95}$/),
  source: httpsUrl,
  artifact: httpsUrl.refine((value) => /^https:\/\/bluelifecommons\.org\/research\/[a-z0-9-]+$/.test(value)),
  value: amount,
}).strict();
const outcome = z.object({
  id: z.string(),
  unit: z.string(),
  value: amount.nullable(),
  receipts: z.array(receipt),
}).strict();

const summary = z.object({
  schemaVersion: z.literal(1),
  ledger: z.literal(ledger),
  outcomes: z.array(outcome).length(units.size),
}).strict().refine(({ outcomes }) => {
  const seen = new Set<string>();
  const events = new Set<string>();
  const records = new Set<string>();
  const evidence = new Set<string>();
  for (const row of outcomes) {
    if (units.get(row.id) !== row.unit || seen.has(row.id)) return false;
    seen.add(row.id);
    // Compare integer grams or thousandths of a hectare, never rounded display totals.
    const scale = row.unit === "kg" || row.unit === "ha" ? 1000 : 1;
    let total = 0;
    for (const item of row.receipts) {
      if (events.has(item.eventId) || records.has(item.artifact) || evidence.has(item.source)) return false;
      events.add(item.eventId);
      records.add(item.artifact);
      evidence.add(item.source);
      const n = Math.round(item.value * scale);
      total += n;
      if (n / scale !== item.value || !Number.isSafeInteger(total)) return false;
    }
    if (row.value !== (row.receipts.length ? total / scale : null)) return false;
  }
  return true;
});

/** The website owns review. A failed fetch or invalid ledger must never become a count of zero. */
export async function readImpact(request: typeof fetch = fetch) {
  const sources = [{ url: ledger }, { url: summaryUrl }];
  try {
    const response = await request(summaryUrl, {
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
      throw new Error("Missing impact summary");
    }
    const data = summary.parse(await response.json());
    const links = new Set(data.outcomes.flatMap((row) =>
      row.receipts.flatMap((item) => [item.artifact, item.source]),
    ));
    const published = links.size > 0;
    return {
      data,
      sources: [...sources, ...Array.from(links, (url) => ({ url }))],
      servable: true,
      status: published ? "published" : "no_reviewed_receipts",
      note: "Zero is measured. Null means no reviewed receipts. Risk actions and surveys do not measure animals saved.",
    };
  } catch {
    return {
      data: null, sources, servable: false, status: "unavailable",
      refused: "The public impact summary was unavailable or failed validation. No totals can be reported.",
    };
  }
}
