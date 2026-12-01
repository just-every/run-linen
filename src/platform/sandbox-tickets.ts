import type {Context} from 'hono';
import {notificationConditions, ruleDto} from '../features/execution/notification-rules';
import {fillNotification, notificationConditionsMatch} from '../features/execution/notification-render';
import {languageValue, latestRuleSql, latestTemplateSql, type NotificationRule, type NotificationTemplate} from '../features/execution/notification-schema';
import {ApiError, auditStatement, now, requiredString} from './http';
import type {AppEnv} from './types';

type C = Context<AppEnv>;
type Scenario = {id:string;revision:number;name:string;steps_json:string};
type PortalRule = Pick<NotificationRule,'id'|'revision'|'name'|'conditions_json'|'enabled'|'mandatory'> & {
 template:Pick<NotificationTemplate,'id'|'revision'|'name'|'language'|'subject'|'body'>;
};
export type TicketConfiguration = {scenarios:Scenario[];portalRules:PortalRule[]};

const requesterSelector = '[{"type":"field","value":"requester"}]';
const publicUpdateRules = latestRuleSql + ` AND r.channel='portal' AND r.event='ticket.public_update'
 AND r.recipients_json=?`;
const workspaceReplies = `SELECT id,revision,name,steps_json FROM work_scenarios
 WHERE workspace_id=? AND scope='workspace' AND group_id IS NULL
 AND json_type(steps_json,'$.message.body')='text' AND json_extract(steps_json,'$.message.visibility')='public'
 AND NOT EXISTS(SELECT 1 FROM json_each(steps_json) WHERE key<>'message')
 AND NOT EXISTS(SELECT 1 FROM json_each(steps_json,'$.message') WHERE key NOT IN ('visibility','body'))`;

export function ticketConfiguration(snapshot:string|null):TicketConfiguration {
 return snapshot===null?{scenarios:[],portalRules:[]}:JSON.parse(snapshot);
}
export async function readTicketConfiguration(c:C):Promise<TicketConfiguration> {
 const db=c.env.DB,ws=c.get('principal').workspaceId;
 const [scenarios,rules,templates]=await Promise.all([
  db.prepare(workspaceReplies+' ORDER BY id').bind(ws).all<Scenario>(),
  db.prepare(publicUpdateRules+' ORDER BY r.id').bind(ws,requesterSelector).all<NotificationRule>(),
  db.prepare(latestTemplateSql).bind(ws).all<NotificationTemplate>(),
 ]);
 const byId=new Map(templates.results.map(({id,revision,name,language,subject,body})=>[id,{id,revision,name,language,subject,body}]));
 const portalRules=rules.results.flatMap(({id,revision,name,conditions_json,enabled,mandatory,template_id})=>{
  const template=byId.get(template_id);
  return template?[{id,revision,name,conditions_json,enabled,mandatory,template}]:[];
 });
 return {scenarios:scenarios.results,portalRules};
}

function scenarioReply(scenario:Scenario):string {
 return JSON.parse(scenario.steps_json).message.body;
}
function findEntry<T extends {id:string}>(entries:T[],id:unknown):T {
 const entry=entries.find(entry=>entry.id===id);
 if(!entry)throw new ApiError(404,'sandbox_ticket_configuration','Choose an available workspace public-reply scenario or requester portal rule');
 return entry;
}
function sameConditions(before:Record<string,string>,after:Record<string,string>) {
 return Object.keys(before).length===Object.keys(after).length&&Object.entries(before).every(([key,value])=>after[key]===value);
}
export async function editTicketConfiguration(c:C,draft:TicketConfiguration,family:'scenario'|'portal-rule',id:string,body:Record<string,unknown>) {
 if(family==='scenario') {
  const scenario=findEntry(draft.scenarios,id);
  scenario.name=requiredString(body.name,'scenario name',120);
  const reply=requiredString(body.reply,'public reply',10000);
  if(reply!==scenarioReply(scenario))scenario.steps_json=JSON.stringify({message:{visibility:'public',body:reply}});
 } else {
  const rule=findEntry(draft.portalRules,id);
  rule.name=requiredString(body.name,'rule name',120);
  if(typeof body.enabled!=='boolean')throw new ApiError(422,'notification_flags','Choose whether the portal rule is enabled');
  rule.enabled=Number(body.enabled);
  const conditions=await notificationConditions({env:c.env,principal:c.get('principal')},body.conditions);
  if(!sameConditions(JSON.parse(rule.conditions_json),conditions))rule.conditions_json=JSON.stringify(conditions);
 }
}

