import assert from 'node:assert/strict'

export async function scimJourney({ page, base }) {
  await page.goto(base + '/app#/members')
  const disclosure = page.getByText('SCIM provisioning', { exact: true })
  await disclosure.click()
  const allowAgents = page.getByRole('checkbox', { name: 'Allow agent provisioning' })
  assert.equal(await allowAgents.isChecked(), false)
  await allowAgents.check()
  await page.getByRole('button', { name: 'Create SCIM credential' }).click()
  await page.getByLabel('SCIM bearer credential').waitFor()
  const response = await page.evaluate(async () => {
    const url = document.querySelector('input[readonly][value*="/api/scim/v2/"]').value
    const secret = [...document.querySelectorAll('label')].find(label => label.textContent === 'SCIM bearer credential').control.value
    const result = await fetch(url + '/Users', { headers: { Authorization: 'Bearer ' + secret } })
    return { status: result.status, body: await result.json() }
  })
  assert.equal(response.status, 200)
  assert.deepEqual(response.body.Resources, [])
  const revoke = page.getByRole('button', { name: 'Revoke SCIM credential' })
  await revoke.waitFor()
  await disclosure.click()
  await disclosure.click()
  assert.equal(await page.getByLabel('SCIM bearer credential').count(), 0)
  await revoke.click()
  await page.getByRole('button', { name: 'Create SCIM credential' }).waitFor()
}
