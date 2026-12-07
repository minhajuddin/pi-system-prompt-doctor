# pi-system-prompt-doctor

Capture the system prompt your pi session actually sends, then check its health with `/prompt-doctor`.
The package is `pi-system-prompt-doctor`; the command and local store keep the shorter
`prompt-doctor` name.

The extension is quiet by design: it writes one local capture on the first model request of a
session and shows a single one-line notice. It never changes the prompt, the tools, or the
conversation.

## What you get

- **A capture on the first request.** After pi assembles the prompt and before the provider
  serializes it, the full system prompt is written to
  `<agent-dir>/prompt-doctor/latest.md` (usually `~/.pi/agent/prompt-doctor/latest.md`).
  A timestamped copy beside it keeps recent history; the newest 20 captures are retained.
- **A doctor report.** `/prompt-doctor` adds a compact card to the transcript with the prompt
  size, its section breakdown, context files, skills, active tools, the capture location, and
  warnings for the problems worth knowing about.
- **A manual snapshot.** `/prompt-doctor capture` writes the current base prompt immediately,
  useful before the first request or after changing `SYSTEM.md`.

The capture is the **effective prompt as pi handed it to the request**, including the tool list,
rules, documentation, `AGENTS.md`/`CLAUDE.md` project context, skills, and the cwd section.
Provider hooks that rewrite the serialized payload (`before_provider_request`) are not reflected;
the log header names this boundary. A later-loaded extension that rewrites `context_with_system`
messages after this handler can also change the request, so the capture records pi's assembled
prompt at this point in the extension chain.

## Install

### Clone into the extensions directory (no npm)

Pi auto-discovers a package with a `pi.extensions` manifest inside its extensions
directories, so a plain clone is enough — no `npm install` and no build step. The
runtime imports come from pi itself:

```bash
mkdir -p ~/.pi/agent/extensions
git clone https://github.com/minhajuddin/pi-system-prompt-doctor.git \
  ~/.pi/agent/extensions/pi-system-prompt-doctor
```

Start a new session, or run `/reload` in a running one. To update:

```bash
git -C ~/.pi/agent/extensions/pi-system-prompt-doctor pull
```

then `/reload` again.

For one project only, clone into `.pi/extensions/` instead; project-local extensions
load once the project is trusted:

```bash
mkdir -p .pi/extensions
git clone https://github.com/minhajuddin/pi-system-prompt-doctor.git \
  .pi/extensions/pi-system-prompt-doctor
```

`npm install` is only needed for development (tests and typechecking).

### npm

```bash
pi install npm:pi-system-prompt-doctor
```

### One-off from a checkout

```bash
pi -e ./src/index.ts
```

or from git:

```bash
pi install git:github.com/minhajuddin/pi-system-prompt-doctor
```

## Use

Start a session and send one message. The first request writes the capture and shows:

```
system prompt captured · /prompt-doctor
```

Then:

```
/prompt-doctor          # the doctor card; expand it for file and tool details
/prompt-doctor capture  # snapshot the current base prompt now
```

The card reports:

| Row | Meaning |
| --- | --- |
| `capture` | Which capture this session has: first request, manual, or earlier in this session |
| `prompt` | Prompt size and a rough token estimate |
| `window` | Prompt plus tool declarations as a share of the model's context window |
| `sections` | Sizes of `preamble`, `tools`, `rules`, `docs`, `project_context`, `skills`, `cwd`, and custom sections |
| `context` | Loaded context files, their total size, and their share of the prompt |
| `skills`, `tools` | What is loaded and how large the declarations are |
| `store` | Capture count, on-disk size, and location |

Warnings are actionable: no capture yet, a capture failure, an unusable store, a prompt that
eats the context window, project context dominating the prompt, or no active tools.

## Where captures live

```
~/.pi/agent/prompt-doctor/
├── latest.md                              # newest capture
└── 2026-12-07T12-47-03-120Z-<session>.md   # per-session history
```

`--agent-dir` and `PI_CODING_AGENT_DIR` move the whole store with the rest of the agent config.
Each capture is at most 1,000,000 characters of prompt text; the header records the real size
when that limit cuts the body. Only the 20 newest captures are kept.

## Privacy

The prompt contains the contents of every loaded context file (`AGENTS.md`, `CLAUDE.md`, …),
project paths, skill names, and your instructions. The store is local only:

- The directory is created `0700` and files `0600` (where the platform honors POSIX modes).
- The prompt body is never sent anywhere, never added to the conversation, and never shown in
  notifications.
- The doctor card shows paths and sizes, not prompt or context-file contents.

If a context file contains a secret, the capture contains it too. Treat the store like the
session transcript and do not sync or share it. Delete the directory to remove all captures.

## Development

```bash
npm install
npm test          # node --test over the capture and report modules
npm run typecheck
```

The extension is a pi package: `src/index.ts` is the entry point, and `src/capture.ts` and
`src/report.ts` stay free of pi imports so the file store and the checks are unit-testable.

## License

MIT
