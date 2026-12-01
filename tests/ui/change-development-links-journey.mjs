import assert from 'node:assert/strict';
import { action } from './connected-helpers.mjs';

export async function changeDevelopmentLinksJourney({ page, api, base }) {
  const service = await api('/services', {
    name: 'Engineering change links', description: 'Orders service', businessImpact: 'Order processing',
    source: 'Service register', observedAt: new Date().toISOString(),
  });
  const change = await api('/changes', {
    title: 'Manually planned Orders rollout', risk: 'Bounded rollout', impact: 'A short Orders interruption',
    services: [service.id], cohorts: ['Orders'], canaryCohorts: ['Orders'],
    window: { start: '2031-07-10T01:00:00Z', end: '2031-07-10T02:00:00Z' },
    implementation: { release: 'reviewed' }, compensation: { release: 'prior' },
  });
  await page.goto(`${base}/app#/changes/${change.id}`);
  const region = page.getByRole('region', { name: 'Development context', exact: true });
  const suffix = `/changes/${change.id}/development-links`;
  const edit = (values, status) => action(page, 'Edit development links', values, suffix, 'Save development links', status);
  const links = {
    pullRequest: 'https://github.com/linen-fixture/orders/pull/42',
    deployment: 'https://github.com/linen-fixture/orders/deployments/405',
    run: 'https://github.com/linen-fixture/orders/actions/runs/615',
    jiraIssue: 'https://engineering.atlassian.net/browse/ORD-42',
    vectorIssue: 'https://vector.example.test/issues/ORD-42',
  };
  const labels = {
    pullRequest: 'GitHub pull request', deployment: 'GitHub deployment', run: 'GitHub Actions run',
    jiraIssue: 'Jira issue', vectorIssue: 'Vector issue',
  };
  const assertLinks = async expected => {
    for (const [field, url] of Object.entries(expected)) {
      const link = region.getByRole('link', { name: labels[field], exact: true });
      await link.waitFor();
      assert.equal(await link.getAttribute('href'), url);
    }
  };

  await edit(links, 200);
  await assertLinks(links);
  await page.reload();
  await assertLinks(links);

  const saved = await api(`/changes/${change.id}`);
  const refused = await edit({ pullRequest: 'https://github.com.example.test/linen-fixture/orders/pull/43' }, 400);
  assert.equal(refused.error.code, 'development_url');
  await region.getByText('Enter a valid HTTPS URL for GitHub pull request.', { exact: true }).waitFor();
  const unsafe = await edit({ pullRequest: links.pullRequest, vectorIssue: 'javascript:void(0)' }, 400);
  assert.equal(unsafe.error.code, 'development_url');
  await region.getByText('Enter a valid HTTPS URL for Vector issue.', { exact: true }).waitFor();
  assert.deepEqual(await api(`/changes/${change.id}`), saved);
  await assertLinks(links);

  await edit({ jiraIssue: '', vectorIssue: links.vectorIssue }, 200);
  await page.reload();
  const { jiraIssue, ...retained } = links;
  await assertLinks(retained);
  assert.equal(await region.getByRole('link', { name: labels.jiraIssue, exact: true }).count(), 0);
}
