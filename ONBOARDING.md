# Onboarding Linen

Start Linen from nothing with one line:

```sh
npx -y @runeditrun/rer dev just-every/run-linen
```

Without Node, `curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-linen` does the same. To prepare it yourself, run `npx -y @runeditrun/rer install just-every/run-linen`, then from the Linen edition directory use the installed RER commands:

```sh
rer setup
rer dev
```

RER prints the local application address as `RER_READY` or `RER_OPEN` and selects
an available port. The installed Base Lobby is served at `/`, first-run owner
confirmation at `/setup`, and the Linen application at `/app`. Base authentication
is bridged to Linen's existing native account and workspace data; setup does not
create a second product identity or reset existing D1 state.

### Start with the company's help desk

Pass a checkout-relative answers file to `rer setup --answers .rer/answers.json`.
Set `OWNER_EMAIL` separately from the company's public address. Include the
company details in `company`. For example:

```json
{
  "OWNER_EMAIL": "owner@example.test",
  "company": {
    "name": "Harborlight Cycle Works",
    "email": "hello@example.test",
    "supportEmail": "help@example.test",
    "requestTypes": [
      { "name": "Workshop tablet help" },
      { "name": "Inventory system access" }
    ]
  }
}
```

On a new installation, the signed-out home page opens the company help desk.
The contact is `supportEmail` if given, otherwise `email`; if there is no email,
the page links to the company website when supplied. These contact details are
public. Employees sign in to submit and follow requests at `/app` using Linen's
existing accounts. The first owner confirms their account at `/setup`.

`requestTypes` are internal IT requests handled by staff. If omitted, Linen
starts with three request types for IT issues, work devices, and software or
access help. Pass an empty list to use only the general request form. Setup
trims names and creates one entry per distinct name during the first owner
claim, recording the installer in the workspace audit. Repeating setup leaves the installed desk and its catalog as
they are. Set up the public landing and starter catalog before the first owner
claim. Keep the answers in the company's own checkout. For production, RER
requires an explicit public support email and company request types when the
seed's defaults are still in use. An owner can deliberately accept the defaults
with its `--allow-seed-defaults` option.

Linen starts without seeded employee accounts, tickets or provider outcomes. The owner
must still choose real provider accounts, scopes, retention and recovery policy,
and supply credentials and consents privately where required. Discovery and
setup do not grant action authority. See [OPERATIONS.md](OPERATIONS.md) for
provider and data boundaries and [ACCEPTANCE.md](ACCEPTANCE.md) for the complete
employee and flagship gates.

The public operating surface is the `rer` command family. Repository package
scripts and `scripts/install.mjs` are implementation details, not supported
onboarding commands. Local installation does not publish a product, configure a
tenant, deploy a Worker or establish provider, hosted or owner acceptance.
Provider, hosted and owner acceptance remain unproven.
