chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

chrome.action.onClicked.addListener(async (tab) => {
  if (tab?.windowId) {
    await chrome.sidePanel.open({ windowId: tab.windowId });
    notifySidePanel(tab);
  }
});

// 标签页切换时通知侧边栏
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    notifySidePanel(tab);
  } catch { /* tab may not be accessible */ }
});

// 页面加载完成时通知侧边栏
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && tab.active) {
    notifySidePanel(tab);
  }
});

// 侧边栏主动请求当前标签页信息
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "get-current-tab") {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (tab) {
        sendResponse({
          url: tab.url || "",
          title: tab.title || "",
          isFeishu: /larkoffice\.com|feishu\.cn/i.test(tab.url || ""),
        });
      } else {
        sendResponse({ url: "", title: "", isFeishu: false });
      }
    });
    return true; // 保持消息通道开启以支持异步 sendResponse
  }
});

function notifySidePanel(tab) {
  if (!tab?.url) return;
  chrome.runtime
    .sendMessage({
      type: "tab-updated",
      url: tab.url,
      title: tab.title || "",
      isFeishu: /larkoffice\.com|feishu\.cn/i.test(tab.url),
    })
    .catch(() => {}); // 侧边栏可能未打开
}
