import type { ImportPlan, Json } from '../../../modules/import-kit/src/d1/index';
import { attachments } from './format';
import { reportOnlyLists } from './unsupported';

type Entity = 'ticket' | 'conversation' | 'attachment' | typeof reportOnlyLists[keyof typeof reportOnlyLists]['kind'];
interface Count { input: number; carried: number; notCarried: number }
export function ticketReceipt(plan: ImportPlan) {
  const entities: Partial<Record<Entity, Count>> = {
    ticket: {input:0,carried:0,notCarried:0},
    conversation: {input:0,carried:0,notCarried:0},
    attachment: {input:0,carried:0,notCarried:0},
  };
  const omissions: {entity:'conversation'; sourceId:string; ticketId:string; fields:string[]; reason:string}[] = [];
  const nativeFields = new Set(['id','ticket_id','private','body_text','created_at','user_id','attachments']);
  const losses: {entity:Entity; sourceId:string; reason:string; location?:unknown}[] = [];
  const add = (entity:Entity, sourceId:string, reason?:string, location?:unknown) => {
    const count = entities[entity] ??= {input:0,carried:0,notCarried:0};
    count.input++;
    if (reason) {
      count.notCarried++;
      losses.push({entity,sourceId,reason,...(location?{location}:{})});
    } else {
      count.carried++;
    }
  };
  const attachmentRows = (parent:string, raw:Json) => {
    for (const [index] of attachments(raw).entries()) {
      add('attachment', `${parent}/attachment:${index+1}`, 'The saved API response supplies metadata only. Downloadable bytes were not supplied.');
    }
  };
  for (const entry of plan.entries) {
    const id = entry.source.sourceId;
    const payload = entry.source.payload as {identityMappings?:Record<string,string>; ticket:Json; conversations:(Record<string,Json>)[]};
    const reason = entry.rejection ?? (entry.effects.length ? undefined : 'No native destination');
    add('ticket', id, reason, entry.source.location);
    attachmentRows(`ticket:${id}`,payload.ticket);
    for (const conversation of payload.conversations) {
      const conversationId = String(conversation.id);
      add('conversation',conversationId,reason && `Parent ticket ${id}: ${reason}`);
      if (!reason) {
        const fields = Object.keys(conversation).filter(field => !nativeFields.has(field));
        if (!payload.identityMappings?.[`user:${conversation.user_id}`]) fields.push('user_id');
        if (fields.length) omissions.push({entity:'conversation',sourceId:conversationId,ticketId:id,fields:fields.sort(),
          reason:'These fields remain in source history only. An unmapped author has no native member attribution.'});
      }
      attachmentRows(`conversation:${conversationId}`,conversation);
    }
  }
  for (const diagnostic of plan.diagnostics) {
    if (diagnostic.code === 'duplicate_row' || diagnostic.code === 'report_only_row') add(diagnostic.kind as Entity,diagnostic.sourceId!,diagnostic.message,diagnostic.location);
  }
  return {entities,losses,omissions};
}
