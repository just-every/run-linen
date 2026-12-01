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

In ServiceDesk Plus Cloud, set **Profile > Preferences > Personalize** to
English and UTC. Open **Requests**, select up to 100 records, and use **Data Export**.
When the export is ready, follow the notification link to download `requests.csv`.
Include **ID**, **Subject**, **Status** and **Created Time**. Linen also accepts
**Request ID** and **Created Date**, and reads **Requester Name**, **Description**,
**Request Type** and **Last Updated Time** when present. Use the English date
display shown in the vendor guide, for example `Nov 10, 2016 11:44 AM`.
For a larger desk, export non-overlapping batches or split the CSV with a CSV-aware tool that
preserves headers and quoted multiline descriptions. Each UTF-8 file can be up
to 1 MiB. [ManageEngine Requests export instructions](https://www.manageengine.com/products/service-desk/cloud/whats-new.html#:~:text=List%20View%20Data%20Export)

1. Sign in to Linen as a workspace owner. Use your session cookie and the
   `X-Linen-CSRF` header from `GET /api/v1/session` for the following POSTs.
2. POST to `/api/v1/adoption/servicedesk-plus-imports/dry-run` with
   `{"input":{"account":"your-desk","timezone":"UTC","files":[{"name":"requests.csv","format":"tickets-csv","base64":"…"}]}}`.
   Use the file's original bytes encoded as base64 and keep the same
   lowercase account slug for every batch from this desk.
3. Review the counts and omissions. POST to
   `/api/v1/adoption/servicedesk-plus-imports` with the same `input`, the
   returned fingerprint as `reviewedFingerprint`, a unique `operationKey` for
   this batch, and `acceptOmissions: true`. POST to `/api/v1/adoption/servicedesk-plus-imports/:id/resume`
   with the returned job ID in place of `:id` until its state is `completed`.

Tickets arrive paused and restricted with their source ID and status. A blank
update time uses the creation time. Identical duplicate rows are reported and
collapsed, and conflicting copies of the same ID require reconciliation.
The exact CSV stays available to the importing owner. Export conversations
and attachments separately for your records.

## Before you switch off Freshservice

Keep your original Freshservice exports and a Linen backup ([Back up and
restore](/docs/backup-and-restore)) until you have tried a restore and are happy with what came
across.
