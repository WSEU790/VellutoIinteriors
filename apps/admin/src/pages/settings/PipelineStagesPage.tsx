import { useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, Pencil, Plus } from 'lucide-react';
import type { PipelineStage, PipelineStagesResponse } from '@velluto/shared';
import { ApiError, apiPatch, apiPost, apiPut } from '../../lib/api';
import { formatMoney } from '../../lib/format';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { errorText } from '../../components/record';
import { Alert, Dialog, Field, Spinner } from '../../components/ui';

/** Settings → Pipeline stages: owners and administrators shape the sales process. */
export default function PipelineStagesPage() {
  useDocumentTitle('Pipeline stages');
  const { data, setData, error, reload } = useApiData<PipelineStagesResponse>('/api/pipeline/stages');
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<PipelineStage | 'new' | null>(null);

  const active = data?.items.filter((s) => s.active) ?? [];
  const inactive = data?.items.filter((s) => !s.active) ?? [];

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      await reload();
      setMessage({ tone: 'success', text: done });
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const moveStage = (index: number, delta: -1 | 1) => {
    const ids = active.map((s) => s.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + delta, 0, moved!);
    void run(async () => setData(await apiPut<PipelineStagesResponse>('/api/pipeline/stages/order', { stageIds: ids })), 'Order saved.');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-ivory-muted">
          Stages are the steps every job moves through, in order. The probability is the usual chance of winning from that stage; it weights the forecast. Won and lost are outcomes, not stages.
        </p>
        <button type="button" className="btn-primary" onClick={() => setEditing('new')}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          Add stage
        </button>
      </div>
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
      {error && <Alert tone="error">{error}</Alert>}
      {!data && !error && (
        <p className="flex items-center gap-2 text-ivory-muted" role="status">
          <Spinner /> Loading stages…
        </p>
      )}
      {data && (
        <ol className="card divide-y divide-white/[0.06]" aria-label="Active stages">
          {active.map((s, i) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
              <span className="w-6 text-sm tabular text-ivory-dim">{i + 1}.</span>
              <div className="min-w-0 flex-1">
                <p className="text-ivory">{s.name}</p>
                <p className="text-xs text-ivory-dim">
                  {s.probability}% · {s.openCount} open · {formatMoney(s.openValueCents)}
                </p>
              </div>
              <div className="flex gap-1">
                <button type="button" className="icon-btn" disabled={busy || i === 0} onClick={() => moveStage(i, -1)} aria-label={`Move ${s.name} earlier`}>
                  <ArrowUp className="h-4 w-4" aria-hidden="true" />
                </button>
                <button type="button" className="icon-btn" disabled={busy || i === active.length - 1} onClick={() => moveStage(i, 1)} aria-label={`Move ${s.name} later`}>
                  <ArrowDown className="h-4 w-4" aria-hidden="true" />
                </button>
                <button type="button" className="btn-ghost px-2.5 py-1 text-sm" onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`}>
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  Edit
                </button>
                <button
                  type="button"
                  className="btn-ghost px-2.5 py-1 text-sm"
                  disabled={busy}
                  onClick={() => void run(() => apiPatch(`/api/pipeline/stages/${s.id}`, { active: false }), `"${s.name}" deactivated.`)}
                  aria-label={`Deactivate ${s.name}`}
                >
                  Deactivate
                </button>
              </div>
            </li>
          ))}
        </ol>
      )}
      {inactive.length > 0 && (
        <section aria-labelledby="inactive-stages">
          <h2 id="inactive-stages" className="section-title mb-2">
            Inactive stages
          </h2>
          <p className="mb-2 text-xs text-ivory-dim">Kept so closed opportunities still show the stage they reached.</p>
          <ul className="card divide-y divide-white/[0.06]">
            {inactive.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                <span className="text-ivory-muted">
                  {s.name} <span className="text-ivory-dim">({s.probability}%)</span>
                </span>
                <button type="button" className="btn-secondary px-2.5 py-1 text-xs" disabled={busy} onClick={() => void run(() => apiPatch(`/api/pipeline/stages/${s.id}`, { active: true }), `"${s.name}" reactivated at the end.`)}>
                  Reactivate
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {editing && (
        <StageDialog
          stage={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(text) => {
            setEditing(null);
            setMessage({ tone: 'success', text });
            void reload();
          }}
        />
      )}
    </div>
  );
}

function StageDialog({ stage, onClose, onSaved }: { stage: PipelineStage | null; onClose: () => void; onSaved: (message: string) => void }) {
  const [name, setName] = useState(stage?.name ?? '');
  const [probability, setProbability] = useState(String(stage?.probability ?? 50));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const p = Number(probability);
    if (!/^\d{1,3}$/.test(probability.trim()) || p > 100) return setErrors({ probability: 'Use a whole number from 0 to 100.' });
    setBusy(true);
    setErrors({});
    try {
      if (stage) await apiPatch(`/api/pipeline/stages/${stage.id}`, { name, probability: p });
      else await apiPost('/api/pipeline/stages', { name, probability: p });
      onSaved(stage ? 'Stage saved.' : `"${name.trim()}" added at the end.`);
    } catch (err) {
      setErrors(err instanceof ApiError ? { form: err.message, ...err.fieldErrors } : { form: 'Something went wrong.' });
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={stage ? 'Edit stage' : 'Add stage'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="stage-form" className="btn-primary" disabled={busy}>
            {busy && <Spinner />}
            {stage ? 'Save' : 'Add stage'}
          </button>
        </>
      }
    >
      <form id="stage-form" className="space-y-4" onSubmit={(e) => void submit(e)} noValidate>
        {errors.form && <Alert tone="error">{errors.form}</Alert>}
        <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} error={errors.name} maxLength={60} />
        <Field label="Win probability (%)" inputMode="numeric" value={probability} onChange={(e) => setProbability(e.target.value)} error={errors.probability} hint="The usual chance of winning a job at this stage." />
      </form>
    </Dialog>
  );
}
