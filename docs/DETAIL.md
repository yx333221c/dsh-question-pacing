# Question pacing — design detail

**Evidence.** Everything here was re-read out of the installed DSH `0.4.0-rc.2`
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

`SystemPrompt.section()` and `SystemPrompt.context()` use the same
`ScopedLayers` mechanism and the same traceable-context trick
(`Service.tracker.property = 'ctx'`), so a contribution registered through
`agent.ctx.get('systemPrompt')` is scoped to that Agent and cannot leak into any
other. This plugin uses the second one; the next section says why.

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
  "version": 3,
  "global": { "tier": "balanced", "waitSeconds": 120 },
  "sessions": { "<session-id>": { "tier": "often" } }
}
```

**A scope stores only a deviation.** A session appears in `sessions` only when
the user picked a value there; a session that was never touched occupies no
space. 0.2.x stored a `pin` per session and grew by one row for every session
ever started (52 rows / 7.4 KB on the development machine, of which 48 held
nothing but a pin). Deleting the file restores every default.

### Editing a default clears the overrides

A global patch that actually changes the default also drops every session
entry. The user has just restated what the default should be, so every session
has to agree with it; keeping per-session copies of the old value would leave
the settings page describing something the sessions ignore. A global patch that
changes nothing is a no-op and keeps them — so re-picking the value already
stored cannot silently wipe an override.

There is no third layer. A session never remembers "the value the default had
when I was created", which is exactly why editing the default is felt at once.
That is affordable now only because the injected text is no longer in the
cached prefix (see below).

### Migrating a 0.2.x file

`readState()` drops the two keys this version no longer has: a session `pin`
and the `warnOnCacheReset` preference. A pin-only row normalizes to nothing and
disappears; a row that also holds a real override keeps it. Measured on the
development machine's real file: 52 sessions → 4, 7431 → 412 bytes, and all 52
ids still resolve through the global layer.

## The injected policy

`core.js#promptSection()` builds one text block per Agent: a heading and the
current level's policy. Nothing else.

The tool declaration already states the calling contract — that the call never
blocks indefinitely, that `pending` is not permission, and that an empty
`selected` with no `custom` is a skip. DSH sends that declaration to the model on
every request, so repeating it in the history would cost tokens and change
nothing. The level, by contrast, is a per-session user preference that the tool
description cannot carry, which is exactly what this contribution is for.

It is registered with `systemPrompt.context()`, **not** `systemPrompt.section()`.
The difference is where it lands and how often it is written:

| | `section()` | `context()` |
|---|---|---|
| Lands in | the system prompt | a user message appended to the history |
| Request position | the cached prefix | the end of the conversation |
| Rewritten in place | yes, when the text changes | never |
| Emitted when unchanged | every assembly | nothing is appended |

The last two rows are why this plugin changed seam. `dsh-agent-loop` keeps a
`RuntimeContextProjection` (`src/runtime-context.ts`) that compares the rendered
sections against the last retained snapshot with `deepEqualJson` and returns
`undefined` when they match; `src/agent.ts` then appends the message only when
it got one. So the lifetime the plugin wants comes for free:

- **first turn** — the policy is appended once, at the end of the conversation;
- **later turns, nothing changed** — nothing is appended;
- **a level change** — the next step appends the new text, which supersedes the
  earlier snapshot (`It replaces earlier versions of this context…`);
- **a countdown change** — nothing is appended, because the countdown is not
  part of the text.

### The countdown is not published

0.2.x wrote `(${seconds}s, user can pause)` into the text. That made an
unrelated setting rewrite the prompt, and the agent never needed the number:
every value produces the same behaviour. The text does not mention the countdown
at all. `test/core.test.mjs` asserts the absence, asserts that two renders of one
level are byte-identical — the property the skip-on-unchanged comparison depends
on — and asserts that the calling contract is not restated there.

## Limits

- **The native card owns the countdown.** It renders its own timer, its own
  pause-on-focus behaviour and its own "Take time" button, driven by a
  Host-computed deadline (`TimedQuestionWait.attach()` yields one
  `remainingMs` frame). This plugin decides the deadline; it does not draw or
  re-time the card. A *live* adjustment to an already-running countdown is not
  possible through that seam, so "adjustable" means: the duration used by the
  next question.
- **The policy shares one message with other contributors.** Runtime contexts
  are merged into a single snapshot per assembly, so this plugin's paragraph
  sits beside the working-directory, sandbox and approval facts. It cannot
  control those, and its `order` (900, after the 100–210 range DSH reserves)
  only decides where its paragraph falls inside that message.
