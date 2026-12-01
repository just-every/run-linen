# Upgrade an adapted Linen checkout

Keep the company checkout in Git with the seed as an upstream remote. Record the
exact seed commit or release tag you started from and keep the company changes
in reviewable commits. Keep installation-specific settings in Linen and
reproducible configuration instructions under an example or a company-owned
directory. Keep backups, sign-in links and local environment files out of Git.

## Rehearse on a second checkout

1. Stop the original instance and make a native backup with
   `rer export --output exports/before-upgrade.rer`. Record
   `git rev-parse HEAD` and `rer --version` with the private archive. See
   [Back up and restore](backup-and-restore.md).
2. Fetch the reviewed seed release. In a company fork, set up the seed remote
   once with `git remote add upstream https://github.com/just-every/run-linen.git`.
   Run the developer commands below from the company commit that exported the
   archive. Use a new local branch name and directory for each rehearsal.

   ```sh
   git fetch upstream main --tags
   git worktree add -b rehearsal/linen-upgrade ../linen-upgrade HEAD
   cd ../linen-upgrade
   rer install
   rer import --input /absolute/path/to/before-upgrade.rer --yes
   rer setup --owner-email owner@example.test --non-interactive --port 8789
   ```

   Use the original owner's email. Import before setup on the empty rehearsal
   checkout. Review and keep the restored execution hold during the rehearsal.
3. Start Linen with `rer dev --port 8789` using a port free on your machine.
   Sign in again and check a representative request, attachment and settings at
   the exporting commit. Stop the server before switching source or applying
   migrations.
4. Still in the rehearsal checkout, merge the reviewed release tag or exact
   commit. The example below uses the published `v0.1.2` tag; choose a revision
   newer than your actual starting point.

   ```sh
   git merge --no-ff --no-commit v0.1.2
   ```

   Keep the upstream release identities and both sets of intentional source
   changes. Inspect conflicts with `git status`. Leave every applied migration
   at the exact original path and bytes. Inspect upstream migration changes
   with `git diff <original-seed-ref> <new-seed-ref> -- migrations/`. If both
   sides independently added a
   migration with the same path and different bytes, stop and plan a forward
   migration against both histories before trying the upgrade again. Renaming
   an already applied company migration loses its connection to that history.
5. Treat a conflict in `sources.lock.json` as generated output. Select a
   valid side as a starting file and stage it to clear the conflict. Stage
   every resolved source file, run `node scripts/edition-authoring/cli.mjs lock`
   to regenerate the lock from the combined tree, then stage the lock again.
   Run `node scripts/edition-authoring/cli.mjs check`. When `CONTRACT.md` changes, follow
   [AGENTS.md](../AGENTS.md) and regenerate the contract views before relocking.
   If the merge adds migrations, check the delivery spec with
   `pnpm check:deployment-spec` and regenerate it following
   [Operations](../OPERATIONS.md#hosted-delivery-packaging) when needed. Relock
   after any generated changes. Commit the reviewed merge, run `rer install`
   and repeat the setup command from step 2 on the restored checkout before
   starting `rer dev --port 8789` again.
6. Compare pre- and post-upgrade requests, attachments, settings, automation
   holds and member access. Try the direct URL of an out-of-scope ticket as a
   scoped staff member. Run the checks that cover your changes and `rer verify`.
   [The verify shard plan](ci-shards.md) shows how to select smaller local runs.

When the rehearsal passes, repeat with a fresh backup of the original
installation and the reviewed merge commit. If the original database has already
run migrations, recover into a separate checkout of the exporting commit using
the pre-upgrade archive. Checking out the old source alone leaves migrated data
in place.
