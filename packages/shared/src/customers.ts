/**
 * Customer management contracts shared by the API and the dashboard.
 * See docs/CUSTOMERS.md.
 */
import type { LeadSourceRef, LeadStatus, PersonRef } from './leads.js';
import type { ProjectRef } from './projects.js';

export const CUSTOMER_KINDS = ['individual', 'business'] as const;
export type CustomerKind = (typeof CUSTOMER_KINDS)[number];

export const PREFERRED_CONTACTS = ['phone', 'text', 'email'] as const;
export type PreferredContact = (typeof PREFERRED_CONTACTS)[number];
export const PREFERRED_CONTACT_LABELS: Record<PreferredContact, string> = { phone: 'Phone call', text: 'Text message', email: 'Email' };

export const MAINTENANCE_PLANS = ['none', 'quarterly', 'semiannual', 'annual'] as const;
export type MaintenancePlan = (typeof MAINTENANCE_PLANS)[number];
export const MAINTENANCE_PLAN_LABELS: Record<MaintenancePlan, string> = {
  none: 'No plan',
  quarterly: 'Quarterly maintenance',
  semiannual: 'Twice-yearly maintenance',
  annual: 'Annual maintenance',
};

export const CUSTOMER_ACTIVITY_KINDS = ['created', 'note', 'call', 'email', 'meeting', 'updated', 'lead_linked', 'property_added', 'property_updated'] as const;
export type CustomerActivityKind = (typeof CUSTOMER_ACTIVITY_KINDS)[number];

/** The human reference on screens, estimates and invoices: C-1001. */
export function customerNumber(n: number): string {
  return `C-${n}`;
}

export interface Address {
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  postalCode: string | null;
}

/** "12 Ocean Ave, Unit 4, Delray Beach, FL 33483" */
export function formatAddress(a: Address): string {
  return [a.addressLine1, a.addressLine2, a.city, [a.state, a.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

export interface PropertyInfo extends Address {
  id: string;
  label: string | null;
  accessNotes: string | null;
  maintenancePlan: MaintenancePlan;
  maintenanceSince: string | null;
  isPrimary: boolean;
  archived: boolean;
  createdAt: string;
}

export interface CustomerRef {
  id: string;
  number: number;
  name: string;
}

export interface CustomerListItem extends CustomerRef {
  kind: CustomerKind;
  companyName: string | null;
  email: string | null;
  phone: string | null;
  status: 'active' | 'archived';
  owner: PersonRef | null;
  /** One-line address of the primary (or first) property. */
  primaryAddress: string | null;
  propertyCount: number;
  openLeadCount: number;
  onMaintenancePlan: boolean;
  createdAt: string;
}

export interface CustomerDetail extends CustomerListItem {
  secondaryPhone: string | null;
  preferredContact: PreferredContact | null;
  billingAddress: string | null;
  source: LeadSourceRef | null;
  createdBy: PersonRef | null;
  updatedAt: string;
}

/** One entry of the combined history: the customer's own, or one of their leads'. */
export interface CustomerHistoryEntry {
  id: string;
  occurredAt: string;
  kind: string;
  body: string | null;
  author: PersonRef | null;
  details: Record<string, unknown>;
  /** Set when the entry comes from a linked lead's timeline. */
  lead: { id: string; name: string } | null;
  /** Set when the entry comes from one of the customer's opportunities. */
  opportunity: { id: string; title: string } | null;
}

export interface CustomerLeadSummary {
  id: string;
  name: string;
  status: LeadStatus;
  service: string | null;
  createdAt: string;
  estimatedValueCents: number | null;
}

export interface CustomerOpportunitySummary {
  id: string;
  title: string;
  status: 'open' | 'won' | 'lost';
  stageName: string;
  valueCents: number | null;
  expectedCloseOn: string | null;
}

/** GET /api/customers/:id */
export interface CustomerDetailResponse {
  customer: CustomerDetail;
  properties: PropertyInfo[];
  leads: CustomerLeadSummary[];
  /** The customer's opportunities, open first. */
  opportunities: CustomerOpportunitySummary[];
  /** The customer's projects, newest first (Milestone 7). */
  projects: ProjectRef[];
  history: CustomerHistoryEntry[];
  possibleDuplicates: (CustomerRef & { matchedOn: ('email' | 'phone')[] })[];
}

/** GET /api/customers */
export interface CustomerListResponse {
  items: CustomerListItem[];
  total: number;
}

/** GET /api/customers/matches */
export interface CustomerMatch extends CustomerRef {
  companyName: string | null;
  email: string | null;
  phone: string | null;
  status: 'active' | 'archived';
  matchedOn: ('email' | 'phone')[];
  properties: { id: string; address: string; isPrimary: boolean }[];
}

/** GET /api/customers/matches */
export interface CustomerMatchesResponse {
  items: CustomerMatch[];
}

/** Assignable customer owners (GET /api/customers/owners). */
export interface CustomerOwnersResponse {
  items: (PersonRef & { role: string })[];
}
