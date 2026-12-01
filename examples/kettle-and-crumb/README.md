# Kettle & Crumb wholesale desk

Kettle & Crumb is a fictional independent bakery in Morningside, Auckland. Its
morning dispatch supplies 40 cafés across the city. Café staff need a place to
flag missed deliveries before the breakfast rush, and the bakery needs a queue
that its dispatch coordinator can work without access to other teams' records.

Apply this example as the owner of a new local Linen installation. Each change
uses an existing owner setting. The example assumes café contacts are invited
members and the owner retains queue and backup administration.

## Set up the desk

1. In **Connections & setup → Portal branding**, set the portal name to
   **Kettle & Crumb Wholesale Help**, primary color to `#F1C77D` and accent
   color to `#543324`. Café members see these settings in the signed-in portal.
   The installation sign-in door uses Linen's source branding.
2. In **People & permissions → Department workspaces**, add a workspace called
   **Wholesale deliveries — report a late or missing order** and select
   **Other service team**. This name gives café staff an instruction in the
   request composer's **Service workspace (optional)** selector. Add a
   **Bakery operations** workspace as a separate destination.
3. Open the wholesale workspace. Under **Agent groups**, create **Morning dispatch**.
   Under **Routing rules**, create **Send delivery requests to dispatch** at
   order `1`, select **Morning dispatch** and leave **Applies to category**
   blank. New requests filed in this workspace then go to that group before
   anyone classifies them. Leave assignment at **Keep unassigned** so the
   coordinator can review the whole queue at the morning handover.
4. Add café account **Hana from Kauri Lane Café** and dispatch coordinator
   **Sam Patel** as members with base role `employee`. Use separate private
   credentials. Under **Custom roles**, create **Dispatch coordinator** in the
   wholesale workspace with **Read tickets** and **Reply publicly**.
   Grant the role to Sam through **Manage role assignments**.
   [People and permissions](../../docs/people.md) explains the access checks.

## Verify before inviting café staff

- In a separate session as Hana, file `Two trays missing from the 06:30 drop`
  under the wholesale workspace. Add the café name, order reference and a
  sample delivery slip attachment. The request should appear under the selected
  workspace in **Requests** and under **Morning dispatch** in the owner's queue.
- As Sam, find the ticket in **Requests** or search for `Wholesale deliveries`.
  Send a public reply. Try the direct link to an owner-created **Bakery operations**
  ticket and confirm access is denied. Also check that Sam cannot read an owner
  private note or open the report and role administration doors.
- As owner, open **Reports → Custom reports → Build a custom report**. Select
  **Tickets**, choose **Record ID**, **Title** and **Service workspace**, and
  add an exact **Service workspace** filter with the full wholesale workspace
  name. Preview the results, save as **Wholesale delivery issues**, then
  download CSV or XLSX.
  The saved definition uses `departmentName`; use `departmentId` for a
  filter that should survive a workspace rename.
- Stop the local app and export a backup. Restore it into an empty checkout
  of the same commit following [Back up and restore](../../docs/backup-and-restore.md).
  Compare the brand, routing rule, request, public reply, attachment and ticket
  report. Confirm Sam's assignment is inactive. Reactivate the reviewed role
  and re-grant it to the existing member, then repeat the allowed and denied checks.
- Use the restored copy to [rehearse the next upstream merge](../../docs/upgrading-an-adapted-copy.md).
  Keep the archive and exporting commit together until both checks pass.

## Local rehearsal

The drill started from `v0.1.2` and merged Linen 0.1.3 from main at `75fa696`
with this example's generic search and report changes. The bakery's local
handover instructions merged cleanly. `sources.lock.json` conflicted and was
regenerated from the combined tree. The restored checkout retained all 129
migration entries, the company settings, a request and its attachment bytes.
The owner re-granted Sam's inactive assignment before the update. The upgraded
copy found the request by workspace name and downloaded the named column in
CSV and XLSX.
