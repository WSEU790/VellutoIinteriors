/**
 * First-party marketing attribution. On arrival, remembers campaign
 * parameters (utm_*, gclid, fbclid), the external referrer and the landing
 * page in this browser for 30 days, and sends them with the consultation
 * form so the CRM can credit the right source and campaign.
 *
 * Nothing is sent to third parties. The most recent campaign visit wins;
 * plain visits never overwrite a campaign visit. Storage failures (private
 * mode, blocked storage) are ignored: attribution is best effort and must
 * never break the form.
 */
const STORAGE_KEY = 'velluto_attribution';
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CAMPAIGN_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid'] as const;

type Stored = Record<string, string> & { at?: string };

function read(): Stored | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as Stored;
    if (!data.at || Date.now() - Number(data.at) > TTL_MS) return null;
    return data;
  } catch {
    return null;
  }
}

function write(data: Record<string, string>) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...data, at: String(Date.now()) }));
  } catch {
    /* storage unavailable: attribution is optional */
  }
}

/** Call once when the site loads. */
export function captureAttribution(location: Location = window.location, referrer: string = document.referrer) {
  try {
    const params = new URLSearchParams(location.search);
    const campaign: Record<string, string> = {};
    for (const key of CAMPAIGN_PARAMS) {
      const value = params.get(key)?.trim();
      if (value) campaign[key] = value.slice(0, 300);
    }
    let external: string | undefined;
    if (referrer) {
      const ref = new URL(referrer);
      if (ref.host !== location.host) external = `${ref.origin}${ref.pathname}`.slice(0, 300);
    }
    const landing = { landing_page: location.pathname.slice(0, 300) };
    if (Object.keys(campaign).length) write({ ...campaign, ...(external ? { referrer: external } : {}), ...landing });
    else if (!read()) write({ ...(external ? { referrer: external } : {}), ...landing });
  } catch {
    /* malformed referrer or URL: ignore */
  }
}

/** What to send with the consultation form. */
export function currentAttribution(): Record<string, string> {
  const stored = read();
  if (!stored) return {};
  const { at: _at, ...rest } = stored;
  return rest;
}
