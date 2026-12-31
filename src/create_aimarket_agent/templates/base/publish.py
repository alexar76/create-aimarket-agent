"""Publish this provider to an AIMarket hub with your own account.

    python publish.py policy     # what the hub asks of a seller; with AIMARKET_API_KEY set, also where you stand
    python publish.py dry-run    # the request `publish` would send, checked and printed; nothing is registered
    python publish.py publish    # register capability.json

`policy` and `dry-run` need no account. `publish` needs AIMARKET_API_KEY: the key of your own account on the
hub (for modelmarket.dev, https://modelmarket.dev/start?role=provider). The key is read from the environment or
from .env, travels in one header to the hub you named, and is never printed.

No command here moves money. A hub asks a seller for collateral; posting it is one deliberate request that the
provider guide describes, and `publish` stops and says how much is missing instead of making it for you.
"""

from __future__ import annotations

import contextlib
import io
import ipaddress
import json
import os
import sys
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit

import validate_manifest

DEFAULT_HUB = "https://modelmarket.dev"
GUIDE = "https://github.com/alexar76/aicom/blob/main/docs/provider-onboarding.md"
TIMEOUT_S = 30
MAX_ANSWER_BYTES = 262_144

Send = Callable[..., tuple[int, dict[str, Any]]]


class Stop(Exception):
    """A reason not to go on, written for the person who ran the command."""


def _is_local(hostname: str) -> bool:
    """Whether a hub on the internet cannot reach this host: loopback, a private range, a bare local name."""
    name = hostname.casefold().rstrip(".")
    try:
        return not ipaddress.ip_address(name).is_global
    except ValueError:
        pass
    return name == "localhost" or "." not in name or name.endswith((".localhost", ".local", ".internal"))


def settings(environ: Mapping[str, str] = os.environ, env_file: Path = Path(".env")) -> tuple[str, str]:
    """``(hub, key)``: the environment first, then .env. The hub defaults to modelmarket.dev."""
    values: dict[str, str] = {}
    try:
        lines = env_file.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeError):
        lines = []
    for line in lines:
        name, separator, value = line.strip().partition("=")
        if separator and name and not name.startswith("#"):
            values[name.strip()] = value.strip().strip("'\"")

    def read(name: str) -> str:
        return (environ.get(name) or values.get(name) or "").strip()

    hub = (read("AIMARKET_HUB_URL") or DEFAULT_HUB).rstrip("/")
    try:
        url = urlsplit(hub)
        _ = url.port
    except ValueError:
        raise Stop(f"AIMARKET_HUB_URL is not an address: {hub!r}") from None
    if url.scheme not in {"http", "https"} or not url.hostname or url.username or url.password or url.query or url.fragment:
        raise Stop(f"AIMARKET_HUB_URL must be a plain http(s) address, not {hub!r}")
    if url.scheme != "https" and not _is_local(url.hostname):
        raise Stop("AIMARKET_HUB_URL must use https: your key travels to it in a header")
    return hub, read("AIMARKET_API_KEY")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect would carry X-API-Key to whatever address the answer names. It is an answer, not a new request."""

    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


def send(method: str, url: str, *, key: str = "", body: dict[str, Any] | None = None) -> tuple[int, dict[str, Any]]:
    """One JSON request to the hub: ``(status, answer)``. The key goes in X-API-Key and nowhere else."""
    headers = {"Accept": "application/json", "User-Agent": "aimarket-provider-publish/1"}
    data = None
    if key:
        headers["X-API-Key"] = key
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)  # noqa: S310 - scheme checked in settings()
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(request, timeout=TIMEOUT_S) as response:
            status, raw = response.status, response.read(MAX_ANSWER_BYTES + 1)
    except urllib.error.HTTPError as exc:
        status, raw = exc.code, exc.read(MAX_ANSWER_BYTES + 1)
    except (urllib.error.URLError, OSError) as exc:
        raise Stop(f"cannot reach {url}: {getattr(exc, 'reason', exc)}") from None
    if len(raw) > MAX_ANSWER_BYTES:
        raise Stop(f"{url} answered with more than {MAX_ANSWER_BYTES} bytes")
    try:
        answer = json.loads(raw.decode("utf-8"))
    except (UnicodeError, ValueError):
        answer = {"detail": raw[:300].decode("utf-8", "replace")}
    return status, answer if isinstance(answer, dict) else {"detail": answer}


def _detail(answer: Mapping[str, Any]) -> str:
    detail = answer.get("detail", answer)
    return detail if isinstance(detail, str) else json.dumps(detail, ensure_ascii=False)[:600]


def _usd(value: Any) -> str:
    try:
        return f"${float(value):,.2f}"
    except (TypeError, ValueError):
        return "an amount the hub did not state"


def _amount(value: Any) -> float:
    try:
        return max(0.0, float(value))
    except (TypeError, ValueError):
        return 0.0


def read_policy(hub: str, key: str, send: Send = send) -> dict[str, Any]:
    """What the hub asks of a seller. With a key the answer also holds the caller's own account."""
    status, answer = send("GET", f"{hub}/ai-market/v2/supply/policy", key=key)
    if status == 401 and key:
        raise Stop(f"{hub} does not accept AIMARKET_API_KEY. A key of your own account: {hub}/start?role=provider")
    if status != 200:
        raise Stop(f"{hub} answered {status} when asked for its seller policy: {_detail(answer)}")
    return answer


