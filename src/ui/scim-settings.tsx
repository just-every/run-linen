import { useState, type FormEvent } from 'react'
import { ErrorNotice, Loading } from './primitives'
import { useMutation, useRemote } from './state'

export function ScimSettings() {
  const settings = useRemote<{ path: string; grant: { allowAgents: boolean } | null }>('/scim-credential')
  const mutation = useMutation()
  const [secret, setSecret] = useState('')
  const grant = settings.data?.grant

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const allowAgents = new FormData(event.currentTarget).has('allowAgents')
    const issued = await mutation.mutate<{ secret: string }>('/scim-credential', { allowAgents })
    if (issued) {
      setSecret(issued.secret)
      settings.refresh()
    }
  }

  async function revoke() {
    if (await mutation.mutate('/scim-credential', undefined, 'DELETE')) {
      setSecret('')
      settings.refresh()
    }
  }

  return <details className="action-disclosure" onToggle={event => {
    if (!event.currentTarget.open) setSecret('')
  }}>
    <summary>SCIM provisioning</summary>
    <ErrorNotice error={settings.error} retry={settings.refresh} />
    <ErrorNotice error={mutation.error} />
    {settings.loading && <Loading />}
    {settings.data && <>
      <p>Use this URL and a bearer credential in your identity provider. Requesters can ask for help. Agents can work the service desk.</p>
      <label>SCIM base URL<input readOnly value={new URL(settings.data.path, window.location.origin).href} /></label>
      <form onSubmit={issue} key={String(grant?.allowAgents)}>
        <label className="checkbox-field">
          <input type="checkbox" name="allowAgents" defaultChecked={grant?.allowAgents} />
          <span>Allow agent provisioning</span>
        </label>
        {grant && <p>Replacing the credential immediately disables the current one.</p>}
        <button type="submit" disabled={mutation.pending}>
          {grant ? 'Replace SCIM credential' : 'Create SCIM credential'}
        </button>
      </form>
      {secret && <>
        <p>Save this credential in your identity provider now. Linen shows it once.</p>
        <label>SCIM bearer credential<input readOnly value={secret} autoComplete="off" /></label>
      </>}
      {grant && <button type="button" onClick={revoke} disabled={mutation.pending}>Revoke SCIM credential</button>}
    </>}
  </details>
}
