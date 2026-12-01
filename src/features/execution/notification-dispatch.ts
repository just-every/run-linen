import { ApiError, id, now, requiredString } from '../../platform/http';
import { currentWorkPrincipal } from '../work/identity';
import { workflowPortalNotices } from '../work/notification-port';
import { assertAdoptionEffectAllowed } from '../adoption/authority';
import { assert } from './authority';
import { eventValue, latestRuleSql, latestTemplateSql, notificationOwner, type NotificationDelivery, type NotificationEvent, type NotificationRule, type NotificationTemplate } from './notification-schema';
import { notificationGroupMembers, notificationReader, readableNotificationWork, recipientPreference, renderNotification, ruleMatches, ruleRecipients } from './notification-render';
import { workDepartmentStaff } from '../work/scope';
import type { WorkRecord } from '../work/core';
import type { WorkNotification } from '../work/notification-port';
import type { CoreContext } from './types';
import { brandedNotification, validatedNotificationSender } from './notification-branding';

type PortalNotice = { recipient: 'requester' | 'assignee'; messages: Partial<Record<string, [subject: string, body: string]>> };
const defaultPortalNotices: Partial<Record<NotificationEvent, PortalNotice>> = {
  'ticket.received': { recipient: 'requester', messages: {
    'en-US': ['Ticket received', 'We received your request. Your ticket reference is {workId}.'],
    'es-US': ['Solicitud recibida', 'Recibimos tu solicitud. La referencia de tu ticket es {workId}.'],
  } },
  'ticket.assigned': { recipient: 'assignee', messages: {
    'en-US': ['Ticket assigned', 'Open the ticket to see the assignment.'],
    'es-US': ['Ticket asignado', 'Abre el ticket para ver la asignación.'],
  } },
  'ticket.requester_reply': { recipient: 'assignee', messages: {
    'en-US': ['Requester replied', 'The requester added a reply to your ticket.'],
    'es-US': ['La persona solicitante respondió', 'La persona solicitante añadió una respuesta a tu ticket.'],
  } },
  'ticket.waiting_on_you': { recipient: 'requester', messages: {
    'en-US': ['Ticket waiting on you', 'Open the ticket to see what the service desk needs from you.'],
    'es-US': ['Tu ticket espera una respuesta', 'Abre el ticket para ver qué información necesita el equipo de soporte.'],
  } },
  'ticket.resolved': { recipient: 'requester', messages: {
    'en-US': ['Ticket resolved', 'Open the ticket to review the resolution or reopen it if you still need help.'],
    'es-US': ['Ticket resuelto', 'Abre el ticket para revisar la solución o volver a abrirlo si aún necesitas ayuda.'],
  } },
};

async function defaultPortalMessage(ctx: CoreContext, workId: string, event: NotificationEvent, recipientId: string) {
  const notice = defaultPortalNotices[event];
  if (!notice) return null;
  const reader = await notificationReader(ctx, recipientId);
  const work = await readableNotificationWork(reader, workId);
  if (notice.recipient === 'requester' && work.requester_id !== recipientId) return null;
  if (notice.recipient === 'assignee' && !workDepartmentStaff(reader.principal, work)) return null;
  const preference = await recipientPreference(reader, { event, channel: 'portal', mandatory: 0 });
  const message = notice.messages[preference.language];
  return preference.enabled && message ? { subject: message[0], body: message[1].replace('{workId}', workId) } : null;
}