- **Subagents cannot ask.** `UserQuestionService.assertLiveRoot()` rejects a
  `subagent`-origin agent with `DELEGATED_CALLER`, exactly as the shipped tool
  does. `pending` never bypasses that.
- **`-1` is still honoured.** A model that passes `timeout: -1` asks for a
  blocking call; the plugin does not override an explicit opt-in.
- **Per-Agent install, not global.** The tool and context are installed on each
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
| `0.3.0` | DSH `0.2.2-rc.5` | Policy moved from a prompt section to appended runtime context; the countdown left the text; pins and the cache warning removed; state stores deviations only; editing a default clears the overrides |
| `0.4.0` | DSH `0.3.0-rc.2` | Adapted to the 0.3 host: the route declares `auth: 'required'` instead of calling the removed `connection.requestRejection(req)`; `engines.dsh` raised to `^0.3.0-rc.2` |
| `0.4.1` | DSH `0.3.0-rc.2` | The runtime context no longer restates the tool declaration (`pending`, answer batch, skipped item); it carries only the asking-level policy |
| `0.4.2` | DSH `0.4.0-rc.2` | `engines.dsh` raised to `^0.4.0-rc.2`: DSH 0.4.0-rc.2 refused the bundle as `incompatible-version` on the old `^0.3.0-rc.2` range. No surface change was needed — `systemPrompt.context()`, `tools.register()`, `userQuestions.askTimed()`, WebServer route `auth` and the three client slots are unchanged |

`0.4.2` is a compatibility-range fix for DSH `0.4.0-rc.2`. That host refused
the 0.4.1 bundle at startup with `incompatible-version` because `^0.3.0-rc.2`
stops below 0.4.0; the plugin row was skipped and the composer control and
settings section disappeared. The upgrade guides between 0.3.0-rc.2 and
0.4.0-rc.2 were read in full: none touches a surface this plugin uses. The
plugin's own code is unchanged; only `engines.dsh` and the documents changed.
The new range `^0.4.0-rc.2` accepts 0.4.0-rc.2 and later 0.4.x.

`0.4.1` removes duplicated text. The timed tool declaration this plugin
registers already tells the model that the call never blocks indefinitely, what
`pending` means and what an empty `selected` with no `custom` is, and DSH sends
those tool declarations on every request. Repeating the same three rules in the
runtime context cost tokens on each append and said nothing new. The context is
now the heading plus the level policy; a different level still renders a
different text, so the append-on-change lifetime is unchanged.

`0.4.0` is a maintenance release for a host change. DSH `0.3.0-rc.2` removed
`connection.requestRejection()` and moved route admission into WebServer:
a route now declares `auth` (`'anonymous' | 'required' | 'deny'`, default
`required`), and WebServer answers 401/403/503 itself before the handler runs.
The plugin used to call `connection.requestRejection(req)` from inside its
handler, which no longer exists; that call is gone and the route states
`auth: 'required'` explicitly so the policy is visible at the registration.
The rest of the plugin was verified against the running 0.3.0-rc.2 host:
`systemPrompt.context()` still appends the policy only when the text changes,
`agent.ctx.tools.register({ name, description, parameters, output, execute })`
still shadows the preset's `ask_user_question`, `userQuestions.askTimed/ask`
and the `timeout` marker in the request header are unchanged, and the three
client slots (`conversation.input.right`, `settings.section`,
`conversation.input.dock`) remain live with the same standard props.

Because `requestRejection` was removed, the range is no longer open to 0.2.x:
`^0.3.0-rc.2` accepts 0.3.0-rc.2 and later 0.3.x but excludes 0.2.x.

`0.3.0` supersedes two decisions from `0.2.0` on purpose. Pinning existed
because a global change rewrote a running conversation's cached prefix; once
the policy is appended context that cost is gone, so the pin (and the 48 dead
rows it had accumulated) has no reason to exist. The cache warning existed to
make that same cost visible, so it went with it. `0.3.0` is a minor bump rather
than a patch because a session no longer keeps values from its creation time:
editing a default is now felt by every session that does not override it.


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
| `core.js` | Pure state, resolution, prompt text — the only pure-logic module |
| `index.js` | Host half: scoped tool + runtime context, `agent/created` wiring, HTTP route |
| `client.js` | Browser half: shared store, composer control, settings section, dock row |
| `test/core.test.mjs` | 49 tests over `core.js` |
| `test/route.test.mjs` | 2 tests over the route registration `apply()` makes (auth policy, no removed `connection` seam) |
