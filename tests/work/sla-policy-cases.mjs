import assert from 'node:assert/strict';
/** DESK-004: ordered SLA policies, the US federal holiday catalog, waiting-on pauses and visible breaches through public routes. */
export async function slaPolicyChecks(workspaceApi, db) {
  const api = (path, body, headers = {}) => workspaceApi(path, body, { 'x-test-now': '2026-01-30T12:00:00.000Z', ...headers });
  const employee = { 'x-user': 'employee', 'x-roles': '["employee"]' }, requester = { 'x-user': 'stranger', 'x-roles': '["employee"]' };
  const agent = { 'x-user': 'sla-agent', 'x-roles': '["operator"]' }, auditor = { 'x-user': 'sla-auditor', 'x-roles': '["auditor"]' };
  await db.batch(['sla-agent', 'sla-auditor'].flatMap((user, index) => [
    db.prepare('INSERT INTO users VALUES(?,?,?,?,?)').bind(user, `synthetic-linen-${13001 + index}`, user, 'synthetic-linen-13003', '2026-01-01'),
    db.prepare('INSERT INTO memberships VALUES(?,?,?,1)').bind('a', user, JSON.stringify([index ? 'auditor' : 'operator'])),
  ]));
  const check = (r, status = 200) => { assert.equal(r.status, status, 'DESK-004 ' + JSON.stringify(r)); return r.value; };
  const ny = { name: 'New York office', location: 'New York', timezone: 'America/New_York', weekdays: [1, 2, 3, 4, 5], startHour: 9, endHour: 17, holidays: [], holidayCatalog: 'us-federal' };
  check(await api('/calendars', { ...ny, holidayCatalog: 'uk-bank' }), 422);
  const calendar = check(await api('/calendars', ny), 201);
  const executives = check(await api('/requester-groups', { name: 'Executives', memberIds: ['employee', 'sla-agent'] }), 201);
  check(await api('/requester-groups', { name: 'Executives', memberIds: ['employee'] }), 409);
  const p2 = { name: 'P2 business hours', position: 2, priority: 'P2', calendarId: calendar.id, firstResponseMinutes: 60, nextResponseMinutes: 120, resolutionMinutes: 240, pauseOn: ['requester', 'vendor'] };
  check(await api('/sla-policies', p2, employee), 403);
  check(await api('/sla-policies', { ...p2, calendarId: 'missing' }), 422);
  check(await api('/sla-policies', { ...p2, resolutionMinutes: 0 }), 422);
  check(await api('/sla-policies', p2), 201);
  check(await api('/sla-policies', { ...p2, name: 'Same position' }), 409);
  check(await api('/sla-policies', { name: 'Executive P2', position: 1, priority: 'P2', requesterGroupId: executives.id, firstResponseMinutes: 30, nextResponseMinutes: 60, resolutionMinutes: 120 }), 201);
  check(await api('/sla-policies', { name: 'Everything else', position: 3, firstResponseMinutes: 480, nextResponseMinutes: 480, resolutionMinutes: 2880 }), 201);
  assert.deepEqual(check(await api('/sla-policies')).items.map(p => p.name), ['Executive P2', 'P2 business hours', 'Everything else']);

  // Friday 16 January 2026, 4:30 pm in New York; Monday 19 January is Martin Luther King Jr. Day.
  const fridayAfternoon = '2026-01-16T21:30:00.000Z';
  async function ticket(key, headers, extra = {}, openedAt = fridayAfternoon) {
    const work = check(await api('/work', { title: `Printer down ${key}`, body: 'The floor printer is offline.', deduplicationKey: `sla-${key}`, ...extra }, headers), 201);
    // Test time fixture: the ticket was opened on the Friday afternoon.
    await db.prepare('UPDATE work_records SET created_at=? WHERE id=?').bind(openedAt, work.id).run();
    const current = check(await api(`/work/${work.id}`)).work;
    check(await api(`/work/${work.id}/classification/override`, { type: 'incident', category: 'hardware', subcategory: 'printer', impact: 'medium', urgency: 'high', priority: 'P2', revision: 0, workRevision: current.revision, reason: 'Floor printer is down for a team.' }));
    return check(await api(`/work/${work.id}`)).work;
  }
  const sla = id => api(`/work/${id}/sla`);
  const a = await ticket('a', requester);
  check(await api(`/work/${a.id}/sla`, undefined, requester), 403);
  let clock = check(await sla(a.id));
  assert.equal(clock.policy.name, 'P2 business hours');
  assert.equal(clock.policy.calendar.location, 'New York');
  assert.equal(clock.firstResponse.dueAt, '2026-01-20T14:30:00.000Z', 'DESK-004 first response skips the weekend and the federal holiday: Tuesday 9:30 am');
  assert.equal(clock.resolution.dueAt, '2026-01-20T17:30:00.000Z', 'DESK-004 the P2 is due Tuesday 12:30 pm in New York');
  assert.equal(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'long' }).format(new Date(clock.resolution.dueAt)), 'Tuesday');
  assert.equal(clock.resolution.state, 'breached');
  assert.equal(clock.resolution.breachedAt, clock.resolution.dueAt, 'DESK-004 the ticket shows when its target was breached');

  // A requester in the Executives group matches the earlier policy, which runs on calendar hours.
  const executive = await ticket('exec', employee);
  clock = check(await sla(executive.id));
  assert.equal(clock.policy.name, 'Executive P2');
  assert.equal(clock.policy.hours, 'calendar');
  assert.equal(clock.resolution.dueAt, '2026-01-16T23:30:00.000Z');

  // Awaiting the requester stops the clock; an internal hold without a waiting-on party does not.
  const b = await ticket('b', requester);
  let revision = b.revision;
  check(await api(`/work/${b.id}/commands`, { revision, command: 'resume', reason: 'x', waitingOn: 'requester' }), 422);
  check(await api(`/work/${b.id}/commands`, { revision, command: 'pause', reason: 'Asked which floor the printer is on', waitingOn: 'requester' }));
  clock = check(await sla(b.id));
  assert.equal(clock.resolution.state, 'breached', 'DESK-004 a pause after the due time never clears a breach');
  revision = check(await api(`/work/${b.id}`)).work.revision;
  check(await api(`/work/${b.id}/commands`, { revision, command: 'resume', reason: 'Requester answered' }));
  revision = check(await api(`/work/${b.id}`)).work.revision;
  check(await api(`/work/${b.id}/commands`, { revision, command: 'pause', reason: 'Internal hold' }));
  revision = check(await api(`/work/${b.id}`)).work.revision;
  check(await api(`/work/${b.id}/commands`, { revision, command: 'resume', reason: 'Hold over' }));
  // Test time fixture: the requester pause ran 10-11 am and the internal hold 11 am-noon on Tuesday.
  await db.prepare("UPDATE work_sla_pauses SET paused_at='2026-01-20T15:00:00.000Z',resumed_at='2026-01-20T16:00:00.000Z' WHERE work_id=? AND waiting_on='requester'").bind(b.id).run();
  await db.prepare("UPDATE work_sla_pauses SET paused_at='2026-01-20T16:00:00.000Z',resumed_at='2026-01-20T17:00:00.000Z' WHERE work_id=? AND waiting_on IS NULL").bind(b.id).run();
  clock = check(await sla(b.id));
  assert.equal(clock.firstResponse.dueAt, '2026-01-20T14:30:00.000Z');
  assert.equal(clock.resolution.dueAt, '2026-01-20T18:30:00.000Z', 'DESK-004 pausing for the requester extends the due time by the paused business hour');
  assert.deepEqual(clock.pauses.map(p => [p.waiting_on, p.stopsClock]), [['requester', true], [null, false]]);

  // Next response: each requester message after an agent reply starts a target the next agent reply meets.
  check(await api(`/work/${a.id}/messages`, { body: 'Looking at the printer now.', visibility: 'public', sourceMessageId: 'sla-agent-1' }), 201);
  check(await api(`/work/${a.id}/messages`, { body: 'It is still offline.', visibility: 'public', sourceMessageId: 'sla-requester-1' }, requester), 201);
  clock = check(await sla(a.id));
  assert.equal(clock.firstResponse.state, 'breached'); assert.ok(clock.firstResponse.metAt > clock.firstResponse.dueAt);
  assert.equal(clock.nextResponses.length, 1); assert.equal(clock.nextResponses[0].metAt, null);
  assert.ok(clock.nextResponses[0].dueAt > clock.nextResponses[0].startedAt);
  const queuedReply = async () => check(await api('/work')).items.find(row => row.id === a.id).nextResponse;
  assert.equal((await queuedReply()).dueAt, clock.nextResponses[0].dueAt, 'DESK-004 the queue shows the outstanding reply deadline');
  check(await api(`/work/${a.id}/messages`, { body: 'Replaced the fuser; try again.', visibility: 'public', sourceMessageId: 'sla-agent-2' }), 201);
  clock = check(await sla(a.id));
  assert.equal(clock.nextResponses[0].state, 'met');
  assert.equal(await queuedReply(), undefined, 'DESK-004 a public answer clears the outstanding reply from the queue');

  // The breach shows on the report beside its denominator.
  const report = check(await api('/reports/work?from=2026-01-16T00:00:00.000Z&to=2026-01-17T00:00:00.000Z&timezone=America/New_York'));
  const rows = report.sla.rows.filter(r => [a.id, b.id, executive.id].includes(r.workId));
  assert.equal(rows.length, 3);
  assert.ok(rows.every(r => r.resolution.state === 'breached' && r.resolution.breachedAt));
  assert.ok(report.sla.counts.resolution.breached >= 3 && report.sla.denominator >= 3);
  check(await api('/reports/work?from=2026-01-16T00:00:00.000Z&to=2026-01-17T00:00:00.000Z&timezone=America/New_York', undefined, requester), 403);

  // The auditor is an explicit beneficiary, preserving the existing ticket reader boundary.
  // A report role alone grants no new ticket, department or restricted readership.
  const business = await ticket('reader-business', undefined, { beneficiaryId: 'sla-auditor' });
  const calendarHours = await ticket('reader-calendar', agent, { beneficiaryId: 'sla-auditor' });
  const restricted = await ticket('reader-restricted', undefined, { sensitivity: 'restricted' });
  const hr = await ticket('reader-hr', undefined, { sensitivity: 'hr' });
  const outside = await ticket('reader-outside', undefined, {}, '2026-01-17T00:00:00.000Z');
  const period = '/reports/work?from=2026-01-16T00:00:00.000Z&to=2026-01-17T00:00:00.000Z&timezone=America/New_York';
  const expectedIds = [a.id, b.id, executive.id, business.id, calendarHours.id].sort();
  for (const reader of [{}, agent, auditor]) {
    for (const [work, name, hours, firstMinutes, nextMinutes, resolutionMinutes, firstDue, resolutionDue] of [
      [business, 'P2 business hours', 'business', 60, 120, 240, '2026-01-20T14:30:00.000Z', '2026-01-20T17:30:00.000Z'],
      [calendarHours, 'Executive P2', 'calendar', 30, 60, 120, '2026-01-16T22:00:00.000Z', '2026-01-16T23:30:00.000Z'],
    ]) {
      const target = check(await api(`/work/${work.id}/sla`, undefined, reader));
      assert.equal(target.workId, work.id);
      assert.deepEqual([target.policy.name, target.policy.hours, target.policy.firstResponseMinutes, target.policy.nextResponseMinutes, target.policy.resolutionMinutes],
        [name, hours, firstMinutes, nextMinutes, resolutionMinutes]);
      assert.deepEqual([target.firstResponse.dueAt, target.firstResponse.breachedAt, target.firstResponse.state], [firstDue, firstDue, 'breached']);
      assert.deepEqual([target.resolution.dueAt, target.resolution.breachedAt, target.resolution.state], [resolutionDue, resolutionDue, 'breached']);
      const scoped = check(await api(period, undefined, reader));
      assert.deepEqual(scoped.sla.rows.find(row => row.workId === work.id), { workId: work.id, title: work.title,
        policy: target.policy, firstResponse: target.firstResponse, nextResponses: target.nextResponses, resolution: target.resolution, pauses: target.pauses });
      assert.deepEqual([scoped.from, scoped.to, scoped.timezone], ['2026-01-16T00:00:00.000Z', '2026-01-17T00:00:00.000Z', 'America/New_York']);
      assert.deepEqual(scoped.rows.map(row => row.id).sort(), expectedIds);
      assert.deepEqual(scoped.sla.rows.map(row => row.workId).sort(), expectedIds);
      assert.deepEqual([scoped.denominator, scoped.sla.denominator], [5, 5]);
      assert.deepEqual(scoped.sla.counts, {
        firstResponse: { met: 0, breached: 5, running: 0, paused: 0 },
        nextResponse: { met: 1, breached: 0, running: 0, paused: 0 },
        resolution: { met: 0, breached: 5, running: 0, paused: 0 },
      });
      assert.ok([restricted.id, hr.id, outside.id].every(id => !scoped.sla.rows.some(row => row.workId === id)));
    }
  }
  for (const work of [business, calendarHours]) check(await api(`/work/${work.id}/sla`, undefined, requester), 403);
  for (const reader of [agent, auditor]) {
    for (const work of [restricted, hr]) check(await api(`/work/${work.id}/sla`, undefined, reader), 404);
  }
  check(await api(`/work/${a.id}/sla`, undefined, auditor), 404);
  check(await api(period, undefined, requester), 403);
  await holidayCalendarChecks(workspaceApi, db);
  await policyBindingChecks(workspaceApi, db);
  console.log('PROBE DESK-020 4: distinct active operator and auditor GET permitted business and calendar ticket targets and explicit period report -> 200, bound targets and exact breach times, five normal rows and breaches, one met next response; restricted, HR and end-boundary rows excluded; requester reads 403; unrelated auditor ticket read 404');
  console.log('PASS DESK-004 public routes: ordered policies by priority/category/requester group, business or calendar hours, US federal holiday catalog per location calendar, first/next/resolution targets, waiting-on pauses, breaches on ticket and report');
}

