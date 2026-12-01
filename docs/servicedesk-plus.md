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
