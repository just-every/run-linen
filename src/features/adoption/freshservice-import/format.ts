import { canonicalJson, sha256, type SourceBundle, type Json, type SourceArtifact } from '../../../modules/import-kit/src/d1/index';
import { parseJson } from '../../../modules/import-kit/src/readers/json';
import { readCsv } from '../csv';
import { accountSlug, identifier, requireInput, savedFiles, type SavedFile } from './files';

import { reportOnlyList } from './unsupported';

export { requireInput } from './files';

export interface ImportInput { account: string; files: SavedFile[]; identities?: Record<string, string> }
export interface Ticket { id: string; title: string; description: string; status: string; kind: string; requester: string; created: string; updated: string; raw: Json; conversations: any[]; archived?: boolean }
export interface ParsedExport { source: SourceBundle; tickets: Map<string, Ticket>; identities: Record<string, string> }
export const stableId = (...parts: string[]) => 'fs_' + sha256(canonicalJson(parts)).slice(0, 40);

const csv = (text: string) => readCsv(text, ['Ticket Id', 'Subject', 'Description', 'Status', 'Requester Email', 'Created Time', 'Last Updated Time'], requireInput);
function timestamp(value: unknown): string {
  requireInput(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value)), 'Explicit ISO 8601 timestamp with timezone required; review/convert ambiguous source dates before import');
  return new Date(value).toISOString();
}
function plain(value: unknown, field: string): string { requireInput(typeof value === 'string', `${field} must be supplied as plain text`); return value; }

export function attachments(value: Json): Json[] {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value,'attachments')) return [];
  requireInput(Array.isArray(value.attachments), 'Freshservice attachments must be an array');
  return value.attachments;
}

