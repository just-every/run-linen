import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'

export async function willowLifecycleChecks(api, db) {
  const workspace = 'willow-test'
  await db.prepare('INSERT INTO workspaces VALUES(?,?,?)').bind(workspace, 'Willow checks', '2026-01-01').run()
  const owner = 'willow-owner', employee = 'willow-employee'
  for (const [user, role] of [[owner, 'owner'], [employee, 'employee']]) {
    await db.prepare('INSERT INTO users VALUES(?,?,?,?,?)').bind(user, user + '@example.test', user, 'unused', '2026-01-01').run()
    await db.prepare('INSERT INTO memberships VALUES(?,?,?,1)').bind(workspace, user, JSON.stringify([role])).run()
  }
  await db.prepare('INSERT INTO workspace_settings VALUES(?,?,1)').bind(workspace, '{}').run()
  const headers = { 'x-workspace': workspace, 'x-user': owner }
  const call = (path, body, method) => api(path, body, headers, method)
  const ok = async (path, body, method) => {
    const r = await call(path, body, method)
    assert.ok(r.status < 300, `${path}: ${JSON.stringify(r.value)}`)
    return r.value
  }

  // A loopback Willow roster API fixture, with an employer-scoped credential and cursor.
  const token = randomBytes(32).toString('base64url')
  const joiner = { id: 'first', displayName: 'Willow Starter', period: { start: '2027-03-08', end: null } }
  const leaver = { id: 'second', displayName: 'Willow Leaver', period: { start: '2020-01-01', end: null } }
  let malformed = false, beforePage = async () => {}
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (req.method !== 'GET' || url.pathname !== '/company/roster') return res.writeHead(405).end()
    if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end()
    await beforePage(url.searchParams.has('cursor'))
    const page = url.searchParams.get('cursor') === 'next'
      ? { employees: [malformed ? { ...leaver, period: { ...leaver.period, end: '2027-02-30' } } : leaver], next: null }
      : { employees: [joiner], next: 'next' }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(page))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const config = {
      rosterUrl: `http://127.0.0.1:${server.address().port}/company/roster`,
      itemsPath: '/employees', idPath: '/id', namePath: '/displayName',
      startPath: '/period/start', endPath: '/period/end', nextPath: '/next', cursorParam: 'cursor',
      timezone: 'America/Chicago', effectiveFrom: '2027-01-01',
    }
    const { id } = await ok('/connections', { provider: 'willow', name: 'Local Willow', config, secret: token })
    const prefix = `/connections/${id}`, syncPath = prefix + '/sync-willow'
    const test = await ok(prefix + '/test', { revision: 1 })
    assert.equal(test.evidence.recordsRead, 2)
    assert.equal(test.evidence.readOnly, true)
    const plans = async () => (await ok('/lifecycle')).items.filter(item => item.source === id)
    assert.deepEqual(await plans(), [], 'Read check creates no plans')
    assert.equal((await call(syncPath, { revision: 2 })).status, 409, 'Owner must select the validated HR source')
    assert.equal((await api(syncPath, { revision: 2 })).status, 404, 'Owner in another workspace cannot access this source')
    assert.equal((await api(syncPath, { revision: 2 }, { ...headers, 'x-user': employee, 'x-roles': '["employee"]' })).status, 403)
    await ok('/settings', { revision: 1, settings: { hrSourceConnectionId: id } }, 'PATCH')
    await ok('/calendars', { name: 'Chicago office', timezone: config.timezone, weekdays: [1, 2, 3, 4, 5], startHour: 9, endHour: 17, holidays: [] })
    const task = (key, title, offsetDays, anchor = 'start') => ({
      key, title, offsetDays, anchor, remindDays: 1, assignee: { type: 'owner' },
    })
    await ok('/lifecycle-templates', { name: 'New starter', kind: 'join', match: {}, tasks: [
      task('laptop', 'Prepare laptop', -2), task('welcome', 'Send welcome packet', 0),
    ] })
    await ok('/lifecycle-templates', { name: 'Departure', kind: 'leave', match: {}, tasks: [
      task('return', 'Collect laptop', 1, 'end'),
    ] })
    const sync = () => ok(syncPath, { revision: 2 })
    const summary = (onboarded = 0, rescheduled = 0, offboarded = 0) => ({
      recordsRead: 2, onboarded, rescheduled, offboarded, needsReview: 0,
    })
    malformed = true
    assert.equal((await call(syncPath, { revision: 2 })).status, 502)
    assert.deepEqual(await plans(), [], 'A malformed later page leaves the earlier page untouched')
    malformed = false
    assert.deepEqual(await sync(), summary(1))
    const [original] = await plans()
    assert.equal(original.kind, 'join')
    assert.equal(original.effective_at, '2027-03-08T06:00:00.000Z')
    const tasks = async plan => (await ok(`/lifecycle/${plan.id}`)).obligations
    const originalTasks = await tasks(original)
    const laptop = originalTasks.find(item => item.title === 'Prepare laptop')
    const welcome = originalTasks.find(item => item.title === 'Send welcome packet')
    assert.equal(laptop.due_at, '2027-03-04T15:00:00.000Z')
    await ok(`/lifecycle-tasks/${welcome.id}/complete`, { revision: welcome.revision })
    assert.deepEqual(await sync(), summary(), 'An identical hire is read-only')

    joiner.period.start = '2027-03-22'
    assert.deepEqual(await sync(), summary(0, 1))
    const [updated] = await plans()
    assert.equal(updated.id, original.id)
    assert.equal(updated.effective_at, '2027-03-22T05:00:00.000Z')
    const moved = await tasks(updated)
    assert.deepEqual(moved.map(item => item.id).sort(), originalTasks.map(item => item.id).sort())
    assert.equal(moved.find(item => item.id === laptop.id).due_at, '2027-03-18T14:00:00.000Z')
    const completed = moved.find(item => item.id === welcome.id)
    assert.equal(completed.state, 'done')
    assert.equal(completed.due_at, welcome.due_at)
    assert.deepEqual(await sync(), summary(), 'An identical start-date change is read-only')

    leaver.period.end = '2027-03-23'
    let unblock
    const blocked = new Promise(resolve => { unblock = resolve })
    let started
    const firstPage = new Promise(resolve => { started = resolve })
    beforePage = async next => { if (!next) { started(); await blocked } }
    const ending = sync()
    try {
      await firstPage
      const concurrent = await call(syncPath, { revision: 2 })
      assert.equal(concurrent.status, 409)
      assert.equal(concurrent.value.code, 'willow_sync_running')
    } finally {
      beforePage = async () => {}
      unblock()
    }
    assert.deepEqual(await ending, summary(0, 0, 1))
    const all = await plans()
    assert.equal(all.length, 2)
    const offboarding = all.find(plan => plan.kind === 'leave')
    assert.notEqual(offboarding.person_id, original.person_id)
    assert.equal(offboarding.effective_at, '2027-03-23T05:00:00.000Z')
    const endTasks = await tasks(offboarding)
    assert.deepEqual(endTasks.map(item => item.kind).sort(), ['identity.disable', 'sessions.revoke', 'task.manual'])
    assert.equal(endTasks.find(item => item.title === 'Collect laptop').due_at, '2027-03-24T14:00:00.000Z')
    assert.deepEqual(await sync(), summary(), 'An identical termination is read-only')
    assert.deepEqual(await plans(), all)
    assert.deepEqual(await tasks(updated), moved)
    assert.deepEqual(await tasks(offboarding), endTasks)
    // A credential revoked during a read cannot change an existing plan.
    joiner.period.start = '2027-04-01'
    beforePage = async next => {
      if (!next) await ok(prefix + '/disconnect', { revision: 2 })
    }
    const revoked = await call(syncPath, { revision: 2 })
    assert.equal(revoked.status, 409)
    assert.equal(revoked.value.code, 'willow_source_not_current')
    beforePage = async () => {}
    assert.deepEqual(await tasks(updated), moved)
    assert.equal((await call(syncPath, { revision: 3 })).status, 409)
    assert.deepEqual(await plans(), all, 'Disconnect preserves the established plans')
    console.log('PASS Willow HTTP roster fixture: hire, pending-date amendment, termination, replay, disconnect and workspace isolation')
  } finally {
    const closed = once(server, 'close')
    server.close()
    await closed
  }
}