def policy_lines(hub: str, answer: Mapping[str, Any], *, has_key: bool) -> list[str]:
    """The policy in sentences, and the caller's standing when the answer holds it."""
    minimum = _amount(answer.get("min_stake_usd"))
    lines = [f"{hub} asks of a seller:"]
    lines.append(f"  collateral: {_usd(minimum)} posted before a capability is listed" if minimum else "  collateral: none")
    lines.append("  responses signed with the provider key: "
                 + ("required" if answer.get("require_response_signature") else "not required"))
    if answer.get("publish_per_hour"):
        lines.append(f"  publishes: at most {answer['publish_per_hour']} an hour")
    mode = str(answer.get("admission_mode") or "off")
    lines.append("  admission review: none" if mode == "off" else f"  admission review: {mode} (the hub checks a capability before listing it)")
    if answer.get("product_allowlist"):
        lines.append("  products: only those the operator has listed")
    if answer.get("open_signup") is False:
        lines.append("  accounts: created by the operator; there is no self-service sign-up")
    if "publisher_id" in answer:
        missing = _amount(answer.get("additional_stake_usd"))
        lines += [
            "Your account:",
            f"  publisher_id: {answer['publisher_id']}",
            f"  collateral posted: {_usd(answer.get('stake_usd'))}",
            f"  collateral still missing: {_usd(missing)}" if missing else "  collateral still missing: nothing",
            f"  credit available: {_usd(answer.get('balance_usd'))}",
        ]
        if answer.get("requires_mandate"):
            lines.append("  this account acts under a mandate: its key cannot post collateral")
    elif not has_key:
        lines.append(f"Set AIMARKET_API_KEY to see your own account. A key: {hub}/start?role=provider")
    return lines


