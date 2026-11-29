import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';
import { LEAD_STATUSES, type LeadStatus } from '@velluto/shared';
import { withTransaction } from '../db/transaction.js';

/** The shape the retired JSON-file store wrote (one file per lead). */
interface LegacyJsonLead {
  id: string;
  createdAt: string;
  updatedAt?: string;
  status?: string;
  name: string;
  email?: string;
  phone?: string;
  location?: string;
  renovationType?: string;
  budget?: string;
  timeline?: string;
  description?: string;
  consentAt?: string;
  attachments?: unknown[];
  consultationAt?: string | null;
  estimateAmount?: number | null;
  nextFollowUpAt?: string | null;
  notes?: { at?: string; text?: string }[];
  meta?: Record<string, unknown>;
}

export interface ImportResult {
  imported: number;
  skipped: number;
  failed: { file: string; reason: string }[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Imports leads written by the retired LEAD_STORAGE=json store. Idempotent:
 * leads already in the database (same id) are skipped. Photos stay where
 * they are (STORAGE_DIR/uploads/<id>/), so the ids keep pointing at them.
 */
export async function importJsonLeads(pool: pg.Pool, dir: string): Promise<ImportResult> {
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  } catch {
    throw new Error(`No JSON lead folder at ${dir}`);
  }
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM lead_sources WHERE key = 'website'`);
  const websiteId = rows[0]!.id;
  const result: ImportResult = { imported: 0, skipped: 0, failed: [] };

  for (const file of files) {
    let lead: LegacyJsonLead;
    try {
      lead = JSON.parse(await readFile(path.join(dir, file), 'utf8')) as LegacyJsonLead;
      if (!UUID.test(lead.id) || !lead.name?.trim() || !(lead.email || lead.phone)) throw new Error('missing id, name or contact details');
    } catch (err) {
      result.failed.push({ file, reason: err instanceof Error ? err.message : String(err) });
      continue;
    }
    const status: LeadStatus = LEAD_STATUSES.includes(lead.status as LeadStatus) ? (lead.status as LeadStatus) : 'new';
    try {
      const inserted = await withTransaction(pool, async (db) => {
        const res = await db.query(
          `INSERT INTO leads (id, created_at, updated_at, status, lost_reason, name, email, phone, location, renovation_type, budget, timeline,
                              description, consent_at, attachments, consultation_at, next_follow_up_at, estimated_value_cents, source_id, meta)
           VALUES ($1, $2::timestamptz, coalesce($3::timestamptz, $2::timestamptz), $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
           ON CONFLICT (id) DO NOTHING`,
          [
            lead.id,
            lead.createdAt,
            lead.updatedAt ?? null,
            status,
            status === 'lost' ? 'other' : null,
            lead.name.trim(),
            lead.email?.trim().toLowerCase() || null,
            lead.phone?.trim() || null,
            lead.location ?? null,
            lead.renovationType ?? null,
            lead.budget ?? null,
            lead.timeline ?? null,
            lead.description ?? null,
            lead.consentAt ?? null,
            JSON.stringify(Array.isArray(lead.attachments) ? lead.attachments : []),
            lead.consultationAt ?? null,
            lead.nextFollowUpAt ?? null,
            typeof lead.estimateAmount === 'number' ? Math.round(lead.estimateAmount * 100) : null,
            websiteId,
            JSON.stringify(lead.meta ?? {}),
          ],
        );
        if (res.rowCount === 0) return false;
        await db.query(`INSERT INTO lead_activities (lead_id, occurred_at, kind, details) VALUES ($1, $2, 'created', '{"via":"website","importedFrom":"json"}')`, [
          lead.id,
          lead.createdAt,
        ]);
        for (const note of lead.notes ?? []) {
          if (!note.text?.trim()) continue;
          await db.query(`INSERT INTO lead_activities (lead_id, occurred_at, kind, body) VALUES ($1, coalesce($2::timestamptz, now()), 'note', $3)`, [
            lead.id,
            note.at ?? null,
            note.text.trim().slice(0, 4000),
          ]);
        }
        return true;
      });
      if (inserted) result.imported++;
      else result.skipped++;
    } catch (err) {
      result.failed.push({ file, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}
