import { canonicalJson, sha256, type ImportMapping } from '../../../modules/import-kit/src/d1/index';
import { ApiError } from '../../../platform/http';
import { readCsvRows } from '../csv';
import type { ParsedExport, Ticket } from '../freshservice-import/format';
import { mapping } from '../freshservice-import/mapping';
import { account, readFile } from './files';

const mappingVersion = 'linen-jira-cloud-csv-v1';
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const requireInput: (ok: unknown, message: string) => asserts ok = (ok, message) => {
  if (!ok) throw new ApiError(422, 'jira_import_input', message);
};

function offsetMinutes(value: unknown): number {
  if (value === 'UTC') return 0;
  const parts = typeof value === 'string' && /^([+-])(\d{2}):([0-5]\d)$/.exec(value);
  requireInput(parts && (+parts[2] < 14 || parts[2] === '14' && parts[3] === '00'),
    'Set timezone to UTC or the fixed UTC offset used by the Jira export, such as -05:00');
  return (parts[1] === '-' ? -1 : 1) * (+parts[2] * 60 + +parts[3]);
}

function timestamp(value: string, offset: number, field: string): string {
  const parts = /^(\d{1,2})\/([A-Za-z]{3})\/(\d{2}) (\d{1,2}):([0-5]\d)(?: (AM|PM))?$/i.exec(value);
  requireInput(parts, field + ' must use Jira’s English dd/MMM/yy h:mm a or dd/MMM/yy HH:mm format');
  const day = Number(parts[1]), month = months.indexOf(parts[2].toLowerCase()), year = 2000 + Number(parts[3]);
  const hour = Number(parts[4]), minute = Number(parts[5]);
  const meridiem = parts[6]?.toUpperCase();
  const localHour = meridiem ? hour % 12 + (meridiem === 'PM' ? 12 : 0) : hour;
  const local = new Date(Date.UTC(year, month, day, localHour, minute));
  requireInput(month >= 0 && local.getUTCMonth() === month && (meridiem ? hour >= 1 && hour <= 12 : hour <= 23),
    field + ' is not a valid calendar time');
  return new Date(local.getTime() - offset * 60_000).toISOString();
}

function column(headers: string[], aliases: string[], required = true): number {
  const matches = headers.flatMap((header, index) => aliases.includes(header.trim().toLowerCase()) ? [index] : []);
  requireInput(matches.length <= 1, 'Ambiguous Jira CSV column: ' + aliases[0]);
  requireInput(!required || matches.length === 1, 'Missing Jira CSV column: ' + aliases[0]);
  return matches[0] ?? -1;
}

/** Jira repeats columns such as Comment and Attachment. Preserve every populated value in source custody. */
function originalRow(headers: string[], values: string[]) {
  const fields = new Map<string, string[]>();
  headers.forEach((header, index) => {
    const value = values[index];
    if (!value) return;
    const group = fields.get(header);
    if (group) group.push(value);
    else fields.set(header, [value]);
  });
  return Object.fromEntries([...fields].map(([header, group]) => [header, group.length === 1 ? group[0] : group]));
}

