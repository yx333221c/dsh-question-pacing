# Question pacing — design detail

Everything here was read out of the installed DSH `0.2.2-rc.5` packages under
`J:\DSH\resources\app.asar\dsh\node_modules\@deepseek-ai\`. Paths below are
package-relative.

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

## Files

| File | Role |
|---|---|
| `core.js` | Pure state, resolution, prompt text — the only unit-tested module |
| `index.js` | Host half: scoped tool + section, `agent/created` wiring, HTTP route |
| `client.js` | Browser half: composer level control, settings section |
| `test/core.test.mjs` | 32 tests over `core.js` |
