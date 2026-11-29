import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Plus, Settings2 } from 'lucide-react';
import { ROLE_INFO, ROLES, type CreateUserResponse, type Role, type SessionUser, type SetupLink, type UserSummary, type UsersResponse } from '@velluto/shared';
import { useAuth, useSession } from '../../auth/AuthProvider';
import { ApiError, apiGet, apiPatch, apiPost } from '../../lib/api';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { Alert, CopyField, Dialog, Field, SelectField, Spinner, formatDateTime } from '../../components/ui';

/** The address a person opens to set their password. The token stays in the fragment. */
export function setupUrl(link: SetupLink): string {
  return `${window.location.origin}${import.meta.env.BASE_URL}setup#token=${link.token}`;
}

function StatusBadge({ user }: { user: UserSummary }) {
  if (user.status === 'disabled') return <span className="badge-danger">Disabled</span>;
  if (user.status === 'invited') return <span className="badge-gold">Invited</span>;
  if (user.locked) return <span className="badge-danger">Locked</span>;
  return <span className="badge-teal">Active</span>;
}

function SetupLinkResult({ user, link }: { user: Pick<UserSummary, 'fullName'>; link: SetupLink }) {
  return (
    <div className="space-y-3">
      <Alert tone="success">
        {link.purpose === 'invite' ? 'Invitation' : 'Password reset link'} ready for {user.fullName}. Send it privately, for example by text message.
      </Alert>
      <CopyField label="One-time link" value={setupUrl(link)} />
      <p className="text-xs text-ivory-dim">
        It works once and expires {formatDateTime(link.expiresAt)}. Creating another link cancels this one. Nobody else, including you, ever sees their password.
      </p>
    </div>
  );
}

const roleOptions = (actor: SessionUser) =>
  ROLES.filter((r) => r !== 'owner' || actor.role === 'owner').map((r) => ({ value: r, label: ROLE_INFO[r].label }));

function InviteDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { user: actor } = useSession();
  const [form, setForm] = useState({ fullName: '', email: '', role: 'sales' as Role });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CreateUserResponse | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setErrors({});
    try {
      setCreated(await apiPost<CreateUserResponse>('/api/users', form));
      onCreated();
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fieldErrors);
        setError(err.message);
      } else setError('Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    return (
      <Dialog title="Invitation ready" onClose={onClose} footer={<button type="button" className="btn-primary" onClick={onClose}>Done</button>}>
        <SetupLinkResult user={created.user} link={created.setupLink} />
      </Dialog>
    );
  }
  return (
    <Dialog
      title="Invite a team member"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="invite-form" className="btn-primary" disabled={busy}>
            {busy && <Spinner />}
            Create invitation
          </button>
        </>
      }
    >
      <form id="invite-form" className="space-y-4" onSubmit={(e) => void submit(e)} noValidate>
        {error && <Alert tone="error">{error}</Alert>}
        <Field label="Full name" value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} error={errors.fullName} autoComplete="off" />
        <Field label="Email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} error={errors.email} autoComplete="off" />
        <SelectField label="Role" value={form.role} onChange={(v) => setForm({ ...form, role: v as Role })} options={roleOptions(actor)} hint={ROLE_INFO[form.role].description} />
        <p className="text-xs text-ivory-dim">You'll get a one-time link to send them. They choose their own password.</p>
      </form>
    </Dialog>
  );
}

