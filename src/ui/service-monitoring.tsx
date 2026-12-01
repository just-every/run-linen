import type { MonitorEvidence } from '../features/services/monitoring-source';
import { date, humanize, text } from './api';
import type { DomainRecord } from './decisions';
import { ActionForm } from './forms';
import { ErrorNotice, Loading } from './primitives';
import { useRemote } from './state';

export function ServiceMonitors({ serviceId }: { serviceId: string }) {
  const monitors = useRemote<{ items: DomainRecord[] }>('/monitors');
  const serviceMonitors = monitors.data?.items.filter(monitor => monitor.data.serviceId === serviceId) ?? [];
  return <details className="evidence">
    <summary>Monitoring failure modes</summary>
    {monitors.loading && <Loading />}
    <ErrorNotice error={monitors.error} retry={monitors.refresh} />
    {monitors.data && !serviceMonitors.length && <p>No monitors are registered for this service.</p>}
    {serviceMonitors.length > 0 && <p>Use the same failure mode on monitors that should share an incident when their alerts overlap.</p>}
    {serviceMonitors.map(monitor => <ActionForm key={monitor.id} title={text(monitor.data.name)}
      path={`/monitors/${monitor.id}`} method="PATCH" defaults={{ revision: monitor.revision, failureMode: null }}
      fields={[{ name: 'failureMode', label: 'Failure mode', value: text(monitor.data.failureMode, ''), hint: 'Keep the spelling and case the same. Clear the field to leave future alerts ungrouped.' }]}
      onSaved={monitors.refresh} savedNotice="Failure mode saved." />)}
  </details>;
}

export function MonitoringTimeline({ incident }: { incident: DomainRecord }) {
  const events: MonitorEvidence[] = incident.data.monitorEvents ?? [];
  if (!events.length) return null;
  return <section aria-label="Monitoring timeline">
    <h2>Monitoring timeline</h2>
    <p>{incident.data.monitorRecovery ? 'All recorded monitor alerts have recovered.' : 'Monitoring alerts are still open.'}</p>
    <ol className="record-list">
      {events.map(event => <li className="record-row" key={JSON.stringify([event.monitorId, event.id])}>
        <span>
          <strong>{event.monitorName || humanize(event.source)} · {event.status === 'healthy' ? 'Recovered' : humanize(event.status)}</strong>
          <small>{date(event.observedAt)} · {event.id}</small>
        </span>
      </li>)}
    </ol>
  </section>;
}
