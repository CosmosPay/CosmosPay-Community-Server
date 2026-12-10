/**
 * The longest a retention hold may delay a prune, in days past the table's own
 * retention. A hold exists so a figure is computed before its rows are deleted
 * (the platform metrics count each day of the access log and the activity feed
 * once it is over); a holder that stalls must not keep personal data forever,
 * so past this the prune deletes anyway and the stalled days are lost to it.
 */
export const RETENTION_HOLD_MAX_DAYS = 7;
