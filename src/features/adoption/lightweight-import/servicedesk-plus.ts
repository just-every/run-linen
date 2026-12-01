import type { Hono } from 'hono';
import { canonicalJson, sha256, type D1ImportContext, type ImportPlan } from '../../../modules/import-kit/src/d1/index';
import type { AppEnv } from '../../../platform/types';
import { ApiError } from '../../../platform/http';
import { readCsv } from '../csv';
import type { ParsedExport, Ticket } from '../freshservice-import/format';
import { mapping } from '../freshservice-import/mapping';
import { registerSavedTicketImportRoutes } from '../saved-ticket-import';
import { account, readFile } from './files';

const system = 'servicedesk-plus';
const version = 'linen-servicedesk-plus-csv-v1';
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const requireInput: (ok: unknown, message: string) => asserts ok = (ok, message) => {
  if (!ok) throw new ApiError(422, 'servicedesk_plus_input', message);
};

// ServiceDesk Plus displays English dates like "Nov 10, 2016 11:44 AM".
// The owner confirms UTC for this export before any zone-less time is accepted.
function timestamp(value: string | undefined, field: string): string {
  const parts = value && /^([A-Za-z]{3}) (\d{1,2}),\s*(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))? (AM|PM)$/.exec(value.trim());
  requireInput(parts, `${field} must use the English format Nov 10, 2016 11:44 AM`);
  const [, monthName, dayText, yearText, hourText, minuteText, secondText = '00', period] = parts;
  const month = months.indexOf(monthName);
  const day = Number(dayText), year = Number(yearText);
  const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText);
  requireInput(year >= 1000 && month >= 0 && day >= 1 && hour >= 1 && hour <= 12
    && minute <= 59 && second <= 59, `Invalid ${field} date or time`);
  const date = new Date(Date.UTC(year, month, day, hour % 12 + (period === 'PM' ? 12 : 0), minute, second));
  requireInput(date.getUTCMonth() === month, `Invalid ${field} calendar date`);
  return date.toISOString();
}

function parse(input: unknown, destination: string): ParsedExport {
  requireInput(input && typeof input === 'object' && !Array.isArray(input), 'Supply a ServiceDesk Plus CSV export');
  const { account: slug, files, timezone } = input as { account?: unknown; files?: unknown; timezone?: unknown };
  requireInput(Object.keys(input).every(key => ['account', 'files', 'timezone'].includes(key)),
    'Only the account, timezone and saved file are accepted');
  requireInput(timezone === 'UTC', 'Export English timestamps in UTC and supply timezone: "UTC"');
  requireInput(Array.isArray(files) && files.length === 1 && files[0]?.format === 'tickets-csv',
    'Supply exactly one Requests CSV export with format tickets-csv');
  const namespace = `${system}:${destination}:${account(slug)}`;
  const file = readFile(files[0]);
  const rows = readCsv(file.text, ['Subject', 'Status'], requireInput);
  requireInput(rows.length > 0 && rows.length <= 100, 'Supply 1–100 request rows per reviewed import');
  const headers = rows[0];
  requireInput('ID' in headers || 'Request ID' in headers, 'Missing CSV field: ID (or Request ID)');
  requireInput('Created Time' in headers || 'Created Date' in headers, 'Missing CSV field: Created Time (or Created Date)');

  const source: ParsedExport['source'] = {
    records: [],
    artifacts: [{ name: file.name, sha256: file.hash, size: file.size, original: { status: 'available', base64: file.base64 } }],
    diagnostics: [],
  };
  const tickets = new Map<string, Ticket>();
  for (const [index, raw] of rows.entries()) {
    const location = { artifact: file.name, row: index + 2 };
    try {
      const primaryId = raw.ID?.trim(), alternateId = raw['Request ID']?.trim();
      const id = primaryId || alternateId;
      requireInput(id && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id), 'ID must be a request number or prefixed request key');
      requireInput(!primaryId || !alternateId || primaryId === alternateId, 'ID and Request ID disagree');
      const title = raw.Subject, status = raw.Status;
      const description = raw.Description ?? '';
      const requester = raw['Requester Name']?.trim() || raw.Requester?.trim() || '';
      requireInput(title.trim() && title.length <= 1000, 'Subject must have 1–1,000 characters');
      requireInput(status.trim() && status.length <= 100, 'Status must have 1–100 characters');
      requireInput(description.length <= 100000 && requester.length <= 320, 'Description or requester exceeds the supported length');
      const createdTime = raw['Created Time']?.trim(), createdDate = raw['Created Date']?.trim();
      const created = timestamp(createdTime || createdDate, 'Created Time');
      requireInput(!createdTime || !createdDate || created === timestamp(createdDate, 'Created Date'),
        'Created Time and Created Date disagree');
      const updatedText = raw['Last Updated Time']?.trim();
      const updated = updatedText ? timestamp(updatedText, 'Last Updated Time') : created;
      requireInput(updated >= created, 'Last Updated Time precedes Created Time');
      const kind = raw['Request Type']?.trim().toLowerCase() === 'incident' ? 'Incident' : 'Service Request';
      const previous = tickets.get(id);
      requireInput(!previous || canonicalJson(previous.raw) === canonicalJson(raw),
        `Request ID ${id} conflicts with an earlier CSV record`);
      tickets.set(id, { id, title, status, description, requester, kind, created, updated, raw, conversations: [] });
      const payload = { ticket: raw, sourceIdentities: requester ? [requester] : [], sourceArtifacts: [file.hash] };
      source.records.push({
        namespace, kind: 'ticket', sourceId: id, payload, payloadHash: sha256(canonicalJson(payload)),
        artifactHash: file.hash, location,
      });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      throw new ApiError(error.status, error.code, `CSV record ${location.row}: ${error.message}`);
    }
  }
  return { source, tickets, identities: Object.create(null) };
}

