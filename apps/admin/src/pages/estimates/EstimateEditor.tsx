import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ListPlus, Plus, Search, X } from 'lucide-react';
import {
  calculateEstimate,
  CATALOG_KIND_LABELS,
  formatAddress,
  formatDifference,
  formatUsd,
  issueProblems,
  LINE_KIND_LABELS,
  LINE_KINDS,
  parseQuantity,
  PAYMENT_KIND_LABELS,
  SECTION_KIND_LABELS,
  SECTION_KINDS,
  alternativeDifferences,
  type CatalogItem,
  type EstimateContent,
  type EstimateLine,
  type EstimateSection,
  type EstimateVersionDetail,
  type LineKind,
  type PaymentTerm,
  type PropertyInfo,
  type SectionKind,
} from '@velluto/shared';
import { ApiError, apiGet, apiPut } from '../../lib/api';
import { centsToInput, parseMoney } from '../../lib/format';
import { bpToInput, parsePercent } from '../../components/estimates';
import { isoDay } from '../../components/pipeline';
import { Alert, Dialog, Field, Spinner } from '../../components/ui';

let counter = 0;
const newKey = (prefix: string) => `new-${prefix}-${++counter}`;

export const emptyLine = (extra: Partial<EstimateLine> = {}): EstimateLine => ({
  key: newKey('l'),
  kind: 'custom',
  catalogItemId: null,
  name: '',
  description: null,
  quantity: '1',
  unit: 'each',
  unitPriceCents: 0,
  taxable: false,
  selected: true,
  ...extra,
});

/** The editor's content as the API's draft body (keys are the server's business). */
export function draftBody(c: EstimateContent) {
  return {
    title: c.title,
    introduction: c.introduction ?? '',
    terms: c.terms ?? '',
    propertyId: c.propertyId,
    validUntil: c.validUntil,
    taxRateBp: c.taxRateBp,
    discount: { kind: c.discount.kind, value: c.discount.kind === 'none' ? 0 : c.discount.value, label: c.discount.label ?? '' },
    sections: c.sections.map((s) => ({
      kind: s.kind,
      title: s.title,
      description: s.description ?? '',
      lines: s.lines.map(({ key: _k, ...l }) => ({ ...l, description: l.description ?? '', selected: s.kind === 'included' || l.selected })),
    })),
    payments: c.payments,
  };
}

const move = <T,>(list: T[], i: number, delta: number): T[] => {
  const next = [...list];
  const [item] = next.splice(i, 1);
  next.splice(i + delta, 0, item!);
  return next;
};

/** A dollar input that keeps what is typed and reports cents (or null while invalid). */
function MoneyCell({ cents, onChange, label, className = '' }: { cents: number; onChange: (cents: number | null) => void; label: string; className?: string }) {
  const [text, setText] = useState(centsToInput(cents));
  const [bad, setBad] = useState(false);
  return (
    <input
      className={`input py-1.5 text-right tabular ${bad ? 'border-danger' : ''} ${className}`}
      inputMode="decimal"
      aria-label={label}
      aria-invalid={bad || undefined}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const parsed = parseMoney(e.target.value);
        setBad(parsed === undefined);
        onChange(parsed === undefined ? null : (parsed ?? 0));
      }}
    />
  );
}

