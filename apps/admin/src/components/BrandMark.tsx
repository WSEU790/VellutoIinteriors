/** Velluto monogram + wordmark with the Growth Engine product line in teal. */
export function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="flex items-center gap-3">
      <svg viewBox="0 0 64 64" className="h-8 w-8 shrink-0" aria-hidden="true">
        <rect width="64" height="64" rx="12" className="fill-onyx-700" />
        <path d="M16 18 L32 48 L48 18" fill="none" className="stroke-gold" strokeWidth="3.5" />
        <path d="M12 18 H22 M42 18 H52" className="stroke-gold" strokeWidth="2.5" />
      </svg>
      <span className="flex flex-col leading-none">
        <span className="font-display text-[1.35rem] font-normal tracking-[0.36em] text-ivory">VELLUTO</span>
        {!compact && <span className="mt-1 text-[0.55rem] font-semibold uppercase tracking-[0.4em] text-teal-300">Growth Engine</span>}
      </span>
    </span>
  );
}
