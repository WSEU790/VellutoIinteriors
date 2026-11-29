import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { UserSummary } from '@velluto/shared';
import { jsonResponse, mockApi, renderApp, sessionFor, signedInRoutes } from '../test/fixtures';

const signedOut = { 'GET /api/auth/session': () => jsonResponse({ error: 'Please sign in.' }, 401) };

const fill = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('signing in', () => {
  it('sends signed-out visitors to the sign-in page', async () => {
    mockApi(signedOut);
    renderApp('/payments');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
  });

  it('signs in and returns to the page that was requested', async () => {
    let sent: unknown;
    mockApi({
      ...signedOut,
      'GET /api/health': () => jsonResponse({}),
      'POST /api/auth/login': (body) => {
        sent = body;
        return jsonResponse(sessionFor('sales'));
      },
    });
    renderApp('/payments');
    await screen.findByRole('heading', { name: 'Sign in' });
    fill('Email', 'olivia@velluto.test');
    fill(/^Password$/, 'walnut island by the window');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Payments & Deposits' })).toBeInTheDocument();
    expect(sent).toEqual({ email: 'olivia@velluto.test', password: 'walnut island by the window' });
  });

  it('shows the server’s message and clears the password when sign-in fails', async () => {
    mockApi({ ...signedOut, 'POST /api/auth/login': () => jsonResponse({ error: 'Email or password is incorrect.' }, 401) });
    renderApp('/login');
    await screen.findByRole('heading', { name: 'Sign in' });
    fill('Email', 'olivia@velluto.test');
    fill(/^Password$/, 'wrong password here');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
    expect(screen.getByLabelText(/^Password$/)).toHaveValue('');
  });

  it('signs out from the user menu', async () => {
    const api = mockApi(signedInRoutes());
    renderApp('/');
    fireEvent.click(await screen.findByRole('button', { name: /Account menu for Olivia Owner/ }));
    const menu = screen.getByRole('menu', { name: 'Account' });
    expect(within(menu).getByRole('menuitem', { name: 'My account' })).toHaveFocus();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(api.mock.calls.some(([url, init]) => String(url) === '/api/auth/logout' && init?.method === 'POST')).toBe(true);
  });
});

describe('setting a password from a link', () => {
  it('reads the token from the fragment, removes it from the address bar, and signs the person in', async () => {
    window.history.replaceState(null, '', '/admin/setup#token=' + 'a'.repeat(43));
    let completed: unknown;
    mockApi({
      ...signedOut,
      'GET /api/health': () => jsonResponse({}),
      'POST /api/auth/setup/inspect': () => jsonResponse({ purpose: 'invite', email: 'sam@velluto.test', fullName: 'Sam Sales', expiresAt: '2026-12-02T12:00:00Z' }),
      'POST /api/auth/setup/complete': (body) => {
        completed = body;
        return jsonResponse(sessionFor('sales', { fullName: 'Sam Sales', email: 'sam@velluto.test' }));
      },
    });
    renderApp('/setup');
    expect(await screen.findByRole('heading', { name: 'Welcome, Sam' })).toBeInTheDocument();
    expect(window.location.hash).toBe('');

    const submit = screen.getByRole('button', { name: 'Set password and sign in' });
    fill('New password', 'Password1234');
    expect(screen.getByText(/too common/)).toBeInTheDocument();
    expect(submit).toBeDisabled();

    fill('New password', 'shaker doors with brass pulls');
    fill('Confirm new password', 'shaker doors with brass pull');
    expect(screen.getByText("The passwords don't match.")).toBeInTheDocument();
    fill('Confirm new password', 'shaker doors with brass pulls');
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    expect(await screen.findByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening), Sam$/ })).toBeInTheDocument();
    expect(completed).toEqual({ token: 'a'.repeat(43), password: 'shaker doors with brass pulls' });
  });

  it('explains an invalid or expired link', async () => {
    window.history.replaceState(null, '', '/admin/setup#token=' + 'b'.repeat(43));
    mockApi({ ...signedOut, 'POST /api/auth/setup/inspect': () => jsonResponse({ error: 'This link is invalid or has expired.' }, 404) });
    renderApp('/setup');
    expect(await screen.findByRole('heading', { name: "This link can't be used" })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('invalid or has expired');
  });
});

describe('session expiry', () => {
  it('returns to sign-in with an explanation when the API reports the session ended', async () => {
    mockApi({ ...signedInRoutes(), 'GET /api/users': () => jsonResponse({ error: 'Please sign in.' }, 401) });
    renderApp('/settings/users');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByText('Your session ended. Please sign in again.')).toBeInTheDocument();
  });
});

