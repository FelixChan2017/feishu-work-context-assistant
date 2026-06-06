import test from "node:test";
import assert from "node:assert/strict";
import { createRtcToken } from "../lib/volcengine.js";

test("createRtcToken follows the RTC token envelope", () => {
  const appId = "123456789012345678901234";
  const token = createRtcToken({
    appId,
    appKey: "test-app-key",
    roomId: "room-test",
    userId: "user-test",
  });

  assert.ok(token.startsWith(`001${appId}`));
  assert.ok(token.length > 80);
  assert.match(token.slice(27), /^[A-Za-z0-9+/=]+$/);
});
