import type pg from 'pg';
import {
  calculateEstimate,
  estimateNumber,
  hasPermission,
  issueProblems,
  scheduleProblems,
  selectionProblem,
  type CatalogItem,
  type EstimateContent,
  type EstimateDetailResponse,
  type EstimateListResponse,
  type EstimateSettings,
  type EstimateVersionDetail,
  type ProposalSnapshot,
} from '@velluto/shared';
import { queryAll, withTransaction, type Queryable } from '../db/transaction.js';
import { renderProposalPdf } from './pdf.js';
import { projectRefsWhere } from '../projects/store.js';
import { recordAudit } from '../identity/audit.js';
import type { AuthContext, RequestMeta } from '../identity/service.js';
import { findCustomer, findProperty } from '../customers/store.js';
import { HttpError } from '../middleware/errors.js';
import type { PipelineService } from '../pipeline/service.js';
import { findOpportunity, insertOpportunityActivity } from '../pipeline/store.js';
import type { AcceptInput, CatalogCreateInput, CatalogUpdateInput, DraftInput, EstimateListQuery, SettingsUpdateInput } from './schemas.js';
import {
  acceptedOnOpportunity,
  findAcceptance,
  findCatalogItem,
  findDraft,
  findEstimate,
  findVersion,
  getSettings,
  insertAcceptance,
  insertCatalogItem,
  insertEstimate,
  insertEvent,
  insertVersion,
  latestVersion,
  listCatalog,
  listEstimates,
  listEvents,
  listVersionSummaries,
  loadContent,
  propertyOf,
  saveSettings,
  todaySql,
  toListItem,
  touchEstimate,
  updateCatalogItem,
  writeContent,
  type CatalogField,
  type EstimateRow,
  type VersionRow,
} from './store.js';

type Db = pg.PoolClient;
const REVIEW = 'Please review the highlighted fields.';
const invalid = (fieldErrors: Record<string, string>) => new HttpError(422, REVIEW, fieldErrors);
const actorOf = (auth: AuthContext) => ({ id: auth.user.id, email: auth.user.email });
const pgCode = (err: unknown) => (typeof err === 'object' && err !== null ? (err as { code?: unknown; constraint?: unknown }) : {});

/** The saved content, in the shape the editor sends (keys dropped). */
function toDraftInput(c: EstimateContent): DraftInput {
  return {
    title: c.title,
    introduction: c.introduction,
    terms: c.terms,
    propertyId: c.propertyId,
    validUntil: c.validUntil,
    taxRateBp: c.taxRateBp,
    discount: { kind: c.discount.kind, value: c.discount.value, label: c.discount.label },
    sections: c.sections.map((s) => ({
      kind: s.kind,
      title: s.title,
      description: s.description,
      lines: s.lines.map(({ key: _key, ...l }) => l),
    })),
    payments: c.payments,
  };
}

/** The editor's draft as content the calculation understands (keys by position). */
function draftContent(d: DraftInput): EstimateContent {
  return {
    title: d.title,
    introduction: d.introduction ?? null,
    terms: d.terms ?? null,
    propertyId: d.propertyId ?? null,
    validUntil: d.validUntil ?? null,
    taxRateBp: d.taxRateBp,
    discount: { kind: d.discount.kind, value: d.discount.kind === 'none' ? 0 : d.discount.value, label: d.discount.label ?? null },
    sections: d.sections.map((s, si) => ({
      key: `s${si}`,
      kind: s.kind,
      title: s.title,
      description: s.description ?? null,
      lines: s.lines.map((l, li) => ({
        key: `s${si}l${li}`,
        kind: l.kind,
        catalogItemId: l.catalogItemId ?? null,
        name: l.name,
        description: l.description ?? null,
        quantity: l.quantity,
        unit: l.unit,
        unitPriceCents: l.unitPriceCents,
        taxable: l.taxable,
        selected: s.kind === 'included' || l.selected,
      })),
    })),
    payments: d.payments,
  };
}

