# Question pacing — design detail

**Evidence.** Everything here was read out of the installed DSH `0.2.2-rc.5`
packages under the Desktop archive `app.asar` (`<install>/resources/app.asar/dsh/
node_modules/@deepseek-ai/`). That path is provenance for the reading, not an
instruction: every package path below is package-relative, and nothing here
requires a particular install location.

## The problem, precisely

`ask_user_question` (`dsh-tool-ask-user/src/index.ts`) calls
`ctx.userQuestions.ask()` and awaits it. `ask()` settles on two things only: an
answerer's answer, or `request.signal` aborting. Nothing bounds the wait. A
session whose owner walked away therefore holds a turn open indefinitely, and a
model that has been burned by that learns to avoid the tool — which is exactly
the behaviour that makes it stop asking and start guessing.

The same package ships an opt-in fix, `mode: 'timed'`
(`dsh-tool-ask-user/src/timed.ts`): `askTimed()` runs a `TimedQuestionWait`
whose deadline aborts only the foreground request, never the turn, and returns
`{pending: true, callId}`. The question then lives on as `continued` in the
`userQuestions` projection, and a late answer arrives as a real user message.

That mode is a **row option inside a shipped preset**:

```yaml
- id: tool-ask-user
  name: '@deepseek-ai/dsh-tool-ask-user'
  config:
    mode: timed
    timeout: 120
```

…and that row is nested inside `preset-standard`'s `config.plugins`
(`dsh-web-app/presets/standard.patch.yml`). Overriding it means restating the
entire preset declaration, because a non-`insert` patch **replaces `config`
wholesale** (`references/composition-reference.md`). Every DSH release that
touches the preset would silently revert the user's edited copy.

## The seam used instead

`ToolsService` resolves a name through layered scopes
(`dsh-tools/src/index.ts`, `view()`):

```
global  →  farthest ancestor  →  …  →  nearest ancestor  →  the viewing scope's OWN layer
```

The preset's rows are registered in the preset generation's scope, which is the
**parent** of each Agent's scope (`dsh-agent-preset-registry/src/index.ts`,
`bindScopeParent(agentKey, generation.key)`; the Agent scope itself is
`createScope(loopCtx, this)` in `dsh-agent-loop/src/agent.ts`). A registration
made on `agent.ctx` therefore lands in the Agent's own layer and wins the name —
no config patch, no preset restatement, and the registration is owned by the
Agent, so disposal restores the shipped tool.

`SystemPrompt.section()` uses the same `ScopedLayers` mechanism and the same
traceable-context trick (`Service.tracker.property = 'ctx'`), so a section
registered through `agent.ctx.get('systemPrompt')` is scoped to that Agent and
cannot leak into any other.

## Why the schema must match

The projection that keeps a timed question answerable reads the **logged
request header**, not the call arguments — it looks for the `timeout`
parameter (`dsh-user-questions/src/projection.ts`):

```ts
export function isTimedAskUserQuestionSchema(tool) {
  if (tool.name !== 'ask_user_question') return false
  const properties = tool.parameters.properties
  return isRecord(properties) && TIMED_WAIT_PARAMETER in properties
}
```

So the shadowed definition **must** declare a `timeout` parameter. Omitting it
would still bound the foreground wait, but the question would then be invisible
to the projection: the card would vanish at the deadline and the user could
never answer. `index.js` keeps the parameter for this reason, and the
serialized output schema's `pending` branch matches what the projection's
`isPendingResult()` looks for.

## The two knobs

| Knob | Values | Meaning |
|---|---|---|
| `tier` | `minimal` … `mandatory` | How readily the agent should ask |
| `waitSeconds` | 10–7200 (control offers 30/60/120/300/600) | Card countdown |

Resolution is **per knob**, not per object: a session that only changes its
tier keeps following the global countdown. `core.js` implements this; a cleared
knob is deleted, never stored as a copy of the current global value, which is
what makes "falls back to the default" recoverable.

State lives in `$DSH_HOME/question-pacing.json`:

