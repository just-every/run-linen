import type { Env } from '../../platform/types';
import { hashToken } from '../../platform/crypto';
const encoder=new TextEncoder();
export const normalizeIdentity=(value:string)=>value.trim().toLowerCase();
/** Separate domain from credential/artifact hashing. The installation encryption
 * key never leaves runtime memory; archives contain only these keyed digests. */
export async function historyIdentityDigest(env:Pick<Env,'ENCRYPTION_KEY'>,workspaceId:string,value:string) {
  return identityDigest(await identityKey(env),workspaceId,value);
}
async function identityKey(env:Pick<Env,'ENCRYPTION_KEY'>) {
  if(!env.ENCRYPTION_KEY)throw new Error('History identity key is not configured');
  return crypto.subtle.importKey('raw',encoder.encode(env.ENCRYPTION_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);
}
async function identityDigest(key:CryptoKey,workspaceId:string,value:string) {
  const signed=await crypto.subtle.sign('HMAC',key,encoder.encode('linen/history/identity/v1\0'+workspaceId+'\0'+normalizeIdentity(value)));
  return 'h1:'+Array.from(new Uint8Array(signed),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function identityMatcher(env:Pick<Env,'DB'|'ENCRYPTION_KEY'>,workspaceId:string,identities:string[]=[]) {
  const [known,old]=await Promise.all(tombstoneStatements(env.DB,workspaceId).map(statement=>statement.all<{digest:string}>()));
  return tombstoneMatcher(env,workspaceId,known.results,old.results,identities);
}
/** Keyed history digests, then the older adoption hashes. */
export function tombstoneStatements(db:D1Database,workspaceId:string) {
  return [db.prepare('SELECT digest FROM history_identity_tombstones WHERE workspace_id=?').bind(workspaceId),
    db.prepare('SELECT identity_hash digest FROM adoption_tombstones WHERE workspace_id=?').bind(workspaceId)];
}
export function tombstoneMatcher(env:Pick<Env,'ENCRYPTION_KEY'>,workspaceId:string,known:{digest:string}[],old:{digest:string}[],identities:string[]=[]) {
  const exact=new Set(identities.filter(Boolean).map(normalizeIdentity));
  const keyed=new Set(known.map(r=>r.digest)),legacy=new Set(old.map(r=>r.digest));
  const cache=new Map<string,boolean>();
  let key:Promise<CryptoKey>|undefined;
  return async(value:string)=>{
    if(!value)return false;
    if(exact.has(normalizeIdentity(value)))return true;
    if(cache.has(value))return cache.get(value)!;
    const result=keyed.size>0&&keyed.has(await identityDigest(await(key??=identityKey(env)),workspaceId,value)) || legacy.size>0&&(legacy.has(await hashToken(value)) || legacy.has(await hashToken(normalizeIdentity(value))));
    cache.set(value,result);return result;
  };
}
