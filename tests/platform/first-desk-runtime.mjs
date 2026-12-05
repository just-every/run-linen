import assert from 'node:assert/strict'
import { test } from 'node:test'
import { portabilityPolicy } from '../../src/platform/portability-policy.mjs'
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
  const password = 'synthetic-employee-password'
  const member = await request('/api/v1/members', {
    method: 'POST', cookie, headers: { 'X-Linen-CSRF': owner.csrfToken },
    body: { name: 'Employee', email: 'employee@example.test', password, roles: ['employee'] },
  })
  assert.equal(member.status, 201)
  const { id: employeeId } = await member.json()
  const login = await request('/api/v1/login', {
    method: 'POST', body: { email: 'employee@example.test', password },
  })
  assert.equal(login.status, 200)
  const employeeCookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const employee = await (await request('/api/v1/session', { cookie: employeeCookie })).json()
  const staff = { method: 'POST', cookie: employeeCookie, headers: { 'X-Linen-CSRF': employee.csrfToken } }
  const staffCatalog = await (await request('/api/v1/catalog', { cookie: employeeCookie })).json()
  const tablet = staffCatalog.items.find(item => item.name === 'Workshop tablet help')
  assert.ok(tablet)
  const work = await request('/api/v1/work', {
    ...staff, body: { title: 'Tablet needs repair', body: 'The screen is blank.', deduplicationKey: 'workshop-tablet' },
  })
  assert.equal(work.status, 201)
  const { id: workId } = await work.json()
  const submit = await request(`/api/v1/work/${workId}/fulfilment`, {
    ...staff, body: { catalogId: tablet.id, catalogRevision: tablet.revision, beneficiaryId: employeeId, purpose: 'Resume workshop inventory' },
  })
  assert.equal(submit.status, 201)
  const { results: duties } = await db.prepare(
    'SELECT kind,state,owner_id FROM work_obligations WHERE workspace_id=? AND work_id=?',
  ).bind(owner.workspace.id, workId).all()
  assert.deepEqual(duties, [{ kind: 'task.manual', state: 'pending', owner_id: owner.principal.userId }])
  assert.equal((await db.prepare('SELECT count(*) n FROM execution_grants').first()).n, 0)

  // A retained installation can have more than one native workspace.
  await db.batch([
    db.prepare("INSERT INTO workspaces VALUES('other-workspace','Other company','2026-12-02')"),
    db.prepare(`INSERT INTO memberships VALUES('other-workspace',?,'["employee"]',1)`).bind(employeeId),
    db.prepare('UPDATE memberships SET active=0 WHERE workspace_id=? AND user_id=?').bind(owner.workspace.id, employeeId),
  ])
  const otherLogin = await request('/api/v1/login', {
    method: 'POST', body: { email: 'employee@example.test', password },
  })
  assert.equal(otherLogin.status, 200)
  const otherCookie = otherLogin.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  assert.deepEqual(await (await request('/api/v1/catalog', { cookie: otherCookie })).json(), { items: [] })
  assert.equal((await request(`/api/v1/work/${workId}`, { cookie: otherCookie })).status, 404)
} finally {
  await close()
}

const demo = await startBaseAuthServer({ firstRun: content, demo: true })
try {
  assert.equal((await demo.request('/')).status, 200)
  assert.equal(await demo.db.prepare('SELECT 1 FROM linen_first_desk').first(), null)
} finally {
  await demo.close()
}
console.log('PASS first desk: public contact, catalog privacy, concurrent owner claim, manual requests, installer audit, and demo isolation')

test('legacy owner setup uses the installed company workspace name', async () => {
  const { request, secret, close } = await startBaseAuthServer({ firstRun: content })
  try {
    const claim = await request('/api/v1/setup', {
      method: 'POST',
      body: {
        bootstrapToken: secret, email: 'owner@example.test', name: 'Owner',
        password: 'synthetic-local-password', workspaceName: 'Linen',
      },
    })
    assert.equal(claim.status, 201)
    const cookie = claim.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    const { workspace } = await (await request('/api/v1/session', { cookie })).json()
    assert.equal(workspace.name, content.name)
  } finally {
    await close()
  }
})

test('native restore rejects a desk that could not be served or claimed', async () => {
  const { db, close } = await startBaseAuthServer()
  try {
    await db.prepare('CREATE TABLE staged_desk AS SELECT * FROM linen_first_desk').run()
    const staged = { db, tables: { linen_first_desk: 'staged_desk' } }
    const insert = db.prepare('INSERT INTO staged_desk VALUES(1, ?, NULL, ?, ?, ?)')
    const cases = [
      ['https://example.test/', '[]', true],
      ['not a web address', '[]', false],
      [null, '{"name":"Workshop help"}', false],
      [null, '[3]', false],
      [null, '["Workshop help","Workshop help"]', false],
    ]
    for (const [website, names, valid] of cases) {
      await db.batch([db.prepare('DELETE FROM staged_desk'), insert.bind(content.name, website, names, '2026-12-02')])
      assert.equal(await portabilityPolicy.validateStaged(staged), valid, `staged desk with website ${website} and names ${names}`)
    }
    await db.batch([db.prepare('DELETE FROM staged_desk'), insert.bind('', null, '["Report an IT issue"]', '1970-01-01')])
    assert.equal(await portabilityPolicy.validateStaged(staged), true)
    await db.prepare("UPDATE staged_desk SET public_email='help@example.test'").run()
    assert.equal(await portabilityPolicy.validateStaged(staged), false)
    await db.prepare("UPDATE staged_desk SET public_email=NULL, public_website='https://example.test/'").run()
    assert.equal(await portabilityPolicy.validateStaged(staged), false)
  } finally {
    await close()
  }
})

test('company websites can contain URL-encoded international paths', async () => {
  // RER's company parser returns a URL after encoding its path.
  const website = new URL('https://example.test/' + '整備窓口'.repeat(12)).href
  const { request, close } = await startBaseAuthServer({
    firstRun: { name: 'Workshop help', website, requestTypes: [] },
  })
  try {
    const page = await request('/')
    assert.equal(page.status, 200)
    assert.ok((await page.text()).includes(`href="${website}"`))
  } finally {
    await close()
  }
})