export function parseExport(input: ImportInput, destination: string): ParsedExport {
  accountSlug(input?.account);
  const identities = input.identities ?? {};
  requireInput(identities && !Array.isArray(identities) && typeof identities === 'object', 'identities must be an explicit source-key to member-ID map');
  for (const [key, value] of Object.entries(identities)) requireInput(key.length > 0 && key.length <= 320 && typeof value === 'string' && value.length > 0 && value.length <= 100, 'Invalid identity mapping');
  const namespace = `freshservice:${destination}:${input.account}`;
  const source: SourceBundle = { records: [], artifacts: [], diagnostics: [] };
  const tickets = new Map<string, Ticket>();
  let reportOnlyRows = 0;
  const ticketArtifacts = new Map<string, Set<string>>();
  const conversations: { ticketId: string; rows: any[]; artifact: SourceArtifact }[] = [];
  const duplicate = (kind: string, sourceId: string, artifact: SourceArtifact, row: number) =>
    source.diagnostics.push({ severity:'warning', code:'duplicate_row', kind, sourceId, location:{artifact:artifact.name,row}, message:'Identical source ID and content already supplied' });
  const add = (ticket: Ticket, artifact: SourceArtifact, row: number) => {
    const attached = attachments(ticket.raw);
    const artifacts = ticketArtifacts.get(ticket.id) ?? new Set<string>();
    artifacts.add(artifact.sha256);
    ticketArtifacts.set(ticket.id, artifacts);
    const prior = tickets.get(ticket.id);
    if (prior) {
      requireInput(prior.archived === ticket.archived && canonicalJson(prior.raw) === canonicalJson(ticket.raw), `Conflicting ticket ID ${ticket.id}; resolve overlapping representations before importing`);
      duplicate('ticket',ticket.id,artifact,row);
      for (const [index] of attached.entries()) duplicate('attachment',`ticket:${ticket.id}/attachment:${index+1}`,artifact,row);
      return;
    }
    tickets.set(ticket.id, ticket);
    source.records.push({ namespace, kind: 'ticket', sourceId: ticket.id, payload: ticket.raw, payloadHash: '', artifactHash: artifact.sha256, location: { artifact: artifact.name, row } });
  };
  for (const { file, text, artifact } of savedFiles(input.files, 150)) {
    const reportOnly = reportOnlyList(file.format);
    if (!reportOnly) source.artifacts.push(artifact);
    if (file.format === 'tickets-csv') {
      csv(text).forEach((raw, i) => add({ id: identifier(raw['Ticket Id']), title: plain(raw.Subject, 'Subject'), description: plain(raw.Description, 'Description'), status: raw.Status, kind: raw.Type || '', requester: raw['Requester Email'].trim().toLowerCase(), created: timestamp(raw['Created Time']), updated: timestamp(raw['Last Updated Time']), raw, conversations: [] }, artifact, i + 2));
    } else if (file.format === 'ticket-json' || file.format === 'tickets-json' || file.format === 'archived-ticket-json') {
      const root = parseJson(text, { artifact: file.name }) as any;
      const key = file.format === 'tickets-json' ? 'tickets' : 'ticket';
      requireInput(root && typeof root === 'object' && Object.keys(root).length === 1 && Object.hasOwn(root,key), `Saved API response requires a ${key} envelope`);
      const rows = key === 'ticket' ? [root.ticket] : root.tickets;
      requireInput(Array.isArray(rows), 'Saved ticket list response requires a tickets array');
      rows.forEach((raw, i) => {
        requireInput(raw && typeof raw === 'object' && !Array.isArray(raw), 'Saved API ticket must be an object');
        requireInput(!raw.conversations?.length && !raw.comments?.length, 'Supply complete conversation pages separately, without embedded conversations');
        if (key === 'tickets') requireInput(typeof raw.status === 'number' && Number.isSafeInteger(raw.status), 'Freshservice numeric ticket status required');
        add({ id: identifier(raw.id), title: plain(raw.subject, 'subject'), description: plain(raw.description_text, 'description_text'), status: String(raw.status), kind: raw.type, requester: `user:${identifier(raw.requester_id)}`, created: timestamp(raw.created_at), updated: timestamp(raw.updated_at), raw, conversations: [], archived:file.format==='archived-ticket-json' }, artifact, i + 1);
      });
    } else if (file.format === 'conversations-json') {
      const root = parseJson(text, { artifact: file.name }) as any;
      requireInput(root && Array.isArray(root.conversations) && Object.keys(root).length === 1, 'Saved conversation response requires conversations array');
      conversations.push({ ticketId: identifier(file.ticketId), rows: root.conversations, artifact });
    } else if (reportOnly) {
      const root = parseJson(text,{artifact:file.name}) as Record<string,Json>;
      const rows = root?.[reportOnly.key];
      requireInput(Array.isArray(rows) && Object.keys(root).length === 1, `Saved response requires a ${reportOnly.key} array`);
      reportOnlyRows += rows.length;
      requireInput(reportOnlyRows <= 300, 'Supply at most 300 report-only list rows');
      // Bind review to the supplied bytes without taking unnecessary custody of
      // unsupported departmental, asset and directory relationships.
      source.diagnostics.push({severity:'warning',code:'report_only_file',location:{artifact:file.name},message:`Original stays with the owner (SHA-256 ${artifact.sha256})`});
      rows.forEach((raw,index)=>{
        requireInput(raw && typeof raw === 'object' && !Array.isArray(raw), `Saved ${reportOnly.kind} must be an object`);
        source.diagnostics.push({severity:'warning',code:'report_only_row',kind:reportOnly.kind,sourceId:identifier(raw.id),
          location:{artifact:file.name,row:index+1},message:reportOnly.reason});
      });
    } else requireInput(false, 'Unsupported format; supply CSV tickets or saved Freshservice v2 ticket and conversation JSON');
  }
  requireInput(tickets.size > 0 && tickets.size <= 300, 'Supply 1–300 unique tickets per reviewed job');
  for (const page of conversations) {
    const ticket = tickets.get(page.ticketId);
    requireInput(ticket, `Orphan conversation page for ticket ${page.ticketId}`);
    for (const [index, raw] of page.rows.entries()) {
      requireInput(raw && identifier(raw.ticket_id) === ticket.id && typeof raw.private === 'boolean', 'Conversation ticket relation and explicit private flag required');
      const id = identifier(raw.id);
      const attached = attachments(raw);
      identifier(raw.user_id); plain(raw.body_text, 'body_text'); timestamp(raw.created_at); timestamp(raw.updated_at);
      const prior = ticket.conversations.find(c => String(c.id) === id);
      if (prior) {
        requireInput(canonicalJson(prior) === canonicalJson(raw), `Conflicting conversation ID ${id} on ticket ${ticket.id}`);
        duplicate('conversation',id,page.artifact,index+1);
        for (const [ordinal] of attached.entries()) duplicate('attachment',`conversation:${id}/attachment:${ordinal+1}`,page.artifact,index+1);
      } else {
        ticket.conversations.push(raw);
      }
    }
  }
  for (const record of source.records) {
    const ticket = tickets.get(record.sourceId)!; requireInput(ticket.conversations.length <= 100, 'At most 100 supplied conversations per ticket in this bounded importer');
    record.payload = { ...(ticket.archived?{archived:true}:{}), ticket: ticket.raw, conversations: ticket.conversations, requester: ticket.requester, sourceArtifacts: [...new Set([...ticketArtifacts.get(ticket.id)!,...conversations.filter(page=>page.ticketId===ticket.id).map(page=>page.artifact.sha256)])], sourceIdentities: [ticket.requester,...ticket.conversations.map(c=>`user:${c.user_id}`)], identityMappings: Object.fromEntries([ticket.requester,...ticket.conversations.map(c=>`user:${c.user_id}`)].filter(key=>identities[key]).map(key=>[key,identities[key]])) };
    record.payloadHash = sha256(canonicalJson(record.payload));
  }
  return { source, tickets, identities };
}
