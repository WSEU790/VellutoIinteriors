import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Archive, ArrowLeft, Building, MapPin, Pencil, Plus, RotateCcw, Star } from 'lucide-react';
import {
  customerNumber,
  formatAddress,
  MAINTENANCE_PLAN_LABELS,
  PREFERRED_CONTACT_LABELS,
  PREFERRED_CONTACTS,
  type CustomerDetail,
  type CustomerDetailResponse,
  type CustomerKind,
  type CustomerOwnersResponse,
  type LeadSourceInfo,
  type PropertyInfo,
} from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { ApiError, apiPatch, apiPost } from '../../lib/api';
import { formatDate, formatMoney } from '../../lib/format';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { describeCustomerEntry, emptyProperty, mapLink, MaintenanceBadge, matchedOnText, propertyPayload, PropertyFields, propertyToForm, type PropertyFormValue } from '../../components/customers';
import { LeadStatusBadge } from '../../components/leads';
import { CloseDate, OpportunityBadge } from '../../components/pipeline';
import { NewOpportunityDialog } from '../pipeline/NewOpportunityDialog';
import { ProjectsCard } from '../../components/projects';
import { Card, ContactButtons, Detail, errorText, LogActivityForm, Timeline } from '../../components/record';
import { Alert, Dialog, Field, SelectField, Spinner } from '../../components/ui';
import { KindToggle } from './NewCustomerDialog';

export const displayName = (c: Pick<CustomerDetail, 'kind' | 'name' | 'companyName'>) => (c.kind === 'business' && c.companyName ? c.companyName : c.name);

