import surface from '../../../agent-surface.json';
import type { ResourceDefinition } from '../../modules/agent-door/index.ts';
import { ToolRefusal } from '../../modules/agent-door/index.ts';
import { ApiError } from '../../platform/http';
import type { Env } from '../../platform/types';
import { readTicket } from '../mcp/tools';
import { nativeClient } from './local';
import { personContext, personRead } from './native-reads';

const [ticketUriTemplate] = surface.resources;
const ticketUriPattern = /^linen:\/\/workspaces\/([^/?#]+)\/tickets\/([^/?#]+)$/;

export function ticketLink(workspaceId: string, workId: string) {
  return {
    name: 'Ticket',
    uri: ticketUriTemplate.replace('{workspace}', () => encodeURIComponent(workspaceId))
      .replace('{ticket}', () => encodeURIComponent(workId)),
  };
}

export function nativeResources(env: Env): ResourceDefinition[] {
  return [{
    uriTemplate: ticketUriTemplate,
    name: 'Ticket',
    description: 'A normal ticket and its filtered conversation.',
    mimeType: 'application/json',
    scope: 'work.read',
    classes: ['standard'],
    classify: () => [{ class: 'standard', facts: { measure: 1 } }],
    async read(uri, ctx) {
      const parts = ticketUriPattern.exec(uri);
      if (!parts) return null;
      try {
        const workspaceId = decodeURIComponent(parts[1]);
        const workId = decodeURIComponent(parts[2]);
        if (ctx.consent) {
          const native = await personContext(env, ctx);
          if (workspaceId !== native.principal.workspaceId) return null;
          return { json: await personRead(native, 'work.get', { workId }), untrusted: true };
        }
        const client = await nativeClient(env, ctx);
        if (!client || workspaceId !== client.workspace_id) return null;
        return { json: await readTicket(env, client, workId), untrusted: true };
      } catch (error) {
        if (error instanceof URIError || (error instanceof ToolRefusal && error.code === 'not_found') ||
          (error instanceof ApiError && [401, 403, 404].includes(error.status))) return null;
        throw error;
      }
    },
  }];
}