export function EstimateEditor({
  version,
  properties,
  onSaved,
  onDirtyChange,
  onIssue,
}: {
  version: EstimateVersionDetail;
  properties: PropertyInfo[];
  onSaved: (v: EstimateVersionDetail) => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** Called after a successful save when the user chose "Save & issue". */
  onIssue: (v: EstimateVersionDetail) => void;
}) {
  const [content, setContent] = useState<EstimateContent>(version.content);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [invalid, setInvalid] = useState<Set<string>>(new Set());
  const [picking, setPicking] = useState<string | null>(null);

  // A fresh version from the server (after a save) replaces the editor's copy.
  useEffect(() => {
    setContent(version.content);
    setDirty(false);
  }, [version.id, version.updatedAt]);
  useEffect(() => onDirtyChange?.(dirty), [dirty]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const update = (fn: (c: EstimateContent) => EstimateContent) => {
    setContent(fn);
    setDirty(true);
  };
  const setSection = (key: string, fn: (s: EstimateSection) => EstimateSection) => update((c) => ({ ...c, sections: c.sections.map((s) => (s.key === key ? fn(s) : s)) }));
  const setLine = (sectionKey: string, lineKey: string, fn: (l: EstimateLine) => EstimateLine) =>
    setSection(sectionKey, (s) => ({ ...s, lines: s.lines.map((l) => (l.key === lineKey ? fn(l) : l)) }));
  const markInvalid = (key: string, bad: boolean) =>
    setInvalid((prev) => {
      const next = new Set(prev);
      if (bad) next.add(key);
      else next.delete(key);
      return next;
    });

  const totals = useMemo(() => calculateEstimate(content), [content]);
  const differences = useMemo(() => alternativeDifferences(content), [content]);
  const problems = useMemo(() => [...issueProblems(content, isoDay(new Date())), ...(invalid.size ? ['Fix the highlighted amounts.'] : [])], [content, invalid]);

  const save = async (thenIssue = false) => {
    if (invalid.size) return setError('Fix the highlighted amounts before saving.');
    setBusy(true);
    setError(null);
    setFieldErrors({});
    try {
      const saved = await apiPut<EstimateVersionDetail>(`/api/estimates/${version.estimateId}/draft`, draftBody(content));
      setDirty(false);
      onSaved(saved);
      if (thenIssue) onIssue(saved);
    } catch (err) {
      if (err instanceof ApiError) {
        setFieldErrors(err.fieldErrors);
        setError(Object.values(err.fieldErrors)[0] ?? err.message);
      } else setError('Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const addCatalogItems = (sectionKey: string, items: CatalogItem[]) =>
    setSection(sectionKey, (s) => ({
      ...s,
      lines: [
        ...s.lines,
        ...items.map((i) =>
          emptyLine({
            kind: i.kind,
            catalogItemId: i.id,
            name: i.name,
            description: i.description,
            unit: i.unit,
            unitPriceCents: i.unitPriceCents,
            taxable: i.taxable,
            // A new alternative is proposed only if the section has none yet.
            selected: s.kind === 'choice' ? !s.lines.some((l) => l.selected) : s.kind === 'included',
          }),
        ),
      ],
    }));

  return (
    <div className="grid gap-6 2xl:grid-cols-[1fr_20rem]">
      <div className="min-w-0 space-y-6">
        <section className="card space-y-4 p-5" aria-label="Proposal details">
          <Field label="Proposal title" value={content.title} onChange={(e) => update((c) => ({ ...c, title: e.target.value }))} error={fieldErrors.title} />
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="estimate-property" className="label">
                Property
              </label>
              <select id="estimate-property" className="input" value={content.propertyId ?? ''} onChange={(e) => update((c) => ({ ...c, propertyId: e.target.value || null }))}>
                <option value="">Not chosen</option>
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {[p.label, formatAddress(p)].filter(Boolean).join(': ')}
                  </option>
                ))}
              </select>
            </div>
            <Field label="Valid until" type="date" value={content.validUntil ?? ''} onChange={(e) => update((c) => ({ ...c, validUntil: e.target.value || null }))} error={fieldErrors.validUntil} />
          </div>
          <div>
            <label htmlFor="estimate-intro" className="label">
              Introduction (optional)
            </label>
            <textarea
              id="estimate-intro"
              className="input min-h-[5rem]"
              placeholder="A short note to the client about the project and how you'll work together."
              value={content.introduction ?? ''}
              onChange={(e) => update((c) => ({ ...c, introduction: e.target.value }))}
              maxLength={4000}
            />
          </div>
        </section>

        {content.sections.map((s, si) => (
          <section key={s.key} className="card p-5" aria-label={`Section ${si + 1}: ${s.title || 'untitled'}`}>
            <div className="mb-3 grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
              <Field label="Section title" value={s.title} onChange={(e) => setSection(s.key, (x) => ({ ...x, title: e.target.value }))} />
              <div>
                <label htmlFor={`kind-${s.key}`} className="label">
                  Type
                </label>
                <select
                  id={`kind-${s.key}`}
                  className="input"
                  value={s.kind}
                  onChange={(e) => {
                    const kind = e.target.value as SectionKind;
                    // Keep the rules simple when the type changes: one proposed alternative, all included lines in.
                    setSection(s.key, (x) => ({
                      ...x,
                      kind,
                      lines: x.lines.map((l, i) => ({ ...l, selected: kind === 'included' ? true : kind === 'choice' ? i === 0 : false })),
                    }));
                  }}
                >
                  {SECTION_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {SECTION_KIND_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex gap-1">
                <button type="button" className="icon-btn" disabled={si === 0} onClick={() => update((c) => ({ ...c, sections: move(c.sections, si, -1) }))} aria-label={`Move section ${si + 1} up`}>
                  <ArrowUp className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={si === content.sections.length - 1}
                  onClick={() => update((c) => ({ ...c, sections: move(c.sections, si, 1) }))}
                  aria-label={`Move section ${si + 1} down`}
                >
                  <ArrowDown className="h-4 w-4" aria-hidden="true" />
                </button>
                <button type="button" className="icon-btn" onClick={() => update((c) => ({ ...c, sections: c.sections.filter((x) => x.key !== s.key) }))} aria-label={`Remove section ${si + 1}`}>
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
            <p className="mb-3 text-xs text-ivory-dim">
              {s.kind === 'included'
                ? 'Every line is in the price.'
                : s.kind === 'optional'
                  ? 'The client may add any of these. Tick the ones to include in the proposed total.'
                  : 'The client chooses one. Mark the proposed alternative; the others show their price difference.'}
            </p>
            <textarea
              className="input mb-3 min-h-[2.5rem] text-sm"
              aria-label={`Section ${si + 1} description`}
              placeholder="Description (optional)"
              value={s.description ?? ''}
              onChange={(e) => setSection(s.key, (x) => ({ ...x, description: e.target.value }))}
              maxLength={4000}
            />

            <div className="-mx-5 overflow-x-auto px-5">
              <table className="w-full min-w-[46rem] text-sm">
                <thead>
                  <tr className="text-left text-xs text-ivory-dim">
                    {s.kind !== 'included' && (
                      <th scope="col" className="w-16 pb-2 font-normal">
                        {s.kind === 'choice' ? 'Proposed' : 'In total'}
                      </th>
                    )}
                    <th scope="col" className="pb-2 font-normal">
                      Line
                    </th>
                    <th scope="col" className="w-24 pb-2 font-normal">
                      Quantity
                    </th>
                    <th scope="col" className="w-28 pb-2 font-normal">
                      Unit
                    </th>
                    <th scope="col" className="w-28 pb-2 text-right font-normal">
                      Unit price
                    </th>
                    <th scope="col" className="w-14 pb-2 text-center font-normal">
                      Tax
                    </th>
                    <th scope="col" className="w-28 pb-2 text-right font-normal">
                      {s.kind === 'choice' ? 'Difference' : 'Amount'}
                    </th>
                    <th scope="col" className="w-24 pb-2">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="align-top">
                  {s.lines.map((l, li) => {
                    const qtyBad = parseQuantity(l.quantity) === null;
                    const name = l.name || `line ${li + 1}`;
                    return (
                      <tr key={l.key} className="border-t border-white/[0.06]">
                        {s.kind !== 'included' && (
                          <td className="py-2 pr-2">
                            {s.kind === 'choice' ? (
                              <input
                                type="radio"
                                name={`proposed-${s.key}`}
                                className="mt-2.5 h-4 w-4 accent-[#b89a64]"
                                checked={l.selected}
                                onChange={() => setSection(s.key, (x) => ({ ...x, lines: x.lines.map((y) => ({ ...y, selected: y.key === l.key })) }))}
                                aria-label={`Propose ${name}`}
                              />
                            ) : (
                              <input
                                type="checkbox"
                                className="mt-2.5 h-4 w-4 accent-[#b89a64]"
                                checked={l.selected}
                                onChange={(e) => setLine(s.key, l.key, (x) => ({ ...x, selected: e.target.checked }))}
                                aria-label={`Include ${name} in the proposed total`}
                              />
                            )}
                          </td>
                        )}
                        <td className="py-2 pr-2">
                          <input className="input py-1.5" aria-label={`Line ${li + 1} description`} placeholder="What is it?" value={l.name} onChange={(e) => setLine(s.key, l.key, (x) => ({ ...x, name: e.target.value }))} />
                          <input
                            className="input mt-1 py-1 text-xs text-ivory-muted"
                            aria-label={`Line ${li + 1} details`}
                            placeholder="Details shown under the line (optional)"
                            value={l.description ?? ''}
                            onChange={(e) => setLine(s.key, l.key, (x) => ({ ...x, description: e.target.value }))}
                          />
                          <select
                            className="mt-1 rounded border-0 bg-transparent p-0 text-xs text-ivory-dim"
                            aria-label={`Line ${li + 1} type`}
                            value={l.kind}
                            onChange={(e) => setLine(s.key, l.key, (x) => ({ ...x, kind: e.target.value as LineKind, catalogItemId: e.target.value === 'custom' ? null : x.catalogItemId }))}
                          >
                            {LINE_KINDS.map((k) => (
                              <option key={k} value={k}>
                                {LINE_KIND_LABELS[k]}
                                {k !== 'custom' && l.catalogItemId && k === l.kind ? ' · from catalogue' : ''}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-2 pr-2">
                          <input
                            className={`input py-1.5 text-right tabular ${qtyBad ? 'border-danger' : ''}`}
                            inputMode="decimal"
                            aria-label={`Line ${li + 1} quantity`}
                            aria-invalid={qtyBad || undefined}
                            value={l.quantity}
                            onChange={(e) => setLine(s.key, l.key, (x) => ({ ...x, quantity: e.target.value }))}
                          />
                        </td>
                        <td className="py-2 pr-2">
                          <input className="input py-1.5" aria-label={`Line ${li + 1} unit`} value={l.unit} onChange={(e) => setLine(s.key, l.key, (x) => ({ ...x, unit: e.target.value }))} />
                        </td>
                        <td className="py-2 pr-2">
                          <MoneyCell
                            label={`Line ${li + 1} unit price`}
                            cents={l.unitPriceCents}
                            onChange={(c) => {
                              markInvalid(`${l.key}:price`, c === null);
                              if (c !== null) setLine(s.key, l.key, (x) => ({ ...x, unitPriceCents: c }));
                            }}
                          />
                        </td>
                        <td className="py-2 text-center">
                          <input
                            type="checkbox"
                            className="mt-2.5 h-4 w-4 accent-[#b89a64]"
                            checked={l.taxable}
                            onChange={(e) => setLine(s.key, l.key, (x) => ({ ...x, taxable: e.target.checked }))}
                            aria-label={`Line ${li + 1} is taxable`}
                          />
                        </td>
                        <td className="py-2 pl-2 pt-3.5 text-right tabular text-ivory">
                          {s.kind === 'choice' ? formatDifference(differences[l.key] ?? 0) : formatUsd(totals.lineAmounts[l.key] ?? 0)}
                        </td>
                        <td className="py-2 pl-2">
                          <div className="flex justify-end gap-0.5">
                            <button type="button" className="icon-btn h-8 w-8" disabled={li === 0} onClick={() => setSection(s.key, (x) => ({ ...x, lines: move(x.lines, li, -1) }))} aria-label={`Move ${name} up`}>
                              <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="icon-btn h-8 w-8"
                              disabled={li === s.lines.length - 1}
                              onClick={() => setSection(s.key, (x) => ({ ...x, lines: move(x.lines, li, 1) }))}
                              aria-label={`Move ${name} down`}
                            >
                              <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="icon-btn h-8 w-8"
                              onClick={() => {
                                markInvalid(`${l.key}:price`, false);
                                setSection(s.key, (x) => {
                                  const lines = x.lines.filter((y) => y.key !== l.key);
                                  // Removing the proposed alternative proposes the first remaining one.
                                  if (x.kind === 'choice' && l.selected && lines[0]) lines[0] = { ...lines[0], selected: true };
                                  return { ...x, lines };
                                });
                              }}
                              aria-label={`Remove ${name}`}
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {s.lines.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-4 text-center text-sm text-ivory-dim">
                        No lines yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className="btn-secondary px-3 py-1.5 text-sm" onClick={() => setPicking(s.key)}>
                <ListPlus className="h-4 w-4" aria-hidden="true" />
                Add from catalogue
              </button>
              <button
                type="button"
                className="btn-ghost px-3 py-1.5 text-sm"
                onClick={() => setSection(s.key, (x) => ({ ...x, lines: [...x.lines, emptyLine({ selected: x.kind === 'included' || (x.kind === 'choice' && !x.lines.some((y) => y.selected)) })] }))}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Custom line
              </button>
            </div>
          </section>
        ))}

        <div className="flex flex-wrap gap-2">
          {SECTION_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              className="btn-secondary px-3 py-1.5 text-sm"
              onClick={() =>
                update((c) => ({
                  ...c,
                  sections: [...c.sections, { key: newKey('s'), kind: k, title: k === 'included' ? 'Scope of work' : k === 'optional' ? 'Optional upgrades' : 'Choose your finish', description: null, lines: [] }],
                }))
              }
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {k === 'included' ? 'Section' : k === 'optional' ? 'Upgrades section' : 'Alternatives section'}
            </button>
          ))}
        </div>

        <section className="card space-y-4 p-5" aria-label="Pricing">
          <h2 className="section-title">Pricing</h2>
          <div className="grid gap-4 sm:grid-cols-[10rem_1fr_1fr_8rem]">
            <div>
              <label htmlFor="discount-kind" className="label">
                Discount
              </label>
              <select
                id="discount-kind"
                className="input"
                value={content.discount.kind}
                onChange={(e) => update((c) => ({ ...c, discount: { ...c.discount, kind: e.target.value as EstimateContent['discount']['kind'], value: 0 } }))}
              >
                <option value="none">None</option>
                <option value="percent">Percentage</option>
                <option value="amount">Fixed amount</option>
              </select>
            </div>
            {content.discount.kind === 'percent' && (
              <PercentField
                label="Discount (%)"
                bp={content.discount.value}
                max={10_000}
                onChange={(bp) => {
                  markInvalid('discount', bp === null);
                  if (bp !== null) update((c) => ({ ...c, discount: { ...c.discount, value: bp } }));
                }}
              />
            )}
            {content.discount.kind === 'amount' && (
              <div>
                <label className="label" htmlFor="discount-amount">
                  Discount ($)
                </label>
                <MoneyCell
                  key="discount-amount"
                  label="Discount ($)"
                  cents={content.discount.value}
                  className="text-left"
                  onChange={(c) => {
                    markInvalid('discount', c === null);
                    if (c !== null) update((x) => ({ ...x, discount: { ...x.discount, value: c } }));
                  }}
                />
              </div>
            )}
            {content.discount.kind !== 'none' && (
              <Field label="Discount label" placeholder="Preferred client" value={content.discount.label ?? ''} onChange={(e) => update((c) => ({ ...c, discount: { ...c.discount, label: e.target.value } }))} />
            )}
            <PercentField
              label="Tax rate (%)"
              bp={content.taxRateBp}
              max={2500}
              onChange={(bp) => {
                markInvalid('tax', bp === null);
                if (bp !== null) update((c) => ({ ...c, taxRateBp: bp }));
              }}
            />
          </div>
          <p className="text-xs text-ivory-dim">Tax applies to lines marked taxable, after their share of the discount.</p>
        </section>

        <section className="card space-y-3 p-5" aria-label="Payment schedule">
          <h2 className="section-title">Payment schedule</h2>
          <PaymentScheduleEditor payments={content.payments} amounts={totals.payments.map((p) => p.amountCents)} onChange={(payments) => update((c) => ({ ...c, payments }))} onInvalid={(bad) => markInvalid('schedule', bad)} />
        </section>

        <section className="card space-y-2 p-5" aria-label="Terms">
          <label htmlFor="estimate-terms" className="section-title block">
            Terms & conditions
          </label>
          <textarea id="estimate-terms" className="input min-h-[10rem] text-sm" value={content.terms ?? ''} onChange={(e) => update((c) => ({ ...c, terms: e.target.value }))} maxLength={20000} />
        </section>
      </div>

      {/* Wide screens: a side panel. Otherwise: a bar pinned to the bottom of the window, so the total and Save stay in reach. */}
      <aside className="sticky bottom-3 z-20 space-y-4 2xl:bottom-auto 2xl:top-20 2xl:self-start">
        <section className="card flex flex-wrap items-center gap-x-5 gap-y-2 p-4 shadow-2xl shadow-black/60 2xl:block 2xl:p-5 2xl:shadow-none" aria-label="Totals">
          <h2 className="section-title mb-3 hidden 2xl:block">Proposed total</h2>
          <dl className="space-y-1.5 text-sm">
            <div className="hidden 2xl:block">
              <Row label="Subtotal" value={formatUsd(totals.subtotalCents)} />
            </div>
            {totals.discountCents > 0 && (
              <div className="hidden 2xl:block">
                <Row label={content.discount.label || 'Discount'} value={`−${formatUsd(totals.discountCents)}`} />
              </div>
            )}
            {content.taxRateBp > 0 && (
              <div className="hidden 2xl:block">
                <Row label={`Tax (${bpToInput(content.taxRateBp)}%)`} value={formatUsd(totals.taxCents)} />
              </div>
            )}
            <div className="flex items-baseline justify-between gap-4 2xl:border-t 2xl:border-white/[0.08] 2xl:pt-2">
              <dt className="text-ivory-muted">Total</dt>
              <dd className="font-display text-3xl font-light tabular text-ivory">{formatUsd(totals.totalCents)}</dd>
            </div>
          </dl>
          <p className={`min-w-0 flex-1 truncate text-xs 2xl:hidden ${problems.length ? 'text-ivory-muted' : 'text-teal-300'}`}>
            {problems.length ? `Before issuing: ${problems[0]}${problems.length > 1 ? ` (+${problems.length - 1} more)` : ''}` : 'Ready to issue.'}
          </p>
          {error && (
            <div className="w-full 2xl:mt-3">
              <Alert tone="error">{error}</Alert>
            </div>
          )}
          <div className="flex gap-2 2xl:mt-4 2xl:flex-col">
            <button type="button" className="btn-primary" disabled={busy || !dirty} onClick={() => void save()}>
              {busy && <Spinner />}
              {dirty ? 'Save draft' : 'Saved'}
            </button>
            <button type="button" className="btn-secondary" disabled={busy || problems.length > 0} onClick={() => (dirty ? void save(true) : onIssue(version))}>
              {dirty ? 'Save & issue…' : 'Issue…'}
            </button>
          </div>
        </section>
        <section className="card hidden p-5 2xl:block" aria-label="Before issuing">
          <h2 className="section-title mb-2">Before issuing</h2>
          {problems.length === 0 ? (
            <p className="text-sm text-teal-300">Ready to issue.</p>
          ) : (
            <ul className="list-disc space-y-1 pl-4 text-sm text-ivory-muted">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </section>
      </aside>

      {picking && <CatalogPicker onClose={() => setPicking(null)} onAdd={(items) => (addCatalogItems(picking, items), setPicking(null))} />}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-ivory-muted">{label}</dt>
      <dd className="tabular text-ivory">{value}</dd>
    </div>
  );
}

export function PercentField({ label, bp, max, onChange }: { label: string; bp: number; max: number; onChange: (bp: number | null) => void }) {
  const [text, setText] = useState(bpToInput(bp));
  const [error, setError] = useState<string | undefined>();
  return (
    <Field
      label={label}
      inputMode="decimal"
      value={text}
      error={error}
      onChange={(e) => {
        setText(e.target.value);
        const parsed = parsePercent(e.target.value);
        const ok = parsed !== null && parsed <= max;
        setError(ok ? undefined : `Use a number from 0 to ${max / 100}, with up to two decimals.`);
        onChange(ok ? parsed : null);
      }}
    />
  );
}

/** Deposit, progress payments and a final payment that is always the balance. */
export function PaymentScheduleEditor({
  payments,
  amounts,
  onChange,
  onInvalid,
}: {
  payments: PaymentTerm[];
  /** Calculated amounts, in the same order, when a total is known. */
  amounts?: number[];
  onChange: (payments: PaymentTerm[]) => void;
  onInvalid?: (bad: boolean) => void;
}) {
  const [bad, setBad] = useState<Set<number>>(new Set());
  useEffect(() => onInvalid?.(bad.size > 0), [bad]);
  const set = (i: number, patch: Partial<PaymentTerm>) => onChange(payments.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const flag = (i: number, isBad: boolean) =>
    setBad((prev) => {
      const next = new Set(prev);
      if (isBad) next.add(i);
      else next.delete(i);
      return next;
    });
  const finalIndex = payments.findIndex((p) => p.kind === 'final');
  return (
    <div className="space-y-2">
      {payments.map((p, i) => (
        <div key={i} className="grid gap-2 rounded-lg border border-white/[0.06] p-3 sm:grid-cols-[9rem_1fr_1fr_9rem_8rem_auto] sm:items-center">
          <select
            className="input py-1.5"
            aria-label={`Payment ${i + 1} type`}
            value={p.kind}
            disabled={p.kind === 'final'}
            onChange={(e) => set(i, { kind: e.target.value as PaymentTerm['kind'] })}
          >
            {(p.kind === 'final' ? (['final'] as const) : i === 0 ? (['deposit', 'progress'] as const) : (['progress'] as const)).map((k) => (
              <option key={k} value={k}>
                {PAYMENT_KIND_LABELS[k]}
              </option>
            ))}
          </select>
          <input className="input py-1.5" aria-label={`Payment ${i + 1} name`} value={p.label} onChange={(e) => set(i, { label: e.target.value })} />
          <input className="input py-1.5" aria-label={`Payment ${i + 1} due`} placeholder="When, e.g. On cabinet delivery" value={p.due ?? ''} onChange={(e) => set(i, { due: e.target.value || null })} />
          {p.kind === 'final' ? (
            <span className="text-sm text-ivory-dim sm:col-span-1">The balance</span>
          ) : (
            <div className="flex gap-1">
              <select
                className="input w-16 px-2 py-1.5"
                aria-label={`Payment ${i + 1} basis`}
                value={p.percentBp !== null ? 'percent' : 'amount'}
                onChange={(e) => (flag(i, false), set(i, e.target.value === 'percent' ? { percentBp: 1000, amountCents: null } : { percentBp: null, amountCents: 0 }))}
              >
                <option value="percent">%</option>
                <option value="amount">$</option>
              </select>
              {p.percentBp !== null ? (
                <PercentInput key={`pct-${i}`} label={`Payment ${i + 1} percentage`} bp={p.percentBp} onChange={(bp) => (flag(i, bp === null), bp !== null && set(i, { percentBp: bp }))} />
              ) : (
                <MoneyCell key={`amt-${i}`} label={`Payment ${i + 1} amount`} cents={p.amountCents ?? 0} onChange={(c) => (flag(i, c === null), c !== null && set(i, { amountCents: c }))} />
              )}
            </div>
          )}
          <span className="text-right tabular text-ivory">{amounts?.[i] !== undefined ? formatUsd(amounts[i]!) : ''}</span>
          <div className="flex justify-end">
            {p.kind !== 'final' && (
              <button type="button" className="icon-btn h-8 w-8" onClick={() => (flag(i, false), onChange(payments.filter((_, j) => j !== i)))} aria-label={`Remove payment ${i + 1}`}>
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      ))}
      <button
        type="button"
        className="btn-ghost px-3 py-1.5 text-sm"
        disabled={payments.length >= 12}
        onClick={() => {
          const next = [...payments];
          next.splice(finalIndex === -1 ? next.length : finalIndex, 0, { kind: next.length && next[0]!.kind !== 'final' ? 'progress' : 'deposit', label: 'Progress payment', due: null, percentBp: 1000, amountCents: null });
          if (finalIndex === -1) next.push({ kind: 'final', label: 'Final payment', due: 'On completion', percentBp: null, amountCents: null });
          onChange(next);
        }}
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
        Add payment
      </button>
    </div>
  );
}

function PercentInput({ label, bp, onChange }: { label: string; bp: number; onChange: (bp: number | null) => void }) {
  const [text, setText] = useState(bpToInput(bp));
  const [bad, setBad] = useState(false);
  return (
    <input
      className={`input py-1.5 text-right tabular ${bad ? 'border-danger' : ''}`}
      inputMode="decimal"
      aria-label={label}
      aria-invalid={bad || undefined}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const parsed = parsePercent(e.target.value);
        const ok = parsed !== null && parsed >= 1 && parsed <= 10_000;
        setBad(!ok);
        onChange(ok ? parsed : null);
      }}
    />
  );
}

/** Search the catalogue and add one or more items to a section. */
function CatalogPicker({ onClose, onAdd }: { onClose: () => void; onAdd: (items: CatalogItem[]) => void }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [chosen, setChosen] = useState<Map<string, CatalogItem>>(new Map());
  useEffect(() => {
    const ctrl = new AbortController();
    const t = window.setTimeout(() => {
      apiGet<{ items: CatalogItem[] }>(`/api/catalog${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`, ctrl.signal)
        .then((r) => setItems(r.items))
        .catch(() => {});
    }, 200);
    return () => {
      window.clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);
  return (
    <Dialog
      title="Add from catalogue"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" disabled={!chosen.size} onClick={() => onAdd([...chosen.values()])}>
            Add {chosen.size || ''} {chosen.size === 1 ? 'item' : 'items'}
          </button>
        </>
      }
    >
      <label className="relative block">
        <span className="sr-only">Search the catalogue</span>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ivory-dim" aria-hidden="true" />
        <input type="search" className="input pl-9" placeholder="Search services, labor and materials" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      {!items ? (
        <p className="flex items-center gap-2 text-sm text-ivory-muted" role="status">
          <Spinner /> Loading…
        </p>
      ) : items.length === 0 ? (
        <p className="text-sm text-ivory-dim">Nothing matches. Owners and administrators add items under Estimates → Catalogue.</p>
      ) : (
        <ul className="max-h-80 divide-y divide-white/[0.06] overflow-y-auto rounded-md border border-white/[0.07]" aria-label="Catalogue items">
          {items.map((i) => (
            <li key={i.id}>
              <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5 text-sm hover:bg-white/[0.03]">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 accent-[#b89a64]"
                  checked={chosen.has(i.id)}
                  onChange={(e) =>
                    setChosen((prev) => {
                      const next = new Map(prev);
                      if (e.target.checked) next.set(i.id, i);
                      else next.delete(i.id);
                      return next;
                    })
                  }
                />
                <span className="min-w-0 flex-1">
                  <span className="text-ivory">{i.name}</span>
                  <span className="block text-xs text-ivory-dim">
                    {CATALOG_KIND_LABELS[i.kind]}
                    {i.code ? ` · ${i.code}` : ''}
                    {i.taxable ? ' · taxable' : ''}
                  </span>
                </span>
                <span className="tabular text-ivory-muted">
                  {formatUsd(i.unitPriceCents)} / {i.unit}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

