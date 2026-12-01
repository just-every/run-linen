import { workAttachmentAllowed } from './scope';
import { departmentWorkBatch } from './department-spaces';
import { currentWorkPrincipal } from "./identity";
import { safeFileName, safeContentType, sha256Hex } from "./mail-attachment";
import { ApiError, id, now } from "../../platform/http";
import { QUOTE_VISIBILITY, readCatalogQuote } from "./catalog-quotes";
import { getWork, type WorkContext } from "./core";
import { attachmentObject } from './attachment-bytes';
export async function storeAttachment(
  ctx: WorkContext,
  workId: string,
  input: {
    name: string;
    contentType: string;
    visibility: "public" | "private";
    bytes: ArrayBuffer;
  },
) {
  await currentWorkPrincipal(ctx);
  const work = await getWork(ctx, workId);
  if (!workAttachmentAllowed(ctx.principal,work,input.visibility==='private',true))
    throw new ApiError(403, "private", "This role does not permit this attachment");
  if (input.bytes.byteLength > 20 * 1024 * 1024 || !input.name)
    throw new ApiError(
      422,
      "attachment_size",
      "Named attachment up to 20MiB required",
    );
  const attachmentId = id(),
    key = `${ctx.principal.workspaceId}/${workId}/${attachmentId}`;
  const hash = await sha256Hex(input.bytes);
  await ctx.env.ATTACHMENTS.put(key, input.bytes, {
    httpMetadata: { contentType: "application/octet-stream" },
  });
  try {
    await departmentWorkBatch(ctx,work,[ctx.env.DB.prepare(
      "INSERT INTO work_attachments(id,workspace_id,work_id,visibility,blob_key,name,content_type,size,sha256,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
    )
      .bind(
        attachmentId,
        ctx.principal.workspaceId,
        workId,
        input.visibility,
        key,
        safeFileName(input.name),
        safeContentType(input.contentType),
        input.bytes.byteLength,
        hash,
        now(),
      )
      ],input.visibility==='private'?'privateAttachment':'attachment');
  } catch (error) {
    await ctx.env.ATTACHMENTS.delete(key);
    throw error;
  }
  return { id: attachmentId, sha256: hash, size: input.bytes.byteLength };
}
export async function readAttachment(ctx: WorkContext, attachmentId: string) {
  await currentWorkPrincipal(ctx);
  const row = await ctx.env.DB.prepare(
    "SELECT * FROM work_attachments WHERE workspace_id=? AND id=?",
  )
    .bind(ctx.principal.workspaceId, attachmentId)
    .first<{
      work_id: string;
      visibility: string;
      blob_key: string;
      name: string;
      sha256: string;
    }>();
  if (!row) throw new ApiError(404, "not_found", "Attachment not found");
  // The generic attachment door applies the quote reader rules too.
  if (row.visibility === QUOTE_VISIBILITY) return readCatalogQuote(ctx, attachmentId);
  const work = await getWork(ctx, row.work_id);
  if (!workAttachmentAllowed(ctx.principal,work,row.visibility==='private'))
    throw new ApiError(404, "not_found", "Attachment not found");
  const blob = await attachmentObject(ctx.env, ctx.principal.workspaceId, row.blob_key);
  if (!blob)
    throw new ApiError(
      503,
      "attachment_unavailable",
      "Attachment bytes unavailable",
    );
  const current=await getWork(ctx,row.work_id);
  if(!workAttachmentAllowed(ctx.principal,current,row.visibility==='private'))throw new ApiError(404,'not_found','Attachment not found');
  const present = await ctx.env.DB.prepare('SELECT 1 FROM work_attachments WHERE workspace_id=? AND id=? AND work_id=? AND visibility=? AND blob_key=? AND sha256=?')
    .bind(ctx.principal.workspaceId, attachmentId, row.work_id, row.visibility, row.blob_key, row.sha256).first();
  if (!present) throw new ApiError(404, 'not_found', 'Attachment not found');
  return { blob, name: row.name };
}