export async function rehearseTicket(c:C,draft:TicketConfiguration,body:Record<string,unknown>) {
 const scenario=findEntry(draft.scenarios,body.scenarioId),rule=findEntry(draft.portalRules,body.ruleId);
 const sample=await notificationConditions({env:c.env,principal:c.get('principal')},body.sample);
 const language=languageValue(body.language);
 const facts={kind:'request',state:'open',...sample};
 const notice=rule.enabled&&notificationConditionsMatch(JSON.parse(rule.conditions_json),facts);
 const preview={reply:scenarioReply(scenario),notification:null as {subject:string;body:string}|null,reason:''};
 if(!notice)preview.reason=rule.enabled?'The sample ticket does not match the portal rule.':'The portal rule is disabled.';
 else if(rule.template.language!==language)preview.reason=`The template language (${rule.template.language}) does not match the sample requester’s preference (${language}).`;
 else if(`${rule.template.subject}\n${rule.template.body}`.includes('sla.due_at'))preview.reason='The sample requester cannot see the SLA deadline required by this template.';
 else preview.notification=fillNotification(rule.template,{
  'ticket.number':'SAMPLE-1','ticket.title':'Sample ticket','ticket.state':facts.state,
  'ticket.url':'/app#/work/SAMPLE-1','requester.first_name':'Sam',
 });
 return preview;
}

function ticketChanges(before:TicketConfiguration,after:TicketConfiguration) {
 return {
  scenarios:after.scenarios.flatMap(next=>{
   const original=findEntry(before.scenarios,next.id);
   return original.name===next.name&&scenarioReply(original)===scenarioReply(next)?[]:[{original,next}];
  }),
  portalRules:after.portalRules.flatMap(next=>{
   const original=findEntry(before.portalRules,next.id);
   const conditionsChanged=!sameConditions(JSON.parse(original.conditions_json),JSON.parse(next.conditions_json));
   if(!conditionsChanged&&original.name===next.name&&original.enabled===next.enabled)return [];
   return [{original,next:conditionsChanged?next:{...next,conditions_json:original.conditions_json}}];
  }),
 };
}
export function ticketDifferences(before:TicketConfiguration,after:TicketConfiguration) {
 const changes=ticketChanges(before,after);
 const diff=(family:string,entry:{id:string;name:string},field:string,before:unknown,after:unknown)=>
  JSON.stringify(before)===JSON.stringify(after)?[]:[{family,configurationId:entry.id,configurationName:entry.name,field,before,after}];
 return [
  ...changes.scenarios.flatMap(({original,next})=>[
   ...diff('ticket scenario',next,'name',original.name,next.name),
   ...diff('ticket scenario',next,'public reply',scenarioReply(original),scenarioReply(next)),
  ]),
  ...changes.portalRules.flatMap(({original,next})=>[
   ...diff('portal notification rule',next,'name',original.name,next.name),
   ...diff('portal notification rule',next,'conditions',JSON.parse(original.conditions_json),JSON.parse(next.conditions_json)),
   ...diff('portal notification rule',next,'enabled',Boolean(original.enabled),Boolean(next.enabled)),
  ]),
 ];
}
export function portalRuleReviews(before:TicketConfiguration,after:TicketConfiguration) {
 return ticketChanges(before,after).portalRules.map(({next:{id,name,enabled,mandatory,template}})=>({id,name,enabled,mandatory,template}));
}
export function rollbackTicketConfiguration(current:TicketConfiguration,before:TicketConfiguration,after:TicketConfiguration) {
 const draft=structuredClone(current),changes=ticketChanges(before,after);
 for(const [{original,next},entries] of [
  ...changes.scenarios.map(change=>[change,draft.scenarios] as const),
  ...changes.portalRules.map(change=>[change,draft.portalRules] as const),
 ]) {
  const live=entries.find(entry=>entry.id===next.id);
  if(!live||JSON.stringify(live)!==JSON.stringify({...next,revision:original.revision+1}))
   throw new ApiError(409,'production_changed','Later ticket configuration changes prevent this rollback');
  Object.assign(live,{...original,revision:live.revision});
 }
 return draft;
}

