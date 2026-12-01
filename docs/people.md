**People & permissions** lists everyone in your workspace and what each may do. Open it from
your profile menu.

## Add someone

The owner adds people with **Add a workspace member**:

1. Their **Name** and **Work email**.
2. An **Initial password** of at least 12 characters. Share it privately; they should change it.
3. Their **Granted roles**, one per line.

They then sign in at `/app` with that email and password.

## Provision people with SCIM

In **People & permissions**, open **SCIM provisioning** and choose **Create SCIM
credential**. Enter the displayed base URL and bearer credential in your identity
provider. Use HTTPS for a hosted installation and store the credential in the
provider when it is first shown. Replacing or revoking it takes effect immediately.
If the issuing owner's native authority changes, a current owner can issue a new
credential from the same panel.

Linen uses the SCIM `userName` email address for native sign-in. The default SCIM
role is `requester`, which grants Linen's `employee` role. To provision service desk
agents, select **Allow agent provisioning** and send `roles: [{"value":"agent"}]`
for those users. Linen maps them to `operator`. Provisioned people can sign in
through Linen's email-link flow when outbound mail is configured.

Use `POST` or `GET` on `Users` and `GET` or `PATCH` on `Users/{id}`, relative to
the workspace base URL. Send the bearer credential in the Authorization header.
For creation, send `userName` and optionally `displayName`, `externalId`, `roles`,
and `active`. Repeating a create with the same email, external ID and role returns
the existing SCIM record. Manually created accounts stay under native membership
management. Use list filters of the form `userName eq "person@example.com"`,
`externalId eq "employee-123"`, or `id eq "<id>"` to find a SCIM record.

To deactivate someone, send this JSON in a `PATCH` request to `Users/{id}` with
`Content-Type: application/scim+json`. Their active Linen sessions lose access
immediately. Set the value to `true` to reactivate the membership and let them
sign in again.

```json
{
  "schemas": ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
  "Operations": [{"op": "Replace", "path": "active", "value": false}]
}
```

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

A role is the start, not the whole answer: each record's own scope and the grants you issue
narrow what anyone may do.

## Operations and recovery

**Operations & recovery** in the profile menu shows everything Linen has started, its state and
any uncertainty left over. From there the service team can check a remote effect, verify an
outcome independently, take over an operation or cancel work that has not started.
