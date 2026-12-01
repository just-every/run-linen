import assert from 'node:assert/strict'
import { startBaseAuthServer } from './base-auth-server.mjs'

const { request, secret, db, close } = await startBaseAuthServer()
const cookieOf = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
const management = '/api/v1/scim-credential'
const contentType = { 'Content-Type': 'application/scim+json' }
const userSchema = 'urn:ietf:params:scim:schemas:core:2.0:User'
const userName = 'scim-requester@example.test'
const user = { schemas: [userSchema], userName, displayName: 'SCIM Requester', externalId: 'requester-1' }
const agent = { userName: 'scim-agent@example.test', roles: [{ value: 'agent' }] }
const replaceActive = value => ({
  schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
  Operations: [{ op: 'Replace', path: 'active', value }],
})

try {
  const bootstrap = await request('/auth/bootstrap', {
    method: 'POST', body: { token: secret, displayName: 'Owner', returnTo: '/setup' },
  })
  assert.equal(bootstrap.status, 303)
  const ownerCookie = cookieOf(bootstrap)
  const session = await (await request('/api/v1/session', { cookie: ownerCookie })).json()
  const ownerHeaders = { 'X-Linen-CSRF': session.csrfToken }
  const owner = (path, method = 'GET', body) => request(path, { method, body, cookie: ownerCookie, headers: ownerHeaders })
  const settings = await (await owner(management)).json()
  assert.equal(settings.grant, null)
  const users = settings.path + '/Users'
  assert.equal((await request(management, { method: 'POST', cookie: ownerCookie, body: {} })).status, 403)
  const unauthenticated = await owner(users)
  assert.equal(unauthenticated.status, 401)
  assert.equal(unauthenticated.headers.get('www-authenticate'), 'Bearer')
  assert.equal((await unauthenticated.json()).status, '401')
  assert.equal((await request(users + '?access_token=ignored')).status, 401)

  const mint = async body => {
    const response = await owner(management, 'POST', body)
    assert.equal(response.status, 201)
    assert.match(response.headers.get('cache-control'), /no-store/)
    const result = await response.json()
    assert.ok(typeof result.secret === 'string')
    return result.secret
  }
  const requesterCredential = await mint({})
  const scim = (method, path = '', body, bearer = requesterCredential) =>
    request(users + path, { method, body, headers: { ...contentType, Authorization: 'Bearer ' + bearer } })
  const rejectedAgent = await scim('POST', '', agent)
  assert.equal(rejectedAgent.status, 403)
  assert.equal((await scim('POST', '', { ...user, roles: [{ value: 'owner' }] })).status, 400)
  assert.equal((await scim('POST', '', { ...user, userName: 'owner@example.test' })).status, 409)
  assert.equal((await scim('GET', '?filter=' + encodeURIComponent('userName eq "\\q"'))).status, 400)

  const attempts = await Promise.all([scim('POST', '', user), scim('POST', '', { ...user, userName: userName.toUpperCase() })])
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 201])
  const [record, replay] = await Promise.all(attempts.map(response => {
    assert.match(response.headers.get('content-type'), /^application\/scim\+json/)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return response.json()
  }))
  assert.deepEqual(record, replay)
  assert.equal(record.active, true)
  assert.equal(record.userName, userName)
  assert.deepEqual(record.roles, [{ value: 'requester' }])
  assert.equal(new URL(record.meta.location).pathname, users + '/' + record.id)
  assert.equal((await scim('POST', '', { ...user, userName: 'duplicate-external-id@example.test' })).status, 409)
  assert.equal(await db.prepare('SELECT 1 FROM users WHERE email=?').bind('duplicate-external-id@example.test').first(), null)
  const list = await (await scim('GET', '?filter=' + encodeURIComponent(`userName eq "${userName.toUpperCase()}"`))).json()
  assert.equal(list.totalResults, 1)
  assert.deepEqual(list.Resources, [record])
  const members = await (await owner('/api/v1/members')).json()
  assert.equal(members.filter(member => member.email === userName).length, 1)
  assert.equal(members.find(member => member.id === record.id).roles_json, '["employee"]')

  assert.equal((await request('/auth/magic-link', { method: 'POST', body: { email: userName, returnTo: '/app' } })).status, 202)
  const mail = await (await request('/fixtures/mail')).text()
  const proof = /[?&](?:amp;)?token=([^"&<>\s]+)/.exec(mail)?.[1]
  assert.ok(proof, 'The native sign-in door sent a proof')
  const signIn = await request('/auth/confirm', { method: 'POST', body: { token: decodeURIComponent(proof) } })
  assert.equal(signIn.status, 303)
  const userCookie = cookieOf(signIn)
  const userSession = await (await request('/api/v1/session', { cookie: userCookie })).json()
  assert.deepEqual(userSession.principal.roles, ['employee'])
  assert.equal((await request('/api/v1/work', { cookie: userCookie })).status, 200)
  assert.equal((await scim('POST', '', user)).status, 200)
  assert.equal((await request('/api/v1/work', { cookie: userCookie })).status, 200, 'A create replay preserves the live session')
  assert.equal((await request(management, {
    method: 'POST', body: { allowAgents: true }, cookie: userCookie, headers: { 'X-Linen-CSRF': userSession.csrfToken },
  })).status, 403)

  const agentCredential = await mint({ allowAgents: true })
  assert.equal((await scim('GET')).status, 401, 'Rotation retires the earlier credential')
  const createdAgent = await scim('POST', '', agent, agentCredential)
  assert.equal(createdAgent.status, 201)
  const agentRecord = await createdAgent.json()
  const nativeAgent = (await (await owner('/api/v1/members')).json()).find(member => member.id === agentRecord.id)
  assert.equal(nativeAgent.roles_json, '["operator"]')
  const status = await (await owner(management)).json()
  assert.deepEqual(status, { path: settings.path, grant: { allowAgents: true } })
  assert.equal((await scim('PATCH', '/' + session.principal.userId, replaceActive(false), agentCredential)).status, 404)
  assert.equal((await scim('PATCH', '/' + record.id, replaceActive('false'), agentCredential)).status, 400)
  const secondOwner = {
    email: 'second-owner@example.test', name: 'Second owner', roles: ['owner'], password: 'SCIM-test-fixture-password',
  }
  const createdOwner = await owner('/api/v1/members', 'POST', secondOwner)
  assert.equal(createdOwner.status, 201)
  const { id: secondOwnerId } = await createdOwner.json()
  // Bootstrap makes one workspace. Stand up a second tenant for the boundary test.
  await db.batch([
    db.prepare("INSERT INTO workspaces VALUES('another-workspace','Other tenant','2026-01-01')"),
    db.prepare("UPDATE memberships SET workspace_id='another-workspace' WHERE user_id=?").bind(secondOwnerId),
  ])
  const secondLogin = await request('/api/v1/login', { method: 'POST', body: secondOwner })
  assert.equal(secondLogin.status, 200)
  const secondCookie = cookieOf(secondLogin)
  const secondSession = await (await request('/api/v1/session', { cookie: secondCookie })).json()
  const secondGrant = await request(management, {
    method: 'POST', body: {}, cookie: secondCookie, headers: { 'X-Linen-CSRF': secondSession.csrfToken },
  })
  assert.equal(secondGrant.status, 201)
  const secondCredential = (await secondGrant.json()).secret
  const foreign = settings.path.replace(session.principal.workspaceId, secondSession.principal.workspaceId) + '/Users'
  const foreignHeaders = { ...contentType, Authorization: 'Bearer ' + secondCredential }
  assert.equal((await request(foreign, { headers: { Authorization: 'Bearer ' + agentCredential } })).status, 401)
  assert.deepEqual((await (await request(foreign, { headers: foreignHeaders })).json()).Resources, [])
  assert.equal((await request(foreign + '/' + record.id, {
    method: 'PATCH', headers: foreignHeaders, body: replaceActive(false),
  })).status, 404)
  assert.equal((await scim('GET', '', undefined, secondCredential)).status, 401)
  assert.equal((await request('/api/v1/work', { cookie: userCookie })).status, 200)
  assert.equal((await request('/api/v1/work', { headers: { Authorization: 'Bearer ' + agentCredential } })).status, 401)
  const disabled = await scim('PATCH', '/' + record.id, replaceActive(false), agentCredential)
  assert.equal(disabled.status, 200)
  assert.equal((await disabled.json()).active, false)
  assert.equal((await request('/api/v1/work', { cookie: userCookie })).status, 401)
  assert.deepEqual(await (await request('/api/v1/session-status', { cookie: userCookie })).json(), { authenticated: false })
  assert.equal((await owner('/api/v1/session')).status, 200)
  assert.equal((await (await scim('POST', '', user, agentCredential)).json()).active, false, 'Create replay leaves deactivation in place')
  assert.equal((await scim('PATCH', '/' + record.id, replaceActive(false), agentCredential)).status, 200)
  assert.equal((await (await scim('GET', '/' + record.id, undefined, agentCredential)).json()).active, false)
  assert.equal((await scim('PATCH', '/' + record.id, replaceActive(true), agentCredential)).status, 200)
  assert.equal((await request('/api/v1/work', { cookie: userCookie })).status, 401, 'Reactivation cannot revive the old session')
  const audits = await db.prepare('SELECT action FROM audit_events WHERE target=? ORDER BY action').bind(record.id).all()
  assert.deepEqual(audits.results.map(row => row.action), ['scim.user_deactivated', 'scim.user_provisioned', 'scim.user_reactivated'])
  assert.equal((await owner(management, 'DELETE')).status, 200)
  assert.equal((await scim('GET', '', undefined, agentCredential)).status, 401)
  await db.prepare("UPDATE memberships SET active=0 WHERE workspace_id='another-workspace' AND user_id=?")
    .bind(secondOwnerId).run()
  assert.equal((await request(foreign, { headers: foreignHeaders })).status, 401, 'An inactive issuer loses SCIM authority')
  console.log('PASS SSO-001 SCIM role mapping, idempotent provision and native session revocation')
} finally {
  await close()
}
