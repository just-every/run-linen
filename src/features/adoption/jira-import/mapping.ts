import { canonicalJson, sha256, type ImportMapping } from '../../../modules/import-kit/src/d1/index';
import { stableId } from '../freshservice-import/format';
import { emptyRelated } from '../freshservice-import/targets';
import type { parseJira } from './format';

export const MAPPING_VERSION = 'linen-jira-files-v1';

export function jiraMapping(parsed: ReturnType<typeof parseJira>, destination: string, namespace: string): ImportMapping {
  return {
    version: MAPPING_VERSION,
    map(record) {
      const issue = parsed.issues.get(record.sourceId)!;
      const workId = stableId(destination, namespace, issue.id);
      const historicalAuthor = (accountId: string) => stableId(namespace, 'jira-author', accountId);
      const requester = issue.reporter ? historicalAuthor(issue.reporter.accountId) : stableId(workId, 'unknown-jira-reporter');
      const labels: Record<string, string> = {};
      const message = (id: string, authorId: string, label: string | undefined, visibility: string, body: string, at: string) => {
        const sourceKey = `jira:${id}`;
        if (label) labels[sourceKey] = label;
        return { id: stableId(workId, sourceKey), workspace_id: destination, work_id: workId,
          author_id: authorId, visibility, body, source_key: sourceKey, created_at: at };
      };
      const messages = issue.comments.map(comment => message(`comment:${comment.id}`, historicalAuthor(comment.author.accountId),
        comment.author.label, comment.visibility, comment.body, comment.created));
      if (issue.description) messages.push(message('description', requester, issue.reporter?.label, 'private', issue.description, issue.created));
      messages.sort((a, b) => a.id.localeCompare(b.id));
      const identities = [...new Set([requester, ...messages.map(m => m.author_id),
        ...[issue.reporter, ...issue.comments.map(c => c.author)].flatMap(person =>
          person ? [person.accountId, person.label, person.email ?? ''].filter(Boolean) : []),
      ].flatMap(value => [value, value.trim().toLowerCase()]))].map(sha256).sort();
      const work = {
        id: workId, workspace_id: destination, requester_id: requester, beneficiary_id: requester,
        kind: issue.kind === 'Incident' ? 'incident' : 'request', title: issue.title, state: 'paused', sensitivity: 'restricted',
        assignee_id: null, impact: 'individual', revision: 1, created_at: issue.created, updated_at: issue.updated,
        closed_at: null, paused_at: issue.updated, paused_ms: 0, response_at: null, resolution_at: null,
        context_json: canonicalJson({ importedFrom: 'jira', sourceIssueKey: issue.key, sourceIssueId: issue.id,
          sourceStatus: issue.status, sourceIssueType: issue.kind, historyOnly: true,
          jiraReporter: issue.reporter?.label ?? null, jiraMessageAuthors: labels }),
        dedup_key: `jira:${namespace}:${issue.id}`, request_hash: null, pending_person_id: null,
        merged_into: null, split_from: null, parent_id: null,
      };
      return { effects: [{ targetKind: 'work', targetId: workId, value: { work, messages, related: emptyRelated(), identities } }], unmapped: issue.omissions };
    },
  };
}
