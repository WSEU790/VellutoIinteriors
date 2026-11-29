import type pg from 'pg';
import type { CampaignInfo, LeadSourceInfo, MarketingReport, MarketingReportRow } from '@velluto/shared';
import { withTransaction } from '../db/transaction.js';
import { recordAudit } from '../identity/audit.js';
import type { AuthContext, RequestMeta } from '../identity/service.js';
import { HttpError } from '../middleware/errors.js';

const isUniqueViolation = (err: unknown) => typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';
const invalid = (fieldErrors: Record<string, string>) => new HttpError(422, 'Please review the highlighted fields.', fieldErrors);

export const slugify = (text: string, sep: '_' | '-') =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, sep)
    .replace(new RegExp(`^\\${sep}+|\\${sep}+$`, 'g'), '')
    .slice(0, sep === '_' ? 40 : 60);

interface SourceRow {
  id: string;
  key: string;
  name: string;
  active: boolean;
  sort_order: number;
  lead_count: number;
}
const toSource = (r: SourceRow): LeadSourceInfo => ({ id: r.id, key: r.key, name: r.name, active: r.active, sortOrder: r.sort_order, leadCount: r.lead_count });

interface CampaignRow {
  id: string;
  source_id: string;
  source_key: string;
  source_name: string;
  name: string;
  code: string;
  starts_on: string | null;
  ends_on: string | null;
  spend_cents: string;
  notes: string | null;
  active: boolean;
  lead_count: number;
}
const toCampaign = (r: CampaignRow): CampaignInfo => ({
  id: r.id,
  source: { id: r.source_id, key: r.source_key, name: r.source_name },
  name: r.name,
  code: r.code,
  startsOn: r.starts_on,
  endsOn: r.ends_on,
  spendCents: Number(r.spend_cents),
  notes: r.notes,
  active: r.active,
  leadCount: r.lead_count,
});

const SELECT_SOURCES = `
  SELECT s.id, s.key, s.name, s.active, s.sort_order,
         (SELECT count(*)::int FROM leads l WHERE l.source_id = s.id) AS lead_count
    FROM lead_sources s`;

const SELECT_CAMPAIGNS = `
  SELECT c.id, c.source_id, s.key AS source_key, s.name AS source_name, c.name, c.code,
         to_char(c.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(c.ends_on, 'YYYY-MM-DD') AS ends_on,
         c.spend_cents, c.notes, c.active,
         (SELECT count(*)::int FROM leads l WHERE l.campaign_id = c.id) AS lead_count
    FROM campaigns c JOIN lead_sources s ON s.id = c.source_id`;

function row(stats: { leads: number; won: number; lost: number; won_value: string }): MarketingReportRow {
  const decided = stats.won + stats.lost;
  return { leads: stats.leads, won: stats.won, lost: stats.lost, winRate: decided ? stats.won / decided : null, wonValueCents: Number(stats.won_value) };
}

