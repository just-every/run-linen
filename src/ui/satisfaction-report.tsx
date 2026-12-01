import { ErrorNotice, Loading } from './primitives';
import { useRemote } from './state';

interface SurveyCounts {
  id: string | null;
  name: string | null;
  invitations: number;
  responses: number;
  satisfied: number;
  responseRate: number;
}
interface SurveyReport {
  byGroup: SurveyCounts[];
  byAgent: SurveyCounts[];
  recentComments: { rating: 'satisfied' | 'dissatisfied'; comment: string }[];
}

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const cellStyle = { padding: '8px 12px', borderBottom: '1px solid var(--line)', textAlign: 'left' } as const;

function SurveyCountsTable({ dimension, rows, unassigned }: { dimension: string; rows: SurveyCounts[]; unassigned: string }) {
  const label = `By ${dimension.toLowerCase()}`;
  return <div role="region" aria-label={label} tabIndex={0} style={{ overflowX: 'auto', maxWidth: '100%' }}>
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
      <caption className="visually-hidden">{label}</caption>
      <thead><tr>{[dimension, 'Invitations', 'Responses', 'Response rate', 'Satisfied'].map(heading =>
        <th key={heading} scope="col" style={cellStyle}>{heading}</th>
      )}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.id ?? ''}>
        <th scope="row" style={cellStyle}>{row.name ?? (row.id ? 'Unavailable' : unassigned)}</th>
        {[row.invitations, row.responses, percent.format(row.responseRate), row.satisfied].map((value, index) =>
          <td key={index} style={cellStyle}>{value}</td>
        )}
      </tr>)}</tbody>
    </table>
  </div>;
}

export function SatisfactionReport() {
  const report = useRemote<SurveyReport>('/reports/satisfaction');
  return <section className="connection-record" aria-labelledby="satisfaction-report">
    <div className="section-heading"><h2 id="satisfaction-report">Satisfaction surveys</h2></div>
    {report.loading ? <Loading label="Reading survey results…" /> : <ErrorNotice error={report.error} retry={report.refresh} />}
    {report.data && (report.data.byGroup.length ? <>
      <p>Response rates use all portal survey invitations in your report scope. Group and agent are recorded when the invitation is created.</p>
      <SurveyCountsTable dimension="Group" rows={report.data.byGroup} unassigned="No group" />
      <SurveyCountsTable dimension="Agent" rows={report.data.byAgent} unassigned="Unassigned" />
      {report.data.recentComments.length > 0 && <details className="action-disclosure">
        <summary>Recent survey comments</summary>
        <ul>{report.data.recentComments.map(({ rating, comment }, index) => <li key={index}>
          <strong>{rating === 'satisfied' ? 'Satisfied' : 'Dissatisfied'}</strong>
          <p className="message-body">{comment}</p>
        </li>)}</ul>
      </details>}
    </> : <p>No survey invitations in your report scope yet.</p>)}
  </section>;
}
