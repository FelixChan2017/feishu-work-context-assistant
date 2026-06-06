const ENTITY_MAP = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};

export function normalizeDocumentSearch(payload) {
  const data = payload?.data || payload || {};
  const results = Array.isArray(data.results) ? data.results : [];
  return {
    total: Number(data.total ?? results.length),
    has_more: Boolean(data.has_more),
    items: results.map((item) => {
      const meta = item.result_meta || {};
      return {
        title: stripMarkup(item.title_highlighted || meta.title || ""),
        summary: stripMarkup(item.summary_highlighted || ""),
        type: meta.doc_types || item.entity_type || "",
        url: meta.url || "",
        token: meta.token || "",
        owner: meta.owner_name || "",
        updated_at: meta.update_time_iso || "",
        last_opened_at: meta.last_open_time_iso || "",
      };
    }),
  };
}

export function extractDocument(payload, documentRef = "") {
  const document = payload?.data?.document || payload?.document || {};
  const text = documentMarkupToText(document.content || "");
  const title = text.split("\n").find(Boolean) || "";
  return {
    document: documentRef,
    document_id: document.document_id || "",
    revision_id: document.revision_id,
    title,
    text,
  };
}

export function documentMarkupToText(markup) {
  return decodeEntities(
    String(markup || "")
      .replace(/<img\b[^>]*\bname="([^"]+)"[^>]*\/?>/gi, "\n\n[图片：$1]\n\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|tr|h[1-6]|title|blockquote)>/gi, "\n\n")
      .replace(/<\/li>/gi, "\n")
      .replace(/<\/(?:td|th)>/gi, "\t")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\t{2,}/g, "\t")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function isDocumentSummaryRequest(command) {
  const text = String(command || "").trim();
  return /总结|概括|梳理|摘要|主要内容|核心内容|重点|说了什么|讲了什么|内容是什么|介绍了什么/.test(
    text,
  );
}

export function summarizeDocumentText(text, title = "") {
  const paragraphs = String(text || "")
    .split(/\n{2,}/)
    .flatMap((item) => item.split(/\n+/))
    .map((item) => item.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .filter((item) => item !== title && !/^\[图片：/.test(item));

  const sections = [];
  let current = { heading: "", paragraphs: [] };
  for (const paragraph of paragraphs) {
    if (isLikelyHeading(paragraph)) {
      if (current.paragraphs.length) sections.push(current);
      current = { heading: paragraph, paragraphs: [] };
    } else {
      current.paragraphs.push(paragraph);
    }
  }
  if (current.paragraphs.length) sections.push(current);

  const keyPoints = sections
    .filter(
      (section) =>
        !/^(?:基本信息|整理说明)$/.test(section.heading) &&
        section.paragraphs.some((paragraph) => !isDocumentMetadata(paragraph)),
    )
    .map((section) => {
      const sentence = firstUsefulSentence(
        section.paragraphs.filter((item) => !isDocumentMetadata(item)).join(" "),
      );
      if (!sentence) return null;
      return {
        heading: section.heading,
        text: sentence,
      };
    })
    .filter(Boolean)
    .slice(0, 10);

  const allSentences = paragraphs
    .flatMap(splitSentences)
    .filter(
      (sentence) =>
        sentence.length >= 18 &&
        sentence.length <= 220 &&
        !isDocumentMetadata(sentence),
    );
  const core = rankSentences(allSentences, title).slice(0, 4);
  const actions = allSentences
    .filter((sentence) =>
      /建议|需要|应该|可以从|行动|步骤|选择一个|整理成|沉淀成/.test(
        sentence,
      ),
    )
    .filter((sentence, index, items) => items.indexOf(sentence) === index)
    .slice(0, 5);

  return { core, keyPoints, actions };
}

export function findDocumentExcerpts(text, query, limit = 5) {
  const chunks = chunkText(text);
  const terms = String(query || "")
    .toLowerCase()
    .split(/[\s,，。；;、]+/)
    .filter(Boolean);
  if (!terms.length) {
    return chunks.slice(0, limit).map((text, index) => ({
      index,
      score: 0,
      text,
    }));
  }

  return chunks
    .map((chunk, index) => {
      const lower = chunk.toLowerCase();
      const score = terms.reduce(
        (total, term) => total + (lower.includes(term) ? 1 : 0),
        0,
      );
      return { index, score, text: chunk };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit);
}

function chunkText(text, maxChars = 2_200) {
  const paragraphs = String(text || "")
    .split(/\n{2,}/)
    .map((item) => item.trim())
    .filter(Boolean);
  const chunks = [];
  let current = "";
  for (const paragraph of paragraphs) {
    if (current && current.length + paragraph.length + 2 > maxChars) {
      chunks.push(current);
      current = "";
    }
    current += `${current ? "\n\n" : ""}${paragraph}`;
  }
  if (current) chunks.push(current);
  return chunks;
}

function isLikelyHeading(value) {
  return (
    value.length <= 42 &&
    !/[。！？；：,.!?;:]$/.test(value) &&
    !/^https?:\/\//i.test(value) &&
    (/^(?:[一二三四五六七八九十]+、|第[一二三四五六七八九十\d]+|核心|基本|可落地|总结|Q&A)/i.test(
      value,
    ) ||
      value.length <= 18)
  );
}

function firstUsefulSentence(value) {
  return (
    splitSentences(value).find(
      (sentence) => sentence.length >= 18 && !/^https?:\/\//i.test(sentence),
    ) || ""
  );
}

function isDocumentMetadata(value) {
  return /^(?:分享主题|分享嘉宾|分享时间|回放链接|整理说明)[:：]/.test(value);
}

function splitSentences(value) {
  return String(value || "")
    .split(/(?<=[。！？!?；;])\s*/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function rankSentences(sentences, title) {
  const terms = String(title || "")
    .toLowerCase()
    .split(/[\s：:、，,的]+/)
    .filter((term) => term.length >= 2);
  return sentences
    .map((sentence, index) => {
      let score = Math.max(0, 5 - index / 8);
      score += terms.reduce(
        (total, term) =>
          total + (sentence.toLowerCase().includes(term) ? 2 : 0),
        0,
      );
      if (/核心|关键|重点|价值|意义|未来|不是|而是/.test(sentence)) score += 3;
      return { sentence, index, score };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .filter(
      (item, index, items) =>
        items.findIndex(
          (other) =>
            other.sentence === item.sentence ||
            other.sentence.includes(item.sentence) ||
            item.sentence.includes(other.sentence),
        ) === index,
    )
    .map((item) => item.sentence);
}

function stripMarkup(value) {
  return decodeEntities(String(value || "").replace(/<[^>]+>/g, "")).trim();
}

function decodeEntities(value) {
  return value.replace(
    /&(#x[\da-f]+|#\d+|amp|apos|gt|lt|nbsp|quot);/gi,
    (match, entity) => {
      const normalized = entity.toLowerCase();
      if (normalized.startsWith("#x")) {
        return String.fromCodePoint(Number.parseInt(normalized.slice(2), 16));
      }
      if (normalized.startsWith("#")) {
        return String.fromCodePoint(Number.parseInt(normalized.slice(1), 10));
      }
      return ENTITY_MAP[normalized] ?? match;
    },
  );
}
