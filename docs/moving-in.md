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

## Before you switch off Freshservice

Keep your original Freshservice exports and a Linen backup ([Back up and
restore](/docs/backup-and-restore)) until you have tried a restore and are happy with what came
across.

## Move in from Jira Service Management Cloud

In Jira, filter your service project in **Filters → Search work items**. Open the
three-dot menu, choose **Export → Export CSV – all fields**, and keep the downloaded
UTF-8 CSV. Use the English Complete Date/Time Format `dd/MMM/yy h:mm a` and set your
Atlassian profile timezone to UTC before exporting. Linen reads dates in 2000–2099.
Use disjoint Jira searches for batches of up to 100 rows and 1 MiB each.
[Atlassian export instructions](https://support.atlassian.com/jira/kb/how-to-export-issues-from-jira-cloud-in-csv-format/)
· [Date format](https://support.atlassian.com/jira/kb/csv-exported-issues-dont-show-am-pm-in-date-time-field/)
· [Export timezone](https://support.atlassian.com/jira/kb/jira-csv-export-discrepancy-in-the-date-and-time-when-exporting-issues-with-csv-export/)

As a signed-in Linen owner, use same-origin requests with your session cookie
and `X-Linen-CSRF`. Use a stable lowercase slug for the Jira site in `account`.

1. POST `/api/v1/adoption/jira-imports/dry-run` with JSON
   `{"input":{"account":"your-jira-site","timezone":"UTC","files":[{"name":"Jira.csv","format":"tickets-csv","base64":"…"}]}}`.
   Supply the file’s exact bytes as base64. For an existing export made with
   a fixed timezone offset, supply that offset, such as `-05:00`.
2. Review the counts, diagnostics and omissions. POST to `/api/v1/adoption/jira-imports`
   with the same `input`, the returned fingerprint as `reviewedFingerprint`,
   `acceptOmissions: true` and a stable `operationKey` for this file.
3. POST `{}` to `/api/v1/adoption/jira-imports/<job-id>/resume` until it returns
   `completed`. Reusing the same file and site slug keeps the same native
   tickets. Conflicting rows for an issue need reconciliation.

Tickets arrive paused and restricted to owners. Linen keeps the Jira key, issue
type, original status, timestamps and description. Incidents become incidents,
and other issue types become historical requests. Download the original CSV at
`GET /api/v1/adoption/jira-imports/<job-id>/artifacts/0`. It retains comments
whose visibility cannot be established from the file and any supplied attachment
URLs. Attachment bytes, customer accounts, assignments and live approvals are
outside this import.
