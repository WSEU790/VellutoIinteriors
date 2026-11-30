import { useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CircleCheck, ExternalLink, Plus, RotateCcw, Trash, UserMinus } from 'lucide-react';
import {
  MEMBER_ROLE_LABELS,
  MEMBER_ROLES,
  PROJECT_STATUS_LABELS,
  REFERENCE_KIND_LABELS,
  REFERENCE_KINDS,
  UPDATE_KIND_LABELS,
  UPDATE_KINDS,
  customerNumber,
  hasPermission,
  projectMoves,
  projectNumber,
  type AssignablePerson,
  type MemberRole,
  type ProjectDetailResponse,
  type ProjectStatus,
  type ReferenceKind,
  type UpdateKind,
  type Vendor,
} from '@velluto/shared';
import { useAuth, useSession } from '../../auth/AuthProvider';
import { api, apiPatch, apiPost } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { isoDay } from '../../components/pipeline';
import { Card, Detail, Timeline } from '../../components/record';
import { ReasonDialog } from '../../components/ReasonDialog';
import { ProjectStatusBadge, describeProjectEvent, day, useAction } from '../../components/projects';
import { Alert, Dialog, Field, SelectField, Spinner, formatDateTime } from '../../components/ui';
import { ChangeOrdersTab, CostsTab, PaymentsTab, ReconciliationPanel } from './ProjectMoney';
import { MaterialsTab, NewTaskForm, ScopeTab, TaskRow, WorkTab, type Act, type TabProps } from './ProjectWork';

type Tab = 'overview' | 'scope' | 'work' | 'materials' | 'change-orders' | 'payments' | 'costs' | 'punch' | 'updates' | 'history';
const TAB_LABELS: Record<Tab, string> = {
  overview: 'Overview',
  scope: 'Scope',
  work: 'Schedule & tasks',
  materials: 'Materials',
  'change-orders': 'Change orders',
  payments: 'Payments',
  costs: 'Costs & profit',
  punch: 'Punch list & completion',
  updates: 'Updates',
  history: 'History',
};

