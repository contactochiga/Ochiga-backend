// Preserve Postgres microseconds. Date serialization would round down and
// could leave the very message being acknowledged marked unread.
const PG_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
export function exactMessageTimestamp(value: unknown): string | null {
  return typeof value === "string" && PG_TIMESTAMP.test(value) && Number.isFinite(Date.parse(value)) ? value : null;
}
