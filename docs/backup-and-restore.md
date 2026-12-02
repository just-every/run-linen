Everything Linen keeps lives in the folder you run it from. A backup is one archive file you
make with `rer export` and keep somewhere safe; `rer import` puts it back.

## Make a backup

Stop Linen before exporting. From the Linen folder, run `rer dev --stop`, or
`rer preview --stop` if you started it in preview mode. Once Linen and any
other writers have stopped, run:

```sh
rer export --output exports/linen-2026-10-14.rer
```

Start Linen again with `rer dev` (or `rer preview` if you were using preview).
Plan for the desk to be unavailable while it is stopped.

Name the file with the date. Archives go in the `exports/` folder of your checkout, which Linen
never serves, or at a full path outside the checkout, such as a backup drive. `rer` refuses any
other place inside the folder, so an archive can never end up on a page.

The archive holds your workspace, people, requests, conversations, attachments and history, with
a check of its own integrity. It leaves out signed-in sessions, passwords and stored provider
credentials. Keep it as private as the data in it.

## Restore

An archive restores with the Linen release that made it. Restore into the same version of Linen
you exported from (the same commit of this repository), then update Linen afterwards if you need
to. Keep that release and its exact source/release identity with each archive.

Restore into an empty installation. Rehearse in a separate checkout at the
backup's commit. Run `rer install` there, import from the backup's full path,
then follow **After a restore**. Check counts, original record links, and access
as the owner and an affected employee.

After accidental deletion, stop writers and export the current state for undo.
Compare it with the rehearsed backup and use Linen's own record routes to
recover the affected records where those routes can preserve the required IDs
and relationships. Keep later good work and deliberate deletions. If Linen has
no such route for the affected records, retain both copies for a scoped repair.

For a full replacement on this computer, keep a backup of the current state and
make sure losing or separately recovering any work since the chosen backup is
acceptable. With Linen stopped, `rer reset --yes` deletes this checkout's local
data before `rer import` restores the chosen point:

```sh
rer reset --yes
rer import --input exports/linen-2026-10-14.rer --yes
```

To restore on another computer, clone the repository at the same commit, run
`rer install`, then run the same `rer import` with the archive's full path.

## After a restore

Restore the local owner settings before starting Linen:

```sh
rer setup --owner-email '<original owner email>'
rer dev
```

Replace `<original owner email>` inside the quotes with the email that owned the exported
installation, for example `'alex@example.com'`. Keep the quotes, not the angle brackets.
`rer dev` uses these saved settings; it does not ask for the previous owner email.

- **Sign in again.** Open the owner link from `rer dev`, or use `rer outbox` (see
  [Get started](/docs/getting-started#sign-in-later)). When checking employee access,
  use a fresh sign-in for the existing employee account. Their old password cannot
  sign them in on the restored copy.
- **Re-enter connections.** Stored credentials are not part of a backup; open **Connections &
  setup** and enter each one again.
- **Release held work.** Anything that was in flight when you exported is restored as held. In
  **Existing desk & backups**, under **Work on hold**, check each one against what really
  happened (**Confirm what really happened**), then **Release this work**. Linen never
  repeats an action on its own after a restore, and restored history never brings back
  permission to act: current grants are checked again at every action.

## Keep a habit

Make a backup before every update of Linen and on a regular schedule, keep more than one, and try
a restore into a spare checkout now and then. A backup you have never restored is a hope, not a
backup.