async function enqueueDefaultPortal(ctx: CoreContext, work: WorkRecord, input: WorkNotification) {
  const { event, sourceId } = input;
  const notice = defaultPortalNotices[event];
  if (!notice) return [];
  const recipients = new Set<string>();
  if (notice.recipient === 'requester') recipients.add(work.requester_id);
  if ((input.event === 'ticket.assigned' || input.event === 'ticket.requester_reply') && input.assigneeId)
    recipients.add(input.assigneeId);
  if (input.event === 'ticket.assigned' && input.groupId) {
    for (const member of await notificationGroupMembers(ctx, input.groupId)) recipients.add(member);
  }
  if (!recipients.size) return [];
  try {
    await assertAdoptionEffectAllowed(ctx, { resource: work.id, action: 'notification.send' });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return [];
  }
  const statements = [], deliveries = [], workspaceId = ctx.principal.workspaceId, createdAt = now();
  for (const recipientId of recipients) {
    try {
      if (!await defaultPortalMessage(ctx, work.id, event, recipientId)) continue;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      continue;
    }
    const deliveryId = id();
    // Empty rule/template IDs are reserved: configured IDs are nonempty. Including the event
    // in the source distinguishes different notices emitted by the same ticket mutation.
    statements.push(ctx.env.DB.prepare(`
      INSERT INTO notification_deliveries VALUES (?, ?, ?, ?, '', 0, '', 0, ?, ?, 'portal', ?, 0, 'available', ?)
      ON CONFLICT(workspace_id,work_id,rule_id,source_id,recipient_id,is_test) DO NOTHING
    `).bind(deliveryId,workspaceId,work.id,work.revision,recipientId,event,`${event}:${sourceId}`,createdAt));
    deliveries.push({ id: deliveryId, recipientId, state: 'available' });
  }
  if (!statements.length) return [];
  const saved = await ctx.env.DB.batch(statements);
  return deliveries.filter((_, index) => saved[index].meta.changes);
}