function map(parsed: ParsedExport, destination: string, namespace: string) {
  const ticketMapping = mapping(parsed, destination, namespace, system, version);
  return {
    version,
    map(record: Parameters<typeof ticketMapping.map>[0]) {
      const result = ticketMapping.map(record);
      const ticket = parsed.tickets.get(record.sourceId)!;
      const raw = ticket.raw as Record<string, string>;
      const mappedFields = new Set([
        raw.ID?.trim() ? 'ID' : 'Request ID',
        raw['Created Time']?.trim() ? 'Created Time' : 'Created Date',
        raw['Requester Name']?.trim() ? 'Requester Name' : 'Requester',
        'Subject', 'Description', 'Status', 'Last Updated Time', 'Request Type',
      ]);
      return {
        ...result,
        unmapped: [
          { reason: 'Tickets arrive paused and restricted. Status is historical. Request types other than Incident become service requests.' },
          { field: 'Requester', reason: 'The source requester is kept as an opaque historical identity. The original name stays in the saved CSV.' },
          { reason: 'The import grants no accounts or assignments and creates no approvals, automations or SLAs.' },
          { reason: 'Conversations and attachments are separate from the Requests CSV. Supplied extra fields remain in owner-only source custody.' },
          ...Object.keys(raw).filter(field => !mappedFields.has(field))
            .map(field => ({ field, reason: 'Kept in the original export and source history.' })),
          ...(!Object.hasOwn(raw, 'Description')
            ? [{ field: 'Description', reason: 'Column was absent from the export. Include it if the source export offers it.' }] : []),
          ...(!raw['Last Updated Time']?.trim()
            ? [{ field: 'Last Updated Time', reason: 'Missing in export. Linen uses Created Time for the native updated timestamp.' }] : []),
        ],
      };
    },
  };
}

async function checkPreviousBatches(plan: ImportPlan, context: D1ImportContext) {
  const sources = plan.entries.map(entry => ({ identity: entry.identity, hash: entry.source.payloadHash }));
  const conflict = await context.storage.database.prepare(`
    SELECT reviewed.key AS ordinal
    FROM json_each(?) AS reviewed
    JOIN ik_sources AS saved ON saved.identity=json_extract(reviewed.value,'$.identity')
    JOIN ik_jobs AS job ON job.id=saved.job_id AND job.destination=?
    WHERE saved.source_hash<>json_extract(reviewed.value,'$.hash')
    ORDER BY reviewed.key LIMIT 1
  `).bind(JSON.stringify(sources), context.destination).first<{ ordinal: number }>();
  if (conflict) {
    const { source } = plan.entries[conflict.ordinal];
    throw new ApiError(409, 'servicedesk_plus_batch_overlap',
      `CSV record ${source.location.row}: Request ID ${source.sourceId} was already imported from a different file. Remove it from this batch and review again.`);
  }
}

export function registerServiceDeskPlusImportRoutes(parent: Hono<AppEnv>) {
  registerSavedTicketImportRoutes(parent, {
    base: '/adoption/servicedesk-plus-imports', namespacePrefix: system, mappingVersion: version, parse, map,
    validatePlan: checkPreviousBatches, inspectTextForErasure: true,
  });
}
