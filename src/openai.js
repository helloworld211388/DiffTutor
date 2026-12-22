const { tr } = require("./i18n");
const { postJson } = require("./http");

function responsesEndpoint(baseUrl) {
  const normalized = baseUrl.replace(/\/+$/, "");
  return normalized.endsWith("/responses") ? normalized : `${normalized}/responses`;
}

function extractResponseText(body) {
  if (typeof body?.output_text === "string" && body.output_text.trim()) {
    return body.output_text.trim();
  }

  const chunks = [];
  for (const item of Array.isArray(body?.output) ? body.output : []) {
    for (const content of Array.isArray(item?.content) ? item.content : []) {
      if (
        (content?.type === "output_text" || content?.type === "text") &&
        typeof content.text === "string"
      ) {
        chunks.push(content.text);
      }
    }
  }
  return chunks.join("\n").trim();
}

function parseExplanationSections(text) {
  const normalized = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  let parsed;
  try {
    parsed = JSON.parse(normalized);
  } catch {
    throw new Error("The model response was not a valid two-section explanation.");
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    Object.keys(parsed).sort().join(",") !== "how_it_is_written,what_it_does"
  ) {
    throw new Error("The model response did not contain exactly two explanation sections.");
  }

  const whatItDoes = parsed?.what_it_does;
  const howItIsWritten = parsed?.how_it_is_written;
  if (
    !whatItDoes ||
    typeof whatItDoes !== "object" ||
    !Array.isArray(whatItDoes.points) ||
    whatItDoes.points.length === 0 ||
    whatItDoes.points.some((point) => typeof point !== "string" || !point.trim()) ||
    (typeof whatItDoes.flow !== "string" && whatItDoes.flow !== null) ||
    !howItIsWritten ||
    typeof howItIsWritten !== "object" ||
    !Array.isArray(howItIsWritten.points) ||
    howItIsWritten.points.length === 0 ||
    howItIsWritten.points.some((point) => typeof point !== "string" || !point.trim())
  ) {
    throw new Error("The model response did not contain both explanation sections.");
  }

  return {
    whatItDoes: {
      points: whatItDoes.points.map((point) => point.trim()),
      flow: whatItDoes.flow?.trim() || "",
    },
    howItIsWritten: {
      points: howItIsWritten.points.map((point) => point.trim()),
    },
  };
}

function buildRequestPayload(options) {
  const contextLabel = options.fileContextKind === "full"
    ? "Complete modified file"
    : "Selected context from the modified file";
  const contextSection = options.fileContext
    ? ["", `${contextLabel}:`, options.fileContext]
    : [];

  return {
    model: options.model,
    instructions: [
      "You teach one Git diff hunk to a reader.",
      `Write in ${options.outputLanguage}.`,
      "Return JSON only, with exactly two top-level fields: what_it_does and how_it_is_written.",
      "what_it_does must be an object with points (an array of concise strings) and flow (a string or null).",
      "how_it_is_written must be an object with points (an array of concise strings).",
      "Do not add any other fields, headings, preface, conclusion, risk analysis, or speculation.",
      "For what_it_does: explain the code's logic as bullet-sized points. For a substantial hunk, the first point gives a brief overview of the overall structure or flow, followed by important details. For a short hunk, explain the details directly.",
      "Set flow only when a flow genuinely makes the logic easier to understand. It must be one short plain-text chain using arrows, for example: receive input → validate → produce result. Otherwise set flow to null.",
      "For how_it_is_written: teach the language and coding techniques to someone who has just started learning this programming language. Explain why the code is written this way and the syntax features it uses. Do not explain every line; select the meaningful syntax and patterns present in the hunk.",
      "The modified-file context helps you understand surrounding code, but the diff hunk is the source of truth for what changed. Keep the explanation centered on that hunk.",
      "Do not invent repository context that is absent from the supplied code.",
    ].join(" "),
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text: [
              `File: ${options.filePath}`,
              `Language: ${options.languageId}`,
              ...contextSection,
              "",
              "Diff hunk:",
              options.diff,
            ].join("\n"),
          },
        ],
      },
    ],
    reasoning: {
      effort: options.reasoningEffort,
    },
    max_output_tokens: 1800,
    stream: false,
  };
}

async function requestText(options, payload) {
  const body = await postJson(options, responsesEndpoint(options.baseUrl), payload);
  const text = extractResponseText(body);
  if (!text || (body.status && body.status !== "completed")) {
    throw new Error(tr("incompleteApi"));
  }
  return text;
}

async function explainDiff(options) {
  return parseExplanationSections(await requestText(options, buildRequestPayload(options)));
}

async function generateApi(options) {
  return requestText(options, {
    model: options.model,
    input: options.prompt,
    ...(options.effort && { reasoning: { effort: options.effort } }),
    text: { format: { type: "json_schema", name: "diff_tutor", strict: true, schema: options.schema } },
    store: false,
    stream: false,
  });
}

module.exports = {
  buildRequestPayload,
  explainDiff,
  generateApi,
  extractResponseText,
  parseExplanationSections,
  responsesEndpoint,
};
