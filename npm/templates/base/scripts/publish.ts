/**
 * Publish this provider to an AIMarket hub with your own account. Kept step for step with the
 * Python flavour's `publish.py`: the same three commands, the same checks, the same words.
 *
 *   npm run hub:policy     what the hub asks of a seller; with AIMARKET_API_KEY set, also where you stand
 *   npm run hub:dry-run    the request `hub:publish` would send, checked and printed; nothing is registered
 *   npm run hub:publish    register capability.json
 *
 * `hub:policy` and `hub:dry-run` need no account. `hub:publish` needs AIMARKET_API_KEY: the key of your
 * own account on the hub (for modelmarket.dev, https://modelmarket.dev/start?role=provider). The key is
 * read from the environment or from .env, travels in one header to the hub you named, and is never printed.
 *
 * No command here moves money. A hub asks a seller for collateral; posting it is one deliberate request
 * that the provider guide describes, and `hub:publish` stops and says how much is missing instead of
 * making it for you.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";

import { readManifest, validate } from "./validateManifest.js";

export const DEFAULT_HUB = "https://modelmarket.dev";
export const GUIDE = "https://github.com/alexar76/aicom/blob/main/docs/provider-onboarding.md";
const MANIFEST = "capability.json";
const TIMEOUT_MS = 30_000;
const MAX_ANSWER_BYTES = 262_144;
const COMMANDS = ["policy", "dry-run", "publish"] as const;

export type Answer = Record<string, unknown>;
export type Send = (method: string, url: string, options?: { key?: string; body?: Answer }) => Promise<[number, Answer]>;

/** A reason not to go on, written for the person who ran the command. */
export class Stop extends Error {}

/** Whether a hub on the internet cannot reach this host: loopback, a private range, a bare local name. */
export function isLocal(rawHostname: string): boolean {
  const name = rawHostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const kind = isIP(name);
  if (kind === 4) {
    const [a = 0, b = 0, c = 0] = name.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && c === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  if (kind === 6) {
    return name === "::" || name === "::1" || /^f[cd]/.test(name) || /^fe[89ab]/.test(name) || name.startsWith("::ffff:");
  }
  return name === "localhost" || !name.includes(".") || /\.(localhost|local|internal)$/.test(name);
}

/** `[hub, key]`: the environment first, then .env. The hub defaults to modelmarket.dev. */
export function settings(environ: Record<string, string | undefined> = process.env, envFile = ".env"): [string, string] {
  const values: Record<string, string> = {};
  let text = "";
  try {
    text = readFileSync(envFile, "utf8");
  } catch {
    text = "";
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    const at = trimmed.indexOf("=");
    if (at > 0 && !trimmed.startsWith("#")) {
      values[trimmed.slice(0, at).trim()] = trimmed.slice(at + 1).trim().replace(/^['"]|['"]$/g, "");
    }
  }
  const read = (name: string) => (environ[name] || values[name] || "").trim();
  const hub = (read("AIMARKET_HUB_URL") || DEFAULT_HUB).replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(hub);
  } catch {
    throw new Stop(`AIMARKET_HUB_URL is not an address: ${JSON.stringify(hub)}`);
  }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) {
    throw new Stop(`AIMARKET_HUB_URL must be a plain http(s) address, not ${JSON.stringify(hub)}`);
  }
  if (url.protocol !== "https:" && !isLocal(url.hostname)) {
    throw new Stop("AIMARKET_HUB_URL must use https: your key travels to it in a header");
  }
  return [hub, read("AIMARKET_API_KEY")];
}

/** One JSON request to the hub. The key goes in X-API-Key and nowhere else. */
export const send: Send = async (method, url, options = {}) => {
  const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "aimarket-provider-publish/1" };
  if (options.key) headers["X-API-Key"] = options.key;
  let body: string | undefined;
  if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers["Content-Type"] = "application/json";
  }
  let response: Response;
  try {
    // redirect "manual": a redirect would carry X-API-Key to whatever address the answer names.
    // It is an answer, not a new request.
    response = await fetch(url, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new Stop(`cannot reach ${url}: ${(error as Error).message}`);
  }
  const raw = Buffer.from(await response.arrayBuffer());
  if (raw.length > MAX_ANSWER_BYTES) throw new Stop(`${url} answered with more than ${MAX_ANSWER_BYTES} bytes`);
  let answer: unknown;
  try {
    answer = JSON.parse(raw.toString("utf8"));
  } catch {
    answer = { detail: raw.subarray(0, 300).toString("utf8") };
  }
  const object = answer !== null && typeof answer === "object" && !Array.isArray(answer);
  return [response.status, object ? (answer as Answer) : { detail: answer }];
};

