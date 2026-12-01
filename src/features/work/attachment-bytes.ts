import { Buffer } from 'node:buffer';
import type { Env } from '../../platform/types';

const path = '/freshservice-attachments/';
export const savedAttachmentKey = (workspaceId: string, attachmentId: string) => workspaceId + path + attachmentId;
export const savedAttachmentKeySql = `blob_key=workspace_id||'${path}'||id`;

/** Saved imports commit these bytes in the ticket's D1 transaction. Ordinary
 * uploads and attachments restored through the workspace archive live in R2. */
export async function attachmentObject(env: Env, workspaceId: string, key: string) {
  const prefix = workspaceId + path;
  if (!key.startsWith(prefix)) return env.ATTACHMENTS.get(key);
  const stored = await env.DB.prepare('SELECT base64 FROM work_attachment_bytes WHERE workspace_id=? AND attachment_id=?')
    .bind(workspaceId, key.slice(prefix.length)).first<{base64:string}>();
  if (!stored) return null;
  const body = Uint8Array.from(Buffer.from(stored.base64, 'base64')).buffer;
  return { body, size: body.byteLength, arrayBuffer: async () => body };
}
