import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import { PageHeader } from '../../components/PageHeader';

export default function SettingsLayout() {
  const { can } = useAuth();
  const tabs = [
    can('users:read') && { to: '/settings/users', label: 'Users' },
    can('audit:read') && { to: '/settings/audit', label: 'Audit log' },
    { to: '/account', label: 'My account' },
  ].filter(Boolean) as { to: string; label: string }[];

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader eyebrow="Administration" title="Settings & Users" />
      <nav aria-label="Settings" className="-mx-4 mb-6 overflow-x-auto border-b border-white/[0.07] px-4 sm:mx-0 sm:px-0">
        <ul className="flex gap-1">
          {tabs.map((t) => (
            <li key={t.to}>
              <NavLink
                to={t.to}
                className={({ isActive }) =>
                  `-mb-px block whitespace-nowrap border-b-2 px-3 py-2.5 text-sm transition-colors ${isActive ? 'border-gold text-gold-light' : 'border-transparent text-ivory-muted hover:text-ivory'}`
                }
              >
                {t.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <Outlet />
    </div>
  );
}
