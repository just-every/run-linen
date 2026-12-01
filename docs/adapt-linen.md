# Adapt Linen to a business

Start with a fresh local checkout from the [source setup instructions](../ONBOARDING.md#source-checkout-in-a-headless-shell). Finish the first-run confirmation and work in the signed-in `/app`. Keep your business values in an example directory or your installation's settings. The [Northwind Freight profile](../examples/northwind-freight/README.md) shows what to record.

| What you want to change | Where to change it |
| --- | --- |
| Portal name, colours, logo and wording | In **Settings → Connections & setup → Portal branding**, set **Portal name**, **Primary color**, **Accent color** and an optional **New request prompt**. The name and colours appear in the signed-in portal. The prompt labels the new-request message box. |
| A site, branch, depot or terminal on a request | In **Portal branding**, set **Location field label** and enter the approved choices one per line. The list appears on new requests and is optional. Leave both fields blank to disable it. |
| Default assignment | Create an agent group, then add a routing rule with no conditions. Place it after any specific rules you want to take precedence. See [the Northwind example](../examples/northwind-freight/README.md#route-new-requests-to-dispatch). |
| A spreadsheet of requests by location | In **Reports → Custom reports → Build a custom report**, choose **Tickets** and **Location**. Select **Preview report**, save the report, then use **Export CSV** or **Export XLSX**. Add **Record ID** and **Title** to identify individual tickets, or group by **Location** for counts. |

## What the location setting connects

The new-request form submits a selected value as `portalLocation` on
`POST /api/v1/work` or `POST /api/v1/requests`. It must be a configured choice.
Linen stores it in the native ticket's `context.location`. The queue displays
that value and the ticket shows it as **Place**. Agent search matches recorded
locations within current ticket access, including after the dropdown is disabled.
Employee search continues to find reviewed knowledge. Reports and their
downloads use the stable column name `location` and existing report scope
for normal, non-HR tickets. Earlier records without a location export a blank
cell. Removing a choice preserves locations already recorded on tickets.

Leave the field unset when the location is unknown. Existing channels and
integrations can continue sending their usual requests and any existing
`context.location`. Put operational labels in the choices, such as depot
names. Each workspace's choices are visible to its signed-in members.

## Back up or move the configuration

The local `rer export` and `rer import` backup workflow carries the portal
settings, recorded ticket locations, and routing configuration. The in-app
workspace archive restores ticket locations with the tickets and retains portal
branding and shared routing configuration in owner-only import history. The
destination owner sets those preferences in the portal before taking requests.
The archive dry run reports these records in its history-only count.

Report CSV and XLSX downloads are spreadsheets for analysis. Use a native
archive to move tickets and their recorded locations to another installation.

The owner API is `GET /api/v1/branding` and `POST /api/v1/branding`. Send the
current branding revision, or `0` on an unbranded workspace. The new
`requestPrompt` and `intakeLocation` properties can be omitted to retain the
current value or set to `null` to clear it. `intakeLocation` takes a label and
an ordered list of 1 to 30 distinct choices. The [profile JSON](../examples/northwind-freight/profile.json)
supplies an example payload. Use a normal owner session and the app's
same-origin CSRF handling for writes.

## Source contributor checks

The location setting follows the existing request and report schemas. For
other field types, an owner can define desk fields through
`POST /api/v1/desk-fields`. Agents maintain their values on existing tickets
through **Ticket fields** or `POST /api/v1/work/:id/fields`. Those fields have
a different lifecycle from the location dropdown.

Run the [Northwind browser journey](../examples/northwind-freight/README.md#verify-locally)
after changing one of these extension points. For the checkout's quick checks,
use `rer check --profile first-party`, `pnpm typecheck` and `pnpm test:site`.
Before building in the same checkout, stop the dev process with Ctrl-C for a
foreground run or `rer dev --stop` for a detached run. After changing a migration, run `rer build` and
`pnpm delivery:spec` to regenerate the deployment specification, then
`pnpm check:deployment-spec`. Stage new files before refreshing the source lock with
`pnpm source:lock`, then check it with `pnpm source:check`.

The full `rer verify` suite runs sequentially locally. To choose a CI-sized
subset, inspect `node scripts/verify.mjs --plan` and run
`LINEN_VERIFY_SHARD=2/6 rer verify` (use the shard number from the plan).
