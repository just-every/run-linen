import { ApiError, now } from "../../platform/http";
import type { Role } from "../../platform/types";
import { operator, type WorkContext } from "./core";
import { departmentStaffSql } from "./department-spaces";
import { currentWorkPrincipal } from "./identity";
import { assertKnowledgeArticleSources } from "./knowledge-draft-sources";
import { departmentStaffPrincipal } from "./scope";

export interface ArticleScope {
  id: string;
  revision: number;
  department_id: string | null;
  scope: "employees" | "operators" | "hr";
}

// Same reader predicate for article results and direct file URLs.
export const readableKnowledgeSql = `workspace_id=? AND reviewed_at IS NOT NULL AND expires_at>?
  AND (scope='employees' OR (scope='operators' AND ?=1) OR (scope='hr' AND ?=1))
  AND (scope='employees' OR department_id IS NULL OR EXISTS(
    SELECT 1 FROM memberships m WHERE m.workspace_id=work_knowledge.workspace_id AND m.user_id=? AND m.active=1
      AND ${departmentStaffSql("work_knowledge", "m")}))`;

export function readableKnowledgeBindings(ctx: WorkContext) {
  const p = ctx.principal;
  return [p.workspaceId, now(), Number(operator(p)), Number(p.roles.includes("hr") || p.roles.includes("owner")), p.userId];
}

export const articleEditorRoles = (scope: ArticleScope["scope"]): Role[] =>
  scope === "hr" ? ["owner", "hr"] : ["owner", "operator"];

export function canEditArticle(ctx: WorkContext, article: ArticleScope) {
  return articleEditorRoles(article.scope).some(role => ctx.principal.roles.includes(role)) &&
    departmentStaffPrincipal(ctx.principal, article.department_id);
}

export async function assertReadableArticle(ctx: WorkContext, articleId: string) {
  await currentWorkPrincipal(ctx);
  const article = await ctx.env.DB.prepare(
    `SELECT id,revision,scope,department_id FROM work_knowledge WHERE ${readableKnowledgeSql} AND id=?`,
  ).bind(...readableKnowledgeBindings(ctx), articleId).first<ArticleScope>();
  if (!article || (article.scope !== "employees" && !departmentStaffPrincipal(ctx.principal, article.department_id)))
    throw new ApiError(404, "not_found", "Current reviewed article inaccessible or expired");
  await assertKnowledgeArticleSources(ctx, articleId);
  return article;
}
