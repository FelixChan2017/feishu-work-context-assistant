import fs from "node:fs/promises";
import path from "node:path";

const MAX_TOOL_TEXT = 24_000;
const DEFAULT_CHUNK_SIZE = 2_400;
const DEFAULT_CHUNK_OVERLAP = 300;

export function extractMinuteToken(value) {
  const text = String(value || "").trim();
  if (!text) return "";

  try {
    const url = new URL(text);
    const match = url.pathname.match(/\/minutes\/([^/?#]+)/i);
    return match ? decodeURIComponent(match[1]) : "";
  } catch {
    return /^[A-Za-z0-9_-]{8,}$/.test(text) ? text : "";
  }
}

export function safeJsonParse(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = Math.min(
      ...["{", "["]
        .map((character) => trimmed.indexOf(character))
        .filter((index) => index >= 0),
    );
    if (!Number.isFinite(start)) return null;
    try {
      return JSON.parse(trimmed.slice(start));
    } catch {
      return null;
    }
  }
}

export function normalizeSearchResults(payload) {
  const root = payload?.data || payload || {};
  const items = root.items || root.minutes || root.data?.items || [];
  return {
    items: Array.isArray(items)
      ? items.map((item) => ({
          token: item.token || item.minute_token || item.id || "",
          title: item.title || item.topic || "Untitled minute",
          url: item.url || item.minute_url || "",
          owner_id: item.owner_id || item.owner?.id || "",
          create_time: item.create_time || item.created_at || "",
          duration: item.duration || null,
        }))
      : [],
    has_more: Boolean(root.has_more),
    page_token: root.page_token || "",
    total: root.total ?? (Array.isArray(items) ? items.length : 0),
  };
}

export function findTranscriptPath(payload) {
  const paths = [];
  const visit = (value, key = "") => {
    if (!value) return;
    if (typeof value === "string") {
      if (
        key.toLowerCase().includes("transcript") &&
        /\.(txt|md|json)$/i.test(value)
      ) {
        paths.push(value);
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, key));
      return;
    }
    if (typeof value === "object") {
      Object.entries(value).forEach(([childKey, childValue]) =>
        visit(childValue, childKey),
      );
    }
  };
  visit(payload);
  return paths[0] || "";
}

export async function readTranscript(payload, cwd) {
  const transcriptPath = findTranscriptPath(payload);
  if (!transcriptPath) return { text: "", path: "" };
  const resolved = path.isAbsolute(transcriptPath)
    ? transcriptPath
    : path.resolve(cwd, transcriptPath);
  try {
    return { text: await fs.readFile(resolved, "utf8"), path: resolved };
  } catch {
    return { text: "", path: resolved };
  }
}

export function chunkTranscript(
  text,
  chunkSize = DEFAULT_CHUNK_SIZE,
  overlap = DEFAULT_CHUNK_OVERLAP,
) {
  const normalized = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const chunks = [];
  let start = 0;
  while (start < normalized.length) {
    let end = Math.min(start + chunkSize, normalized.length);
    if (end < normalized.length) {
      const boundary = Math.max(
        normalized.lastIndexOf("\n\n", end),
        normalized.lastIndexOf("\n", end),
        normalized.lastIndexOf(". ", end),
        normalized.lastIndexOf("。", end),
      );
      if (boundary > start + chunkSize * 0.55) end = boundary + 1;
    }
    chunks.push({
      index: chunks.length,
      start,
      end,
      text: normalized.slice(start, end).trim(),
    });
    if (end >= normalized.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

function queryTerms(query) {
  const lowered = String(query || "").toLowerCase();
  const latin = lowered.match(/[a-z0-9_-]{2,}/g) || [];
  const cjk = lowered.match(/[\p{Script=Han}]{2,}/gu) || [];
  return [...new Set([...latin, ...cjk])];
}

export function searchTranscript(chunks, query, limit = 5) {
  const terms = queryTerms(query);
  if (!terms.length) return chunks.slice(0, limit);

  return chunks
    .map((chunk) => {
      const haystack = chunk.text.toLowerCase();
      const score = terms.reduce((total, term) => {
        let count = 0;
        let cursor = haystack.indexOf(term);
        while (cursor >= 0) {
          count += 1;
          cursor = haystack.indexOf(term, cursor + term.length);
        }
        return total + count;
      }, 0);
      return { ...chunk, score };
    })
    .filter((chunk) => chunk.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit);
}

export function compactArtifacts(payload) {
  const root = payload?.data || payload || {};
  const notes = root.notes || root.items || [];
  const first = Array.isArray(notes) ? notes[0] || {} : notes;
  const artifacts = first.artifacts || root.artifacts || {};
  return {
    minute_token:
      first.minute_token || root.minute_token || root.token || "",
    summary: artifacts.summary || first.summary || root.summary || null,
    todos: artifacts.todos || first.todos || root.todos || null,
    chapters:
      artifacts.chapters || first.chapters || root.chapters || null,
    keywords:
      artifacts.keywords || first.keywords || root.keywords || null,
  };
}

export function limitToolResult(value, maxLength = MAX_TOOL_TEXT) {
  const text = JSON.stringify(value);
  if (text.length <= maxLength) return value;
  return {
    truncated: true,
    message:
      "The result was shortened. Use search_minute_transcript for focused retrieval.",
    preview: text.slice(0, maxLength),
  };
}
