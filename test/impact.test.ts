import { test } from "node:test";
import assert from "node:assert/strict";
import { readImpact, summaryUrl } from "../src/impact.js";

const sample = {
  eventId: "test-1",
  source: "https://example.org/audit",
  artifact: "https://bluelifecommons.org/research/test",
  value: 0.1,
};

function otherReceipt(id: string, value: number) {
  return { eventId: id, value, source: sample.source + "-" + id, artifact: sample.artifact + "-" + id };
}

function fixture() {
  const outcomes = [
    ["ocean_plastic_kg", "kg"],
    ["shoreline_plastic_kg", "kg"],
    ["river_plastic_kg", "kg"],
    ["coral_survivors_12m", "colonies"],
    ["whale_risk_actions", "actions"],
    ["fish_surveys", "surveys"],
    ["habitat_restored_ha", "ha"],
  ].map(([id, unit]) => ({
    id, unit, value: null as number | null, receipts: [] as (typeof sample)[],
  }));
  return { schemaVersion: 1, ledger: "https://bluelifecommons.org/impact", outcomes };
}

function requestFor(doc: unknown) {
  return readImpact(async () => Response.json(doc));
}

test("calls the fixed endpoint and preserves all unknown outcomes as null", async () => {
  const doc = fixture();
  const result = await readImpact(async (url, options) => {
    assert.equal(url, "https://bluelifecommons.org/impact/summary.json");
    assert.equal(options?.redirect, "error");
    assert.ok(options?.signal);
    return Response.json(doc);
  });
  assert.equal(result.servable, true);
  assert.equal(result.status, "no_reviewed_receipts");
  assert.deepEqual(result.data, doc);
  assert.deepEqual(result.sources, [{ url: doc.ledger }, { url: summaryUrl }]);
});

test("reconciles decimal values, preserves receipt provenance and keeps streams separate", async () => {
  const doc = fixture();
  doc.outcomes[0].receipts.push(sample, otherReceipt("test-2", 0.2));
  doc.outcomes[0].value = 0.3;
  doc.outcomes[5].receipts.push(otherReceipt("fish-1", 1));
  doc.outcomes[5].value = 1;
  const result = await requestFor(doc);
  assert.equal(result.status, "published");
  assert.deepEqual(result.data, doc);
  const citations = doc.outcomes.flatMap((row) => row.receipts.flatMap((r) => [r.artifact, r.source]));
  assert.deepEqual(result.sources.map((s) => s.url), [doc.ledger, summaryUrl, ...citations]);
});

test("a measured zero carries evidence while a missing follow-up stays null", async () => {
  const doc = fixture();
  const coral = doc.outcomes[3];
  coral.receipts.push(otherReceipt("cohort-1", 0));
  coral.value = 0;
  const result = await requestFor(doc);
  assert.equal(result.status, "published");
  assert.deepEqual(result.data, doc);
  assert.equal(result.sources.length, 4);
  coral.value = null;
  assert.equal((await requestFor(doc)).servable, false);
});

test("rejects repeated events, research records and sources independently across measures", async () => {
  for (const key of ["eventId", "artifact", "source"] as const) {
    const doc = fixture();
    doc.outcomes[0].receipts.push(sample);
    doc.outcomes[0].value = sample.value;
    const second = otherReceipt("test-2", 0.2);
    second[key] = sample[key];
    doc.outcomes[1].receipts.push(second);
    doc.outcomes[1].value = second.value;
    const result = await requestFor(doc);
    assert.equal(result.servable, false, key);
    assert.equal(result.data, null, key);
  }
});

test("never publishes a partial or inconsistent summary", async () => {
  const mutations: Record<string, (doc: ReturnType<typeof fixture>) => void> = {
    version: (d) => { d.schemaVersion = 2; },
    ledger: (d) => { d.ledger = "https://example.org/impact"; },
    missing: (d) => { d.outcomes.pop(); },
    duplicate: (d) => { d.outcomes[1] = d.outcomes[2]; },
    unknown: (d) => { d.outcomes[1].id = "all_plastic"; },
    units: (d) => { d.outcomes[0].unit = "tonnes"; },
    mismatch: (d) => { d.outcomes[0].value = 1; },
    empty: (d) => { d.outcomes[0].value = null; },
    zero: (d) => { d.outcomes[1].value = 0; },
    negative: (d) => { d.outcomes[0].value = d.outcomes[0].receipts[0].value = -1; },
    precision: (d) => { d.outcomes[0].value = d.outcomes[0].receipts[0].value = 0.0001; },
    fractionalSurvey: (d) => { d.outcomes[5].receipts.push(otherReceipt("test-3", 0.1)); d.outcomes[5].value = 0.1; },
    source: (d) => { d.outcomes[0].receipts[0].source = "http://example.org/audit"; },
    artifact: (d) => { d.outcomes[0].receipts[0].artifact = "https://example.org/not-a-record"; },
    wrongPath: (d) => { d.outcomes[0].receipts[0].artifact = "https://bluelifecommons.org/species/test"; },
    nestedPath: (d) => { d.outcomes[0].receipts[0].artifact += "/draft"; },
    sourceQuery: (d) => { d.outcomes[0].receipts[0].source += "?id=test"; },
    sourceHash: (d) => { d.outcomes[0].receipts[0].source += "#draft"; },
    event: (d) => { d.outcomes[0].receipts[0].eventId = "test 1"; },
    extra: (d) => { Object.assign(d.outcomes[0].receipts[0], { internal: "draft" }); },
  };
  for (const [label, change] of Object.entries(mutations)) {
    const doc = fixture();
    doc.outcomes[0].receipts.push({ ...sample });
    doc.outcomes[0].value = sample.value;
    change(doc);
    const result = await requestFor(doc);
    assert.equal(result.servable, false, label);
    assert.equal(result.data, null, label);
    assert.equal(result.status, "unavailable", label);
    assert.equal(result.sources.length, 2, label);
  }
});

test("network, response and JSON errors produce a typed refusal with no leaked payload", async () => {
  for (const request of [
    async () => { throw new Error("local detail"); },
    async () => new Response("local detail", { status: 404 }),
    async () => new Response(JSON.stringify(fixture())),
    async () => new Response("local detail", { headers: { "content-type": "application/json" } }),
  ]) {
    const result = await readImpact(request);
    assert.equal(result.servable, false);
    assert.equal(result.data, null);
    assert.doesNotMatch(JSON.stringify(result), /local detail/);
  }
});
