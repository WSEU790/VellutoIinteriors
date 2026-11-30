import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { estimateNumber, hasPermission, projectNumber, type AssignablePerson, type ProjectDetailResponse, type ProjectRef } from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { apiPost } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';
import { useAction } from '../../components/projects';
import { Alert, Dialog, Field, SelectField, Spinner } from '../../components/ui';

/**
 * Starts a project from an accepted estimate. A second project from the same
 * estimate needs an owner or administrator and a reason; further work on an
 * existing project is a change order instead.
 */
export function CreateProjectDialog({
  estimate,
  existing,
  onClose,
}: {
  estimate: { id: string; number: number; opportunityTitle: string };
  existing: ProjectRef[];
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { can } = useAuth();
  const people = useApiData<{ items: AssignablePerson[] }>('/api/projects/people').data?.items ?? [];
  const managers = people.filter((p) => hasPermission(p.role, 'projects:write'));
  const [form, setForm] = useState({ title: existing.length ? '' : estimate.opportunityTitle, projectManagerUserId: '', startOn: '', targetCompletionOn: '', reason: '' });
  const action = useAction();
  const duplicate = existing.length > 0;
  const submit = () =>
    action.run(async () => {
      const created = await apiPost<ProjectDetailResponse>('/api/projects', {
        estimateId: estimate.id,
        title: form.title || null,
        projectManagerUserId: form.projectManagerUserId || null,
        startOn: form.startOn || null,
        targetCompletionOn: form.targetCompletionOn || null,
        ...(duplicate ? { authorizeDuplicate: { reason: form.reason } } : {}),
      });
      navigate(`/projects/${created.project.id}`);
    });
  return (
    <Dialog
      title={duplicate ? 'Authorize another project' : 'Create project'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" disabled={action.busy || (duplicate && (!can('projects:manage') || !form.reason.trim()))} onClick={() => void submit()}>
            {action.busy && <Spinner />}
            {duplicate ? 'Create additional project' : 'Create project'}
          </button>
        </>
      }
    >
      {action.error && <Alert tone="error">{action.error.message}</Alert>}
      {duplicate ? (
        <Alert tone="info">
          {estimateNumber(estimate.number)} already became {existing.map((p) => projectNumber(p.number)).join(', ')}. Changes to that work belong in a change order on the project. Create another project only when this estimate's work is genuinely delivered separately.
        </Alert>
      ) : (
        <p className="text-sm text-ivory-muted">
          The project copies the accepted scope, chosen upgrades, payment schedule and material lines of {estimateNumber(estimate.number)}. The estimate itself is not changed.
        </p>
      )}
      <Field label="Project title" placeholder={estimate.opportunityTitle} value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} />
      <SelectField label="Project manager" value={form.projectManagerUserId} onChange={(v) => setForm((f) => ({ ...f, projectManagerUserId: v }))} options={[{ value: '', label: 'Choose later' }, ...managers.map((m) => ({ value: m.id, label: m.fullName }))]} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Start" type="date" value={form.startOn} onChange={(e) => setForm((f) => ({ ...f, startOn: e.target.value }))} />
        <Field label="Target completion" type="date" value={form.targetCompletionOn} onChange={(e) => setForm((f) => ({ ...f, targetCompletionOn: e.target.value }))} error={action.error?.fields.targetCompletionOn} />
      </div>
      {duplicate &&
        (can('projects:manage') ? (
          <div>
            <label htmlFor="duplicate-reason" className="label">
              Why is another project needed?
            </label>
            <textarea id="duplicate-reason" className="input min-h-[4rem]" value={form.reason} onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))} maxLength={500} />
            <p className="mt-1.5 text-xs text-ivory-dim">Recorded with your name in the project and the audit log.</p>
          </div>
        ) : (
          <p className="text-sm text-ivory-muted">Only an owner or administrator can authorize this.</p>
        ))}
    </Dialog>
  );
}
