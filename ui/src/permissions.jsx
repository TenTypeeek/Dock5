// What a person can be allowed to do, in words, and the boxes to choose it with.
import { TriangleAlert } from 'lucide-react';

/** [id, title, what it allows, can it run code on the server]. Ids match the server. */
export const PERMISSIONS = [
  ['control', 'Start and stop', 'Servers and databases, and registering txAdmin', false],
  ['console', 'Read the console', 'Live server output', false],
  ['files_view', 'See files', 'Open and download, including server.cfg with its keys', false],
  ['files_edit', 'Change files', 'Edit, upload, rename and delete', true],
  ['config', 'Use the Config page', 'Change server.cfg, which decides what runs', true],
  ['database_view', 'See databases', 'Browse tables and backups', false],
  ['database_edit', 'Change databases', 'SQL, edits, imports, backups and restore', true],
  ['server_settings', 'Server settings', 'Version, ports, time zone, cache and Discord status', false],
  ['servers', 'Create and delete servers', 'Deleting erases a server’s files', false],
  ['sftp', 'Manage SFTP users', 'Which can give access to every file', true],
  ['updates', 'Update FXServer and txAdmin', 'Restarts running servers', false],
  ['ai', 'AI access', 'The AI token, which can do what an AI may do', true],
  ['timeline', 'See the timeline', 'What was changed and when', false],
];

export function PermissionPicker({ value, onChange, disabled }) {
  const toggle = (id, on) => onChange(on ? [...value, id] : value.filter((p) => p !== id));
  const risky = PERMISSIONS.some(([id, , , code]) => code && value.includes(id));
  return (
    <>
      <div className="pick-list tall">
        {PERMISSIONS.map(([id, title, note, code]) => (
          <label className="choice permission" key={id}>
            <input type="checkbox" checked={value.includes(id)} disabled={disabled} onChange={(e) => toggle(id, e.target.checked)} />
            <span><b>{title}</b>{code && <TriangleAlert size={13} />}<small>{note}</small></span>
          </label>
        ))}
      </div>
      {risky && <p className="warning">Boxes marked with a triangle let this person run code on your server, and with that they could take over Dock5. Give them only to people you trust completely.</p>}
    </>
  );
}
