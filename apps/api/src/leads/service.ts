import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';
import {
  hasPermission,
  ROLES,
  type Attribution,
  type LeadDetailResponse,
  type LeadListResponse,
  type LeadSummary,
} from '@velluto/shared';
import { withTransaction } from '../db/transaction.js';
import type { AuthContext } from '../identity/service.js';
import { HttpError } from '../middleware/errors.js';
import type { ActivityInput, LeadListQuery, LeadUpdateInput, ManualLeadInput, PublicLeadInput } from './schemas.js';
import {
  findCampaign,
  findDuplicates,
  findLead,
  insertActivity,
  insertLead,
  leadSummary,
  listActivities,
  listAssignees,
  listLeads,
  findSource,
  resolveWebsiteSource,
  toDetail,
  updateLead,
  type LeadRow,
  type StoredAttachment,
  type UpdatableField,
} from './store.js';

export interface IntakeFile {
  buffer: Buffer;
  originalName: string;
  mimeType: string;
  ext: string;
}

/**
 * The webhook payload keeps the field names of the original lead API, so
 * existing automations (Zapier, Make, n8n) keep working.
 */
export interface LeadWebhookPayload {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: string;
  source: string;
  sourceName: string;
  campaign: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  location: string | null;
  renovationType: string | null;
  budget: string | null;
  timeline: string | null;
  description: string | null;
  consentAt: string | null;
  attachments: { id: string; originalName: string; mimeType: string; size: number }[];
  consultationAt: string | null;
  estimateAmount: number | null;
  nextFollowUpAt: string | null;
  notes: never[];
}

export function toWebhookPayload(r: LeadRow): LeadWebhookPayload {
  const d = toDetail(r);
  return {
    id: d.id,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    status: d.status,
    source: d.source.key,
    sourceName: d.source.name,
    campaign: d.campaign?.name ?? null,
    name: d.name,
    email: d.email,
    phone: d.phone,
    location: d.location,
    renovationType: d.service,
    budget: d.budget,
    timeline: d.timeline,
    description: d.description,
    consentAt: d.consentAt,
    attachments: d.attachments,
    consultationAt: d.consultationAt,
    estimateAmount: d.estimatedValueCents === null ? null : d.estimatedValueCents / 100,
    nextFollowUpAt: d.nextFollowUpAt,
    notes: [],
  };
}

/** Roles whose members can be given leads. */
export const ASSIGNABLE_ROLES = ROLES.filter((r) => hasPermission(r, 'leads:write'));

const STORED_NAME = /^[0-9a-f-]{36}\.(jpg|png|webp|heic)$/;

