import { canonicalJson, sha256, type ImportMapping } from '../../../modules/import-kit/src/d1/index';
import { stableId, type ParsedExport, type Ticket } from './format';
import { emptyRelated } from './targets';
import { savedAttachmentKey } from '../../work/attachment-bytes';

export const MAPPING_VERSION = 'linen-freshservice-files-v1';
const csvFields = ['Ticket Id','Subject','Description','Status','Requester Email','Created Time','Last Updated Time','Type'];
const ticketFields = ['id','subject','description_text','status','type','requester_id','created_at','updated_at'];
const conversationFields = ['id','ticket_id','body_text','private','user_id','created_at'];
const attachmentFields = ['id','name','size','content_type','created_at'];

function freshserviceOmissions(ticket: Ticket) {
  const omissions = new Map<string, string>();
  const retain = (field: string) => omissions.set(field, 'Retained in source history only.');
  const inspect = (parent: Record<string, unknown>, fields: string[], prefix: string, conversationId: string | null) => {
    const attachmentPath = `${prefix}attachments`;
    for (const field of Object.keys(parent)) {
      if (!fields.includes(field) && (field !== 'attachments' || !Array.isArray(parent.attachments))) retain(prefix + field);
    }
    if (!Array.isArray(parent.attachments)) return 0;
    let missing = 0;
    for (const metadata of parent.attachments) {
      const imported = ticket.attachments?.find(file => file.conversationId === conversationId && file.sourceId === String(metadata?.id));
      if (!imported) { missing++; continue; }
      for (const field of Object.keys(metadata)) if (!attachmentFields.includes(field)) retain(`${attachmentPath}[].${field}`);
      if (metadata.name !== imported.name) omissions.set(`${attachmentPath}[].name`, 'Filename adjusted for safe download. The original stays in source history.');
      if (metadata.content_type !== undefined && metadata.content_type !== imported.contentType) {
        omissions.set(`${attachmentPath}[].content_type`, 'Content type normalized for native metadata. The original stays in source history.');
      }
    }
    return missing;
  };
  const raw = ticket.raw as Record<string, unknown>;
  let missing = inspect(raw, Object.hasOwn(raw, 'Ticket Id') ? csvFields : ticketFields, '', null);
  for (const conversation of ticket.conversations) missing += inspect(conversation, conversationFields, 'conversations[].', String(conversation.id));
  if (missing) omissions.set('attachments', `${missing} attachment(s) have metadata but no supplied bytes. Their metadata stays in source history.`);
  return [...omissions].map(([field, reason]) => ({field, reason}));
}

export function mapping(parsed: ParsedExport, destination: string, namespace: string, system='freshservice', version=MAPPING_VERSION): ImportMapping {
  return { version, map(record) {
    const t = parsed.tickets.get(record.sourceId)!;
    const workId = stableId(destination,namespace,t.id), requester = parsed.identities[t.requester] ?? stableId(namespace,t.requester);
    const kind = t.kind === 'Incident' ? 'incident' : t.kind === 'Service Request' ? 'request' : null;
    const unmapped = [
      { reason: 'Imported work is paused historical data. Incumbent status is retained; no verified completion, approval, execution, notification or SLA is imported.' },
      ...(t.sourceOmissions ?? [
      { reason: 'Conversation completeness and pagination cannot be proven from saved files. CSV omits complete history; only supplied separate conversation pages are included.' },
      { reason: `${system === 'freshservice' ? 'Embedded files' : 'Attachment bytes, embedded files'}, service-request item fields, assets, problems, changes, approvals, workflows and custom relationships are not mapped. Original supplied files are retained for owner review.` },
      ]),
      ...(!parsed.identities[t.requester] ? [{field:'requester',reason:'Unresolved historical requester; no account created and record remains owner-only.'}] : []),
    ];
    if (system === 'freshservice') {
      unmapped.push(...freshserviceOmissions(t));
    } else if (!t.sourceOmissions) {
      for (const key of Object.keys(t.raw as object)) {
        if (![...csvFields, ...ticketFields, 'description','requester','comments'].includes(key)) {
          unmapped.push({field:key,reason:'Retained in original/source history only; no native semantics or authority assigned.'});
        }
      }
    }
    if (!kind) return {effects:[],unmapped,rejection:'Unsupported ticket type; retained source only'};
    const description = t.description === null ? [] : [{ id: stableId(workId,'description'), workspace_id:destination, work_id:workId, author_id:requester, visibility:'public',body:t.description,source_key:system+':description',created_at:t.created }];
    const messages = [...description, ...t.conversations.map(c => ({id:stableId(workId,'conversation',String(c.id)),workspace_id:destination,work_id:workId,author_id:parsed.identities[`user:${c.user_id}`] ?? stableId(namespace,`user:${c.user_id}`),visibility:c.private ? 'private' : 'public',body:c.body_text,source_key:`${system}:conversation:${c.id}`,created_at:new Date(c.created_at).toISOString()}))].sort((a,b)=>a.id.localeCompare(b.id));
    const identities = [...new Set([t.requester,requester,...t.conversations.flatMap(c => [`user:${c.user_id}`,parsed.identities[`user:${c.user_id}`]]).filter(Boolean)])].map(value=>sha256(String(value))).sort();
    const work = { id:workId,workspace_id:destination,requester_id:requester,beneficiary_id:requester,kind,title:t.title,state:'paused',sensitivity:'restricted',assignee_id:null,impact:'individual',revision:1,created_at:t.created,updated_at:t.updated,closed_at:null,paused_at:t.updated,paused_ms:0,response_at:null,resolution_at:null,context_json:canonicalJson({importedFrom:system,sourceTicketId:t.id,sourceStatus:t.status,historyOnly:true,...t.sourceHistory}),dedup_key:`${system}:${namespace}:${t.id}`,request_hash:null,pending_person_id:null,merged_into:null,split_from:null,parent_id:null };
    const attachments = t.attachments?.map(file => {
      const id = stableId(workId, 'attachment', file.conversationId ?? 'ticket', file.sourceId);
      return { id, workspace_id:destination, work_id:workId, visibility:file.visibility, blob_key:savedAttachmentKey(destination,id),
        name:file.name, content_type:file.contentType, size:file.size, sha256:file.sha256, created_at:file.createdAt,
        catalog_id:null, fulfilment_id:null, base64:file.base64 };
    }).sort((a,b) => a.id.localeCompare(b.id));
    return {effects:[{targetKind:'work',targetId:workId,value:{work,messages,related:emptyRelated(attachments?.length),identities,...(attachments?.length ? {attachments} : {})}}],unmapped};
  }};
}
