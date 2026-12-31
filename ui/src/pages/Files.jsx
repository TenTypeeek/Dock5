import { FolderOpen } from 'lucide-react';
import { invoke } from '../api.js';
import { useApp, useLoad } from '../context.js';
import { Empty, Page } from '../ui.jsx';
import Access from './Access.jsx';
import Manager from './Manager.jsx';
import { SkeletonCard } from '../loading.jsx';

export default function Files() {
  const { server, route } = useApp();
  const ready = useLoad(() => invoke('fm_list', { path: '' }), [server?.path]);

  return (
    <Page title={route.view === 'access' ? 'SFTP users' : 'Files'}>
      {!server ? <Empty icon={FolderOpen} text="Create a server first." />
        : route.view === 'access' ? <Access />
          : ready.error ? <Empty icon={FolderOpen} text={ready.error} />
            : ready.loading ? <SkeletonCard rows={6} />
              : <Manager key={server.path} />}
    </Page>
  );
}
