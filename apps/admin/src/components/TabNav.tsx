import { NavLink } from 'react-router-dom';

/** Underlined tab bar of links; scrolls sideways on narrow screens. */
export function TabNav({ label, tabs }: { label: string; tabs: { to: string; label: string; end?: boolean }[] }) {
  return (
    <nav aria-label={label} className="-mx-4 mb-6 overflow-x-auto border-b border-white/[0.07] px-4 sm:mx-0 sm:px-0">
      <ul className="flex gap-1">
        {tabs.map((t) => (
          <li key={t.to}>
            <NavLink
              to={t.to}
              end={t.end}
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
  );
}