export function ticketConfigurationGuards(c:C,before:TicketConfiguration,after:TicketConfiguration) {
 const db=c.env.DB,ws=c.get('principal').workspaceId,changes=ticketChanges(before,after);
 const guard=(select:string,...args:(string|number)[])=>db.prepare(
  `INSERT INTO platform_auth_guard(ok) SELECT CASE WHEN EXISTS(${select}) THEN 1 ELSE 0 END`
 ).bind(...args);
 const statements:D1PreparedStatement[]=[];
 for(const {original} of changes.scenarios) {
  statements.push(guard(workspaceReplies+' AND id=? AND revision=? AND name=? AND steps_json=?',ws,original.id,original.revision,original.name,original.steps_json));
 }
 for(const {original,next} of changes.portalRules) {
  const template=original.template;
  statements.push(guard(publicUpdateRules+' AND r.id=? AND r.revision=? AND r.template_id=? AND r.name=? AND r.conditions_json=? AND r.enabled=? AND r.mandatory=?',
   ws,requesterSelector,original.id,original.revision,template.id,original.name,original.conditions_json,original.enabled,original.mandatory));
  statements.push(guard(latestTemplateSql+' AND t.id=? AND t.revision=? AND t.name=? AND t.language=? AND t.subject=? AND t.body=?',
   ws,template.id,template.revision,template.name,template.language,template.subject,template.body));
  const {departmentId,groupId}=JSON.parse(next.conditions_json);
  if(departmentId)statements.push(guard('SELECT 1 FROM work_departments WHERE workspace_id=? AND id=? AND active=1',ws,departmentId));
  if(groupId)statements.push(guard('SELECT 1 FROM work_groups WHERE workspace_id=? AND id=?',ws,groupId));
 }
 return statements;
}

export async function promoteTicketConfiguration(c:C,before:TicketConfiguration,after:TicketConfiguration,packageId:string) {
 const db=c.env.DB,{workspaceId:ws,userId}=c.get('principal'),changes=ticketChanges(before,after);
 const statements=ticketConfigurationGuards(c,before,after);
 for(const {original,next} of changes.scenarios) {
  statements.push(db.prepare('UPDATE work_scenarios SET name=?,steps_json=?,revision=revision+1 WHERE workspace_id=? AND id=? AND revision=?')
   .bind(next.name,next.steps_json,ws,original.id,original.revision));
 }
 for(const {original,next} of changes.portalRules) {
  const prior=await db.prepare(latestRuleSql+' AND r.id=? AND r.revision=?').bind(ws,original.id,original.revision).first<NotificationRule>();
  if(!prior)throw new ApiError(409,'production_changed','The portal notification rule changed. Create and review a fresh sandbox.');
  const applied:NotificationRule={...prior,name:next.name,conditions_json:next.conditions_json,enabled:next.enabled,
   revision:prior.revision+1,consented_by:next.enabled?userId:null,actor_id:userId,created_at:now()};
  statements.push(db.prepare(`INSERT INTO notification_rules(workspace_id,id,revision,name,event,conditions_json,recipients_json,
   template_id,channel,connection_id,connection_revision,mandatory,enabled,consented_by,actor_id,created_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(ws,applied.id,applied.revision,applied.name,applied.event,applied.conditions_json,applied.recipients_json,
    applied.template_id,applied.channel,applied.connection_id,applied.connection_revision,applied.mandatory,applied.enabled,applied.consented_by,userId,applied.created_at));
  statements.push(auditStatement(c,'notification.rule_changed',applied.id,{
   before:ruleDto(prior),after:ruleDto(applied),reason:'Applied separately reviewed sandbox configuration',packageId,
  }));
 }
 return statements;
}
