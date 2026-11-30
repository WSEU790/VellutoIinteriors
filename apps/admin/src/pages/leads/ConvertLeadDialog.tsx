import { useEffect, useState, type FormEvent } from 'react';
import {
  customerNumber,
  type CustomerKind,
  type CustomerMatch,
  type CustomerMatchesResponse,
  type LeadDetail,
  type LeadDetailResponse,
  type PipelineStagesResponse,
} from '@velluto/shared';
import { ApiError, apiGet, apiPost } from '../../lib/api';
import { emptyProperty, matchedOnText, propertyFromLocation, propertyPayload, PropertyFields, type PropertyFormValue } from '../../components/customers';
import { formatMoney } from '../../lib/format';
import { useApiData } from '../../lib/useApiData';
import { defaultOpportunityTitle } from '../../components/pipeline';
import { Alert, Dialog, Field, SelectField, Spinner } from '../../components/ui';
import { KindToggle } from '../customers/NewCustomerDialog';

type PropertyChoice = 'new' | 'none' | string;

/**
 * Links a lead to a customer: an existing one with the same email or phone,
 * or a new one prefilled from the lead, and optionally a property.
 */
export function ConvertLeadDialog({
  lead,
  canPipeline = false,
  onClose,
  onConverted,
}: {
  lead: LeadDetail;
  canPipeline?: boolean;
  onClose: () => void;
  onConverted: (d: LeadDetailResponse) => void;
}) {
  // Lost or archived leads stay out of the pipeline until reopened.
  const pipelineAllowed = canPipeline && lead.status !== 'lost' && lead.status !== 'archived';
  const [toPipeline, setToPipeline] = useState(pipelineAllowed);
  const [opportunity, setOpportunity] = useState({ title: defaultOpportunityTitle(lead), stageId: '', expectedCloseOn: '' });
  const stages = (useApiData<PipelineStagesResponse>(pipelineAllowed ? '/api/pipeline/stages' : null).data?.items ?? []).filter((s) => s.active);
  const [matches, setMatches] = useState<CustomerMatch[] | null>(null);
  const [target, setTarget] = useState<'new' | string>('new');
  const [customer, setCustomer] = useState({ kind: 'individual' as CustomerKind, name: lead.name, companyName: '', email: lead.email ?? '', phone: lead.phone ?? '' });
  const [propertyChoice, setPropertyChoice] = useState<PropertyChoice>('new');
  const [property, setProperty] = useState<PropertyFormValue>(emptyProperty(propertyFromLocation(lead.location)));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  // Look for existing customers first: repeat clients and duplicate enquiries.
  useEffect(() => {
    const q = new URLSearchParams();
    if (lead.email) q.set('email', lead.email);
    if (lead.phone) q.set('phone', lead.phone);
    if (!q.toString()) return setMatches([]);
    const ctrl = new AbortController();
    apiGet<CustomerMatchesResponse>(`/api/customers/matches?${q.toString()}`, ctrl.signal)
      .then((r) => {
        const usable = r.items.filter((m) => m.status === 'active');
        setMatches(usable);
        if (usable[0]) chooseTarget(usable[0].id, usable);
      })
      .catch(() => setMatches([]));
    return () => ctrl.abort();
  }, [lead.id]);

  const chooseTarget = (next: string, list = matches ?? []) => {
    setTarget(next);
    const chosen = list.find((m) => m.id === next);
    // An existing customer's primary property is the likeliest place for the work.
    setPropertyChoice(chosen ? (chosen.properties.find((p) => p.isPrimary)?.id ?? chosen.properties[0]?.id ?? 'none') : 'new');
  };

  const chosen = matches?.find((m) => m.id === target) ?? null;
  const set = (k: keyof typeof customer) => (e: { target: { value: string } }) => setCustomer((c) => ({ ...c, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    const body: Record<string, unknown> = chosen
      ? { customerId: chosen.id }
      : { customer: { ...customer, companyName: customer.kind === 'business' ? customer.companyName : null } };
    if (propertyChoice === 'new') body.property = propertyPayload(property);
    else if (propertyChoice !== 'none') body.propertyId = propertyChoice;
    if (pipelineAllowed && toPipeline) {
      body.opportunity = { title: opportunity.title, ...(opportunity.stageId ? { stageId: opportunity.stageId } : {}), expectedCloseOn: opportunity.expectedCloseOn || null };
    }
    try {
      onConverted(await apiPost<LeadDetailResponse>(`/api/leads/${lead.id}/convert`, body));
    } catch (err) {
      if (err instanceof ApiError) {
        // Nested customer fields come back as "customer.email" and so on.
        const flat = Object.fromEntries(Object.entries(err.fieldErrors).map(([k, v]) => [k.replace(/^customer\./, ''), v]));
        setErrors({ form: err.message, ...flat });
      } else setErrors({ form: 'Something went wrong. Please try again.' });
      setBusy(false);
    }
  };

  const radio = 'mt-0.5 h-4 w-4 accent-[#b89a64]';
  const option = (selected: boolean) =>
    `flex cursor-pointer gap-3 rounded-lg border p-3 text-sm transition-colors ${selected ? 'border-gold/50 bg-gold/[0.06]' : 'border-white/[0.07] hover:border-white/15'}`;

  return (
    <Dialog
      title="Convert to customer"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="convert-lead-form" className="btn-primary" disabled={busy || matches === null}>
            {busy && <Spinner />}
            {chosen ? `Link to ${customerNumber(chosen.number)}` : 'Create customer'}
          </button>
        </>
      }
    >
      <form id="convert-lead-form" className="space-y-4" onSubmit={(e) => void submit(e)} noValidate>
        {errors.form && <Alert tone="error">{errors.form}</Alert>}
        {matches === null ? (
          <p className="flex items-center gap-2 text-sm text-ivory-muted" role="status">
            <Spinner /> Checking for existing customers…
          </p>
        ) : (
          <fieldset className="space-y-2">
            <legend className="label">Customer</legend>
            {matches.length > 0 && <p className="text-xs text-ivory-dim">Existing customers with the same contact details:</p>}
            {matches.map((m) => (
              <label key={m.id} className={option(target === m.id)}>
                <input type="radio" name="convert-target" className={radio} checked={target === m.id} onChange={() => chooseTarget(m.id)} />
                <span>
                  <span className="text-ivory">
                    {customerNumber(m.number)} {m.companyName ?? m.name}
                  </span>
                  <span className="block text-xs text-ivory-dim">
                    {[m.email, m.phone].filter(Boolean).join(' · ')} ({matchedOnText(m.matchedOn)})
                  </span>
                </span>
              </label>
            ))}
            <label className={option(target === 'new')}>
              <input type="radio" name="convert-target" className={radio} checked={target === 'new'} onChange={() => chooseTarget('new')} />
              <span className="text-ivory">Create a new customer</span>
            </label>
          </fieldset>
        )}

        {matches !== null && !chosen && (
          <div className="space-y-4 rounded-lg border border-white/[0.07] p-4">
            <KindToggle value={customer.kind} onChange={(kind) => setCustomer((c) => ({ ...c, kind }))} />
            {customer.kind === 'business' && <Field label="Business name" value={customer.companyName} onChange={set('companyName')} error={errors.companyName} />}
            <Field label={customer.kind === 'business' ? 'Contact name' : 'Name'} value={customer.name} onChange={set('name')} error={errors.name} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Phone" type="tel" value={customer.phone} onChange={set('phone')} error={errors.phone} />
              <Field label="Email" type="email" value={customer.email} onChange={set('email')} error={errors.email} />
            </div>
            <p className="text-xs text-ivory-dim">The lead's source and owner carry over to the customer.</p>
          </div>
        )}

        {matches !== null && (
          <fieldset className="space-y-2">
            <legend className="label">Property for this work</legend>
            {chosen?.properties.map((p) => (
              <label key={p.id} className={option(propertyChoice === p.id)}>
                <input type="radio" name="convert-property" className={radio} checked={propertyChoice === p.id} onChange={() => setPropertyChoice(p.id)} />
                <span className="text-ivory">
                  {p.address}
                  {p.isPrimary && <span className="ml-2 text-xs text-ivory-dim">Primary</span>}
                </span>
              </label>
            ))}
            <label className={option(propertyChoice === 'new')}>
              <input type="radio" name="convert-property" className={radio} checked={propertyChoice === 'new'} onChange={() => setPropertyChoice('new')} />
              <span className="text-ivory">{chosen ? 'A different address' : 'Add the address'}</span>
            </label>
            <label className={option(propertyChoice === 'none')}>
              <input type="radio" name="convert-property" className={radio} checked={propertyChoice === 'none'} onChange={() => setPropertyChoice('none')} />
              <span className="text-ivory">Not yet</span>
            </label>
            {errors.propertyId && <p className="text-xs text-danger">{errors.propertyId}</p>}
            {propertyChoice === 'new' && (
              <div className="rounded-lg border border-white/[0.07] p-4">
                <PropertyFields value={property} onChange={(p) => setProperty((v) => ({ ...v, ...p }))} errors={errors} prefix="property." />
              </div>
            )}
          </fieldset>
        )}

        {matches !== null && pipelineAllowed && (
          <fieldset className="space-y-3">
            <legend className="sr-only">Sales pipeline</legend>
            <label className="flex items-center gap-2 text-sm text-ivory">
              <input type="checkbox" className="h-4 w-4 accent-[#b89a64]" checked={toPipeline} onChange={(e) => setToPipeline(e.target.checked)} />
              Add to the sales pipeline
            </label>
            {toPipeline && (
              <div className="space-y-4 rounded-lg border border-white/[0.07] p-4">
                <Field label="Opportunity title" value={opportunity.title} onChange={(e) => setOpportunity((o) => ({ ...o, title: e.target.value }))} error={errors['opportunity.title']} />
                {lead.status === 'won' ? (
                  <p className="text-xs text-ivory-dim">This lead is already won, so it goes in as a won opportunity{lead.estimatedValueCents !== null ? ` worth ${formatMoney(lead.estimatedValueCents)}` : ''}.</p>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <SelectField
                      label="Stage"
                      value={opportunity.stageId}
                      onChange={(v) => setOpportunity((o) => ({ ...o, stageId: v }))}
                      options={[{ value: '', label: stages[0] ? `${stages[0].name} (first stage)` : 'First stage' }, ...stages.slice(1).map((s) => ({ value: s.id, label: s.name }))]}
                    />
                    <Field
                      label="Expected close"
                      type="date"
                      value={opportunity.expectedCloseOn}
                      onChange={(e) => setOpportunity((o) => ({ ...o, expectedCloseOn: e.target.value }))}
                      error={errors['opportunity.expectedCloseOn']}
                    />
                  </div>
                )}
                <p className="text-xs text-ivory-dim">Its value starts from the lead's estimate, and the lead's status will follow the opportunity from now on.</p>
              </div>
            )}
          </fieldset>
        )}
      </form>
    </Dialog>
  );
}
