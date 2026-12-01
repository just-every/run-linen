import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { isLoopbackHost } from '../../src/modules/operator-auth/loopback.mjs';

// With LINEN_TEST_PURSE_ORIGIN set, proxy the same test to a disposable local
// Purse. Otherwise exercise Linen over HTTP with a fixture for the Purse door.
export async function startPurseEndpoint({ actual = false, loseFirst = false } = {}) {
  const env = process.env;
  const upstream = actual && env.LINEN_TEST_PURSE_ORIGIN;
  if (upstream) {
    const url = new URL(upstream);
    assert.equal(url.origin, upstream);
    assert.ok(isLoopbackHost(url.hostname), 'Use a disposable loopback Purse instance');
  }
  const location = upstream ? env.LINEN_TEST_PURSE_LOCATION : 'Denver Purse stock room';
  const config = upstream ? {
    token: env.LINEN_TEST_PURSE_TOKEN,
    supplier: env.LINEN_TEST_PURSE_SUPPLIER,
    costCentre: env.LINEN_TEST_PURSE_COST_CENTRE,
    category: env.LINEN_TEST_PURSE_CATEGORY,
    project: env.LINEN_TEST_PURSE_PROJECT,
    terms: env.LINEN_TEST_PURSE_TERMS,
  } : { token: randomUUID(), supplier: 'supplier-1', costCentre: 'IT', category: 'Hardware', project: 'Operations', terms: 'Net 30' };
  assert.ok(location && Object.values(config).every(Boolean), 'Provide the local Purse token and its purchasing codes');
  const path = '/api/purse/integration/requests';
  const drafts = new Map(), attempts = [], errors = [];
  let drop = loseFirst, reject = false;
  let pause;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, path);
      assert.ok(req.headers.authorization === 'Bearer ' + config.token, 'Expected the configured bearer');
      const key = req.headers['idempotency-key'];
      assert.match(key, /^linen-stock-[a-f0-9-]+$/);
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) body += chunk;
      const input = JSON.parse(body);
      if (reject) {
        reject = false;
        res.writeHead(422).end();
        return;
      }
      let result;
      if (upstream) {
        const response = await fetch(upstream + path, {
          method: 'POST', redirect: 'manual',
          headers: { authorization: req.headers.authorization, 'content-type': 'application/json', 'idempotency-key': key },
          body,
        });
        assert.equal(response.status, 200, 'Local Purse accepts the complete draft');
        result = await response.json();
      } else {
        const prior = drafts.get(key);
        if (prior) assert.equal(body, prior.body, 'A Purse replay must use identical bytes');
        const draft = prior?.draft ?? {
          ...input, id: randomUUID(), status: 'draft',
          totalMinor: input.lines.reduce((total, line) => total + Number(line.quantity) * line.unitMinor, 0),
        };
        result = { request: draft, duplicate: Boolean(prior) };
      }
      if (!result.duplicate) {
        assert.ok(!drafts.has(key), 'One creation per request identity');
        drafts.set(key, { draft: result.request, body });
      }
      attempts.push({ key, body, ...result });
      if (pause) {
        const current = pause;
        pause = undefined;
        current.arrived();
        await current.resume;
      }
      if (drop) {
        drop = false;
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
    } catch (error) {
      errors.push(error);
      res.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    config: { ...config, origin: `http://127.0.0.1:${server.address().port}` },
    location, attempts, drafts, errors, actual: Boolean(upstream),
    dropNextResponse() { drop = true; },
    rejectNextRequest() { reject = true; },
    pauseNextResponse() {
      let resume, arrived;
      const received = new Promise(resolve => { arrived = resolve; });
      pause = { arrived, resume: new Promise(resolve => { resume = resolve; }) };
      return { received, resume };
    },
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}
