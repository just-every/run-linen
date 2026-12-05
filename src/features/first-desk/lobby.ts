import { admitted } from '../../base/setup-state'
import { doorDocument } from '../../platform/base-auth/door-document'
import type { Env } from '../../platform/types'
import { publicWebsite } from './content.mjs'
import { readFirstDesk } from './setup'

const headers = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex',
  'x-rer-document': 'lobby',
}
const escape = (value: string) => value.replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]!))

export async function firstDeskLobby(request: Request, env: Env, signedIn: () => Promise<unknown>) {
  if (new URL(request.url).pathname !== '/' || !admitted(request, env.AUTH_ORIGIN)) return null
  const desk = await readFirstDesk(env)
  if (!desk?.company_name) return null
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { ...headers, allow: 'GET, HEAD' } })
  }
  if (request.headers.has('cookie') && await signedIn()) {
    return new Response(null, { status: 303, headers: { ...headers, location: '/app' } })
  }
  const heading = `${escape(desk.company_name)} help desk`
  const email = desk.public_email
  const website = email ? null : publicWebsite(desk.public_website)
  const contact = email
    ? `<p>Need help without an account? <a href="mailto:${encodeURIComponent(email).replace('%40', '@')}">Email ${escape(email)}</a>.</p>`
    : website
      ? `<p>Need help without an account? <a href="${escape(website)}">Visit the company website</a>.</p>`
      : ''
  const card = `<p>Employees can sign in to ask for help and follow their requests.</p><p><a class="action" href="/signin?returnTo=%2Fapp">Sign in to get help</a></p>${contact}`
  return new Response(request.method === 'HEAD' ? null : doorDocument(heading, heading, card), {
    headers: {
      ...headers,
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  })
}
