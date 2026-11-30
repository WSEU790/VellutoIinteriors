import { NavLink } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { MODULE_GROUPS, modules } from '../modules';
import { BrandMark } from './BrandMark';

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { can } = useAuth();
  const visible = modules.filter((m) => !m.permission || [m.permission].flat().some(can));
  return (
    <div className="flex h-full flex-col bg-onyx-950">
      <div className="flex h-16 shrink-0 items-center border-b border-white/[0.06] px-5">
        <NavLink to="/" onClick={onNavigate} aria-label="Velluto Growth Engine home">
          <BrandMark />
        </NavLink>
      </div>
      <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 py-5">
        {MODULE_GROUPS.map((group) => {
          const items = visible.filter((m) => m.group === group);
          if (!items.length) return null;
          return (
            <div key={group} className="mb-5 last:mb-0">
              <p className="mb-1.5 px-3 text-[0.62rem] font-semibold uppercase tracking-[0.22em] text-ivory-dim">{group}</p>
              <ul className="space-y-0.5">
                {items.map(({ id, label, path, icon: Icon }) => (
                  <li key={id}>
                    <NavLink
                      to={path ? `/${path}` : '/'}
                      end={!path}
                      onClick={onNavigate}
                      className={({ isActive }) => `nav-link ${isActive ? 'nav-link-active' : ''}`}
                    >
                      <Icon className="h-[1.05rem] w-[1.05rem] shrink-0" strokeWidth={1.75} aria-hidden="true" />
                      <span className="truncate">{label}</span>
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </nav>
      <div className="shrink-0 border-t border-white/[0.06] px-5 py-4 text-[0.72rem] leading-snug text-ivory-dim">
        <p className="text-ivory-muted">Velluto Interiors LLC</p>
        <p>Milestone 6 · Estimates &amp; proposals</p>
      </div>
    </div>
  );
}
