import json

import pytest

import publish


def account(**changes):
    return {"min_stake_usd": 25.0, "require_response_signature": True, "publish_per_hour": 5, "admission_mode": "off",
            "product_allowlist": [], "open_signup": True, "publisher_id": "acct_7f3", "stake_usd": 25.0,
            "additional_stake_usd": 0.0, "balance_usd": 4.0, "collateral_usd": 25.0, "requires_mandate": False, **changes}


MANIFEST = {"product_id": "__PROJECT_SLUG__", "capability_id": "__PROJECT_SLUG__.invoke@v1", "publisher_id": "community",
            "invoke_url": "https://provider.example.org/invoke", "provider_pubkey": "x"}


def test_settings_read_the_environment_first_then_the_env_file(tmp_path):
    env = tmp_path / ".env"
    env.write_text("# a comment\nAIMARKET_HUB_URL=https://hub.example.org/\nAIMARKET_API_KEY='from-file'\n", encoding="utf-8")
    assert publish.settings({}, env) == ("https://hub.example.org", "from-file")
    assert publish.settings({"AIMARKET_API_KEY": "from-env"}, env) == ("https://hub.example.org", "from-env")
    assert publish.settings({}, tmp_path / "absent") == ("https://modelmarket.dev", "")


@pytest.mark.parametrize("hub", ["http://hub.example.org", "https://user:pw@hub.example.org", "ftp://hub.example.org",
                                 "https://hub.example.org/?a=1", "not an address"])
def test_a_hub_address_that_would_expose_the_key_is_refused(hub, tmp_path):
    with pytest.raises(publish.Stop):
        publish.settings({"AIMARKET_HUB_URL": hub}, tmp_path / "absent")
    assert publish.settings({"AIMARKET_HUB_URL": "http://127.0.0.1:9083"}, tmp_path / "absent")[0] == "http://127.0.0.1:9083"


def test_the_policy_is_told_in_sentences_with_and_without_an_account():
    hub = "https://hub.example.org"
    public = {k: v for k, v in account().items() if k in ("min_stake_usd", "require_response_signature", "publish_per_hour",
                                                         "admission_mode", "product_allowlist", "open_signup")}
    lines = publish.policy_lines(hub, public, has_key=False)
    assert "  collateral: $25.00 posted before a capability is listed" in lines
    assert "  responses signed with the provider key: required" in lines
    assert "  publishes: at most 5 an hour" in lines and "  admission review: none" in lines
    assert lines[-1] == "Set AIMARKET_API_KEY to see your own account. A key: https://hub.example.org/start?role=provider"
    mine = publish.policy_lines(hub, account(stake_usd=10.0, additional_stake_usd=15.0), has_key=True)
    assert "  publisher_id: acct_7f3" in mine and "  collateral still missing: $15.00" in mine
    assert "  collateral still missing: nothing" in publish.policy_lines(hub, account(), has_key=True)
    assert "  collateral: none" in publish.policy_lines(hub, {**public, "min_stake_usd": 0}, has_key=False)


def test_the_request_names_the_account_that_owns_the_key():
    body, problems = publish.prepare(MANIFEST, account())
    assert problems == [] and body["publisher_id"] == "acct_7f3"
    assert MANIFEST["publisher_id"] == "community", "the manifest in memory is not changed"


@pytest.mark.parametrize("url", ["http://127.0.0.1:8080/invoke", "http://provider.example.org/invoke",
                                 "https://localhost/invoke", "https://10.0.0.5/invoke", "https://provider.internal/invoke"])
def test_an_address_a_hub_cannot_call_stops_the_publish(url):
    _, problems = publish.prepare({**MANIFEST, "invoke_url": url}, account())
    assert len(problems) == 1 and "must be a public https:// address" in problems[0]


def test_everything_that_would_stop_a_publish_is_listed_at_once():
    _, problems = publish.prepare({**MANIFEST, "invoke_url": "http://127.0.0.1:8080/invoke"}, None)
    assert len(problems) == 2 and "AIMARKET_API_KEY is not set" in problems[1]
    _, problems = publish.prepare(MANIFEST, account(stake_usd=0.0, additional_stake_usd=25.0))
    assert len(problems) == 1 and "collateral: $25.00 more is needed" in problems[0] and "#2-stake-supply-security" in problems[0]


