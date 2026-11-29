import { forwardRef } from 'react';
import { useLocation } from 'react-router-dom';
import { ChevronRight, Menu } from 'lucide-react';
import { moduleForPath } from '../modules';
import { BrandMark } from './BrandMark';
import { UserMenu } from './UserMenu';

interface TopbarProps {
  onOpenMenu: () => void;
  menuOpen: boolean;
}

export const Topbar = forwardRef<HTMLButtonElement, TopbarProps>(function Topbar({ onOpenMenu, menuOpen }, menuButtonRef) {
  const { pathname } = useLocation();
  const section = pathname.startsWith('/account') ? 'My account' : (moduleForPath(pathname)?.label ?? 'Not found');
  const isProduction = import.meta.env.MODE === 'production';

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-white/[0.06] bg-onyx-900/90 px-4 backdrop-blur sm:px-6 lg:px-10">
      <button
        ref={menuButtonRef}
        type="button"
        className="icon-btn -ml-2 lg:hidden"
        aria-label="Open navigation"
        aria-expanded={menuOpen}
        aria-controls="mobile-navigation"
        onClick={onOpenMenu}
      >
        <Menu className="h-5 w-5" aria-hidden="true" />
      </button>
      <div className="lg:hidden">
        <BrandMark compact />
      </div>

      <p className="hidden items-center gap-2 text-sm text-ivory-dim lg:flex">
        <span>Velluto Interiors</span>
        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="text-ivory">{section}</span>
      </p>

      <div className="ml-auto flex items-center gap-2">
        {!isProduction && <span className="badge-gold hidden sm:inline-flex">{import.meta.env.MODE}</span>}
        <UserMenu />
      </div>
    </header>
  );
});
