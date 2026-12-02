This door reads saved Freshservice files into Linen. The ticket job uses Base
import-kit D1 with a Linen native work adapter. The separate, optional roster
step provisions members through Linen's native accounts. Both steps work offline
with the source files the company's agent already has.

## Save the source files

The [Freshservice ticket export guide](https://support.freshservice.com/support/solutions/articles/50000006341-exporting-tickets)
describes CSV/XLSX export, account-wide XML and the API for complete conversations.
The account-wide XML export cannot be opened by this importer. The full roster
and history workflow requires separately saved v2 API responses. When collecting
older tickets, set `updated_since` to cover the migration period and select the
intended Freshservice workspace. The default ticket list covers the last 30 days
in the primary workspace. Save every response page and follow
Freshservice's pagination links during collection. Linen sees only the pages
you pass and cannot establish their completeness.

Supply exact UTF-8 file bytes as `{name, format, base64}` objects.

| Format | Freshservice response |
| --- | --- |
| `requesters-json` | [List requesters](https://api.freshservice.com/#list_all_requesters), `{ "requesters": [...] }`. |
| `agents-json` | [List agents](https://api.freshservice.com/#list_all_agents), `{ "agents": [...] }`. |
| `tickets-json` | [List tickets](https://api.freshservice.com/#view_all_ticket), `{ "tickets": [...] }`. Save deleted and spam filters separately if you want those originals. |
| `ticket-json` | [View a ticket](https://api.freshservice.com/#view_a_ticket), `{ "ticket": {...} }`. Use this instead of the list row when you want to include that ticket's attachment metadata. |
| `archived-ticket-json` | The same view-ticket response for an ID identified as [archived](https://support.freshservice.com/support/solutions/articles/50000005618-ticket-archival) in Freshservice Analytics. |
| `conversations-json` | [List conversations](https://api.freshservice.com/#list_all_conversations), `{ "conversations": [...] }`. Set `ticketId` on the file object to the decimal ticket ID. Save complete pages separately. |
| `assets-json`, `groups-json`, `departments-json`, `service-items-json` | [Assets](https://api.freshservice.com/#view_all_assets), [groups](https://api.freshservice.com/#view_all_group), [departments](https://api.freshservice.com/#list_all_departments), or [catalog items](https://api.freshservice.com/#list_all_service_items). These are counted with the reason each row has no native mapping. Keep the originals with the owner. |
| `tickets-csv` | UTF-8 RFC 4180 ticket list export, with `Ticket Id`, `Subject`, `Description`, `Status`, `Requester Email`, `Created Time`, `Last Updated Time`, and `Type`. See the [Freshservice guide, page 6](https://s3.amazonaws.com/freshservice-support-assets/user-guides/Freshservice-end-user-guide.pdf). |

Ticket jobs allow up to 300 unique tickets, 100 supplied conversations per
ticket, 300 report-only list rows, 150 files and 1 MiB of source bytes. Give
timestamps in ISO 8601 with UTC or an explicit offset. Keep the original if you
need to resolve ambiguous CSV dates. Supply ticket descriptions and conversation
bodies as the API's plain-text fields. Explicit boolean `private`, author
`user_id`, timestamps and a matching `ticket_id` are required for conversations.
Identical overlapping rows count as reported duplicates. Conflicting ticket or
conversation versions and orphan conversation pages stop review with an error.

Native tickets preserve text, type, original timestamps, requester binding,
conversation attribution and message privacy. Original Freshservice status is
visible on the ticket. Deleted, spam, archived and unsupported ticket types stay
in owner-only source custody, with their conversations accounted for in the
receipt. Attachment metadata stays in source custody. Attachment bytes are
reported as missing and no URL is fetched. A ticket raised for a distinct beneficiary stays in owner-only history until
the beneficiary relationship can be reviewed. Each carried conversation's
receipt lists fields preserved only in the source, including edit times, email
recipients and unresolved author IDs. Other unmapped ticket fields such as
priority, responder, SLA or service-request item details remain in the original
owner-only data. XML, XLSX, attachment downloads and other API resources are
outside this door. Base refuses credential-shaped data.

## Run the import as the company's agent

All paths below are relative to `/api/v1/adoption/freshservice-imports`.
Use a current workspace owner's Linen session, same-origin requests and the
session's `X-Linen-CSRF` on writes. Keep the original export and a Linen backup
before writing to an existing desk.

### Provision people

1. POST `/people/dry-run` with `{account, files}`, where `account` is a stable
   non-secret lowercase account slug. Send the agent and requester files,
   up to 500 rows, 30 files and 1 MiB total. Review the returned `receipt`.
2. POST `/people` with the same body plus `reviewedFingerprint` from the dry
   run, `provisionMembers: true` and `acceptOmissions: true`. This is an explicit
   owner decision to provision the listed people as Linen employees with the
   source active or inactive flag. Existing matching members keep their Linen
   roles. An initial match to a native member requires a matching name and email.
   A reviewed source ID and its native member remain bound across batches.
   A native uniqueness conflict at apply returns HTTP 409 and rolls back the
   whole roster. The review uses only the current workspace directory.
   The receipt names duplicates, missing identity details, email or ID
   conflicts and activity disagreements. It lists omitted profile fields,
   including source roles, group privileges and old login state. No password,
   invite, challenge or message is generated. Active people can use Linen's
   ordinary sign-in on the installation. The roster files themselves are not
   retained. An exact replay creates zero members and does not alter old ones.
3. Pass the receipt's `ticketIdentities` as the ticket job's `identities`. The
   map binds active `user:123` entries to current native member IDs. CSV uses
   canonical requester email keys and accepts an explicit owner-selected map.

### Move ticket history

1. POST `/dry-run` with `{input:{account, files, identities}}` using the same
   stable account. Review the fingerprint, target IDs, per-record omissions,
   and `receipt.entities` and `receipt.losses`. Each entity has input, carried
   and reported-not-carried counts. At this stage carried means planned.
2. POST to the base path with the same `input`, `reviewedFingerprint`, a stable
   `operationKey`, and `acceptOmissions: true`. The job retains the reviewed
   plan and exact ticket and conversation originals in D1. Other list files contribute counts, IDs and file digests to the receipt.
3. POST `/:id/resume` until `state` is `completed`. Each call publishes at most
   one source record and its journal. A failure leaves the checkpoint available
   at `GET /:id`. Continue the same job after resolving the failure.
4. GET `/:id/receipt` for the completed per-entity counts and reasons. GET
   `/:id/history` for target provenance or `/:id/artifacts/:ordinal` for an
   available exact original. Read native `/api/v1/work/:workId` or the ticket
   screen as owner and requester to verify the mapping and privacy.
5. Replay with the same operation key and identical files/mappings. The same
   job and checkpoint are returned. Changed source versions require explicit
   reconciliation. `POST /:id/undo` or `/:id/rollback` reverses the ticket job
   within the import kit's native-edit and conflict checks. Roster provisioning
   is a separate owner action with its own audit. Restore the pre-move backup
   to reverse both steps together.

## Privacy, authority and recovery

Native records start paused, restricted, with original incumbent status retained
as history. No intake job, approval, standing grant, execution, notification,
calendar or completion certificate is created. The historical Agent field is
not an assignment. Source instructions remain untrusted text. Later deliberate
native actions follow Linen's existing authority checks.

Only the mapped requester and owners can see a restricted imported record;
private messages remain hidden from employees. Migration history and exact
originals can include all private conversations and stay owner-only. Import-kit
checks the live session, membership, owner role, tenant and privacy revision at
atomic boundaries. A new source with an erased exact identity is refused.

The ordinary adoption erasure flow runs the Freshservice custody port. It
sanitizes affected retained plans, provenance and before-images; withdraws the exact CSV/ticket and conversation-page artifacts linked to affected
source records rather than pretending rewritten bytes are original. A shared
CSV file containing an erased ticket is withdrawn whole; unrelated artifacts
and jobs remain available; and
redacts affected imported native conversations. Whole affected conversations are
redacted conservatively, including their other messages. Erasure journal and
source tombstones prevent undo/resume resurrecting the erased source. Unrelated
tickets remain separate. An unresolved erasure port must keep the adoption job
pending and prevent platform identity retirement.

The legacy `/api/v1/exports` archive retains mapped work through its existing
selective domain path, but does not carry the new Freshservice journals and
original custody. It is not a complete migration-custody backup. The new `rer
export` / `rer import` full-installation portability policy includes `ik_*` and
`freshservice_*` tables; that separate product path and its stale-erasure restore
fence require their own verification. Keep a D1 backup and original source files
until the chosen recovery path has been proved. Hosted capacity, genuine owner export reconciliation,
real provider cutover, complete E1–E7/A1–A7/O1–O3 acceptance and a portability
custody migration remain separate gates.

## Local verification

`node tests/adoption/freshservice-import.mjs` exercises the native HTTP application
against isolated real Miniflare D1/R2: SELECT-only dry-run, changed review denial,
partial apply/restart/resume, idempotence, native work and private-history reads,
exact source artifacts, inert effects, tenant/role/identity fences, conflict-safe
undo, clean undo, partial rollback and the ordinary adoption erasure route.
`node tests/adoption/freshservice-move-in.mjs` rehearses the saved v2 file import with
Northstar Fabrication's synthetic roster and history, native D1 readback, five
owner and requester samples, a mail sink, and exact replay. Both suites run through
`rer verify`.