/** Estimates and proposals. See docs/ESTIMATES.md. */
export class EstimateService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly options: { timeZone: string },
    private readonly pipeline: PipelineService,
  ) {}

  private async today(db: pg.Pool | Db): Promise<string> {
    const { rows } = await db.query<{ d: string }>(`SELECT to_char(${todaySql('$1')}, 'YYYY-MM-DD') AS d`, [this.options.timeZone]);
    return rows[0]!.d;
  }

  private async addDays(db: Db, days: number): Promise<string> {
    const { rows } = await db.query<{ d: string }>(`SELECT to_char(${todaySql('$1')} + $2::int, 'YYYY-MM-DD') AS d`, [this.options.timeZone, days]);
    return rows[0]!.d;
  }

  // ---------------------------------------------------------------------------
  // Settings and catalogue
  // ---------------------------------------------------------------------------

  settings(): Promise<EstimateSettings> {
    return getSettings(this.pool);
  }

  async updateSettings(auth: AuthContext, input: SettingsUpdateInput, meta: RequestMeta): Promise<EstimateSettings> {
    const problem = scheduleProblems(input.defaultPaymentSchedule)[0];
    if (problem) throw invalid({ defaultPaymentSchedule: problem });
    return withTransaction(this.pool, async (db) => {
      const before = await getSettings(db);
      await saveSettings(db, input, auth.user.id);
      const after = await getSettings(db);
      const changed = (Object.keys(after) as (keyof EstimateSettings)[]).filter((k) => k !== 'updatedAt' && JSON.stringify(before[k]) !== JSON.stringify(after[k]));
      if (changed.length) await recordAudit(db, { action: 'estimates.settings_updated', actor: actorOf(auth), ...meta, details: { changed } });
      return after;
    });
  }

  catalog(q: { q?: string; kind?: CatalogItem['kind']; includeInactive?: string }): Promise<CatalogItem[]> {
    return listCatalog(this.pool, { q: q.q, kind: q.kind, includeInactive: q.includeInactive === 'true' });
  }

  async createCatalogItem(auth: AuthContext, input: CatalogCreateInput, meta: RequestMeta): Promise<CatalogItem> {
    try {
      return await withTransaction(this.pool, async (db) => {
        const id = await insertCatalogItem(db, input, auth.user.id);
        await recordAudit(db, { action: 'catalog.item_created', actor: actorOf(auth), ...meta, details: { itemId: id, name: input.name, unitPriceCents: input.unitPriceCents } });
        return (await findCatalogItem(db, id))!;
      });
    } catch (err) {
      if (pgCode(err).constraint === 'catalog_items_code') throw invalid({ code: 'Another catalogue item already uses this code.' });
      throw err;
    }
  }

  async updateCatalogItem(auth: AuthContext, id: string, patch: CatalogUpdateInput, meta: RequestMeta): Promise<CatalogItem> {
    try {
      return await withTransaction(this.pool, async (db) => {
        const item = await findCatalogItem(db, id, { forUpdate: true });
        if (!item) throw new HttpError(404, 'Catalogue item not found.');
        const fields: Partial<Record<CatalogField, unknown>> = {};
        const changes: Record<string, { from: unknown; to: unknown }> = {};
        for (const [k, v] of Object.entries(patch) as [CatalogField, unknown][]) {
          const current = item[k as keyof CatalogItem];
          if (v === undefined || v === current) continue;
          fields[k] = v;
          changes[k] = { from: current, to: v };
        }
        if (!Object.keys(fields).length) return item;
        await updateCatalogItem(db, id, fields);
        await recordAudit(db, { action: 'catalog.item_updated', actor: actorOf(auth), ...meta, details: { itemId: id, name: item.name, changes } });
        return (await findCatalogItem(db, id))!;
      });
    } catch (err) {
      if (pgCode(err).constraint === 'catalog_items_code') throw invalid({ code: 'Another catalogue item already uses this code.' });
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------

  list(q: EstimateListQuery): Promise<EstimateListResponse> {
    return listEstimates(this.pool, q, this.options.timeZone);
  }

  async get(id: string): Promise<EstimateDetailResponse> {
    const row = await findEstimate(this.pool, id, this.options.timeZone);
    if (!row) throw new HttpError(404, 'Estimate not found.');
    const [versions, events, projects] = await Promise.all([
      listVersionSummaries(this.pool, id, this.options.timeZone),
      listEvents(this.pool, id),
      projectRefsWhere(this.pool, 'estimate_id', id),
    ]);
    return {
      estimate: {
        ...toListItem(row),
        opportunity: { id: row.opportunity_id, title: row.opportunity_title, status: row.opportunity_status, stageName: row.stage_name },
        voidedAt: row.voided_at?.toISOString() ?? null,
        voidReason: row.void_reason,
        createdBy: row.created_by ? { id: row.created_by, fullName: row.created_by_name ?? '' } : null,
      },
      versions,
      events,
      projects,
    };
  }

  async version(id: string, version: number, db: pg.Pool | Db = this.pool): Promise<EstimateVersionDetail> {
    const row = await findEstimate(db, id, this.options.timeZone);
    const v = row ? await findVersion(db, id, version, this.options.timeZone) : null;
    if (!row || !v) throw new HttpError(404, 'Estimate version not found.');
    return this.detailOf(db, row, v);
  }

  private async detailOf(db: pg.Pool | Db, row: EstimateRow, v: VersionRow): Promise<EstimateVersionDetail> {
    const [content, acceptance] = await queryAll(db, [() => loadContent(db, v), () => findAcceptance(db, v.id)]);
    const property = propertyOf(v);
    return {
      id: v.id,
      estimateId: row.id,
      estimateNumber: row.number,
      version: v.version,
      status: v.status,
      expired: v.expired,
      content,
      totals: calculateEstimate(content),
      property: property && { id: property.id, address: property.address },
      snapshot: v.snapshot,
      issuedAt: v.issued_at?.toISOString() ?? null,
      issuedBy: v.issued_by ? { id: v.issued_by, fullName: v.issued_by_name ?? '' } : null,
      supersededAt: v.superseded_at?.toISOString() ?? null,
      declinedAt: v.declined_at?.toISOString() ?? null,
      declineReason: v.decline_reason,
      acceptance,
      createdAt: v.created_at.toISOString(),
      updatedAt: v.updated_at.toISOString(),
    };
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /** A new estimate for an opportunity: draft version 1 with the default terms, tax, validity and schedule. */
  async create(auth: AuthContext, input: { opportunityId: string; title?: string | null }, meta: RequestMeta): Promise<EstimateDetailResponse> {
    const id = await withTransaction(this.pool, async (db) => {
      const opp = await findOpportunity(db, input.opportunityId, { forUpdate: true });
      if (!opp) throw invalid({ opportunityId: 'Choose an opportunity.' });
      if (opp.status === 'lost') throw new HttpError(409, 'This opportunity was lost. Reopen it before preparing an estimate.');
      const settings = await getSettings(db);
      const title = input.title ?? opp.title;
      const estimateId = await insertEstimate(db, { opportunityId: opp.id, customerId: opp.customer_id, title, createdBy: auth.user.id });
      const versionId = await insertVersion(db, { estimateId, version: 1, title, createdBy: auth.user.id });
      const draft: DraftInput = {
        title,
        introduction: null,
        terms: settings.defaultTerms,
        propertyId: opp.property_id,
        validUntil: await this.addDays(db, settings.defaultValidDays),
        taxRateBp: settings.defaultTaxRateBp,
        discount: { kind: 'none', value: 0, label: null },
        sections: [{ kind: 'included', title: 'Scope of work', description: null, lines: [] }],
        payments: settings.defaultPaymentSchedule,
      };
      await writeContent(db, versionId, draft, calculateEstimate(draftContent(draft)));
      await insertEvent(db, { estimateId, version: 1, kind: 'created', actorId: auth.user.id, meta, details: { opportunityId: opp.id } });
      return estimateId;
    });
    return this.get(id);
  }

  /** Saves the whole draft. Issued versions can't be saved: the database refuses it too. */
  async saveDraft(auth: AuthContext, id: string, input: DraftInput, meta: RequestMeta): Promise<EstimateVersionDetail> {
    const version = await withTransaction(this.pool, async (db) => {
      const row = await this.lockEditable(db, id);
      const draft = await findDraft(db, id, this.options.timeZone);
      if (!draft) throw new HttpError(409, `Version ${row.latest_version} has been issued. Revise the estimate to make changes.`);
      if (input.propertyId) {
        const property = await findProperty(db, input.propertyId);
        if (!property || property.customer_id !== row.customer_id) throw invalid({ propertyId: "Choose one of this customer's properties." });
      }
      const before = Number(draft.total_cents ?? 0);
      const totals = calculateEstimate(draftContent(input));
      try {
        await writeContent(db, draft.id, input, totals);
      } catch (err) {
        if (pgCode(err).code === '23503') throw invalid({ sections: 'A catalogue item on this estimate no longer exists. Remove it and add it again.' });
        throw err;
      }
      // The estimate is known by its current proposal title.
      await touchEstimate(db, id, input.title);
      await insertEvent(db, {
        estimateId: id,
        version: draft.version,
        kind: 'draft_saved',
        actorId: auth.user.id,
        meta,
        details: { totalBefore: before, totalAfter: totals.totalCents, sections: input.sections.length, lines: input.sections.reduce((n, s) => n + s.lines.length, 0) },
      });
      return draft.version;
    });
    return this.version(id, version);
  }

  /**
   * Issues the draft: checks it is complete, freezes it with a snapshot of
   * the client, property and business details, supersedes the previously
   * issued version, and moves the opportunity on.
   */
  async issue(auth: AuthContext, id: string, input: { moveToStageId?: string | null }, meta: RequestMeta): Promise<EstimateVersionDetail> {
    this.requirePipelineWrite(auth);
    const version = await withTransaction(this.pool, async (db) => {
      const row = await this.lockEditable(db, id);
      const draft = await findDraft(db, id, this.options.timeZone);
      if (!draft) throw new HttpError(409, 'There is no draft to issue. Revise the estimate to prepare a new version.');
      const content = await loadContent(db, draft);
      const problems = issueProblems(content, await this.today(db));
      if (problems.length) throw new HttpError(422, problems[0]!, { problems: problems.join('\n') });
      const opp = (await findOpportunity(db, row.opportunity_id, { forUpdate: true }))!;
      if (opp.status === 'lost') throw new HttpError(409, 'This opportunity was lost. Reopen it before issuing the estimate.');

      const totals = calculateEstimate(content);
      const snapshot = await this.snapshotFor(db, auth, row, draft);
      const { rows: superseded } = await db.query<{ version: number }>(
        `UPDATE estimate_versions SET status = 'superseded', superseded_at = now(), updated_at = now()
          WHERE estimate_id = $1 AND status = 'issued' RETURNING version`,
        [id],
      );
      await db.query(
        `UPDATE estimate_versions SET status = 'issued', issued_at = now(), issued_by = $2, snapshot = $3,
                subtotal_cents = $4, discount_cents = $5, tax_cents = $6, total_cents = $7, updated_at = now()
          WHERE id = $1`,
        [draft.id, auth.user.id, JSON.stringify(snapshot), totals.subtotalCents, totals.discountCents, totals.taxCents, totals.totalCents],
      );

      // An open opportunity takes the proposal's value, and moves on if asked.
      // Once an estimate has been accepted, the value is the accepted work.
      if (opp.status === 'open') {
        const hasAccepted = (await acceptedOnOpportunity(db, opp.id, id)).length > 0;
        await this.pipeline.updateIn(db, auth, opp.id, {
          ...(hasAccepted ? {} : { valueCents: totals.totalCents }),
          ...(input.moveToStageId && input.moveToStageId !== opp.stage_id ? { stageId: input.moveToStageId } : {}),
        });
      }
      const details = { estimateId: id, number: row.number, version: draft.version, totalCents: totals.totalCents };
      await insertOpportunityActivity(db, { opportunityId: opp.id, kind: 'estimate_issued', authorId: auth.user.id, details });
      await insertEvent(db, {
        estimateId: id,
        version: draft.version,
        kind: 'issued',
        actorId: auth.user.id,
        meta,
        details: { totalCents: totals.totalCents, validUntil: content.validUntil, superseded: superseded.map((s) => s.version) },
      });
      await recordAudit(db, { action: 'estimate.issued', actor: actorOf(auth), ...meta, details: { ...details, estimate: estimateNumber(row.number) } });
      await touchEstimate(db, id);
      return draft.version;
    });
    return this.version(id, version);
  }

  /** A new draft copied from the latest version (never from an accepted estimate). */
  async revise(auth: AuthContext, id: string, meta: RequestMeta): Promise<EstimateVersionDetail> {
    const version = await withTransaction(this.pool, async (db) => {
      await this.lockEditable(db, id);
      const latest = (await latestVersion(db, id, this.options.timeZone))!;
      if (latest.status === 'draft') throw new HttpError(409, `Version ${latest.version} is already a draft.`);
      const settings = await getSettings(db);
      const content = toDraftInput(await loadContent(db, latest));
      // A revision gets a fresh validity period; everything else carries over.
      content.validUntil = await this.addDays(db, settings.defaultValidDays);
      const next = latest.version + 1;
      const versionId = await insertVersion(db, { estimateId: id, version: next, title: content.title, createdBy: auth.user.id });
      await writeContent(db, versionId, content, calculateEstimate(draftContent(content)));
      await insertEvent(db, { estimateId: id, version: next, kind: 'revised', actorId: auth.user.id, meta, details: { fromVersion: latest.version } });
      await touchEstimate(db, id);
      return next;
    });
    return this.version(id, version);
  }

  /** Discards a revision draft. The first draft can't be discarded: void the estimate instead. */
  async discardDraft(auth: AuthContext, id: string, meta: RequestMeta): Promise<EstimateDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      await this.lockEditable(db, id);
      const draft = await findDraft(db, id, this.options.timeZone);
      if (!draft) throw new HttpError(409, 'There is no draft to discard.');
      if (draft.version === 1) throw new HttpError(409, 'The first version has never been issued. Void the estimate instead of discarding it.');
      await db.query('DELETE FROM estimate_versions WHERE id = $1', [draft.id]);
      await insertEvent(db, { estimateId: id, version: draft.version, kind: 'draft_discarded', actorId: auth.user.id, meta, details: { totalCents: Number(draft.total_cents ?? 0) } });
      await touchEstimate(db, id);
    });
    return this.get(id);
  }

  /**
   * Records the customer's acceptance of the issued version, with their
   * choices; freezes the resulting totals and payment amounts; wins the
   * opportunity (its lead follows).
   */
  async accept(auth: AuthContext, id: string, input: AcceptInput, meta: RequestMeta): Promise<EstimateVersionDetail> {
    this.requirePipelineWrite(auth);
    await withTransaction(this.pool, async (db) => {
      const row = await this.lockEditable(db, id);
      const v = await findVersion(db, id, input.version, this.options.timeZone);
      if (!v) throw new HttpError(404, 'Estimate version not found.');
      await this.checkCanRespond(db, id, v, 'accept');
      if (v.expired && !input.acceptExpired) {
        throw new HttpError(409, `This proposal expired on ${v.valid_until}. Confirm that the customer accepted it anyway, or revise it with a new date.`);
      }
      const acceptedAt = input.acceptedAt ? new Date(input.acceptedAt) : new Date();
      if (acceptedAt.getTime() > Date.now() + 5 * 60_000) throw invalid({ acceptedAt: "Acceptance can't be in the future." });
      if (v.issued_at && acceptedAt.getTime() < v.issued_at.getTime() - 60_000) throw invalid({ acceptedAt: 'Acceptance must come after the proposal was issued.' });

      const content = await loadContent(db, v);
      const included = content.sections.filter((s) => s.kind === 'included').flatMap((s) => s.lines.map((l) => l.key));
      const selection = new Set([...included, ...input.selectedLineIds]);
      const problem = selectionProblem(content, selection);
      if (problem) throw invalid({ selectedLineIds: problem });
      const totals = calculateEstimate(content, selection);
      if (totals.scheduleError) throw invalid({ selectedLineIds: `With these choices, ${totals.scheduleError.charAt(0).toLowerCase()}${totals.scheduleError.slice(1)} Revise the payment schedule.` });

      const opp = (await findOpportunity(db, row.opportunity_id, { forUpdate: true }))!;
      if (opp.status === 'lost') throw new HttpError(409, 'This opportunity was lost. Reopen it before recording the acceptance.');

      // Each accepted estimate is a separate contract. A second one on the same
      // opportunity must be confirmed as additional work; the opportunity's
      // value is then the sum of its accepted estimates.
      const others = await acceptedOnOpportunity(db, opp.id, id);
      if (others.length && !input.additionalWork) {
        const names = others.map((o) => estimateNumber(o.number)).join(', ');
        const message = `${names} ${others.length === 1 ? 'has' : 'have'} already been accepted on this opportunity. If this estimate is additional work, confirm it to add it to the opportunity's value. A change to accepted work belongs in a change order on its project.`;
        throw new HttpError(409, message, { additionalWork: message });
      }
      const opportunityValue = others.reduce((sum, o) => sum + o.totalCents, 0) + totals.totalCents;

      await insertAcceptance(db, {
        versionId: v.id,
        acceptedAt: acceptedAt.toISOString(),
        signerName: input.signerName,
        signerEmail: input.signerEmail ?? null,
        method: input.method,
        selectedLineIds: [...selection].sort(),
        totals,
        acceptedAfterExpiry: v.expired,
        note: input.note ?? null,
        recordedBy: auth.user.id,
      });
      await db.query(`UPDATE estimate_versions SET status = 'accepted', updated_at = now() WHERE id = $1`, [v.id]);

      const label = `${estimateNumber(row.number)}, version ${v.version}`;
      await this.pipeline.updateIn(
        db,
        auth,
        opp.id,
        opp.status === 'open' ? { status: 'won', valueCents: opportunityValue, outcomeNote: `Accepted estimate ${label}.` } : { valueCents: opportunityValue },
      );
      const details = {
        estimateId: id,
        number: row.number,
        version: v.version,
        totalCents: totals.totalCents,
        signerName: input.signerName,
        ...(others.length ? { additionalWork: true, opportunityValueCents: opportunityValue } : {}),
      };
      await insertOpportunityActivity(db, { opportunityId: opp.id, kind: 'estimate_accepted', authorId: auth.user.id, details });
      await insertEvent(db, {
        estimateId: id,
        version: v.version,
        kind: 'accepted',
        actorId: auth.user.id,
        meta,
        details: {
          totalCents: totals.totalCents,
          signerName: input.signerName,
          method: input.method,
          acceptedAt: acceptedAt.toISOString(),
          chosen: input.selectedLineIds.length,
          acceptedAfterExpiry: v.expired,
          ...(others.length ? { additionalWork: true } : {}),
        },
      });
      await recordAudit(db, { action: 'estimate.accepted', actor: actorOf(auth), ...meta, details: { ...details, estimate: estimateNumber(row.number) } });
      await touchEstimate(db, id);
    });
    return this.version(id, input.version);
  }

  async decline(auth: AuthContext, id: string, input: { version: number; reason: string }, meta: RequestMeta): Promise<EstimateVersionDetail> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lockEditable(db, id);
      const v = await findVersion(db, id, input.version, this.options.timeZone);
      if (!v) throw new HttpError(404, 'Estimate version not found.');
      await this.checkCanRespond(db, id, v, 'decline');
      await db.query(`UPDATE estimate_versions SET status = 'declined', declined_at = now(), declined_by = $2, decline_reason = $3, updated_at = now() WHERE id = $1`, [
        v.id,
        auth.user.id,
        input.reason,
      ]);
      const details = { estimateId: id, number: row.number, version: v.version, reason: input.reason };
      await insertOpportunityActivity(db, { opportunityId: row.opportunity_id, kind: 'estimate_declined', authorId: auth.user.id, details });
      await insertEvent(db, { estimateId: id, version: v.version, kind: 'declined', actorId: auth.user.id, meta, details: { reason: input.reason } });
      await recordAudit(db, { action: 'estimate.declined', actor: actorOf(auth), ...meta, details: { ...details, estimate: estimateNumber(row.number) } });
      await touchEstimate(db, id);
    });
    return this.version(id, input.version);
  }

  /** Voids an estimate that was never accepted. It stays on record, read-only. */
  async void(auth: AuthContext, id: string, input: { reason: string }, meta: RequestMeta): Promise<EstimateDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lockEditable(db, id);
      if (row.status === 'accepted') throw new HttpError(409, 'An accepted estimate cannot be voided.');
      await db.query('UPDATE estimates SET voided_at = now(), void_reason = $2, voided_by = $3, updated_at = now() WHERE id = $1', [id, input.reason, auth.user.id]);
      await insertEvent(db, { estimateId: id, version: null, kind: 'voided', actorId: auth.user.id, meta, details: { reason: input.reason } });
      await recordAudit(db, { action: 'estimate.voided', actor: actorOf(auth), ...meta, details: { estimateId: id, estimate: estimateNumber(row.number), reason: input.reason } });
    });
    return this.get(id);
  }

  /**
   * The proposal PDF for a version. Issued versions print their frozen
   * snapshot; a draft previews with today's details and a DRAFT watermark.
   * Each one is recorded in the trail.
   */
  async pdf(auth: AuthContext, id: string, version: number, meta: RequestMeta): Promise<{ buffer: Buffer; filename: string }> {
    const row = await findEstimate(this.pool, id, this.options.timeZone);
    const v = row ? await findVersion(this.pool, id, version, this.options.timeZone) : null;
    if (!row || !v) throw new HttpError(404, 'Estimate version not found.');
    const detail = await this.detailOf(this.pool, row, v);
    const buffer = await renderProposalPdf({
      estimateNumber: row.number,
      version: v.version,
      status: v.status,
      expired: v.expired,
      content: detail.content,
      totals: detail.totals,
      snapshot: v.snapshot ?? (await this.snapshotFor(this.pool, auth, row, v)),
      date: v.issued_at?.toISOString() ?? new Date().toISOString(),
      acceptance: detail.acceptance,
      timeZone: this.options.timeZone,
    });
    await insertEvent(this.pool, { estimateId: id, version, kind: 'pdf_generated', actorId: auth.user.id, meta, details: { status: v.status, bytes: buffer.length } });
    const suffix = v.status === 'draft' ? '-DRAFT' : v.status === 'accepted' ? '-ACCEPTED' : '';
    return { buffer, filename: `Velluto-Proposal-${estimateNumber(row.number)}-v${v.version}${suffix}.pdf` };
  }

  // ---------------------------------------------------------------------------

  /** Locks the estimate; refuses void and accepted estimates (they are read-only). */
  private async lockEditable(db: Db, id: string): Promise<EstimateRow> {
    const row = await findEstimate(db, id, this.options.timeZone, { forUpdate: true });
    if (!row) throw new HttpError(404, 'Estimate not found.');
    if (row.voided_at) throw new HttpError(409, 'This estimate is void and can no longer change.');
    if (row.status === 'accepted') throw new HttpError(409, 'This estimate has been accepted and is locked. Further work becomes a change order.');
    return row;
  }

  /** Only the current issued version can be accepted or declined. */
  private async checkCanRespond(db: Db, id: string, v: VersionRow, action: 'accept' | 'decline') {
    if (v.status === 'issued') return;
    if (v.status === 'draft') throw new HttpError(409, `Issue version ${v.version} before recording that the customer ${action === 'accept' ? 'accepted' : 'declined'} it.`);
    if (v.status === 'superseded') {
      const latest = await db.query<{ version: number }>(`SELECT version FROM estimate_versions WHERE estimate_id = $1 AND status <> 'draft' ORDER BY version DESC LIMIT 1`, [id]);
      throw new HttpError(409, `Version ${v.version} was replaced by version ${latest.rows[0]?.version}. Record the customer's answer on the latest version.`);
    }
    throw new HttpError(409, `Version ${v.version} was already ${v.status}.`);
  }

  private requirePipelineWrite(auth: AuthContext) {
    // Issuing and accepting move the opportunity, so they need pipeline rights too.
    if (!hasPermission(auth.user.role, 'pipeline:write')) throw new HttpError(403, "You don't have permission to update the sales pipeline.");
  }

  private async snapshotFor(db: Queryable, auth: AuthContext, row: EstimateRow, v: VersionRow): Promise<ProposalSnapshot> {
    const [customer, settings] = await queryAll(db, [() => findCustomer(db, row.customer_id), () => getSettings(db)]);
    const property = propertyOf(v);
    return {
      client: {
        name: customer!.name,
        companyName: customer!.company_name,
        email: customer!.email,
        phone: customer!.phone,
        billingAddress: customer!.billing_address,
        number: customer!.number,
      },
      property: property && { label: property.label, address: property.address },
      business: {
        businessName: settings.businessName,
        tagline: settings.tagline,
        address: settings.address,
        phone: settings.phone,
        email: settings.email,
        website: settings.website,
        licenseNumber: settings.licenseNumber,
      },
      preparedBy: auth.user.fullName,
    };
  }
}
