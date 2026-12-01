import { ApiError, id, now } from "../../platform/http";
import { articleEditorRoles, assertReadableArticle, canEditArticle, type ArticleScope } from "./article-access";
import type { WorkContext } from "./core";
import { departmentStaffSql } from "./department-spaces";
import { currentWorkPrincipal } from "./identity";
import { assertKnowledgeArticleSources } from "./knowledge-draft-sources";
import { safeFileName } from "./mail-attachment";

export const maxArticleAttachmentBytes = 20 * 1024 * 1024;
const notFound = () => new ApiError(404, "not_found", "Article attachment unavailable");
export const articleAttachmentKey = (workspaceId: string, articleId: string, attachmentId: string) =>
  `${workspaceId}/knowledge/${articleId}/${attachmentId}`;
export const articleAttachmentName = (name: string) =>
  safeFileName(name).trim().replace(/[\uD800-\uDFFF]/gu, "\uFFFD");

export async function attachToArticle(ctx: WorkContext, articleId: string, file: FormDataEntryValue | null) {
  await currentWorkPrincipal(ctx);
  const { workspaceId, userId } = ctx.principal;
  const article = await ctx.env.DB.prepare(
    "SELECT id,revision,scope,department_id FROM work_knowledge WHERE workspace_id=? AND id=? AND reviewed_at IS NOT NULL AND expires_at>?",
  ).bind(workspaceId, articleId, now()).first<ArticleScope>();
  if (!article || !canEditArticle(ctx, article)) throw notFound();
  await assertKnowledgeArticleSources(ctx, articleId);
  if (!file || typeof file === "string" || !file.name.trim() || !file.size || file.size > maxArticleAttachmentBytes)
    throw new ApiError(422, "attachment_size", "Choose a named file up to 20 MiB.");

  const attachmentId = id();
  const key = articleAttachmentKey(workspaceId, articleId, attachmentId);
  const name = articleAttachmentName(file.name);
  const editorRoles = articleEditorRoles(article.scope).filter(role => ctx.principal.roles.includes(role));
  const insert = ctx.env.DB.prepare(
    `INSERT INTO work_knowledge_attachments(workspace_id,article_id,id,name,size,created_at)
     SELECT workspace_id,id,?,?,?,? FROM work_knowledge
     WHERE workspace_id=? AND id=? AND revision=? AND expires_at>? AND EXISTS(
       SELECT 1 FROM memberships m WHERE m.workspace_id=work_knowledge.workspace_id AND m.user_id=? AND m.active=1
       AND ${departmentStaffSql("work_knowledge", "m")}
       AND EXISTS(SELECT 1 FROM json_each(m.roles_json) WHERE value IN (SELECT value FROM json_each(?))))`,
  );
  await ctx.env.ATTACHMENTS.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: "application/octet-stream" } });

  // If the write outcome is unknown, retain bytes unless the metadata read confirms it did not commit.
  let saved: boolean;
  try {
    await assertKnowledgeArticleSources(ctx, articleId);
    const at = now();
    saved = Boolean((await insert.bind(
      attachmentId, name, file.size, at, workspaceId, articleId, article.revision, at, userId, JSON.stringify(editorRoles),
    ).run()).meta.changes);
  } catch (error) {
    const savedRow = await attachmentRow(ctx, articleId, attachmentId);
    if (!savedRow) {
      await ctx.env.ATTACHMENTS.delete(key);
      throw error;
    }
    saved = true;
  }
  if (!saved) {
    await ctx.env.ATTACHMENTS.delete(key);
    throw new ApiError(409, "article_authority_changed", "Article or editor permissions changed. Reload and try again.");
  }
  return { id: attachmentId, name };
}

function attachmentRow(ctx: WorkContext, articleId: string, attachmentId: string) {
  return ctx.env.DB.prepare("SELECT name,size FROM work_knowledge_attachments WHERE workspace_id=? AND article_id=? AND id=?")
    .bind(ctx.principal.workspaceId, articleId, attachmentId).first<{ name: string; size: number }>();
}

export async function readArticleAttachment(ctx: WorkContext, articleId: string, attachmentId: string) {
  await assertReadableArticle(ctx, articleId);
  const row = await attachmentRow(ctx, articleId, attachmentId);
  if (!row) throw notFound();
  const blob = await ctx.env.ATTACHMENTS.get(articleAttachmentKey(ctx.principal.workspaceId, articleId, attachmentId));
  const article = await assertReadableArticle(ctx, articleId);
  if (!blob || blob.size !== row.size) throw new ApiError(503, "attachment_unavailable", "Attachment bytes unavailable");
  if (article.scope !== "employees") {
    await ctx.env.DB.prepare("INSERT INTO audit_events VALUES(?,?,?,?,?,?,?)")
      .bind(id(), ctx.principal.workspaceId, ctx.principal.userId, "work.knowledge_attachment_read", articleId,
        JSON.stringify({ attachmentId }), now()).run();
    await assertReadableArticle(ctx, articleId);
  }
  return { blob, name: row.name };
}

export function eraseArticleAttachmentStatements(db: D1Database, workspaceId: string, articleId: string) {
  return [
    db.prepare(`INSERT INTO adoption_deletions(id,workspace_id,object_key,state,attempts,created_at)
      SELECT lower(hex(randomblob(16))),workspace_id,? || id,'pending',0,? FROM work_knowledge_attachments
      WHERE workspace_id=? AND article_id=?
      ON CONFLICT(workspace_id,object_key) DO UPDATE SET state='pending'`)
      .bind(articleAttachmentKey(workspaceId, articleId, ""), now(), workspaceId, articleId),
    db.prepare("DELETE FROM work_knowledge_attachments WHERE workspace_id=? AND article_id=?")
      .bind(workspaceId, articleId),
  ];
}
