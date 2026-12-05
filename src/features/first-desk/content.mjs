function text(value, field, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw Error(`company.${field} must be text of at most ${limit} characters`)
  }
  return value.trim()
}

function mailbox(value) {
  if (value === undefined) return null
  const email = text(value, 'supportEmail or email', 320)
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(email)) throw Error('company.supportEmail or email must be a plain mailbox')
  return email
}

export function publicWebsite(value) {
  if (value === undefined || value === null) return null
  // RER validates the unencoded answer before URL serialization expands its path.
  const address = text(value, 'website', 3000)
  let url
  try {
    url = new URL(address)
  } catch {
    throw Error('company.website must be an HTTP or HTTPS address')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw Error('company.website must be an HTTP or HTTPS address')
  }
  return url.href
}

function requestNames(value, readName) {
  if (!Array.isArray(value) || value.length > 50) throw Error('company.requestTypes must be a list of at most 50 named entries')
  return [...new Set(value.map((item, index) => text(readName(item), `requestTypes[${index}].name`, 160)))]
}

export function normalizeFirstDesk(content) {
  return {
    name: text(content.name, 'name', 120),
    email: mailbox(content.supportEmail ?? content.email),
    website: publicWebsite(content.website),
    requests: requestNames(content.requestTypes, item => item?.name),
  }
}

export function validArchivedFirstDesk(row) {
  try {
    const names = JSON.parse(row.request_types)
    const normalized = requestNames(names, name => name)
    publicWebsite(row.public_website)
    const validName = row.company_name === ''
      ? row.public_email === null && row.public_website === null
      : text(row.company_name, 'name', 120) === row.company_name
    return validName
      && mailbox(row.public_email ?? undefined) === row.public_email
      && names.length === normalized.length
      && names.every((name, index) => name === normalized[index])
  } catch {
    return false
  }
}
