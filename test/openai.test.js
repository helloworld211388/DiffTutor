const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const {
  buildRequestPayload,
  extractResponseText,
  generateApi,
  parseExplanationSections,
  responsesEndpoint,
} = require("../src/openai");

test("includes modified-file context before the diff hunk", () => {
  const payload = buildRequestPayload({
    model: "test-model",
    outputLanguage: "Chinese",
    reasoningEffort: "low",
    filePath: "src/example.py",
    languageId: "python",
    fileContext: "def example():\n    return 1",
    fileContextKind: "full",
    diff: "@@ -1 +1 @@\n-return 0\n+return 1",
  });
  const text = payload.input[0].content[0].text;
  assert.match(text, /Complete modified file:\ndef example/);
  assert.match(text, /Diff hunk:\n@@ -1/);
  assert.ok(text.indexOf("Complete modified file:") < text.indexOf("Diff hunk:"),
    "The modified-file context must precede the diff hunk.");
});

test("builds the Responses API endpoint", () => {
  assert.equal(responsesEndpoint("http://127.0.0.1:9960/v1"), "http://127.0.0.1:9960/v1/responses");
  assert.equal(responsesEndpoint("http://example.test/v1/responses/"), "http://example.test/v1/responses");
});

test("extracts output text from Responses API items", () => {
  const body = {
    output: [
      {
        type: "message",
        content: [
          { type: "output_text", text: "First" },
          { type: "output_text", text: "Second" },
        ],
      },
    ],
  };
  assert.equal(extractResponseText(body), "First\nSecond");
});

test("parses exactly the two explanation sections", () => {
  assert.deepEqual(
    parseExplanationSections(
      '```json\n{"what_it_does":{"points":["Explains the flow"],"flow":"input → output"},"how_it_is_written":{"points":["Uses a list comprehension"]}}\n```',
    ),
    {
      whatItDoes: {
        points: ["Explains the flow"],
        flow: "input → output",
      },
      howItIsWritten: {
        points: ["Uses a list comprehension"],
      },
    },
  );
});

test("rejects incomplete explanation sections", () => {
  assert.throws(
    () => parseExplanationSections('{"what_it_does":"Only one section"}'),
    /exactly two explanation sections/,
  );
});

test("rejects extra explanation sections", () => {
  assert.throws(
    () =>
      parseExplanationSections(
        '{"what_it_does":{"points":["Logic"],"flow":null},"how_it_is_written":{"points":["Syntax"]},"risk":"Extra"}',
      ),
    /exactly two explanation sections/,
  );
});

// This test server binds only to loopback, with an ephemeral port and a
// synthetic token. No user settings, API keys or external proxy are needed.
async function mockApi(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return {
    baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
    apiKey: "SYNTHETIC", model: "demo", effort: "medium", prompt: "讲解一下",
    schema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false },
  };
}

test("explicit API sends the same schema and prompt without storing requests or embedding credentials", async t => {
  let received;
  const text = JSON.stringify({ answer: "ok" });
  const options = await mockApi(t, async (req, res) => {
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
    received = { path: req.url, auth: req.headers.authorization, body };
    res.end(JSON.stringify({ status: "completed", output: [{ content: [{ type: "output_text", text }] }] }));
  });
  assert.equal(await generateApi(options), text);
  assert.equal(received.path, "/v1/responses");
  assert.equal(received.auth, "Bearer SYNTHETIC");
  assert.doesNotMatch(received.body, /SYNTHETIC/);
  const body = JSON.parse(received.body);
  assert.equal(body.input, options.prompt);
  assert.equal(body.model, options.model);
  assert.equal(body.reasoning.effort, options.effort);
  assert.equal(body.store, false);
  assert.equal(body.stream, false);
  assert.equal(body.text.format.type, "json_schema");
  assert.equal(body.text.format.strict, true);
  assert.deepEqual(body.text.format.schema, options.schema);
});

test("API handles 401, 429, server errors and invalid output without exposing the response", async t => {
  const responses = [
    [401, "SYNTHETIC", /401.*API Key/],
    [429, '{"error":{"message":"SYNTHETIC"}}', /额度.*429/],
    [500, "SYNTHETIC", /500/],
    [200, "SYNTHETIC", /解析/],
    [200, '{"status":"incomplete","output_text":"SYNTHETIC"}', /完整/],
    [200, '{"output":{}}', /完整/],
  ];
  let count = 0;
  const options = await mockApi(t, (req, res) => {
    const [status, body] = responses[count++];
    res.writeHead(status).end(body);
  });
  for (const [, , pattern] of responses) {
    await assert.rejects(generateApi(options), e => pattern.test(e.message) && !e.message.includes("SYNTHETIC"));
  }
  assert.equal(count, responses.length);
});

test("API respects timeout and user cancellation separately", async t => {
  const controller = new AbortController();
  const options = await mockApi(t, req => {
    if (req.url.includes("cancel")) controller.abort();
  });
  await assert.rejects(generateApi({ ...options, timeoutMs: 100 }), /超时/);
  await assert.rejects(generateApi({
    ...options, baseUrl: options.baseUrl + "/cancel", signal: controller.signal, timeoutMs: 2000,
  }), { name: "AbortError" });
});

test("API blocks redirects, missing credentials and unencrypted remote endpoints", async t => {
  let count = 0;
  const options = await mockApi(t, (req, res) => {
    count++;
    res.writeHead(307, { Location: "/redirect" }).end();
  });
  await assert.rejects(generateApi(options), /接口地址/);
  await assert.rejects(generateApi({ ...options, apiKey: "" }), /API Key/);
  await assert.rejects(generateApi({ ...options, baseUrl: "http://example.test/v1" }), /HTTPS/);
  assert.equal(count, 1);
});
