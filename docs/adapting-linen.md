# Adapt Linen to a company

Use a dedicated checkout and start with the local run instructions in the
[README](../README.md). Work in a disposable workspace first. A new checkout's
`/health` endpoint should return HTTP 200 when the local Worker is serving.
Give simultaneous checkouts different ports with `rer setup --port PORT` so
each retains its own owner and data. If RER reports that an owned `workerd`
process remains a zombie after setup in a headless Linux container, rerun there
under a child-reaping init, such as a container started with Docker's `--init`.

For source development, this checkout pins Node 22.20.0 and pnpm 10.12.4.
If the RER toolchain download is unavailable, start a shell with those versions
from npm and install the locked dependencies:

```sh
npm exec --yes --package=node@22.20.0 --package=pnpm@10.12.4 -- sh
pnpm install --frozen-lockfile
pnpm exec rer setup --owner-email owner@northwindfreight.example --non-interactive
```

Use your own owner address for a real installation. From this shell, use
`pnpm exec rer` in place of `rer` in the commands below.

The [Northwind Freight example](../examples/northwind-freight/README.md) shows how
to commit a small business profile and apply it to a running local installation.
Keep the business profile in your adaptation branch. Apply settings as the workspace
owner and keep local state, credentials and archives out of Git.

## Brand the signed-in portal

Open **Settings → Connections & setup → Portal branding**. Set the display name,
a light primary color for dark button text and a dark accent for white
backgrounds. The name can describe the help desk in the company's own words.
The portal and branded notification HTML use these settings. The Base Lobby,
owner setup and sign-in use the edition identity.

To automate the same action, `GET /branding` returns `{brand}` and the current
revision. `POST /branding` takes `{portalName, primaryColor, accentColor, revision}`.
Use revision 0 on an unbranded workspace.

## Add an optional dropdown to requests

Use an owner session for the following API calls. Paths are relative to
`/api/v1`. Session-authenticated writes use the application's origin and the
`X-Linen-CSRF` value from `GET /session`.

1. `POST /desk-fields` with a name, `type: "dropdown"`, `options`, the applicable
   `kinds` and `intake: true`. For example, use
   `{"name":"Affected system","type":"dropdown","options":["Dispatch board","ELD tablet"],"kinds":["service_request","incident","question"],"intake":true}`.
   The response contains the field ID. `GET /desk-settings` lists definitions
   and helps you detect an existing field before applying a profile again.
2. Review the field name and choices for personal information. As owner,
   `POST /mcp-fields/<field-id>/classification` with `{"nonpersonal":true}`.
   This records the classification through Linen's existing audit path and also
   makes the dropdown eligible for the existing scoped MCP field interface.
   Use standard equipment or service names for choices.
3. Reload **Requests**. The new-request composer shows the optional field on
   matching types. The default conversation uses `service_request`. API clients
   can read applicable choices from `GET /desk-intake` and send
   `fieldValues: {"<field-id>":"Dispatch board"}` in `POST /work` or
   `POST /requests`. Reuse the same deduplication key only with the same payload,
   including when retrying after a dropdown is withdrawn.
   An omitted field stays empty.
4. File a request. The queue shows its saved choice. Staff can search for the
   choice in workspace search, and agents can change it in **Ticket fields**.
   Other channels can continue using their existing intake paths.

Regular custom fields remain editable after creation and appear on applicable
ticket details. To withdraw an intake dropdown from the composer, queue
projection, search and reports, the owner can reclassify it with
`{"nonpersonal":false}`. Its existing values remain subject to the usual
ticket and privacy rules. A saved report that selects a withdrawn field needs
a new definition before it can run.

## Export a ticket report

As the owner, open **Reports → Custom reports → Build a custom report** and select
**Tickets**. Add the dropdown by its configured name. Use an exact filter for one
choice or group by the dropdown to count requests. Preview, save, and download
**Export CSV** or **Export XLSX**. Older tickets without a value show an empty
cell. The report applies Linen's normal ticket report permissions and excludes
restricted, HR and retained HR tickets.

For automation, discover the stable `custom:<field-id>` column and its display
label through `GET /reports/schema`. Use the column key in
`POST /reports/preview` and in the definition for `POST /reports/custom`. Then
download `GET /reports/custom/<report-id>/export?format=csv` (or `xlsx`).
Linen checks the reader's current scope on each run. The fixed BI Tickets feed
has its own schema.

Use [the native archive workflow](backup-and-restore.md) to move or recover the
configured installation. It retains the settings and ticket values together
with the rest of the supported data.

## Configure a shared-desk SLA

`GET /sla-policies` lists current positions and criteria. For the shared desk,
create a policy with `POST /sla-policies` and omit `departmentId`. The **Service
workspaces** settings form writes policies for a selected department. Choose
an unused position and place narrower matches ahead of catch-all policies.
Linen uses the first match in the ticket's service workspace.

The [Northwind profile](../examples/northwind-freight/profile.json) uses a P1
policy measured in elapsed minutes, with `pauseOn: ["requester"]`. To measure
business minutes, create a calendar with `POST /calendars` and pass its
`calendarId` when creating the policy. The
[work API reference](../src/features/work/API.md) describes calendar inputs.

Verify with a new ticket. Apply or override its classification so the ticket
matches the policy, then inspect its **Service level** or call
`GET /work/<id>/sla`. Creating a policy alone does not reclassify existing work.
The matched clock is calculated from the ticket's opening time. The history
records a classification or policy rebinding when it occurs.
