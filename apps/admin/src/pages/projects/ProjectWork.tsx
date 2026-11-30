import { useState, type FormEvent } from 'react';
import { Check, Plus } from 'lucide-react';
import {
  LINE_KIND_LABELS,
  MATERIAL_STATUS_LABELS,
  MATERIAL_STATUSES,
  SCHEDULE_STATUS_LABELS,
  FIELD_TASK_STATUSES,
  MANAGER_TASK_STATUSES,
  TASK_STATUS_LABELS,
  formatSignedUsd,
  type AssignablePerson,
  type Material,
  type MaterialStatus,
  type ProjectDetailResponse,
  type ProjectTask,
  type TaskKind,
  type TaskStatus,
  type Vendor,
} from '@velluto/shared';
import { apiPatch, apiPost } from '../../lib/api';
import { centsToInput, fromDateTimeInput, parseMoney } from '../../lib/format';
import { Card } from '../../components/record';
import { MaterialStatusBadge, Money, TaskStatusBadge, day, useAction } from '../../components/projects';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Alert, Field, SelectField, Spinner, formatDateTime } from '../../components/ui';

export type Act = (fn: () => Promise<ProjectDetailResponse>, success: string) => Promise<void>;

export interface TabProps {
  data: ProjectDetailResponse;
  /** Runs an update and shows the project it returns; rejects so a form can show the error. */
  act: Act;
  /** The same for one-click controls: errors are shown at the top of the page. */
  quick: Act;
  /** Active staff (for managers); empty for everyone else. */
  people: AssignablePerson[];
  /** Signed-in user. */
  me: string;
  /** The project's work can still change (not completed or cancelled). */
  open: boolean;
}

const path = (data: ProjectDetailResponse, rest = '') => `/api/projects/${data.project.id}${rest}`;

// ---------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------

