import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { customerNumber, PREFERRED_CONTACT_LABELS, PREFERRED_CONTACTS, type CustomerDetailResponse, type CustomerKind, type CustomerOwnersResponse } from '@velluto/shared';
import { useSession } from '../../auth/AuthProvider';
import { ApiError, apiPost } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';
import { emptyProperty, matchedOnText, propertyPayload, PropertyFields, useCustomerMatches, type PropertyFormValue } from '../../components/customers';
import { Alert, Dialog, Field, SelectField, Spinner } from '../../components/ui';

export function KindToggle({ value, onChange }: { value: CustomerKind; onChange: (v: CustomerKind) => void }) {
  return (
    <div className="flex gap-1 rounded-lg border border-white/[0.07] bg-onyx-900 p-1" role="group" aria-label="Customer type">
      {(
        [
          ['individual', 'Homeowner / individual'],
          ['business', 'Business'],
        ] as const
      ).map(([k, label]) => (
        <button
          key={k}
          type="button"
          aria-pressed={value === k}
          onClick={() => onChange(k)}
          className={`flex-1 rounded-md px-3 py-1.5 text-sm transition-colors ${value === k ? 'bg-gold/15 text-gold-light' : 'text-ivory-muted hover:text-ivory'}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Add a customer directly (most arrive by converting a lead). Warns about likely duplicates while typing. */
export function NewCustomerDialog({ onClose }: { onClose: () => void }) {
  const { user } = useSession();
  const navigate = useNavigate();
  const owners = useApiData<CustomerOwnersResponse>('/api/customers/owners').data?.items ?? [];
  const [form, setForm] = useState({
    kind: 'individual' as CustomerKind,
    name: '',
    companyName: '',
    phone: '',
    email: '',
    preferredContact: '',
    ownerUserId: user.id,
    note: '',
  });
  const [withProperty, setWithProperty] = useState(true);
  const [property, setProperty] = useState<PropertyFormValue>(emptyProperty());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const matches = useCustomerMatches(form.email, form.phone);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setErrors({});
    try {
      const created = await apiPost<CustomerDetailResponse>('/api/customers', {
        kind: form.kind,
        name: form.name,
        companyName: form.kind === 'business' ? form.companyName : null,
        phone: form.phone,
        email: form.email,
        preferredContact: form.preferredContact || null,
        ownerUserId: form.ownerUserId || null,
        note: form.note,
        ...(withProperty ? { property: propertyPayload(property) } : {}),
      });
      navigate(`/customers/${created.customer.id}`);
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fieldErrors);
        setError(err.message);
      } else setError('Something went wrong. Please try again.');
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="New customer"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="new-customer-form" className="btn-primary" disabled={busy}>
            {busy && <Spinner />}
            Create customer
          </button>
        </>
      }
    >
      <form id="new-customer-form" className="space-y-4" onSubmit={(e) => void submit(e)} noValidate>
        {error && <Alert tone="error">{error}</Alert>}
        <KindToggle value={form.kind} onChange={(kind) => setForm((f) => ({ ...f, kind }))} />
        {form.kind === 'business' && <Field label="Business name" value={form.companyName} onChange={set('companyName')} error={errors.companyName} autoComplete="off" />}
        <Field label={form.kind === 'business' ? 'Contact name' : 'Name'} value={form.name} onChange={set('name')} error={errors.name} autoComplete="off" />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Phone" type="tel" value={form.phone} onChange={set('phone')} error={errors.phone} autoComplete="off" />
          <Field label="Email" type="email" value={form.email} onChange={set('email')} error={errors.email} autoComplete="off" hint="An email or a phone number is needed." />
        </div>
        {matches.length > 0 && (
          <div>
            <Alert tone="info">
              <p className="font-medium">This may be an existing customer:</p>
              <ul className="mt-1 space-y-0.5">
                {matches.map((m) => (
                  <li key={m.id}>
                    <Link to={`/customers/${m.id}`} className="text-gold-light hover:underline" onClick={onClose}>
                      {customerNumber(m.number)} {m.companyName ?? m.name}
                    </Link>{' '}
                    <span className="text-ivory-dim">
                      ({matchedOnText(m.matchedOn)}
                      {m.status === 'archived' ? ', archived' : ''})
                    </span>
                  </li>
                ))}
              </ul>
            </Alert>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Preferred contact"
            value={form.preferredContact}
            onChange={(v) => setForm((f) => ({ ...f, preferredContact: v }))}
            options={[{ value: '', label: 'No preference' }, ...PREFERRED_CONTACTS.map((p) => ({ value: p, label: PREFERRED_CONTACT_LABELS[p] }))]}
          />
          <SelectField
            label="Account owner"
            value={form.ownerUserId}
            onChange={(v) => setForm((f) => ({ ...f, ownerUserId: v }))}
            options={[{ value: '', label: 'Nobody yet' }, ...owners.map((o) => ({ value: o.id, label: o.id === user.id ? `${o.fullName} (me)` : o.fullName }))]}
          />
        </div>

        <label className="flex items-center gap-2 text-sm text-ivory-muted">
          <input type="checkbox" className="h-4 w-4 accent-[#b89a64]" checked={withProperty} onChange={(e) => setWithProperty(e.target.checked)} />
          Add the property where the work will be
        </label>
        {withProperty && (
          <fieldset className="space-y-4 rounded-lg border border-white/[0.07] p-4">
            <legend className="px-1 text-xs uppercase tracking-wider text-ivory-dim">Property</legend>
            <PropertyFields value={property} onChange={(p) => setProperty((v) => ({ ...v, ...p }))} errors={errors} prefix="property." />
          </fieldset>
        )}

        <div>
          <label htmlFor="new-customer-note" className="label">
            Note (optional)
          </label>
          <textarea id="new-customer-note" className="input min-h-[4rem]" value={form.note} onChange={set('note')} maxLength={4000} />
        </div>
      </form>
    </Dialog>
  );
}
