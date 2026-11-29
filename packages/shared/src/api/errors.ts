/** Shape of every error response from the API. */
export interface ApiErrorBody {
  /** Human-readable message, safe to show to the user. */
  error: string;
  /** Correlates the response with server logs; quote it in support requests. */
  requestId?: string;
  /** Per-field validation messages, keyed by form field name. */
  fieldErrors?: Record<string, string>;
}
