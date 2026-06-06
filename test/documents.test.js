import test from "node:test";
import assert from "node:assert/strict";
import {
  documentMarkupToText,
  extractDocument,
  findDocumentExcerpts,
  isDocumentSummaryRequest,
  normalizeDocumentSearch,
  summarizeDocumentText,
} from "../lib/documents.js";

test("normalizeDocumentSearch removes highlight tags", () => {
  const result = normalizeDocumentSearch({
    data: {
      total: 1,
      results: [
        {
          entity_type: "DOC",
          title_highlighted: "季度<h>策略</h>",
          result_meta: {
            doc_types: "DOCX",
            token: "doc-token",
            url: "https://example/docx/doc-token",
            owner_name: "Alice",
          },
        },
      ],
    },
  });
  assert.equal(result.items[0].title, "季度策略");
  assert.equal(result.items[0].token, "doc-token");
});

test("document markup is converted into searchable text", () => {
  const text = documentMarkupToText(
    "<title>项目计划</title><p>发布日期：7月12日</p><p>风险：供应商价格</p>",
  );
  assert.match(text, /项目计划/);
  assert.match(text, /供应商价格/);

  const document = extractDocument({
    data: { document: { content: `<p>${text}</p>`, document_id: "doc-1" } },
  });
  assert.equal(document.document_id, "doc-1");
});

test("document markup keeps paragraph boundaries", () => {
  const text = documentMarkupToText(
    "<title>标题</title><h2>第一部分</h2><p>第一段。</p><p>第二段。</p>",
  );
  assert.match(text, /标题\n\n第一部分\n\n第一段。\n\n第二段。/);
});

test("document summary requests include current page wording", () => {
  assert.equal(isDocumentSummaryRequest("总结当前打开的飞书页面"), true);
  assert.equal(isDocumentSummaryRequest("这篇内容主要说了什么"), true);
  assert.equal(isDocumentSummaryRequest("查找预算数字"), false);
});

test("findDocumentExcerpts ranks matching chunks", () => {
  const text = [
    "项目将在七月发布。",
    "预算风险来自供应商价格，需要下周确认合同。",
    "团队正在准备演示。",
  ].join("\n\n");
  const matches = findDocumentExcerpts(text, "预算 供应商", 2);
  assert.equal(matches.length, 1);
  assert.match(matches[0].text, /供应商价格/);
});

test("findDocumentExcerpts returns text objects without a query", () => {
  const matches = findDocumentExcerpts("第一段。\n\n第二段。", "", 2);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].text, "第一段。\n\n第二段。");
});

test("summarizeDocumentText extracts section points and actions", () => {
  const summary = summarizeDocumentText(
    [
      "项目复盘",
      "",
      "核心观点",
      "",
      "这个项目的核心价值不是减少沟通，而是让团队共享同一套验收标准。",
      "",
      "一、后续行动",
      "",
      "建议选择一个重复任务开始，并把反馈整理成检查清单。",
    ].join("\n"),
    "项目复盘",
  );
  assert.match(summary.core.join(""), /核心价值/);
  assert.match(summary.keyPoints.map((item) => item.text).join(""), /验收标准/);
  assert.match(summary.actions.join(""), /检查清单/);
});
