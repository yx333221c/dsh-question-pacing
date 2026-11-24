# Question pacing

English · [简体中文](README.zh.md)

`ask_user_question` blocks until a human answers. When nobody is looking, the
turn waits forever — and a model that has been stuck there learns to stop asking
and start guessing. Question pacing fixes both halves of that: the question card
gets a countdown so the call always comes back, and the prompt says so, so the
agent trusts the tool again. A five-level control in the composer decides how
freely it should reach for it.

## What it does

- **The question is bounded.** The card counts down; when it ends the tool
  returns `{"pending": true, "callId": …}` and the agent keeps working. The
  question does **not** disappear: it stays answerable in the session, and a
  later answer arrives as its own message. The card's own pause and
  "Take time" button still work — the countdown is the shipped one.
- **The prompt promises it.** A per-session instruction tells the agent that a
  pending result is not permission, that the question stays open, and how the
  current level wants it to behave. That promise is why the tool becomes safe
  to use again.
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

**Settings → Question pacing** sets what **new** sessions start with, and holds
the *Warn before a mid-session change* switch described below. A session already
running keeps the values it started with — editing the default never reaches
back into a conversation in progress.

A question that nobody answers keeps a row above the composer — **1 组未回复的问题**
/ *1 unanswered question* — listing every question still open in this session.
Choose one to reopen its card and answer. (The composer seat shows only one
question card at a time, which is why this row exists.)

### Changing it mid-conversation costs a cache re-read

DSH caches on the request prefix. This plugin's instruction sits inside that
prefix, so changing the asking level or countdown mid-conversation rewrites the
prefix and the next step re-reads what it had cached — one extra full input on
that step.

For scale, `deepseek-v4.1-flash` bills input : cache-read : output at
**1 : 0.02 : 4** CNY per million tokens, so re-reading a prefix costs about as
much as 50 cached reads of the same size. Other providers price it differently;
the ratio is what matters.

A session that has already sent a prompt therefore asks before applying. There is
no "don't ask again" in that dialog — it is a cost you are choosing, not a
notification to dismiss. To turn the warning off, or to set what new sessions
start with, go to **Settings**.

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

Requires DSH `0.2.2-rc.5` or newer (the `engines.dsh` lower bound).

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

`core.js` holds every pure function — level and duration resolution, the layered
state, the prompt text — covered by `test/core.test.mjs`. `docs/DETAIL.md`
explains why the tool is shadowed per Agent scope instead of patching a preset,
and why the schema must keep the `timeout` parameter.
