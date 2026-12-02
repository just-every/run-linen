import assert from 'node:assert/strict'
import { startBaseAuthServer } from './base-auth-server.mjs'

const content = {
  name: 'Belltower & Sons <Cycles>',
  email: 'hello@example.test',
  supportEmail: 'support@example.test',
  website: 'https://example.test/',
  requestTypes: [{ name: 'Workshop tablet help' }, { name: 'Inventory access' }, { name: 'Inventory access' }],
}

const { db, request, secret, close } = await startBaseAuthServer({ firstRun: content })
try {
  const pages = await Promise.all([request('/'), request('/'), request('/', { method: 'HEAD' })])
  assert.deepEqual(pages.map(page => page.status), [200, 200, 200])
  assert.equal(await pages[2].text(), '')
  const publicPage = await pages[0].text()
  assert.equal(await pages[1].text(), publicPage)
  assert.match(publicPage, /Belltower &amp; Sons &lt;Cycles&gt; help desk/)
  assert.match(publicPage, /href="mailto:support@example.test"/)
  assert.doesNotMatch(publicPage, /owner@example.test|Inventory access|waiting for its owner/)
  assert.equal((await request('/api/v1/catalog')).status, 401)
  assert.equal((await request('/', { method: 'POST' })).status, 405)

  const claims = await Promise.all([1, 2].map(() => request('/auth/bootstrap', {
    method: 'POST', body: { token: secret, displayName: 'Owner' },
  })))
  assert.deepEqual(claims.map(claim => claim.status).sort(), [303, 409])
  const cookie = claims.find(claim => claim.status === 303).headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const owner = await (await request('/api/v1/session', { cookie })).json()
  assert.equal(owner.workspace.name, content.name)
  assert.equal((await request('/app', { cookie })).headers.get('location'), '/setup')
  assert.equal((await request('/setup', {
    method: 'POST', cookie, body: 'confirm=yes',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  })).status, 303)
  assert.equal((await request('/', { cookie })).headers.get('location'), '/app')
  const { items } = await (await request('/api/v1/catalog', { cookie })).json()
  assert.deepEqual(items.map(item => item.name).sort(), ['Inventory access', 'Workshop tablet help'])
  const { results: rows } = await db.prepare('SELECT kind,owner_id FROM work_catalog').all()
  assert.deepEqual(rows, Array(2).fill({ kind: 'service', owner_id: owner.principal.userId }))
  const { events } = await (await request('/api/v1/audit-events', { cookie })).json()
  assert.deepEqual(events.filter(event => event.actorId === 'linen-installer').map(event => event.action).sort(),
    ['catalog.created', 'catalog.created', 'first_run.desk.opened'])
  assert.equal((await db.prepare('SELECT count(*) n FROM rer_first_run').first()).n, 1)
  assert.equal((await db.prepare('SELECT count(*) n FROM work_records').first()).n, 0)
  assert.equal((await db.prepare('SELECT count(*) n FROM execution_grants').first()).n, 0)
} finally {
  await close()
}

const demo = await startBaseAuthServer({ firstRun: content, demo: true })
try {
  assert.match(await (await demo.request('/')).text(), /waiting for its owner/)
  assert.equal(await demo.db.prepare('SELECT 1 FROM linen_first_desk').first(), null)
} finally {
  await demo.close()
}
console.log('PASS first desk: public contact, catalog privacy, concurrent owner claim, manual requests, installer audit, and demo isolation')
