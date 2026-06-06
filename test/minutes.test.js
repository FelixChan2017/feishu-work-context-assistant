import test from "node:test";
import assert from "node:assert/strict";
import {
  chunkTranscript,
  extractMinuteToken,
  normalizeSearchResults,
  searchTranscript,
} from "../lib/minutes.js";

test("extractMinuteToken accepts URLs and raw tokens", () => {
  assert.equal(
    extractMinuteToken("https://example.feishu.cn/minutes/obcn_abc12345?x=1"),
    "obcn_abc12345",
  );
  assert.equal(extractMinuteToken("obcn_abc12345"), "obcn_abc12345");
  assert.equal(extractMinuteToken("not valid"), "");
});

test("normalizeSearchResults returns a stable compact shape", () => {
  const result = normalizeSearchResults({
    data: {
      items: [
        {
          minute_token: "obcn_test",
          title: "Weekly review",
          minute_url: "https://example/minutes/obcn_test",
        },
      ],
      has_more: true,
      page_token: "next",
      total: 2,
    },
  });
  assert.equal(result.items[0].token, "obcn_test");
  assert.equal(result.items[0].title, "Weekly review");
  assert.equal(result.has_more, true);
});

test("chunkTranscript creates overlapping searchable chunks", () => {
  const text = [
    "Alice 00:00:01\nThe launch is planned for July 12.",
    "Bob 00:02:00\nThe budget risk is vendor pricing.",
    "Alice 00:04:00\nWe should confirm the contract next week.",
  ].join("\n\n");
  const chunks = chunkTranscript(text, 75, 10);
  assert.ok(chunks.length >= 2);
  const matches = searchTranscript(chunks, "budget vendor", 3);
  assert.ok(matches.length >= 1);
  assert.match(matches[0].text, /budget risk/i);
});
