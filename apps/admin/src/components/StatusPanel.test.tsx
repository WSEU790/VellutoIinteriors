import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StatusPanel } from './StatusPanel';
import { healthBody, jsonResponse } from '../test/fixtures';

describe('StatusPanel', () => {
  it('shows operational status, database latency, version and uptime', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(healthBody()));
    vi.stubGlobal('fetch', fetchMock);
    render(<StatusPanel />);

    expect(screen.getByRole('status')).toHaveTextContent('Checking…');
    expect(await screen.findByText('All systems operational')).toBeInTheDocument();
    expect(screen.getByText('Connected · 3 ms')).toBeInTheDocument();
    expect(screen.getByText('0.1.0 · test')).toBeInTheDocument();
    expect(screen.getByText('2 h 14 min')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/health', expect.objectContaining({ cache: 'no-store' }));
  });

  it('reports a degraded system when the database is down (HTTP 503)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(healthBody({ status: 'degraded', checks: { database: { status: 'down', latencyMs: null } } }), 503)),
    );
    render(<StatusPanel />);

    expect(await screen.findByText('Degraded')).toBeInTheDocument();
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
    expect(screen.getByText('Online')).toBeInTheDocument();
  });

  it('reports the API as unreachable when the request fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    render(<StatusPanel />);

    expect(await screen.findByText('API unreachable')).toBeInTheDocument();
    expect(screen.getByText('Unreachable')).toBeInTheDocument();
  });

  it('treats a non-health response (for example an HTML error page) as unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Bad gateway</html>', { status: 502 })));
    render(<StatusPanel />);
    expect(await screen.findByText('API unreachable')).toBeInTheDocument();
    expect(screen.getByText(/unexpected response \(502\)/)).toBeInTheDocument();
  });
});