function parseJira(input: unknown, destination: string): ParsedExport {
  requireInput(input && typeof input === 'object' && !Array.isArray(input), 'Supply Jira CSV input');
  const options = input as Record<string, unknown>;
  requireInput(Object.keys(options).every(key => ['account', 'timezone', 'files'].includes(key)),
    'Only account, timezone and saved files are accepted');
  const namespace = 'jira:' + destination + ':' + account(options.account);
  const offset = offsetMinutes(options.timezone);
  const files = options.files;
  requireInput(Array.isArray(files) && files.length === 1 && files[0]?.format === 'tickets-csv',
    'Supply exactly one Jira all-fields CSV as tickets-csv');
  const file = readFile(files[0]);
  const csv = readCsvRows(file.text, requireInput);
  const headers = csv.shift()?.values ?? [];
  const idColumn = column(headers, ['issue id', 'work item id']);
  const keyColumn = column(headers, ['issue key', 'work item key']);
  const typeColumn = column(headers, ['issue type', 'work item type', 'work type']);
  const titleColumn = column(headers, ['summary']);
  const descriptionColumn = column(headers, ['description']);
  const statusColumn = column(headers, ['status']);
  const createdColumn = column(headers, ['created']);
  const updatedColumn = column(headers, ['updated']);
  const reporterColumn = column(headers, ['reporter id'], false);
  const mappedColumns = new Set([idColumn, keyColumn, typeColumn, titleColumn, descriptionColumn, statusColumn, createdColumn, updatedColumn, reporterColumn]);
  const rows = csv.filter(({ values }) => values.length > 1 || values[0] !== '');
  requireInput(rows.length > 0 && rows.length <= 100, 'Supply 1–100 Jira CSV data rows per reviewed job');

  const source: ParsedExport['source'] = {
    records: [], diagnostics: [],
    artifacts: [{ name: file.name, sha256: file.hash, size: file.size, original: { status: 'available', base64: file.base64 } }],
  };
  const tickets = new Map<string, Ticket>();
  const issueIdsByKey = new Map<string, string>();
  for (const { values, line } of rows) {
    const label = 'Jira CSV line ' + line;
    requireInput(values.length === headers.length, label + ' does not have the same number of fields as the header');
    const id = values[idColumn].trim(), key = values[keyColumn].trim();
    const type = values[typeColumn].trim(), status = values[statusColumn].trim();
    const title = values[titleColumn], description = values[descriptionColumn];
    requireInput(/^[1-9]\d{0,99}$/.test(id), label + ' needs a positive numeric Issue id');
    requireInput(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(key) && key.length <= 100, label + ' needs a valid Issue key');
    requireInput(!issueIdsByKey.has(key) || issueIdsByKey.get(key) === id, label + ' repeats an Issue key with a different Issue id');
    requireInput(title.trim() && title.length <= 1000 && description.length <= 100000, label + ' has a missing summary or oversized text');
    requireInput(type && type.length <= 100 && status && status.length <= 100, label + ' needs an Issue Type and Status of at most 100 characters');
    const reporter = (values[reporterColumn] ?? '').trim();
    requireInput(!reporter || /^[\w:-]{1,320}$/.test(reporter), label + ' has an invalid Reporter Id');
    const requester = reporter || 'unreported/' + id;
    const created = timestamp(values[createdColumn].trim(), offset, label + ' Created');
    const updated = timestamp(values[updatedColumn].trim(), offset, label + ' Updated');
    requireInput(updated >= created, label + ' Updated precedes Created');
    const raw = originalRow(headers, values);
    const ticket: Ticket = {
      id, title, description: description.trim() ? description : null, status, requester, created, updated, raw, conversations: [],
      kind: type.toLowerCase() === 'incident' ? 'Incident' : 'Service Request',
      sourceHistory: { sourceKey: key, sourceType: type },
    };
    issueIdsByKey.set(key, id);
    if (!tickets.has(id)) tickets.set(id, ticket);
    const compoundAuthors = headers.flatMap((header, index) => {
      if (!/^(comment|attachment)$/i.test(header.trim())) return [];
      const author = values[index].split(';', 3)[1]?.trim();
      return author ? [author] : [];
    });
    const sourceIdentities = [...new Set([requester, ...compoundAuthors])];
    // Artifact lineage lives on the record so slicing or reordering the CSV
    // does not change the identity of an otherwise unchanged issue.
    const payload = { ticket: raw, requester, created, updated, sourceIdentities };
    const omittedFields = new Set(headers.filter((_header, index) => values[index] && !mappedColumns.has(index)));
    ticket.sourceOmissions = [...omittedFields].map(field => ({ field, reason: omissionReason(field) }));
    source.records.push({
      namespace, kind: 'ticket', sourceId: id, payload, payloadHash: sha256(canonicalJson(payload)),
      artifactHash: file.hash, location: { artifact: file.name, row: line },
    });
  }
  return { source, tickets, identities: {} };
}

function omissionReason(field: string): string {
  switch (field.trim().toLowerCase()) {
    case 'comment': return 'The CSV does not establish comment visibility. Comments remain in the owner-only original.';
    case 'attachment': return 'Attachment entries remain in the owner-only original. Linen does not download attachment bytes.';
    default: return 'Retained in the owner-only original without a native field or authority.';
  }
}

export const jiraImporter = {
  base: '/adoption/jira-imports',
  namespacePrefix: 'jira',
  mappingVersion,
  inspectTextForErasure: true,
  parse: parseJira,
  matches: (input: unknown) => typeof input === 'object' && input !== null && ('timezone' in input ||
    ('files' in input && Array.isArray(input.files) && input.files.some(file => file?.format === 'tickets-csv'))),
  map: (parsed: ParsedExport, destination: string, namespace: string): ImportMapping =>
    mapping(parsed, destination, namespace, 'jira', mappingVersion),
};
