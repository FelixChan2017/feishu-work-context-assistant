import VERTC, { MediaType, RoomProfileType } from "@volcengine/rtc";

const apiBase =
  window.location.protocol === "chrome-extension:"
    ? "http://localhost:3000"
    : "";

function apiUrl(pathname) {
  return `${apiBase}${pathname}`;
}

const elements = {
  start: document.querySelector("#startButton"),
  stop: document.querySelector("#stopButton"),
  screen: document.querySelector("#screenButton"),
  clear: document.querySelector("#clearButton"),
  minute: document.querySelector("#minuteInput"),
  messages: document.querySelector("#messages"),
  activity: document.querySelector("#activityLog"),
  badge: document.querySelector("#connectionBadge"),
  hint: document.querySelector("#setupHint"),
};

let engine = null;
let voiceSession = null;
let stopping = false;
let screenSharing = false;
const subtitleDrafts = new Map();
const handledToolCalls = new Set();

elements.start.addEventListener("click", startSession);
elements.stop.addEventListener("click", () => stopSession());
elements.screen.addEventListener("click", toggleScreenShare);
elements.clear.addEventListener("click", clearUi);
window.addEventListener("message", handleHostContext);

checkStatus();

function handleHostContext(event) {
  if (
    event.origin !== window.location.origin &&
    !event.origin.startsWith("chrome-extension://")
  ) {
    return;
  }
  if (event.data?.type !== "current-tab-context") return;
  const url = String(event.data.url || "");
  if (!/^https?:\/\//.test(url)) return;
  elements.minute.value = url;
  elements.minute.placeholder = event.data.title || url;
  if (engine && voiceSession) {
    sendControl(
      "ExternalTextToLLM",
      `用户当前在 Chrome 中打开的飞书页面是：${event.data.title || ""} ${url}。当用户说“这个页面”“这场会议”或“这篇文档”时，优先使用这个链接调用相应工具。`,
      1,
    );
  }
}

async function checkStatus() {
  try {
    const response = await fetch(apiUrl("/api/status"));
    const status = await response.json();
    if (!status.configured) {
      elements.start.disabled = true;
      elements.hint.textContent = `配置尚未完成：${status.missing.join("、")}`;
      setBadge("error", "等待配置");
      return;
    }
    elements.start.disabled = false;
    elements.hint.textContent =
      "配置已就绪。连接后直接说“最近我做了什么”或“今天各群聊了什么”。";
    setBadge("idle", "准备就绪");
  } catch {
    elements.start.disabled = true;
    setBadge("error", "服务不可用");
  }
}

async function startSession() {
  setControls(true);
  setBadge("connecting", "正在连接");
  addActivity("准备语音会话", "正在获取房间信息和麦克风权限。");

  try {
    voiceSession = await postJson("/api/voice/session", {});
    engine = VERTC.createEngine(voiceSession.app_id);
    addRtcListeners();

    const permissions = await VERTC.enableDevices({
      video: false,
      audio: true,
    });
    if (!permissions.audio) {
      throw new Error("没有麦克风权限，请在浏览器地址栏中允许访问麦克风。");
    }

    await engine.startAudioCapture();
    await engine.joinRoom(
      voiceSession.token,
      voiceSession.room_id,
      {
        userId: voiceSession.user_id,
        extraInfo: JSON.stringify({
          call_scene: "RTC-AIGC",
          user_name: voiceSession.user_id,
          user_id: voiceSession.user_id,
        }),
      },
      {
        isAutoPublish: true,
        isAutoSubscribeAudio: true,
        roomProfileType: RoomProfileType.chat,
      },
    );
    await postJson("/api/voice/start", {
      session_id: voiceSession.session_id,
    });

    setControls(false, true);
    setBadge("connected", "正在聆听");
    addActivity("语音会话已连接", "现在可以直接说话，并且随时打断豆包。");

    const minute = elements.minute.value.trim();
    if (minute) {
      sendControl(
        "ExternalTextToLLM",
        `用户当前打开的飞书页面是：${minute}。请判断它是妙记还是文档，并调用对应工具读取；用户稍后可能会用“这个页面”或“这场会议”指代它。`,
        1,
      );
    }
  } catch (error) {
    addActivity("连接失败", error.message, true);
    setBadge("error", "连接失败");
    await stopSession();
  }
}

function addRtcListeners() {
  engine.on(VERTC.events.onError, ({ errorCode }) => {
    addActivity("RTC 错误", `错误码：${errorCode}`, true);
  });
  engine.on(
    VERTC.events.onRoomBinaryMessageReceived,
    ({ message }) => handleBinaryMessage(message),
  );
  engine.on(VERTC.events.onUserPublishStream, ({ userId, mediaType }) => {
    if (
      userId === voiceSession?.bot_user_id &&
      (mediaType === MediaType.AUDIO ||
        mediaType === MediaType.AUDIO_AND_VIDEO)
    ) {
      addActivity("豆包已进入房间", "远端语音流已建立。");
    }
  });
  engine.on(VERTC.events.onAutoplayFailed, () => {
    addActivity(
      "浏览器阻止了自动播放",
      "请点击页面任意位置后重新开始会话。",
      true,
    );
  });
  engine.on(VERTC.events.onTrackEnded, ({ isScreen }) => {
    if (isScreen) stopScreenShare();
  });
}

async function toggleScreenShare() {
  if (screenSharing) {
    await stopScreenShare();
    return;
  }
  if (!engine || !voiceSession) return;

  elements.screen.disabled = true;
  try {
    await engine.setScreenEncoderConfig({
      width: 1280,
      height: 720,
      frameRate: 5,
      maxKbps: 1200,
      contentHint: "detail",
    });
    await engine.startScreenCapture({
      enableAudio: false,
      displaySurface: "monitor",
      systemAudio: "exclude",
      surfaceSwitching: "include",
      selfBrowserSurface: "exclude",
    });
    await engine.publishScreen(MediaType.VIDEO);
    screenSharing = true;
    elements.screen.classList.add("active");
    elements.screen.textContent = "停止共享";
    addActivity(
      "屏幕共享已开启",
      "豆包现在可以看见你选择的画面。你可以直接问“这个页面讲了什么”。",
    );
    sendControl(
      "ExternalTextToLLM",
      "用户刚刚开始共享屏幕。请简短确认你已经可以查看画面，并等待用户提问。",
      1,
    );
  } catch (error) {
    await engine.stopScreenCapture().catch(() => {});
    addActivity(
      "屏幕共享未开启",
      error?.name === "NotAllowedError"
        ? "你取消了共享，或浏览器没有获得屏幕共享权限。"
        : error.message,
      true,
    );
  } finally {
    elements.screen.disabled = !voiceSession;
  }
}

async function stopScreenShare() {
  if (!engine || !screenSharing) {
    resetScreenButton();
    return;
  }
  screenSharing = false;
  await engine.unpublishScreen(MediaType.VIDEO).catch(() => {});
  await engine.stopScreenCapture().catch(() => {});
  resetScreenButton();
  addActivity("屏幕共享已停止", "豆包不再接收你的屏幕画面。");
}

function resetScreenButton() {
  screenSharing = false;
  elements.screen.classList.remove("active");
  elements.screen.textContent = "共享屏幕";
  elements.screen.disabled = !voiceSession;
}

function handleBinaryMessage(buffer) {
  const decoded = decodeTlv(buffer);
  if (!decoded) return;
  let payload;
  try {
    payload = JSON.parse(decoded.value);
  } catch {
    return;
  }

  if (decoded.type === "subv") {
    for (const subtitle of payload.data || []) updateSubtitle(subtitle);
    return;
  }
  if (decoded.type === "conv") {
    updateAgentState(payload);
    return;
  }
  if (decoded.type === "info" && payload.event_type === "function_calling") {
    addActivity("豆包准备查询飞书", toolLabel(payload.function));
    sendControl("ExternalTextToSpeech", "请稍等，我正在查询。", 3);
    return;
  }
  if (decoded.type === "tool") {
    for (const call of payload.tool_calls || []) handleToolCall(call);
  }
}

function updateSubtitle({ text, definite, userId, paragraph }) {
  if (!text) return;
  const role = userId === voiceSession?.user_id ? "user" : "assistant";
  const key = `${role}:${paragraph ?? "current"}`;
  const existing = subtitleDrafts.get(key);

  if (existing) {
    existing.content.textContent = text;
    if (definite) {
      delete existing.element.dataset.draft;
      subtitleDrafts.delete(key);
    }
  } else {
    const entry = createMessage(role, text, !definite);
    if (!definite) subtitleDrafts.set(key, entry);
  }
  elements.messages.scrollTop = elements.messages.scrollHeight;
}

function updateAgentState(payload) {
  const code = payload?.Stage?.Code;
  if (code === 2) setBadge("connecting", "正在思考");
  else if (code === 3) setBadge("speaking", "豆包正在回答");
  else if (code === 1 || code === 5) setBadge("connected", "正在聆听");
}

async function handleToolCall(call) {
  if (!call?.id || handledToolCalls.has(call.id)) return;
  handledToolCalls.add(call.id);
  const name = call.function?.name;
  let args = {};
  try {
    args = JSON.parse(call.function?.arguments || "{}");
  } catch {
    args = {};
  }

  addActivity(toolLabel(name), summarizeArgs(args));
  try {
    const response = await fetch(
      apiUrl(`/api/tools/${encodeURIComponent(name)}`),
      {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
      },
    );
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "飞书工具调用失败。");

    await sendToolResult(call.id, payload.result);
    addActivity(`${toolLabel(name)}完成`, summarizeResult(payload.result));
  } catch (error) {
    await sendToolResult(call.id, { error: error.message });
    addActivity(`${toolLabel(name)}失败`, error.message, true);
  }
}