/** DESK-004 point 5: the federal catalog's observed dates and Inauguration Day, beside an owner's listed dates, change real due times. */
async function holidayCalendarChecks(workspaceApi, db) {
  await db.exec(`INSERT INTO workspaces VALUES('desk004cal','Desk 004 calendars','2026-01-01'); INSERT INTO memberships VALUES('desk004cal','owner','["owner"]',1); INSERT INTO memberships VALUES('desk004cal','employee','["employee"]',1);`);
  const api = (path, body, headers = {}) => workspaceApi(path, body, { 'x-workspace': 'desk004cal', 'x-test-now': '2026-01-30T12:00:00.000Z', ...headers });
  const employee = { 'x-user': 'employee', 'x-roles': '["employee"]' };
  const check = (r, status = 200) => { assert.equal(r.status, status, 'DESK-004 calendar ' + JSON.stringify(r)); return r.value; };
  const office = { location: 'New York', timezone: 'America/New_York', weekdays: [1, 2, 3, 4, 5], startHour: 9, endHour: 17 };
  // Three calendars on the same hours: the catalog alone, the catalog beside an owner-listed Monday 6 July 2026, and the listed Monday alone.
  const catalog = check(await api('/calendars', { ...office, name: 'Catalog only', holidays: [], holidayCatalog: 'us-federal' }), 201);
  const combined = check(await api('/calendars', { ...office, name: 'Catalog and listed', holidays: ['2026-07-06'], holidayCatalog: 'us-federal' }), 201);
  const listed = check(await api('/calendars', { ...office, name: 'Listed only', holidays: ['2026-07-06'], holidayCatalog: null }), 201);
  const bind = (name, position, priority, calendarId) => api('/sla-policies', { name, position, priority, calendarId, firstResponseMinutes: 45, nextResponseMinutes: 30, resolutionMinutes: 60 });
  check(await bind('Catalog only P1', 1, 'P1', catalog.id), 201);
  check(await bind('Catalog and listed P3', 2, 'P3', combined.id), 201);
  check(await bind('Listed only P4', 3, 'P4', listed.id), 201);
  async function due(key, priority, openedAt) {
    const work = check(await api('/work', { title: `Calendar ${key}`, body: 'The floor printer is offline.', deduplicationKey: `sla-cal-${key}` }, employee), 201);
    // Test time fixture: the ticket was opened at the given instant.
    await db.prepare('UPDATE work_records SET created_at=? WHERE id=?').bind(openedAt, work.id).run();
    const current = check(await api(`/work/${work.id}`)).work;
    check(await api(`/work/${work.id}/classification/override`, { type: 'incident', category: 'hardware', subcategory: 'printer', impact: 'medium', urgency: 'high', priority, revision: 0, workRevision: current.revision, reason: 'Floor printer is down for a team.' }));
    const clock = check(await api(`/work/${work.id}/sla`));
    assert.equal(clock.workId, work.id);
    return [clock.policy.name, clock.firstResponse.dueAt, clock.resolution.dueAt];
  }
  // Thursday 2 July 2026, 4:30 pm EDT: 30 working minutes remain. Saturday 4 July is observed Friday 3 July, so the rest waits for Monday 6 July.
  assert.deepEqual(await due('sat', 'P1', '2026-07-02T20:30:00.000Z'), ['Catalog only P1', '2026-07-06T13:15:00.000Z', '2026-07-06T13:30:00.000Z'],
    'DESK-004 a Saturday holiday is observed the Friday before: Friday 3 July is skipped, the target lands Monday 9:30 am');
  // Friday 2 July 2027, 4:30 pm EDT: Sunday 4 July is observed Monday 5 July, so the rest waits for Tuesday 6 July.
  assert.deepEqual(await due('sun', 'P1', '2027-07-02T20:30:00.000Z'), ['Catalog only P1', '2027-07-06T13:15:00.000Z', '2027-07-06T13:30:00.000Z'],
    'DESK-004 a Sunday holiday is observed the Monday after: Monday 5 July is skipped, the target lands Tuesday 9:30 am');
  // Wednesday 19 January 2033, 4:30 pm EST: Thursday 20 January is Inauguration Day, an ordinary working day in the catalog.
  assert.deepEqual(await due('inauguration', 'P1', '2033-01-19T21:30:00.000Z'), ['Catalog only P1', '2033-01-20T14:15:00.000Z', '2033-01-20T14:30:00.000Z'],
    'DESK-004 Inauguration Day is excluded from the catalog: Thursday 20 January 2033 counts as working time');
  // The owner's listed Monday 6 July and the catalog's observed Friday 3 July both apply together; either alone moves the target less.
  assert.deepEqual(await due('combined', 'P3', '2026-07-02T20:30:00.000Z'), ['Catalog and listed P3', '2026-07-07T13:15:00.000Z', '2026-07-07T13:30:00.000Z'],
    'DESK-004 owner-listed dates add to the federal catalog: Friday (catalog) and Monday (listed) are both skipped, the target lands Tuesday 9:30 am');
  assert.deepEqual(await due('listed', 'P4', '2026-07-02T20:30:00.000Z'), ['Listed only P4', '2026-07-03T13:15:00.000Z', '2026-07-03T13:30:00.000Z'],
    'DESK-004 without the catalog only the listed date applies: the observed Friday 3 July is a working day');
}

