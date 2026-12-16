# Question pacing

English · [简体中文](README.zh.md)

`ask_user_question` blocks until a human answers. When nobody is looking, the
turn waits forever — and a model that has been stuck there learns to stop asking
and start guessing. Question pacing fixes both halves of that: the question card
gets a countdown so the call always comes back, the tool's own declaration says
as much so the agent trusts it again, and a five-level control in the composer
decides how freely it should reach for it.

## What it does

- **The question is bounded.** The card counts down; when it ends the tool
  returns `{"pending": true, "callId": …}` and the agent keeps working. The
  question does **not** disappear: it stays answerable in the session, and a
  later answer arrives as its own message. The card's own pause and
  "Take time" button still work — the countdown is the shipped one.
- **The prompt carries the level.** The tool declaration already explains what a
  `pending` result, an answer batch and a skipped item mean, and DSH sends that
  declaration on every request. The per-session runtime context therefore says
  only how the current level wants the agent to behave — the one thing the tool
  description cannot know. It is delivered at the end of the conversation, not
  in the system prompt: the first turn carries it, and a later turn carries it
  again only after the level changed.
- **Five asking levels**, from `Never ask` to `Always ask`, on a control in the
  composer tool row beside the model selector.
- **Global defaults plus per-session overrides**, resolved per knob: a session
  that only changes its level keeps following the global countdown.

## Using it

**Composer → 提问 · 适中** (beside the model selector) opens the level list and
the countdown list, plus *Follow the defaults* once this session has an override.
The trigger shows the current level and countdown; a warning dot means this
session overrides something, and the trigger turns error-coloured with the
reason in its tooltip if the Host cannot be reached.

**Settings → Question pacing** sets the default every session that has no
override of its own follows. Editing a default also clears the per-session
overrides, so every session agrees with the value you just set — the note under
the controls says so. Sessions that never overrode anything occupy no space in
the settings file at all.

A question that nobody answers keeps a row above the composer — **1 组未回复的问题**
/ *1 unanswered question* — listing every question still open in this session.
Choose one to reopen its card and answer. (The composer seat shows only one
question card at a time, which is why this row exists.)

### What a change costs

The injected instruction lives at the end of the conversation rather than in the
cached prefix, so editing a setting never invalidates the prompt cache. A level
change is published on the next turn as one short message; a countdown change is
published not at all, because the agent is never told how long the card waits.

| Level | The agent asks… |
|---|---|
| Only when asked | When you explicitly ask to be consulted, or before something irreversible |
| Ask rarely | Only when a missing fact blocks the work and no tool can find it |
| Ask sometimes | When the answer changes what gets built and the workspace cannot settle it |
| Ask often | Before large or hard-to-undo work, and on ambiguous requests |
| Ask at every step | Before each step that changes the result, unless you said not to ask |

A model can still override the countdown for one call, including `timeout: -1`
to request a genuinely blocking wait.

## Install

Requires DSH `0.3.0-rc.2` or newer (the `engines.dsh` lower bound).

Published on both channels: [`@yx333221c/dsh-question-pacing`](https://www.npmjs.com/package/@yx333221c/dsh-question-pacing)
on npm, and [yx333221c/dsh-question-pacing](https://github.com/yx333221c/dsh-question-pacing)
on GitHub.

The desktop app is the host on this machine and has **no `dsh` CLI on `PATH`**,
so the app route below is the one that works there.

### Through the app (desktop, current profile)

1. **Settings → Plugins → Add plugin**, and point it at this plugin's directory
   (a local checkout works; there is no build step).
2. Enable **Question pacing** in the same list.
3. Reload the page. The composer control appears next to the model selector and
   the settings section appears under Settings.

The equivalent by hand: add
`"@yx333221c/dsh-question-pacing": "link:<path-to-checkout>"` to
`%USERPROFILE%\.dsh\profiles\<profile>\package.json`, append the package name to
`dsh.profile.bundles`, run `pnpm install --dir <profile>`, and restart DSH.

### From npm

```powershell
dsh plugin --profile <profile> add @yx333221c/dsh-question-pacing
```

### From GitHub

This package is plain ESM with no build step, so a git install works as-is:

```powershell
dsh plugin --profile <profile> add github:yx333221c/dsh-question-pacing
```

### Verify it loaded

Ask the agent anything that makes it ask you a question. The card shows a
countdown in its header; leave it alone and the agent resumes on its own
instead of waiting forever, and the question reappears as a row above the
composer. If the composer control turns error-coloured with
`The Host half is not loaded yet`, the Host row did not activate — check
**Settings → Plugins**.

### Uninstall

```powershell
dsh plugin --profile <profile> remove @yx333221c/dsh-question-pacing
```

Removing it restores the shipped blocking tool on the next session; nothing in
the profile's `cordis.patch.yml` is rewritten by this plugin, and the saved
settings file can simply be deleted.

## Limits

- **The countdown applies to the next question.** The native card owns its
  timer, driven by a Host-computed deadline, so a running countdown cannot be
  re-timed from the browser. "Adjustable" means the duration is configurable,
  not that it can be nudged mid-question.
- **Subagents still cannot ask.** The user-questions service rejects a
  subagent-origin caller; `pending` does not change that boundary.
- **The Host half installs on live Agents only.** Agents created after the
  plugin loads are covered; a session that was already mid-turn when the plugin
  was enabled picks the new definition up at its next step.
- **PTC mode is untested.** The projection handles nested `ask_user_question`
  calls, but this plugin was exercised against the native tool executor only.

## Development

```powershell
node --check index.js
node --check client.js
node --check core.js
node --test
```

`core.js` holds every pure function — level resolution, the deviation-only
state, the context text — covered by `test/core.test.mjs`. `docs/DETAIL.md`
explains why the tool is shadowed per Agent scope instead of patching a preset,
why the schema must keep the `timeout` parameter, and why the asking policy is
runtime context rather than a prompt section.
