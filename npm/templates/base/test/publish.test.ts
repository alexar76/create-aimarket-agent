import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { type Answer, isLocal, policyLines, prepare, run, type Send, settings, Stop } from "../scripts/publish.js";

function account(changes: Answer = {}): Answer {
  return {
    min_stake_usd: 25, require_response_signature: true, publish_per_hour: 5, admission_mode: "off",
    product_allowlist: [], open_signup: true, publisher_id: "acct_7f3", stake_usd: 25,
    additional_stake_usd: 0, balance_usd: 4, collateral_usd: 25, requires_mandate: false, ...changes,
  };
}

const PRIVATE = ["publisher_id", "stake_usd", "additional_stake_usd", "balance_usd", "collateral_usd", "requires_mandate"];
const MANIFEST: Answer = {
  product_id: "__PROJECT_SLUG__", capability_id: "__PROJECT_SLUG__.invoke@v1", name: "n",
  invoke_url: "https://provider.example.org/invoke", publisher_id: "community",
  provider_pubkey: Buffer.alloc(32, 7).toString("base64"), price_per_call_usd: 0.001,
  input_schema: { type: "object" }, output_schema: { type: "object" },
};

/** A hub that answers the two addresses this project asks, and records what it was sent. */
function hub(policy: Answer, register: [number, Answer] = [200, { price_per_call_usd: 0.001 }]) {
  const calls: Array<{ method: string; url: string; key: string; body?: Answer }> = [];
  const ask: Send = async (method, url, options = {}) => {
    calls.push({ method, url, key: options.key ?? "", body: options.body });
    if (url.endsWith("/supply/policy")) {
      const shown = Object.fromEntries(Object.entries(policy).filter(([name]) => options.key || !PRIVATE.includes(name)));
      return [200, shown];
    }
    return register;
  };
  return { ask, calls };
}

function project(overrides: Answer = {}): { manifestPath: string; envFile: string } {
  const directory = mkdtempSync(join(tmpdir(), "publish-"));
  const manifestPath = join(directory, "capability.json");
  writeFileSync(manifestPath, JSON.stringify({ ...MANIFEST, ...overrides }, null, 2), "utf8");
  return { manifestPath, envFile: join(directory, ".env") };
}

test("settings read the environment first, then the env file", () => {
  const { envFile } = project();
  writeFileSync(envFile, "# a comment\nAIMARKET_HUB_URL=https://hub.example.org/\nAIMARKET_API_KEY='from-file'\n", "utf8");
  assert.deepEqual(settings({}, envFile), ["https://hub.example.org", "from-file"]);
  assert.deepEqual(settings({ AIMARKET_API_KEY: "from-env" }, envFile), ["https://hub.example.org", "from-env"]);
  assert.deepEqual(settings({}, `${envFile}.absent`), ["https://modelmarket.dev", ""]);
});

test("a hub address that would expose the key is refused", () => {
  for (const address of ["http://hub.example.org", "https://user:pw@hub.example.org", "ftp://hub.example.org",
    "https://hub.example.org/?a=1", "not an address"]) {
    assert.throws(() => settings({ AIMARKET_HUB_URL: address }, "/nonexistent/.env"), Stop, address);
  }
  assert.equal(settings({ AIMARKET_HUB_URL: "http://127.0.0.1:9083" }, "/nonexistent/.env")[0], "http://127.0.0.1:9083");
});

test("local addresses are told from public ones", () => {
  for (const name of ["localhost", "127.0.0.1", "10.0.0.5", "192.168.1.9", "172.20.0.1", "169.254.1.1", "::1",
    "provider.internal", "printer.local", "buildbox"]) assert.equal(isLocal(name), true, name);
  for (const name of ["provider.example.org", "8.8.8.8", "2606:4700:4700::1111"]) assert.equal(isLocal(name), false, name);
});

test("the policy is told in sentences, with and without an account", () => {
  const address = "https://hub.example.org";
  const shown = Object.fromEntries(Object.entries(account()).filter(([name]) => !PRIVATE.includes(name)));
  const lines = policyLines(address, shown, false);
  assert.ok(lines.includes("  collateral: $25.00 posted before a capability is listed"));
  assert.ok(lines.includes("  responses signed with the provider key: required"));
  assert.ok(lines.includes("  publishes: at most 5 an hour") && lines.includes("  admission review: none"));
  assert.equal(lines.at(-1), "Set AIMARKET_API_KEY to see your own account. A key: https://hub.example.org/start?role=provider");
  const mine = policyLines(address, account({ stake_usd: 10, additional_stake_usd: 15 }), true);
  assert.ok(mine.includes("  publisher_id: acct_7f3") && mine.includes("  collateral still missing: $15.00"));
  assert.ok(policyLines(address, account(), true).includes("  collateral still missing: nothing"));
  assert.ok(policyLines(address, { ...shown, min_stake_usd: 0 }, false).includes("  collateral: none"));
});

test("the request names the account that owns the key", () => {
  const [body, problems] = prepare(MANIFEST, account());
  assert.deepEqual(problems, []);
  assert.equal(body.publisher_id, "acct_7f3");
  assert.equal(MANIFEST.publisher_id, "community", "the manifest in memory is not changed");
});