class Hub:
    """A hub that answers the two addresses this project asks, and records what it was sent."""

    def __init__(self, policy, register=(200, {"price_per_call_usd": 0.001})):
        self.policy, self.register, self.calls = policy, register, []

    def __call__(self, method, url, *, key="", body=None):
        self.calls.append((method, url, key, body))
        if url.endswith("/supply/policy"):
            return 200, {k: v for k, v in self.policy.items() if key or k not in
                         ("publisher_id", "stake_usd", "additional_stake_usd", "balance_usd", "collateral_usd", "requires_mandate")}
        return self.register


@pytest.fixture
def project(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    (tmp_path / "capability.json").write_text(json.dumps({
        "product_id": "__PROJECT_SLUG__", "capability_id": "__PROJECT_SLUG__.invoke@v1", "name": "n",
        "invoke_url": "https://provider.example.org/invoke", "publisher_id": "community",
        "provider_pubkey": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", "price_per_call_usd": 0.001,
        "input_schema": {"type": "object"}, "output_schema": {"type": "object"}}), encoding="utf-8")
    return tmp_path


def test_policy_needs_no_account_and_no_manifest(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    hub, said = Hub(account()), []
    assert publish.run("policy", environ={}, send=hub, out=said.append) == 0
    assert hub.calls == [("GET", "https://modelmarket.dev/ai-market/v2/supply/policy", "", None)]
    assert said[0] == "https://modelmarket.dev asks of a seller:" and "Your account:" not in said


def test_a_dry_run_prints_the_request_and_registers_nothing(project):
    hub, said = Hub(account()), []
    assert publish.run("dry-run", environ={"AIMARKET_API_KEY": "secret-key"}, send=hub, out=said.append) == 0
    assert [c[0] for c in hub.calls] == ["GET"], "only the policy was asked"
    text = "\n".join(said)
    assert "POST https://modelmarket.dev/ai-market/v2/supply/register" in text and '"publisher_id": "acct_7f3"' in text
    assert "X-API-Key: set, not shown" in text and "secret-key" not in text
    assert said[-1] == "Ready. `make publish` sends exactly this."
    assert json.loads((project / "capability.json").read_text())["publisher_id"] == "community", "a dry run writes nothing"
    said.clear()
    assert publish.run("dry-run", environ={}, send=Hub(account()), out=said.append) == 1
    assert "Not ready to publish:" in said and any("AIMARKET_API_KEY is not set" in line for line in said)


def test_publish_registers_for_the_keys_account_and_keeps_the_file_in_step(project):
    hub, said = Hub(account()), []
    assert publish.run("publish", environ={"AIMARKET_API_KEY": "secret-key"}, send=hub, out=said.append) == 0
    method, url, key, body = hub.calls[-1]
    assert (method, url, key) == ("POST", "https://modelmarket.dev/ai-market/v2/supply/register", "secret-key")
    assert body["publisher_id"] == "acct_7f3" and body["capability_id"] == "__PROJECT_SLUG__.invoke@v1"
    assert json.loads((project / "capability.json").read_text())["publisher_id"] == "acct_7f3"
    assert said[0].startswith("published __PROJECT_SLUG__/__PROJECT_SLUG__.invoke@v1 on https://modelmarket.dev as acct_7f3")
    assert "search?intent=" in said[-1] and "secret-key" not in "\n".join(said)


def test_publish_stops_before_the_request_when_something_is_missing(project):
    hub = Hub(account(stake_usd=0.0, additional_stake_usd=25.0))
    with pytest.raises(publish.Stop, match="collateral: \\$25.00 more is needed"):
        publish.run("publish", environ={"AIMARKET_API_KEY": "k"}, send=hub, out=lambda _: None)
    assert [c[0] for c in hub.calls] == ["GET"], "nothing was sent to register"
    with pytest.raises(publish.Stop, match="AIMARKET_API_KEY is not set"):
        publish.run("publish", environ={}, send=Hub(account()), out=lambda _: None)


def test_a_refusal_of_the_hub_is_reported_with_its_reason_and_changes_nothing(project):
    hub = Hub(account(), register=(403, {"detail": "an API key may only publish as its own account id"}))
    with pytest.raises(publish.Stop, match="answered 403: an API key may only publish as its own account id"):
        publish.run("publish", environ={"AIMARKET_API_KEY": "k"}, send=hub, out=lambda _: None)
    assert json.loads((project / "capability.json").read_text())["publisher_id"] == "community"


def test_a_redirect_is_never_followed_with_the_key():
    assert publish._NoRedirect().redirect_request(None, None, 302, "Found", {}, "https://elsewhere.example/") is None


def test_the_command_line_names_its_three_commands(capsys):
    assert publish.main([]) == 2 and publish.main(["deploy"]) == 2
    assert "python publish.py policy" in capsys.readouterr().err