function sendToolResult(toolCallId, result) {
  return engine.sendUserBinaryMessage(
    voiceSession.bot_user_id,
    encodeTlv(
      "func",
      JSON.stringify({
        ToolCallID: toolCallId,
        Content: JSON.stringify(result),
      }),
    ),
  );
}

function sendControl(command, message, interruptMode) {
  if (!engine || !voiceSession) return;
  engine.sendUserBinaryMessage(
    voiceSession.bot_user_id,
    encodeTlv(
      "ctrl",
      JSON.stringify({
        Command: command,
        Message: message,
        InterruptMode: interruptMode,
      }),
    ),
  );
}

async function stopSession() {
  if (stopping) return;
  stopping = true;
  const current = voiceSession;
  try {
    if (current) {
      await postJson("/api/voice/stop", {
        session_id: current.session_id,
      }).catch(() => {});
    }
    if (engine) {
      await stopScreenShare();
      await engine.stopAudioCapture().catch(() => {});
      await engine.leaveRoom().catch(() => {});
      VERTC.destroyEngine(engine);
    }
  } finally {
    engine = null;
    voiceSession = null;
    subtitleDrafts.clear();
    handledToolCalls.clear();
    stopping = false;
    setControls(false, false);
    setBadge("idle", "准备就绪");
  }
}

