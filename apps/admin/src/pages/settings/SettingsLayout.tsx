import { Outlet } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import { PageHeader } from '../../components/PageHeader';
import { TabNav } from '../../components/TabNav';

export default function SettingsLayout() {
  const { can } = useAuth();
  const tabs = [
    can('users:read') && { to: '/settings/users', label: 'Users' },
    can('audit:read') && { to: '/settings/audit', label: 'Audit log' },
    can('pipeline:manage') && { to: '/settings/pipeline', label: 'Pipeline stages' },
    { to: '/account', label: 'My account' },
  ].filter(Boolean) as { to: string; label: string }[];

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader eyebrow="Administration" title="Settings & Users" />
      <TabNav label="Settings" tabs={tabs} />
      <Outlet />
    </div>
  );
}
