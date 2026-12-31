.PHONY: configure dev test validate policy publish-dry-run publish

configure:
	uv run python configure_provider.py

dev: configure
	uv run python agent.py

test:
	uv run pytest -q

validate: configure
	uv run python validate_manifest.py

# What the hub asks of a seller. No account needed; with AIMARKET_API_KEY set, also where you stand.
policy:
	uv run python publish.py policy

# The request `make publish` would send, checked and printed. Registers nothing.
publish-dry-run: configure
	uv run python publish.py dry-run

# Registers capability.json for the account that owns AIMARKET_API_KEY. Moves no money.
publish: configure
	uv run python publish.py publish
