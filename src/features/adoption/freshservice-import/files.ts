import { Buffer } from 'node:buffer';
import { sha256, type SourceArtifact } from '../../../modules/import-kit/src/d1/index';
import { ApiError } from '../../../platform/http';

export const requireInput: (ok: unknown, message: string) => asserts ok = (ok, message) => {
  if (!ok) throw new ApiError(422, 'freshservice_input', message);
};

export interface SavedFile { name: string; format: string; base64: string; ticketId?: string }

export function savedFiles(files: SavedFile[], maxFiles: number) {
  requireInput(Array.isArray(files) && files.length > 0 && files.length <= maxFiles, `Supply 1–${maxFiles} saved files`);
  const names = new Set<string>();
  let total = 0;
  return files.map(file => {
    requireInput(file && typeof file.name === 'string' && /^[\w .-]{1,120}$/.test(file.name) && !names.has(file.name), 'Unique simple artifact filename required');
    names.add(file.name);
    requireInput(typeof file.base64 === 'string', 'Exact artifact bytes are required');
    const bytes = Buffer.from(file.base64, 'base64');
    requireInput(bytes.toString('base64') === file.base64, 'Canonical base64 required');
    total += bytes.length;
    requireInput(total <= 1024 * 1024, 'Supply at most 1 MiB of saved source bytes');
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
    } catch {
      throw new ApiError(422, 'freshservice_input', `Invalid UTF-8 in ${file.name}`);
    }
    const artifact: SourceArtifact = { name: file.name, sha256: sha256(bytes), size: bytes.length, original: { status: 'available', base64: file.base64 } };
    return { file, text, artifact };
  });
}

export function accountSlug(account: unknown): asserts account is string {
  requireInput(typeof account === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(account), 'account must be a stable non-secret Freshservice account slug');
}

export function identifier(value: unknown): string {
  requireInput((typeof value === 'string' && /^[1-9]\d*$/.test(value)) || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0), 'Positive exact Freshservice ID required');
  return String(value);
}
