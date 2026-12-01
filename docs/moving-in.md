You can try Linen beside the desk you have. Connect Freshservice, review what comes across, and
keep your current desk running while you decide. Nothing in Freshservice changes because Linen
reads it.

## 1. Connect your existing desk

In **Connections & setup**, choose **Connect a service** and **Freshservice existing desk**.
Enter your exact `tenant.freshservice.com` domain and an API key, save, then **Check
connection**. When the check passes, **Discover available facts** reads what your desk holds, a page at a
time, into one review. Confirm or correct what it found before you apply it.

## 2. Bring the history across

Open **Existing desk & backups** from the setup rail.

1. Under **Existing desks**, use **Connect an existing desk**: pick the **Freshservice
   connection**, its workspace number and, if you like, a date to read changes since.
2. **Read the next batch from this desk** until every page you want has been read.
3. Open the import. **Match an imported person to a current member** for each person
   who should see their old conversations; anyone you do not map stays an anonymous name in the
   history and gets no account.
4. **Check this import** (**Check what will come across**) lists exactly what will come across, what will not, and why.
5. When you accept that list, tick the box and choose **Adopt this import** under **Adopt
   the checked history**.

Imported requests arrive paused and restricted, with their Freshservice status kept as history.
Only the mapped requester and owners can see them, and private notes stay private.

## 3. Run both side by side

While you decide, both desks can stay open. Linen never takes over work that Freshservice still
does: under **Choose who runs what, and where backups live**, **Choose who runs one action**
records, for one exact item and action, that Linen now owns it, and asks for evidence that
the Freshservice side is switched off before it does. Until then Linen does not act on that
resource.

Imported work never acts on its own. Anything that was in flight stays held until an owner
checks what really happened (**Confirm what really happened**) and releases it (**Release
this work**).

## Saved files instead of a connection

If you have saved Freshservice exports instead of an API key, Linen can import tickets and
conversations from those files through its owner-only API. The formats, limits and steps are in
[Freshservice saved files](/docs/freshservice-saved-files).

## ManageEngine ServiceDesk Plus Cloud

In ServiceDesk Plus Cloud, export English timestamps in UTC. Open the **Requests**
list view and use **Data Export** to export selected requests as CSV. Check the
view's filters so the selection includes the requests you intend to move. Download
the file from the export notification. [ManageEngine Requests export instructions](https://www.manageengine.com/products/service-desk/cloud/whats-new.html#:~:text=List%20View%20Data%20Export)

Linen requires **ID** (or **Request ID**), **Subject**, **Status** and **Created Time**
(or **Created Date**). Include **Requester Name**, **Description**, **Request Type**
and **Last Updated Time** when available. Before importing, check that timestamps
use the English 12-hour format, such as `Nov 10, 2016 11:44 AM`. Linen treats these
timestamps as UTC. Each UTF-8 file can contain up to 100 records and be up to 1 MiB.
For a larger desk, export disjoint selections or split the download with a CSV
tool that preserves headers and quoted multiline descriptions.

1. Sign in to Linen as a workspace owner. Use your session cookie and the
   `X-Linen-CSRF` header from `GET /api/v1/session` for the following POSTs.
2. POST to `/api/v1/adoption/servicedesk-plus-imports/dry-run` with
   `{"input":{"account":"your-desk","timezone":"UTC","files":[{"name":"requests.csv","format":"tickets-csv","base64":"…"}]}}`.
   Replace `…` with the file's original bytes encoded as base64. Keep the same
   lowercase account slug for every batch from the same ServiceDesk Plus instance.
3. Review the counts and omissions. POST to
   `/api/v1/adoption/servicedesk-plus-imports` with the same `input`, the
   returned fingerprint as `reviewedFingerprint`, a unique `operationKey` for
   this batch, and `acceptOmissions: true`. POST `{}` to
   `/api/v1/adoption/servicedesk-plus-imports/:id/resume`, using the returned job ID,
   until its state is `completed`. The review gives the Linen ticket IDs.

Tickets arrive paused and restricted with their source ID and status. A blank
update time uses the creation time. Linen reports and collapses identical rows
within a file. Reusing an identical file cannot duplicate its tickets. If a
different file contains already imported IDs, remove those rows before importing
that batch. Extra columns such as technician, group and priority stay in the
original CSV. The importing owner can download it from
`/api/v1/adoption/servicedesk-plus-imports/:id/artifacts/0` while it is retained.
Export conversations and attachments separately for your records.

## Before you switch off Freshservice

Keep your original Freshservice exports and a Linen backup ([Back up and
restore](/docs/backup-and-restore)) until you have tried a restore and are happy with what came
across.
