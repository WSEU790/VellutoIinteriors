import { describe, expect, it } from 'vitest';
import { MODULE_GROUPS, moduleForPath, modules } from './modules';

describe('module registry', () => {
  it('lists all 13 business modules, numbered 1 to 13', () => {
    expect(modules.map((m) => m.number)).toEqual(Array.from({ length: 13 }, (_, i) => i + 1));
  });

  it('has unique ids and paths, and only the dashboard at the root', () => {
    expect(new Set(modules.map((m) => m.id)).size).toBe(modules.length);
    expect(new Set(modules.map((m) => m.path)).size).toBe(modules.length);
    expect(modules.filter((m) => m.path === '').map((m) => m.id)).toEqual(['dashboard']);
  });

  it('puts every module in a known group with at least one capability', () => {
    for (const m of modules) {
      expect(MODULE_GROUPS).toContain(m.group);
      expect(m.capabilities.length).toBeGreaterThan(0);
      expect(m.milestone).toBeGreaterThanOrEqual(2);
    }
  });

  it('resolves the current module from a pathname', () => {
    expect(moduleForPath('/')?.id).toBe('dashboard');
    expect(moduleForPath('/payments')?.id).toBe('payments');
    expect(moduleForPath('/leads/123')?.id).toBe('leads');
    expect(moduleForPath('/nope')).toBeUndefined();
  });
});
