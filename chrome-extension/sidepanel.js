const API_BASE = "http://localhost:3000";

const $ = (sel) => document.querySelector(sel);

const elements = {
  messages: $("#chatMessages"),
  input: $("#chatInput"),
  send: $("#sendButton"),
  status: $("#statusBadge"),
  contextBar: $("#contextBar"),
  contextLabel: $("#contextLabel"),
  newChat: $("#newChatButton"),
  quickChips: $("#quickChips"),
};

let sessionId = "";
let currentUrl = "";
let currentTitle = "";

elements.send.addEventListener("click", submitMessage);
elements.input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    submitMessage();
  }
});
elements.newChat.addEventListener("click", startNewSession);
elements.quickChips.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-msg]");
  if (!btn) return;
  elements.input.value = btn.dataset.msg;
  submitMessage();
});

elements.input.addEventListener("input", () => {
  elements.input.style.height = "auto";
  elements.input.style.height =
    Math.min(elements.input.scrollHeight, 120) + "px";
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "tab-updated") {
    currentUrl = msg.url || "";
    currentTitle = msg.title || "";
    updateContextBar();
  }
});

initialize();

async function initialize() {
  try {
    const res = await fetch(`${API_BASE}/api/status`);
    if (!res.ok) throw new Error("服务不可用");
    setStatus("connected", "准备就绪");
    elements.send.disabled = false;
  } catch {
    setStatus("error", "服务未启动");
    return;
  }

  try {
    const tab = await chrome.runtime.sendMessage({ type: "get-current-tab" });
    if (tab?.url) {
      currentUrl = tab.url;
      currentTitle = tab.title || "";
      updateContextBar();
    }
  } catch { /* background 可能未就绪 */ }

  await startNewSession();
}

async function startNewSession() {
  try {
    const res = await fetch(`${API_BASE}/api/chat/new`, { method: "POST" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    sessionId = data.session_id;
    elements.messages.innerHTML = `
      <div class="welcome">
        <div class="welcome-icon">&#9997;</div>
        <p>新对话已开始</p>
        <p class="hint">输入问题，查询飞书工作内容</p>
      </div>`;
  } catch {
    setStatus("error", "无法创建会话");
  }
}

async function submitMessage() {
  const text = elements.input.value.trim();
  if (!text || elements.send.disabled) return;

  elements.send.disabled = true;
  elements.input.value = "";
  elements.input.style.height = "auto";

  appendBubble("user", text);
  const loadingBubble = appendBubble("loading");

  try {
    const res = await fetch(`${API_BASE}/api/chat/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id: sessionId,
        message: text,
        current_url: currentUrl,
      }),
    });
    const data = await res.json();

    removeBubble(loadingBubble);
    if (!res.ok) throw new Error(data.error || "请求失败");

    appendBubble("assistant", data.answer);

    if (data.tool_calls_made?.length) {
      const names = data.tool_calls_made
        .map((c) => (c.ok ? c.name : `${c.name}(失败)`))
        .join("、");
      appendMeta(`已查询：${names}`);
    }
  } catch (err) {
    removeBubble(loadingBubble);
    appendBubble("assistant", `出错了：${err.message}`);
  } finally {
    elements.send.disabled = false;
    elements.input.focus();
  }
}

function appendBubble(role, text) {
  const welcome = elements.messages.querySelector(".welcome");
  if (welcome) welcome.remove();

  const bubble = document.createElement("div");
  bubble.className = `message ${role}`;

  if (role === "loading") {
    bubble.innerHTML =
      '<div class="typing-dots"><span></span><span></span><span></span></div>';
  } else {
    bubble.textContent = text;
  }

  elements.messages.appendChild(bubble);
  elements.messages.scrollTop = elements.messages.scrollHeight;
  return bubble;
}

function appendMeta(text) {
  const el = document.createElement("div");
  el.className = "message meta";
  el.textContent = text;
  elements.messages.appendChild(el);
  elements.messages.scrollTop = elements.messages.scrollHeight;
}

function removeBubble(bubble) {
  if (bubble) bubble.remove();
}

function updateContextBar() {
  const isFeishu = /larkoffice\.com|feishu\.cn/i.test(currentUrl);
  if (isFeishu && currentUrl) {
    const label = currentTitle
      ? `当前页面：${currentTitle}`
      : `当前页面：${currentUrl}`;
    elements.contextLabel.textContent =
      label.length > 60 ? label.slice(0, 57) + "…" : label;
    elements.contextBar.classList.remove("hidden");
  } else {
    elements.contextBar.classList.add("hidden");
  }
}

function setStatus(state, label) {
  elements.status.className = `badge ${state}`;
  elements.status.querySelector("strong").textContent = label;
}
