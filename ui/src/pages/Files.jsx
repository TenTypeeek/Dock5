import { useState } from 'react';
import { invoke } from '../api.js';
import { useApp, useLoad } from '../context.js';
import { Empty, Page, Segmented } from '../ui.jsx';
import { FolderOpen } from 'lucide-react';
import Access from './Access.jsx';
import Manager from './Manager.jsx';
import { SkeletonCard } from '../loading.jsx';

export default function Files() {
  const { server } = useApp();
  const [tab, setTab] = useState('files');
  const ready = useLoad(() => invoke('fm_list', { path: '' }), [server?.path]);

  return (
    <Page title="Files" toolbar={<Segmented value={tab} onChange={setTab} options={[{ value: 'files', label: 'File manager' }, { value: 'access', label: 'SFTP and users' }]} />}>
      {!server ? <Empty icon={FolderOpen} text="Create a server first." />
        : tab === 'access' ? <Access />
          : ready.error ? <Empty icon={FolderOpen} text={ready.error} />
            : ready.loading ? <SkeletonCard rows={6} />
              : <Manager key={server.path} />}
    </Page>
  );
}