/** DESK-004 points 3 and 6: first-match binding on category and priority together, a priority change rebinding from the opening, and resolution met by closing. */
async function policyBindingChecks(workspaceApi, db) {
  await db.exec(`INSERT INTO workspaces VALUES('desk004bind','Desk 004 binding','2026-01-01'); INSERT INTO memberships VALUES('desk004bind','owner','["owner"]',1); INSERT INTO memberships VALUES('desk004bind','employee','["employee"]',1);`);
  const api = (path, body, headers = {}) => workspaceApi(path, body, { 'x-workspace': 'desk004bind', ...headers });
  const employee = { 'x-user': 'employee', 'x-roles': '["employee"]' };
  const check = (r, status = 200) => { assert.equal(r.status, status, 'DESK-004 binding ' + JSON.stringify(r)); return r.value; };
  // Calendar-hours policies, owner order: a category and priority pair, the category alone, the priority alone, then everything else.
  const policy = (name, position, criteria, resolutionMinutes) => api('/sla-policies', { name, position, ...criteria, firstResponseMinutes: 15, nextResponseMinutes: 30, resolutionMinutes });
  check(await policy('Network P1', 1, { category: 'network', priority: 'P1' }, 60), 201);
  check(await policy('Network any', 2, { category: 'network' }, 120), 201);
  check(await policy('P1 any', 3, { priority: 'P1' }, 90), 201);
  check(await policy('Everything else', 4, {}, 2880), 201);
  check(await policy('Unknown category', 5, { category: 'plumbing' }, 60), 422);
  const opened = '2026-03-02T15:00:00.000Z';
  const minutesAfter = (iso, minutes) => new Date(Date.parse(iso) + minutes * 60000).toISOString();
  async function open(key, createdAt = opened) {
    const work = check(await api('/work', { title: `Binding ${key}`, body: 'Something is not working.', deduplicationKey: `sla-bind-${key}` }, employee), 201);
    // Test time fixture: the ticket was opened at the given instant.
    await db.prepare('UPDATE work_records SET created_at=? WHERE id=?').bind(createdAt, work.id).run();
    return work.id;
  }
  const impactFor = { P1: ['high', 'high'], P3: ['high', 'low'], P4: ['low', 'low'] };
  async function classify(id, category, subcategory, priority) {
    const [impact, urgency] = impactFor[priority];
    const current = check(await api(`/work/${id}`)).work, classification = check(await api(`/work/${id}/classification`));
    check(await api(`/work/${id}/classification/override`, { type: 'incident', category, subcategory, impact, urgency, priority, revision: classification.revision, workRevision: current.revision, reason: 'Classified by the agent.' }));
  }
  const bound = async id => { const c = check(await api(`/work/${id}/sla`)); return [c.policy.name, c.resolution.dueAt, c.policy.boundAt]; };
  for (const [key, category, subcategory, priority, expected, minutes] of [
    ['hardware-p3', 'hardware', 'printer', 'P3', 'Everything else', 2880],
    ['network-p3', 'network', 'vpn', 'P3', 'Network any', 120],
    ['network-p1', 'network', 'wifi', 'P1', 'Network P1', 60],
    ['hardware-p1', 'hardware', 'laptop', 'P1', 'P1 any', 90],
  ]) {
    const id = await open(key);
    await classify(id, category, subcategory, priority);
    const [name, dueAt] = await bound(id);
    assert.deepEqual([name, dueAt], [expected, minutesAfter(opened, minutes)], `DESK-004 ${category} ${priority} binds ${expected}, due from the ticket's opening`);
  }
  // A priority change rebinds, and the new targets still run from the opening rather than from the change.
  const moving = await open('moving');
  await classify(moving, 'hardware', 'printer', 'P3');
  const [firstName, , firstBoundAt] = await bound(moving);
  assert.equal(firstName, 'Everything else');
  await classify(moving, 'hardware', 'printer', 'P1');
  let [name, dueAt, boundAt] = await bound(moving);
  assert.deepEqual([name, dueAt], ['P1 any', minutesAfter(opened, 90)], 'DESK-004 raising the priority rebinds the ticket to the P1 policy, due from its opening');
  assert.ok(boundAt >= firstBoundAt);
  await classify(moving, 'network', 'vpn', 'P1');
  [name, dueAt] = await bound(moving);
  assert.deepEqual([name, dueAt], ['Network P1', minutesAfter(opened, 60)], 'DESK-004 changing the category rebinds to the first policy matching both criteria');
  await classify(moving, 'network', 'vpn', 'P4');
  [name, dueAt] = await bound(moving);
  assert.deepEqual([name, dueAt], ['Network any', minutesAfter(opened, 120)], 'DESK-004 lowering the priority rebinds to the category policy, due from its opening');

  // Resolution is met by closing: running while open, met at the close instant once closed, and a late close is still a breach at the due time.
  const recent = await open('closing', new Date(Date.now() - 10 * 60000).toISOString());
  await classify(recent, 'network', 'wifi', 'P3');
  let clock = check(await api(`/work/${recent}/sla`));
  assert.deepEqual([clock.policy.name, clock.resolution.state, clock.resolution.metAt, clock.resolution.breachedAt], ['Network any', 'running', null, null]);
  const closeOnTime = async id => { const work = check(await api(`/work/${id}`)).work; return check(await api(`/work/${id}/commands`, { revision: work.revision, command: 'close', resolutionCode: 'Solved (workaround)', reason: 'Access restored and confirmed' })); };
  const closed = await closeOnTime(recent);
  clock = check(await api(`/work/${recent}/sla`));
  assert.equal(clock.resolution.state, 'met', 'DESK-004 closing the ticket within its target meets the resolution');
  assert.equal(clock.resolution.metAt, check(await api(`/work/${recent}`)).work.closed_at);
  assert.ok(clock.resolution.metAt > clock.resolution.startedAt && clock.resolution.metAt <= clock.resolution.dueAt && clock.resolution.breachedAt === null);
  assert.equal(closed.state, 'closed');
  const late = await open('late-close', new Date(Date.now() - 3 * 86400000).toISOString());
  await classify(late, 'network', 'wifi', 'P3');
  assert.equal(check(await api(`/work/${late}/sla`)).resolution.state, 'breached');
  await closeOnTime(late);
  clock = check(await api(`/work/${late}/sla`));
  assert.deepEqual([clock.resolution.state, clock.resolution.breachedAt, clock.resolution.breachedAt === clock.resolution.dueAt, clock.resolution.metAt > clock.resolution.dueAt], ['breached', clock.resolution.dueAt, true, true], 'DESK-004 a close after the due time is met late, a breach at the due time');
}