function ManageUserDialog({ target, onClose, onChanged }: { target: UserSummary; onClose: () => void; onChanged: () => void }) {
  const { user: actor } = useSession();
  const isSelf = target.id === actor.id;
  const [form, setForm] = useState({ fullName: target.fullName, email: target.email, role: target.role });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [link, setLink] = useState<SetupLink | null>(null);
  const [current, setCurrent] = useState(target);

  const run = async (key: string, action: () => Promise<string>) => {
    setBusy(key);
    setMessage(null);
    setErrors({});
    try {
      setMessage({ tone: 'success', text: await action() });
      onChanged();
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fieldErrors);
        setMessage({ tone: 'error', text: err.message });
      } else setMessage({ tone: 'error', text: 'Something went wrong. Please try again.' });
    } finally {
      setBusy(null);
    }
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    const patch: Record<string, string> = {};
    if (form.fullName !== current.fullName) patch.fullName = form.fullName;
    if (form.email !== current.email) patch.email = form.email;
    if (form.role !== current.role) patch.role = form.role;
    if (!Object.keys(patch).length) return setMessage({ tone: 'success', text: 'Nothing to save.' });
    void run('save', async () => {
      const updated = await apiPatch<UserSummary>(`/api/users/${target.id}`, patch);
      setCurrent(updated);
      return patch.role ? 'Saved. Their role changed, so they were signed out and will sign in again.' : 'Saved.';
    });
  };

  const setStatus = (status: 'active' | 'disabled') =>
    run(status, async () => {
      const updated = await apiPatch<UserSummary>(`/api/users/${target.id}`, { status });
      setCurrent(updated);
      return status === 'disabled' ? `${updated.fullName} can no longer sign in, and was signed out everywhere.` : `${updated.fullName} can sign in again.`;
    });

  const newLink = () =>
    run('link', async () => {
      const created = await apiPost<SetupLink>(`/api/users/${target.id}/setup-link`);
      setLink(created);
      return created.purpose === 'invite' ? 'New invitation created.' : 'Password reset link created.';
    });

  const signOutEverywhere = () =>
    run('sessions', async () => {
      const { sessionsEnded } = await apiPost<{ sessionsEnded: number }>(`/api/users/${target.id}/revoke-sessions`);
      return sessionsEnded ? `Signed out of ${sessionsEnded} session${sessionsEnded === 1 ? '' : 's'}.` : 'They were not signed in anywhere.';
    });

  return (
    <Dialog title={current.fullName} onClose={onClose} footer={<button type="button" className="btn-secondary" onClick={onClose}>Close</button>}>
      <div className="flex flex-wrap items-center gap-2 text-sm text-ivory-muted">
        <StatusBadge user={current} />
        <span>Last sign-in: {formatDateTime(current.lastLoginAt)}</span>
      </div>
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
      {link ? (
        <SetupLinkResult user={current} link={link} />
      ) : (
        <>
          <form className="space-y-4" onSubmit={save} noValidate>
            <Field label="Full name" value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} error={errors.fullName} />
            <Field label="Email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} error={errors.email} />
            <SelectField
              label="Role"
              value={form.role}
              onChange={(v) => setForm({ ...form, role: v as Role })}
              options={roleOptions(actor)}
              disabled={isSelf}
              hint={isSelf ? "You can't change your own role." : ROLE_INFO[form.role].description}
            />
            <button type="submit" className="btn-primary" disabled={busy !== null}>
              {busy === 'save' && <Spinner />}
              Save changes
            </button>
          </form>
          <div className="space-y-3 border-t border-white/[0.07] pt-4">
            <h3 className="section-title">Access</h3>
            <div className="flex flex-wrap gap-2">
              {current.status !== 'disabled' && (
                <button type="button" className="btn-secondary" onClick={() => void newLink()} disabled={busy !== null}>
                  {busy === 'link' && <Spinner />}
                  {current.status === 'invited' ? 'New invitation link' : 'Password reset link'}
                </button>
              )}
              {current.status === 'active' && (
                <button type="button" className="btn-secondary" onClick={() => void signOutEverywhere()} disabled={busy !== null}>
                  {busy === 'sessions' && <Spinner />}
                  Sign out everywhere
                </button>
              )}
              {!isSelf &&
                (current.status === 'disabled' ? (
                  <button type="button" className="btn-secondary" onClick={() => void setStatus('active')} disabled={busy !== null}>
                    {busy === 'active' && <Spinner />}
                    Enable account
                  </button>
                ) : (
                  <button type="button" className="btn-danger" onClick={() => void setStatus('disabled')} disabled={busy !== null}>
                    {busy === 'disabled' && <Spinner />}
                    Disable account
                  </button>
                ))}
            </div>
            <p className="text-xs text-ivory-dim">Disabling keeps the account and its history but blocks sign-in immediately. Accounts are never deleted.</p>
          </div>
        </>
      )}
    </Dialog>
  );
}

export default function UsersPage() {
  useDocumentTitle('Users');
  const { can } = useAuth();
  const { user: actor } = useSession();
  const [users, setUsers] = useState<UserSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [managing, setManaging] = useState<UserSummary | null>(null);
  const canManage = can('users:manage');

  const load = useCallback(async () => {
    try {
      setUsers((await apiGet<UsersResponse>('/api/users')).items);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load users.');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const manageable = (u: UserSummary) => canManage && (actor.role === 'owner' || u.role !== 'owner');

  return (
    <section aria-labelledby="users-heading">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="users-heading" className="text-lg text-ivory">
            Team members
          </h2>
          <p className="text-sm text-ivory-dim">{users ? `${users.length} account${users.length === 1 ? '' : 's'}` : 'Loading…'}</p>
        </div>
        {canManage && (
          <button type="button" className="btn-primary" onClick={() => setInviting(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Invite user
          </button>
        )}
      </div>

      {error && <Alert tone="error">{error}</Alert>}
      {!users && !error && (
        <p className="flex items-center gap-2 text-ivory-muted" role="status">
          <Spinner /> Loading users…
        </p>
      )}

      {users && (
        <div className="card overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="hidden border-b border-white/[0.07] text-xs uppercase tracking-wider text-ivory-dim md:table-header-group">
              <tr>
                <th scope="col" className="px-5 py-3 font-medium">Name</th>
                <th scope="col" className="px-5 py-3 font-medium">Role</th>
                <th scope="col" className="px-5 py-3 font-medium">Status</th>
                <th scope="col" className="px-5 py-3 font-medium">Last sign-in</th>
                <th scope="col" className="px-5 py-3 font-medium"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {users.map((u) => (
                <tr key={u.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4 md:table-row md:p-0">
                  <td className="w-full md:w-auto md:px-5 md:py-3.5">
                    <div className="text-ivory">
                      {u.fullName}
                      {u.id === actor.id && <span className="ml-2 text-xs text-ivory-dim">(you)</span>}
                    </div>
                    <div className="break-all text-xs text-ivory-dim">{u.email}</div>
                  </td>
                  <td className="text-ivory-muted md:px-5 md:py-3.5">{ROLE_INFO[u.role].label}</td>
                  <td className="md:px-5 md:py-3.5">
                    <StatusBadge user={u} />
                  </td>
                  <td className="text-xs text-ivory-dim md:px-5 md:py-3.5 md:text-sm">
                    <span className="md:hidden">Last sign-in: </span>
                    {formatDateTime(u.lastLoginAt)}
                  </td>
                  <td className="ml-auto md:px-5 md:py-3.5 md:text-right">
                    {manageable(u) ? (
                      <button type="button" className="btn-secondary px-3 py-1.5" onClick={() => setManaging(u)} aria-label={`Manage ${u.fullName}`}>
                        <Settings2 className="h-4 w-4" aria-hidden="true" />
                        Manage
                      </button>
                    ) : (
                      canManage && <span className="text-xs text-ivory-dim">Owners only</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {inviting && <InviteDialog onClose={() => setInviting(false)} onCreated={() => void load()} />}
      {managing && <ManageUserDialog key={managing.id} target={managing} onClose={() => setManaging(null)} onChanged={() => void load()} />}
    </section>
  );
}
