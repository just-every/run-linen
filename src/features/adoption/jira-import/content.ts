import type { Json } from '../../../modules/import-kit/src/types';

export function object(value: Json | undefined): { [key: string]: Json } | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

export function jiraId(value: Json | undefined) {
  if (typeof value === 'string' && /^[1-9]\d{0,39}$/.test(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
}

export function timestamp(value: Json | undefined) {
  const date = object(value)?.iso8601 ?? value;
  if (typeof date !== 'string') return;
  const parts = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)$/.exec(date);
  if (!parts) return;
  const [, year, month, day, hour, minute, second] = parts.map(Number);
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()
    || hour > 23 || minute > 59 || second > 59) return;
  const instant = Date.parse(date);
  if (Number.isFinite(instant)) return new Date(instant).toISOString();
}

export function author(value: Json | undefined) {
  const user = object(value);
  const accountId = user?.accountId, displayName = user?.displayName;
  if (typeof accountId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/.test(accountId)) return;
  return {
    accountId,
    label: typeof displayName === 'string' && displayName.trim() && displayName.length <= 320 ? displayName : accountId,
    email: typeof user?.emailAddress === 'string' ? user.emailAddress : undefined,
  };
}

/** JSM supplies plain text. Jira REST v3 uses Atlassian Document Format. */
export function plainText(value: Json | undefined): { text: string; omitted: boolean } | undefined {
  if (typeof value === 'string') return { text: value, omitted: false };
  const doc = object(value);
  if (doc?.type !== 'doc' || doc.version !== 1 || !Array.isArray(doc.content)) return;
  let omitted = false;
  function render(value: Json, depth: number): string {
    const node = object(value);
    if (node && depth < 32) {
      if (node.type === 'text' && typeof node.text === 'string') {
        if (Array.isArray(node.marks) && node.marks.length) omitted = true;
        return node.text;
      }
      if (node.type === 'hardBreak') return '\n';
      if (Array.isArray(node.content)) {
        const inline = ['paragraph','heading','codeBlock'].includes(String(node.type));
        if (!inline && !['blockquote','bulletList','orderedList','listItem','panel','table','tableRow','tableCell','tableHeader'].includes(String(node.type))) omitted = true;
        return node.content.map(child => render(child, depth + 1)).join(inline ? '' : '\n');
      }
    }
    omitted = true;
    return '';
  }
  return { text: doc.content.map(node => render(node, 0)).join('\n\n'), omitted };
}

/** Visibility is admitted only from explicit JSM evidence. Jira role/group restrictions win. */
export function visibility(comment: { [key: string]: Json }, jsm: boolean, embedded?: { [key: string]: Json }) {
  const flags: Json[] = [];
  if (jsm && Object.hasOwn(comment, 'public')) flags.push(comment.public);
  for (const source of embedded ? [comment, embedded] : [comment]) {
    if (Object.hasOwn(source, 'jsdPublic')) flags.push(source.jsdPublic);
    if (source.properties === undefined) continue;
    if (!Array.isArray(source.properties)) return;
    for (const property of source.properties) {
      const entry = object(property);
      if (entry?.key === 'sd.public.comment') {
        const internal = object(entry.value)?.internal;
        flags.push(typeof internal === 'boolean' ? !internal : null);
      }
    }
  }
  if (!flags.length || flags.some(flag => typeof flag !== 'boolean' || flag !== flags[0])) return;
  return flags[0] && comment.visibility == null && embedded?.visibility == null ? 'public' : 'private';
}