export default function ProjectPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const { user } = useSession();
  const [params, setParams] = useSearchParams();
  const { data, setData, error } = useApiData<ProjectDetailResponse>(`/api/projects/${id}`);
  const people = useApiData<{ items: AssignablePerson[] }>(can('projects:write') ? '/api/projects/people' : null).data?.items ?? [];
  const vendors = useApiData<{ items: Vendor[] }>(can('projects:read') ? '/api/vendors' : null).data?.items ?? [];
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [dialog, setDialog] = useState<'cancel' | 'reopen' | null>(null);
  useDocumentTitle(data ? `${projectNumber(data.project.number)} ${data.project.title}` : 'Project');

  if (!data) {
    return <div className="mx-auto max-w-7xl">{error ? <Alert tone="error">{error}</Alert> : <p className="flex items-center gap-2 text-ivory-muted" role="status"><Spinner /> Loading project…</p>}</div>;
  }

  const p = data.project;
  const a = data.access;
  const open = p.status !== 'completed' && p.status !== 'cancelled';
  /** Runs an update that answers with the project, then shows it. Errors go to the caller. */
  const act: Act = async (fn, success) => {
    setMessage(null);
    const next = await fn();
    setData(next);
    setMessage({ tone: 'success', text: success });
  };
  /** The same, for buttons without their own error display. */
  const quick = (fn: () => Promise<ProjectDetailResponse>, success: string) =>
    act(fn, success).catch((err: unknown) => setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Something went wrong.' }));

  const tabs: Tab[] = a.fieldOnly
    ? ['overview', 'scope', 'work', 'materials', 'punch', 'updates']
    : ['overview', 'scope', 'work', 'materials', 'change-orders', 'payments', ...(a.financials ? (['costs'] as Tab[]) : []), 'punch', 'updates', 'history'];
  const tab = tabs.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'overview';
  const selectedCo = Number(params.get('co')) || null;
  const go = (t: Tab, extra: Record<string, string> = {}) => setParams(t === 'overview' ? new URLSearchParams(extra) : new URLSearchParams({ tab: t, ...extra }), { replace: true });
  const props: TabProps = { data, act: (fn, s) => act(fn, s), people, me: user.id, open };
  const actProps = { ...props, act: (fn: () => Promise<ProjectDetailResponse>, s: string) => quick(fn, s) };

  return (
    <div className="mx-auto max-w-7xl">
      <Link to="/projects" className="btn-ghost -ml-3 mb-2">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        All projects
      </Link>
      <header className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="page-title">{p.title}</h1>
            <span className="badge-gold tabular">{projectNumber(p.number)}</span>
            <ProjectStatusBadge status={p.status} />
          </div>
          <p className="mt-2 text-sm text-ivory-muted">
            {can('customers:read') ? (
              <Link to={`/customers/${p.customer.id}`} className="text-gold-light hover:underline">
                {customerNumber(p.customer.number)} {p.customer.name}
              </Link>
            ) : (
              p.customer.name
            )}
            {p.property && ` · ${p.property.address}`}
            {can('estimates:read') && (
              <>
                {' · '}
                <Link to={`/estimates/${p.estimate.id}`} className="text-gold-light hover:underline">
                  Estimate E-{p.estimate.number}
                </Link>
              </>
            )}
            {can('pipeline:read') && (
              <>
                {' · '}
                <Link to={`/pipeline/${p.opportunity.id}`} className="text-gold-light hover:underline">
                  {p.opportunity.title}
                </Link>
              </>
            )}
          </p>
          {p.duplicate && (
            <p className="mt-1 text-xs text-ivory-dim">
              Additional project from the same estimate, authorized by {p.duplicate.authorizedBy.fullName}: {p.duplicate.reason}
            </p>
          )}
          {p.cancelledAt && <p className="mt-2 text-sm text-danger">Cancelled {formatDateTime(p.cancelledAt)}: {p.cancelReason}</p>}
        </div>
        {(a.write || a.manage) && (
          <div className="flex flex-wrap items-center gap-2">
            {a.write && open && projectMoves(p.status).length > 0 && (
              <label className="text-sm">
                <span className="sr-only">Move the project to</span>
                <select
                  className="input py-2"
                  value=""
                  onChange={(e) => e.target.value && void quick(() => apiPost(`/api/projects/${p.id}/status`, { status: e.target.value }), `Moved to ${PROJECT_STATUS_LABELS[e.target.value as ProjectStatus].toLowerCase()}.`)}
                >
                  <option value="">Move to…</option>
                  {projectMoves(p.status).map((s) => (
                    <option key={s} value={s}>
                      {PROJECT_STATUS_LABELS[s]}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {a.write && (p.status === 'in_progress' || p.status === 'punch_list') && (
              <button type="button" className="btn-primary" onClick={() => go('punch')}>
                <CircleCheck className="h-4 w-4" aria-hidden="true" />
                Complete…
              </button>
            )}
            {a.manage && open && (
              <button type="button" className="btn-ghost" onClick={() => setDialog('cancel')}>
                <Trash className="h-4 w-4" aria-hidden="true" />
                Cancel project
              </button>
            )}
            {a.manage && !open && (
              <button type="button" className="btn-secondary" onClick={() => setDialog('reopen')}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                Reopen
              </button>
            )}
          </div>
        )}
      </header>

      <nav aria-label="Project sections" className="-mx-4 mb-5 overflow-x-auto border-b border-white/[0.07] px-4 sm:mx-0 sm:px-0">
        <ul className="flex gap-1">
          {tabs.map((t) => (
            <li key={t}>
              <button
                type="button"
                aria-current={t === tab ? 'page' : undefined}
                onClick={() => go(t)}
                className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm ${t === tab ? 'border-gold text-gold-light' : 'border-transparent text-ivory-muted hover:text-ivory'}`}
              >
                {TAB_LABELS[t]}
                {t === 'punch' && data.tasks.some((x) => x.kind === 'punch' && (x.status === 'open' || x.status === 'in_progress')) && (
                  <span className="ml-1.5 text-xs text-gold">{data.tasks.filter((x) => x.kind === 'punch' && (x.status === 'open' || x.status === 'in_progress')).length}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      {message && (
        <div className="mb-4">
          <Alert tone={message.tone}>{message.text}</Alert>
        </div>
      )}

      {tab === 'overview' && <Overview {...actProps} />}
      {tab === 'scope' && <ScopeTab {...props} />}
      {tab === 'work' && <WorkTab {...actProps} />}
      {tab === 'materials' && <MaterialsTab {...actProps} vendors={vendors} />}
      {tab === 'change-orders' && <ChangeOrdersTab {...props} selected={selectedCo} onSelect={(n) => go('change-orders', n ? { co: String(n) } : {})} />}
      {tab === 'payments' && <PaymentsTab {...props} />}
      {tab === 'costs' && <CostsTab {...props} vendors={vendors} />}
      {tab === 'punch' && <PunchAndCompletion {...props} quick={actProps.act} />}
      {tab === 'updates' && <Updates {...props} />}
      {tab === 'history' && (
        <Card title="History">
          <Timeline items={(data.events ?? []).map(describeProjectEvent)} />
        </Card>
      )}

      {dialog === 'cancel' && (
        <ReasonDialog
          title={`Cancel ${projectNumber(p.number)}`}
          label="Why is the project cancelled?"
          action="Cancel project"
          danger
          note="Draft and sent change orders are voided. Payments and costs stay on record; an owner or administrator can reopen the project."
          onClose={() => setDialog(null)}
          onSubmit={(reason) => act(() => apiPost(`/api/projects/${p.id}/cancel`, { reason }), 'Project cancelled.').then(() => setDialog(null))}
        />
      )}
      {dialog === 'reopen' && (
        <ReasonDialog
          title={`Reopen ${projectNumber(p.number)}`}
          label="Why is the project reopened?"
          action="Reopen"
          note={p.status === 'completed' ? 'It returns to the punch list. The earlier sign-off stays in the history.' : 'It returns to planning.'}
          onClose={() => setDialog(null)}
          onSubmit={(reason) => act(() => apiPost(`/api/projects/${p.id}/reopen`, { reason }), 'Project reopened.').then(() => setDialog(null))}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

function Overview(props: TabProps) {
  const { data, act, people, open } = props;
  const p = data.project;
  const [editing, setEditing] = useState(false);
  const next = data.milestones.filter((m) => !m.completedAt).slice(0, 3);
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <div className="space-y-6">
        <Card
          title="Details"
          action={
            data.access.write && p.status !== 'cancelled' && !editing ? (
              <button type="button" className="btn-ghost px-2 py-1 text-sm" onClick={() => setEditing(true)}>
                Edit
              </button>
            ) : undefined
          }
        >
          {editing ? (
            <DetailsForm data={data} act={act} people={people} onDone={() => setEditing(false)} />
          ) : (
            <dl className="grid gap-4 text-sm sm:grid-cols-2">
              <Detail label="Status" value={PROJECT_STATUS_LABELS[p.status]} />
              <Detail label="Project manager" value={p.projectManager?.fullName} />
              <Detail label="Start" value={p.startOn ? day(p.startOn) : null} />
              <Detail label="Target completion" value={p.targetCompletionOn ? day(p.targetCompletionOn) : null} />
              <Detail label="Accepted" value={`${formatDateTime(p.estimate.acceptedAt)} by ${p.estimate.signerName}`} />
              <Detail label="Created" value={`${formatDateTime(p.createdAt)}${p.createdBy ? ` by ${p.createdBy.fullName}` : ''}`} />
              {p.completion && <Detail label="Completed" value={`${day(p.completion.signedOn)}, signed off by ${p.completion.signedBy}`} />}
              {p.notes && (
                <div className="sm:col-span-2">
                  <Detail label="Notes" value={<span className="whitespace-pre-line">{p.notes}</span>} />
                </div>
              )}
            </dl>
          )}
        </Card>
        <Card title="Next milestones">
          {next.length === 0 ? (
            <p className="text-sm text-ivory-dim">Every milestone is complete.</p>
          ) : (
            <ul className="space-y-1.5 text-sm">
              {next.map((m) => (
                <li key={m.id} className="flex justify-between gap-3">
                  <span className="text-ivory">{m.title}</span>
                  <span className="text-ivory-dim">{m.dueOn ? day(m.dueOn) : 'No date'}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {!data.access.fieldOnly && data.completionProblems.length > 0 && open && (
          <Card title="Before completion">
            <ul className="list-inside list-disc space-y-0.5 text-sm text-ivory-muted">
              {data.completionProblems.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </Card>
        )}
      </div>
      <div className="space-y-6">
        {data.reconciliation && <ReconciliationPanel data={data} r={data.reconciliation} />}
        <Team {...props} />
      </div>
    </div>
  );
}

function DetailsForm({ data, act, people, onDone }: Pick<TabProps, 'data' | 'act' | 'people'> & { onDone: () => void }) {
  const p = data.project;
  const [form, setForm] = useState({ title: p.title, projectManagerUserId: p.projectManager?.id ?? '', startOn: p.startOn ?? '', targetCompletionOn: p.targetCompletionOn ?? '', notes: p.notes ?? '' });
  const action = useAction();
  const managers = people.filter((x) => hasPermission(x.role, 'projects:write'));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action
      .run(() =>
        act(
          () =>
            apiPatch(`/api/projects/${p.id}`, {
              title: form.title,
              projectManagerUserId: form.projectManagerUserId || null,
              startOn: form.startOn || null,
              targetCompletionOn: form.targetCompletionOn || null,
              notes: form.notes,
            }),
          'Project details saved.',
        ),
      )
      .then((ok) => ok && onDone());
  };
  return (
    <form className="space-y-3" onSubmit={submit} aria-label="Project details">
      {action.error && <Alert tone="error">{action.error.message}</Alert>}
      <Field label="Title" value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} />
      <SelectField label="Project manager" value={form.projectManagerUserId} onChange={(v) => setForm((f) => ({ ...f, projectManagerUserId: v }))} options={[{ value: '', label: 'Not assigned' }, ...managers.map((m) => ({ value: m.id, label: m.fullName }))]} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Start" type="date" value={form.startOn} onChange={(e) => setForm((f) => ({ ...f, startOn: e.target.value }))} />
        <Field label="Target completion" type="date" value={form.targetCompletionOn} onChange={(e) => setForm((f) => ({ ...f, targetCompletionOn: e.target.value }))} error={action.error?.fields.targetCompletionOn} />
      </div>
      <div>
        <label htmlFor="project-notes" className="label">
          Notes
        </label>
        <textarea id="project-notes" className="input min-h-[4rem]" value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} maxLength={4000} />
      </div>
      <div className="flex gap-2">
        <button type="submit" className="btn-primary" disabled={action.busy || !form.title.trim()}>
          {action.busy && <Spinner />}
          Save
        </button>
        <button type="button" className="btn-ghost" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Team({ data, act, people, open }: TabProps) {
  const [form, setForm] = useState({ userId: '', role: 'installer' as MemberRole });
  const write = data.access.write && open;
  const candidates = people.filter((x) => !data.members.some((m) => m.user.id === x.id));
  return (
    <Card title="Team">
      {data.members.length === 0 && <p className="text-sm text-ivory-dim">Nobody is assigned yet.</p>}
      <ul className="space-y-2 text-sm">
        {data.members.map((m) => (
          <li key={m.user.id} className="flex items-center justify-between gap-2">
            <span>
              <span className="text-ivory">{m.user.fullName}</span>
              <span className="block text-xs text-ivory-dim">{MEMBER_ROLE_LABELS[m.role]}</span>
            </span>
            {write && m.user.id !== data.project.projectManager?.id && (
              <button type="button" className="icon-btn" aria-label={`Remove ${m.user.fullName}`} onClick={() => void act(() => api('DELETE', `/api/projects/${data.project.id}/members/${m.user.id}`), `${m.user.fullName} removed from the team.`)}>
                <UserMinus className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {write && candidates.length > 0 && (
        <form
          className="mt-4 grid gap-2 border-t border-white/[0.07] pt-4"
          aria-label="Add to the team"
          onSubmit={(e) => {
            e.preventDefault();
            const person = people.find((x) => x.id === form.userId);
            void act(() => apiPost(`/api/projects/${data.project.id}/members`, form), `${person?.fullName ?? 'They'} added to the team.`).then(() => setForm({ userId: '', role: 'installer' }));
          }}
        >
          <SelectField label="Person" value={form.userId} onChange={(v) => setForm((f) => ({ ...f, userId: v }))} options={[{ value: '', label: 'Choose…' }, ...candidates.map((x) => ({ value: x.id, label: x.fullName }))]} />
          <SelectField label="Role" value={form.role} onChange={(v) => setForm((f) => ({ ...f, role: v as MemberRole }))} options={MEMBER_ROLES.map((r) => ({ value: r, label: MEMBER_ROLE_LABELS[r] }))} />
          <button type="submit" className="btn-secondary" disabled={!form.userId}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add to the team
          </button>
        </form>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Punch list and completion
// ---------------------------------------------------------------------------

function PunchAndCompletion(props: TabProps & { quick: Act }) {
  const { data, act, open } = props;
  const p = data.project;
  const punch = data.tasks.filter((t) => t.kind === 'punch');
  const [completing, setCompleting] = useState(false);
  const ready = p.status === 'in_progress' || p.status === 'punch_list';
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <Card title="Punch list">
        {punch.length === 0 && <p className="text-sm text-ivory-dim">No punch items. Add what remains to finish once installation is substantially done.</p>}
        <ul className="divide-y divide-white/[0.06]">
          {punch.map((t) => (
            <TaskRow key={t.id} {...props} act={props.quick} task={t} />
          ))}
        </ul>
        {data.access.write && open && <NewTaskForm {...props} act={props.quick} kind="punch" />}
      </Card>
      <Card title="Completion">
        {p.completion ? (
          <div className="space-y-1 text-sm">
            <p className="text-ivory">
              Completed {formatDateTime(p.completion.completedAt)}. Final walkthrough signed off by {p.completion.signedBy} on {day(p.completion.signedOn)}.
            </p>
            {p.completion.note && <p className="text-ivory-muted">{p.completion.note}</p>}
          </div>
        ) : (
          <>
            {data.completionProblems.length ? (
              <ul className="list-inside list-disc space-y-0.5 text-sm text-ivory-muted">
                {data.completionProblems.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ivory-muted">Tasks, punch list and change orders are settled.</p>
            )}
            {data.reconciliation && data.reconciliation.outstandingCents > 0 && (
              <p className="mt-2 text-xs text-ivory-dim">An outstanding balance doesn't block completion; it is recorded with it.</p>
            )}
            {data.access.write && ready && (
              <button type="button" className="btn-primary mt-4 w-full" disabled={data.completionProblems.length > 0} onClick={() => setCompleting(true)}>
                <CircleCheck className="h-4 w-4" aria-hidden="true" />
                Complete project
              </button>
            )}
            {data.access.write && !ready && open && <p className="mt-3 text-xs text-ivory-dim">Move the project to in progress or the punch list to complete it.</p>}
          </>
        )}
      </Card>
      {completing && <CompleteDialog data={data} act={act} onClose={() => setCompleting(false)} />}
    </div>
  );
}

function CompleteDialog({ data, act, onClose }: { data: ProjectDetailResponse; act: Act; onClose: () => void }) {
  const [form, setForm] = useState({ signedBy: data.project.customer.name, signedOn: isoDay(new Date()), note: '' });
  const action = useAction();
  const outstanding = data.reconciliation?.outstandingCents ?? 0;
  return (
    <Dialog
      title={`Complete ${projectNumber(data.project.number)}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={action.busy || !form.signedBy.trim()}
            onClick={() => void action.run(() => act(() => apiPost(`/api/projects/${data.project.id}/complete`, { ...form, note: form.note || null }), 'Project completed.')).then((ok) => ok && onClose())}
          >
            {action.busy && <Spinner />}
            Complete project
          </button>
        </>
      }
    >
      {action.error && <Alert tone="error">{action.error.message}</Alert>}
      <p className="text-sm text-ivory-muted">Record the customer's sign-off of the final walkthrough.{outstanding > 0 && ' The final payment becomes due.'}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Signed off by" value={form.signedBy} onChange={(e) => setForm((f) => ({ ...f, signedBy: e.target.value }))} />
        <Field label="Date" type="date" max={isoDay(new Date())} value={form.signedOn} onChange={(e) => setForm((f) => ({ ...f, signedOn: e.target.value }))} error={action.error?.fields.signedOn} />
      </div>
      <Field label="Note (optional)" value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Progress updates
// ---------------------------------------------------------------------------

function Updates({ data, act }: TabProps) {
  const canPost = (data.access.write || data.access.fieldOnly) && data.project.status !== 'cancelled';
  const [form, setForm] = useState({ kind: 'update' as UpdateKind, body: '' });
  const [refs, setRefs] = useState<{ kind: ReferenceKind; title: string; url: string }[]>([]);
  const action = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action
      .run(() => act(() => apiPost(`/api/projects/${data.project.id}/updates`, { ...form, references: refs.filter((r) => r.url.trim()) }), 'Update posted.'))
      .then((ok) => {
        if (ok) {
          setForm({ kind: 'update', body: '' });
          setRefs([]);
        }
      });
  };
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_24rem]">
      <Card title="Progress">
        {data.updates.length === 0 && <p className="text-sm text-ivory-dim">No updates yet.</p>}
        <ol className="space-y-4">
          {data.updates.map((u) => (
            <li key={u.id} className="text-sm">
              <p className="text-xs text-ivory-dim">
                <span className="badge-neutral mr-1.5">{UPDATE_KIND_LABELS[u.kind]}</span>
                {formatDateTime(u.occurredAt)}
                {u.author ? ` · ${u.author.fullName}` : ''}
              </p>
              <p className="mt-1 whitespace-pre-line text-ivory">{u.body}</p>
              {u.references.length > 0 && (
                <ul className="mt-1.5 flex flex-wrap gap-2">
                  {u.references.map((r) => (
                    <li key={r.id}>
                      <a href={r.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-gold-light hover:underline">
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        {REFERENCE_KIND_LABELS[r.kind]}: {r.title}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      </Card>
      {canPost && (
        <form className="card h-fit space-y-3 p-5" aria-label="Post an update" onSubmit={submit}>
          <h2 className="section-title">Post an update</h2>
          {action.error && <Alert tone="error">{action.error.message}</Alert>}
          <SelectField label="Kind" value={form.kind} onChange={(v) => setForm((f) => ({ ...f, kind: v as UpdateKind }))} options={UPDATE_KINDS.map((k) => ({ value: k, label: UPDATE_KIND_LABELS[k] }))} />
          <div>
            <label htmlFor="update-body" className="label">
              Update
            </label>
            <textarea id="update-body" className="input min-h-[5rem]" value={form.body} onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))} maxLength={4000} />
          </div>
          {refs.map((r, i) => (
            <div key={i} className="grid gap-2 rounded-lg border border-white/[0.07] p-3" role="group" aria-label={`Link ${i + 1}`}>
              <div className="grid grid-cols-[7rem_1fr] gap-2">
                <SelectField label="Kind" value={r.kind} onChange={(v) => setRefs((rs) => rs.map((x, j) => (j === i ? { ...x, kind: v as ReferenceKind } : x)))} options={REFERENCE_KINDS.map((k) => ({ value: k, label: REFERENCE_KIND_LABELS[k] }))} />
                <Field label="Title" value={r.title} onChange={(e) => setRefs((rs) => rs.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
              </div>
              <Field label="Link" type="url" placeholder="https://" value={r.url} onChange={(e) => setRefs((rs) => rs.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} />
            </div>
          ))}
          <button type="button" className="btn-ghost px-3 py-1.5 text-sm" onClick={() => setRefs((rs) => [...rs, { kind: 'photo', title: '', url: '' }])} disabled={refs.length >= 10}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add a photo or document link
          </button>
          <p className="text-xs text-ivory-dim">Links point to photos or documents kept elsewhere (a shared drive or album). File uploads arrive with Files & Documents.</p>
          <button type="submit" className="btn-primary" disabled={action.busy || !form.body.trim()}>
            {action.busy && <Spinner />}
            Post update
          </button>
        </form>
      )}
    </div>
  );
}