async function consentOwner(ctx:CoreContext,rule:NotificationRule) {
  assert(rule.enabled&&rule.consented_by,'notification_consent_required',403);
  const owner=await notificationReader(ctx,rule.consented_by);
  await notificationOwner(owner);
  return owner;
}
async function deliveryAllowed(ctx:CoreContext,rule:NotificationRule,workId:string,recipientId:string,isTest=false) {
  const owner=await consentOwner(ctx,rule),work=await readableNotificationWork(owner,workId);
  assert(await ruleMatches(owner,rule,work),'notification_condition_changed',403);
  const reader=await notificationReader(ctx,recipientId);
  const readable=await readableNotificationWork(reader,workId,rule.event==='approval.requested');
  if(isTest)assert(recipientId===rule.consented_by,'notification_test_owner_changed',403);
  else assert((await ruleRecipients(owner,rule,work)).has(recipientId),'notification_recipient_changed',403);
  const preference=await recipientPreference(reader,rule);
  assert(isTest||preference.enabled,'notification_unsubscribed',403);
  const settings=await ctx.env.DB.prepare('SELECT settings_json FROM workspace_settings WHERE workspace_id=?').bind(ctx.principal.workspaceId).first<{settings_json:string}>();
  assert(!JSON.parse(settings?.settings_json??'{}').executionHeld,'execution_held',403);
  await assertAdoptionEffectAllowed(owner,{resource:workId,action:'notification.send'});
  if(rule.channel==='email')assert(await ctx.env.DB.prepare("SELECT 1 FROM connections WHERE workspace_id=? AND id=? AND revision=? AND status='active' AND provider='sendgrid' AND secret_ciphertext IS NOT NULL").bind(ctx.principal.workspaceId,rule.connection_id,rule.connection_revision).first(),'connection_changed',403);
  if(rule.channel==='email')await validatedNotificationSender(ctx,rule.connection_id!,rule.connection_revision??undefined);
  return {owner,reader,work:readable,language:preference.language};
}
async function enqueueRule(ctx:CoreContext,rule:NotificationRule,input:{workId:string;sourceId:string;isTest?:boolean;testRecipient?:string}) {
  const owner=await consentOwner(ctx,rule),work=await readableNotificationWork(owner,input.workId);
  if(!await ruleMatches(owner,rule,work))return [];
  const recipients=input.isTest?new Set([input.testRecipient!]):await ruleRecipients(owner,rule,work),results=[];
  for(const recipientId of recipients) {
    try {
      const permission=await deliveryAllowed(ctx,rule,input.workId,recipientId,input.isTest);
      const template=await ctx.env.DB.prepare(latestTemplateSql+' AND t.id=?').bind(ctx.principal.workspaceId,rule.template_id).first<NotificationTemplate>();
      assert(template,'notification_template_missing',409);
      assert(input.isTest||template.language===permission.language,'notification_language_unavailable',409);
      await renderNotification(permission.reader,template,permission.work);
      const deliveryId=id(),t=now(),w=ctx.principal.workspaceId;
      const insert=ctx.env.DB.prepare(`INSERT OR IGNORE INTO notification_deliveries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(deliveryId,w,input.workId,work.revision,rule.id,rule.revision,template.id,template.revision,recipientId,rule.event,rule.channel,input.sourceId,Number(Boolean(input.isTest)),rule.channel==='portal'?'available':'queued',t);
      const statements=[insert];
      if(rule.channel==='email')statements.push(ctx.env.DB.prepare("INSERT OR IGNORE INTO execution_outbox SELECT id,workspace_id,work_id,'',recipient_id,?,?,'queued',NULL,'notification-rule:'||id,?,? FROM notification_deliveries WHERE id=? AND workspace_id=?").bind(rule.connection_id,rule.consented_by,t,t,deliveryId,w));
      const [saved]=await ctx.env.DB.batch(statements);
      if(saved.meta.changes)results.push({id:deliveryId,recipientId,state:rule.channel==='portal'?'available':'queued'});
    } catch(error) {
      // A recipient without current rights receives nothing; operational failures must remain visible.
      if(!(error instanceof ApiError))throw error;
      results.push({recipientId,state:'blocked',reason:error.code});
    }
  }
  return results;
}
/** Internal event port: call only after a real public work or approval mutation has committed. No HTTP event fabrication door. */
export async function emitNotificationEvent(ctx:CoreContext,input:WorkNotification) {
  await currentWorkPrincipal(ctx);
  const work=await readableNotificationWork(ctx,input.workId);
  const event=eventValue(input.event),sourceId=requiredString(input.sourceId,'sourceId',1000);
  const rules=(await ctx.env.DB.prepare(latestRuleSql+' AND r.enabled=1 AND r.event=? ORDER BY r.id').bind(ctx.principal.workspaceId,event).all<NotificationRule>()).results;
  const deliveries=[];
  for(const rule of rules) {
    try { deliveries.push(...await enqueueRule(ctx,rule,{workId:input.workId,sourceId})); }
    catch(error) { if(!(error instanceof ApiError))throw error; deliveries.push({ruleId:rule.id,state:'blocked',reason:error.code}); }
  }
  deliveries.push(...await enqueueDefaultPortal(ctx,work,{...input,sourceId}));
  return {deliveries};
}
/** Re-evaluated immediately before each actual email effect and on every portal inbox read. */
export async function notificationRuleMessage(ctx:CoreContext,outboxId:string) {
  const delivery=await ctx.env.DB.prepare('SELECT * FROM notification_deliveries WHERE workspace_id=? AND id=?').bind(ctx.principal.workspaceId,outboxId).first<NotificationDelivery>();
  if(!delivery)return null;
  const rule=await ctx.env.DB.prepare(latestRuleSql+' AND r.id=?').bind(ctx.principal.workspaceId,delivery.rule_id).first<NotificationRule>();
  assert(rule&&rule.revision===delivery.rule_revision&&rule.channel===delivery.channel,'notification_rule_changed',403);
  const permission=await deliveryAllowed(ctx,rule,delivery.work_id,delivery.recipient_id,Boolean(delivery.is_test));
  assert(permission.work.revision===delivery.work_revision,'notification_record_changed',403);
  const template=await ctx.env.DB.prepare('SELECT * FROM notification_templates WHERE workspace_id=? AND id=? AND revision=?').bind(ctx.principal.workspaceId,delivery.template_id,delivery.template_revision).first<NotificationTemplate>();
  assert(template,'notification_template_missing',403);
  assert(delivery.is_test||template.language===permission.language,'notification_language_unavailable',403);
  return {...await brandedNotification(ctx,await renderNotification(permission.reader,template,permission.work),rule.connection_id),connectionRevision:rule.connection_revision};
}
export async function previewNotificationTemplate(ctx:CoreContext,templateId:string,b:Record<string,unknown>) {
  await notificationOwner(ctx);
  const work=await readableNotificationWork(ctx,requiredString(b.workId,'workId',200)),template=await ctx.env.DB.prepare(latestTemplateSql+' AND t.id=?').bind(ctx.principal.workspaceId,templateId).first<NotificationTemplate>();
  assert(template,'notification_template_missing',404);
  return brandedNotification(ctx,await renderNotification(ctx,template,work),null);
}
export async function testNotificationRule(ctx:CoreContext,ruleId:string,b:Record<string,unknown>) {
  await notificationOwner(ctx);
  assert(b.consent===true,'notification_test_consent',422);
  const reason=requiredString(b.reason,'reason',500),key=requiredString(b.idempotencyKey,'idempotencyKey',160),workId=requiredString(b.workId,'workId',200);
  const rule=await ctx.env.DB.prepare(latestRuleSql+' AND r.id=?').bind(ctx.principal.workspaceId,ruleId).first<NotificationRule>();
  assert(rule,'notification_rule_missing',404);
  assert(rule.consented_by===ctx.principal.userId,'notification_test_owner_changed',403);
  const sourceId='test:'+key;
  const prior=await ctx.env.DB.prepare('SELECT work_id FROM notification_deliveries WHERE workspace_id=? AND rule_id=? AND source_id=? AND is_test=1').bind(ctx.principal.workspaceId,ruleId,sourceId).first<{work_id:string}>();
  assert(!prior||prior.work_id===workId,'idempotency_conflict',409);
  const deliveries=await enqueueRule(ctx,rule,{workId,sourceId,isTest:true,testRecipient:ctx.principal.userId});
  await ctx.env.DB.prepare('INSERT INTO audit_events VALUES(?,?,?,?,?,?,?)').bind(id(),ctx.principal.workspaceId,ctx.principal.userId,'notification.test_requested',ruleId,JSON.stringify({workId,revision:rule.revision,channel:rule.channel,reason}),now()).run();
  return {deliveries};
}
export async function notificationInbox(ctx:CoreContext) {
  await currentWorkPrincipal(ctx);
  // Read each built-in notice together with the configured deliveries for the same event.
  // A stale rule or ticket revision still fences the configured text; the generic notice can survive it.
  const rows = (await ctx.env.DB.prepare(`
    SELECT d.*, CASE WHEN d.rule_id='' THEN (
      SELECT json_group_array(r.id ORDER BY r.created_at DESC, r.id DESC) FROM notification_deliveries r
      WHERE r.workspace_id=d.workspace_id AND r.work_id=d.work_id AND r.recipient_id=d.recipient_id
        AND r.rule_id<>'' AND r.is_test=0 AND r.channel='portal' AND r.state='available'
        AND r.event=d.event AND r.source_id=substr(d.source_id, length(d.event) + 2)
    ) ELSE '[]' END AS configured_ids
    FROM notification_deliveries d
    WHERE d.workspace_id=? AND d.recipient_id=? AND d.channel='portal' AND d.state='available'
      AND (d.rule_id='' OR d.is_test=1 OR NOT EXISTS (
        SELECT 1 FROM notification_deliveries b
        WHERE b.workspace_id=d.workspace_id AND b.work_id=d.work_id AND b.recipient_id=d.recipient_id
          AND b.rule_id='' AND b.is_test=0 AND b.channel='portal' AND b.state='available'
          AND b.event=d.event AND b.source_id=d.event || ':' || d.source_id
      ))
    ORDER BY d.created_at DESC, d.id DESC LIMIT 100
  `).bind(ctx.principal.workspaceId,ctx.principal.userId).all<NotificationDelivery & {configured_ids:string}>()).results;
  const items = [];
  for (const row of rows) {
    const url = row.event === 'approval.requested' ? '/app#/decisions' : `/app#/work/${encodeURIComponent(row.work_id)}`;
    const item = { workId: row.work_id, event: row.event, url, state: row.state, createdAt: row.created_at };
    let configured = false;
    const ids: string[] = row.rule_id ? [row.id] : JSON.parse(row.configured_ids);
    for (const deliveryId of ids) {
      try {
        const rendered = await notificationRuleMessage(ctx, deliveryId);
        if (!rendered) continue;
        items.push({ ...item, id: deliveryId, subject: rendered.subject, body: rendered.body });
        configured = true;
      } catch (error) { if (!(error instanceof ApiError)) throw error; }
    }
    if (row.rule_id || configured) continue;
    try {
      await assertAdoptionEffectAllowed(ctx, { resource: row.work_id, action: 'notification.send' });
      const rendered = await defaultPortalMessage(ctx, row.work_id, row.event, row.recipient_id);
      if (rendered) items.push({ ...item, id: row.id, ...rendered });
    } catch (error) { if (!(error instanceof ApiError)) throw error; }
  }
  const workflow = await workflowPortalNotices(ctx);
  return {items: [...items, ...workflow].sort((a,b) => b.createdAt.localeCompare(a.createdAt)).slice(0,100)};
}
