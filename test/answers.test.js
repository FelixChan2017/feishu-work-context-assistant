import test from "node:test";
import assert from "node:assert/strict";
import { formatActivityAnswer, parseLookbackDays } from "../lib/answers.js";

test("parseLookbackDays understands common Chinese ranges", () => {
  assert.equal(parseLookbackDays("今天各群聊了什么"), 1);
  assert.equal(parseLookbackDays("最近3天我做了什么"), 3);
  assert.equal(parseLookbackDays("总结本周工作"), 7);
});

test("formatActivityAnswer renders group evidence", () => {
  const answer = formatActivityAnswer({
    mode: "group_summary",
    period: { startDate: "2026-06-07", endDate: "2026-06-07" },
    counts: { messages: 2, chats: 1 },
    warnings: [],
    evidence: {
      chats: [
        {
          chat_name: "项目群",
          messages: [{ time: "10:00", sender: "Alice", content: "已上线" }],
        },
      ],
    },
  });
  assert.match(answer, /项目群/);
  assert.match(answer, /已上线/);
});
