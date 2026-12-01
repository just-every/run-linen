import type { Hono } from 'hono';
import { readD1ImportJob } from '../../../modules/import-kit/src/d1/index';
import type { AppEnv } from '../../../platform/types';
import { jobContext, requestContext } from '../freshservice-import/context';
import { registerSavedTicketImportRoutes } from '../saved-ticket-import';
import { jiraImporter } from '../lightweight-import/jira';
import { parseJira } from './format';
import { jiraMapping, MAPPING_VERSION } from './mapping';

const base = '/adoption/jira-imports';

export function registerJiraImportRoutes(parent: Hono<AppEnv>) {
  registerSavedTicketImportRoutes(parent, {
    base, namespacePrefix: 'jira', mappingVersion: MAPPING_VERSION, parse: parseJira, map: jiraMapping,
    inspectTextForErasure: true,
    preview(parsed) {
      const issues = [...parsed.issues.values()];
      const comments = issues.flatMap(issue => issue.comments);
      return {
        issueKeys: Object.fromEntries(issues.map(issue => [issue.id, issue.key])),
        jiraCounts: { issues: issues.length, publicComments: comments.filter(c => c.visibility === 'public').length,
          privateComments: comments.filter(c => c.visibility === 'private').length, omittedComments: parsed.omittedComments },
        omissions: [
          'Only the saved issues and comment pages supplied here are covered. Jira issue descriptions are kept as private notes.',
          'Attachments, detailed field and status history, issue links, request types, SLA history, approvals, assets and knowledge are outside this import.',
          'Issues become paused, restricted history. Source identities create no accounts or grants, and import starts no workflows or notifications.',
        ],
      };
    },
  }, jiraImporter);
  parent.get(base, async c => {
    const context = await requestContext(c, 'jira');
    const guard = context.authorization.predicate('read', context.destination);
    const jobs = await c.env.DB.prepare(`SELECT id,state,checkpoint,total FROM ik_jobs
      WHERE destination=? AND principal_id=? AND namespace LIKE 'jira:%' AND mapping_version=? AND (${guard.sql})
      ORDER BY state IN ('queued','applying') DESC, rowid DESC LIMIT 100`)
      .bind(context.destination, context.authorization.principalId, MAPPING_VERSION, ...guard.params ?? []).all();
    c.header('Cache-Control', 'private, no-store');
    return c.json({ jobs: jobs.results });
  });
  parent.get(`${base}/:id/tickets`, async c => {
    c.header('Cache-Control', 'private, no-store');
    const id = c.req.param('id');
    const context = await jobContext(c, id, 'jira');
    await readD1ImportJob(id, { ...context, mappingVersion: MAPPING_VERSION });
    const guard = context.authorization.predicate('read', context.destination);
    const tickets = await c.env.DB.prepare(`SELECT w.id, json_extract(w.context_json,'$.sourceIssueKey') AS issueKey
      FROM ik_d1_entries e JOIN ik_provenance p ON p.job_id=e.owner_job_id AND p.source_identity=e.source_identity
        AND p.target_kind='work' AND p.reversed=0
      JOIN work_records w ON w.workspace_id=p.destination AND w.id=p.target_id
      WHERE e.job_id=? AND w.workspace_id=? AND json_extract(w.context_json,'$.importedFrom')='jira'
        AND (${guard.sql})
      ORDER BY e.ordinal`)
      .bind(id, context.destination, ...guard.params ?? []).all<{ id: string; issueKey: string }>();
    return c.json({ tickets: tickets.results });
  });
}
