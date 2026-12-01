# Northwind Freight

Northwind Freight is a fictional Ohio carrier with 60 trucks and terminals in
Toledo, Findlay and Lima. Drivers use this portal for cab tablets, electronic
logs and proof of delivery. Dispatch Systems monitors one triage queue across
shifts and assigns each request to the person on duty.

## Set up the portal

From a fresh local Linen workspace, sign in as the owner. Open **Settings →
Connections & setup → Portal branding** at `/app#/connections` and enter the **branding**
values in [profile.json](profile.json). Paste the four terminal choices one
per line and save. Open **Requests** at `/app#/work`. The portal should show
**Northwind Freight Support**, its amber and blue colours, the Northwind
request prompt and a **Terminal (optional)** selector.

## Route new requests to Dispatch

Use the existing owner API to create the shared-queue group and catch-all rule.
The UI offers routing editors for named departments. This example uses the
shared request queue so drivers can send a request without selecting a team.

From the browser console on the signed-in local Linen app, run the following
in a fresh workspace. It uses the current browser session and returns the
configured group and rule names.

```js
(async () => {
  const call = async (path, body, csrf) => {
    const response = await fetch('/api/v1' + path, body ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Linen-CSRF': csrf },
      body: JSON.stringify(body),
    } : {})
    if (!response.ok) throw new Error(path + ' returned HTTP ' + response.status)
    return response.json()
  }
  const session = await call('/session')
  if (!session.principal.roles.includes('owner')) throw new Error('Open Linen as the owner')
  const current = await call('/work-routing')
  const name = 'Dispatch Systems'
  const existing = current.groups.find(group => group.departmentId == null && group.name === name)
  const ruleName = 'Default dispatch triage'
  const atPosition = current.rules.find(rule => rule.departmentId == null && rule.position === 100)
  if (atPosition && (!existing || atPosition.name !== ruleName || atPosition.groupId !== existing.id ||
    atPosition.category || atPosition.requesterId || atPosition.requesterGroupId || atPosition.skill))
    throw new Error('Shared routing position 100 is occupied. Review routing before proceeding.')
  if (existing && existing.mode !== 'none') throw new Error('Dispatch Systems already uses automatic assignment')
  const group = existing ?? await call('/work-groups', { name }, session.csrfToken)
  const rule = atPosition ?? await call('/work-routing/rules', {
    name: ruleName, position: 100, groupId: group.id,
  }, session.csrfToken)
  return { group: group.name, rule: rule.name }
})()
```

The rule places new shared requests without a more specific match in
**Dispatch Systems**. A service's configured support group takes precedence.
The group uses manual assignment, so Dispatch can choose the technician on
duty. The rule applies to new routing decisions. Open requests already
assigned to groups keep their placement.

## Try one request and export it

1. From **Requests**, file `Cab tablet cannot sync proof of delivery` and select
   **Findlay terminal**. The request appears in the queue with that terminal.
   The service team sees the **Dispatch Systems** group and an empty assignee.
2. As the owner or agent, search the workspace for `Findlay terminal`. The
   ticket appears even though the message itself does not name the terminal.
3. As the owner, open **Reports → Custom reports**. Build a report from
   **Tickets** with **Record ID**, **Title**, **Location**, and **State**. Preview it,
   save it as **Northwind requests by terminal**, then select **Export CSV**. The
   `location` cell reads `Findlay terminal`.

## Verify locally

Run from the repository root after installing the source dependencies. The
journey creates its own local database, claims the first owner through Base, and
exercises the employee and reporting flows using this directory's profile.

```sh
pnpm exec playwright install chromium
LINEN_TEST_NATIVE_OWNER_EMAIL=owner@northwind.example.test \
  node tests/ui/run.mjs tests/ui/northwind-freight.mjs
```
