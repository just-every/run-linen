You can try Linen beside the desk you have. Connect Freshservice, review what comes across, and
keep your current desk running while you decide. Nothing in Freshservice changes because Linen
reads it. If you have a Jira export, go to [Move in from Jira Service Management Cloud](#move-in-from-jira-service-management-cloud).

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

Owners can open **Existing desk & backups → Import saved tickets** and select
Freshservice, ServiceNow, Ticket CSV, Zendesk or ServiceDesk Plus Cloud. Preview
the files, expand any source row to review its omissions, and save the reviewed
import. Use **Import reviewed tickets** to apply it. You can return to a saved
job and continue from the last recorded row.

For ServiceNow, upload raw Table API incident rows and any matching incident
audit rows. For a neutral ticket CSV, include the columns shown in the form.
Freshservice ticket files can include separate conversation pages and downloaded attachments. Download allowed files from the imported ticket's
**Attachments** section. The formats, limits and steps are in
[Freshservice saved files](/docs/freshservice-saved-files).

## ManageEngine ServiceDesk Plus Cloud

Use the [ServiceDesk Plus Cloud move-in guide](/docs/servicedesk-plus) to review
a Requests export and import its tickets as restricted history.

## Before you switch off Freshservice

Keep your original Freshservice exports and a Linen backup ([Back up and
restore](/docs/backup-and-restore)) until you have tried a restore and are happy with what came
across.

## Move in from Jira Service Management Cloud

In Jira, filter your service project in **Filters → Search work items**. Open the
three-dot menu, choose **Export → Export CSV – all fields**, and keep the downloaded
UTF-8 CSV. Use the English Complete Date/Time Format `dd/MMM/yy h:mm a` or
`dd/MMM/yy HH:mm`, and set your Atlassian profile timezone to UTC before exporting.
Linen reads dates in 2000–2099. Use Jira searches to divide exports into batches
of up to 100 issue rows and 1 MiB each.
[Atlassian export instructions](https://support.atlassian.com/jira/kb/how-to-export-issues-from-jira-cloud-in-csv-format/)
· [Date format](https://support.atlassian.com/jira/kb/csv-exported-issues-dont-show-am-pm-in-date-time-field/)
· [Export timezone](https://support.atlassian.com/jira/kb/jira-csv-export-discrepancy-in-the-date-and-time-when-exporting-issues-with-csv-export/)

1. Sign in as a Linen owner and open **Existing desk & backups**. Under **Import
   from Jira Service Management Cloud**, enter a stable Jira site slug, such as
   `northwind` for `northwind.atlassian.net`. Use the same slug for every batch.
2. Choose your CSV and select **Review Jira CSV**. Leave the export timezone at
   `UTC` for exports set to UTC. For a file made with one fixed offset across
   every issue timestamp, enter that offset, such as `-05:00`.
3. Read the counts and listed fields, accept the omissions, and select **Save
   reviewed import**. Select **Import reviewed tickets** on the progress page.
   Reopen that page’s URL to continue an interrupted import or download the
   original CSV.

Tickets arrive paused and restricted to owners. Linen keeps the Jira issue ID,
key, summary, issue type, original status, timestamps and description. Incidents
become incidents, and other issue types become historical requests. Reporter IDs
are represented by opaque historical identifiers. Every populated CSV field
without a native mapping is listed in the review and retained in the original
file. This includes comments whose visibility cannot be established, attachment
entries and assignment values. Attachment bytes and live Jira approvals are
outside this import. The importing owner can download the original while the
workspace’s retention and erasure rules permit it.

An unchanged issue in another batch is recognized by its Jira issue ID and
site slug. If Jira changed the issue or someone edited its Linen ticket, the
import stops at that conflict without overwriting the ticket.

### Developer API

Use same-origin requests with a Linen owner’s session cookie and `X-Linen-CSRF`.

1. POST `/api/v1/adoption/jira-imports/dry-run` with JSON
   `{"input":{"account":"your-jira-site","timezone":"UTC","files":[{"name":"Jira.csv","format":"tickets-csv","base64":"…"}]}}`.
   Supply the file’s exact bytes as base64. For an existing export made with
   a fixed timezone offset, supply that offset, such as `-05:00`.
2. Review the counts, diagnostics and omissions. POST to `/api/v1/adoption/jira-imports`
   with the same `input`, the returned fingerprint as `reviewedFingerprint`,
   `acceptOmissions: true` and a stable `operationKey` for this file.
3. POST `{}` to `/api/v1/adoption/jira-imports/<job-id>/resume` until it returns
   `completed`. Download the original using
   `GET /api/v1/adoption/jira-imports/<job-id>/artifacts/0`.
