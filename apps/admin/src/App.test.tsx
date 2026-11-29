import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { modules } from './modules';
import { mockApi, renderApp, signedInRoutes } from './test/fixtures';

describe('dashboard shell (signed in)', () => {
  it('shows navigation for all 13 modules', async () => {
    mockApi(signedInRoutes());
    renderApp('/');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getAllByRole('link')).toHaveLength(13);
    for (const m of modules) expect(within(nav).getByRole('link', { name: m.label })).toBeInTheDocument();
  });

  it('greets the user and shows the system status panel', async () => {
    mockApi(signedInRoutes());
    renderApp('/');
    expect(await screen.findByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening), Olivia$/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByText('All systems operational')).toBeInTheDocument();
    expect(document.title).toBe('Dashboard · Velluto Growth Engine');
  });

  it('renders a planned-module page for each planned module route', async () => {
    mockApi(signedInRoutes());
    renderApp('/payments');
    expect(await screen.findByRole('heading', { level: 1, name: 'Payments & Deposits' })).toBeInTheDocument();
    expect(screen.getByText('Planned · Milestone 8')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Payments & Deposits' })).toHaveAttribute('aria-current', 'page');
  });

  it('shows a not-found page for unknown routes', async () => {
    mockApi(signedInRoutes());
    renderApp('/does-not-exist');
    expect(await screen.findByRole('heading', { level: 1, name: "This page doesn't exist" })).toBeInTheDocument();
  });

  it('opens the mobile navigation drawer and closes it with Escape, restoring focus', async () => {
    mockApi(signedInRoutes());
    renderApp('/');
    const menuButton = await screen.findByRole('button', { name: 'Open navigation' });
    fireEvent.click(menuButton);
    const drawer = screen.getByRole('dialog', { name: 'Navigation' });
    expect(within(drawer).getByRole('button', { name: 'Close navigation' })).toHaveFocus();
    expect(menuButton).toHaveAttribute('aria-expanded', 'true');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(menuButton).toHaveFocus();
  });

  it('closes the drawer after navigating', async () => {
    mockApi(signedInRoutes());
    renderApp('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Open navigation' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('link', { name: 'Sales Pipeline' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Sales Pipeline' })).toBeInTheDocument();
  });
});
