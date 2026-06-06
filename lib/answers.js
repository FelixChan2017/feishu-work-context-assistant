export function formatActivityAnswer(activity) {
  const { mode, period, evidence, counts, warnings = [] } = activity;
  const lines = [
    `统计范围：${period.startDate} 至 ${period.endDate}`,
    "",
  ];

  if (mode === "group_summary") {
    lines.push(`共检索 ${counts.messages} 条消息，覆盖 ${counts.chats} 个活跃群。`, "");
    for (const chat of evidence.chats) {
      lines.push(`【${chat.chat_name}】`);
      for (const message of chat.messages) {
        lines.push(
          `- ${message.time} ${message.sender ? `${message.sender}：` : ""}${message.content}`,
        );
      }
      lines.push("");
    }
  } else {
    lines.push(
      `共检索到你发出的 ${counts.messages} 条消息、${counts.edited_documents} 篇近期编辑文档和 ${counts.minutes} 条妙记。`,
      "",
      "主要工作线索：",
    );
    for (const chat of evidence.chats) {
      lines.push(`【${chat.chat_name}】`);
      for (const message of chat.messages) {
        lines.push(`- ${message.time}：${message.content}`);
      }
    }

    if (evidence.edited_documents.length) {
      lines.push("", "近期编辑文档：");
      for (const document of evidence.edited_documents.slice(0, 15)) {
        lines.push(`- ${document.title}（${document.updated_at || "时间未知"}）`);
      }
    }

    if (evidence.minutes.length) {
      lines.push("", "近期会议/妙记：");
      for (const minute of evidence.minutes.slice(0, 12)) {
        lines.push(`- ${minute.title}${minute.description ? `：${minute.description}` : ""}`);
      }
    }
  }

  if (warnings.length) {
    lines.push("", `部分数据源暂不可用：${warnings.join("；")}`);
  }
  return lines.join("\n");
}

export function formatMinuteAnswer(result) {
  const title =
    result.metadata?.data?.minute?.title ||
    result.metadata?.data?.title ||
    result.artifacts?.title ||
    "当前妙记";
  const artifacts = result.artifacts || {};
  const lines = [`【${title}】`];

  appendValue(lines, "会议总结", artifacts.summary);
  appendValue(lines, "待办事项", artifacts.todos);
  appendValue(lines, "章节/议题", artifacts.chapters);
  appendValue(lines, "关键词", artifacts.keywords);

  if (lines.length === 1 && result.transcript?.preview) {
    lines.push("", "逐字稿开头：", result.transcript.preview);
  }
  if (lines.length === 1) {
    lines.push("", "没有取得现成总结，当前妙记可能尚未生成纪要产物。");
  }
  return lines.join("\n");
}

export function formatDocumentAnswer(result) {
  const lines = [`【${result.title || "当前文档"}】`];
  if (result.summary) {
    if (result.summary.core?.length) {
      lines.push("", "核心总结：", result.summary.core.join("\n"));
    }
    if (result.summary.keyPoints?.length) {
      lines.push("", "分主题重点：");
      for (const point of result.summary.keyPoints) {
        lines.push(
          `- ${point.heading ? `${point.heading}：` : ""}${point.text}`,
        );
      }
    }
    if (result.summary.actions?.length) {
      lines.push("", "可执行建议：");
      for (const action of result.summary.actions) lines.push(`- ${action}`);
    }
    return lines.join("\n");
  }
  if (!result.matches?.length) {
    lines.push("", "没有提取到可读正文。");
    return lines.join("\n");
  }
  lines.push("", "相关原文：");
  for (const match of result.matches) {
    lines.push(`- ${String(match.text || "").slice(0, 1200)}`);
  }
  return lines.join("\n");
}

export function parseLookbackDays(command) {
  const text = String(command || "");
  if (/今天|今日/.test(text)) return 1;
  if (/昨天/.test(text)) return 2;
  const match = text.match(/(?:最近|近)\s*(\d+)\s*天/);
  if (match) return Math.max(1, Math.min(Number(match[1]), 30));
  if (/本周|这周|一周|周报/.test(text)) return 7;
  return 7;
}

function appendValue(lines, label, value) {
  if (value == null || value === "" || (Array.isArray(value) && !value.length)) {
    return;
  }
  lines.push("", `${label}：`, renderValue(value));
}

function renderValue(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .slice(0, 20)
      .map((item) =>
        typeof item === "string" ? `- ${item}` : `- ${JSON.stringify(item)}`,
      )
      .join("\n");
  }
  return JSON.stringify(value, null, 2);
}
