export async function softwareSeatWaitlistJourney(page, api, base, beneficiaryId) {
  const item = await api('/catalog', {
    name: 'Browser editor license', kind: 'software', target: 'browser-editor', ownerId: beneficiaryId, capacity: 1,
  });
  const submit = async title => {
    const work = await api('/work', { title, body: 'Edit the project files', deduplicationKey: crypto.randomUUID() });
    await api(`/work/${work.id}/fulfilment`, { catalogId: item.id, beneficiaryId, purpose: 'Project editing' });
    return work;
  };
  const holder = await submit('Browser editor seat holder');
  const title = 'Browser editor waiting request';
  const waiting = await submit(title);
  await page.goto(base + '/app#/work');
  const row = page.getByRole('row').filter({ hasText: title });
  await row.getByText('waiting for a license', { exact: true }).waitFor();
  await page.goto(base + '/app#/work/' + waiting.id);
  const progress = page.getByRole('region', { name: 'Request progress' });
  const wait = progress.getByText('Waiting for a license', { exact: true });
  await wait.waitFor();
  await api(`/work/${holder.id}/commands`, { revision: holder.revision, command: 'cancel', reason: 'No longer needed' });
  await api('/work/process-due', {});
  await page.reload();
  await progress.getByText('Requested access', { exact: true }).waitFor();
  await wait.waitFor({ state: 'hidden' });
}
