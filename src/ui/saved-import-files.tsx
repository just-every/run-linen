import { useState } from 'react';

export async function savedFile(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 32768) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 32768)));
  return { name: file.name, base64: btoa(chunks.join('')) };
}

export interface FileKind { value: string; label: string; accept?: string }
export interface ImportSource {
  id: string;
  label: string;
  path: string;
  instructions: string;
  formats: FileKind[];
  single?: boolean;
}

export const freshservice: ImportSource = {
  id: 'freshservice', label: 'Freshservice', path: '/adoption/freshservice-imports',
  instructions: 'Choose a ticket CSV or saved ticket JSON. Add conversation pages and attachment files with their original Freshservice IDs.',
  formats: [
    { value: 'tickets-csv', label: 'Ticket CSV', accept: '.csv' },
    { value: 'ticket-json', label: 'Ticket JSON', accept: '.json' },
    { value: 'conversations-json', label: 'Conversation page', accept: '.json' },
    { value: 'attachment-file', label: 'Attachment' },
  ],
};

export const ticketSources: ImportSource[] = [freshservice, {
  id: 'servicenow', label: 'ServiceNow', path: '/adoption/servicenow-imports',
  instructions: 'Choose saved Table API incident rows and optional sys_audit rows. Export raw field values and UTC timestamps.',
  formats: [
    { value: 'incidents-json', label: 'Incident rows', accept: '.json' },
    { value: 'audits-json', label: 'Incident audit rows', accept: '.json' },
  ],
}, {
  id: 'csv', label: 'Ticket CSV', path: '/adoption/csv-imports/tickets', single: true,
  instructions: 'Include the columns id, subject, description, type, status, requester, created_at and updated_at. Use incident or request for type and include the timezone in each timestamp.',
  formats: [{ value: 'tickets-csv', label: 'Ticket CSV', accept: '.csv' }],
}, {
  id: 'zendesk', label: 'Zendesk', path: '/adoption/zendesk-imports',
  instructions: 'Choose a saved full JSON ticket export including comments and their visibility.',
  formats: [{ value: 'tickets-json', label: 'Ticket export', accept: '.ndjson,.jsonl,.json' }],
}, {
  id: 'servicedesk-plus', label: 'ServiceDesk Plus Cloud', path: '/adoption/servicedesk-plus-imports', single: true,
  instructions: 'Choose the English Requests CSV exported with the account timezone set to UTC.',
  formats: [{ value: 'tickets-csv', label: 'Requests CSV', accept: '.csv' }],
}];

export function SourceFiles({ source, invalidate }: { source: ImportSource; invalidate: () => void }) {
  const [files, setFiles] = useState([{ id: 1, format: source.formats[0].value }]);
  const [next, setNext] = useState(2);
  return <>
    {files.map(({ id, format }, index) => <fieldset key={id}>
      <legend>File {index + 1}</legend>
      {source.formats.length > 1 ? <label>File contents<select name="format" value={format} onChange={e =>
        setFiles(files.map(row => row.id === id ? { id, format: e.target.value } : row))}>
        {source.formats.map(kind => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
      </select></label> : <input type="hidden" name="format" value={format} />}
      <label>Saved file<input type="file" name="file" required accept={source.formats.find(kind => kind.value === format)?.accept} /></label>
      {(format === 'conversations-json' || format === 'attachment-file') && <label>Parent ticket ID<input name={'ticket-' + index} required pattern="[1-9][0-9]*" /></label>}
      {format === 'attachment-file' && <>
        <label>Attachment ID<input name={'attachment-' + index} required pattern="[1-9][0-9]*" /></label>
        <label>Parent conversation ID, if attached to a reply or note<input name={'conversation-' + index} pattern="[1-9][0-9]*" /></label>
      </>}
      {files.length > 1 && <button className="action secondary" type="button" onClick={() => {
        invalidate(); setFiles(files.filter(row => row.id !== id));
      }}>Remove file {index + 1}</button>}
    </fieldset>)}
    {!source.single && files.length < 30 && <button className="action secondary" type="button" onClick={() => {
      invalidate(); setFiles([...files, { id: next, format: source.formats[0].value }]); setNext(next + 1);
    }}>Add another file</button>}
  </>;
}

export async function sourceInput(source: ImportSource, form: FormData) {
  const files = form.getAll('file').filter((file): file is File => file instanceof File);
  if (!files.length || files.some(file => !file.size) || files.reduce((n, file) => n + file.size, 0) > 1024 * 1024)
    throw Error('Choose nonempty files totaling at most 1 MiB.');
  const formats = form.getAll('format');
  const account = String(form.get('account')).trim();
  const origin = source.id === 'servicenow' ? { instance: account } : { account };
  return { ...origin, ...(source.id === 'servicedesk-plus' && form.has('utc') && { timezone: 'UTC' }), files: await Promise.all(files.map(async (file, i) => ({
    ...await savedFile(file), format: formats[i],
    ...(form.get('ticket-' + i) && { ticketId: form.get('ticket-' + i) }),
    ...(form.get('attachment-' + i) && { attachmentId: form.get('attachment-' + i) }),
    ...(form.get('conversation-' + i) && { conversationId: form.get('conversation-' + i) }),
  }))) };
}