function detail(answer: Answer): string {
  const value = answer.detail ?? answer;
  return typeof value === "string" ? value : JSON.stringify(value).slice(0, 600);
}

function amount(value: unknown): number {
  const number = typeof value === "number" ? value : Number.NaN;
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

function usd(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "an amount the hub did not state";
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** What the hub asks of a seller. With a key the answer also holds the caller's own account. */
export async function readPolicy(hub: string, key: string, ask: Send = send): Promise<Answer> {
  const [status, answer] = await ask("GET", `${hub}/ai-market/v2/supply/policy`, { key });
  if (status === 401 && key) {
    throw new Stop(`${hub} does not accept AIMARKET_API_KEY. A key of your own account: ${hub}/start?role=provider`);
  }
  if (status !== 200) throw new Stop(`${hub} answered ${status} when asked for its seller policy: ${detail(answer)}`);
  return answer;
}

/** The policy in sentences, and the caller's standing when the answer holds it. */
export function policyLines(hub: string, answer: Answer, hasKey: boolean): string[] {
  const minimum = amount(answer.min_stake_usd);
  const lines = [`${hub} asks of a seller:`];
  lines.push(minimum ? `  collateral: ${usd(minimum)} posted before a capability is listed` : "  collateral: none");
  lines.push(`  responses signed with the provider key: ${answer.require_response_signature ? "required" : "not required"}`);
  if (answer.publish_per_hour) lines.push(`  publishes: at most ${String(answer.publish_per_hour)} an hour`);
  const mode = typeof answer.admission_mode === "string" && answer.admission_mode ? answer.admission_mode : "off";
  lines.push(mode === "off" ? "  admission review: none" : `  admission review: ${mode} (the hub checks a capability before listing it)`);
  if (Array.isArray(answer.product_allowlist) && answer.product_allowlist.length) {
    lines.push("  products: only those the operator has listed");
  }
  if (answer.open_signup === false) lines.push("  accounts: created by the operator; there is no self-service sign-up");
  if ("publisher_id" in answer) {
    const missing = amount(answer.additional_stake_usd);
    lines.push(
      "Your account:",
      `  publisher_id: ${String(answer.publisher_id)}`,
      `  collateral posted: ${usd(answer.stake_usd)}`,
      missing ? `  collateral still missing: ${usd(missing)}` : "  collateral still missing: nothing",
      `  credit available: ${usd(answer.balance_usd)}`,
    );
    if (answer.requires_mandate) lines.push("  this account acts under a mandate: its key cannot post collateral");
  } else if (!hasKey) {
    lines.push(`Set AIMARKET_API_KEY to see your own account. A key: ${hub}/start?role=provider`);
  }
  return lines;
}

/**
 * `[body, problems]`: the request body `hub:publish` sends, and everything that would stop it.
 *
 * The body is the manifest with `publisher_id` set to the account the key belongs to: a hub lets a key
 * publish only as its own account, and the generated manifest says `community` until then.
 */
export function prepare(manifest: Answer, account: Answer | null): [Answer, string[]] {
  const body: Answer = { ...manifest };
  const problems: string[] = [];
  let reachable = false;
  try {
    const url = new URL(String(manifest.invoke_url ?? ""));
    reachable = url.protocol === "https:" && Boolean(url.hostname) && !isLocal(url.hostname);
  } catch {
    reachable = false;
  }
  if (!reachable) {
    problems.push(
      `invoke_url is ${JSON.stringify(manifest.invoke_url ?? null)}. A hub calls your provider from the internet, so it must ` +
        "be a public https:// address: deploy the provider, put its address in capability.json, run `npm run validate`.",
    );
  }
  if (account === null) {
    problems.push("AIMARKET_API_KEY is not set: a hub registers a capability for the account that owns the key.");
  } else {
    body.publisher_id = typeof account.publisher_id === "string" ? account.publisher_id : "";
    if (!body.publisher_id) problems.push("the hub did not name the account this key belongs to.");
    const missing = amount(account.additional_stake_usd);
    if (missing) {
      problems.push(
        `collateral: ${usd(missing)} more is needed before this hub lists a capability ` +
          `(${usd(account.stake_usd)} posted of ${usd(account.min_stake_usd)}). How to post it: ${GUIDE}#2-stake-supply-security`,
      );
      if (account.requires_mandate) {
        problems.push("this account acts under a mandate: its key cannot post collateral; ask the account's owner.");
      }
    }
  }
  return [body, problems];
}

/** The manifest, after the same structural check `npm run validate` runs. */
function loadManifest(path: string): Answer {
  try {
    validate(path);
  } catch (error) {
    throw new Stop((error as Error).message);
  }
  return readManifest(path);
}

/** Write the account's publisher_id into capability.json, so the file equals what the hub registered. */
function keepPublisherId(body: Answer, manifest: Answer, path: string): void {
  if (body.publisher_id === manifest.publisher_id) return;
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ ...manifest, publisher_id: body.publisher_id }, null, 2)}\n`, "utf8");
  renameSync(temporary, path);
}

export interface RunOptions {
  environ?: Record<string, string | undefined>;
  ask?: Send;
  out?: (line: string) => void;
  manifestPath?: string;
  envFile?: string;
}

export async function run(command: string, options: RunOptions = {}): Promise<number> {
  const ask = options.ask ?? send;
  const out = options.out ?? ((line: string) => console.log(line));
  const path = options.manifestPath ?? MANIFEST;
  const [hub, key] = settings(options.environ ?? process.env, options.envFile ?? ".env");
  if (command === "policy") {
    for (const line of policyLines(hub, await readPolicy(hub, key, ask), Boolean(key))) out(line);
    return 0;
  }

  const manifest = loadManifest(path);
  const account = key ? await readPolicy(hub, key, ask) : null;
  if (account !== null && !("publisher_id" in account)) {
    throw new Stop(`${hub} did not say which account AIMARKET_API_KEY belongs to`);
  }
  const [body, problems] = prepare(manifest, account);
  const target = `${hub}/ai-market/v2/supply/register`;

  if (command === "dry-run") {
    out(`POST ${target}`);
    out(`X-API-Key: ${key ? "set, not shown" : "not set"}`);
    out(JSON.stringify(body, null, 2));
    if (problems.length) {
      out("Not ready to publish:");
      for (const problem of problems) out(`  - ${problem}`);
      return 1;
    }
    out("Ready. `npm run hub:publish` sends exactly this.");
    return 0;
  }

  if (problems.length) throw new Stop(`not published:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
  const [status, answer] = await ask("POST", target, { key, body });
  if (status !== 200) {
    const hints: Record<number, string> = {
      400: "the hub refused the manifest or the collateral; the detail says which",
      401: "the hub does not accept this key",
      403: "the key, the publisher_id or the account's policy does not allow this publish",
      429: "this hub's hourly publish limit is used up; try again in an hour",
      503: "the hub's admission check is unavailable; nothing was registered",
    };
    const hint = hints[status];
    throw new Stop(`${hub} answered ${status}: ${detail(answer)}${hint ? `\n  (${hint})` : ""}`);
  }
  keepPublisherId(body, manifest, path);
  out(`published ${String(body.product_id)}/${String(body.capability_id)} on ${hub} as ${String(body.publisher_id)}`);
  if (answer.price_per_call_usd !== undefined && answer.price_per_call_usd !== null) {
    out(`  price: $${String(answer.price_per_call_usd)} a call`);
  }
  out(`  see it in search: ${hub}/ai-market/v2/search?intent=${encodeURIComponent(String(body.capability_id))}&limit=5`);
  return 0;
}

const USAGE = `npm run hub:policy     what the hub asks of a seller; with AIMARKET_API_KEY set, also where you stand
npm run hub:dry-run    the request hub:publish would send, checked and printed; nothing is registered
npm run hub:publish    register capability.json`;

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const command = argv[0] ?? "";
  if (argv.length !== 1 || !(COMMANDS as readonly string[]).includes(command)) {
    console.error(USAGE);
    return 2;
  }
  try {
    return await run(command);
  } catch (error) {
    if (error instanceof Stop) {
      console.error(error.message);
      return 1;
    }
    throw error;
  }
}

const entryPoint = process.argv[1] ?? "";
if (entryPoint.endsWith("publish.js") || entryPoint.endsWith("publish.ts")) {
  process.exitCode = await main();
}
