import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Outlet } from 'react-router-dom';
import { Plus } from 'lucide-react';
import type { CampaignInfo, LeadSourceInfo, MarketingReport } from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { ApiError, apiPatch, apiPost } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { centsToInput, formatDate, formatMoney, formatPercent, parseMoney } from '../../lib/format';
import { PageHeader } from '../../components/PageHeader';
import { TabNav } from '../../components/TabNav';
import { Alert, CopyField, Dialog, Field, SelectField, Spinner } from '../../components/ui';

export function MarketingLayout() {
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader eyebrow="Engagement" title="Marketing & Lead Sources">
        Which channels and campaigns bring in work, and what each enquiry costs.
      </PageHeader>
      <TabNav
        label="Marketing"
        tabs={[
          { to: '/marketing', label: 'Report', end: true },
          { to: '/marketing/campaigns', label: 'Campaigns' },
          { to: '/marketing/sources', label: 'Sources' },
        ]}
      />
      <Outlet />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

function isoDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const PRESETS = [
  { label: 'Last 30 days', days: 30 },
  { label: 'Last 90 days', days: 90 },
  { label: 'Last 12 months', days: 365 },
];

function Num({ children }: { children: ReactNode }) {
  return <td className="px-4 py-3 text-right tabular text-ivory-muted">{children}</td>;
}

export function MarketingReportPage() {
  useDocumentTitle('Marketing report');
  const [range, setRange] = useState(() => {
    const to = new Date();
    return { from: isoDay(new Date(to.getFullYear(), to.getMonth(), to.getDate() - 89)), to: isoDay(to) };
  });
  const { data, error, loading } = useApiData<MarketingReport>(`/api/marketing/report?from=${range.from}&to=${range.to}`);
  const setPreset = (days: number) => {
    const to = new Date();
    setRange({ from: isoDay(new Date(to.getFullYear(), to.getMonth(), to.getDate() - (days - 1))), to: isoDay(to) });
  };

  return (
    <div className="space-y-8">
      <section aria-labelledby="by-source">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="by-source" className="text-lg text-ivory">
              By source
            </h2>
            <p className="text-sm text-ivory-dim">
              Leads received {formatDate(`${range.from}T12:00:00`)} – {formatDate(`${range.to}T12:00:00`)}, excluding archived ones.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            {PRESETS.map((p) => (
              <button key={p.days} type="button" className="btn-secondary px-2.5 py-1.5 text-xs" onClick={() => setPreset(p.days)}>
                {p.label}
              </button>
            ))}
            <label className="text-xs text-ivory-dim">
              From
              <input type="date" className="input mt-1 py-1.5 text-sm" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))} />
            </label>
            <label className="text-xs text-ivory-dim">
              To
              <input type="date" className="input mt-1 py-1.5 text-sm" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))} />
            </label>
          </div>
        </div>
        {error && <Alert tone="error">{error}</Alert>}
        {!data && loading && (
          <p className="flex items-center gap-2 text-ivory-muted" role="status">
            <Spinner /> Loading report…
          </p>
        )}
        {data && (
          <div className={`card overflow-x-auto ${loading ? 'opacity-60' : ''}`}>
            <table className="w-full min-w-[36rem] text-sm">
              <thead className="border-b border-white/[0.07] text-xs uppercase tracking-wider text-ivory-dim">
                <tr>
                  <th scope="col" className="px-4 py-3 text-left font-medium">Source</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Leads</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Won</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Lost</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Win rate</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Won value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {data.sources.map((r) => (
                  <tr key={r.source.id}>
                    <th scope="row" className="px-4 py-3 text-left font-normal text-ivory">{r.source.name}</th>
                    <Num>{r.leads}</Num>
                    <Num>{r.won}</Num>
                    <Num>{r.lost}</Num>
                    <Num>{formatPercent(r.winRate)}</Num>
                    <Num>{formatMoney(r.wonValueCents)}</Num>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {data && (
        <section aria-labelledby="by-campaign">
          <h2 id="by-campaign" className="text-lg text-ivory">
            By campaign
          </h2>
          <p className="mb-3 text-sm text-ivory-dim">Each campaign's whole life, so spend and results line up. Return = won value ÷ spend.</p>
          {data.campaigns.length === 0 ? (
            <div className="card p-5 text-sm text-ivory-muted">No campaigns yet. Add one under Campaigns to track spend and results.</div>
          ) : (
            <div className="card overflow-x-auto">
              <table className="w-full min-w-[44rem] text-sm">
                <thead className="border-b border-white/[0.07] text-xs uppercase tracking-wider text-ivory-dim">
                  <tr>
                    <th scope="col" className="px-4 py-3 text-left font-medium">Campaign</th>
                    <th scope="col" className="px-4 py-3 text-right font-medium">Spend</th>
                    <th scope="col" className="px-4 py-3 text-right font-medium">Leads</th>
                    <th scope="col" className="px-4 py-3 text-right font-medium">Cost / lead</th>
                    <th scope="col" className="px-4 py-3 text-right font-medium">Won</th>
                    <th scope="col" className="px-4 py-3 text-right font-medium">Won value</th>
                    <th scope="col" className="px-4 py-3 text-right font-medium">Return</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {data.campaigns.map((r) => (
                    <tr key={r.campaign.id} className={r.campaign.active ? '' : 'opacity-60'}>
                      <th scope="row" className="px-4 py-3 text-left font-normal">
                        <span className="text-ivory">{r.campaign.name}</span>
                        <span className="block text-xs text-ivory-dim">
                          {r.source.name}
                          {!r.campaign.active && ' · ended'}
                        </span>
                      </th>
                      <Num>{formatMoney(r.spendCents)}</Num>
                      <Num>{r.leads}</Num>
                      <Num>{formatMoney(r.costPerLeadCents)}</Num>
                      <Num>{r.won}</Num>
                      <Num>{formatMoney(r.wonValueCents)}</Num>
                      <Num>{r.returnOnSpend === null ? '—' : `${r.returnOnSpend.toFixed(1)}×`}</Num>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Campaigns
// ---------------------------------------------------------------------------

/** The public site's address with tracking parameters for this campaign. */
export function campaignLink(c: Pick<CampaignInfo, 'code' | 'source'>, origin = window.location.origin): string {
  return `${origin}/?utm_source=${encodeURIComponent(c.source.key)}&utm_campaign=${encodeURIComponent(c.code)}`;
}

function CampaignDialog({ campaign, sources, onClose, onSaved }: { campaign?: CampaignInfo; sources: LeadSourceInfo[]; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    name: campaign?.name ?? '',
    sourceId: campaign?.source.id ?? '',
    code: campaign?.code ?? '',
    startsOn: campaign?.startsOn ?? '',
    endsOn: campaign?.endsOn ?? '',
    spend: campaign ? centsToInput(campaign.spendCents) : '',
    notes: campaign?.notes ?? '',
    active: campaign?.active ?? true,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const set = (k: 'name' | 'code' | 'startsOn' | 'endsOn' | 'spend' | 'notes') => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const spendCents = parseMoney(form.spend);
    if (spendCents === undefined) return setErrors({ spend: 'Enter an amount like 1500 or 1,500.50.' });
    if (!form.sourceId) return setErrors({ sourceId: 'Choose a source.' });
    setBusy(true);
    setErrors({});
    const body = {
      name: form.name,
      sourceId: form.sourceId,
      ...(form.code.trim() ? { code: form.code.trim().toLowerCase() } : {}),
      startsOn: form.startsOn || null,
      endsOn: form.endsOn || null,
      spendCents: spendCents ?? 0,
      notes: form.notes,
      ...(campaign ? { active: form.active } : {}),
    };
    try {
      if (campaign) await apiPatch(`/api/marketing/campaigns/${campaign.id}`, body);
      else await apiPost('/api/marketing/campaigns', body);
      onSaved();
      onClose();
    } catch (err) {
      setErrors(err instanceof ApiError ? { form: err.message, ...err.fieldErrors } : { form: 'Something went wrong.' });
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={campaign ? 'Edit campaign' : 'New campaign'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="campaign-form" className="btn-primary" disabled={busy}>
            {busy && <Spinner />}
            {campaign ? 'Save' : 'Create campaign'}
          </button>
        </>
      }
    >
      <form id="campaign-form" className="space-y-4" onSubmit={(e) => void submit(e)} noValidate>
        {errors.form && <Alert tone="error">{errors.form}</Alert>}
        <Field label="Name" value={form.name} onChange={set('name')} error={errors.name} placeholder="Spring kitchens – Instagram" />
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <SelectField
              label="Source"
              value={form.sourceId}
              onChange={(v) => setForm((f) => ({ ...f, sourceId: v }))}
              options={[{ value: '', label: 'Choose…' }, ...sources.filter((s) => s.active || s.id === form.sourceId).map((s) => ({ value: s.id, label: s.name }))]}
            />
            {errors.sourceId && <p className="mt-1.5 text-xs text-danger">{errors.sourceId}</p>}
          </div>
          <Field
            label="Code (utm_campaign)"
            value={form.code}
            onChange={set('code')}
            error={errors.code}
            placeholder="made from the name"
            hint={campaign ? 'Changing it breaks links already shared.' : 'Leave blank to make one from the name.'}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Starts" type="date" value={form.startsOn} onChange={set('startsOn')} error={errors.startsOn} />
          <Field label="Ends" type="date" value={form.endsOn} onChange={set('endsOn')} error={errors.endsOn} />
          <Field label="Spend ($)" inputMode="decimal" value={form.spend} onChange={set('spend')} error={errors.spend ?? errors.spendCents} />
        </div>
        <div>
          <label htmlFor="campaign-notes" className="label">
            Notes
          </label>
          <textarea id="campaign-notes" className="input min-h-[4rem]" value={form.notes} onChange={set('notes')} maxLength={2000} />
        </div>
        {campaign && (
          <label className="flex items-center gap-2 text-sm text-ivory-muted">
            <input type="checkbox" className="h-4 w-4 accent-[#b89a64]" checked={form.active} onChange={(e) => setForm((f) => ({ ...f, active: e.target.checked }))} />
            Active (website links still attribute leads to it)
          </label>
        )}
      </form>
    </Dialog>
  );
}

export function CampaignsPage() {
  useDocumentTitle('Campaigns');
  const { can } = useAuth();
  const canManage = can('marketing:manage');
  const { data, error, reload } = useApiData<{ items: CampaignInfo[] }>('/api/marketing/campaigns');
  const sources = useApiData<{ items: LeadSourceInfo[] }>('/api/marketing/sources').data?.items ?? [];
  const [editing, setEditing] = useState<CampaignInfo | 'new' | null>(null);
  const [showLink, setShowLink] = useState<string | null>(null);

  return (
    <section aria-labelledby="campaigns-heading">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="campaigns-heading" className="text-lg text-ivory">
            Campaigns
          </h2>
          <p className="text-sm text-ivory-dim">Use each campaign's link in ads and posts. Website enquiries from it are attributed automatically.</p>
        </div>
        {canManage && (
          <button type="button" className="btn-primary" onClick={() => setEditing('new')}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New campaign
          </button>
        )}
      </div>
      {error && <Alert tone="error">{error}</Alert>}
      {data && (
        <ul className="card divide-y divide-white/[0.06]">
          {data.items.length === 0 && <li className="px-5 py-8 text-center text-ivory-muted">No campaigns yet.</li>}
          {data.items.map((c) => (
            <li key={c.id} className="space-y-3 px-5 py-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-ivory">
                    {c.name} {!c.active && <span className="badge-neutral ml-1">Ended</span>}
                  </p>
                  <p className="text-sm text-ivory-dim">
                    {c.source.name} · <code className="text-xs">{c.code}</code> · {formatMoney(c.spendCents)} spent · {c.leadCount} lead{c.leadCount === 1 ? '' : 's'}
                    {(c.startsOn || c.endsOn) && ` · ${c.startsOn ? formatDate(`${c.startsOn}T12:00:00`) : '…'} – ${c.endsOn ? formatDate(`${c.endsOn}T12:00:00`) : 'ongoing'}`}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button type="button" className="btn-secondary px-3 py-1.5" onClick={() => setShowLink(showLink === c.id ? null : c.id)} aria-expanded={showLink === c.id}>
                    Link
                  </button>
                  {canManage && (
                    <button type="button" className="btn-secondary px-3 py-1.5" onClick={() => setEditing(c)}>
                      Edit
                    </button>
                  )}
                </div>
              </div>
              {showLink === c.id && <CopyField label="Tracking link for the website" value={campaignLink(c)} />}
            </li>
          ))}
        </ul>
      )}
      {editing && <CampaignDialog campaign={editing === 'new' ? undefined : editing} sources={sources} onClose={() => setEditing(null)} onSaved={() => void reload()} />}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

export function SourcesPage() {
  useDocumentTitle('Lead sources');
  const { can } = useAuth();
  const canManage = can('marketing:manage');
  const { data, error, reload } = useApiData<{ items: LeadSourceInfo[] }>('/api/marketing/sources');
  const [name, setName] = useState('');
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const sorted = useMemo(() => [...(data?.items ?? [])].sort((a, b) => Number(b.active) - Number(a.active) || a.sortOrder - b.sortOrder), [data]);

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      setMessage({ tone: 'success', text: done });
      await reload();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof ApiError ? (Object.values(err.fieldErrors)[0] ?? err.message) : 'Something went wrong.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="sources-heading">
      <h2 id="sources-heading" className="text-lg text-ivory">
        Lead sources
      </h2>
      <p className="mb-4 text-sm text-ivory-dim">
        Channels leads come from. A website visit with <code className="text-xs">utm_source</code> set to a source's key is credited to that source.
      </p>
      {message && (
        <div className="mb-4">
          <Alert tone={message.tone}>{message.text}</Alert>
        </div>
      )}
      {error && <Alert tone="error">{error}</Alert>}
      {canManage && (
        <form
          className="mb-4 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void run(() => apiPost('/api/marketing/sources', { name: name.trim() }), `Added “${name.trim()}”.`).then(() => setName(''));
          }}
        >
          <div className="min-w-[14rem] flex-1">
            <Field label="Add a source" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Angi, Thumbtack, Radio" />
          </div>
          <button type="submit" className="btn-primary" disabled={busy || !name.trim()}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add
          </button>
        </form>
      )}
      <ul className="card divide-y divide-white/[0.06]">
        {sorted.map((s) => (
          <li key={s.id} className={`flex flex-wrap items-center justify-between gap-3 px-5 py-3 ${s.active ? '' : 'opacity-60'}`}>
            <div>
              <p className="text-ivory">
                {s.name} {!s.active && <span className="badge-neutral ml-1">Retired</span>}
              </p>
              <p className="text-xs text-ivory-dim">
                key <code>{s.key}</code> · {s.leadCount} lead{s.leadCount === 1 ? '' : 's'}
              </p>
            </div>
            {canManage && s.key !== 'website' && (
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn-secondary px-3 py-1.5"
                  disabled={busy}
                  onClick={() => {
                    const next = window.prompt('Rename source', s.name)?.trim();
                    if (next && next !== s.name) void run(() => apiPatch(`/api/marketing/sources/${s.id}`, { name: next }), 'Source renamed.');
                  }}
                >
                  Rename
                </button>
                <button
                  type="button"
                  className="btn-secondary px-3 py-1.5"
                  disabled={busy}
                  onClick={() => void run(() => apiPatch(`/api/marketing/sources/${s.id}`, { active: !s.active }), s.active ? `“${s.name}” retired. Existing leads keep it.` : `“${s.name}” restored.`)}
                >
                  {s.active ? 'Retire' : 'Restore'}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
