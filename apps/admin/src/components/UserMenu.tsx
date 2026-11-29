import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, LogOut, UserRound } from 'lucide-react';
import { ROLE_INFO } from '@velluto/shared';
import { useAuth, useSession } from '../auth/AuthProvider';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase() || '?';
}

/** Avatar button with "My account" and "Sign out". */
export function UserMenu() {
  const { user } = useSession();
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      const items = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
      const index = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[(index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const go = (path: string) => {
    setOpen(false);
    navigate(path);
  };

  return (
    <div ref={root} className="relative">
      <button
        ref={button}
        type="button"
        className="flex items-center gap-2.5 rounded-full py-1 pl-1 pr-2 text-left transition-colors hover:bg-white/5"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gold/15 text-xs font-semibold text-gold-light ring-1 ring-gold/30" aria-hidden="true">
          {initials(user.fullName)}
        </span>
        <span className="hidden leading-tight sm:block">
          <span className="block text-sm text-ivory">{user.fullName}</span>
          <span className="block text-[0.7rem] text-ivory-dim">{ROLE_INFO[user.role].label}</span>
        </span>
        <span className="sr-only">Account menu for {user.fullName}</span>
        <ChevronDown className="h-4 w-4 text-ivory-dim" aria-hidden="true" />
      </button>
      {open && (
        <div id={menuId} role="menu" aria-label="Account" className="absolute right-0 z-50 mt-2 w-64 overflow-hidden rounded-lg border border-white/10 bg-onyx-800 py-1 shadow-2xl">
          <div className="border-b border-white/[0.07] px-4 py-3">
            <p className="truncate text-sm text-ivory">{user.fullName}</p>
            <p className="truncate text-xs text-ivory-dim">{user.email}</p>
          </div>
          <button type="button" role="menuitem" className="flex w-full items-center gap-2.5 px-4 py-2.5 text-sm text-ivory-muted hover:bg-white/5 hover:text-ivory focus:bg-white/5 focus:text-ivory focus:outline-none" onClick={() => go('/account')}>
            <UserRound className="h-4 w-4" aria-hidden="true" />
            My account
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2.5 px-4 py-2.5 text-sm text-ivory-muted hover:bg-white/5 hover:text-ivory focus:bg-white/5 focus:text-ivory focus:outline-none"
            onClick={() => {
              setOpen(false);
              void signOut().then(() => navigate('/login', { replace: true }));
            }}
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
