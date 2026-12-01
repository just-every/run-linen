For a local installation, `rer export` makes a native recovery archive and `rer import`
restores it. Keep the archive and the exact adapted source revision together. A report
download is for analysis and cannot be imported as an installation backup.

The CLI archive commands target local storage. For a hosted installation, use the
provider's D1 and private R2 backup procedures and preserve its recovery configuration.

## Make a backup

With Linen stopped or running, from the Linen folder:

```sh
rer export --output exports/linen-2026-10-14.rer
```

Name the file with the date. Archives go in the `exports/` folder of your checkout, which Linen
never serves, or at a full path outside the checkout, such as a backup drive. `rer` refuses any
other place inside the folder, so an archive can never end up on a page.

The archive holds your workspace, people, requests, conversations, attachments, history
and persisted configuration, including portal branding, ticket field definitions and
values, and SLA calendars and policies. It has an integrity check. Retain source changes
in Git and protect recovery settings and provider credentials separately. Sign in again
after restore. Keep the archive as private as the data in it.

The in-app workspace snapshot serves a separate import workflow. Its manifest lists
excluded records, and the import dry run reports unmapped records and those kept as
history. Use the CLI archive to recover active branding, intake configuration, saved
reports and SLA policies together.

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

To rehearse a restore, use a separate clean checkout of the same commit. Run
`rer install` there, then run `rer import` with the absolute archive path before
setting up an owner. For the worktree on your current computer, from the source checkout:

```sh
git worktree add --detach ../linen-restore "$(git rev-parse HEAD)"
cd ../linen-restore
rer install
rer import --input /absolute/private/path/linen-2026-10-14.rer --yes
```

Use a new filename for each export. Write down the commit at export time and use
that commit in the worktree command if your source has moved.

## After a restore

Restore the local owner settings before starting Linen:

```sh
rer setup --owner-email '<original owner email>'
rer dev
```

Replace `<original owner email>` inside the quotes with the email that owned the exported
installation, for example `'alex@example.com'`. Keep the quotes, not the angle brackets.
`rer dev` uses these saved settings; it does not ask for the previous owner email.

- **Sign in again.** Sessions are not part of a backup. Open the link from `rer dev`, or use
  `rer outbox` (see [Get started](/docs/getting-started#sign-in-later)).
- **Re-enter connections.** Stored credentials are not part of a backup; open **Connections &
  setup** and enter each one again. To reconnect Purse, use **Devices → Stock rooms** and
  enter the origin, purchasing defaults and a requester integration token. The archive retains
  the purchase requests and confirmed draft references. For a request awaiting confirmation,
  look for the original draft in Purse before placing a separate order.
- **Release held work.** Anything that was in flight when you exported is restored as held. In
  **Existing desk & backups**, under **Work on hold**, check each one against what really
  happened (**Confirm what really happened**), then **Release this work**. Linen never
  repeats an action on its own after a restore, and restored history never brings back
  permission to act: current grants are checked again at every action.

## Rehearse an upgrade of an adapted installation

1. Commit the adaptation, including any additive migrations, and keep that commit reachable.
   Record `git rev-parse HEAD` and `rer --version` alongside a fresh private archive. Keep
   a copy of your owner configuration instructions and provider recovery information.
2. Restore the archive in a separate clean checkout of that exact adapted commit. Use an
   absolute archive path when the file lives elsewhere. Carry out the owner setup and check
   that you can read a representative request, its field values and any attachment. Also
   check the branding, field definitions and policy. Keep external work on hold.
3. Prepare the upgrade on your adaptation branch using Git. Review upstream changes to
   settings, routes and migrations, preserve applied migration files, and rerun your
   adaptation checks against the candidate. Stop the rehearsal instance and run
   `git switch --detach <candidate-commit>` in that same checkout. Run `rer setup`
   with the original owner email. Use its own port when another checkout is running.
   Restart with `rer dev` and repeat the readbacks. Switching commits in the same rehearsal
   checkout keeps the restored local store available for the upgrade.
4. Keep the pre-upgrade archive and its exact adapted commit. If the upgrade fails, recover
   by restoring that pair into a clean checkout. Checking out older source over a migrated
   database does not reverse its migrations.

Make a backup before every update of Linen and on a regular schedule, keep more than one, and try
a restore into a spare checkout now and then. A backup you have never restored is a hope, not a
backup.
