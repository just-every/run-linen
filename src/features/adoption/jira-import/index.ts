import type { Hono } from 'hono';
import type { AppEnv } from '../../../platform/types';
import { requestContext } from '../freshservice-import/context';
import { registerSavedTicketImportRoutes } from '../saved-ticket-import';
import { parseJira } from './format';
import { jiraMapping, MAPPING_VERSION } from './mapping';

const base = '/adoption/jira-imports';

export function registerJiraImportRoutes(parent: Hono<AppEnv>) {
  registerSavedTicketImportRoutes(parent, {
    base, namespacePrefix: 'jira', mappingVersion: MAPPING_VERSION, parse: parseJira, map: jiraMapping,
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
  });
  parent.get(base, async c => {
    const context = await requestContext(c, 'jira');
    const guard = context.authorization.predicate('read', context.destination);
    const jobs = await c.env.DB.prepare(`SELECT id,state,checkpoint,total FROM ik_jobs
      WHERE destination=? AND principal_id=? AND namespace LIKE 'jira:%' AND (${guard.sql})
      ORDER BY rowid DESC LIMIT 100`)
      .bind(context.destination, context.authorization.principalId, ...guard.params ?? []).all();
    c.header('Cache-Control', 'private, no-store');
    return c.json({ jobs: jobs.results });
  });
}
