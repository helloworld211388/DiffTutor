# DiffTutor

[简体中文](README.md) · English · [日本語](README.ja.md) · [한국어](README.ko.md)

**A VS Code extension to help you grow as a developer, from your first project to your next tech stack.**

Even experienced developers get to be beginners again. You might be writing your first program, moving from frontend to backend, or building your first mobile app after years of working on servers.

When deadlines get tight, two problems feed into each other.

1. **AI writes code faster than you can review it.** Vibe coding helps you ship on time, but an AI assistant can change a dozen files in minutes. As unread changes pile up, it gets harder to keep track of how your own project works.
2. **The less time you have to learn, the more you rely on AI.** The feature works, and the next task is already waiting. Without time to understand why the solution worked, you reach for AI again the next time the problem comes up. Now you have even more code to catch up on.

We built DiffTutor to help you learn from the Git changes you already need to read.

1. **See what AI changed.** A guided walkthrough connects the key steps across files. Jump straight to the source to check your understanding and review the change faster.
2. **Go from syntax to design.** Start with a single line, see how the pieces work together, and learn to recognize design patterns and architectural trade-offs in your own code.
3. **Learn at your own pace.** Follow the main idea first. Expand an unfamiliar bit of syntax, ask a follow-up question, or try applying the idea in a new scenario.
4. **Spend less time on what you already know.** Mark a topic as familiar or ask for fewer hints. DiffTutor remembers your feedback across projects.

We hope DiffTutor makes it a little easier to be a beginner, however long you’ve been writing code.

**[Install from the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=difftutor.git-diff-explainer)** · [Get started](#get-started) · [User guide](docs/guide.en.md) · [Models and privacy](docs/guide.en.md#models-and-privacy)

## Three things you can learn from one change

### 1. How the code works

A commit can touch an implementation, its callers, and the tests. The source walkthrough connects the key steps across files and puts relevant tests next to the steps they cover. Click a file or line number to check your understanding against the code.

![A full commit walkthrough in VS Code with the selected lines highlighted in the editor](docs/images/vue-walkthrough.en.png)

### 2. What the syntax means

Recognize the keywords but still unsure what the code will do? Expand **Syntax** to follow a concrete input through the original code. See which values change and which branch runs. Code and syntax hints stay collapsed until you need them.

![An expanded syntax hint explains the highlighted code with a concrete input and offers a new example or exercise](docs/images/vue-syntax.en.png)

### 3. Which ideas you can reuse

Each walkthrough ends with a principle behind the change, why it works, and ways to test it. Choose **Another example** to see how the same idea plays out with two different inputs.

![A reusable principle, two ways to check it, and controls to request another example or see fewer hints](docs/images/vue-concept.en.png)

## Three ways to choose what to read

| Scope | Where to start |
| --- | --- |
| One changed block | Open the file and click **Explain this diff** above the block. |
| One or more files | Click the book icon in the editor toolbar. To read an implementation and its tests together, select both files in the sidebar. |
| The whole change | Choose **Explain all uncommitted changes** for uncommitted changes or **Explain a past commit** for a past commit. Both let you narrow the selection to specific files. |

<details>
<summary>See the file picker</summary>

![Selecting individual files from a list of uncommitted changes](docs/images/select-files.en.png)

</details>

**Choose how much surrounding code to include.** Use **Nearby code** for a small, local change. The default **Related code** looks for related definitions, callers, and tests. For changes that span modules, **Wider search** lets the model select additional passages to read.

<details>
<summary>See the three reading modes</summary>

![The reading mode menu lets you choose nearby code, related code, or a wider search](docs/images/reading-mode.en.png)

A large change can exceed the model’s context window. Expand the coverage summary to check which files and excerpts were actually included.

</details>

## Ask questions, practice, and track your progress

Open **Ask** to follow up without pasting the diff again. Choose **Practice this question** to try a new scenario based on your question and predict the outcome. If you get it wrong, check the evidence, try again, or ask for another exercise. You can also skip it.

**Learning history** keeps walkthroughs, questions, and exercises on your machine. Revisit recurring topics across projects. Choose **I know this** or **Fewer hints** to reduce reminders for a topic. You can undo either choice at any time.

## Code and privacy

When you request a walkthrough, answer, or exercise, your configured CLI or API receives the selected changes, relevant source code, and any necessary conversation context. Charges may apply. Local history includes code snapshots without additional encryption. Before using a private repository, check the endpoint and your permission to share the code.

[Settings](docs/guide.en.md) · [Development and tests](scripts/README.en.md) · [MIT license](LICENSE)

## Get started

Use **VS Code desktop 1.90.0 or later**. We recommend the latest stable release. You’ll also need Git and access to a model provider.

1. Click **Install** on the [DiffTutor Marketplace page](https://marketplace.visualstudio.com/items?itemName=difftutor.git-diff-explainer), or search for `@id:difftutor.git-diff-explainer` in the VS Code **Extensions** view and install it there.
2. Open a trusted local Git repository. Click the **DiffTutor book icon** in the Activity Bar on the left.
3. The default provider is Codex CLI signed in with ChatGPT. Use the model button to choose Claude Code, Gemini CLI, OpenCode, or [an API](docs/guide.en.md#using-an-api-key).
4. The interface and new explanations follow the VS Code display language. DiffTutor supports English, Simplified Chinese, Japanese, and Korean. Set `difftutor.outputLanguage` to override the language of explanations, answers, and exercises.
5. Click **Explain a past commit** and select a commit you’d like to understand. You can try it even with a clean working tree.

![The DiffTutor sidebar offers a choice of uncommitted changes, commits, or selected files. An inline action is visible in the editor.](docs/images/sidebar.en.png)
