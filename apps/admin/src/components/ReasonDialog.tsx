import { useId, useState } from 'react';
import { errorText } from './record';
import { Alert, Dialog, Spinner } from './ui';

/** Asks for a reason before a recorded step (void, decline, cancel, reopen). */
export function ReasonDialog({
  title,
  label,
  action,
  note,
  danger = false,
  onClose,
  onSubmit,
}: {
  title: string;
  label: string;
  action: string;
  note?: string;
  danger?: boolean;
  onClose: () => void;
  onSubmit: (reason: string) => Promise<unknown>;
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={danger ? 'btn-danger' : 'btn-primary'}
            disabled={busy || !reason.trim()}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onSubmit(reason);
              } catch (err) {
                setError(errorText(err));
                setBusy(false);
              }
            }}
          >
            {busy && <Spinner />}
            {action}
          </button>
        </>
      }
    >
      {error && <Alert tone="error">{error}</Alert>}
      <div>
        <label htmlFor={id} className="label">
          {label}
        </label>
        <textarea id={id} className="input min-h-[4rem]" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />
      </div>
      {note && <p className="text-xs text-ivory-dim">{note}</p>}
    </Dialog>
  );
}
