import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  chunkTranscript,
  compactArtifacts,
  extractMinuteToken,
  limitToolResult,
  normalizeSearchResults,
  readTranscript,
  safeJsonParse,
  searchTranscript,
} from "./lib/minutes.js";
import {
  extractDocument,
  findDocumentExcerpts,
  isDocumentSummaryRequest,
  normalizeDocumentSearch,
  summarizeDocumentText,
} from "./lib/documents.js";
import {
  compactMinuteItems,
  groupMessages,
  normalizeChats,
  normalizeMessages,
} from "./lib/activity.js";
import {
  formatActivityAnswer,
  formatDocumentAnswer,
  formatMinuteAnswer,
  parseLookbackDays,
} from "./lib/answers.js";
import { chatCompletion, extractReply } from "./lib/ark.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, "public");
const artifactDir = path.join(__dirname, ".cache", "minutes");
const artifactDirRelative = ".cache/minutes";

await loadEnv(path.join(__dirname, ".env"));

const port = Number(process.env.PORT || 3000);
const deepseekApiKey = process.env.DEEPSEEK_API_KEY || "";
const loadedMinutes = new Map();
const chatSessions = new Map();

const tools = [
  {
    type: "function",
    function: {
      name: "find_minutes",
      description:
        "按关键词、日期范围或当前用户与妙记的关系搜索飞书妙记。尚不知道妙记链接或 token 时先调用此工具。",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "可选的标题或内容关键词。",
          },
          start: {
            type: "string",
            description: "可选的开始日期，格式为 ISO 8601 或 YYYY-MM-DD。",
          },
          end: {
            type: "string",
            description: "可选的结束日期，格式为 ISO 8601 或 YYYY-MM-DD。",
          },
          relationship: {
            type: "string",
            enum: ["owned", "participated", "all"],
            description: "查询我拥有的、我参与的，或两者全部。",
          },
        },
        required: ["relationship"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "open_minute",
      description:
        "加载指定飞书妙记的元数据、总结、待办、章节、关键词和逐字稿。接受妙记 URL 或 minute_token。",
      parameters: {
        type: "object",
        properties: {
          minute: {
            type: "string",
            description: "飞书妙记 URL 或 minute_token。",
          },
        },
        required: ["minute"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_minute_transcript",
      description:
        "搜索已通过 open_minute 加载的妙记逐字稿。用于回答谁说了什么、日期、决定、风险和总结中没有的细节。",
      parameters: {
        type: "object",
        properties: {
          minute_token: {
            type: "string",
            description: "已经加载的 minute_token。",
          },
          query: {
            type: "string",
            description: "需要在逐字稿中查找的词语、人名或概念。",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 8,
            description: "最多返回多少个相关逐字稿片段。",
          },
        },
        required: ["minute_token", "query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_documents",
      description:
        "按标题或内容关键词搜索当前用户有权限访问的飞书文档、知识库页面和表格。用户没有提供文档链接时先调用此工具。",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "文档标题或正文关键词。",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 10,
            description: "最多返回多少条结果，默认 5 条。",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_document",
      description:
        "读取飞书文档或知识库页面，并返回与问题最相关的正文片段。接收搜索结果中的 URL 或 token。",
      parameters: {
        type: "object",
        properties: {
          document: {
            type: "string",
            description: "飞书文档、知识库页面 URL 或 token。",
          },
          query: {
            type: "string",
            description: "希望从文档中查找或回答的问题；留空时返回文档开头。",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 8,
            description: "最多返回多少个相关片段，默认 5 个。",
          },
        },
        required: ["document"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "review_recent_activity",
      description:
        "自动汇总用户近期的飞书工作轨迹。会检索用户发出的聊天消息、近期群聊、编辑过的文档和参与或拥有的妙记。适合回答“最近我做了什么”“今天各群聊了什么”“帮我总结本周工作”。",
      parameters: {
        type: "object",
        properties: {
          days: {
            type: "integer",
            minimum: 1,
            maximum: 30,
            description: "向前查看多少天。今天用 1，最近一周用 7，默认 7。",
          },
          mode: {
            type: "string",
            enum: ["my_work", "group_summary"],
            description:
              "my_work 侧重用户本人做了什么；group_summary 侧重各群讨论的主题、结论和待办。",
          },
        },
        required: ["mode"],
      },
    },
  },
];

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

    if (req.method === "OPTIONS") {
      res.writeHead(204, corsHeaders());
      return res.end();
    }

    // 状态检查
    if (req.method === "GET" && url.pathname === "/api/status") {
      const missing = [];
      if (!deepseekApiKey) missing.push("DEEPSEEK_API_KEY");
      return json(res, 200, {
        ok: true,
        provider: "deepseek",
        configured: missing.length === 0,
        missing,
      });
    }

    // 聊天
    if (req.method === "POST" && url.pathname === "/api/chat/new") {
      const session = createChatSession();
      return json(res, 200, { ok: true, ...session });
    }

    if (req.method === "POST" && url.pathname === "/api/chat/send") {
      const { session_id: sessionId, message, current_url: currentUrl = "" } =
        await readJson(req);
      const result = await processChatMessage(sessionId, message, currentUrl);
      return json(res, 200, { ok: true, ...result });
    }

    if (req.method === "POST" && url.pathname === "/api/chat/history") {
      const { session_id: sessionId } = await readJson(req);
      const session = chatSessions.get(String(sessionId || ""));
      if (!session) return json(res, 200, { messages: [] });
      return json(res, 200, {
        messages: session.messages.filter(
          (msg) =>
            msg.role === "user" || (msg.role === "assistant" && msg.content),
        ),
      });
    }

    // 工具调用（供外部语音系统使用）
    if (req.method === "POST" && url.pathname.startsWith("/api/tools/")) {
      const name = decodeURIComponent(url.pathname.slice("/api/tools/".length));
      const args = await readJson(req);
      const result = await executeTool(name, args);
      return json(res, 200, { ok: true, result: limitToolResult(result) });
    }

    // 静态文件
    if (req.method === "GET") {
      return serveStatic(url.pathname, res);
    }

    return json(res, 404, { error: "Not found" });
  } catch (error) {
    console.error(error);
    return json(res, error.statusCode || 500, {
      error: error.message || "Unexpected server error",
      details: error.details || undefined,
    });
  }
});

// ── 聊天 ──

function createChatSession() {
  const sessionId = crypto.randomUUID();
  chatSessions.set(sessionId, {
    sessionId,
    messages: [],
    createdAt: Date.now(),
  });
  cleanupChatSessions();
  return { session_id: sessionId };
}

function buildChatSystemPrompt(currentUrl) {
  const urlHint = currentUrl
    ? `\n用户当前浏览的页面是：${currentUrl}。如果用户说"这个文档""当前页面""这场会议"等，应该优先尝试使用这个 URL。`
    : "";
  return [
    "你是飞书工作上下文助手，用中文简洁回答，最多三到四段。",
    "你可以调用以下只读飞书工具来获取信息：",
    "- find_minutes: 按关键词、日期搜索飞书妙记",
    "- open_minute: 读取指定妙记的总结、待办、逐字稿",
    "- search_minute_transcript: 在已加载的妙记逐字稿中搜索具体内容",
    "- search_documents: 按标题或内容搜索飞书文档",
    "- read_document: 读取飞书文档正文",
    "- review_recent_activity: 汇总用户近期飞书工作（聊天、文档、妙记）。my_work 模式侧重用户本人做了什么，group_summary 模式按群归纳讨论。",
    "规则：",
    "- 不要猜测没有证据的信息，必须通过工具获取",
    "- 调用工具前先简短告知用户正在查询",
    "- 根据工具返回的实际内容回答，不要编造",
    "- 如果工具返回了错误，如实告知用户哪个部分暂时不可用",
    `- 询问"最近做了什么""本周工作"时直接用 review_recent_activity mode=my_work${urlHint}`,
  ].join("\n");
}

async function processChatMessage(sessionId, message, currentUrl) {
  const sid = String(sessionId || "");
  if (!sid) throw httpError(400, "缺少 session_id。");
  const text = String(message || "").trim();
  if (!text) throw httpError(400, "请输入问题。");

  let session = chatSessions.get(sid);
  if (!session) {
    session = { sessionId: sid, messages: [], createdAt: Date.now() };
    chatSessions.set(sid, session);
  }
  session.lastActive = Date.now();

  session.messages = session.messages.filter((msg) => msg.role !== "system");
  session.messages.unshift({
    role: "system",
    content: buildChatSystemPrompt(String(currentUrl || "")),
  });
  session.messages.push({ role: "user", content: text });

  const model = process.env.DEEPSEEK_MODEL || "deepseek-chat";
  const madeCalls = [];
  let answer = "";

  for (let turn = 0; turn < 5; turn += 1) {
    const payload = await chatCompletion({
      model,
      messages: session.messages,
      tools,
      temperature: 0.1,
      maxTokens: 2048,
      apiKey: deepseekApiKey,
    });

    const reply = extractReply(payload);

    if (reply.toolCalls.length) {
      session.messages.push({
        role: "assistant",
        content: reply.content || null,
        tool_calls: reply.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments),
          },
        })),
      });

      for (const call of reply.toolCalls) {
        let toolResult;
        try {
          toolResult = await executeTool(call.name, call.arguments);
        } catch (error) {
          toolResult = {
            error: true,
            message: error.message,
            hint: error.details?.error?.hint || "",
            fix:
              error.details?.error?.hint
                ? `请用户在终端运行：${error.details.error.hint.replace(/`/g, "")}`
                : "",
          };
        }
        madeCalls.push({ name: call.name, ok: !toolResult.error });
        session.messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify(
            toolResult.error ? toolResult : limitToolResult(toolResult),
          ),
        });
      }
      continue;
    }

    answer = reply.content || "";
    session.messages.push({ role: "assistant", content: answer });
    break;
  }

  if (!answer) {
    answer = "查询完成，但未能生成回答。请重新描述你的问题。";
    session.messages.push({ role: "assistant", content: answer });
  }

  const systemMsg = session.messages.find((msg) => msg.role === "system");
  const rest = session.messages
    .filter((msg) => msg.role !== "system")
    .slice(-20);
  session.messages = systemMsg ? [systemMsg, ...rest] : rest;

  return { session_id: sid, answer, tool_calls_made: madeCalls };
}

function cleanupChatSessions() {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const [id, session] of chatSessions) {
    if (
      session.createdAt < cutoff &&
      (!session.lastActive || session.lastActive < cutoff)
    ) {
      chatSessions.delete(id);
    }
  }
}

// ── 工具执行 ──

async function executeTool(name, args) {
  switch (name) {
    case "find_minutes":
      return findMinutes(args);
    case "open_minute":
      return openMinute(args);
    case "search_minute_transcript":
      return searchLoadedMinute(args);
    case "search_documents":
      return searchDocuments(args);
    case "read_document":
      return readDocument(args);
    case "review_recent_activity":
      return reviewRecentActivity(args);
    default:
      throw httpError(404, `Unknown tool: ${name}`);
  }
}

async function reviewRecentActivity({ days = 7, mode = "my_work" } = {}) {
  const lookbackDays = Math.max(1, Math.min(Number(days) || 7, 30));
  if (!["my_work", "group_summary"].includes(mode)) {
    throw httpError(400, "mode must be my_work or group_summary.");
  }
  const range = shanghaiDateRange(lookbackDays);
  const auth = await runLark(["auth", "status"]);
  const openId = auth?.identities?.user?.openId || auth?.openId || "";
  if (!openId)
    throw httpError(409, "Could not determine the authorized user.");
  const warnings = [];
  const tolerate = async (operation, label, fallback) => {
    try {
      return await operation();
    } catch (firstError) {
      try {
        return await operation();
      } catch (error) {
        warnings.push(`${label}: ${error.message || firstError.message}`);
        return fallback;
      }
    }
  };

  const messageArgs = [
    "im",
    "+messages-search",
    "--query=",
    `--start=${range.start}`,
    `--end=${range.end}`,
    "--page-size=50",
    "--page-limit=10",
    "--no-reactions",
    "--format=json",
  ];
  if (mode === "my_work") messageArgs.push(`--sender=${openId}`);
  else {
    messageArgs.push("--chat-type=group", "--exclude-sender-type=bot");
  }

  const [messagesPayload, chatsPayload, documents, ownedMinutes, joinedMinutes] =
    await Promise.all([
      tolerate(
        () => runLark(messageArgs),
        "聊天记录暂时不可用",
        { data: { messages: [] } },
      ),
      tolerate(
        () =>
          runLark([
            "im",
            "+chat-list",
            "--as=user",
            "--types=p2p",
            "--types=group",
            "--sort-type=ByActiveTimeDesc",
            "--page-size=100",
            "--format=json",
          ]),
        "群名称暂时不可用",
        { data: { chats: [] } },
      ),
      mode === "my_work"
        ? tolerate(
            () => searchRecentDocuments(lookbackDays),
            "近期文档暂时不可用",
            { items: [] },
          )
        : { items: [] },
      mode === "my_work"
        ? tolerate(
            () =>
              runLark([
                "minutes",
                "+search",
                `--start=${range.startDate}`,
                `--end=${range.endDate}`,
                "--owner-ids=me",
                "--page-size=30",
                "--format=json",
              ]),
            "我拥有的妙记暂时不可用",
            { data: { items: [] } },
          )
        : { data: { items: [] } },
      mode === "my_work"
        ? tolerate(
            () =>
              runLark([
                "minutes",
                "+search",
                `--start=${range.startDate}`,
                `--end=${range.endDate}`,
                "--participant-ids=me",
                "--page-size=30",
                "--format=json",
              ]),
            "我参与的妙记暂时不可用",
            { data: { items: [] } },
          )
        : { data: { items: [] } },
    ]);

  const chats = normalizeChats(chatsPayload);
  const messages = normalizeMessages(messagesPayload);
  const grouped = groupMessages(messages, chats, {
    maxGroups: mode === "group_summary" ? 25 : 12,
    maxMessages: mode === "group_summary" ? 3 : 6,
    maxContent: mode === "group_summary" ? 200 : 320,
  });
  const minuteItems = [
    ...(ownedMinutes?.data?.items || []),
    ...(joinedMinutes?.data?.items || []),
  ];
  const uniqueMinutes = [
    ...new Map(minuteItems.map((item) => [item.token, item])).values(),
  ];

  return {
    mode,
    period: range,
    user: auth?.identities?.user?.userName || "",
    evidence: {
      chats: grouped,
      edited_documents:
        mode === "my_work"
          ? documents.items.slice(0, 25).map((item) => ({
              title: item.title,
              type: item.type,
              url: item.url,
              owner: item.owner,
              updated_at: item.updated_at,
            }))
          : [],
      minutes:
        mode === "my_work" ? compactMinuteItems(uniqueMinutes, 20) : [],
    },
    counts: {
      messages: messages.length,
      chats: grouped.length,
      edited_documents: mode === "my_work" ? documents.items.length : 0,
      minutes: mode === "my_work" ? uniqueMinutes.length : 0,
    },
    warnings,
    instruction:
      mode === "my_work"
        ? "Summarize the user's work by topic. Distinguish completed work, coordination, decisions, deliverables, and pending items. Do not treat every viewed document as work; prioritize edited documents and messages sent by the user."
        : "Summarize each active group by topic, important conclusions, risks, and action items. Merge low-signal groups and ignore automated notifications.",
  };
}

async function searchRecentDocuments(days) {
  const items = [];
  let pageToken = "";
  for (let page = 0; page < 3; page += 1) {
    const args = [
      "drive",
      "+search",
      "--query=",
      `--edited-since=${days}d`,
      "--sort=edit_time",
      "--page-size=20",
      "--format=json",
    ];
    if (pageToken) args.push(`--page-token=${pageToken}`);
    const payload = await runLark(args);
    const normalized = normalizeDocumentSearch(payload);
    items.push(...normalized.items);
    pageToken = payload?.data?.page_token || "";
    if (!normalized.has_more || !pageToken) break;
  }
  return { items };
}

function shanghaiDateRange(days) {
  const now = new Date();
  const shanghaiNow = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const endDate = shanghaiNow.toISOString().slice(0, 10);
  const start = new Date(shanghaiNow);
  start.setUTCDate(start.getUTCDate() - days + 1);
  const startDate = start.toISOString().slice(0, 10);
  return {
    days,
    startDate,
    endDate,
    start: `${startDate}T00:00:00+08:00`,
    end: `${endDate}T23:59:59+08:00`,
  };
}

async function searchDocuments({ query = "", limit = 5 } = {}) {
  const trimmed = String(query || "").trim();
  if (!trimmed) throw httpError(400, "Provide a document search query.");
  const pageSize = Math.max(1, Math.min(Number(limit) || 5, 10));
  const payload = await runLark([
    "drive",
    "+search",
    "--query",
    trimmed,
    "--page-size",
    String(pageSize),
    "--format",
    "json",
  ]);
  const normalized = normalizeDocumentSearch(payload);
  return {
    query: trimmed,
    count: normalized.items.length,
    total: normalized.total,
    has_more: normalized.has_more,
    items: normalized.items.slice(0, pageSize),
    next_step:
      normalized.items.length > 0
        ? "Choose the best matching URL and call read_document."
        : "Try a shorter title, a person's name, or a broader keyword.",
  };
}

async function readDocument({ document, query = "", limit = 5 } = {}) {
  const documentRef = String(document || "").trim();
  if (!documentRef) {
    throw httpError(400, "Provide a Feishu document URL or token.");
  }
  const payload = await runLark([
    "docs",
    "+fetch",
    "--api-version",
    "v2",
    "--doc",
    documentRef,
    "--format",
    "json",
  ]);
  const parsed = extractDocument(payload, documentRef);
  const maxMatches = Math.max(1, Math.min(Number(limit) || 5, 8));
  const matches = findDocumentExcerpts(parsed.text, query, maxMatches);
  return {
    document: documentRef,
    document_id: parsed.document_id,
    revision_id: parsed.revision_id,
    title: parsed.title,
    query: String(query || "").trim(),
    characters: parsed.text.length,
    matches,
    summary: query
      ? null
      : summarizeDocumentText(parsed.text, parsed.title),
    message:
      matches.length > 0
        ? "Answer using these document excerpts as evidence."
        : "No matching text was found. Try a broader query or inspect another document.",
  };
}

async function findMinutes({
  query = "",
  start = "",
  end = "",
  relationship = "all",
} = {}) {
  if (!query && !start && !end && !relationship) {
    throw httpError(400, "At least one search filter is required.");
  }

  const base = ["minutes", "+search", "--format", "json", "--page-size", "30"];
  if (query) base.push("--query", String(query));
  if (start) base.push("--start", String(start));
  if (end) base.push("--end", String(end));

  const searches = [];
  if (relationship === "owned" || relationship === "all") {
    searches.push(runLark([...base, "--owner-ids", "me"]));
  }
  if (relationship === "participated" || relationship === "all") {
    searches.push(runLark([...base, "--participant-ids", "me"]));
  }
  if (!searches.length) {
    throw httpError(400, "relationship must be owned, participated, or all.");
  }

  const payloads = await Promise.all(searches);
  const combined = payloads.flatMap(
    (payload) => normalizeSearchResults(payload).items,
  );
  const unique = [
    ...new Map(
      combined.map((item) => [item.token || item.url || item.title, item]),
    ).values(),
  ];
  return {
    count: unique.length,
    items: unique.slice(0, 30),
    note:
      unique.length === 30
        ? "Showing the first 30 unique results."
        : undefined,
  };
}

async function openMinute({ minute } = {}) {
  const token = extractMinuteToken(minute);
  if (!token) {
    throw httpError(
      400,
      "Provide a valid Feishu Minutes URL or minute_token.",
    );
  }

  console.log(`[open_minute] token=${token}`);

  await fs.mkdir(artifactDir, { recursive: true });
  const [metadata, notes] = await Promise.all([
    runLark([
      "minutes",
      "minutes",
      "get",
      "--params",
      JSON.stringify({ minute_token: token }),
    ]).catch((error) => {
      console.error(`[open_minute] metadata failed:`, error.message);
      return { warning: error.message };
    }),
    runLark([
      "vc",
      "+notes",
      "--minute-tokens",
      token,
      "--output-dir",
      artifactDirRelative,
      "--overwrite",
      "--format",
      "json",
    ]).catch((error) => {
      console.error(`[open_minute] notes failed:`, error.message);
      throw error;
    }),
  ]);

  const transcript = await readTranscript(notes, __dirname);
  const chunks = chunkTranscript(transcript.text);
  const artifacts = compactArtifacts(notes);
  loadedMinutes.set(token, {
    token,
    metadata,
    artifacts,
    transcriptPath: transcript.path,
    chunks,
    loadedAt: Date.now(),
  });

  return {
    minute_token: token,
    metadata,
    artifacts,
    transcript: {
      available: chunks.length > 0,
      characters: transcript.text.length,
      chunks: chunks.length,
      preview: chunks[0]?.text.slice(0, 1_500) || "",
    },
    next_step:
      chunks.length > 0
        ? "Use search_minute_transcript for detailed questions."
        : "No transcript file was returned; answer only from the available artifacts.",
  };
}

function searchLoadedMinute({ minute_token, query, limit = 5 } = {}) {
  const token = extractMinuteToken(minute_token);
  const loaded = loadedMinutes.get(token);
  if (!loaded) {
    throw httpError(
      409,
      "This Minute is not loaded. Call open_minute first.",
    );
  }
  const matches = searchTranscript(
    loaded.chunks,
    query,
    Math.max(1, Math.min(Number(limit) || 5, 8)),
  );
  return {
    minute_token: token,
    query,
    matches: matches.map(({ index, text, score }) => ({
      chunk: index,
      score,
      text,
    })),
    message:
      matches.length > 0
        ? "Use these transcript excerpts as evidence in the answer."
        : "No direct transcript matches were found. Try names, synonyms, or a broader query.",
  };
}

// ── lark-cli ──

function runLark(args) {
  const windowsCliEntry =
    process.platform === "win32" && process.env.APPDATA
      ? path.join(
          process.env.APPDATA,
          "npm",
          "node_modules",
          "@larksuite",
          "cli",
          "scripts",
          "run.js",
        )
      : "";
  const command = windowsCliEntry ? process.execPath : "lark-cli";
  const commandArgs = windowsCliEntry ? [windowsCliEntry, ...args] : args;
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd: __dirname,
      windowsHide: true,
      shell: false,
      env: process.env,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(httpError(504, "lark-cli timed out."));
    }, 90_000);

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(
        httpError(
          503,
          `Could not start lark-cli. Confirm it is installed: ${error.message}`,
        ),
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const payload = safeJsonParse(stdout);
      if (code === 0 && payload !== null) return resolve(payload);
      const details = safeJsonParse(stderr) || safeJsonParse(stdout);
      reject(
        httpError(
          code === 10 ? 409 : 502,
          extractLarkError(details, stderr || stdout, code),
          details,
        ),
      );
    });
  });
}

function extractLarkError(details, fallback, code) {
  return (
    details?.error?.message ||
    details?.message ||
    String(fallback || "").trim() ||
    `lark-cli exited with code ${code}`
  );
}

// ── 静态文件 ──

async function serveStatic(urlPath, res) {
  const relative =
    urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const resolved = path.resolve(publicDir, relative);
  if (!resolved.startsWith(publicDir))
    return json(res, 403, { error: "Forbidden" });
  try {
    const data = await fs.readFile(resolved);
    res.writeHead(200, {
      "Content-Type": contentType(resolved),
      "Cache-Control": "no-store",
    });
    res.end(data);
  } catch {
    json(res, 404, { error: "Not found" });
  }
}

// ── 工具函数 ──

async function readText(req, maxBytes = 100_000) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw httpError(413, "Request body is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJson(req) {
  const text = await readText(req);
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw httpError(400, "Invalid JSON request body.");
  }
}

function json(res, status, body) {
  res.writeHead(status, {
    ...corsHeaders(),
    "Content-Type": "application/json; charset=utf-8",
  });
  res.end(JSON.stringify(body));
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

function contentType(file) {
  return (
    {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
    }[path.extname(file).toLowerCase()] || "application/octet-stream"
  );
}

function httpError(statusCode, message, details) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.details = details;
  return error;
}

async function loadEnv(file) {
  try {
    const text = await fs.readFile(file, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const separator = trimmed.indexOf("=");
      if (separator < 1) continue;
      const key = trimmed.slice(0, separator).trim();
      let value = trimmed.slice(separator + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = value;
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

server.listen(port, () => {
  console.log(`飞书工作助手运行于 http://localhost:${port}`);
});