def prepare(manifest: Mapping[str, Any], account: Mapping[str, Any] | None) -> tuple[dict[str, Any], list[str]]:
    """``(body, problems)``: the request body `publish` sends, and everything that would stop it.

    The body is the manifest with ``publisher_id`` set to the account the key belongs to: a hub lets a key
    publish only as its own account, and the generated manifest says ``community`` until then.
    """
    body = dict(manifest)
    problems: list[str] = []
    url = urlsplit(str(manifest.get("invoke_url") or ""))
    if url.scheme != "https" or not url.hostname or _is_local(url.hostname):
        problems.append(
            f"invoke_url is {manifest.get('invoke_url')!r}. A hub calls your provider from the internet, so it must "
            "be a public https:// address: deploy the provider, put its address in capability.json, run `make validate`."
        )
    if account is None:
        problems.append("AIMARKET_API_KEY is not set: a hub registers a capability for the account that owns the key.")
    else:
        body["publisher_id"] = str(account.get("publisher_id") or "")
        if not body["publisher_id"]:
            problems.append("the hub did not name the account this key belongs to.")
        missing = _amount(account.get("additional_stake_usd"))
        if missing:
            problems.append(
                f"collateral: {_usd(missing)} more is needed before this hub lists a capability "
                f"({_usd(account.get('stake_usd'))} posted of {_usd(account.get('min_stake_usd'))}). "
                f"How to post it: {GUIDE}#2-stake-supply-security"
            )
        if account.get("requires_mandate") and missing:
            problems.append("this account acts under a mandate: its key cannot post collateral; ask the account's owner.")
    return body, problems


def _load_manifest() -> dict[str, Any]:
    """The manifest, after the same structural check `make validate` runs (it exits with the reason)."""
    with contextlib.redirect_stdout(io.StringIO()):  # its one line of success belongs to `make validate`
        validate_manifest.main()
    return validate_manifest.read_manifest()


def _keep_publisher_id(body: Mapping[str, Any], manifest: Mapping[str, Any]) -> None:
    """Write the account's publisher_id into capability.json, so the file equals what the hub registered."""
    if body.get("publisher_id") == manifest.get("publisher_id"):
        return
    path = validate_manifest.MANIFEST
    temporary = path.with_suffix(".json.tmp")
    temporary.write_text(json.dumps({**manifest, "publisher_id": body["publisher_id"]}, ensure_ascii=False, indent=2) + "\n",
                         encoding="utf-8")
    temporary.replace(path)


def run(command: str, *, environ: Mapping[str, str] = os.environ, send: Send = send, out: Callable[[str], None] = print) -> int:
    hub, key = settings(environ)
    if command == "policy":
        for line in policy_lines(hub, read_policy(hub, key, send), has_key=bool(key)):
            out(line)
        return 0

    manifest = _load_manifest()
    account = read_policy(hub, key, send) if key else None
    if account is not None and "publisher_id" not in account:
        raise Stop(f"{hub} did not say which account AIMARKET_API_KEY belongs to")
    body, problems = prepare(manifest, account)
    target = f"{hub}/ai-market/v2/supply/register"

    if command == "dry-run":
        out(f"POST {target}")
        out(f"X-API-Key: {'set, not shown' if key else 'not set'}")
        out(json.dumps(body, ensure_ascii=False, indent=2))
        if problems:
            out("Not ready to publish:")
            for problem in problems:
                out(f"  - {problem}")
            return 1
        out("Ready. `make publish` sends exactly this.")
        return 0

    if problems:
        raise Stop("not published:\n" + "\n".join(f"  - {p}" for p in problems))
    status, answer = send("POST", target, key=key, body=body)
    if status != 200:
        hints = {
            400: "the hub refused the manifest or the collateral; the detail says which",
            401: "the hub does not accept this key",
            403: "the key, the publisher_id or the account's policy does not allow this publish",
            429: "this hub's hourly publish limit is used up; try again in an hour",
            503: "the hub's admission check is unavailable; nothing was registered",
        }
        raise Stop(f"{hub} answered {status}: {_detail(answer)}" + (f"\n  ({hints[status]})" if status in hints else ""))
    _keep_publisher_id(body, manifest)
    out(f"published {body.get('product_id')}/{body.get('capability_id')} on {hub} as {body['publisher_id']}")
    if answer.get("price_per_call_usd") is not None:
        out(f"  price: ${answer['price_per_call_usd']} a call")
    out(f"  see it in search: {hub}/ai-market/v2/search?intent={quote(str(body.get('capability_id')), safe='')}&limit=5")
    return 0


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1 or args[0] not in {"policy", "dry-run", "publish"}:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    try:
        return run(args[0])
    except Stop as stop:
        print(stop, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
