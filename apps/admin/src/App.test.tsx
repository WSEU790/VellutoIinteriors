import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { modules } from './modules';
import { healthBody, jsonResponse } from './test/fixtures';

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(healthBody())));
});

describe('dashboard shell', () => {
  it('shows navigation for all 13 modules', () => {
    renderAt('/');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const links = within(nav).getAllByRole('link');
    expect(links).toHaveLength(13);
    for (const m of modules) expect(within(nav).getByRole('link', { name: m.label })).toBeInTheDocument();
  });

  it('renders the dashboard home with the system status panel', async () => {
    renderAt('/');
    expect(screen.getByRole('heading', { level: 1, name: 'Growth Engine' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByText('All systems operational')).toBeInTheDocument();
    expect(document.title).toBe('Dashboard · Velluto Growth Engine');
  });

  it('renders a planned-module page for each module route', () => {
    renderAt('/payments');
    expect(screen.getByRole('heading', { level: 1, name: 'Payments & Deposits' })).toBeInTheDocument();
    expect(screen.getByText('Planned · Milestone 8')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Payments & Deposits' })).toHaveAttribute('aria-current', 'page');
  });

  it('shows a not-found page for unknown routes', () => {
    renderAt('/does-not-exist');
    expect(screen.getByRole('heading', { level: 1, name: "This page doesn't exist" })).toBeInTheDocument();
  });

  it('opens the mobile navigation drawer and closes it with Escape, restoring focus', () => {
    renderAt('/');
    const menuButton = screen.getByRole('button', { name: 'Open navigation' });
    fireEvent.click(menuButton);
    const drawer = screen.getByRole('dialog', { name: 'Navigation' });
    expect(within(drawer).getByRole('button', { name: 'Close navigation' })).toHaveFocus();
    expect(menuButton).toHaveAttribute('aria-expanded', 'true');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(menuButton).toHaveFocus();
  });

  it('closes the drawer after navigating', () => {
    renderAt('/');
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('link', { name: 'Sales Pipeline' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Sales Pipeline' })).toBeInTheDocument();
  });
});
