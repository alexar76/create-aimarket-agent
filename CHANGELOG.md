# Changelog

Notable changes to `create-aimarket-agent`. Earlier releases: the git history.

## 0.1.3 — not published

### Added
- **A generated project can publish itself, with the owner's own account.** Until now its README said "publish
  deliberately with the AIMarket Hub CLI" and `make publish-dry-run` printed one line naming `aimarket publish` and a
  hub on `127.0.0.1:9083`. That command belongs to the hub package and sends an operator's publish token, which a
  newcomer has not got; and the manifest's `publisher_id: "community"` made a hub answer 403 to a key of an ordinary
  account (seen on 30 December 2026: the project ran, eight tests passed, and the way to a hub ended there). Both
  flavours now carry three commands, the same checks and the same words:
  `make policy` / `npm run hub:policy` reads from the hub what it asks of a seller, with no account (for
  modelmarket.dev on 31 December: $25.00 collateral, signed responses, five publishes an hour), and with
  `AIMARKET_API_KEY` set also the caller's own standing; `make publish-dry-run` / `npm run hub:dry-run` prints the exact
  request and lists everything that would stop it; `make publish` / `npm run hub:publish` registers the capability for
  the account that owns the key and writes that account into `capability.json` as `publisher_id`.
- No command moves money: when collateral is missing, `publish` stops, says how much, and links the guide. The key is
  read from the environment or `.env`, travels in one header to the hub named in `AIMARKET_HUB_URL`, is never printed,
  and a redirect is not followed with it. An `invoke_url` a hub cannot call from the internet stops the publish.
- The generated README has the steps in order under "Publish"; `.env.example` names `AIMARKET_API_KEY`.

### Changed
- The READMEs and the TypeScript guide said in five languages that the npm generator was not published. It has been
  on npm since 27 December 2026: they give `npx create-aimarket-agent my-agent`. The THEMIS tutorial and the TypeScript
  guide publish with the project's own commands, not with `aimarket publish`.

### Tests
- 13 tests in each generated project (`test_publish.py`, `test/publish.test.ts`) against a hub that answers as the
  real one does; checked in gVisor on 31 December 2026: a Python project 29 passed, a TypeScript project 39 passed,
  both read the live hub's policy without an account, and `npx -y create-aimarket-agent@0.1.2` builds a project whose
  26 tests pass.

## 0.1.2 — 2026-11-08

### Changed
- A new agent's `pyproject.toml` asks for `cryptography>=50.0.2` and `fastapi>=0.162.0` (previously `>=44` and
  `>=0.115`), the floors the rest of the ecosystem moved to on 2026-11-07.

## 0.1.1 — 2026-11-03

### Changed
- The generated agent serves `/.well-known/aimarket-provider-check.json` when `AIMARKET_ONBOARDING_CHALLENGE` holds an
  issued token (64 hex characters), so the AIMarket Playground's `/connect` check can verify the provider before it is
  published; without a valid token the route answers 404. The README explains the check, and a test covers the route.
- The generated GitHub workflow pins `actions/checkout` and `actions/setup-python` to commit SHAs.
