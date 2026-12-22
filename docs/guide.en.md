# DiffTutor user guide

[Home](../README.en.md) · [简体中文](guide.md)

Use **VS Code desktop 1.90.0 or later**. We recommend the latest stable release. Install Git and open a trusted local Git repository in VS Code.

Installing DiffTutor from the Marketplace requires no separate Node.js installation. Walkthroughs, answers, and exercises use a model CLI or API and may incur charges. Your chosen CLI may have its own requirements.

## Start with a change

1. Click the **DiffTutor book icon** in the Activity Bar. To use the editor area, click **Open Learning Panel in Editor** in the sidebar title bar. Both views share the current walkthrough in the same window and repository.
2. Use the model button at the top right. The default is Codex CLI with a ChatGPT sign-in. You can also choose Claude Code, Gemini CLI, OpenCode, or an API.
3. The interface follows the VS Code display language. Supported languages are English, Simplified Chinese, Japanese, and Korean. Other languages fall back to English. Leave `difftutor.outputLanguage` blank to match the interface, or enter a language for new walkthroughs, answers, and exercises. Saved entries keep their original language.
4. Choose **Explain all uncommitted changes** to review uncommitted changes or **Explain a past commit** to pick a commit. To select files, use the corresponding file option. After your first walkthrough these actions appear as **All**, **Full**, and **Files**. Press Space to select a file, Enter to start, or Esc to cancel. The icon at the end of a JS/TS row can include directly related changes and tests.
5. For one file, click **Explain file changes** in the editor title bar or the Source Control list. For one block, click **Explain this diff** above it.
6. In **Code walkthrough**, numbered steps show the main decisions. Related checks and tests follow each one. Click **Code** to expand a code block, or **Syntax** to see both the code and a worked example. The highlighted line marks the key statement. Click a file or line reference to select that block in the editor.
7. In **Ask**, press Enter to send and Shift+Enter for a newline. You can stop a response or draft the next question while you wait. Only answers that pass format and reference checks are saved. After a cancellation or error, a newer draft takes precedence over the original question.
8. To practice, use **Practice this question** under an answer or revisit **Learning history → Questions**. Choose an answer and submit it. You can check references, retry, request another question, or skip. Revealing an answer is recorded separately.

## Which version am I reading?

- A workspace walkthrough compares HEAD with the current contents, including staged and unstaged changes, untracked files, and unsaved editor changes. In Source Control, **Staged Changes** compares HEAD with the index, while **Changes** compares the index with the working files. The inline action follows the diff visible in the editor.
- The commit picker lists up to 150 recent commits. A label such as `f03b8ef7 → 00950778` compares the right-hand commit against its parent. Merge commits use the first parent. The initial commit is compared with an empty tree.
- Modified, added, deleted, and Git-detected renamed files are supported. A pure rename is shown locally without a model request. An unrecognized move may appear as a deletion plus an addition.
- Added and context lines use the new version. Deleted lines use the old one. Historical or changed files open as read-only snapshots, which may contain excerpts. Line references are checked locally. Verify the explanation against the code and tests.
- Related-file suggestions use a limited scan of relative JS/TS imports. Aliases, dynamic imports, and indirect calls can be missed. Select files manually for other text languages. The extension skips common secret files, build artifacts, binary files, and files larger than 2 MiB. Filtering cannot catch every secret.

## Choose how much context to include

The reading mode controls which code is provided. Reasoning effort is a separate model setting.

| Mode | What it reads | Target code token ceiling | Changed files checked at most |
| --- | --- | ---: | ---: |
| Nearby code | The selected diff and nearby code | 8,000 | 40 |
| Related code (default) | Related modules, callers, tests, and targeted follow-up reads | 48,000 | 80 |
| Wider search | Allows the model to select up to six additional locations | 96,000 | 160 |

The available budget also depends on the model context window. An explicitly selected Codex model can use its cached window size. Otherwise, the extension estimates 32,768 tokens. You can set `difftutor.contextWindowTokens` to your actual window size, subject to any known upper bound. Local counts use o200k_base and reserve at least 15% for output and overhead. Provider counts can differ.

The diff and supporting source share this budget. Expand the coverage summary below the title to see full diffs, excerpts, skipped files, and unread files. **Read more files** starts a separate walkthrough. Workspace and staged files are read again from their current versions.

Follow-ups can look up a name or line number within an included file’s new version. Historical reads stay on the original revision. If the current file no longer matches, the saved snapshot is retained. A standalone virtual diff uses only its original material. Additional reads do not silently add unselected changed files. Extended mode can add one planning request to a walkthrough or follow-up, increasing cost and latency. The planner can only choose from local candidates.

## History and hints