/** DESK-005: escalation levels before and after an SLA breach and the awaiting-requester reminder rule, through public routes and the scheduler duty. */
export async function escalationChecks(workspaceApi, db) {
  // An own workspace keeps these rules from escalating or resolving other suites' tickets.
  let testAt;
  const api = (path, body, headers = {}) => workspaceApi(path, body, { 'x-workspace': 'desk005', ...(testAt ? { 'x-test-now': testAt } : {}), ...headers });
  const check = (r, status = 200) => { assert.equal(r.status, status, 'DESK-005 ' + JSON.stringify(r)); return r.value; };
  const employee = { 'x-user': 'employee', 'x-roles': '["employee"]' };
  await db.exec(`INSERT INTO workspaces VALUES('desk005','Desk 005','2026-01-01'); INSERT INTO users VALUES('desk-agent','agent@test','Avery Agent','unused','2026-01-01'); INSERT INTO users VALUES('desk-lead','lead@test','Lee Lead','unused','2026-01-01'); INSERT INTO users VALUES('it-manager','manager@test','Morgan Manager','unused','2026-01-01'); INSERT INTO memberships VALUES('desk005','owner','["owner"]',1); INSERT INTO memberships VALUES('desk005','employee','["employee"]',1); INSERT INTO memberships VALUES('desk005','desk-agent','["operator"]',1); INSERT INTO memberships VALUES('desk005','desk-lead','["operator"]',1); INSERT INTO memberships VALUES('desk005','it-manager','["operator"]',1);`);
  const calendar = check(await api('/calendars', { name: 'New York office', location: 'New York', timezone: 'America/New_York', weekdays: [1, 2, 3, 4, 5], startHour: 9, endHour: 17, holidays: [], holidayCatalog: 'us-federal' }), 201);
  check(await api('/sla-policies', { name: 'P2 business hours', position: 1, priority: 'P2', calendarId: calendar.id, firstResponseMinutes: 60, nextResponseMinutes: 120, resolutionMinutes: 240 }), 201);
  check(await api('/sla-policies', { name: 'Everything else', position: 2, firstResponseMinutes: 480, nextResponseMinutes: 480, resolutionMinutes: 2880, pauseOn: ['requester', 'vendor'] }), 201);
  const level = (n, offsetMinutes, notify, label) => ({ target: 'first_response', level: n, offsetMinutes, notify, label });
  check(await api('/escalation-levels', level(1, -15, 'assignee', 'Agent'), employee), 403);
  check(await api('/escalation-levels', level(2, -5, 'employee', 'Group lead')), 422);
  check(await api('/escalation-levels', level(1, -15, 'assignee', 'Agent')));
  check(await api('/escalation-levels', level(2, -5, 'desk-lead', 'Group lead')));
  check(await api('/escalation-levels', level(3, 30, 'it-manager', 'IT manager')));
  check(await api('/waiting-rule', { remindBusinessDays: 5, resolveBusinessDays: 3 }), 422);
  const rules = check(await api('/waiting-rule', { remindBusinessDays: 3, resolveBusinessDays: 5 }));
  assert.deepEqual(rules.levels.map(l => [l.level, l.offset_minutes, l.notify]), [[1, -15, 'assignee'], [2, -5, 'desk-lead'], [3, 30, 'it-manager']]);
  const minutesAgo = m => new Date(Date.now() - m * 60000).toISOString(), daysAgo = d => minutesAgo(d * 1440 + 10);
  async function ticket(key, priority, impact) {
    const work = check(await api('/work', { title: `Escalation ${key}`, body: 'Payroll export fails.', deduplicationKey: `desk005-${key}` }, employee), 201);
    const current = check(await api(`/work/${work.id}`)).work;
    check(await api(`/work/${work.id}/classification/override`, { type: 'incident', category: 'software', subcategory: 'application', impact, urgency: 'high', priority, revision: 0, workRevision: current.revision, reason: 'Payroll cannot run.' }));
    return check(await api(`/work/${work.id}`)).work;
  }
  const tick = () => api('/work/process-due', {});
  const followups = async id => check(await api(`/work/${id}/followups`)).items;
  const notes = async (id, headers) => check(await api(`/work/${id}`, undefined, headers)).messages;

  // A P1 nears its first-response target: level 1 (agent) fires 15 minutes before, level 2 (group lead) 5 minutes before, level 3 after the breach.
  let p1 = await ticket('p1', 'P1', 'high');
  p1 = check(await api(`/work/${p1.id}/commands`, { revision: p1.revision, command: 'assign', reason: 'On shift', assigneeId: 'desk-agent' }));
  const due = check(await api(`/work/${p1.id}/sla`)).firstResponse;
  const minutesToDue = 470;
  await db.prepare('UPDATE work_records SET created_at=? WHERE id=?').bind(minutesAgo(minutesToDue), p1.id).run();
  check(await tick());
  let rows = (await followups(p1.id)).filter(r => r.kind === 'escalation');
  assert.deepEqual(rows.map(r => [r.level, r.state]), [[1, 'fired'], [2, 'scheduled'], [3, 'scheduled']], 'DESK-005 level 1 fires before the P1 response target, level 2 is persisted with its next due time');
  assert.equal(rows[0].notify_id, 'desk-agent');
  assert.ok(rows[1].next_due_at > new Date().toISOString(), 'DESK-005 level 2 waits for its own due time');
  assert.ok(due.dueAt, 'DESK-004 target exists');
  await db.prepare('UPDATE work_records SET created_at=? WHERE id=?').bind(minutesAgo(477), p1.id).run();
  check(await tick());
  rows = (await followups(p1.id)).filter(r => r.kind === 'escalation');
  assert.deepEqual(rows.map(r => [r.level, r.state]), [[1, 'fired'], [2, 'fired'], [3, 'scheduled']], 'DESK-005 level 2 follows level 1');
  const escalationNotes = (await notes(p1.id)).filter(m => m.body.includes('escalation'));
  assert.deepEqual(escalationNotes.map(m => m.visibility), ['private', 'private']);
  assert.match(escalationNotes[0].body, /^Level 1 escalation \(Agent: Avery Agent\): first response due /);
  assert.match(escalationNotes[1].body, /^Level 2 escalation \(Group lead: Lee Lead\)/);
  assert.equal((await notes(p1.id, employee)).filter(m => m.body.includes('escalation')).length, 0, 'DESK-005 the requester never sees escalations');
  check(await tick());
  assert.equal((await notes(p1.id)).filter(m => m.body.includes('escalation')).length, 2, 'DESK-005 each level fires once');
  check(await api(`/work/${p1.id}/messages`, { body: 'Looking at the payroll export now.', visibility: 'public', sourceMessageId: 'desk005-agent-reply' }, { 'x-user': 'desk-agent', 'x-roles': '["operator"]' }), 201);
  check(await tick());
  rows = (await followups(p1.id)).filter(r => r.kind === 'escalation');
  assert.deepEqual([rows[2].state, rows[2].stop_reason], ['stopped', 'target met'], 'DESK-005 an agent response stops the remaining level');

  // A vendor pause before the target holds the same persisted escalation, then moves its deadline one hour.
  testAt = '2026-02-02T09:00:00.000Z';
  let held = await ticket('paused-deadline', 'P1', 'high');
  held = check(await api(`/work/${held.id}/commands`, { revision: held.revision, command: 'assign', reason: 'On shift', assigneeId: 'desk-agent' }));
  const firstLevel = async () => (await followups(held.id)).find(r => r.kind === 'escalation' && r.level === 1);
  const heldNotes = async headers => (await notes(held.id, headers)).filter(m => m.body.includes('escalation'));
  check(await tick());
  const scheduled = await firstLevel();
  assert.equal(scheduled.state, 'scheduled');
  assert.equal(scheduled.next_due_at, '2026-02-02T16:45:00.000Z');
  testAt = '2026-02-02T10:00:00.000Z';
  held = check(await api(`/work/${held.id}/commands`, { revision: held.revision, command: 'pause', reason: 'Waiting for the payroll vendor', waitingOn: 'vendor' }));
  assert.equal(check(await api(`/work/${held.id}/sla`)).firstResponse.state, 'paused');
  check(await tick());
  let pending = await firstLevel();
  assert.deepEqual([pending.id, pending.state, pending.next_due_at, pending.fired_at], [scheduled.id, 'scheduled', null, null], 'DESK-005 an applicable open pause clears the persisted deadline without firing or replacing the row');
  assert.equal((await heldNotes()).length, 0);
  testAt = '2026-02-02T10:59:00.000Z';
  check(await tick());
  assert.deepEqual(await firstLevel(), pending, 'DESK-005 a later tick during the open pause keeps the same held row with no deadline');
  assert.equal((await heldNotes()).length, 0, 'DESK-005 a repeated paused tick creates no escalation note');
  testAt = '2026-02-02T11:00:00.000Z';
  held = check(await api(`/work/${held.id}/commands`, { revision: held.revision, command: 'resume', reason: 'Vendor answered' }));
  assert.equal(check(await api(`/work/${held.id}/sla`)).firstResponse.dueAt, '2026-02-02T18:00:00.000Z');
  check(await tick());
  pending = await firstLevel();
  assert.deepEqual([pending.id, pending.state, pending.next_due_at], [scheduled.id, 'scheduled', '2026-02-02T17:45:00.000Z'], 'DESK-005 resuming moves the same scheduled row by the one-hour pause');
  testAt = scheduled.next_due_at;
  check(await tick());
  assert.equal((await firstLevel()).state, 'scheduled', 'DESK-005 the former deadline no longer fires');
  assert.equal((await heldNotes()).length, 0);
  testAt = '2026-02-02T17:44:59.999Z';
  check(await tick());
  assert.equal((await firstLevel()).state, 'scheduled', 'DESK-005 the recomputed deadline does not fire early');
  testAt = '2026-02-02T17:45:00.000Z';
  check(await tick());
  const fired = await firstLevel();
  assert.deepEqual([fired.id, fired.state, fired.next_due_at, fired.fired_at], [scheduled.id, 'fired', testAt, testAt], 'DESK-005 the first tick at the recomputed deadline fires the persisted row');
  const privateNotes = await heldNotes();
  assert.equal(privateNotes.length, 1);
  assert.equal(privateNotes[0].visibility, 'private');
  assert.match(privateNotes[0].body, /^Level 1 escalation \(Agent: Avery Agent\): first response due .*6:00 PM.*Everything else\./);
  assert.equal((await heldNotes(employee)).length, 0, 'DESK-005 the requester cannot read the recomputed escalation note');
  check(await tick());
  assert.deepEqual(await firstLevel(), fired, 'DESK-005 a repeated tick preserves the fired row');
  assert.deepEqual(await heldNotes(), privateNotes, 'DESK-005 a repeated tick adds no duplicate private note');
  testAt = '2026-02-02T17:47:00.000Z';
  check(await tick());
  assert.deepEqual(await firstLevel(), fired, 'DESK-005 a later tick after the recomputed deadline preserves its original firing time');
  assert.deepEqual(await heldNotes(), privateNotes, 'DESK-005 a later tick adds no duplicate private note');
  console.log(`PROBE DESK-005 6: public SLA, pause, resume, process-due and followup reads: ${scheduled.next_due_at} -> ${pending.next_due_at}; open pause deadline null; former deadline silent; fired=${fired.fired_at}; private notes=${privateNotes.length}; requester notes=${(await heldNotes(employee)).length}; repeated and later ticks unchanged`);
  testAt = undefined;

  // Awaiting the requester: reminder after 3 business days, resolution with disclosure after 5.
  const pauseFor = async (work, key) => check(await api(`/work/${work.id}/commands`, { revision: work.revision, command: 'pause', reason: `Asked for the error text ${key}`, waitingOn: 'requester' }));
  // Test time fixture: the ticket, its messages so far and its pause move back together.
  const pausedAt = async (id, at) => {
    const pause = await db.prepare('SELECT paused_at FROM work_sla_pauses WHERE work_id=? AND resumed_at IS NULL').bind(id).first();
    const shift = Date.parse(pause.paused_at) - Date.parse(at);
    for (const [table, column, key] of [['work_records', 'created_at', 'id'], ['work_messages', 'created_at', 'work_id'], ['work_sla_pauses', 'paused_at', 'work_id']])
      await db.prepare(`UPDATE ${table} SET ${column}=strftime('%Y-%m-%dT%H:%M:%fZ', julianday(${column}) - ?/86400000.0) WHERE ${key}=? AND ${column}<=?`).bind(shift, id, pause.paused_at).run();
  };
  testAt = '2026-02-02T09:00:00.000Z';
  let quiet = await ticket('quiet', 'P3', 'medium');
  quiet = await pauseFor(quiet, 'quiet');
  testAt = '2026-02-05T09:00:00.000Z';
  check(await tick());
  let reminders = (await followups(quiet.id)).filter(r => r.kind === 'requester_reminder');
  assert.deepEqual(reminders.map(r => [r.level, r.state]), [[1, 'fired'], [2, 'scheduled']], 'DESK-005 the reminder fires and the resolution stays persisted with its due time');
  const reminder = (await notes(quiet.id, employee)).find(m => m.body.startsWith('Reminder: we are waiting for your reply.'));
  assert.ok(reminder && reminder.visibility === 'public', 'DESK-005 the requester sees the reminder');
  assert.equal(check(await api(`/work/${quiet.id}`)).work.state, 'paused');
  testAt = '2026-02-07T09:00:00.000Z';
  check(await tick());
  const closed = check(await api(`/work/${quiet.id}`, undefined, employee));
  assert.equal(closed.work.state, 'closed', 'DESK-005 the ticket resolves after 5 business days without a reply');
  assert.ok(closed.messages.some(m => m.visibility === 'public' && m.body.startsWith('Closed: Resolved without a reply: no reply arrived within 5 business days')), 'DESK-005 the resolution is disclosed to the requester');
  const resolution = check(await api(`/work/${quiet.id}/desk`, undefined, employee)).resolution;
  assert.equal(resolution.code, 'No response', 'DESK-010 the automatic close records the No response code');
  assert.ok(resolution.closeNotes.startsWith('Resolved without a reply'), 'DESK-010 the automatic close records its disclosure as close notes');

  const closedReminders = (await followups(quiet.id)).filter(r => r.kind === 'requester_reminder');
  assert.deepEqual(closedReminders.map(r => [r.level, r.state]), [[1, 'fired'], [2, 'fired']], 'DESK-021 both waiting-rule actions genuinely fired before the requester reopens');
  testAt = '2026-02-07T09:01:00.000Z';
  const reopened = check(await api(`/work/${quiet.id}/commands`, { revision: closed.work.revision, command: 'reopen', reason: 'The payroll export still fails' }, employee));
  assert.equal(reopened.state, 'open', 'DESK-021 the requester can reopen the rule-closed ticket');
  const reopenedConversation = check(await api(`/work/${quiet.id}`, undefined, employee));
  assert.equal(reopenedConversation.work.state, 'open');
  assert.equal(reopenedConversation.work.closed_at, null);
  assert.equal(reopenedConversation.work.revision, closed.work.revision + 1);
  assert.ok(reopenedConversation.messages.some(m => m.author_id === 'employee' && m.visibility === 'public' && m.body === 'Reopened: The payroll export still fails'), 'DESK-021 the requester sees their reopen in the conversation');
  testAt = '2026-02-10T09:00:00.000Z';
  check(await tick());
  assert.deepEqual((await followups(quiet.id)).filter(r => r.kind === 'requester_reminder'), closedReminders, 'DESK-021 reopening never rearms the completed waiting episode');
  assert.deepEqual(check(await api(`/work/${quiet.id}`, undefined, employee)), reopenedConversation, 'DESK-021 a later tick leaves the reopened ticket and its public conversation unchanged');
  console.log('PROBE DESK-021 4: requester commands reopen after process-due rule closure -> open, closed_at null, revision advanced, public requester reopen message; later tick leaves the conversation and fired waiting rows unchanged');

  // A staff resume ends an awaiting-requester episode before either action is due, without a requester reply.
  testAt = '2026-02-02T09:00:00.000Z';
  let resumed = await ticket('resumed', 'P3', 'medium');
  resumed = await pauseFor(resumed, 'resumed');
  check(await tick());
  const waitingRows = (await followups(resumed.id)).filter(r => r.kind === 'requester_reminder');
  assert.deepEqual(waitingRows.map(r => [r.level, r.state, r.next_due_at]), [[1, 'scheduled', '2026-02-05T09:00:00.000Z'], [2, 'scheduled', '2026-02-07T09:00:00.000Z']], 'DESK-021 both future actions are persisted while the ticket awaits its requester');
  testAt = '2026-02-03T09:00:00.000Z';
  const active = check(await api(`/work/${resumed.id}/commands`, { revision: resumed.revision, command: 'resume', reason: 'The team can continue without the error text' }));
  assert.equal(active.state, 'open');
  const activeConversation = check(await api(`/work/${resumed.id}`, undefined, employee));
  assert.equal(activeConversation.work.state, 'open');
  assert.equal(activeConversation.work.paused_at, null);
  check(await tick());
  const stoppedRows = (await followups(resumed.id)).filter(r => r.kind === 'requester_reminder');
  assert.deepEqual(stoppedRows.map(r => r.id), waitingRows.map(r => r.id), 'DESK-021 the existing scheduled actions stop rather than being replaced');
  assert.deepEqual(stoppedRows.map(r => [r.state, r.stop_reason, r.next_due_at, r.fired_at, r.stopped_at]), [['stopped', 'no longer awaiting the requester', null, null, testAt], ['stopped', 'no longer awaiting the requester', null, null, testAt]], 'DESK-021 leaving awaiting-requester stops both actions with a reason and no firing');
  for (const at of [waitingRows[0].next_due_at, waitingRows[1].next_due_at, '2026-02-10T09:00:00.000Z']) {
    testAt = at;
    check(await tick());
    assert.deepEqual((await followups(resumed.id)).filter(r => r.kind === 'requester_reminder'), stoppedRows, 'DESK-021 later ticks preserve both stopped actions');
    assert.deepEqual(check(await api(`/work/${resumed.id}`, undefined, employee)), activeConversation, 'DESK-021 ticks at and after both former deadlines add no reminder or closure to the resumed ticket');
  }
  console.log('PROBE DESK-021 5: owner commands resume before both waiting deadlines -> both existing rows stopped, reason recorded, due times cleared, never fired; ticks at reminder, closure and later times preserve open state and the requester conversation');
  testAt = undefined;

  let answered = await ticket('answered', 'P3', 'medium');
  answered = await pauseFor(answered, 'answered');
  await pausedAt(answered.id, daysAgo(2));
  check(await tick());
  assert.deepEqual((await followups(answered.id)).filter(r => r.kind === 'requester_reminder').map(r => r.state), ['scheduled', 'scheduled']);
  check(await api(`/work/${answered.id}/messages`, { body: 'The error says export locked.', visibility: 'public', sourceMessageId: 'desk005-requester-reply' }, employee), 201);
  check(await tick());
  await pausedAt(answered.id, daysAgo(6));
  check(await tick());
  reminders = (await followups(answered.id)).filter(r => r.kind === 'requester_reminder');
  assert.deepEqual(reminders.map(r => [r.state, r.stop_reason]), [['stopped', 'requester replied'], ['stopped', 'requester replied']], 'DESK-005 a reply before the due time stops both');
  assert.equal(check(await api(`/work/${answered.id}`)).work.state, 'paused');
  assert.equal((await notes(answered.id, employee)).filter(m => m.body.startsWith('Reminder:')).length, 0);

  // Business days follow the ticket's SLA calendar: Friday 15 January 2027, 4:30 pm in New York; Monday 18 January is a federal holiday.
  let business = await ticket('business', 'P2', 'medium');
  business = await pauseFor(business, 'business');
  await pausedAt(business.id, '2027-01-15T21:30:00.000Z');
  check(await tick());
  reminders = (await followups(business.id)).filter(r => r.kind === 'requester_reminder');
  assert.deepEqual(reminders.map(r => r.next_due_at), ['2027-01-21T21:30:00.000Z', '2027-01-25T21:30:00.000Z'], 'DESK-005 three and five business days skip the weekend and the holiday on the New York calendar');

  // A due automatic close waits for the same required fields as a staff close, then retries the same waiting episode.
  testAt = '2026-02-02T09:00:00.000Z';
  const requiredField = check(await api('/desk-fields', { name: 'Root cause', type: 'text', kinds: ['incident'], requiredOn: ['closed'] }), 201);
  let guarded = await ticket('required-close-field', 'P3', 'medium');
  guarded = await pauseFor(guarded, 'required-close-field');
  const guardedConversation = async () => check(await api(`/work/${guarded.id}`, undefined, employee));
  const guardedDesk = async () => check(await api(`/work/${guarded.id}/desk`, undefined, employee));
  const closeFollowup = async () => (await followups(guarded.id)).find(r => r.kind === 'requester_reminder' && r.level === 2);
  testAt = '2026-02-05T09:00:00.000Z';
  check(await tick());
  const beforeClose = await guardedConversation();
  assert.deepEqual([beforeClose.work.state, beforeClose.work.closed_at], ['paused', null]);
  assert.equal(beforeClose.messages.filter(m => m.body.startsWith('Reminder:')).length, 1, 'DESK-023 the requester was genuinely reminded before the close becomes due');
  assert.equal((await guardedDesk()).fields.find(f => f.id === requiredField.id).value, null);
  const waitingClose = await closeFollowup();
  assert.deepEqual([waitingClose.state, waitingClose.next_due_at, waitingClose.fired_at], ['scheduled', '2026-02-07T09:00:00.000Z', null]);
  for (const at of [waitingClose.next_due_at, '2026-02-07T09:01:00.000Z']) {
    testAt = at;
    check(await tick());
    assert.deepEqual(await guardedConversation(), beforeClose, 'DESK-023 a due close with an empty required field preserves the paused ticket, revision and public conversation');
    assert.equal((await guardedConversation()).messages.filter(m => m.body.startsWith('Closed:')).length, 0, 'DESK-023 no public closing line is posted while the required field is empty');
    assert.equal((await guardedDesk()).resolution, null, 'DESK-023 no resolution is recorded while the required field is empty');
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM work_resolutions WHERE workspace_id=? AND work_id=?').bind('desk005', guarded.id).first()).n, 0, 'DESK-023 the guarded close leaves no hidden persisted resolution');
    assert.deepEqual(await closeFollowup(), waitingClose, 'DESK-023 repeated due passes leave the same close scheduled and never fired');
  }
  testAt = '2026-02-07T09:02:00.000Z';
  check(await api(`/work/${guarded.id}/fields`, { fieldId: requiredField.id, value: 'Pending diagnostic export' }));
  const cleared = check(await api(`/work/${guarded.id}/fields`, { fieldId: requiredField.id, value: '   ' }));
  assert.equal(cleared.fields.find(f => f.id === requiredField.id).value, null, 'DESK-023 clearing a previously filled required field leaves it empty');
  const afterClear = await guardedConversation();
  testAt = '2026-02-07T09:02:30.000Z';
  check(await tick());
  assert.deepEqual(await guardedConversation(), afterClear, 'DESK-023 a due pass cannot use the old field value after it was cleared');
  assert.deepEqual(afterClear.messages, beforeClose.messages, 'DESK-023 filling and clearing a field does not post a public closing line');
  assert.equal((await guardedDesk()).resolution, null);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM work_resolutions WHERE workspace_id=? AND work_id=?').bind('desk005', guarded.id).first()).n, 0);
  assert.deepEqual(await closeFollowup(), waitingClose, 'DESK-023 the automatic close remains scheduled after a cleared-field due pass');
  testAt = '2026-02-07T09:03:00.000Z';
  const filled = check(await api(`/work/${guarded.id}/fields`, { fieldId: requiredField.id, value: 'Requester did not supply the diagnostic export' }));
  assert.equal(filled.fields.find(f => f.id === requiredField.id).value, 'Requester did not supply the diagnostic export');
  assert.equal(filled.resolution, null);
  assert.equal((await guardedConversation()).work.state, 'paused', 'DESK-023 filling the required field alone does not close the ticket');
  testAt = '2026-02-07T09:04:00.000Z';
  check(await tick());
  const guardedClosed = await guardedConversation(), guardedResolution = (await guardedDesk()).resolution, firedClose = await closeFollowup();
  assert.deepEqual([guardedClosed.work.state, guardedClosed.work.closed_at, guardedClosed.work.revision], ['closed', testAt, guarded.revision + 1], 'DESK-023 a later due pass closes the ticket exactly once after the field is filled');
  assert.equal(guardedResolution.code, 'No response');
  assert.equal(guardedResolution.resolvedAt, testAt);
  assert.match(guardedResolution.closeNotes, /^Resolved without a reply: no reply arrived within 5 business days/);
  const closingLines = guardedClosed.messages.filter(m => m.body.startsWith('Closed:'));
  assert.equal(closingLines.length, 1);
  assert.deepEqual([closingLines[0].visibility, closingLines[0].body], ['public', `Closed: ${guardedResolution.closeNotes}`]);
  assert.deepEqual([firedClose.id, firedClose.episode, firedClose.state, firedClose.fired_at], [waitingClose.id, waitingClose.episode, 'fired', testAt], 'DESK-023 the original waiting episode fires its close after the guard clears');
  for (const at of [testAt, '2026-02-10T09:00:00.000Z']) {
    testAt = at;
    check(await tick());
    assert.deepEqual(await guardedConversation(), guardedClosed, 'DESK-023 repeated and later passes preserve the single close and public line');
    assert.deepEqual((await guardedDesk()).resolution, guardedResolution, 'DESK-023 later passes preserve the original resolution');
    assert.deepEqual(await closeFollowup(), firedClose, 'DESK-023 later passes do not fire the close again');
  }
  console.log('PROBE DESK-023 6: desk-fields, pause, fields and process-due routes -> empty or cleared required field preserves paused ticket, null resolution, no public close and unfired scheduled row on repeated due passes; filling the field lets a later pass close once with No response and one public closing line; repeated and later passes unchanged');

  // A group handoff and an assignment during the same requester wait must not restart the service clock.
  testAt = '2026-02-11T06:00:00.000Z';
  const morning = check(await api('/work-groups', { name: 'Birch Desk' }), 201);
  const afternoon = check(await api('/work-groups', { name: 'Lake Desk' }), 201);
  const lead = { 'x-user': 'desk-lead', 'x-roles': '["operator"]' };
  for (const [group, userId, isLead] of [[morning, 'owner', true], [afternoon, 'desk-lead', true], [afternoon, 'desk-agent', false]])
    check(await api(`/work-groups/${group.id}/members`, { userId, lead: isLead }));
  const loan = check(await api('/work', { title: 'Loan projector', body: 'Our class needs a loan projector.', deduplicationKey: 'desk005-projector' }, employee), 201);
  const path = `/work/${loan.id}`;
  const current = async () => check(await api(path)).work;
  const change = async (route, body) => check(await api(path + route, { revision: (await current()).revision, ...body }));
  await change('/group', { groupId: morning.id, assigneeId: 'owner' });
  check(await api(path + '/classification/override', { type: 'service_request', category: 'hardware', subcategory: 'other', impact: 'medium', urgency: 'medium', priority: 'P3', reason: 'Equipment for a class', revision: 0, workRevision: (await current()).revision }));
  const clock = async () => check(await api(path + '/sla')).firstResponse;
  const levels = async () => (await followups(loan.id)).filter(row => row.kind === 'escalation');
  const queueRow = async (route, headers) => check(await api(route, undefined, headers)).items.find(row => row.id === loan.id);
  const seeNext = async (level, dueAt) => {
    const step = (await levels()).find(row => row.level === level);
    assert.ok(step, `scheduled level ${level} on the ticket`);
    assert.deepEqual([step.state, step.next_due_at], ['scheduled', dueAt]);
    for (const row of [await queueRow('/work'), await queueRow(`/work-groups/${afternoon.id}/queue`, lead)]) {
      assert.ok(row?.nextEscalation, 'loan and its escalation are on the queue');
      assert.deepEqual([row.group_name, row.assignee_id, row.nextEscalation.target, row.nextEscalation.level, row.nextEscalation.dueAt, row.nextEscalation.waitingOn],
        ['Lake Desk', 'desk-agent', step.episode, level, dueAt, dueAt ? null : 'requester'], 'DESK-005 the owner and group lead see the same next escalation as the ticket');
    }
  };
  const [initial] = await levels();
  assert.equal(initial.next_due_at, '2026-02-11T13:45:00.000Z');
  const start = '2026-02-11T11:30:00.500Z';
  testAt = start;
  await change('/commands', { command: 'pause', waitingOn: 'requester', reason: 'Which room?' });
  check(await tick());
  testAt = '2026-02-11T11:45:00.000Z';
  await change('/group', { groupId: afternoon.id, assigneeId: 'desk-lead' });
  testAt = '2026-02-11T12:00:00.000Z';
  const assigned = await change('/commands', { command: 'assign', assigneeId: 'desk-agent', reason: 'Afternoon cover' });
  assert.deepEqual([assigned.state, assigned.paused_at, assigned.paused_ms, (await clock()).state], ['paused', start, 0, 'paused']);
  const placements = check(await api(path + '/assignments')).items;
  assert.deepEqual(placements.map(entry => [entry.action, entry.to.groupId, entry.to.assigneeId]), [
    ['work.group_set', morning.id, 'owner'], ['work.group_set', afternoon.id, 'desk-lead'], ['work.assigned', null, 'desk-agent'],
  ]);
  assert.equal(await queueRow(`/work-groups/${morning.id}/queue`), undefined);
  assert.equal((await levels())[0].notify_id, 'desk-agent');
  await seeNext(1, null);
  check(await tick());
  assert.deepEqual((await followups(loan.id)).filter(row => row.kind === 'requester_reminder').map(row => row.state), ['scheduled', 'scheduled']);
  testAt = '2026-02-11T13:00:31.000Z';
  const elapsed = Date.parse(testAt) - Date.parse(start);
  const resumedLoan = await change('/commands', { command: 'resume', reason: 'Room confirmed' });
  assert.equal(resumedLoan.paused_ms, elapsed);
  const target = Date.parse(loan.created_at) + 480 * 60000 + elapsed;
  const revised = new Date(target - 15 * 60000).toISOString();
  assert.equal((await clock()).dueAt, new Date(target).toISOString());
  await seeNext(1, revised);
  for (const time of [initial.next_due_at, new Date(target - 15 * 60000 - 1).toISOString()]) {
    testAt = time;
    check(await tick());
    await seeNext(1, revised);
  }
  testAt = revised;
  check(await tick());
  check(await tick());
  const [first] = await levels();
  assert.deepEqual([first.id, first.state, first.fired_at], [initial.id, 'fired', revised]);
  assert.equal((await notes(loan.id)).filter(m => m.body.startsWith('Level 1 escalation')).length, 1);
  const supervisorDue = new Date(target - 5 * 60000).toISOString();
  await seeNext(2, supervisorDue);
  testAt = supervisorDue;
  check(await tick());
  check(await tick());
  const [, supervisor] = await levels();
  assert.deepEqual([supervisor.notify_id, supervisor.state, supervisor.fired_at], ['desk-lead', 'fired', supervisorDue]);
  assert.equal((await notes(loan.id)).filter(m => m.body.startsWith('Level 2 escalation')).length, 1);
  testAt = undefined;
  console.log('PASS DESK-005 public routes: P1 level-1 then level-2 escalation before the response target, private to agents, level 3 stopped by the response; awaiting-requester reminder then disclosed resolution; a reply before the due time stops both; business days on the SLA calendar');
}