const user = (over: Partial<UserSummary>): UserSummary => ({
  id: crypto.randomUUID(),
  email: 'x@velluto.test',
  fullName: 'X',
  role: 'sales',
  status: 'active',
  locked: false,
  lastLoginAt: null,
  createdAt: '2026-11-29T00:00:00Z',
  ...over,
});

describe('Settings & Users', () => {
  it('lists users and invites a new one, showing the one-time link', async () => {
    const me = sessionFor('owner');
    let created: unknown;
    mockApi({
      ...signedInRoutes(me),
      'GET /api/users': () =>
        jsonResponse({
          items: [
            user({ id: me.user.id, fullName: 'Olivia Owner', email: me.user.email, role: 'owner', lastLoginAt: '2026-11-29T10:00:00Z' }),
            user({ fullName: 'Lou Locky', locked: true }),
            user({ fullName: 'Ivy Invited', status: 'invited' }),
          ],
        }),
      'POST /api/users': (body) => {
        created = body;
        return jsonResponse({ user: user({ fullName: 'Pat PM', role: 'project_manager', status: 'invited' }), setupLink: { purpose: 'invite', token: 'c'.repeat(43), expiresAt: '2026-12-02T12:00:00Z' } }, 201);
      },
    });
    renderApp('/settings');
    expect(await screen.findByText('Lou Locky')).toBeInTheDocument();
    expect(screen.getByText('Locked')).toBeInTheDocument();
    expect(screen.getByText('Invited')).toBeInTheDocument();
    expect(screen.getByText('(you)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Invite user' }));
    const dialog = screen.getByRole('dialog', { name: 'Invite a team member' });
    fireEvent.change(within(dialog).getByLabelText('Full name'), { target: { value: 'Pat PM' } });
    fireEvent.change(within(dialog).getByLabelText('Email'), { target: { value: 'pat@velluto.test' } });
    fireEvent.change(within(dialog).getByLabelText('Role'), { target: { value: 'project_manager' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create invitation' }));

    const ready = await screen.findByRole('dialog', { name: 'Invitation ready' });
    expect(created).toEqual({ fullName: 'Pat PM', email: 'pat@velluto.test', role: 'project_manager' });
    // BASE_URL is /admin/ in real builds (checked end to end); Vitest runs with /.
    expect(within(ready).getByLabelText('One-time link')).toHaveValue(`${window.location.origin}${import.meta.env.BASE_URL}setup#token=${'c'.repeat(43)}`);
  });

  it('does not offer the owner role or owner accounts to administrators', async () => {
    mockApi({
      ...signedInRoutes(sessionFor('admin', { fullName: 'Ada Admin' })),
      'GET /api/users': () => jsonResponse({ items: [user({ fullName: 'Olivia Owner', role: 'owner' }), user({ fullName: 'Sam Sales' })] }),
    });
    renderApp('/settings/users');
    await screen.findByText('Sam Sales');
    expect(screen.queryByRole('button', { name: 'Manage Olivia Owner' })).not.toBeInTheDocument();
    expect(screen.getByText('Owners only')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Invite user' }));
    const roles = within(screen.getByRole('dialog')).getByLabelText('Role');
    expect(within(roles).queryByRole('option', { name: 'Owner' })).not.toBeInTheDocument();
  });

  it('shows staff without permission only their own account tab', async () => {
    mockApi(signedInRoutes(sessionFor('field', { fullName: 'Dana Field' })));
    renderApp('/settings/users');
    expect(await screen.findByText(/You don't have access to this page/)).toBeInTheDocument();
    const tabs = screen.getByRole('navigation', { name: 'Settings' });
    expect(within(tabs).getAllByRole('link').map((l) => l.textContent)).toEqual(['My account']);
  });

  it('changes the password from My account', async () => {
    let sent: unknown;
    mockApi({
      ...signedInRoutes(),
      'POST /api/auth/password': (body) => {
        sent = body;
        return jsonResponse({ otherSessionsEnded: 2 });
      },
    });
    renderApp('/account');
    await screen.findByRole('heading', { level: 1, name: 'My account' });
    fill('Current password', 'walnut island by the window');
    fill('New password', 'quartz counters and oak floors');
    fill('Confirm new password', 'quartz counters and oak floors');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Password changed. 2 other sessions were signed out.'));
    expect(sent).toEqual({ currentPassword: 'walnut island by the window', newPassword: 'quartz counters and oak floors' });
  });
});
