# Import Jira Service Management history

In your Linen app, sign in as an owner and open **Existing desk & backups**. Choose **Import Jira Service Management history** to move saved Jira Cloud issues and comments into the current workspace.

1. Save JSON responses from Jira Cloud's issue or issue-search API. For each issue, include its ID, key, and `summary`, `created` and `updated` fields. Include `description`, `reporter`, `issuetype`, `status` and `comment` for the available history.
2. To supply comments separately, save the Jira Service Management response from `/rest/servicedeskapi/request/{issueIdOrKey}/comment`. Preserve `_links.self` so Linen can match it to the issue. Save each page with permission to see internal comments if you want them included. Supplied JSM comment pages take precedence over the Jira issue's embedded comment page.
3. Enter a stable site slug such as your Jira Cloud subdomain. Keep using that slug for the same Jira site. Select 1 to 30 UTF-8 JSON files totaling up to 1 MiB, with at most 100 issues and 100 supplied comments per issue.
4. Select **Preview Jira import**. Review the issue and comment counts and open each issue's omissions. Preview leaves your workspace untouched. Accept the listed omissions and select **Import paused Jira history**.
5. If the import is interrupted, return to the same screen as the importing owner and select **Resume Jira import** under **Unfinished Jira imports**. Linen continues from its last saved issue.

Linen preserves issue keys, original times, source attribution and explicit comment visibility. An internal JSM comment becomes a private note. A role- or group-restricted Jira comment also stays private. Comments with missing or contradictory visibility are listed as omissions. Issue descriptions are private. Jira rich text is imported as plain text, with omissions shown for formatting or non-text content.

Imported tickets are restricted to workspace owners and enter Linen paused. Historical people do not become Linen members. Import starts no notifications, SLAs or automations and grants no new authority. The preview lists unsupported fields and records, including attachments, request types, approvals, SLA history, assets and knowledge. This workflow imports the saved pages you provide, so collect every page you want to include.