export class LeadService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly options: { storageDir: string; timeZone: string },
  ) {}

  private uploadDir(leadId: string) {
    return path.join(this.options.storageDir, 'uploads', leadId);
  }

  // ---------------------------------------------------------------------------
  // Website intake
  // ---------------------------------------------------------------------------

  async intake(args: {
    input: PublicLeadInput;
    files: IntakeFile[];
    attribution: Attribution;
    meta: { ip?: string; userAgent?: string; referrer?: string };
  }): Promise<LeadRow> {
    const id = randomUUID();
    const attachments: StoredAttachment[] = [];
    if (args.files.length) {
      const dir = this.uploadDir(id);
      await mkdir(dir, { recursive: true, mode: 0o750 });
      for (const f of args.files) {
        const attId = randomUUID();
        const storedName = `${attId}.${f.ext}`;
        await writeFile(path.join(dir, storedName), f.buffer, { mode: 0o640 });
        attachments.push({ id: attId, originalName: f.originalName.slice(0, 200), storedName, mimeType: f.mimeType, size: f.buffer.length });
      }
    }
    const { input } = args;
    try {
      return await withTransaction(this.pool, async (db) => {
        const { sourceId, campaignId } = await resolveWebsiteSource(db, args.attribution);
        await insertLead(db, {
          id,
          name: input.name,
          email: input.email,
          phone: input.phone,
          location: input.location,
          service: input.renovationType,
          budget: input.budget,
          timeline: input.timeline,
          description: input.description,
          consentAt: new Date(),
          attachments,
          sourceId,
          campaignId,
          ownerUserId: null,
          createdBy: null,
          nextFollowUpAt: null,
          consultationAt: null,
          estimatedValueCents: null,
          attribution: args.attribution,
          meta: args.meta,
        });
        await insertActivity(db, { leadId: id, kind: 'created', authorId: null, details: { via: 'website', photos: attachments.length } });
        return (await findLead(db, id))!;
      });
    } catch (err) {
      // Don't leave photos behind for a lead that was never saved.
      if (attachments.length) await rm(this.uploadDir(id), { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // Staff
  // ---------------------------------------------------------------------------

  list(query: LeadListQuery, auth: AuthContext): Promise<LeadListResponse> {
    return listLeads(this.pool, query, { userId: auth.user.id, timeZone: this.options.timeZone });
  }

  summary(auth: AuthContext): Promise<LeadSummary> {
    return leadSummary(this.pool, { userId: auth.user.id, timeZone: this.options.timeZone });
  }

  assignees() {
    return listAssignees(this.pool, ASSIGNABLE_ROLES);
  }

  async get(id: string): Promise<LeadDetailResponse> {
    const row = await findLead(this.pool, id);
    if (!row) throw new HttpError(404, 'Lead not found.');
    const [activities, possibleDuplicates] = await Promise.all([listActivities(this.pool, id), findDuplicates(this.pool, row)]);
    return { lead: toDetail(row), activities, possibleDuplicates };
  }

  async createManual(auth: AuthContext, input: ManualLeadInput): Promise<LeadDetailResponse> {
    const id = randomUUID();
    await withTransaction(this.pool, async (db) => {
      const { sourceId, campaignId } = await this.checkSourceAndCampaign(db, input.sourceId, input.campaignId ?? null);
      // Default owner: the person entering it.
      const ownerUserId = input.ownerUserId === undefined ? auth.user.id : input.ownerUserId;
      if (ownerUserId) await this.checkAssignee(db, ownerUserId);
      await insertLead(db, {
        id,
        name: input.name,
        email: input.email ?? null,
        phone: input.phone ?? null,
        location: input.location ?? null,
        service: input.service ?? null,
        budget: input.budget ?? null,
        timeline: input.timeline ?? null,
        description: input.description ?? null,
        consentAt: null,
        attachments: [],
        sourceId,
        campaignId,
        ownerUserId,
        createdBy: auth.user.id,
        nextFollowUpAt: input.nextFollowUpAt ?? null,
        consultationAt: input.consultationAt ?? null,
        estimatedValueCents: input.estimatedValueCents ?? null,
        attribution: {},
        meta: {},
      });
      await insertActivity(db, { leadId: id, kind: 'created', authorId: auth.user.id, details: { via: 'staff' } });
      if (input.note) await insertActivity(db, { leadId: id, kind: 'note', body: input.note, authorId: auth.user.id });
    });
    return this.get(id);
  }

  private async checkAssignee(db: pg.PoolClient, userId: string) {
    const [person] = await listAssignees(db, ASSIGNABLE_ROLES, userId);
    if (!person) throw new HttpError(422, 'Please review the highlighted fields.', { ownerUserId: 'Choose someone who can work on leads.' });
    return person;
  }

  /** A campaign implies its source; a mismatching pair is rejected. */
  private async checkSourceAndCampaign(db: pg.PoolClient, sourceId: string, campaignId: string | null) {
    const source = await findSource(db, sourceId);
    if (!source) throw new HttpError(422, 'Please review the highlighted fields.', { sourceId: 'Choose a source.' });
    if (!campaignId) return { sourceId, sourceName: source.name, campaignId: null, campaignName: null };
    const campaign = await findCampaign(db, campaignId);
    if (!campaign) throw new HttpError(422, 'Please review the highlighted fields.', { campaignId: 'Choose a campaign.' });
    if (campaign.source_id !== sourceId) {
      throw new HttpError(422, 'Please review the highlighted fields.', { campaignId: 'That campaign belongs to a different source.' });
    }
    return { sourceId, sourceName: source.name, campaignId, campaignName: campaign.name };
  }

  async update(auth: AuthContext, id: string, patch: LeadUpdateInput): Promise<LeadDetailResponse> {
    await withTransaction(this.pool, async (db) => {
      const row = await findLead(db, id, { forUpdate: true });
      if (!row) throw new HttpError(404, 'Lead not found.');
      // Once a lead is in the pipeline, its outcome follows the opportunity (docs/PIPELINE.md).
      const statusChange = (patch.status !== undefined && patch.status !== row.status) || (patch.lostReason !== undefined && patch.lostReason !== row.lost_reason);
      if (row.opportunity_id && statusChange) {
        throw new HttpError(409, "This lead is in the sales pipeline, so its status follows the opportunity. Win, lose or reopen the opportunity instead.");
      }
      const fields: Partial<Record<UpdatableField, unknown>> = {};
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      const activities: { kind: 'status_changed' | 'assigned' | 'updated'; details: Record<string, unknown> }[] = [];

      // Status, with a required reason for "lost".
      if (patch.status !== undefined && patch.status !== row.status) {
        const lostReason = patch.status === 'lost' ? (patch.lostReason ?? row.lost_reason) : null;
        if (patch.status === 'lost' && !lostReason) {
          throw new HttpError(422, 'Please review the highlighted fields.', { lostReason: 'Choose why the lead was lost.' });
        }
        fields.status = patch.status;
        fields.lostReason = lostReason;
        activities.push({ kind: 'status_changed', details: { from: row.status, to: patch.status, ...(lostReason ? { lostReason } : {}) } });
      } else if (patch.lostReason !== undefined && row.status === 'lost' && patch.lostReason && patch.lostReason !== row.lost_reason) {
        fields.lostReason = patch.lostReason;
        changes.lostReason = { from: row.lost_reason, to: patch.lostReason };
      }

      // Owner.
      if (patch.ownerUserId !== undefined && patch.ownerUserId !== row.owner_user_id) {
        const to = patch.ownerUserId ? await this.checkAssignee(db, patch.ownerUserId) : null;
        fields.ownerUserId = patch.ownerUserId;
        activities.push({
          kind: 'assigned',
          details: { from: row.owner_user_id ? { id: row.owner_user_id, fullName: row.owner_name } : null, to: to ? { id: to.id, fullName: to.fullName } : null },
        });
      }

      // Source and campaign stay consistent: a campaign implies its source.
      if (patch.sourceId !== undefined || patch.campaignId !== undefined) {
        let sourceId = patch.sourceId ?? row.source_id;
        let campaignId = patch.campaignId === undefined ? row.campaign_id : patch.campaignId;
        if (patch.campaignId && patch.sourceId === undefined) sourceId = (await findCampaign(db, patch.campaignId))?.source_id ?? sourceId;
        if (patch.sourceId !== undefined && patch.campaignId === undefined && campaignId && sourceId !== row.source_id) campaignId = null;
        const checked = await this.checkSourceAndCampaign(db, sourceId, campaignId);
        if (checked.sourceId !== row.source_id) {
          fields.sourceId = checked.sourceId;
          changes.source = { from: row.source_name, to: checked.sourceName };
        }
        if (checked.campaignId !== row.campaign_id) {
          fields.campaignId = checked.campaignId;
          changes.campaign = { from: row.campaign_name, to: checked.campaignName };
        }
      }

      // Plain fields.
      const current: Record<string, unknown> = {
        name: row.name,
        email: row.email,
        phone: row.phone,
        location: row.location,
        service: row.renovation_type,
        budget: row.budget,
        timeline: row.timeline,
        description: row.description,
        nextFollowUpAt: row.next_follow_up_at?.toISOString() ?? null,
        consultationAt: row.consultation_at?.toISOString() ?? null,
        estimatedValueCents: row.estimated_value_cents === null ? null : Number(row.estimated_value_cents),
      };
      for (const field of Object.keys(current) as (keyof typeof current & UpdatableField)[]) {
        let next = (patch as Record<string, unknown>)[field];
        if (next === undefined) continue;
        if ((field === 'nextFollowUpAt' || field === 'consultationAt') && typeof next === 'string') next = new Date(next).toISOString();
        if (next !== current[field]) {
          fields[field] = next;
          changes[field] = { from: current[field], to: next };
        }
      }
      const email = 'email' in fields ? fields.email : row.email;
      const phone = 'phone' in fields ? fields.phone : row.phone;
      if (!email && !phone) throw new HttpError(422, 'Please review the highlighted fields.', { email: 'Keep an email address or a phone number.' });

      if (!Object.keys(fields).length) return;
      await updateLead(db, id, fields);
      if (Object.keys(changes).length) activities.push({ kind: 'updated', details: { changes } });
      for (const a of activities) await insertActivity(db, { leadId: id, kind: a.kind, authorId: auth.user.id, details: a.details });
    });
    return this.get(id);
  }

  async logActivity(auth: AuthContext, id: string, input: ActivityInput): Promise<LeadDetailResponse> {
    if (input.occurredAt && new Date(input.occurredAt).getTime() > Date.now() + 5 * 60_000) {
      throw new HttpError(422, 'Please review the highlighted fields.', { occurredAt: "Activities can't be in the future." });
    }
    await withTransaction(this.pool, async (db) => {
      const row = await findLead(db, id, { forUpdate: true });
      if (!row) throw new HttpError(404, 'Lead not found.');
      await insertActivity(db, { leadId: id, kind: input.kind, body: input.body, authorId: auth.user.id, occurredAt: input.occurredAt });
      await db.query('UPDATE leads SET updated_at = now() WHERE id = $1', [id]);
    });
    return this.get(id);
  }

  /** The file for an enquiry photo, after checking it belongs to the lead. */
  async attachment(leadId: string, attachmentId: string): Promise<{ filePath: string; mimeType: string; originalName: string }> {
    const row = await findLead(this.pool, leadId);
    const att = row?.attachments.find((a) => a.id === attachmentId);
    if (!row || !att || !STORED_NAME.test(att.storedName)) throw new HttpError(404, 'Attachment not found.');
    return { filePath: path.join(this.uploadDir(leadId), att.storedName), mimeType: att.mimeType, originalName: att.originalName };
  }
}
