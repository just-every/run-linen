import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ServiceDeskDashboardData } from '../features/work/service-desk-dashboard';
import { reportTimeZones } from './operations-kpis';
import { ErrorNotice, Loading } from './primitives';
import { useRemote, useSession } from './state';

const measures = ['volume', 'backlog', 'response', 'sla'] as const;
type Measure = typeof measures[number];
type Metrics = ServiceDeskDashboardData['totals'];
type Dimension = 'teams' | 'agents';
type Evidence = { measure: Measure; group?: { dimension: Dimension; id: string | null; name: string } };
type Range = Pick<ServiceDeskDashboardData['range'], 'from' | 'until' | 'timezone'>;

function lastMonth(): Range {
  const timezone = 'America/Los_Angeles';
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: 'numeric' }).formatToParts(new Date());
  const year = Number(parts.find(part => part.type === 'year')?.value);
  const month = Number(parts.find(part => part.type === 'month')?.value);
  const first = (m: number) => new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 10);
  return { from: first(month - 2), until: first(month - 1), timezone };
}

function valueLabel(measure: Measure, metrics: Metrics) {
  const value = metrics[measure].value;
  if (value === null) return 'No observations';
  if (measure === 'response') return `${(value / 60000).toFixed(2)} min`;
  if (measure === 'sla') return `${Number(value.toFixed(2))}%`;
  return String(value);
}

function denominatorLabel(measure: Measure, metrics: Metrics) {
  const { denominator, missing } = metrics[measure];
  if (measure === 'response') return `${denominator} answered · ${missing} without a response by the cutoff`;
  if (measure === 'sla') return `${metrics.sla.numerator} of ${denominator} met · ${missing} without an evaluated outcome`;
  return `${denominator} counted`;
}

export function ServiceDeskDashboard() {
  const [range, setRange] = useState(lastMonth);
  const [path, setPath] = useState(() => `/reports/service-desk?${new URLSearchParams(range)}`);
  const [dimension, setDimension] = useState<Dimension>('teams');
  const [evidence, setEvidence] = useState<Evidence | null>(null);
  const evidenceHeading = useRef<HTMLHeadingElement>(null);
  const report = useRemote<ServiceDeskDashboardData>(path);
  const { session } = useSession();
  const canOpenTickets = session.principal.roles.some(role => role === 'owner' || role === 'operator');
  const data = report.data;
  useEffect(() => { if (evidence) evidenceHeading.current?.focus(); }, [evidence]);

  function run(event: FormEvent) {
    event.preventDefault();
    setEvidence(null);
    const next = `/reports/service-desk?${new URLSearchParams(range)}`;
    if (next === path) report.refresh();
    else setPath(next);
  }

  const records = data && evidence ? data.tickets.filter(ticket => {
    const group = evidence.group;
    if (group && (group.dimension === 'teams' ? ticket.groupId : ticket.assigneeId) !== group.id) return false;
    switch (evidence.measure) {
      case 'volume': return ticket.opened;
      case 'backlog': return ticket.backlog;
      case 'response': return ticket.responseMs !== null;
      case 'sla': return ticket.sla === 'met' || ticket.sla === 'breached';
    }
  }) : [];
  const dateFormat = data && new Intl.DateTimeFormat('en-US', {
    timeZone: data.range.timezone, dateStyle: 'medium', timeStyle: 'short',
  });

  return <section className="record-stack" aria-label="Service desk dashboard">
    <h2>Service desk dashboard</h2>
    <form className="inline-form" onSubmit={run}>
      <div className="field-grid">
        <label>From date<input type="date" required value={range.from} onChange={event => setRange({ ...range, from: event.target.value })}/></label>
        <label>Until date (exclusive)<input type="date" required value={range.until} onChange={event => setRange({ ...range, until: event.target.value })}/></label>
        <label>Time zone<select aria-label="Time zone" value={range.timezone} onChange={event => setRange({ ...range, timezone: event.target.value })}>
          {[...reportTimeZones, 'UTC'].map(zone => <option key={zone}>{zone}</option>)}
        </select></label>
      </div>
      <button className="action primary">Read service desk dashboard</button>
    </form>
    {report.loading ? <Loading/> : report.error ? <ErrorNotice error={report.error} retry={report.refresh}/> : data && dateFormat && <>
      <p>From {data.range.from} until {data.range.until}, exclusive · {data.range.timezone}. Cutoff <time dateTime={data.range.asOf}>{dateFormat.format(new Date(data.range.asOf))}</time>.</p>
      <p>Team and agent totals use each ticket's current assignment. Reports use normal-sensitivity tickets in your reporting scope.</p>
      <div className="field-grid">{measures.map(measure => <article className="connection-record" key={measure} aria-label={data.definitions[measure].label}>
        <h3>{data.definitions[measure].label}</h3>
        <p><strong>{valueLabel(measure, data.totals)}</strong></p>
        <p>{data.definitions[measure].definition}</p>
        <p>{denominatorLabel(measure, data.totals)}</p>
        <button className="action secondary" type="button" onClick={() => setEvidence({ measure })}>View tickets</button>
      </article>)}</div>
      <label>Break down by<select aria-label="Break down by" value={dimension} onChange={event => {
        setDimension(event.target.value === 'agents' ? 'agents' : 'teams');
        setEvidence(null);
      }}><option value="teams">Team</option><option value="agents">Agent</option></select></label>
      {data[dimension].length ? <div style={{ overflowX: 'auto' }} tabIndex={0} role="region" aria-label={dimension === 'teams' ? 'Metrics by team' : 'Metrics by agent'}>
        <table>
          <thead><tr><th scope="col">{dimension === 'teams' ? 'Team' : 'Agent'}</th>
            {measures.map(measure => <th scope="col" key={measure}>{data.definitions[measure].label}</th>)}
          </tr></thead>
          <tbody>{data[dimension].map(group => <tr key={group.id}>
            <th scope="row">{group.name}</th>
            {measures.map(measure => <td key={measure}>
              <button className="action secondary" type="button" aria-label={`${group.name}: ${data.definitions[measure].label}, ${valueLabel(measure, group.metrics)}`} onClick={() => setEvidence({ measure, group: { dimension, id: group.id, name: group.name } })}>
                {valueLabel(measure, group.metrics)}
              </button>
              <p>{denominatorLabel(measure, group.metrics)}</p>
            </td>)}
          </tr>)}</tbody>
        </table>
      </div> : <p>No matching tickets for this period.</p>}
      {evidence && <section className="connection-record" aria-labelledby="service-desk-evidence">
        <h3 id="service-desk-evidence" ref={evidenceHeading} tabIndex={-1}>
          {data.definitions[evidence.measure].label} tickets{evidence.group ? ` · ${evidence.group.name}` : ''} ({records.length})
        </h3>
        {records.length ? <ul>{records.map(ticket => <li key={ticket.id}>
          {canOpenTickets ? <a href={`/app#/work/${encodeURIComponent(ticket.id)}`}>{ticket.title}</a> : ticket.title}
          {' · '}Opened {dateFormat.format(new Date(ticket.createdAt))}
          {evidence.measure === 'backlog' && ` · ${ticket.state}`}
          {evidence.measure === 'response' && ticket.responseMs !== null && ` · ${(ticket.responseMs / 60000).toFixed(2)} min`}
          {evidence.measure === 'sla' && (ticket.sla === 'met' ? ' · Met' : ' · Breached')}
        </li>)}</ul> : <p>No tickets in this measure.</p>}
      </section>}
    </>}
  </section>;
}
