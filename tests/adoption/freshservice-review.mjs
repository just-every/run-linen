import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { startBaseAuthServer } from '../platform/base-auth-server.mjs';

const base = '/api/v1/adoption/freshservice-imports';
let server, post;
before(async () => {
  server = await startBaseAuthServer();
  const boot = await server.request('/auth/bootstrap', {method:'POST', body:{token:server.secret, displayName:'Existing Owner', returnTo:'/setup'}});
  assert.equal(boot.status, 303);
  const cookie = boot.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const {csrfToken} = await (await server.request('/api/v1/session', {cookie})).json();
  post = (path, body) => server.request(base + path, {method:'POST', cookie, headers:{'X-Linen-CSRF':csrfToken}, body});
});
after(async () => server?.close());

function file(format, data) {
  return {name:format+'.json', format, base64:Buffer.from(JSON.stringify(data)).toString('base64')};
}
function roster(id, email, firstName = 'Existing', lastName = 'Owner') {
  const person = {id, primary_email:email, first_name:firstName, last_name:lastName, active:true};
  return {account:'review', files:[file('requesters-json', {requesters:[person]})]};
}
async function ok(path, body) {
  const response = await post(path, body);
  assert.equal(response.status, 200);
  return response.json();
}
async function provision(body) {
  const review = await ok('/people/dry-run', body);
  return ok('/people', {...body, reviewedFingerprint:review.fingerprint, provisionMembers:true, acceptOmissions:true});
}

test('roster review depends only on the destination directory', async () => {
  const body = roster(500, 'contact@example.test');
  const review = await ok('/people/dry-run', body);
  const db = server.db;
  await db.batch([
    db.prepare("INSERT INTO workspaces VALUES('peer','Peer',CURRENT_TIMESTAMP)"),
    db.prepare("INSERT INTO users VALUES('peer-contact','contact@example.test','Peer Contact','!email-link',CURRENT_TIMESTAMP)"),
    db.prepare("INSERT INTO memberships VALUES('peer','peer-contact','[\"employee\"]',1)"),
  ]);
  assert.deepEqual(await ok('/people/dry-run', body), review);
  const apply = await post('/people', {...body, reviewedFingerprint:review.fingerprint, provisionMembers:true, acceptOmissions:true});
  assert.equal(apply.status, 409);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM memberships WHERE user_id='peer-contact'").first('n'), 1);
});

for (const [name, email, sourceId] of [
  ['reused native member','owner@example.test',600],
  ['new member','imported@example.test',700],
]) {
  test(name+' keeps its reviewed source identity across roster batches', async () => {
    const original = roster(sourceId, email);
    const first = await provision(original);
    assert.ok(first.receipt.ticketIdentities['user:'+sourceId]);
    const replay = await provision(original);
    assert.equal(replay.created, 0);
    assert.deepEqual(replay.receipt, first.receipt);
    for (const changed of [roster(sourceId + 1, email), roster(sourceId, 'different-'+sourceId+'@example.test')]) {
      const result = await provision(changed);
      assert.equal(result.created, 0);
      assert.deepEqual(result.receipt.entities.requester, {input:1, carried:0, notCarried:1});
      assert.deepEqual(result.receipt.ticketIdentities, {});
      assert.equal(result.receipt.losses.length, 1);
    }
  });
}

test('an unbound reused email needs matching identity details before it can receive ticket history', async () => {
  const body = {...roster(802,'owner@example.test','Former','Holder'), account:'reassigned-email'};
  const result = await provision(body);
  assert.equal(result.created, 0);
  assert.deepEqual(result.receipt.entities.requester, {input:1, carried:0, notCarried:1});
  assert.deepEqual(result.receipt.ticketIdentities, {});
});

test('malformed or duplicate-key roster JSON is a client error', async () => {
  for (const json of ['{', '{"requesters":[],"requesters":[]}']) {
    const body = {account:'review',files:[{name:'people.json',format:'requesters-json',base64:Buffer.from(json).toString('base64')}]};
    assert.equal((await post('/people/dry-run',body)).status, 422);
  }
});

test('roster profiles obey the import-kit credential refusal', async () => {
  const body = roster(900, 'credential-check@example.test', 'https://example.test/?access_token=fixture', '');
  assert.equal((await post('/people/dry-run', body)).status, 422);
});

test('people import checks the caller role before reviewing input', async () => {
  const employee = await provision(roster(850,'employee@example.test'));
  const uid = employee.receipt.ticketIdentities['user:850'];
  const login = await server.request('/auth/dev/enter?as='+uid, {headers:{'x-rer-dev-key':server.key}});
  assert.equal(login.status,303);
  const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const {csrfToken} = await (await server.request('/api/v1/session', {cookie})).json();
  for (const path of ['/people','/people/dry-run','/dry-run']) {
    const response = await server.request(base+path,{method:'POST',body:{},cookie,headers:{'X-Linen-CSRF':csrfToken}});
    assert.equal(response.status,403);
  }
});

const at = '2026-04-01T12:00:00Z';
const ticket = {id:42, requester_id:100, subject:'Onboarding', description_text:'Prepare the desk.', type:'Service Request', status:2, created_at:at, updated_at:at};
const ticketBody = (row, ...files) => ({input:{account:'review',files:[file('ticket-json',{ticket:row}), ...files]}});

test('a ticket raised for another person never assigns the requester as beneficiary', async () => {
  const review = await ok('/dry-run', ticketBody({...ticket, requested_for_id:101}));
  assert.deepEqual(review.receipt.entities.ticket, {input:1,carried:0,notCarried:1});
  assert.deepEqual(review.records[0].targets, []);
  assert.equal(review.receipt.losses[0].sourceId, '42');
});

test('a missing detail status cannot become a fabricated historical status', async () => {
  const {status, ...missing} = ticket;
  assert.equal((await post('/dry-run', ticketBody(missing))).status, 422);
});

test('carried conversations report unmapped author, edit time and recipient fields', async () => {
  const comment = {id:81, ticket_id:42, user_id:301, body_text:'Updated reply', private:false,
    created_at:at, updated_at:'2026-04-02T12:00:00Z', to_emails:['team@example.test']};
  const page = {...file('conversations-json',{conversations:[comment]}), ticketId:'42'};
  const review = await ok('/dry-run', ticketBody(ticket,page));
  assert.equal(review.receipt.entities.conversation.carried, 1);
  const omitted = review.receipt.omissions?.find(row => row.entity==='conversation' && row.sourceId==='81');
  assert.ok(omitted);
  for (const field of ['user_id','to_emails','updated_at']) assert.ok(omitted.fields.includes(field));
});