```json
{
  "version": 2,
  "global": { "tier": "balanced", "waitSeconds": 120 },
  "sessions": { "<session-id>": { "tier": "often" } }
}
```

Deleting the file restores every default.

## The prompt section

`core.js#promptSection()` builds one section, contributed per Agent:

1. a fixed half that says the call is bounded, what `pending` means, and what a
   skipped answer means — the part the native tool description cannot say while
   the blocking definition is in effect;
2. the current level's policy.

This is the "inject a prompt so the agent trusts the tool" half of the feature.
It is a function, not a string, so a settings change applies at the next step
without reinstalling anything.

## Pinning: the global layer only seeds new sessions

The global layer means *what a new session starts with*, not a lever over
sessions already running. Without that distinction, a session that stored no
override re-resolved against the global layer on every step, so editing the
default silently rewrote a conversation in progress.

A session is therefore **pinned** the first time its Agent is created
(`pinSession()` in `applyTo`): the values it resolves to at that moment are
stored under `sessions[<id>].pin` and are what it keeps. After that:

| Session state | Reads from |
|---|---|
| no pin (created after the change) | the current global layer |
| pinned, no override | its pin |
| pinned, with an override | the override; the pin stays untouched beneath it |

Pinning happens once — a second pin for the same session is ignored, so a
reload cannot re-pin a session to a newer default. A deliberate change in the
composer still writes a normal override on top, so pinning never blocks what the
user actually asked for. `resolved.pinned` reports the state to the Client.

The pin is written with the same atomic replace the settings file uses, and a
failed write only degrades to the previous behaviour (the session follows the
global layer again); it never breaks the Agent install.

## The cache-reset warning

DSH caches on the request prefix. The section this plugin contributes sits inside
the assembled system prompt, so changing the asking level or the countdown
rewrites the prefix and the cache stops matching at that point: the next step
pays for the whole prefix again instead of the cached part.

The warning is gated on **two** conditions, and both are necessary:

| Gate | Why |
|---|---|
| The session is past its first accepted prompt (`blank === false`) | A blank session has no prefix cache, so there is nothing to lose; warning there would only train the user to dismiss the dialog |
| The write moves the injected text | A patch that resolves to the value already in effect changes nothing, so it must not warn — clearing an override back to an equal global value is the common case |

The second gate is a comparison of `(tier, waitSeconds)`, because the injected
section depends on exactly those two values. `core.js#invalidatesPrompt` is the
authority and is unit-tested; `client.js#wouldRewritePrompt` is the browser-side
mirror, because the dialog has to answer *before* the write and the Host can only
report state *after* it. The two are checked against each other.

`warnOnCacheReset` is a **deployment-wide preference, not a knob**: it lives in
the global layer only, `resolveSettings()` always reads it from there, and a
session-scoped patch that tries to set it is ignored (tested). The dialog's
*Do not warn again* writes it off, so one decision covers the whole profile.

## Limits

- **The native card owns the countdown.** It renders its own timer, its own
  pause-on-focus behaviour and its own "Take time" button, driven by a
  Host-computed deadline (`TimedQuestionWait.attach()` yields one
  `remainingMs` frame). This plugin decides the deadline; it does not draw or
  re-time the card. A *live* adjustment to an already-running countdown is not
  possible through that seam, so "adjustable" means: the duration used by the
  next question.
- **Subagents cannot ask.** `UserQuestionService.assertLiveRoot()` rejects a
  `subagent`-origin agent with `DELEGATED_CALLER`, exactly as the shipped tool
  does. `pending` never bypasses that.
- **`-1` is still honoured.** A model that passes `timeout: -1` asks for a
  blocking call; the plugin does not override an explicit opt-in.
- **Per-Agent install, not global.** The tool and section are installed on each
  live Agent when it is created and on every Agent already running when the
  plugin loads. An Agent created inside a preset that mounts a *second*
  `ask_user_question` row after activation would still be shadowed, because the
  Agent's own layer is nearest; the reverse (the plugin's row being shadowed by
  something nearer) cannot happen, since nothing is nearer than the Agent scope.