export default function CustomerPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const canWrite = can('customers:write');
  const { data, setData, error, loading } = useApiData<CustomerDetailResponse>(`/api/customers/${id}`);
  const owners = useApiData<CustomerOwnersResponse>(canWrite ? '/api/customers/owners' : null).data?.items ?? [];
  const sources = useApiData<{ items: LeadSourceInfo[] }>(canWrite && can('marketing:read') ? '/api/marketing/sources' : null).data?.items ?? [];
  useDocumentTitle(data ? displayName(data.customer) : 'Customer');

  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [propertyDialog, setPropertyDialog] = useState<PropertyInfo | 'new' | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [newOpportunity, setNewOpportunity] = useState(false);

  const run = async (request: () => Promise<CustomerDetailResponse>, done?: string) => {
    setBusy(true);
    setMessage(null);
    try {
      setData(await request());
      if (done) setMessage({ tone: 'success', text: done });
      return true;
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const save = (patch: Record<string, unknown>, done?: string) => run(() => apiPatch(`/api/customers/${id}`, patch), done);
  const saveProperty = (propertyId: string, patch: Record<string, unknown>, done?: string) => run(() => apiPatch(`/api/customers/${id}/properties/${propertyId}`, patch), done);

  if (!data) {
    return (
      <div className="mx-auto max-w-6xl">
        {error ? (
          <Alert tone="error">{error}</Alert>
        ) : (
          loading && (
            <p className="flex items-center gap-2 text-ivory-muted" role="status">
              <Spinner /> Loading customer…
            </p>
          )
        )}
      </div>
    );
  }

  const { customer, properties, leads, opportunities, projects, history, possibleDuplicates } = data;
  const active = properties.filter((p) => !p.archived);
  const archived = properties.filter((p) => p.archived);
  const isBusiness = customer.kind === 'business';

  return (
    <div className="mx-auto max-w-6xl">
      <Link to="/customers" className="btn-ghost -ml-3 mb-2">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        All customers
      </Link>

      <header className="mb-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="page-title">{displayName(customer)}</h1>
          <span className="badge-gold tabular">{customerNumber(customer.number)}</span>
          {isBusiness && (
            <span className="badge-neutral">
              <Building className="mr-1 inline h-3 w-3" aria-hidden="true" />
              Business
            </span>
          )}
          {customer.status === 'archived' && <span className="badge-neutral">Archived</span>}
        </div>
        <p className="mt-2 text-sm text-ivory-muted">
          {isBusiness && `Contact: ${customer.name} · `}
          Customer since {formatDate(customer.createdAt)}
          {customer.source && ` · ${customer.source.name}`}
          {customer.preferredContact && ` · Prefers ${PREFERRED_CONTACT_LABELS[customer.preferredContact].toLowerCase()}`}
        </p>
        <ContactButtons phone={customer.phone} email={customer.email} />
      </header>

      {message && (
        <div className="mb-4">
          <Alert tone={message.tone}>{message.text}</Alert>
        </div>
      )}
      {customer.status === 'archived' && (
        <div className="mb-4">
          <Alert tone="info">This customer is archived: they are hidden from the customer list and new leads cannot be linked to them.</Alert>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card
            title="Contact details"
            action={
              canWrite && (
                <button type="button" className="btn-ghost -mr-2 py-1" onClick={() => setEditing(true)}>
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                  Edit
                </button>
              )
            }
          >
            <dl className="grid gap-4 text-sm sm:grid-cols-2">
              {isBusiness && <Detail label="Contact name" value={customer.name} />}
              <Detail label="Phone" value={customer.phone} />
              <Detail label="Other phone" value={customer.secondaryPhone} />
              <Detail label="Email" value={customer.email} />
              <Detail label="Preferred contact" value={customer.preferredContact && PREFERRED_CONTACT_LABELS[customer.preferredContact]} />
              <Detail label="Billing address" value={customer.billingAddress && <span className="whitespace-pre-line">{customer.billingAddress}</span>} />
            </dl>
          </Card>

          <Card
            title={`Properties (${active.length})`}
            action={
              canWrite && (
                <button type="button" className="btn-ghost -mr-2 py-1" onClick={() => setPropertyDialog('new')}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Add property
                </button>
              )
            }
          >
            {active.length === 0 && <p className="text-sm text-ivory-dim">No properties yet. Add the address where the work happens.</p>}
            <ul className="divide-y divide-white/[0.06]">
              {active.map((p) => (
                <PropertyRow
                  key={p.id}
                  property={p}
                  canWrite={canWrite}
                  busy={busy}
                  onEdit={() => setPropertyDialog(p)}
                  onMakePrimary={() => void saveProperty(p.id, { isPrimary: true }, 'Primary property changed.')}
                  onArchive={() => void saveProperty(p.id, { archived: true }, 'Property archived.')}
                />
              ))}
            </ul>
            {archived.length > 0 && (
              <div className="mt-3 border-t border-white/[0.07] pt-3">
                <button type="button" className="btn-ghost -ml-3 py-1 text-xs" aria-expanded={showArchived} onClick={() => setShowArchived((s) => !s)}>
                  {showArchived ? 'Hide' : 'Show'} archived properties ({archived.length})
                </button>
                {showArchived && (
                  <ul className="mt-2 space-y-2 text-sm">
                    {archived.map((p) => (
                      <li key={p.id} className="flex items-center justify-between gap-2 text-ivory-dim">
                        <span>
                          {p.label && `${p.label}: `}
                          {formatAddress(p)}
                        </span>
                        {canWrite && (
                          <button type="button" className="btn-ghost py-1 text-xs" disabled={busy} onClick={() => void saveProperty(p.id, { archived: false }, 'Property restored.')}>
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            Restore
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </Card>

          <Card title="History">
            {canWrite && <LogActivityForm<CustomerDetailResponse> path={`/api/customers/${customer.id}/activities`} onLogged={setData} />}
            <p className="text-xs text-ivory-dim">Includes everything recorded on this customer's leads.</p>
            <Timeline items={history.map(describeCustomerEntry)} />
          </Card>
        </div>

        <aside className="space-y-6">
          <Card title="Account">
            {canWrite ? (
              <div className="space-y-3">
                <SelectField
                  label="Account owner"
                  value={customer.owner?.id ?? ''}
                  disabled={busy}
                  onChange={(v) => void save({ ownerUserId: v || null }, 'Account owner changed.')}
                  options={[{ value: '', label: 'Nobody' }, ...owners.map((o) => ({ value: o.id, label: o.fullName }))]}
                />
                {sources.length > 0 && (
                  <SelectField
                    label="Original source"
                    value={customer.source?.id ?? ''}
                    disabled={busy}
                    onChange={(v) => void save({ sourceId: v || null }, 'Source changed.')}
                    options={[{ value: '', label: 'Unknown' }, ...sources.filter((s) => s.active || s.id === customer.source?.id).map((s) => ({ value: s.id, label: s.name }))]}
                  />
                )}
              </div>
            ) : (
              <dl className="space-y-3 text-sm">
                <Detail label="Account owner" value={customer.owner?.fullName ?? 'Nobody'} />
                <Detail label="Original source" value={customer.source?.name} />
              </dl>
            )}
            <p className="mt-3 text-xs text-ivory-dim">
              Created {formatDate(customer.createdAt)}
              {customer.createdBy && ` by ${customer.createdBy.fullName}`}
            </p>
          </Card>

          {can('pipeline:read') && (
            <Card
              title={`Opportunities (${opportunities.length})`}
              action={
                can('pipeline:write') &&
                customer.status === 'active' && (
                  <button type="button" className="btn-ghost -mr-2 py-1" onClick={() => setNewOpportunity(true)}>
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    New
                  </button>
                )
              }
            >
              {opportunities.length === 0 ? (
                <p className="text-sm text-ivory-dim">No jobs in the sales pipeline yet.</p>
              ) : (
                <ul className="space-y-3 text-sm">
                  {opportunities.map((o) => (
                    <li key={o.id}>
                      <div className="flex items-center justify-between gap-2">
                        <Link to={`/pipeline/${o.id}`} className="min-w-0 truncate text-gold-light hover:underline">
                          {o.title}
                        </Link>
                        <OpportunityBadge status={o.status} stageName={o.stageName} />
                      </div>
                      <p className="flex flex-wrap gap-x-2 text-xs text-ivory-dim">
                        <span>{formatMoney(o.valueCents)}</span>
                        {o.status === 'open' && <CloseDate day={o.expectedCloseOn} open />}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}

          {can('projects:read') && <ProjectsCard projects={projects} />}
          {can('invoices:read') && projects.length > 0 && (
            <Card title="Account">
              <p className="text-sm text-ivory-muted">Invoices, payments and the balance for this customer's projects.</p>
              <Link to={`/payments/statements?customer=${customer.id}`} className="btn-secondary mt-3 px-3 py-1.5 text-sm">
                View statement
              </Link>
            </Card>
          )}

          <Card title={`Leads (${leads.length})`}>
            {leads.length === 0 ? (
              <p className="text-sm text-ivory-dim">No leads linked yet. Convert a lead from its page to link it here.</p>
            ) : (
              <ul className="space-y-3 text-sm">
                {leads.map((l) => (
                  <li key={l.id}>
                    <div className="flex items-center justify-between gap-2">
                      <Link to={`/leads/${l.id}`} className="min-w-0 truncate text-gold-light hover:underline">
                        {l.service ?? l.name}
                      </Link>
                      <LeadStatusBadge status={l.status} />
                    </div>
                    <p className="text-xs text-ivory-dim">
                      {formatDate(l.createdAt)}
                      {l.estimatedValueCents !== null && ` · ${formatMoney(l.estimatedValueCents)}`}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {possibleDuplicates.length > 0 && (
            <Card title="Possible duplicates">
              <p className="mb-2 text-xs text-ivory-dim">Other customers with the same email or phone number. Merging arrives in a later release.</p>
              <ul className="space-y-2 text-sm">
                {possibleDuplicates.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-2">
                    <Link to={`/customers/${d.id}`} className="text-gold-light hover:underline">
                      {customerNumber(d.number)} {d.name}
                    </Link>
                    <span className="text-xs text-ivory-dim">{matchedOnText(d.matchedOn)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {canWrite && (
            <div>
              {customer.status === 'active' ? (
                <button type="button" className="btn-ghost -ml-3" onClick={() => setArchiving(true)}>
                  <Archive className="h-4 w-4" aria-hidden="true" />
                  Archive customer
                </button>
              ) : (
                <button type="button" className="btn-secondary" disabled={busy} onClick={() => void save({ status: 'active' }, 'Customer restored.')}>
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  Restore customer
                </button>
              )}
            </div>
          )}
        </aside>
      </div>

      {editing && <EditCustomerDialog customer={customer} onClose={() => setEditing(false)} onSaved={(d) => (setData(d), setEditing(false), setMessage({ tone: 'success', text: 'Details saved.' }))} />}
      {propertyDialog && (
        <PropertyDialog
          customerId={customer.id}
          property={propertyDialog === 'new' ? null : propertyDialog}
          firstProperty={active.length === 0}
          onClose={() => setPropertyDialog(null)}
          onSaved={(d, text) => (setData(d), setPropertyDialog(null), setMessage({ tone: 'success', text }))}
        />
      )}
      {newOpportunity && <NewOpportunityDialog onClose={() => setNewOpportunity(false)} preset={{ customer: { id: customer.id, number: customer.number, name: displayName(customer) } }} />}
      {archiving && (
        <Dialog
          title="Archive customer"
          onClose={() => setArchiving(false)}
          footer={
            <>
              <button type="button" className="btn-secondary" onClick={() => setArchiving(false)}>
                Cancel
              </button>
              <button type="button" className="btn-danger" disabled={busy} onClick={async () => (await save({ status: 'archived' }, 'Customer archived.')) && setArchiving(false)}>
                {busy && <Spinner />}
                Archive
              </button>
            </>
          }
        >
          <p className="text-sm text-ivory-muted">
            {displayName(customer)} will be hidden from the customer list. Their properties, leads and history are kept, and you can restore them at any time.
          </p>
        </Dialog>
      )}
    </div>
  );
}

function PropertyRow({
  property: p,
  canWrite,
  busy,
  onEdit,
  onMakePrimary,
  onArchive,
}: {
  property: PropertyInfo;
  canWrite: boolean;
  busy: boolean;
  onEdit: () => void;
  onMakePrimary: () => void;
  onArchive: () => void;
}) {
  const address = formatAddress(p);
  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ivory">{p.label ?? p.city}</span>
        {p.isPrimary && (
          <span className="badge-gold">
            <Star className="mr-1 inline h-3 w-3" aria-hidden="true" />
            Primary
          </span>
        )}
        <MaintenanceBadge plan={p.maintenancePlan} />
      </div>
      <a href={mapLink(address)} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1.5 text-sm text-ivory-muted hover:text-gold-light">
        <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {address}
        <span className="sr-only">(open in maps)</span>
      </a>
      {p.maintenancePlan !== 'none' && p.maintenanceSince && (
        <p className="text-xs text-ivory-dim">
          {MAINTENANCE_PLAN_LABELS[p.maintenancePlan]} since {formatDate(p.maintenanceSince)}
        </p>
      )}
      {p.accessNotes && <p className="mt-1 whitespace-pre-line text-sm text-ivory-muted">Access: {p.accessNotes}</p>}
      {canWrite && (
        <div className="mt-2 flex flex-wrap gap-1">
          <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={onEdit} aria-label={`Edit ${p.label ?? address}`}>
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            Edit
          </button>
          {!p.isPrimary && (
            <button type="button" className="btn-ghost px-2 py-1 text-xs" disabled={busy} onClick={onMakePrimary}>
              <Star className="h-3.5 w-3.5" aria-hidden="true" />
              Make primary
            </button>
          )}
          <button type="button" className="btn-ghost px-2 py-1 text-xs" disabled={busy} onClick={onArchive} aria-label={`Archive ${p.label ?? address}`}>
            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
            Archive
          </button>
        </div>
      )}
    </li>
  );
}

function PropertyDialog({
  customerId,
  property,
  firstProperty,
  onClose,
  onSaved,
}: {
  customerId: string;
  property: PropertyInfo | null;
  firstProperty: boolean;
  onClose: () => void;
  onSaved: (d: CustomerDetailResponse, message: string) => void;
}) {
  const [value, setValue] = useState<PropertyFormValue>(property ? propertyToForm(property) : emptyProperty());
  const [makePrimary, setMakePrimary] = useState(firstProperty);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      const body = propertyPayload(value);
      const d = property
        ? await apiPatch<CustomerDetailResponse>(`/api/customers/${customerId}/properties/${property.id}`, body)
        : await apiPost<CustomerDetailResponse>(`/api/customers/${customerId}/properties`, { ...body, isPrimary: makePrimary });
      onSaved(d, property ? 'Property saved.' : 'Property added.');
    } catch (err) {
      setErrors(err instanceof ApiError ? { form: err.message, ...err.fieldErrors } : { form: 'Something went wrong.' });
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={property ? 'Edit property' : 'Add property'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="property-form" className="btn-primary" disabled={busy}>
            {busy && <Spinner />}
            {property ? 'Save' : 'Add property'}
          </button>
        </>
      }
    >
      <form id="property-form" className="space-y-4" onSubmit={(e) => void submit(e)} noValidate>
        {errors.form && <Alert tone="error">{errors.form}</Alert>}
        <PropertyFields value={value} onChange={(p) => setValue((v) => ({ ...v, ...p }))} errors={errors} />
        {!property && (
          <label className="flex items-center gap-2 text-sm text-ivory-muted">
            <input type="checkbox" className="h-4 w-4 accent-[#b89a64]" checked={makePrimary} onChange={(e) => setMakePrimary(e.target.checked)} />
            Make this the primary property
          </label>
        )}
      </form>
    </Dialog>
  );
}

function EditCustomerDialog({ customer, onClose, onSaved }: { customer: CustomerDetail; onClose: () => void; onSaved: (d: CustomerDetailResponse) => void }) {
  const [form, setForm] = useState({
    kind: customer.kind as CustomerKind,
    name: customer.name,
    companyName: customer.companyName ?? '',
    phone: customer.phone ?? '',
    secondaryPhone: customer.secondaryPhone ?? '',
    email: customer.email ?? '',
    preferredContact: customer.preferredContact ?? '',
    billingAddress: customer.billingAddress ?? '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      onSaved(
        await apiPatch<CustomerDetailResponse>(`/api/customers/${customer.id}`, {
          ...form,
          companyName: form.kind === 'business' ? form.companyName : form.companyName || null,
          preferredContact: form.preferredContact || null,
        }),
      );
    } catch (err) {
      setErrors(err instanceof ApiError ? { form: err.message, ...err.fieldErrors } : { form: 'Something went wrong.' });
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Edit contact details"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="edit-customer-form" className="btn-primary" disabled={busy}>
            {busy && <Spinner />}
            Save
          </button>
        </>
      }
    >
      <form id="edit-customer-form" className="space-y-4" onSubmit={(e) => void submit(e)} noValidate>
        {errors.form && <Alert tone="error">{errors.form}</Alert>}
        <KindToggle value={form.kind} onChange={(kind) => setForm((f) => ({ ...f, kind }))} />
        {form.kind === 'business' && <Field label="Business name" value={form.companyName} onChange={set('companyName')} error={errors.companyName} />}
        <Field label={form.kind === 'business' ? 'Contact name' : 'Name'} value={form.name} onChange={set('name')} error={errors.name} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Phone" type="tel" value={form.phone} onChange={set('phone')} error={errors.phone} />
          <Field label="Other phone" type="tel" value={form.secondaryPhone} onChange={set('secondaryPhone')} error={errors.secondaryPhone} />
        </div>
        <Field label="Email" type="email" value={form.email} onChange={set('email')} error={errors.email} />
        <SelectField
          label="Preferred contact"
          value={form.preferredContact}
          onChange={(v) => setForm((f) => ({ ...f, preferredContact: v }))}
          options={[{ value: '', label: 'No preference' }, ...PREFERRED_CONTACTS.map((p) => ({ value: p, label: PREFERRED_CONTACT_LABELS[p] }))]}
        />
        <div>
          <label htmlFor="edit-billing" className="label">
            Billing address (if different from the property)
          </label>
          <textarea id="edit-billing" className="input min-h-[4rem]" value={form.billingAddress} onChange={set('billingAddress')} maxLength={400} />
          {errors.billingAddress && <p className="mt-1.5 text-xs text-danger">{errors.billingAddress}</p>}
        </div>
      </form>
    </Dialog>
  );
}
