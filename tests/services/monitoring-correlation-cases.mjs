import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

export async function monitoringCorrelationChecks({ request, ok, db }) {
  const at = Date.now() - 4000, failureMode = 'New sign-ins fail';
  const serviceInput = { name: 'Grouped SSO alerts', description: 'New sign-ins', businessImpact: 'Employees cannot sign in', source: 'owner', observedAt: new Date(at).toISOString() };
  const service = await ok('POST', '/services', serviceInput);
  const monitorInput = { serviceId: service.id, connectionId: 'monitor-connection', freshnessMs: 60000, priority: 'P1', cohorts: ['employee'] };
  const uptime = await ok('POST', '/monitors', { ...monitorInput, name: 'HTTPS check', source: 'uptime', externalMonitorId: 'uptime-sso', failureMode });
  const pagerduty = await ok('POST', '/monitors', { ...monitorInput, name: 'Synthetic sign-in', source: 'pagerduty', externalMonitorId: 'pagerduty-sso', cohorts: ['remote'] });
  const unrelated = await ok('POST', '/monitors', { ...monitorInput, name: 'Password reset check' });
  const operator = { 'x-user': 'operator', 'x-roles': '["operator"]' };
  const secondCompany = { 'x-workspace': 'w2' };
  const binding = { revision: pagerduty.revision, failureMode };
  assert.equal((await request('PATCH', `/monitors/${pagerduty.id}`, binding, operator)).status, 403);
  assert.equal((await request('PATCH', `/monitors/${pagerduty.id}`, binding, secondCompany)).status, 404);
  assert.equal((await request('POST', '/monitors', { ...monitorInput, name: 'Operator grouping', failureMode }, operator)).status, 403);
  const configured = await ok('PATCH', `/monitors/${pagerduty.id}`, binding);
  assert.equal(configured.data.failureMode, failureMode);
  assert.equal((await request('PATCH', `/monitors/${pagerduty.id}`, binding)).status, 409);
  await ok('POST', '/oncall-rotations', { serviceId: service.id, startsAt: new Date(at - 60000).toISOString(), endsAt: new Date(at + 3600000).toISOString(), recipientIds: ['owner'] });

  async function send(monitor, id, offset, healthy = false) {
    const atMs = at + offset, timestamp = String(Math.floor(Date.now() / 1000));
    const { source, externalMonitorId, serviceId } = monitor.data;
    const body = source === 'uptime' ? { schemaVersion: 2, monitorId: externalMonitorId, id, kind: healthy ? 'recovery' : 'trigger', observedAt: atMs }
      : source === 'pagerduty' ? { event: { id, event_type: healthy ? 'incident.resolved' : 'incident.triggered', occurred_at: new Date(atMs).toISOString(), data: { id: 'pagerduty-alert', service: { id: externalMonitorId } } } }
        : { id, serviceId, status: healthy ? 'healthy' : 'failed', observedAt: new Date(atMs).toISOString(), failureMode };
    const sign = (text, encoding) => createHmac('sha256', 'fixture-signing-secret').update(text).digest(encoding);
    const raw = JSON.stringify(body);
    const headers = source === 'uptime' ? { 'x-lamp-timestamp': timestamp, 'x-lamp-signature': sign(timestamp + '.' + raw, 'base64url') }
      : source === 'pagerduty' ? { 'x-pagerduty-signature': 'v1=' + sign(raw, 'hex') }
        : { 'x-linen-timestamp': timestamp, 'x-linen-signature': sign(timestamp + '.' + raw, 'hex') };
    return ok('POST', '/webhooks/monitoring/' + monitor.id, body, headers);
  }
  const incidents = async () => (await ok('GET', '/incidents')).items.filter(i => i.data.serviceId === service.id);
  const notifications = async id => (await ok('GET', '/service-notifications')).items.filter(n => n.record_id === id).map(n => n.kind);
  const tick = () => ok('POST', '/services/process-due', {});
  await send(uptime, 'first-trigger', 1);
  await send(pagerduty, 'first-trigger', 2);
  assert.equal((await send(pagerduty, 'first-trigger', 2)).duplicate, true);
  await send(unrelated, 'reset-trigger', 3);
  await Promise.all([tick(), tick()]);
  assert.deepEqual((await tick()).failures, []);
  const opened = await incidents();
  assert.equal(opened.length, 2, 'Related alerts share one incident, and payload labels cannot group unrelated alerts');
  const shared = opened.find(i => i.data.monitorFailureMode === failureMode);
  assert.deepEqual(shared.data.monitorEvents.map(e => [e.monitorId, e.id]), [[uptime.id, 'first-trigger'], [pagerduty.id, 'first-trigger']]);
  assert.deepEqual(shared.data.cohorts, ['employee', 'remote']);
  assert.equal(opened.find(i => i.id !== shared.id).data.monitorId, unrelated.id);
  assert.deepEqual(await notifications(shared.id), ['oncall-page'], 'The shared incident queues one page for the rotation recipient');
  const linked = await ok('POST', `/incidents/${shared.id}/link`, { revision: shared.revision, employeeIncidentId: 'work-1' });
  const currentUptime = await ok('GET', `/monitors/${uptime.id}`);
  await ok('PATCH', `/monitors/${uptime.id}`, { revision: currentUptime.revision, failureMode: 'Different failure' });
  await send(uptime, 'first-recovery', 4, true);
  await tick();
  const partial = await ok('GET', `/incidents/${linked.id}`);
  assert.deepEqual(partial.data.monitorEvents.map(e => [e.monitorId, e.status]), [[uptime.id, 'failed'], [pagerduty.id, 'failed'], [uptime.id, 'healthy']]);
  assert.equal(partial.data.monitorRecovery, undefined, 'The other source is still failing');
  assert.equal(partial.data.status, 'investigating');
  assert.deepEqual(partial.data.recoveries, []);
  assert.equal(partial.data.links[0].recovery, 'unverified');
  assert.equal((await db.prepare("SELECT state FROM work_records WHERE id='work-1'").first()).state, 'open');

  await send(pagerduty, 'second-recovery', 5, true);
  await tick();
  const recovered = await ok('GET', `/incidents/${shared.id}`);
  assert.equal(recovered.data.monitorRecovery.id, 'second-recovery');
  assert.equal(recovered.data.status, 'investigating');
  const regroup = await ok('GET', `/monitors/${uptime.id}`);
  await ok('PATCH', `/monitors/${uptime.id}`, { revision: regroup.revision, failureMode });
  await send(uptime, 'next-trigger', 6);
  await send(pagerduty, 'next-trigger', 7);
  await send(uptime, 'next-recovery', 8, true);
  await tick();
  const next = (await incidents()).filter(i => i.data.monitorFailureMode === failureMode && i.id !== shared.id);
  assert.equal(next.length, 1, 'The next overlap creates one new incident even when a recovery arrives before the tick');
  assert.deepEqual(next[0].data.monitorEvents.map(e => e.status), ['failed', 'failed', 'healthy']);
  assert.deepEqual(await notifications(shared.id), ['oncall-page']);
  assert.deepEqual(await notifications(next[0].id), ['oncall-page']);
  assert.equal((await request('GET', `/incidents/${shared.id}`, undefined, secondCompany)).status, 404);
  console.log('PASS INC-002: owner grouping, signed cross-source timeline, separate unrelated alert, one rotation page per outage and independent employee recovery');
}
