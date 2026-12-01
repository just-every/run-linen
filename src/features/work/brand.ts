import { ApiError, id, now } from '../../platform/http';
import type { Env } from '../../platform/types';
import { permit, type WorkContext } from './core';
import { currentWorkPrincipal } from './identity';

const LOGO_TYPES: Record<string, number[]> = { 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/jpeg': [0xff, 0xd8, 0xff], 'image/webp': [0x52, 0x49, 0x46, 0x46] };
const MAX_LOGO_BYTES = 150 * 1024;
const channel = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const luminance = (hex: string) => { const n = parseInt(hex.slice(1), 16); return 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255); };
const contrast = (a: string, b: string) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
// Buttons carry Linen's dark ink on the primary color; links and headings carry the accent on white.
const INK = '#17243a';
export interface IntakeLocation { label: string; options: string[] }
export interface Brand {
  portalName: string;
  primaryColor: string;
  accentColor: string;
  logoUrl: string | null;
  requestPrompt: string | null;
  intakeLocation: IntakeLocation | null;
  revision: number;
}
interface BrandRow {
  portal_name: string;
  primary_color: string;
  accent_color: string;
  logo_type: string | null;
  logo_base64: string | null;
  request_prompt: string | null;
  intake_location_json: string | null;
  revision: number;
}
function optionalPortalText(value: unknown, limit: number, code: string) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > limit || /[\x00-\x1f\x7f<>]/.test(value))
    throw new ApiError(422, code, `Use plain text of at most ${limit} characters`);
  return value.trim() || null;
}
function intakeLocationJson(input: unknown) {
  if (input === null) return null;
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new ApiError(422, 'intake_location', 'Supply a location label and list of choices');
  const { label, options } = input as Record<string, unknown>;
  const name = optionalPortalText(label, 60, 'intake_location');
  if (!name || !Array.isArray(options) || !options.length || options.length > 30)
    throw new ApiError(422, 'intake_location', 'Supply a location label and 1 to 30 choices');
  const choices = options.map(option => optionalPortalText(option, 80, 'intake_location'));
  if (choices.some(choice => !choice) || new Set(choices.map(choice => choice?.toLowerCase())).size !== choices.length)
    throw new ApiError(422, 'intake_location', 'Supply distinct nonblank location choices');
  return JSON.stringify({ label: name, options: choices });
}
const row = (env: Env, workspaceId: string) => env.DB.prepare('SELECT * FROM work_portal_brand WHERE workspace_id=?').bind(workspaceId).first<BrandRow>();
const shape = (env: Env, workspaceId: string, r: BrandRow): Brand => ({
  portalName: r.portal_name, primaryColor: r.primary_color, accentColor: r.accent_color, revision: r.revision,
  requestPrompt: r.request_prompt, intakeLocation: r.intake_location_json ? JSON.parse(r.intake_location_json) : null,
  logoUrl: r.logo_base64 ? `${env.APP_ORIGIN ? new URL(env.APP_ORIGIN).origin : ''}/api/v1/branding/${encodeURIComponent(workspaceId)}/logo?v=${r.revision}` : null,
});
/** Owner sets the portal's name, two colors that stay readable, and an optional PNG, JPEG or WebP logo (never SVG, which can carry script). */
export async function saveBrand(ctx: WorkContext, input: Record<string, unknown>) {
  await currentWorkPrincipal(ctx);
  permit(ctx, ['owner']);
  const w = ctx.principal.workspaceId, prior = await row(ctx.env, w), revision = Number(input.revision ?? 0);
  if (revision !== (prior?.revision ?? 0)) throw new ApiError(409, 'revision_conflict', 'Branding changed; reload');
  const name = typeof input.portalName === 'string' ? input.portalName.trim() : '';
  if (!name || name.length > 60 || /[\x00-\x1f\x7f<>]/.test(name)) throw new ApiError(422, 'brand_name', 'A portal name of up to 60 characters is required');
  const primary = String(input.primaryColor ?? '').toLowerCase(), accent = String(input.accentColor ?? '').toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(primary) || !/^#[0-9a-f]{6}$/.test(accent)) throw new ApiError(422, 'brand_color', 'Colors are six-digit hex values such as #f5a623');
  if (contrast(primary, INK) < 4.5) throw new ApiError(422, 'brand_contrast', 'The primary color is too dark for the dark button text; choose a lighter one');
  if (contrast(accent, '#ffffff') < 4.5) throw new ApiError(422, 'brand_contrast', 'The accent color is too light to read on white; choose a darker one');
  const prompt = input.requestPrompt === undefined ? prior?.request_prompt ?? null : optionalPortalText(input.requestPrompt, 160, 'request_prompt');
  const location = input.intakeLocation === undefined ? prior?.intake_location_json ?? null : intakeLocationJson(input.intakeLocation);
  let logoType: string | null = prior?.logo_type ?? null, logo: string | null = prior?.logo_base64 ?? null;
  if (input.removeLogo === true) { logoType = null; logo = null; }
  if (input.logo && typeof input.logo === 'object') {
    const { type, base64 } = input.logo as { type?: unknown; base64?: unknown };
    let bytes: Uint8Array;
    try { bytes = Uint8Array.from(atob(String(base64)), c => c.charCodeAt(0)); } catch { throw new ApiError(422, 'brand_logo', 'The logo must be base64 image bytes'); }
    const magic = typeof type === 'string' ? LOGO_TYPES[type] : undefined;
    if (!magic || bytes.length < 16 || bytes.length > MAX_LOGO_BYTES || !magic.every((b, i) => bytes[i] === b)) throw new ApiError(422, 'brand_logo', 'A PNG, JPEG or WebP logo of at most 150 KB is required');
    logoType = type as string; logo = String(base64);
  }
  const at = now();
  const result = await ctx.env.DB.batch([
    ctx.env.DB.prepare(`INSERT INTO work_portal_brand(workspace_id,portal_name,primary_color,accent_color,logo_type,logo_base64,revision,actor_id,updated_at,request_prompt,intake_location_json)
      VALUES(?,?,?,?,?,?,1,?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET portal_name=excluded.portal_name,primary_color=excluded.primary_color,accent_color=excluded.accent_color,
      logo_type=excluded.logo_type,logo_base64=excluded.logo_base64,revision=work_portal_brand.revision+1,actor_id=excluded.actor_id,updated_at=excluded.updated_at,request_prompt=excluded.request_prompt,intake_location_json=excluded.intake_location_json WHERE work_portal_brand.revision=?`).bind(w, name, primary, accent, logoType, logo, ctx.principal.userId, at, prompt, location, revision),
    ctx.env.DB.prepare('INSERT INTO audit_events SELECT ?,?,?,?,?,?,? WHERE changes()>0').bind(id(), w, ctx.principal.userId, 'work.brand.saved', w, JSON.stringify({ logo: Boolean(logo) }), at),
  ]);
  if (!result[0].meta.changes) throw new ApiError(409, 'revision_conflict', 'Branding changed; reload');
  return shape(ctx.env, w, (await row(ctx.env, w))!);
}
export async function readIntakeLocation(ctx: WorkContext): Promise<IntakeLocation | null> {
  const settings = await ctx.env.DB.prepare('SELECT intake_location_json FROM work_portal_brand WHERE workspace_id=?')
    .bind(ctx.principal.workspaceId).first<{ intake_location_json: string | null }>();
  return settings?.intake_location_json ? JSON.parse(settings.intake_location_json) : null;
}

