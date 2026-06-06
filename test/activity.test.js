import test from "node:test";
import assert from "node:assert/strict";
import {
  groupMessages,
  normalizeChats,
  normalizeMessages,
} from "../lib/activity.js";

test("messages are compacted and grouped with chat names", () => {
  const messages = normalizeMessages({
    data: {
      messages: [
        {
          message_id: "om_1",
          chat_id: "oc_1",
          content: "<p>项目进度已经完成</p>",
          create_time: "2026-06-07 10:00",
          sender: { id: "ou_1", name: "Alice", sender_type: "user" },
        },
      ],
    },
  });
  const chats = normalizeChats({
    data: { chats: [{ chat_id: "oc_1", name: "项目群", chat_mode: "group" }] },
  });
  const groups = groupMessages(messages, chats);
  assert.equal(groups[0].chat_name, "项目群");
  assert.equal(groups[0].messages[0].content, "项目进度已经完成");
});
