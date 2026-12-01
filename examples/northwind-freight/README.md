# Northwind Freight

Northwind Freight is a fictional 60-truck regional carrier with a Columbus dispatch desk
and drop yards in Dayton and Toledo. Night runs use the same dispatch desk and an
on-call IT technician.

- Employees see **Northwind Freight Driver & Dispatch Help** in the signed-in portal,
  using amber and navy. The name also heads branded notification email.
- An optional **Affected system** dropdown lets drivers and dispatchers identify the
  ELD tablet, dispatch board, proof-of-delivery app or fuel card terminal without
  classifying the incident. The request queue, staff search and ticket reports reuse
  that value.
- A **P1 dispatch continuity** policy gives classified P1 tickets in the shared desk a
  30-minute first response, a 60-minute next response and a four-hour resolution
  target. The clock runs around the clock. Waiting for the requester stops it.
  Waiting for the equipment vendor keeps the deadline running.

## Apply to a local Linen installation

Start a dedicated local Linen checkout using the [README](../../README.md).
Sign in as its owner. The [adaptation guide](../../docs/adapting-linen.md) describes
the owner API and the equivalent portal branding form. The [profile](profile.json)
contains all three settings.

For a repeatable developer setup, install the project's Playwright Chromium and
capture a new direct loopback dev launch in a private file. Stop any existing
dev process for this checkout, then run the following in one terminal.

```sh
pnpm exec playwright install chromium
umask 077
rer dev --foreground > .rer/northwind-dev.log 2>&1
```

Once dev is ready, run the helper in a second terminal from the same checkout.

```sh
node examples/northwind-freight/configure.mjs .rer/northwind-dev.log
```

Keep the launch log private. The helper signs in through RER's local owner entry and
uses Linen's authenticated settings routes. It can be rerun after an interruption
and stops on conflicting branding, field definitions or SLA positions. Use a fresh
installation for this example. The helper adds settings only.

## Verify the adaptation

1. File a request with the text **The screen froze at the first stop** and choose
   **ELD tablet** as the affected system. On **Requests**, confirm that the queue
   row shows that choice.
2. As staff, use workspace search for **ELD tablet**. Open the matching request.
   The search term is stored in the custom field and absent from the request text.
3. Under **Reports → Custom reports**, build a **Tickets** report with **Record ID**
   and **Affected system**. Preview and save it, then download CSV or XLSX and check
   the value beside the ticket ID.
4. On the ticket, classify it as a P1 incident and check the **Service level** details.
   Verify that the **P1 dispatch continuity** policy is bound and that its first
   response is due 30 minutes after opening. Use a new request to test configuration
   changes. Classification binds the policy to the ticket's opening time.
5. Follow [Back up and restore](../../docs/backup-and-restore.md) with this adapted
   commit. After restoration and after a candidate upgrade, repeat the readbacks
   with the same ticket and report before releasing held work.