export async function readBrand(ctx: WorkContext) {
  await currentWorkPrincipal(ctx);
  const r = await row(ctx.env, ctx.principal.workspaceId);
  return { brand: r ? shape(ctx.env, ctx.principal.workspaceId, r) : null };
}
/** The logo is public by nature: mail clients fetch it without a session. Only a workspace's own stored image is ever served. */
export async function brandLogo(env: Env, workspaceId: string) {
  const r = await row(env, workspaceId);
  if (!r?.logo_base64 || !r.logo_type) return new Response('Not found', { status: 404 });
  return new Response(Uint8Array.from(atob(r.logo_base64), c => c.charCodeAt(0)), { headers: { 'Content-Type': r.logo_type, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" } });
}
const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** The buyer's branded HTML for a plain notification text, or null when the workspace has set no branding. */
export async function brandedHtml(env: Env, workspaceId: string, text: string) {
  const r = await row(env, workspaceId);
  if (!r) return null;
  const brand = shape(env, workspaceId, r);
  const logo = brand.logoUrl && env.APP_ORIGIN ? `<img src="${escape(brand.logoUrl)}" alt="${escape(brand.portalName)}" height="40" style="display:block;margin:0 0 8px;border:0;height:40px">` : '';
  return `<div style="font:14px/1.5 Arial,Helvetica,sans-serif;color:#17243a;max-width:560px"><div style="border-top:6px solid ${brand.primaryColor};padding:12px 0">${logo}<strong style="font-size:16px;color:${brand.accentColor}">${escape(brand.portalName)}</strong></div><div>${escape(text).replace(/\r?\n/g, '<br>')}</div></div>`;
}
