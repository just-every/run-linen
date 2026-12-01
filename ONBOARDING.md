# Onboarding Linen

Start Linen from nothing with one line:

```sh
npx -y @runeditrun/rer@0.2.134 dev just-every/run-linen
```

Without Node, `curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-linen` does the same. To prepare it yourself, run `npx -y @runeditrun/rer@0.2.134 install just-every/run-linen`, then from the Linen edition directory use the installed RER commands:

```sh
rer setup
rer dev
```

RER prints the local application address as `RER_READY` or `RER_OPEN` and selects
an available port. The installed Base Lobby is served at `/`, first-run owner
confirmation at `/setup`, and the Linen application at `/app`. Base authentication
is bridged to Linen's existing native account and workspace data; setup does not
create a second product identity or reset existing D1 state.

Linen starts without seeded accounts, requests or provider outcomes. The owner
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

## Source checkout in a headless shell

Run from the checkout root. The checkout uses the exact Node version in
`.node-version` (22.20.0) and pnpm version in `package.json` (10.12.4). A newer
Node can launch RER, which will still try to acquire the exact runtime. If RER
cannot download either runtime directly and npm works through your package
registry, install the pinned pnpm into a user-owned path and run RER through
npm's pinned Node. These package-manager commands are for source contributors.

```sh
linen_tools="$HOME/.cache/linen-source-tools"
npm install --prefix "$linen_tools" --no-save pnpm@10.12.4
export PATH="$linen_tools/node_modules/.bin:$PATH"
npm exec --yes --package=node@22.20.0 --package=@runeditrun/rer@0.2.134 -- \
  rer setup --non-interactive --owner-email owner@linen.example.test
npm exec --yes --package=node@22.20.0 -- \
  node node_modules/@runeditrun/rer/bin/rer.mjs dev --foreground
```

With the exact Node and pnpm already on PATH and RER installed, the last two
commands are simply `rer setup --non-interactive --owner-email owner@linen.example.test`
and `rer dev --foreground`. Use your own owner email for a workspace you intend to keep.
The development mail setting suppresses outbound email. Keep the generated
local settings private and use the ready address reported by RER for this
checkout. Leave the dev command running while you open the Lobby or use the app.

For headless owner entry, RER prepares Chromium on the first run. Allow time
for that download and for the first render. In a container that leaves exited
child processes unreaped, `rer setup` can exit 1 during cleanup after printing
**First owner claimed**. Run `rer dev --foreground` in the same checkout so RER
can reuse the saved owner and database. Wait for `RER_READY`. Keep the
`RER_OPEN` owner-entry URL private, and confirm the owner on **Finish setup**
if the app presents that page. After setup, developers can install the
checkout's Playwright Chromium with
`pnpm exec playwright install chromium`.

With an owner session, continue with [Adapt Linen to a business](docs/adapt-linen.md).
