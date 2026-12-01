import { canonicalJson, sha256, type Json, type SourceBundle } from '../../../modules/import-kit/src/d1/index';
import { parseJson } from '../../../modules/import-kit/src/readers/json';
import { ApiError } from '../../../platform/http';
import { readFile } from '../lightweight-import/files';
import { author, jiraId, object, plainText, timestamp, visibility } from './content';

type Author = NonNullable<ReturnType<typeof author>>;
type ObjectValue = NonNullable<ReturnType<typeof object>>;
type Omission = { field?: string; reason: string };
interface CommentPage { root: ObjectValue; rows: Json[]; hash: string }
interface SavedComment { row: ObjectValue; jsm: boolean; jiraCopy?: ObjectValue }
interface Comment {
  id: string;
  author: Author;
  created: string;
  body: string;
  visibility: 'public' | 'private';
}
export interface Issue {
  id: string;
  key: string;
  title: string;
  kind: string;
  status: string;
  reporter?: Author;
  created: string;
  updated: string;
  description?: string;
  comments: Comment[];
  omissions: Omission[];
}

const requireInput: (value: unknown, message: string) => asserts value = (value, message) => {
  if (!value) throw new ApiError(422, 'jira_import_input', message);
};
const keyPattern = /^[A-Z][A-Z0-9_]{0,79}-[1-9]\d{0,19}$/;
const issueFields = ['summary','description','issuetype','status','reporter','created','updated','comment'];

function sourceUrl(value: Json | undefined, account: string) {
  if (typeof value !== 'string') return;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return;
  }
  if (url.protocol !== 'https:') return;
  if (url.hostname.endsWith('.atlassian.net')) {
    requireInput(url.hostname === `${account}.atlassian.net`, 'A saved Jira URL belongs to a different site than the supplied Jira site slug');
  }
  return url;
}

function reportSourceOnly(omissions: Omission[], prefix: string, value: ObjectValue, mapped: readonly string[]) {
  const fields = Object.keys(value).filter(field => !mapped.includes(field));
  if (fields.length) omissions.push({ field: prefix, reason: `Retained in the source file only: ${fields.join(', ')}` });
}

function commentRows(rows: Json[]) {
  const byId = new Map<string, ObjectValue>();
  for (const value of rows) {
    const row = object(value), id = jiraId(row?.id);
    requireInput(row && id, 'Every supplied Jira comment needs its original ID');
    requireInput(!byId.has(id), 'Overlapping files contain a duplicate Jira comment ID in the same source');
    byId.set(id, row);
  }
  return byId;
}

function mergeComments(jira: Map<string, ObjectValue>, jsm: Map<string, ObjectValue>) {
  const comments = new Map<string, SavedComment>();
  for (const [id, row] of jira) comments.set(id, { row, jsm: false });
  for (const [id, row] of jsm) comments.set(id, { row, jsm: true, jiraCopy: jira.get(id) });
  return comments;
}

function completeJsmPages(pages: CommentPage[]) {
  const ordered = [...pages].sort((a, b) => Number(a.root.start) - Number(b.root.start));
  let offset = 0;
  return ordered.every(({ root, rows }, i) => {
    const matches = root.start === offset && root.isLastPage === (i === ordered.length - 1);
    offset += rows.length;
    return matches;
  });
}

function issueFrom(row: ObjectValue, fields: ObjectValue, id: string, key: string): Issue {
  const title = fields.summary, created = timestamp(fields.created), updated = timestamp(fields.updated);
  requireInput(typeof title === 'string' && title.trim() && title.length <= 1000, 'Every Jira issue needs a nonempty summary of at most 1,000 characters');
  requireInput(created && updated && updated >= created, 'Every Jira issue needs valid created and updated timestamps with timezones, in order');
  const kind = object(fields.issuetype)?.name, status = object(fields.status)?.name;
  const issue: Issue = {
    id, key, title, created, updated,
    kind: typeof kind === 'string' ? kind : '',
    status: typeof status === 'string' ? status : '',
    reporter: author(fields.reporter),
    comments: [],
    omissions: [
      ...Object.keys(fields).filter(key => !issueFields.includes(key)).map(field => ({ field, reason: 'Jira field retained in the source file only' })),
      ...Object.keys(row).filter(key => !['id','key','fields'].includes(key)).map(field => ({ field, reason: 'Jira issue metadata retained in the source file only' })),
    ],
  };
  if (!issue.reporter) issue.omissions.push({ field: 'reporter', reason: 'No usable Jira reporter account ID; historical requester remains unknown' });
  for (const [field, mapped] of [['issuetype', ['name']], ['status', ['name']], ['reporter', ['accountId', 'displayName']]] as const) {
    const value = object(fields[field]);
    if (value) reportSourceOnly(issue.omissions, field, value, mapped);
  }
  if (fields.description != null) {
    const description = plainText(fields.description);
    if (description && description.text.length <= 50000) {
      if (description.text) issue.description = description.text;
      if (description.omitted) issue.omissions.push({ field: 'description', reason: 'Rich formatting or non-text content omitted' });
    } else issue.omissions.push({ field: 'description', reason: 'Unsupported description body or over 50,000 characters' });
  }
  return issue;
}

