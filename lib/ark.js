const ENDPOINT = "https://api.deepseek.com/v1/chat/completions";

export async function chatCompletion({
  model = "deepseek-chat",
  messages,
  tools,
  temperature = 0.1,
  maxTokens = 2048,
  apiKey,
} = {}) {
  if (!apiKey) {
    throw Object.assign(new Error("缺少 DEEPSEEK_API_KEY，请在 .env 中配置"), {
      statusCode: 500,
    });
  }
  if (!Array.isArray(messages) || !messages.length) {
    throw Object.assign(new Error("messages 不能为空"), { statusCode: 400 });
  }

  const body = { model, messages, temperature, max_tokens: maxTokens };
  if (tools?.length) {
    body.tools = tools;
    body.tool_choice = "auto";
  }

  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { raw: text };
  }

  if (!response.ok || payload.error) {
    const err = new Error(
      payload.error?.message || `API 调用失败（HTTP ${response.status}）`,
    );
    err.statusCode = 502;
    err.details = payload;
    throw err;
  }
  return payload;
}

export function extractReply(response) {
  const choice = response?.choices?.[0];
  if (!choice) {
    throw Object.assign(new Error("API 未返回有效回复"), { statusCode: 502 });
  }

  return {
    role: choice.message?.role || "assistant",
    content: choice.message?.content || "",
    toolCalls: normalizeToolCalls(choice.message?.tool_calls),
    finishReason: choice.finish_reason || "",
  };
}

function normalizeToolCalls(toolCalls) {
  if (!Array.isArray(toolCalls) || !toolCalls.length) return [];
  return toolCalls
    .filter((call) => call.type === "function" || call.function)
    .map((call) => {
      const fn = call.function || call;
      let args = {};
      try {
        args =
          typeof fn.arguments === "string"
            ? JSON.parse(fn.arguments)
            : fn.arguments || {};
      } catch {
        /* keep empty args */
      }
      return { id: call.id || "", name: fn.name || "", arguments: args };
    });
}