- **This project** shows the current repository. **All projects** combines local records across repositories. Other projects are read-only. Browsing them does not add their content to the current model request.
- Topics are grouped by term, with language included for syntax. **×** dismisses a hint once. **Fewer hints** and **I know this** reduce hints for the same topic across projects. Use **Undo** to undo. Self-assessments and exercise results are recorded separately. Requesting a new example or exercise calls the model.
- Walkthroughs, submitted code snapshots, questions, answers, and exercises are stored as local JSON files under `history-v2` in VS Code extension storage. Records are grouped by resolved repository path and have no extra encryption. Moving a repository does not migrate its history. Use the delete button to remove an entry. Topic hashes and preferences are kept separately in `preferences-v1.json`, so deleting a walkthrough does not clear preferences.

## Models and privacy

Click the model button at the top right. **Switch model or provider** changes the provider, model, and endpoint for subsequent requests. Opening the menu does not send code. A failed request does not switch providers. If you switch providers during a conversation, the new one will receive the relevant context when you continue.

**General settings** includes reading mode, output language, and the inline action. **Advanced settings** includes model IDs, executable paths, endpoints, timeouts, and context windows. You can search VS Code settings for `@ext:difftutor.git-diff-explainer @tag:advanced`. Older versions of VS Code may show both groups together.

Reasoning effort is saved separately for each service, endpoint or executable, and model. **Model default** omits the override. For Codex, available levels come from the local model catalog. Other providers use recognized model IDs. Unrecognized models and custom API endpoints use provider defaults.

| Provider | How an explicit reasoning setting is applied |
| --- | --- |
| Codex CLI | Overrides `model_reasoning_effort` for this invocation only |
| [OpenAI](https://developers.openai.com/api/docs/guides/reasoning) | `reasoning.effort` for Responses and `reasoning_effort` for Chat Completions |
| [Claude Code](https://code.claude.com/docs/en/model-config) and [Claude API](https://platform.claude.com/docs/en/build-with-claude/effort) | `--effort` and `output_config.effort` respectively |
| Gemini CLI and [Gemini API](https://ai.google.dev/gemini-api/docs/thinking) | Model-specific thinking level or token budget. CLI settings live in the temporary directory |
| [OpenCode CLI](https://opencode.ai/docs/models/) | A variant for supported models and client versions |

### Using a local client

Sign in through your client first. Choose the CLI default or enter a model ID. If needed, set the absolute path of a trusted executable in VS Code user settings.

| Client | Path setting | Requirements |
| --- | --- | --- |
| Codex CLI | `difftutor.codexPath` | Check ChatGPT sign-in with `codex login status` or run `codex login` |
| Claude Code | `difftutor.claudePath` | A version with [headless structured output](https://code.claude.com/docs/en/headless) and `--safe-mode` |
| Gemini CLI | `difftutor.geminiPath` | A version with [headless JSON output](https://geminicli.com/docs/cli/headless/) and `--policy` |
| OpenCode CLI | `difftutor.opencodePath` | [opencode run](https://opencode.ai/docs/cli/commands) with a configured provider. Enter `provider/model`. Set the official executable path if your command resolves to Codewiz |

The extension starts the client in a temporary directory, supplies context over standard input, restricts tool use, and does not forward shell API keys. Clients use their own login and configuration. They may store sessions or charge the linked account. Choose an API directly if you rely on an environment key.

### Using an API key

Choose a protocol, change the base URL if needed, and enter a supported text model ID. Confirm the destination. Supply the key at the first prompt or use **DiffTutor: Set API Key**.

| Protocol | Base URL setting | Endpoint and response format |
| --- | --- | --- |
| Responses API | `difftutor.baseUrl` | `/responses`, strict JSON Schema. Defaults to the official OpenAI endpoint |
| Claude API | `difftutor.anthropicBaseUrl` | `/messages` with [structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) |
| Gemini API | `difftutor.geminiBaseUrl` | [generateContent](https://ai.google.dev/api/generate-content). Omit the `models/` prefix |
| OpenAI-compatible API | `difftutor.chatBaseUrl` | `/chat/completions` with the requested JSON schema in the prompt |

For an OpenCode key, select the matching [protocol and model](https://opencode.ai/docs/console/models/), then choose **Use OpenCode API**. Choose **Use official endpoint** to switch back. Custom endpoints require HTTPS or local HTTP and should include the version prefix.

Keys are stored separately in VS Code SecretStorage for each protocol and base URL. **DiffTutor: Clear Saved API Key** clears the selected key. Where no key has been saved, the official endpoints can use the extension host’s `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `GEMINI_API_KEY`. Custom URLs, local proxies, and OpenCode need a separate key. Clearing a saved key leaves environment variables untouched.

A request can include the selected diff, source excerpts, related JS/TS modules and tests, candidate locations, the current walkthrough, and up to four relevant question-and-answer pairs. Exercises may also include recent questions and exercise excerpts from that walkthrough to avoid repetition. DiffTutor does not collect conversations from other coding tools.
