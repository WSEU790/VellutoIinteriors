import { useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { RENOVATION_TYPES, type AssigneesResponse, type CampaignInfo, type LeadDetailResponse, type LeadSourceInfo } from '@velluto/shared';
import { useSession } from '../../auth/AuthProvider';
import { ApiError, apiPost } from '../../lib/api';
import { fromDateInput } from '../../lib/format';
import { useApiData } from '../../lib/useApiData';
import { Alert, Dialog, Field, SelectField, Spinner } from '../../components/ui';

/** Log a walk-in, call, referral or show contact. */
export function NewLeadDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { user } = useSession();
  const navigate = useNavigate();
  const serviceListId = useId();
  const sources = (useApiData<{ items: LeadSourceInfo[] }>('/api/marketing/sources').data?.items ?? []).filter((s) => s.active);
  const campaigns = useApiData<{ items: CampaignInfo[] }>('/api/marketing/campaigns').data?.items ?? [];
  const assignees = useApiData<AssigneesResponse>('/api/leads/assignees').data?.items ?? [];

  const [form, setForm] = useState({ name: '', email: '', phone: '', sourceId: '', campaignId: '', service: '', location: '', followUp: '', ownerUserId: user.id, note: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const sourceCampaigns = campaigns.filter((c) => c.active && c.source.id === form.sourceId);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.sourceId) return setErrors({ sourceId: 'Choose where this lead came from.' });
    setBusy(true);
    setError(null);
    setErrors({});
    try {
      const created = await apiPost<LeadDetailResponse>('/api/leads/manual', {
        name: form.name,
        email: form.email,
        phone: form.phone,
        sourceId: form.sourceId,
        campaignId: form.campaignId || null,
        service: form.service,
        location: form.location,
        nextFollowUpAt: fromDateInput(form.followUp),
        ownerUserId: form.ownerUserId || null,
        note: form.note,
      });
      onCreated();
      navigate(`/leads/${created.lead.id}`);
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
      title="New lead"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="new-lead-form" className="btn-primary" disabled={busy}>
            {busy && <Spinner />}
            Create lead
          </button>
        </>
      }
    >
      <form id="new-lead-form" className="space-y-4" onSubmit={(e) => void submit(e)} noValidate>
        {error && <Alert tone="error">{error}</Alert>}
        <Field label="Name" value={form.name} onChange={set('name')} error={errors.name} autoComplete="off" />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Phone" type="tel" value={form.phone} onChange={set('phone')} error={errors.phone} autoComplete="off" />
          <Field label="Email" type="email" value={form.email} onChange={set('email')} error={errors.email} autoComplete="off" hint="An email or a phone number is needed." />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <SelectField
              label="Source"
              value={form.sourceId}
              onChange={(v) => setForm((f) => ({ ...f, sourceId: v, campaignId: '' }))}
              options={[{ value: '', label: 'Choose…' }, ...sources.map((s) => ({ value: s.id, label: s.name }))]}
            />
            {errors.sourceId && <p className="mt-1.5 text-xs text-danger">{errors.sourceId}</p>}
          </div>
          <SelectField
            label="Campaign (optional)"
            value={form.campaignId}
            onChange={(v) => setForm((f) => ({ ...f, campaignId: v }))}
            options={[{ value: '', label: sourceCampaigns.length ? 'None' : 'No campaigns for this source' }, ...sourceCampaigns.map((c) => ({ value: c.id, label: c.name }))]}
            disabled={!sourceCampaigns.length}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Service" value={form.service} onChange={set('service')} list={serviceListId} autoComplete="off" />
          <Field label="Location" value={form.location} onChange={set('location')} autoComplete="off" />
        </div>
        <datalist id={serviceListId}>
          {RENOVATION_TYPES.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Owner"
            value={form.ownerUserId}
            onChange={(v) => setForm((f) => ({ ...f, ownerUserId: v }))}
            options={[{ value: '', label: 'Unassigned' }, ...assignees.map((a) => ({ value: a.id, label: a.id === user.id ? `${a.fullName} (me)` : a.fullName }))]}
          />
          <Field label="Follow up on" type="date" value={form.followUp} onChange={set('followUp')} />
        </div>
        <div>
          <label htmlFor="new-lead-note" className="label">
            Note (optional)
          </label>
          <textarea id="new-lead-note" className="input min-h-[5rem]" value={form.note} onChange={set('note')} maxLength={4000} />
        </div>
      </form>
    </Dialog>
  );
}