test("an address a hub cannot call stops the publish", () => {
  for (const address of ["http://127.0.0.1:8080/invoke", "http://provider.example.org/invoke", "https://localhost/invoke",
    "https://10.0.0.5/invoke", "https://provider.internal/invoke"]) {
    const [, problems] = prepare({ ...MANIFEST, invoke_url: address }, account());
    assert.equal(problems.length, 1, address);
    assert.match(problems[0]!, /must be a public https:\/\/ address/);
  }
});

test("everything that would stop a publish is listed at once", () => {
  const [, both] = prepare({ ...MANIFEST, invoke_url: "http://127.0.0.1:8080/invoke" }, null);
  assert.equal(both.length, 2);
  assert.match(both[1]!, /AIMARKET_API_KEY is not set/);
  const [, collateral] = prepare(MANIFEST, account({ stake_usd: 0, additional_stake_usd: 25 }));
  assert.equal(collateral.length, 1);
  assert.match(collateral[0]!, /collateral: \$25\.00 more is needed.*#2-stake-supply-security/);
});

test("policy needs no account and no manifest", async () => {
  const { ask, calls } = hub(account());
  const said: string[] = [];
  assert.equal(await run("policy", { environ: {}, ask, out: (line) => said.push(line), envFile: "/nonexistent/.env" }), 0);
  assert.deepEqual(calls.map((call) => [call.method, call.url, call.key]),
    [["GET", "https://modelmarket.dev/ai-market/v2/supply/policy", ""]]);
  assert.equal(said[0], "https://modelmarket.dev asks of a seller:");
  assert.ok(!said.includes("Your account:"));
});

test("a dry run prints the request and registers nothing", async () => {
  const { manifestPath, envFile } = project();
  const { ask, calls } = hub(account());
  const said: string[] = [];
  const code = await run("dry-run", { environ: { AIMARKET_API_KEY: "secret-key" }, ask, out: (line) => said.push(line), manifestPath, envFile });
  assert.equal(code, 0);
  assert.deepEqual(calls.map((call) => call.method), ["GET"], "only the policy was asked");
  const text = said.join("\n");
  assert.ok(text.includes("POST https://modelmarket.dev/ai-market/v2/supply/register") && text.includes('"publisher_id": "acct_7f3"'));
  assert.ok(text.includes("X-API-Key: set, not shown") && !text.includes("secret-key"));
  assert.equal(said.at(-1), "Ready. `npm run hub:publish` sends exactly this.");
  assert.equal(JSON.parse(readFileSync(manifestPath, "utf8")).publisher_id, "community", "a dry run writes nothing");
  const quiet: string[] = [];
  assert.equal(await run("dry-run", { environ: {}, ask: hub(account()).ask, out: (line) => quiet.push(line), manifestPath, envFile }), 1);
  assert.ok(quiet.includes("Not ready to publish:") && quiet.some((line) => line.includes("AIMARKET_API_KEY is not set")));
});

test("publish registers for the key's account and keeps the file in step", async () => {
  const { manifestPath, envFile } = project();
  const { ask, calls } = hub(account());
  const said: string[] = [];
  assert.equal(await run("publish", { environ: { AIMARKET_API_KEY: "secret-key" }, ask, out: (line) => said.push(line), manifestPath, envFile }), 0);
  const last = calls.at(-1)!;
  assert.deepEqual([last.method, last.url, last.key], ["POST", "https://modelmarket.dev/ai-market/v2/supply/register", "secret-key"]);
  assert.equal(last.body!.publisher_id, "acct_7f3");
  assert.equal(JSON.parse(readFileSync(manifestPath, "utf8")).publisher_id, "acct_7f3");
  assert.ok(said[0]!.startsWith("published __PROJECT_SLUG__/__PROJECT_SLUG__.invoke@v1 on https://modelmarket.dev as acct_7f3"));
  assert.ok(said.at(-1)!.includes("search?intent=") && !said.join("\n").includes("secret-key"));
});

test("publish stops before the request when something is missing", async () => {
  const { manifestPath, envFile } = project();
  const short = hub(account({ stake_usd: 0, additional_stake_usd: 25 }));
  await assert.rejects(run("publish", { environ: { AIMARKET_API_KEY: "k" }, ask: short.ask, out: () => {}, manifestPath, envFile }),
    /collateral: \$25\.00 more is needed/);
  assert.deepEqual(short.calls.map((call) => call.method), ["GET"], "nothing was sent to register");
  await assert.rejects(run("publish", { environ: {}, ask: hub(account()).ask, out: () => {}, manifestPath, envFile }),
    /AIMARKET_API_KEY is not set/);
});

test("a refusal of the hub is reported with its reason and changes nothing", async () => {
  const { manifestPath, envFile } = project();
  const refusing = hub(account(), [403, { detail: "an API key may only publish as its own account id" }]);
  await assert.rejects(run("publish", { environ: { AIMARKET_API_KEY: "k" }, ask: refusing.ask, out: () => {}, manifestPath, envFile }),
    /answered 403: an API key may only publish as its own account id/);
  assert.equal(JSON.parse(readFileSync(manifestPath, "utf8")).publisher_id, "community");
});

test("a manifest the validator refuses stops the run with the validator's reason", async () => {
  const { manifestPath, envFile } = project({ capability_id: "bad id" });
  await assert.rejects(run("dry-run", { environ: {}, ask: hub(account()).ask, out: () => {}, manifestPath, envFile }), Stop);
});
