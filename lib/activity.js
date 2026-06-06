export function normalizeMessages(payload) {
  const data = payload?.data || payload || {};
  const messages = Array.isArray(data.messages) ? data.messages : [];
  return messages
    .filter((message) => !message.deleted)
    .map((message) => ({
      message_id: message.message_id || "",
      chat_id: message.chat_id || "",
      chat_name: message.chat_name || "",
      chat_type: message.chat_type || "",
      sender: message.sender?.name || message.sender?.id || "",
      sender_id: message.sender?.id || "",
      sender_type: message.sender?.sender_type || "",
      time: message.create_time || "",
      content: compactText(message.content, 500),
      link: message.message_app_link || "",
      thread_id: message.thread_id || "",
    }));
}

export function normalizeChats(payload) {
  const data = payload?.data || payload || {};
  const chats = Array.isArray(data.chats) ? data.chats : [];
  return new Map(
    chats.map((chat) => [
      chat.chat_id,
      {
        name: chat.name || chat.chat_id,
        mode: chat.chat_mode || "",
      },
    ]),
  );
}

export function groupMessages(messages, chats, limits = {}) {
  const maxGroups = limits.maxGroups || 30;
  const maxMessages = limits.maxMessages || 12;
  const maxContent = limits.maxContent || 320;
  const groups = new Map();

  for (const message of messages) {
    if (!message.chat_id || !message.content) continue;
    const chat = chats.get(message.chat_id) || {};
    const group = groups.get(message.chat_id) || {
      chat_id: message.chat_id,
      chat_name: message.chat_name || chat.name || message.chat_id,
      chat_type: message.chat_type || chat.mode || "",
      messages: [],
    };
    if (group.messages.length < maxMessages) {
      group.messages.push({
        message_id: message.message_id,
        sender: message.sender,
        time: message.time,
        content:
          message.content.length > maxContent
            ? `${message.content.slice(0, maxContent)}...`
            : message.content,
      });
    }
    groups.set(message.chat_id, group);
  }

  return [...groups.values()]
    .sort(
      (a, b) =>
        String(b.messages[0]?.time || "").localeCompare(
          String(a.messages[0]?.time || ""),
        ),
    )
    .slice(0, maxGroups);
}

export function compactMinuteItems(items, limit = 30) {
  return items.slice(0, limit).map((item) => ({
    title: item.title || item.display_info?.split("\n")[0] || "",
    token: item.token || "",
    url: item.url || item.meta_data?.app_link || "",
    description: String(
      item.description || item.meta_data?.description || "",
    ).slice(0, 240),
  }));
}

function compactText(value, maxLength) {
  const text = String(value || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length <= maxLength ? text : `${text.slice(0, maxLength)}...`;
}
