**People & permissions** lists everyone in your workspace and what each may do. Open it from
your profile menu.

## Add someone

The owner adds people with **Add a workspace member**:

1. Their **Name** and **Work email**.
2. An **Initial password** of at least 12 characters. Share it privately; they should change it.
3. Their **Granted roles**, one per line.

They then sign in at `/app` with that email and password.

## Roles

| Role | What it is for |
|---|---|
| `owner` | Runs the installation: connections, people, grants, backups. |
| `operator` | The service team: works requests, private notes, service controls. |
| `employee` | Asks for help and follows their own conversations. |
| `approver` | Decides catalog requests and choices that name them. |
| `hr` | Records joining, moving and leaving, and sees restricted HR conversations. |
| `auditor` | Reads records and history without changing them. |
| `integration` | A non-interactive identity for connected systems. |

Each record's scope and the grants you issue also determine what a member may do.

## Give someone access to a single service team

1. Add them with base role `employee`.
2. In **Department workspaces**, create the team that should receive the requests.
3. In **Custom roles → Create custom role**, select that workspace and grant
   the ticket capabilities the person needs. Reading is required. Add public
   replies for a coordinator who should respond to requesters.
4. Open the role's **Manage role assignments** section, select the member, and
   choose **Grant role**. Editing the role withdraws the assignments. Re-grant
   the reviewed version to the people who still need it.
5. Sign in as the member in a separate browser session. Try the queue, search,
   and the expected action on a normal ticket from the assigned workspace.
   Also try a different team's direct ticket link and owner settings.

Custom roles only apply to normal tickets in the selected workspace. Base
roles apply independently, so a base `operator` can have broader access.
Use **Department workspaces → Staff membership** for already-privileged staff.
A custom role with read and public reply does not grant private notes,
attachments, administrative actions or report exports.

After an installation restore, review and reactivate the role, then grant it
again. See [Back up and restore](/docs/backup-and-restore).

## Check a restored member locally

A restored member's old password verifier is gone. In an ordinary installation,
they use a fresh link from the configured sign-in channel. An owner rehearsing
a restore on loopback can switch to an existing member in a separate browser
profile.

1. Start `rer dev` and open its private owner entry link in a separate browser
   profile. Keep your main owner profile open for recovery checks.
2. In the separate profile, open `/api/v1/members` on the local Linen origin and
   find the existing member's `id` by email.
3. In that same profile, visit `/auth/dev/enter?as=MEMBER_ID` on the local origin,
   substituting the member ID. Confirm the account name before checking the
   member's access. Close the profile when the drill is complete.

## Operations and recovery

**Operations & recovery** in the profile menu shows everything Linen has started, its state and
any uncertainty left over. From there the service team can check a remote effect, verify an
outcome independently, take over an operation or cancel work that has not started.
