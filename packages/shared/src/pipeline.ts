/**
 * Sales pipeline contracts shared by the API and the dashboard.
 * See docs/PIPELINE.md.
 */
import type { CustomerRef } from './customers.js';
import type { LeadSourceRef, LostReason, PersonRef } from './leads.js';
import type { ProjectRef } from './projects.js';

export const OPPORTUNITY_STATUSES = ['open', 'won', 'lost'] as const;
export type OpportunityStatus = (typeof OPPORTUNITY_STATUSES)[number];
export const OPPORTUNITY_STATUS_LABELS: Record<OpportunityStatus, string> = { open: 'Open', won: 'Won', lost: 'Lost' };

export const OPPORTUNITY_ACTIVITY_KINDS = [
  'created',
  'note',
  'call',
  'email',
  'meeting',
  'stage_changed',
  'updated',
  'assigned',
  'won',
  'lost',
  'reopened',
  'estimate_issued',
  'estimate_accepted',
  'estimate_declined',
  'project_created',
  'project_completed',
  'change_order_approved',
] as const;
export type OpportunityActivityKind = (typeof OPPORTUNITY_ACTIVITY_KINDS)[number];

/** Weighted value: what an open opportunity is worth at its stage's win probability. */
export function weightedCents(valueCents: number | null, probability: number): number {
  return valueCents === null ? 0 : Math.round((valueCents * probability) / 100);
}

export interface PipelineStage {
  id: string;
  name: string;
  position: number;
  /** Chance of winning at this stage, 0–100. */
  probability: number;
  active: boolean;
  openCount: number;
  openValueCents: number;
}

/** GET /api/pipeline/stages */
export interface PipelineStagesResponse {
  items: PipelineStage[];
}

export interface OpportunityListItem {
  id: string;
  title: string;
  service: string | null;
  status: OpportunityStatus;
  stage: { id: string; name: string; probability: number };
  valueCents: number | null;
  expectedCloseOn: string | null;
  customer: CustomerRef & { companyName: string | null };
  property: { id: string; address: string } | null;
  owner: PersonRef | null;
  /** The enquiry this came from, if any. */
  lead: { id: string; name: string } | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OpportunityDetail extends OpportunityListItem {
  source: LeadSourceRef | null;
  lostReason: LostReason | null;
  outcomeNote: string | null;
  createdBy: PersonRef | null;
}

export interface OpportunityActivity {
  id: string;
  occurredAt: string;
  kind: OpportunityActivityKind;
  body: string | null;
  author: PersonRef | null;
  details: Record<string, unknown>;
}

/** GET /api/opportunities/:id */
export interface OpportunityDetailResponse {
  opportunity: OpportunityDetail;
  activities: OpportunityActivity[];
  /** Estimates for this job, newest first (Milestone 6). */
  estimates: OpportunityEstimate[];
  /** Projects started from its accepted estimates, newest first (Milestone 7). */
  projects: ProjectRef[];
}

export interface OpportunityEstimate {
  id: string;
  number: number;
  title: string;
  status: 'draft' | 'issued' | 'expired' | 'accepted' | 'declined' | 'void';
  latestVersion: number;
  totalCents: number;
}

export interface PipelineTotals {
  count: number;
  valueCents: number;
  /** Sum of value × stage probability (open opportunities only). */
  weightedCents: number;
}

/** GET /api/opportunities */
export interface OpportunityListResponse {
  items: OpportunityListItem[];
  total: number;
  totals: PipelineTotals;
}

/** GET /api/opportunities/board */
export interface PipelineBoard {
  columns: (PipelineTotals & { stage: PipelineStage; items: OpportunityListItem[] })[];
  totals: PipelineTotals;
}

/** GET /api/opportunities/summary: the dashboard home card. */
export interface PipelineSummary extends PipelineTotals {
  closingThisMonth: { count: number; valueCents: number };
  /** Open opportunities whose expected close date has passed. */
  overdue: number;
  mine: number;
}

/** GET /api/opportunities/results */
export interface PipelineResults {
  /** Inclusive dates in the business time zone. */
  from: string;
  to: string;
  won: { count: number; valueCents: number };
  lost: { count: number; valueCents: number };
  /** won ÷ (won + lost); null when nothing closed. */
  winRate: number | null;
  /** Mean days from creation to close, for won opportunities. */
  averageDaysToWin: number | null;
  lostByReason: { reason: LostReason; count: number; valueCents: number }[];
  /** Where closed opportunities were when they closed. */
  byStage: { stage: { id: string; name: string }; won: number; lost: number }[];
}
