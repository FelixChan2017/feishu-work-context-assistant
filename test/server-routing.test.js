import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

test("async voice routes await handlers so API errors reach the server catch", async () => {
  const source = await fs.readFile(
    new URL("../server.js", import.meta.url),
    "utf8",
  );
  assert.match(source, /return await createVoiceSession\(res\)/);
  assert.match(source, /return await startVoiceSession\(sessionId, res\)/);
  assert.match(source, /return await stopVoiceSession\(sessionId, res\)/);
});