/** Lead sources, campaigns and the marketing report. See docs/LEADS.md. */
export class MarketingService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly options: { timeZone: string },
  ) {}

  async listSources(): Promise<LeadSourceInfo[]> {
    const { rows } = await this.pool.query<SourceRow>(`${SELECT_SOURCES} ORDER BY s.sort_order, lower(s.name)`);
    return rows.map(toSource);
  }

  async createSource(auth: AuthContext, input: { name: string; key?: string }, meta: RequestMeta): Promise<LeadSourceInfo> {
    const key = input.key ?? slugify(input.name, '_');
    if (!key) throw invalid({ key: 'Give the source a key made of letters and numbers.' });
    try {
      return await withTransaction(this.pool, async (db) => {
        const { rows } = await db.query<{ id: string }>(
          `INSERT INTO lead_sources (key, name, sort_order) VALUES ($1, $2, (SELECT coalesce(max(sort_order), 0) + 10 FROM lead_sources WHERE sort_order < 200)) RETURNING id`,
          [key, input.name],
        );
        await recordAudit(db, { action: 'marketing.source_created', actor: { id: auth.user.id, email: auth.user.email }, ...meta, details: { key, name: input.name } });
        return toSource((await db.query<SourceRow>(`${SELECT_SOURCES} WHERE s.id = $1`, [rows[0]!.id])).rows[0]!);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'A source with this key already exists.', { key: 'A source with this key already exists.' });
      throw err;
    }
  }

  async updateSource(auth: AuthContext, id: string, patch: { name?: string; active?: boolean; sortOrder?: number }, meta: RequestMeta): Promise<LeadSourceInfo> {
    return withTransaction(this.pool, async (db) => {
      const current = (await db.query<SourceRow>(`${SELECT_SOURCES} WHERE s.id = $1 FOR UPDATE OF s`, [id])).rows[0];
      if (!current) throw new HttpError(404, 'Source not found.');
      if (current.key === 'website' && patch.active === false) throw invalid({ active: 'The website form uses this source, so it stays active.' });
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      if (patch.name !== undefined && patch.name !== current.name) changes.name = { from: current.name, to: patch.name };
      if (patch.active !== undefined && patch.active !== current.active) changes.active = { from: current.active, to: patch.active };
      if (patch.sortOrder !== undefined && patch.sortOrder !== current.sort_order) changes.sortOrder = { from: current.sort_order, to: patch.sortOrder };
      if (!Object.keys(changes).length) return toSource(current);
      await db.query(
        `UPDATE lead_sources SET name = coalesce($2, name), active = coalesce($3, active), sort_order = coalesce($4, sort_order), updated_at = now() WHERE id = $1`,
        [id, patch.name ?? null, patch.active ?? null, patch.sortOrder ?? null],
      );
      await recordAudit(db, { action: 'marketing.source_updated', actor: { id: auth.user.id, email: auth.user.email }, ...meta, details: { key: current.key, changes } });
      return toSource((await db.query<SourceRow>(`${SELECT_SOURCES} WHERE s.id = $1`, [id])).rows[0]!);
    });
  }

  async listCampaigns(): Promise<CampaignInfo[]> {
    const { rows } = await this.pool.query<CampaignRow>(`${SELECT_CAMPAIGNS} ORDER BY c.active DESC, c.created_at DESC`);
    return rows.map(toCampaign);
  }

  private async campaign(db: pg.PoolClient | pg.Pool, id: string, lock = false): Promise<CampaignRow | undefined> {
    return (await db.query<CampaignRow>(`${SELECT_CAMPAIGNS} WHERE c.id = $1${lock ? ' FOR UPDATE OF c' : ''}`, [id])).rows[0];
  }

  async createCampaign(
    auth: AuthContext,
    input: { sourceId: string; name: string; code?: string; startsOn?: string | null; endsOn?: string | null; spendCents?: number; notes?: string | null },
    meta: RequestMeta,
  ): Promise<CampaignInfo> {
    const code = input.code ?? slugify(input.name, '-');
    if (!code) throw invalid({ code: 'Give the campaign a code made of letters and numbers.' });
    if (input.startsOn && input.endsOn && input.endsOn < input.startsOn) throw invalid({ endsOn: 'The end date is before the start date.' });
    try {
      return await withTransaction(this.pool, async (db) => {
        if (!(await db.query('SELECT 1 FROM lead_sources WHERE id = $1', [input.sourceId])).rowCount) throw invalid({ sourceId: 'Choose a source.' });
        const { rows } = await db.query<{ id: string }>(
          `INSERT INTO campaigns (source_id, name, code, starts_on, ends_on, spend_cents, notes, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [input.sourceId, input.name, code, input.startsOn ?? null, input.endsOn ?? null, input.spendCents ?? 0, input.notes ?? null, auth.user.id],
        );
        await recordAudit(db, {
          action: 'marketing.campaign_created',
          actor: { id: auth.user.id, email: auth.user.email },
          ...meta,
          details: { name: input.name, code, spendCents: input.spendCents ?? 0 },
        });
        return toCampaign((await this.campaign(db, rows[0]!.id))!);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'Another campaign already uses this code.', { code: 'Another campaign already uses this code.' });
      throw err;
    }
  }

  async updateCampaign(
    auth: AuthContext,
    id: string,
    patch: Partial<{ sourceId: string; name: string; code: string; startsOn: string | null; endsOn: string | null; spendCents: number; notes: string | null; active: boolean }>,
    meta: RequestMeta,
  ): Promise<CampaignInfo> {
    try {
      return await withTransaction(this.pool, async (db) => {
        const current = await this.campaign(db, id, true);
        if (!current) throw new HttpError(404, 'Campaign not found.');
        const now: Record<string, unknown> = {
          sourceId: current.source_id,
          name: current.name,
          code: current.code,
          startsOn: current.starts_on,
          endsOn: current.ends_on,
          spendCents: Number(current.spend_cents),
          notes: current.notes,
          active: current.active,
        };
        const changes: Record<string, { from: unknown; to: unknown }> = {};
        for (const [k, v] of Object.entries(patch)) if (v !== undefined && v !== now[k]) changes[k] = { from: now[k], to: v };
        if (!Object.keys(changes).length) return toCampaign(current);
        const next = { ...now, ...Object.fromEntries(Object.entries(changes).map(([k, c]) => [k, c.to])) };
        if (next.startsOn && next.endsOn && (next.endsOn as string) < (next.startsOn as string)) throw invalid({ endsOn: 'The end date is before the start date.' });
        if (changes.sourceId) {
          if (!(await db.query('SELECT 1 FROM lead_sources WHERE id = $1', [next.sourceId])).rowCount) throw invalid({ sourceId: 'Choose a source.' });
          // Leads attributed to this campaign follow it to its new source.
          await db.query('UPDATE leads SET source_id = $2, updated_at = now() WHERE campaign_id = $1', [id, next.sourceId]);
        }
        await db.query(
          `UPDATE campaigns SET source_id = $2, name = $3, code = $4, starts_on = $5, ends_on = $6, spend_cents = $7, notes = $8, active = $9, updated_at = now()
            WHERE id = $1`,
          [id, next.sourceId, next.name, next.code, next.startsOn, next.endsOn, next.spendCents, next.notes, next.active],
        );
        await recordAudit(db, {
          action: 'marketing.campaign_updated',
          actor: { id: auth.user.id, email: auth.user.email },
          ...meta,
          details: { campaign: current.name, changes },
        });
        return toCampaign((await this.campaign(db, id))!);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'Another campaign already uses this code.', { code: 'Another campaign already uses this code.' });
      throw err;
    }
  }

  /**
   * Sources: leads created in [from, to] (business time zone). Campaigns: each
   * campaign's whole life, so spend and results line up. Archived leads are
   * excluded everywhere.
   */
  async report(range: { from?: string; to?: string }): Promise<MarketingReport> {
    const tz = this.options.timeZone;
    const { rows: dates } = await this.pool.query<{ from: string; to: string }>(
      `SELECT to_char(coalesce($1::date, coalesce($2::date, (now() AT TIME ZONE $3)::date) - 89), 'YYYY-MM-DD') AS "from",
              to_char(coalesce($2::date, (now() AT TIME ZONE $3)::date), 'YYYY-MM-DD') AS "to"`,
      [range.from ?? null, range.to ?? null, tz],
    );
    const { from, to } = dates[0]!;
    if (from > to) throw invalid({ from: 'The start date is after the end date.' });

    const { rows: sources } = await this.pool.query<{ id: string; key: string; name: string; leads: number; won: number; lost: number; won_value: string }>(
      `SELECT s.id, s.key, s.name,
              count(l.id)::int AS leads,
              count(l.id) FILTER (WHERE l.status = 'won')::int AS won,
              count(l.id) FILTER (WHERE l.status = 'lost')::int AS lost,
              coalesce(sum(l.estimated_value_cents) FILTER (WHERE l.status = 'won'), 0) AS won_value
         FROM lead_sources s
         LEFT JOIN leads l ON l.source_id = s.id AND l.status <> 'archived'
                          AND l.created_at >= ($1::date)::timestamp AT TIME ZONE $3
                          AND l.created_at < ($2::date + 1)::timestamp AT TIME ZONE $3
        GROUP BY s.id
       HAVING count(l.id) > 0 OR bool_and(s.active)
        ORDER BY count(l.id) DESC, min(s.sort_order)`,
      [from, to, tz],
    );

    const { rows: campaigns } = await this.pool.query<{
      id: string;
      name: string;
      code: string;
      active: boolean;
      spend_cents: string;
      source_id: string;
      source_key: string;
      source_name: string;
      leads: number;
      won: number;
      lost: number;
      won_value: string;
    }>(
      `SELECT c.id, c.name, c.code, c.active, c.spend_cents, s.id AS source_id, s.key AS source_key, s.name AS source_name,
              count(l.id)::int AS leads,
              count(l.id) FILTER (WHERE l.status = 'won')::int AS won,
              count(l.id) FILTER (WHERE l.status = 'lost')::int AS lost,
              coalesce(sum(l.estimated_value_cents) FILTER (WHERE l.status = 'won'), 0) AS won_value
         FROM campaigns c
         JOIN lead_sources s ON s.id = c.source_id
         LEFT JOIN leads l ON l.campaign_id = c.id AND l.status <> 'archived'
        GROUP BY c.id, s.id
        ORDER BY c.active DESC, c.created_at DESC`,
    );

    return {
      from,
      to,
      sources: sources.map((r) => ({ source: { id: r.id, key: r.key, name: r.name }, ...row(r) })),
      campaigns: campaigns.map((r) => {
        const spend = Number(r.spend_cents);
        const stats = row(r);
        return {
          campaign: { id: r.id, name: r.name, code: r.code, active: r.active },
          source: { id: r.source_id, key: r.source_key, name: r.source_name },
          spendCents: spend,
          ...stats,
          costPerLeadCents: stats.leads && spend ? Math.round(spend / stats.leads) : null,
          returnOnSpend: spend ? stats.wonValueCents / spend : null,
        };
      }),
    };
  }
}