- **Not verified for PTC mode.** With `tool-executor-ptc`, `ask_user_question`
  runs as a nested sub-call; the projection handles that case
  (`dsh-user-questions/src/projection.ts`, PTC branch), but this plugin was
  exercised against the native executor only.
- **One card at a time.** The composer seat renders one question; a second
  question, or a timed-out one, has no card of its own until the first is
  answered or closed. The dock row above the composer is what keeps them
  reachable, and it lists only `continued` rows — an `open` row is the card
  already on screen.

## Versions

| Version | Tested against | Change |
|---|---|---|
| `0.1.0` | DSH `0.2.2-rc.5` | First publish: scoped timed tool, prompt policy, five asking levels, dock row |
| `0.1.1` | DSH `0.2.2-rc.5` | Ship `test/` in `files`, so an installed copy can verify itself |
| `0.1.2` | DSH `0.2.2-rc.5` | Record both channels as published |
| `0.2.0` | DSH `0.2.2-rc.5` | Cache-reset warning with a settings opt-out; sessions pin their starting values so a global change only affects new sessions; shorter, uniformly shaped prompt; hover and active states actually paint; no machine paths in shipped files |

`0.2.0` breaks one behaviour on purpose: a session no longer follows the global
layer live, so changing a default no longer rewrites a conversation already in
progress. That is why it is a minor bump and not a patch.

## What a UI review changed

An independent UX review of the first build found real defects. The ones that
were fixed, because each was visible to a user rather than a matter of taste:

| Finding | Fix |
|---|---|
| A failed save closed the popover and left the old label, so the click looked like a no-op | The popover stays open through the write; the failure is shown where the click happened, with a retry |
| The countdown never appeared on the trigger, so a successful pick changed nothing visible | The trigger shows level **and** duration |
| The popover could not be operated by keyboard: focus never entered it | It takes focus on open, Arrow keys rove the rows, Escape returns focus to the trigger, and the rows are two labelled `role="group"` blocks |
| `Never ask` / `总是问` overstated what the prompt actually says | Labels now match `tierPolicy()` exactly (`Only when asked`, `Ask at every step`), and the `mandatory` policy was narrowed to "every step that changes the result" so the two agree |
| The composer chip was a bordered 12px pill among borderless 13px chips | It now uses the sibling chips' metrics (28px, 13/20, `--dsw-radius-sm`, `--dsw-alias-interactive-bg-hover`) |
| The menu paired a border with an elevation shadow, and the selected chip's fill was invisible in the light theme (`bg-layer-2` equals `bg-layer-1` there) | Borderless surface with `--dsw-elevation-prominent` and the `--dsw-elevation-stroke-color` token; selection reads through `interactive-bg-hover` |
| A 404 was explained only *inside* the menu, twice, while the trigger looked healthy | The trigger takes an error tone with the reason in its tooltip; the message appears once |
| A settings save error replaced the whole card, leaving no way to retry | The card stays mounted, the error sits above it, and Retry refetches |
| A global change never reached a mounted composer control | Both surfaces now read one shared store, and every write refetches the keys already loaded |
| The flip-up decision used a guessed popover height | It measures the real height after the first paint |
| The dock counted `open` rows, claiming the agent had moved on while its card was on screen | It counts `continued` rows only |
| An overridden toolbar marker was an `aria-hidden` dot with no accessible name | The dot keeps its visual role and the trigger's tooltip names the state |

Two review suggestions were **not** taken, because the tokens it named do not
exist in this installation: `--dsw-radius-md` is real (`12px` in
`dsh-client-ui-theme/src/styles/base.css`) but `--dsw-radius-sm` is the one the
sibling chips use (`8px`), and there is no `--dsw-focus-ring-color` definition
in the shipped CSS — the sibling chips fall back through exactly the same
`var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))` form, so
this plugin does too.

## Files

| File | Role |
|---|---|
| `core.js` | Pure state, resolution, prompt text — the only unit-tested module |
| `index.js` | Host half: scoped tool + section, `agent/created` wiring, HTTP route |
| `client.js` | Browser half: shared store, composer control, settings section, dock row |
| `test/core.test.mjs` | 32 tests over `core.js` |
