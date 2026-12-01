import type { WorkContext } from './core';
import { departmentReportScope } from './department-report-scope';
import { reportReader } from './report-data';
import { surveyPrivacySql } from './satisfaction';

interface Counts {
  dimension: 'group' | 'agent';
  id: string | null;
  name: string | null;
  invitations: number;
  responses: number;
  satisfied: number;
}

export async function satisfactionReport(ctx: WorkContext) {
  await reportReader(ctx);
  const { workspaceId, userId } = ctx.principal;
  const scope = departmentReportScope(ctx);
  // Filter the invitation population before computing either measure.
  const eligible = `WITH eligible AS (
    SELECT s.* FROM work_satisfaction_surveys s
    JOIN work_records w ON w.workspace_id=s.workspace_id AND w.id=s.work_id
    WHERE s.workspace_id=? AND ${surveyPrivacySql} AND ${scope.sql}
      AND EXISTS(SELECT 1 FROM memberships reader, json_each(reader.roles_json) role
        WHERE reader.workspace_id=s.workspace_id AND reader.user_id=? AND reader.active=1
          AND role.value IN ('owner','operator','auditor'))
  )`;
  const measures = `COUNT(*) invitations,COUNT(rating) responses,COUNT(CASE WHEN rating='satisfied' THEN 1 END) satisfied`;
  const bindings = [workspaceId, ...scope.bindings, userId];
  const [counts, comments] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(`${eligible}
      SELECT 'group' dimension,s.group_id id,g.name,${measures}
      FROM eligible s LEFT JOIN work_groups g ON g.workspace_id=s.workspace_id AND g.id=s.group_id
      GROUP BY s.group_id,g.name
      UNION ALL
      SELECT 'agent' dimension,s.agent_id id,u.name,${measures}
      FROM eligible s LEFT JOIN memberships m ON m.workspace_id=s.workspace_id AND m.user_id=s.agent_id
      LEFT JOIN users u ON u.id=m.user_id
      GROUP BY s.agent_id,u.name
      ORDER BY dimension,name,id`).bind(...bindings),
    ctx.env.DB.prepare(`${eligible}
      SELECT rating,comment FROM eligible WHERE comment IS NOT NULL
      ORDER BY responded_at DESC,work_id LIMIT 50`).bind(...bindings),
  ]);
  const rows = (counts.results as Counts[]).map(({ dimension, id, name, invitations, responses, satisfied }) => ({
    dimension, id, name, invitations, responses, satisfied, responseRate: responses / invitations,
  }));
  return {
    byGroup: rows.filter(row => row.dimension === 'group'),
    byAgent: rows.filter(row => row.dimension === 'agent'),
    recentComments: comments.results,
  };
}