export function parseJira(input: unknown, destination: string) {
  requireInput(input && typeof input === 'object' && !Array.isArray(input), 'Supply a Jira site slug and saved files');
  const { account, files, ...other } = input as Record<string, unknown>;
  requireInput(!Object.keys(other).length, 'Only the Jira site slug and saved files are accepted');
  requireInput(typeof account === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(account), 'Use a stable non-secret Jira Cloud site slug');
  requireInput(Array.isArray(files) && files.length >= 1 && files.length <= 30, 'Supply 1–30 saved JSON files');

  const namespace = `jira:${destination}:${account}`;
  const source: SourceBundle = { records: [], artifacts: [], diagnostics: [] };
  const issues = new Map<string, Issue>();
  const byKey = new Map<string, string>();
  const names = new Set<string>();
  const entries: { row: ObjectValue; fields: ObjectValue; issue: Issue; file: ReturnType<typeof readFile>; index: number; searchMetadata?: ObjectValue }[] = [];
  const pages = new Map<string, CommentPage[]>();
  const commentIds = new Set<string>();
  let omittedComments = 0;
  let total = 0;
  for (const value of files) {
    const file = readFile(value, requireInput);
    total += file.size;
    requireInput(total <= 1024 * 1024, 'Saved files must total at most 1 MiB');
    requireInput(!names.has(file.name.toLowerCase()), 'Each saved file needs a unique filename');
    names.add(file.name.toLowerCase());
    const root = object(parseJson(file.text, { artifact: file.name }));
    requireInput(root, 'Supply a saved Jira Cloud JSON response');
    source.artifacts.push({ name: file.name, size: file.size, sha256: file.hash, original: { status: 'available', base64: file.base64 } });
    if (Array.isArray(root.values)) {
      const url = sourceUrl(object(root._links)?.self, account);
      const reference = url && /^\/rest\/servicedeskapi\/request\/([A-Z0-9_-]+)\/comment\/?$/.exec(url.pathname)?.[1];
      requireInput(reference, 'A saved JSM comment page needs its original _links.self request URL');
      const group = pages.get(reference) ?? [];
      group.push({ root, rows: root.values, hash: file.hash });
      pages.set(reference, group);
      continue;
    }
    const rows = Array.isArray(root.issues) ? root.issues : [root];
    const searchMetadata = root.issues === rows ? Object.fromEntries(Object.entries(root).filter(([key]) => key !== 'issues')) : undefined;
    requireInput(rows.length > 0 && issues.size + rows.length <= 100, 'Supply 1–100 Jira issues per reviewed import');
    for (const [index, value] of rows.entries()) {
      const row = object(value), id = jiraId(row?.id), key = row?.key, fields = object(row?.fields);
      requireInput(row && id && typeof key === 'string' && keyPattern.test(key) && fields, 'Every issue needs a Jira ID, issue key and fields object');
      sourceUrl(row.self, account);
      requireInput(!issues.has(id) && !byKey.has(key), 'Overlapping files contain a duplicate Jira issue ID or key');
      const issue = issueFrom(row, fields, id, key);
      issues.set(id, issue);
      byKey.set(key, id);
      entries.push({ row, fields, issue, file, index, searchMetadata: index === 0 ? searchMetadata : undefined });
    }
    if (root.isLast === false || root.nextPageToken || (typeof root.total === 'number' && root.total > rows.length)) {
      source.diagnostics.push({ severity: 'warning', code: 'JIRA_ISSUE_PAGES', message: 'Only issues in the supplied Jira search pages are counted' });
    }
  }
  requireInput(issues.size, 'Supply at least one Jira issue');
  for (const reference of pages.keys()) requireInput(issues.has(reference) || byKey.has(reference), 'A JSM comment page refers to an issue outside the supplied files');

  for (const { row, fields, issue, file, index, searchMetadata } of entries) {
    const jsmPages = [...pages.get(issue.id) ?? [], ...pages.get(issue.key) ?? []];
    const embedded = object(fields.comment);
    const embeddedRows = Array.isArray(embedded?.comments) ? embedded.comments : undefined;
    const jsmRows = jsmPages.flatMap(page => page.rows);
    requireInput(jsmRows.length <= 100 && (embeddedRows?.length ?? 0) <= 100, 'Supply at most 100 comments per issue');
    const comments = mergeComments(commentRows(embeddedRows ?? []), commentRows(jsmRows));
    requireInput(comments.size <= 100, 'Supply at most 100 distinct comments per issue');
    if (searchMetadata) reportSourceOnly(issue.omissions, 'Jira search page', searchMetadata, []);
    if (embedded) reportSourceOnly(issue.omissions, 'Jira comment page', embedded, ['comments']);
    for (const page of jsmPages) reportSourceOnly(issue.omissions, 'JSM comment page', page.root, ['values']);
    const embeddedComplete = embeddedRows && embedded?.startAt === 0 && embedded.total === embeddedRows.length;
    const complete = embeddedComplete || (jsmPages.length > 0 && completeJsmPages(jsmPages));
    if (!complete) {
      issue.omissions.push({ field: 'comment', reason: 'Comment history may be incomplete. Only comments from supplied pages can be imported' });
    }
    for (const [id, { row: comment, jsm, jiraCopy }] of comments) {
      requireInput(!commentIds.has(id), 'Overlapping files contain a duplicate Jira comment ID');
      commentIds.add(id);
      const flag = visibility(comment, jsm, jiraCopy);
      const person = author(comment.author);
      const created = timestamp(comment.created);
      const body = plainText(comment.body);
      const otherAuthor = author(jiraCopy?.author), otherCreated = timestamp(jiraCopy?.created);
      const sourceMismatch = (otherAuthor && person?.accountId !== otherAuthor.accountId) || (otherCreated && created !== otherCreated);
      if (!flag || sourceMismatch || !person || !created || !body?.text.trim() || body.text.length > 50000) {
        omittedComments++;
        const reason = !flag ? 'Missing or conflicting public/private visibility'
          : sourceMismatch ? 'Jira and JSM copies disagree on author or creation time' : 'Missing author, timestamp or supported text body';
        issue.omissions.push({ field: `comment ${id}`, reason });
        continue;
      }
      const authorRecord = object(comment.author)!;
      reportSourceOnly(issue.omissions, `comment ${id}`, comment, ['id','body','author','created','public','jsdPublic','visibility']);
      reportSourceOnly(issue.omissions, `comment ${id}.author`, authorRecord, ['accountId','displayName']);
      if (jiraCopy) issue.omissions.push({ field: `comment ${id}`, reason: 'The saved JSM copy supplies the body and attribution. The Jira copy remains in its source file' });
      if (body.omitted) issue.omissions.push({ field: `comment ${id}`, reason: 'Rich formatting or non-text content omitted' });
      issue.comments.push({ id, author: person, created, body: body.text, visibility: flag });
    }
    const people = [issue.reporter, ...issue.comments.map(comment => comment.author)];
    const payload: Json = {
      issue: row,
      jsmPages: jsmPages.map(page => page.root),
      ...(searchMetadata ? { searchMetadata } : {}),
      sourceArtifacts: [...new Set([file.hash, ...jsmPages.map(page => page.hash)])],
      sourceIdentities: people.flatMap(person => person ? [person.accountId, person.label, person.email ?? ''].filter(Boolean) : []),
    };
    source.records.push({ namespace, kind: 'ticket', sourceId: issue.id, payload, payloadHash: sha256(canonicalJson(payload)),
      artifactHash: file.hash, location: { artifact: file.name, row: index + 1 } });
  }
  return { source, identities: {}, issues, omittedComments };
}
