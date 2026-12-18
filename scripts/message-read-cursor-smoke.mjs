import assert from "node:assert/strict";
import { exactMessageTimestamp } from "../dist/services/messageReadCursor.js";
assert.equal(exactMessageTimestamp("2026-12-18T17:10:20.123456+00:00"), "2026-12-18T17:10:20.123456+00:00");
assert.equal(exactMessageTimestamp("2026-12-18T17:10:20.123Z"), "2026-12-18T17:10:20.123Z");
assert.equal(exactMessageTimestamp("2026-12-18T17:10:20.123Z,last_read_at.not.is.null"), null);
assert.equal(exactMessageTimestamp(null), null);
console.log("Message read timestamp validation preserves Postgres microseconds.");