function encodeTlv(type, value) {
  const typeBytes = new TextEncoder().encode(type.padEnd(4, "\0").slice(0, 4));
  const valueBytes = new TextEncoder().encode(value);
  const output = new Uint8Array(8 + valueBytes.length);
  output.set(typeBytes, 0);
  new DataView(output.buffer).setUint32(4, valueBytes.length, false);
  output.set(valueBytes, 8);
  return output.buffer;
}

function decodeTlv(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 8) return null;
  const type = new TextDecoder()
    .decode(buffer.slice(0, 4))
    .replaceAll("\0", "");
  const length = new DataView(buffer).getUint32(4, false);
  if (buffer.byteLength < 8 + length) return null;
  return {
    type,
    value: new TextDecoder().decode(buffer.slice(8, 8 + length)),
  };
}

async function postJson(url, body) {
  const response = await fetch(apiUrl(url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "请求失败。");
  return payload;
}

function createMessage(role, text, draft = false) {
  removeEmptyState();
  const element = document.createElement("div");
  element.className = `message ${role}`;
  if (draft) element.dataset.draft = "true";
  const roleElement = document.createElement("span");
  roleElement.className = "role";
  roleElement.textContent = role === "user" ? "你" : "豆包";
  const content = document.createElement("span");
  content.textContent = text;
  element.append(roleElement, content);
  elements.messages.append(element);
  return { element, content };
}

function addActivity(title, detail, isError = false) {
  elements.activity.querySelector(".muted")?.remove();
  const item = document.createElement("div");
  item.className = `activity-item${isError ? " error" : ""}`;
  const heading = document.createElement("strong");
  heading.textContent = title;
  const description = document.createElement("p");
  description.textContent = detail;
  item.append(heading, description);
  elements.activity.prepend(item);
}

function setBadge(state, label) {
  elements.badge.className = `badge ${state}`;
  elements.badge.querySelector("strong").textContent = label;
}

function setControls(busy, connected = false) {
  elements.start.disabled = busy || connected;
  elements.stop.disabled = !connected;
  elements.screen.disabled = !connected;
}

function clearUi() {
  elements.messages.innerHTML = `
    <div class="empty-state">
      <div class="orb"></div>
      <p>开始连接后，直接自然说话即可。</p>
    </div>
  `;
  elements.activity.innerHTML =
    '<p class="muted">飞书文档、妙记查询和屏幕共享状态会显示在这里。</p>';
  subtitleDrafts.clear();
}

function toolLabel(name) {
  return (
    {
      find_minutes: "正在搜索飞书妙记",
      open_minute: "正在加载妙记内容",
      search_minute_transcript: "正在检索会议逐字稿",
      search_documents: "正在搜索飞书文档",
      read_document: "正在读取飞书文档",
      review_recent_activity: "正在整理近期飞书工作",
    }[name] || `正在执行 ${name || "工具"}`
  );
}

function summarizeArgs(args) {
  const values = Object.entries(args)
    .filter(([, value]) => value !== "" && value != null)
    .map(([key, value]) => `${key}: ${String(value).slice(0, 100)}`);
  return values.join(" · ") || "无额外参数";
}

function summarizeResult(result) {
  if (result?.count != null) return `找到 ${result.count} 条结果。`;
  if (result?.minute_token) {
    const chunks = result.transcript?.chunks;
    return chunks != null
      ? `已加载妙记和 ${chunks} 个逐字稿片段。`
      : "已取得相关逐字稿证据。";
  }
  if (Array.isArray(result?.matches)) {
    return `找到 ${result.matches.length} 个相关片段。`;
  }
  return "查询完成。";
}

function removeEmptyState() {
  elements.messages.querySelector(".empty-state")?.remove();
}
