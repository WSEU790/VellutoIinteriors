import { useEffect, useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import {
  customerNumber,
  formatAddress,
  RENOVATION_TYPES,
  type AssigneesResponse,
  type CustomerDetailResponse,
  type CustomerListResponse,
  type OpportunityDetailResponse,
  type PipelineStagesResponse,
} from '@velluto/shared';
import { useSession } from '../../auth/AuthProvider';
import { ApiError, apiGet, apiPost } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';
import { MoneyInput } from '../../components/pipeline';
import { Alert, Dialog, Field, SelectField, Spinner } from '../../components/ui';

export interface OpportunityPreset {
  customer?: { id: string; number: number; name: string };
  leadId?: string;
  title?: string;
  service?: string | null;
  valueCents?: number | null;
}

/** Add a job to the pipeline: for a customer chosen here, or one (and a lead) passed in. */
export function NewOpportunityDialog({ onClose, preset = {} }: { onClose: () => void; preset?: OpportunityPreset }) {
  const { user } = useSession();
  const navigate = useNavigate();
  const serviceListId = useId();
  const stages = (useApiData<PipelineStagesResponse>('/api/pipeline/stages').data?.items ?? []).filter((s) => s.active);
  const owners = useApiData<AssigneesResponse>('/api/opportunities/owners').data?.items ?? [];

  const [customer, setCustomer] = useState(preset.customer ?? null);
  const detail = useApiData<CustomerDetailResponse>(customer ? `/api/customers/${customer.id}` : null).data;
  const properties = detail?.customer.id === customer?.id ? (detail?.properties.filter((p) => !p.archived) ?? []) : [];

  const [form, setForm] = useState({
    title: preset.title ?? '',
    service: preset.service ?? '',
    propertyId: '',
    stageId: '',
    expectedCloseOn: '',
    ownerUserId: user.id,
    note: '',
  });
  const [valueCents, setValueCents] = useState<number | null>(preset.valueCents ?? null);
  const [valueOk, setValueOk] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // Default to the customer's primary property.
  useEffect(() => {
    if (!properties.length) return;
    setForm((f) => (f.propertyId ? f : { ...f, propertyId: (properties.find((p) => p.isPrimary) ?? properties[0]!).id }));
  }, [detail]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!customer) return setErrors({ customerId: 'Choose a customer.' });
    if (!valueOk) return;
    setBusy(true);
    setErrors({});
    try {
      const created = await apiPost<OpportunityDetailResponse>('/api/opportunities', {
        customerId: customer.id,
        ...(preset.leadId ? { leadId: preset.leadId } : {}),
        title: form.title,
        service: form.service,
        propertyId: form.propertyId || null,
        ...(form.stageId ? { stageId: form.stageId } : {}),
        valueCents,
        expectedCloseOn: form.expectedCloseOn || null,
        ownerUserId: form.ownerUserId || null,
        note: form.note,
      });
      navigate(`/pipeline/${created.opportunity.id}`);
    } catch (err) {
      setErrors(err instanceof ApiError ? { form: err.message, ...err.fieldErrors } : { form: 'Something went wrong. Please try again.' });
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={preset.leadId ? 'Add to the sales pipeline' : 'New opportunity'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="new-opportunity-form" className="btn-primary" disabled={busy || !valueOk}>
            {busy && <Spinner />}
            Create opportunity
          </button>
        </>
      }
    >
      <form id="new-opportunity-form" className="space-y-4" onSubmit={(e) => void submit(e)} noValidate>
        {errors.form && <Alert tone="error">{errors.form}</Alert>}
        {customer ? (
          <div>
            <p className="label">Customer</p>
            <div className="flex items-center justify-between gap-2 rounded-md border border-white/10 bg-onyx-900 px-3 py-2.5 text-sm">
              <span className="text-ivory">
                {customerNumber(customer.number)} {customer.name}
              </span>
              {!preset.customer && (
                <button type="button" className="btn-ghost py-0.5 text-xs" onClick={() => setCustomer(null)}>
                  Change
                </button>
              )}
            </div>
          </div>
        ) : (
          <CustomerPicker onPick={(c) => (setCustomer(c), setForm((f) => ({ ...f, propertyId: '' })))} error={errors.customerId} />
        )}
        <Field label="Title" placeholder="Kitchen remodel, Ocean Ave" value={form.title} onChange={set('title')} error={errors.title} autoComplete="off" />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Service" value={form.service} onChange={set('service')} list={serviceListId} error={errors.service} autoComplete="off" />
          <MoneyInput label="Value ($)" cents={valueCents} onChange={(c, ok) => (setValueCents(c), setValueOk(ok))} error={errors.valueCents} />
        </div>
        <datalist id={serviceListId}>
          {RENOVATION_TYPES.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
        {customer && (
          <SelectField
            label="Property"
            value={form.propertyId}
            onChange={(v) => setForm((f) => ({ ...f, propertyId: v }))}
            options={[{ value: '', label: properties.length ? 'Not chosen yet' : 'No properties on file' }, ...properties.map((p) => ({ value: p.id, label: [p.label, formatAddress(p)].filter(Boolean).join(': ') }))]}
          />
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Stage"
            value={form.stageId}
            onChange={(v) => setForm((f) => ({ ...f, stageId: v }))}
            options={[{ value: '', label: stages[0] ? `${stages[0].name} (first stage)` : 'First stage' }, ...stages.slice(1).map((s) => ({ value: s.id, label: `${s.name} (${s.probability}%)` }))]}
          />
          <Field label="Expected close" type="date" value={form.expectedCloseOn} onChange={set('expectedCloseOn')} error={errors.expectedCloseOn} />
        </div>
        <SelectField
          label="Owner"
          value={form.ownerUserId}
          onChange={(v) => setForm((f) => ({ ...f, ownerUserId: v }))}
          options={[{ value: '', label: 'Unassigned' }, ...owners.map((o) => ({ value: o.id, label: o.id === user.id ? `${o.fullName} (me)` : o.fullName }))]}
        />
        <div>
          <label htmlFor="new-opportunity-note" className="label">
            Note (optional)
          </label>
          <textarea id="new-opportunity-note" className="input min-h-[4rem]" value={form.note} onChange={set('note')} maxLength={4000} />
        </div>
      </form>
    </Dialog>
  );
}

/** Search customers by name, phone, email, address or number, and pick one. */
function CustomerPicker({ onPick, error }: { onPick: (c: { id: string; number: number; name: string }) => void; error?: string }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<CustomerListResponse['items'] | null>(null);
  const inputId = useId();
  useEffect(() => {
    if (q.trim().length < 2) return setResults(null);
    const ctrl = new AbortController();
    const t = window.setTimeout(() => {
      apiGet<CustomerListResponse>(`/api/customers?limit=8&q=${encodeURIComponent(q.trim())}`, ctrl.signal)
        .then((r) => setResults(r.items))
        .catch(() => {});
    }, 250);
    return () => {
      window.clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);
  return (
    <div>
      <label htmlFor={inputId} className="label">
        Customer
      </label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ivory-dim" aria-hidden="true" />
        <input
          id={inputId}
          type="search"
          className="input pl-9"
          placeholder="Search name, phone, email, address or C-number"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-invalid={error ? true : undefined}
          autoComplete="off"
        />
      </div>
      {error && <p className="mt-1.5 text-xs text-danger">{error}</p>}
      {results && (
        <ul className="mt-2 max-h-56 divide-y divide-white/[0.06] overflow-y-auto rounded-md border border-white/[0.07]" aria-label="Matching customers">
          {results.length === 0 && <li className="px-3 py-2.5 text-sm text-ivory-dim">No customers match. Add them under Customers first.</li>}
          {results.map((c) => (
            <li key={c.id}>
              <button type="button" className="w-full px-3 py-2.5 text-left text-sm hover:bg-white/[0.04]" onClick={() => onPick({ id: c.id, number: c.number, name: c.name })}>
                <span className="text-ivory">
                  {customerNumber(c.number)} {c.kind === 'business' && c.companyName ? c.companyName : c.name}
                </span>
                <span className="block truncate text-xs text-ivory-dim">{c.primaryAddress ?? c.phone ?? c.email}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
