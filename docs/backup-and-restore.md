Use `rer export` for a full supported local installation backup and
`rer import` to recover it. Keep the archive private and retain its source commit.

| Need | Use |
| --- | --- |
| Recover the local installation, including requests, private conversations and attachment bytes | `rer export` and `rer import` |
| Move supported business records to another Linen workspace with owner-reviewed mapping | **Existing desk & backups** workspace export and import. Review the offered manifest and import plan for coverage. |
| Take tabular records to a spreadsheet or another system | **Reports → Custom reports**, save the definition, then **Export CSV** or **Export XLSX**. Ticket reports contain rows in the current report scope. Private notes, attachments, HR and restricted tickets are outside that scope. |

The installation commands below run against local Worker storage. For a hosted
installation, keep the provider's D1, private R2 and recovery configuration
backups using the operating procedures for that installation.

## Make a backup

Stop Linen and pause writes for a recovery or upgrade drill, then run from the Linen folder:

```sh
rer export --output exports/linen-2026-10-14.rer
```

Name the file with the date. Archives go in the `exports/` folder of your checkout, which Linen
never serves, or at a full path outside the checkout, such as a backup drive. `rer` refuses any
other place inside the folder, so an archive can never end up on a page.

The archive retains the workspace, people, requests, conversations, attachments,
settings and history with integrity checks. Sessions, password verifiers, local
outbox mail and provider secrets are excluded. Restore holds execution and
withdraws live grants, custom role assignments, department staff membership and
scheduled report delivery. Keep the file as private as the original installation.
Record the exporting Git commit and RER version alongside it. Keep the latest
archive available as the privacy journal when rehearsing an older backup. If a
later archive records erasure, pass it as `rer import --input older.rer --journal
latest.rer --yes` so stale content cannot be restored on a fresh machine.

## Restore

An archive restores with the Linen release that made it. Restore into the same version of Linen
you exported from (the same commit of this repository), then update Linen afterwards if you need
to. Keep that release and its exact source/release identity with each archive.

Restoring only goes into an empty installation, so it can never mix two workspaces. To restore
over the copy on this computer, empty it first. `rer reset --yes` deletes this checkout's local
Linen data, so make sure your backup is the one you want:

```sh
rer reset --yes
rer import --input exports/linen-2026-10-14.rer --yes
```

For a drill or recovery onto a different machine, create an empty checkout of
the exporting commit. Run `rer install` there to install the checkout's tools,
then import the private archive by absolute path before running setup. Setup
claims an owner and initializes data, so import needs to come first. Keep the
original checkout available and choose a different local port for the drill.

## After a restore

Restore the local owner settings before starting Linen:

```sh
rer setup --owner-email '<original owner email>' --non-interactive --port 8789
rer dev --port 8789
```

Replace `<original owner email>` inside the quotes with the email that owned the exported
installation, for example `'alex@example.com'`. Keep the quotes, not the angle brackets.
`rer dev` uses these saved settings; it does not ask for the previous owner email.

- **Sign in again.** Sessions are not part of a backup. Open the link from `rer dev`, or use
  `rer outbox` (see [Get started](/docs/getting-started#sign-in-later)).
- **Review membership.** Restored members need a fresh sign-in. Use a new email
  link through the configured sign-in channel. In a local drill, `rer dev
  --as member@example.test` opens a separate development session for that
  existing member. In **People & permissions**, review the member's base roles
  and staff access. Edit each needed **Custom role** and make it active, then
  explicitly grant it again. Verify access and denial from the member's separate
  session.
- **Re-enter connections.** Stored credentials are not part of a backup; open **Connections &
  setup** and enter each one again.
- **Release held work.** Anything that was in flight when you exported is restored as held. In
  **Existing desk & backups**, under **Work on hold**, check each one against what really
  happened (**Confirm what really happened**), then **Release this work**. Linen never
  repeats an action on its own after a restore, and restored history never brings back
  permission to act: current grants are checked again at every action.

## Keep a habit

Make a backup before every update of Linen and on a regular schedule, keep more than one, and try
a restore into a spare checkout now and then. Check a real request, a reply, downloaded attachment bytes, a workflow
setting and member access in the spare checkout before relying on the archive.
