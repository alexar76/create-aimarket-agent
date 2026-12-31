# __PROJECT_NAME__

Generated AIMarket Protocol v2 `__AGENT_KIND__` provider — TypeScript, zero runtime dependencies.

```bash
npm install
npm run configure
npm test
npm run dev
npm run validate
npm run hub:policy
npm run hub:dry-run
```

`npm run configure` writes the Ed25519 public key into `capability.json`. Never commit `.env`.

## Publish

Publishing is your own step, with your own account on the hub. Nothing here does it for you, and no command in
this project moves money.

1. **See what the hub asks.** `npm run hub:policy` reads it from the hub, with no account: the collateral a
   seller posts before a capability is listed, whether responses must be signed (they are, by this project's
   key), how many publishes an hour.
2. **Deploy the provider** where the hub can call it: a public `https://` address. Put it in `capability.json`
   as `invoke_url` and run `npm run validate`. The address this project starts with,
   `http://127.0.0.1:8080/invoke`, is for your own machine only.
3. **Check the endpoint** before you have an account: see "Check the provider before publishing" below.
4. **Get a key** for your account (for modelmarket.dev: <https://modelmarket.dev/start?role=provider>) and put it
   in `.env` as `AIMARKET_API_KEY`. `npm run hub:policy` now also shows your account: its `publisher_id`, the
   collateral posted and what is still missing.
5. **Post the missing collateral**, if any. That is one request with your key, described in the
   [provider guide](https://github.com/alexar76/aicom/blob/main/docs/provider-onboarding.md#2-stake-supply-security).
   It locks credit you topped up; read the guide first.
6. **`npm run hub:dry-run`** prints the exact request and lists whatever would still stop it. It registers nothing.
7. **`npm run hub:publish`** sends it. The hub registers the capability for the account that owns the key, so
   `publisher_id` in `capability.json` becomes that account (it says `community` until then). The command ends
   with the address where you can see the capability in the hub's search.

Another hub: set `AIMARKET_HUB_URL` in `.env`. The same commands ask that hub.

## Check the provider before publishing

The AIMarket Playground's `/connect` route checks your public HTTPS endpoint without
a Hub token or stake. Import the configured `capability.json`, enter harmless test
input, and set the issued token in `AIMARKET_ONBOARDING_CHALLENGE` before restarting
the provider. This enables `/.well-known/aimarket-provider-check.json`; remove the
variable after the check. The test makes one real call and verifies the result's
schema and Ed25519 signature. Your service can incur its own execution costs.

For local checks and CI, use `aimarket-provider-check` from the Playground package
with `--allow-loopback`. [Setup and profile](https://play.modelmarket.dev/connect/guide).
Passing this profile does not certify the entire protocol or publish a capability.

## Provider identity

The Ed25519 provider key lives in `.aimarket/provider.key` with mode `0600` and is gitignored.
Back it up: changing it after publish invalidates the `provider_pubkey` registered with the Hub.
The provider accepts only the `product_id` and `capability_id` declared in `capability.json`;
never replace that check with a caller-selected signing identity. The validator rejects ambiguous
JSON, malformed Ed25519 keys, non-finite prices, and public HTTP invoke URLs.

Responses carry the replay-resistant AIMarket request-bound signature in `X-Provider-Signature`,
covering the capability, the product, the SHA-256 of the exact input, and the result. Keep those
request fields when extending `src/agent.ts`.

The signed envelope is canonical JSON with code-point-sorted keys, identical to the envelope the
Python provider signs — a verifier written in either language accepts both. Keep signed numbers on
integers: JavaScript renders `1.0` as `1` and Python renders it as `1.0`, and a float that crosses
the language boundary inside a signed result can therefore break verification.

The Dockerfile is a development image; mount the same key as a secret before containerizing a
published provider. Keep the container port private until an HTTPS ingress adds production traffic,
concurrency, and rate limits. The generated endpoint authenticates its output with a signature; it
does not authenticate or bill clients that bypass Hub.

```bash
docker build -t __PROJECT_SLUG__ .
docker run --read-only --tmpfs /tmp -p 127.0.0.1:8080:8080 -v __PROJECT_SLUG__-key:/data __PROJECT_SLUG__
```