export function ScopeTab({ data }: TabProps) {
  const sections: { title: string; kind: string; items: ProjectDetailResponse['scope'] }[] = [];
  for (const s of data.scope) {
    const last = sections.at(-1);
    if (last && last.title === s.sectionTitle) last.items.push(s);
    else sections.push({ title: s.sectionTitle, kind: s.sectionKind, items: [s] });
  }
  const money = data.access.money;
  return (
    <div className="space-y-4">
      <p className="text-sm text-ivory-muted">
        The scope accepted on estimate E-{data.project.estimate.number} (version {data.project.estimate.version}), then each approved change order. It is a frozen copy: the accepted estimate is never changed.
      </p>
      {sections.map((s, i) => (
        <section key={`${s.title}-${i}`} className="card p-5" aria-label={s.title}>
          <p className="text-xs uppercase tracking-wider text-gold">{s.kind === 'change_order' ? 'Approved change order' : s.kind === 'included' ? 'Included' : s.kind === 'choice' ? 'Chosen alternative' : 'Selected upgrade'}</p>
          <h3 className="text-lg text-ivory">{s.title}</h3>
          <ul className="mt-3 divide-y divide-white/[0.06] text-sm">
            {s.items.map((l) => (
              <li key={l.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
                <div className="min-w-0">
                  <span className="text-ivory">{l.name}</span>
                  <span className="ml-2 text-xs text-ivory-dim">{LINE_KIND_LABELS[l.kind]}</span>
                  {l.description && <span className="block text-xs text-ivory-dim">{l.description}</span>}
                </div>
                <span className="tabular text-ivory-muted">
                  {l.quantity} {l.unit}
                  {money && l.unitPriceCents !== null && ` × ${formatSignedUsd(l.unitPriceCents)}`}
                  {money && (
                    <span className="ml-4 inline-block min-w-[6rem] text-right text-ivory">
                      <Money cents={l.amountCents} />
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {money && data.acceptedTotals && data.acceptedTotals.discountCents > 0 && (
        <p className="text-xs text-ivory-dim">The accepted estimate also carries a discount of {formatSignedUsd(-data.acceptedTotals.discountCents)}, shown in the contract on the overview.</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Milestones, tasks and visits
// ---------------------------------------------------------------------------

/** Status control for a task: managers, and crew on their own tasks. */
export function TaskRow({ task, data, act, quick, me, open, people }: TabProps & { task: ProjectTask }) {
  // Managers set any status; crew only what FIELD_TASK_STATUSES allows on their own work.
  const allowed = data.access.write ? MANAGER_TASK_STATUSES : task.assignee?.id === me ? FIELD_TASK_STATUSES[task.kind] : [];
  const submitted = task.status === 'submitted';
  const canChange = open && !submitted && allowed.includes(task.status);
  const [editing, setEditing] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [assignee, setAssignee] = useState('');
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0 flex-1">
        <p className={task.status === 'done' || task.status === 'cancelled' ? 'text-ivory-muted line-through decoration-white/20' : 'text-ivory'}>{task.title}</p>
        <p className="text-xs text-ivory-dim">
          {[
            task.location,
            submitted ? `submitted by ${task.createdBy?.fullName ?? 'field crew'}` : task.assignee ? task.assignee.fullName : 'Unassigned',
            task.dueOn ? `due ${day(task.dueOn)}` : null,
            task.completedBy ? `done by ${task.completedBy.fullName}` : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {task.description && <p className="text-xs text-ivory-muted">{task.description}</p>}
        {submitted && data.access.write && open && (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <SelectField label="Assign to" value={assignee} onChange={setAssignee} options={[{ value: '', label: 'Unassigned' }, ...people.map((p) => ({ value: p.id, label: p.fullName }))]} />
            <button
              type="button"
              className="btn-primary px-3 py-2 text-sm"
              onClick={() => void quick(() => apiPost(path(data, `/tasks/${task.id}/review`), { decision: 'approve', assigneeUserId: assignee || null }), `"${task.title}" approved for the punch list.`)}
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              Approve
            </button>
            <button type="button" className="btn-ghost px-3 py-2 text-sm" onClick={() => setRejecting(true)}>
              Reject
            </button>
          </div>
        )}
        {rejecting && (
          <ReasonDialog
            title={`Reject "${task.title}"`}
            label="Why isn't it on the punch list?"
            action="Reject item"
            onClose={() => setRejecting(false)}
            onSubmit={(reason) => act(() => apiPost(path(data, `/tasks/${task.id}/review`), { decision: 'reject', reason }), `"${task.title}" rejected.`).then(() => setRejecting(false))}
          />
        )}
        {editing && data.access.write && (
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <SelectField
              label="Assignee"
              value={task.assignee?.id ?? ''}
              onChange={(v) => void quick(() => apiPatch(path(data, `/tasks/${task.id}`), { assigneeUserId: v || null }), 'Task reassigned.').then(() => setEditing(false))}
              options={[{ value: '', label: 'Unassigned' }, ...people.map((p) => ({ value: p.id, label: p.fullName }))]}
            />
          </div>
        )}
      </div>
      <div className="flex items-center gap-2">
        {canChange ? (
          <label className="text-sm">
            <span className="sr-only">Status of {task.title}</span>
            <select
              className="input py-1.5"
              value={task.status}
              onChange={(e) => void quick(() => apiPatch(path(data, `/tasks/${task.id}`), { status: e.target.value as TaskStatus }), `"${task.title}" is ${TASK_STATUS_LABELS[e.target.value as TaskStatus].toLowerCase()}.`)}
            >
              {allowed.map((s) => (
                <option key={s} value={s}>
                  {TASK_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <TaskStatusBadge status={task.status} />
        )}
        {data.access.write && open && !submitted && (
          <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setEditing((e) => !e)} aria-expanded={editing}>
            {editing ? 'Close' : 'Assign'}
          </button>
        )}
      </div>
    </li>
  );
}

/** Field crew: submit a punch item for the project manager's approval. */
export function SubmitPunchForm({ data, act }: Pick<TabProps, 'data' | 'act'>) {
  const [form, setForm] = useState({ title: '', location: '', description: '' });
  const action = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await action.run(() =>
      act(() => apiPost(path(data, '/tasks'), { kind: 'punch', title: form.title, location: form.location || null, description: form.description || null }), 'Punch item submitted. The project manager will review it.'),
    );
    if (ok) setForm({ title: '', location: '', description: '' });
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="mt-4 space-y-3 border-t border-white/[0.07] pt-4" aria-label="Submit a punch item">
      {action.error && <Alert tone="error">{action.error.message}</Alert>}
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
        <Field label="What needs attention" value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} maxLength={200} />
        <Field label="Location" placeholder="Pantry door" value={form.location} onChange={(e) => setForm((f) => ({ ...f, location: e.target.value }))} maxLength={120} />
      </div>
      <Field label="Details (optional)" value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} maxLength={2000} />
      <button type="submit" className="btn-primary" disabled={action.busy || !form.title.trim()}>
        {action.busy ? <Spinner /> : <Plus className="h-4 w-4" aria-hidden="true" />}
        Submit for approval
      </button>
      <p className="text-xs text-ivory-dim">The project manager approves it onto the punch list and decides when it is resolved.</p>
    </form>
  );
}

/** Adds a task or a punch item. */
export function NewTaskForm({ data, act, people, kind }: TabProps & { kind: TaskKind }) {
  const [form, setForm] = useState({ title: '', location: '', assigneeUserId: '', dueOn: '', milestoneId: '' });
  const action = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await action.run(() =>
      act(
        () =>
          apiPost(path(data, '/tasks'), {
            kind,
            title: form.title,
            location: form.location || null,
            assigneeUserId: form.assigneeUserId || null,
            dueOn: form.dueOn || null,
            milestoneId: form.milestoneId || null,
          }),
        kind === 'punch' ? 'Punch item added.' : 'Task added.',
      ),
    );
    if (ok) setForm({ title: '', location: '', assigneeUserId: '', dueOn: '', milestoneId: '' });
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="mt-4 space-y-3 border-t border-white/[0.07] pt-4" aria-label={kind === 'punch' ? 'New punch item' : 'New task'}>
      {action.error && <Alert tone="error">{action.error.message}</Alert>}
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
        <Field label={kind === 'punch' ? 'Punch item' : 'Task'} value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} maxLength={200} />
        {kind === 'punch' ? (
          <Field label="Location" placeholder="Pantry door" value={form.location} onChange={(e) => setForm((f) => ({ ...f, location: e.target.value }))} maxLength={120} />
        ) : (
          <SelectField label="Milestone" value={form.milestoneId} onChange={(v) => setForm((f) => ({ ...f, milestoneId: v }))} options={[{ value: '', label: 'None' }, ...data.milestones.map((m) => ({ value: m.id, label: m.title }))]} />
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <SelectField label="Assign to" value={form.assigneeUserId} onChange={(v) => setForm((f) => ({ ...f, assigneeUserId: v }))} options={[{ value: '', label: 'Unassigned' }, ...people.map((p) => ({ value: p.id, label: p.fullName }))]} />
        <Field label="Due" type="date" value={form.dueOn} onChange={(e) => setForm((f) => ({ ...f, dueOn: e.target.value }))} />
        <button type="submit" className="btn-primary" disabled={action.busy || !form.title.trim()}>
          {action.busy ? <Spinner /> : <Plus className="h-4 w-4" aria-hidden="true" />}
          Add
        </button>
      </div>
    </form>
  );
}

export function WorkTab(props: TabProps) {
  const { data, act, quick, people, open } = props;
  const write = data.access.write && open;
  const tasks = data.tasks.filter((t) => t.kind === 'task');
  const [milestone, setMilestone] = useState({ title: '', dueOn: '' });
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="space-y-6">
        <Card title="Milestones">
          <ol className="divide-y divide-white/[0.06]">
            {data.milestones.map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <label className="flex min-w-0 items-center gap-3">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-[#b89a64]"
                    checked={m.completedAt !== null}
                    disabled={!write}
                    onChange={(e) => void quick(() => apiPatch(path(data, `/milestones/${m.id}`), { completed: e.target.checked }), e.target.checked ? `"${m.title}" completed.` : `"${m.title}" reopened.`)}
                  />
                  <span className={m.completedAt ? 'text-ivory-muted' : 'text-ivory'}>{m.title}</span>
                </label>
                <span className="shrink-0 text-xs text-ivory-dim">
                  {m.completedAt ? `Done ${formatDateTime(m.completedAt)}` : m.dueOn ? `Due ${day(m.dueOn)}` : ''}
                </span>
              </li>
            ))}
          </ol>
          {write && (
            <form
              className="mt-3 grid gap-2 border-t border-white/[0.07] pt-3 sm:grid-cols-[2fr_1fr_auto] sm:items-end"
              aria-label="New milestone"
              onSubmit={(e) => {
                e.preventDefault();
                void act(() => apiPost(path(data, '/milestones'), { title: milestone.title, dueOn: milestone.dueOn || null }), 'Milestone added.')
                  .then(() => setMilestone({ title: '', dueOn: '' }))
                  .catch((err: unknown) => void quick(() => Promise.reject(err), ''));
              }}
            >
              <Field label="Milestone" value={milestone.title} onChange={(e) => setMilestone((m) => ({ ...m, title: e.target.value }))} />
              <Field label="Due" type="date" value={milestone.dueOn} onChange={(e) => setMilestone((m) => ({ ...m, dueOn: e.target.value }))} />
              <button type="submit" className="btn-secondary" disabled={!milestone.title.trim()}>
                Add
              </button>
            </form>
          )}
        </Card>
        <Card title="Tasks">
          {tasks.length === 0 && <p className="text-sm text-ivory-dim">No tasks yet.</p>}
          <ul className="divide-y divide-white/[0.06]">
            {tasks.map((t) => (
              <TaskRow key={t.id} {...props} task={t} />
            ))}
          </ul>
          {write && <NewTaskForm {...props} kind="task" />}
        </Card>
      </div>
      <Card title="Installation schedule">
        <Visits {...props} />
        {write && <NewVisitForm data={data} act={act} people={people} />}
      </Card>
    </div>
  );
}

function Visits({ data, quick, open }: TabProps) {
  if (!data.schedule.length) return <p className="text-sm text-ivory-dim">No visits booked yet.</p>;
  return (
    <ul className="divide-y divide-white/[0.06]">
      {data.schedule.map((s) => (
        <li key={s.id} className="py-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={s.status === 'cancelled' ? 'text-ivory-muted line-through decoration-white/20' : 'text-ivory'}>{s.title}</p>
            <span className={s.status === 'scheduled' ? 'badge-gold' : s.status === 'done' ? 'badge-teal' : 'badge-neutral'}>{SCHEDULE_STATUS_LABELS[s.status]}</span>
          </div>
          <p className="text-ivory-muted">
            {formatDateTime(s.startsAt)} – {formatDateTime(s.endsAt)}
          </p>
          <p className="text-xs text-ivory-dim">{s.crew.length ? s.crew.map((c) => c.fullName).join(', ') : 'No crew assigned'}</p>
          {s.notes && <p className="text-xs text-ivory-muted">{s.notes}</p>}
          {data.access.write && open && s.status === 'scheduled' && (
            <div className="mt-2 flex gap-2">
              <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => void quick(() => apiPatch(path(data, `/schedule/${s.id}`), { status: 'done' }), 'Visit marked done.')}>
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Done
              </button>
              <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => void quick(() => apiPatch(path(data, `/schedule/${s.id}`), { status: 'cancelled' }), 'Visit cancelled.')}>
                Cancel visit
              </button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function NewVisitForm({ data, act, people }: Pick<TabProps, 'data' | 'act' | 'people'>) {
  const blank = { title: '', startsAt: '', endsAt: '', notes: '', crew: [] as string[] };
  const [form, setForm] = useState(blank);
  const [confirmOverlap, setConfirmOverlap] = useState(false);
  const action = useAction();
  const conflict = action.error?.fields.crew;
  const crewChoices = people.filter((p) => p.role === 'field' || data.members.some((m) => m.user.id === p.id));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await action.run(() =>
      act(
        () =>
          apiPost(path(data, '/schedule'), {
            title: form.title,
            startsAt: fromDateTimeInput(form.startsAt),
            endsAt: fromDateTimeInput(form.endsAt),
            notes: form.notes || null,
            crew: form.crew,
            ...(confirmOverlap ? { confirmOverlap: true } : {}),
          }),
        'Visit booked.',
      ),
    );
    if (ok) {
      setForm(blank);
      setConfirmOverlap(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="mt-4 space-y-3 border-t border-white/[0.07] pt-4" aria-label="Book a visit">
      {action.error && <Alert tone="error">{conflict ? action.error.apiMessage : action.error.message}</Alert>}
      <Field label="Visit" placeholder="Cabinet installation" value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Starts" type="datetime-local" value={form.startsAt} onChange={(e) => setForm((f) => ({ ...f, startsAt: e.target.value, endsAt: f.endsAt || e.target.value }))} />
        <Field label="Ends" type="datetime-local" value={form.endsAt} onChange={(e) => setForm((f) => ({ ...f, endsAt: e.target.value }))} />
      </div>
      <fieldset>
        <legend className="label">Crew</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {crewChoices.map((p) => (
            <label key={p.id} className="flex items-center gap-2 text-sm text-ivory">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[#b89a64]"
                checked={form.crew.includes(p.id)}
                onChange={(e) => setForm((f) => ({ ...f, crew: e.target.checked ? [...f.crew, p.id] : f.crew.filter((x) => x !== p.id) }))}
              />
              {p.fullName}
            </label>
          ))}
          {crewChoices.length === 0 && <span className="text-sm text-ivory-dim">Add field crew to the team first.</span>}
        </div>
      </fieldset>
      <Field label="Notes" value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
      {conflict && (
        <label className="flex items-start gap-2 text-sm text-ivory-muted">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#b89a64]" checked={confirmOverlap} onChange={(e) => setConfirmOverlap(e.target.checked)} />
          Book it anyway: the overlap is intended.
        </label>
      )}
      <button type="submit" className="btn-primary" disabled={action.busy || !form.title.trim() || !form.startsAt || !form.endsAt}>
        {action.busy && <Spinner />}
        Book visit
      </button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

export function MaterialsTab({ data, act, quick, open, vendors }: TabProps & { vendors: Vendor[] }) {
  const write = data.access.write && open;
  const [adding, setAdding] = useState(false);
  return (
    <div className="space-y-4">
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[44rem] text-sm">
          <caption className="sr-only">Materials</caption>
          <thead className="text-left text-xs text-ivory-dim">
            <tr className="border-b border-white/[0.07]">
              <th className="px-4 py-3 font-normal">Material</th>
              <th className="px-4 py-3 font-normal">Vendor · PO</th>
              <th className="px-4 py-3 font-normal">Dates</th>
              {data.access.money && <th className="px-4 py-3 text-right font-normal">Expected cost</th>}
              <th className="px-4 py-3 font-normal">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {data.materials.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-ivory-muted">
                  No materials to procure.
                </td>
              </tr>
            )}
            {data.materials.map((m) => (
              <MaterialRow key={m.id} material={m} data={data} act={quick} write={write} vendors={vendors} />
            ))}
          </tbody>
        </table>
      </div>
      {write &&
        (adding ? (
          <NewMaterialForm data={data} act={act} vendors={vendors} onDone={() => setAdding(false)} />
        ) : (
          <button type="button" className="btn-secondary" onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add material
          </button>
        ))}
    </div>
  );
}

function MaterialRow({ material: m, data, act, write, vendors }: { material: Material; data: ProjectDetailResponse; act: Act; write: boolean; vendors: Vendor[] }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ vendorId: m.vendor?.id ?? '', poNumber: m.poNumber ?? '', expectedOn: m.expectedOn ?? '', cost: centsToInput(m.expectedCostCents) });
  const save = () =>
    act(
      () =>
        apiPatch(path(data, `/materials/${m.id}`), {
          vendorId: form.vendorId || null,
          poNumber: form.poNumber || null,
          expectedOn: form.expectedOn || null,
          ...(data.access.money ? { expectedCostCents: parseMoney(form.cost) ?? null } : {}),
        }),
      `"${m.description}" updated.`,
    ).then(() => setEditing(false));
  return (
    <tr className="align-top">
      <td className="px-4 py-3">
        <span className="text-ivory">{m.description}</span>
        <span className="block text-xs text-ivory-dim">
          {m.quantity} {m.unit}
        </span>
        {editing && (
          <div className="mt-2 grid gap-2">
            <SelectField label="Vendor" value={form.vendorId} onChange={(v) => setForm((f) => ({ ...f, vendorId: v }))} options={[{ value: '', label: 'None' }, ...vendors.filter((v) => v.active).map((v) => ({ value: v.id, label: v.name }))]} />
            <Field label="PO number" value={form.poNumber} onChange={(e) => setForm((f) => ({ ...f, poNumber: e.target.value }))} />
            <Field label="Expected" type="date" value={form.expectedOn} onChange={(e) => setForm((f) => ({ ...f, expectedOn: e.target.value }))} />
            {data.access.money && <Field label="Expected cost" inputMode="decimal" value={form.cost} onChange={(e) => setForm((f) => ({ ...f, cost: e.target.value }))} />}
            <div className="flex gap-2">
              <button type="button" className="btn-primary px-3 py-1.5 text-sm" onClick={() => void save()}>
                Save
              </button>
              <button type="button" className="btn-ghost px-3 py-1.5 text-sm" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </td>
      <td className="px-4 py-3 text-ivory-muted">
        {m.vendor?.name ?? <span className="text-ivory-dim">No vendor</span>}
        {m.poNumber && <span className="block text-xs">{m.poNumber}</span>}
      </td>
      <td className="px-4 py-3 text-xs text-ivory-muted">
        {m.orderedOn && <span className="block">Ordered {day(m.orderedOn)}</span>}
        {m.expectedOn && <span className="block">Expected {day(m.expectedOn)}</span>}
        {m.receivedOn && <span className="block">Received {day(m.receivedOn)}</span>}
      </td>
      {data.access.money && (
        <td className="px-4 py-3 text-right">
          <Money cents={m.expectedCostCents} />
        </td>
      )}
      <td className="px-4 py-3">
        {write ? (
          <div className="flex flex-col items-start gap-1">
            <label>
              <span className="sr-only">Status of {m.description}</span>
              <select
                className="input py-1.5"
                value={m.status}
                onChange={(e) => void act(() => apiPatch(path(data, `/materials/${m.id}`), { status: e.target.value as MaterialStatus }), `"${m.description}" is ${MATERIAL_STATUS_LABELS[e.target.value as MaterialStatus].toLowerCase()}.`)}
              >
                {MATERIAL_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {MATERIAL_STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
            </label>
            {!editing && (
              <button type="button" className="text-xs text-gold-light hover:underline" onClick={() => setEditing(true)}>
                Order details
              </button>
            )}
          </div>
        ) : (
          <MaterialStatusBadge status={m.status} />
        )}
      </td>
    </tr>
  );
}

function NewMaterialForm({ data, act, vendors, onDone }: { data: ProjectDetailResponse; act: Act; vendors: Vendor[]; onDone: () => void }) {
  const [form, setForm] = useState({ description: '', quantity: '1', unit: 'each', vendorId: '' });
  const action = useAction();
  return (
    <form
      className="card space-y-3 p-5"
      aria-label="New material"
      onSubmit={(e) => {
        e.preventDefault();
        void action
          .run(() => act(() => apiPost(path(data, '/materials'), { ...form, vendorId: form.vendorId || null }), 'Material added.'))
          .then((ok) => ok && onDone());
      }}
    >
      {action.error && <Alert tone="error">{action.error.message}</Alert>}
      <Field label="Material" value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Quantity" inputMode="decimal" value={form.quantity} onChange={(e) => setForm((f) => ({ ...f, quantity: e.target.value }))} error={action.error?.fields.quantity} />
        <Field label="Unit" value={form.unit} onChange={(e) => setForm((f) => ({ ...f, unit: e.target.value }))} />
        <SelectField label="Vendor" value={form.vendorId} onChange={(v) => setForm((f) => ({ ...f, vendorId: v }))} options={[{ value: '', label: 'None yet' }, ...vendors.filter((v) => v.active).map((v) => ({ value: v.id, label: v.name }))]} />
      </div>
      <div className="flex gap-2">
        <button type="submit" className="btn-primary" disabled={action.busy || !form.description.trim()}>
          {action.busy && <Spinner />}
          Add material
        </button>
        <button type="button" className="btn-ghost" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
