/**
 * Lead management and marketing contracts shared by the API and the
 * dashboard. See docs/LEADS.md.
 */

export const LEAD_STATUSES = ['new', 'contacted', 'consultation_scheduled', 'estimate_sent', 'won', 'lost', 'archived'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/** Statuses that still need work; the inbox shows these by default. */
export const OPEN_LEAD_STATUSES = ['new', 'contacted', 'consultation_scheduled', 'estimate_sent'] as const satisfies readonly LeadStatus[];

export const LEAD_STATUS_INFO: Record<LeadStatus, { label: string; description: string }> = {
  new: { label: 'New', description: 'Arrived; nobody has responded yet.' },
  contacted: { label: 'Contacted', description: 'First contact made.' },
  consultation_scheduled: { label: 'Consultation scheduled', description: 'Site visit or showroom consultation booked.' },
  estimate_sent: { label: 'Estimate sent', description: 'Estimate or proposal delivered.' },
  won: { label: 'Won', description: 'Signed.' },
  lost: { label: 'Lost', description: 'Did not proceed.' },
  archived: { label: 'Archived', description: 'Spam, duplicate or test; excluded from reports.' },
};

export const LOST_REASONS = ['price', 'timing', 'competitor', 'out_of_area', 'no_response', 'not_a_fit', 'other'] as const;
export type LostReason = (typeof LOST_REASONS)[number];
export const LOST_REASON_LABELS: Record<LostReason, string> = {
  price: 'Price',
  timing: 'Timing',
  competitor: 'Chose a competitor',
  out_of_area: 'Outside our area',
  no_response: 'Stopped responding',
  not_a_fit: 'Not a fit for us',
  other: 'Other',
};

export const LEAD_ACTIVITY_KINDS = ['created', 'note', 'call', 'email', 'meeting', 'status_changed', 'assigned', 'updated', 'converted'] as const;
export type LeadActivityKind = (typeof LEAD_ACTIVITY_KINDS)[number];
/** Kinds staff log by hand; the others are recorded automatically. */
export const LOGGABLE_ACTIVITY_KINDS = ['note', 'call', 'email', 'meeting'] as const satisfies readonly LeadActivityKind[];
export type LoggableActivityKind = (typeof LOGGABLE_ACTIVITY_KINDS)[number];

/** First-party marketing attribution captured by the website. */
export const ATTRIBUTION_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid', 'referrer', 'landing_page'] as const;
export type AttributionKey = (typeof ATTRIBUTION_KEYS)[number];
export type Attribution = Partial<Record<AttributionKey, string>>;

export interface PersonRef {
  id: string;
  fullName: string;
}

export interface LeadSourceRef {
  id: string;
  key: string;
  name: string;
}

export interface LeadAttachmentInfo {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
}

export interface LeadListItem {
  id: string;
  createdAt: string;
  status: LeadStatus;
  name: string;
  email: string | null;
  phone: string | null;
  location: string | null;
  /** Service the person is interested in (the website form's "renovation type"). */
  service: string | null;
  budget: string | null;
  source: LeadSourceRef;
  campaign: { id: string; name: string } | null;
  owner: PersonRef | null;
  nextFollowUpAt: string | null;
  attachmentCount: number;
  /** True when the lead came from the website form rather than staff entry. */
  viaWebsite: boolean;
  /** Set once the lead is in the sales pipeline; its outcome then follows the opportunity. */
  opportunity: { id: string; status: 'open' | 'won' | 'lost'; stageName: string } | null;
}

export interface LeadDetail extends LeadListItem {
  updatedAt: string;
  /** The customer this lead became, once converted. */
  customer: { id: string; number: number; name: string } | null;
  /** The customer's property the work is for, if chosen. */
  property: { id: string; address: string } | null;
  timeline: string | null;
  description: string | null;
  consentAt: string | null;
  consultationAt: string | null;
  estimatedValueCents: number | null;
  lostReason: LostReason | null;
  attachments: LeadAttachmentInfo[];
  attribution: Attribution;
  createdBy: PersonRef | null;
}

export interface LeadActivity {
  id: string;
  occurredAt: string;
  kind: LeadActivityKind;
  body: string | null;
  author: PersonRef | null;
  details: Record<string, unknown>;
}

/** GET /api/leads/:id */
export interface LeadDetailResponse {
  lead: LeadDetail;
  activities: LeadActivity[];
  /** Other leads with the same email or phone number. */
  possibleDuplicates: { id: string; name: string; status: LeadStatus; createdAt: string }[];
}

/** GET /api/leads */
export interface LeadListResponse {
  items: LeadListItem[];
  total: number;
  /** Counts per status for the current filters, ignoring the status filter (for tabs). */
  counts: Record<LeadStatus, number>;
}

/** GET /api/leads/summary */
export interface LeadSummary {
  new: number;
  unassigned: number;
  followUpsDue: number;
  mine: number;
  open: number;
}

/** GET /api/leads/assignees */
export interface AssigneesResponse {
  items: (PersonRef & { role: string })[];
}

// ---------------------------------------------------------------------------
// Marketing
// ---------------------------------------------------------------------------

export interface LeadSourceInfo extends LeadSourceRef {
  active: boolean;
  sortOrder: number;
  leadCount: number;
}

export interface CampaignInfo {
  id: string;
  source: LeadSourceRef;
  name: string;
  code: string;
  startsOn: string | null;
  endsOn: string | null;
  spendCents: number;
  notes: string | null;
  active: boolean;
  leadCount: number;
}

export interface MarketingReportRow {
  leads: number;
  won: number;
  lost: number;
  /** won ÷ (won + lost); null until something has been decided. */
  winRate: number | null;
  wonValueCents: number;
}

/** GET /api/marketing/report */
export interface MarketingReport {
  /** Inclusive dates (business time zone) for the source table. */
  from: string;
  to: string;
  sources: (MarketingReportRow & { source: LeadSourceRef })[];
  /** Campaign rows cover each campaign's whole life, not the date range. */
  campaigns: (MarketingReportRow & {
    campaign: { id: string; name: string; code: string; active: boolean };
    source: LeadSourceRef;
    spendCents: number;
    costPerLeadCents: number | null;
    /** won value ÷ spend; null when nothing was spent. */
    returnOnSpend: number | null;
  })[];
}
