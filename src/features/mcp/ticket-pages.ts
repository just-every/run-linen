import type { Env } from '../../platform/types';
import { historyIndexStatement, historyStatements, historyViews, ticketStatements, ticketViews,
  type HistoryView, type Reader, type TicketView } from './projection';

/** Who is reading, and the SQL that decides, on the live database, which tickets they may see. */
export interface TicketScope {
  reader: Reader;
  /** `FROM work_records w ... WHERE ...`: the reader's whole current permission, with its bindings. */
  visible: string;
  bindings: unknown[];
  order: string;
  /** The row as this reader may see it, or null to leave the ticket out. */
  row?(row: any): any | null;
  /** Records the page being returned, in the same transaction that reads it. */
  audit?(ids: string): D1PreparedStatement;
}
type Matcher = (ticket: TicketView, history: HistoryView) => boolean;
interface Candidate { id: string; size: number }

// One group is one D1 call. Both bounds keep its answer well inside a Worker's memory.
const groupTickets = 200, groupCharacters = 2_000_000;
function grouped(candidates: Candidate[]) {
  const groups: string[][] = [];
  let size = 0;
  for (const candidate of candidates) {
    const last = groups.at(-1);
    if (!last || last.length === groupTickets || size + candidate.size > groupCharacters) {
      groups.push([candidate.id]);
      size = candidate.size;
    } else { last.push(candidate.id); size += candidate.size; }
  }
  return groups;
}

/** Permission and content come from one D1 batch, which is one transaction. A ticket
 * moved, restricted or erased before it is simply not in the answer. */
async function readGroup(env: Env, scope: TicketScope, ids: string[], search?: { matches: Matcher; events: Map<string, number[]> }, returning = false) {
  const db = env.DB, list = JSON.stringify(ids);
  const tickets = ticketStatements(db, scope.reader, list);
  const [rows, ...results] = await db.batch<any>([
    db.prepare(`SELECT w.* ${scope.visible} AND w.id IN (SELECT value FROM json_each(?))`).bind(...scope.bindings, list),
    ...tickets,
    ...(search ? historyStatements(db, scope.reader, ids.flatMap(id => search.events.get(id) ?? [])) : []),
    ...(returning && scope.audit ? [scope.audit(list)] : []),
  ]);
  const views = ticketViews(scope.reader, results.slice(0, tickets.length));
  const history = search && await historyViews(env, scope.reader, results.slice(tickets.length), views);
  const byId = new Map<string, any>(rows.results.map(row => [row.id, row])), items: TicketView[] = [];
  for (const id of ids) {
    const found = byId.get(id), row = found && (scope.row ? scope.row(found) : found);
    if (!row) continue;
    const item = views.view(row);
    if (!search || search.matches(item, history!(row))) items.push(item);
  }
  return items;
}

/** One page of the tickets a reader may see, with the true total. A search reads them in groups, checks
 * every match against current permission and matches the page once more. The page returned is the last
 * thing read, so it holds only what the reader may see at that moment. */
export async function ticketPage(env: Env, scope: TicketScope, input: { offset?: number; limit?: number }, matches?: Matcher) {
  const db = env.DB, offset = input.offset ?? 0, limit = input.limit ?? 50;
  const listed = `${scope.visible} ORDER BY ${scope.order}`;
  const visibleIds = async () => (await db.prepare(`SELECT w.id ${listed}`).bind(...scope.bindings).all<{ id: string }>()).results.map(row => row.id);
  let ids: string[], search: Parameters<typeof readGroup>[3];
  if (matches) {
    const [candidates, history] = await db.batch<any>([
      db.prepare(`SELECT w.id,(SELECT COALESCE(SUM(length(m.body)),0) FROM work_messages m WHERE m.workspace_id=w.workspace_id AND m.work_id=w.id) size ${listed}`)
        .bind(...scope.bindings),
      historyIndexStatement(db, scope.reader.workspace_id),
    ]);
    const indexed = new Map<string, { events: string; size: number }>(history.results.map(row => [row.work_id, row]));
    const sized: Candidate[] = candidates.results.map(({ id, size }) => ({ id, size: size + (indexed.get(id)?.size ?? 0) }));
    search = { matches, events: new Map(sized.map(({ id }) => [id, JSON.parse(indexed.get(id)?.events ?? '[]')])) };
    const matched = new Set<string>();
    for (const group of grouped(sized)) for (const item of await readGroup(env, scope, group, search)) matched.add(item.id);
    ids = matched.size ? (await visibleIds()).filter(id => matched.has(id)) : [];
  } else ids = await visibleIds();
  const page = ids.slice(offset, offset + limit);
  const matching = search && page.length ? (await readGroup(env, scope, page, search)).map(item => item.id) : page;
  const items = matching.length ? await readGroup(env, scope, matching, undefined, true) : [];
  const total = ids.length - (page.length - items.length), next = offset + items.length;
  return { items, total, nextOffset: page.length && next < total ? next : null };
}
