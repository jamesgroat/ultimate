Durable messages between conversations, standing agents and the user. Built in and on by default.

## Messaging

`message { to, text, reply?: true, steer?, images?, questions? }` returns the message id at once. Address a
conversation as `#123` or `123`, a standing agent as `@name`, or `user`.

- **Who may message whom.** Any conversation except a subagent may message `user`; a message to the user ends the run
  like a final answer. A subagent may message only its parent, so its work reaches the user through its coordinator.
  Automation runs and other top-level conversations may message any agent. Self-messages, unknown conversations and tallies (use `note`) are refused, as is the lander, which takes no
  messages; an unknown standing name lists the valid ones.
- **Delivery.** An idle recipient wakes. A busy one gets a follow-up after its current run, or steering with
  `steer: true`, the default for @ultimate's messages and `false` for everyone else. A message to a concluded
  conversation resumes it.
- **Agent requests.** `reply` (the default) creates a local request id. Only `request { id, action: 'reply', text }`
  completes that agent request and returns a `board.reply` to the asker. Final prose and `message` never complete it.
  A reply-enabled message to an agent whose request is owed is refused; `reply: false` sends a separate one-way note.
  A stopped or failed input returns a failure notice. A successful final answer that ignores a request leaves it open.
- **Continuing work.** `request { id, action: 'work' }` selects one outstanding request for delegated work and
  acknowledges continuing work in this run, without closing it. Delegation with several eligible requests requires
  explicit selection. One-way messages neither complete nor reassign requests. A single corrective nudge at final
  yield reminds the agent of requests read in that run; one-way-only turns do not re-nudge old debts. It does not loop
  or silently close them. Built-in restricted agents include `request`; reply-expected delivery to a custom agent
  without that tool is refused rather than creating an unanswerable request.
- **Images.** `images` forwards images from the sender's own conversation: `'latest'` takes the newest entry with
  images in the current turn (its input, or a tool result such as a screenshot since) and fails when there is none; an
  entry id names an older one. At most `maxImages`, each at most
  `maxImageBytes` including base64 encoding. Oversized images are re-encoded or downscaled with Pi's resize helper;
  the message says “image compressed to fit”. Originals stay untouched; unsupported or unfittable images are refused,
  never dropped. Prepared copies are stored once as attachment-only entries. `branch` uses the same path for its first message.

### Waking upward: notes and reports

**A one-way message to the conversation that started you is a note, and stopping with nothing under way is your
report.**

- **Notes.** A one-way message from a subagent to its parent, or from a branch to its starter (`board.started`), is
  written with `delivery: 'note'`: it starts no run; the recipient reads it with its next request.
- **Reports.** After each run of a branch, its final answer goes to its starter, unless it already returned as a reply.
  When nothing of the branch is under way (no run, queued input, busy subagent, pending submission or open
  reply-enabled message), it goes as a one-way message with `report: true`, which wakes the starter; otherwise as a
  note, since the branch will run again. Before a report goes out, a judge weighs it: back-and-forth the user drives in
  the branch (an iteration round, an answer to their idea, an acknowledgement) goes as a note instead, while a decision,
  a result, a blocker or a request for the starter reports. The `messages.judge` point asks it; classify provides it
  with one Jev `choice` (about 0.2 s, a fraction of a cent), sending the branch's previous answer (last 600 characters),
  each input's source and first 500 characters, and the final answer's first 1200 to TypeSafe. The `board.route` task
  marks the call before it asks and memoizes the verdict, so a crash in between reports instead of asking twice. The
  verdict goes on the message and in the branch's `board.judged` document by answer entry (`{ answer, report }`, the
  probability it reports; below 0.5 it is a note). Without classify, after 10 s, on any error or a score outside [0, 1]
  the answer reports, with `{ answer, error }` naming only the cause (an HTTP status, `timed out`, `interrupted`): a
  wrong wake costs one turn, a lost answer stalls a flow. A branch's routes run one at a time in answer order: each `board.route` waits for the previous
  one (`board.started.lastRoute`), so a late verdict holds back newer answers rather than being overtaken. In the
  transaction that sends it the work checks run again; a branch that got busy or concluded meanwhile sends the answer
  as a note, which its next report promotes like any work update. A judged note is never promoted. The
  judge's error message is a short cause (classify keeps only `TypeSafe <status>`); a provider's response body never
  crosses it. The message card and the branch's final answer show the verdict as a
  chip. A landing concludes the branch and wakes the starter itself, asking through
  the `workspaces.branches` point this extension provides (`starter`, `underway`).
- **Answers back down.** The primary agent's final answer goes to each branch whose explicit reply or report was an
  input of that run (not concluded, not messaged in the run) with `routed: true`, so a weigh-in reaches the branch.
  Ordinary one-way progress is not a report: it never makes a later user answer route down to that branch. Mixed runs
  still return a weigh-in to genuine branch replies and reports.
- **Results to the asker.** A branch, waking automation or reply-expected `tell` started by @ultimate can own a request.
  New work takes it over if the run reads that request or its current owner's actual output; with several eligible
  requests the agent must select one with `request work`. Hearing a one-way note from an asker does not transfer it.
  Owner output and landing cards inform the agent but never complete the request: it explicitly replies by id.
  A concluded local asker receives that reply, or a failure notice, as a note, so it stays concluded.
- **Everything else wakes:** reply-enabled messages and one-way messages from anyone who is not the recipient's child or
  branch.

Routing cannot loop: an answer to a routed answer is an `echo`, placed as a note that wakes no one and routes no
further. Conversation waits are derived from existing records: work, an open user question, an open agent or remote
request, then a subscribed timer; a branch that only reported waits on nothing. Rows name the wait (`waits on @ultimate`,
`waits on #N`, `waits on ultimate-eval`, or `waits on <timer> · <time>`); a branch waiting on @ultimate also shows
its remote dependency, one hop only. Remote waits poll the target's optional Status progress every 15 seconds and
append ` · run 2/4` (using its label and counts), or ` · not running` when it cannot be reached. The Open messages
popover counts branches the conversation started that currently wait on it, rather than inferring a debt from past
reports. The browser reads `board.started` read-only.

### Messages to the user

A message to `user` shows in the sender's transcript and starts no run. For @ultimate it is its answer: the run ends
without restating it, unless a reply-enabled message it has read is still open or a branch whose reply or report the
run read still waits for its answer: the run goes on to its final answer, which routing sends there. While a user's message it has read is
open, @ultimate's message to the user answers it and, with `questions`, stays open itself, so it can ask one card after
another.

A message to the user without `questions` is a report: it goes one-way, shows no answer box and never waits in the
Inbox, unless it clearly asks something. The `messages.judge` point decides that with one Jev `choice` over the
message text (whole up to 1500 characters, else its first 500 and last 1000; about 0.2 s): the message stays
reply-expected only when the probability that it waits on the user's answer is at least 0.5. Without classify, after
10 s or on any error it goes one-way, so an unanswerable FYI never sits in the Inbox. The tool call memoizes the verdict
and marks the call before it asks, so a replay never asks twice: a crash in between sends it one-way. A send the
sender may not make is refused before the judge sees it. `reply: false` skips the judge, and `questions` keep the message open.

A reply-expected message to the user stays open, and its sender shows as awaiting reply, until the user answers that
message: a Reply with `re` (the answer card or a typed Reply). The delivered input reads `Answer to message N:` before
the reply, so an asker with several cards open never guesses which one it answers; a spoken (voice) reply answers no
card while several are open. Dismissing it closes it with a one-way note to the sender. A branch's question also puts an attention pointer (`board.asked`) in the conversation of the standing agent that
started it (@ultimate when a coordinator, a side chat or no standing agent started it), and the user's answer a
`board.answered` note there; neither starts a run. A branch with an open question shows as `waits on you`.

`questions` (checked in `questions.ts`) render under the message as the questions extension's answer card; see
[Questions](../questions/README.md). While a sender has questions open, its next input is preceded by a `board.open`
line listing them; @ultimate's lists every open question to the user and names `settle`.

`/?conversation=<c>&message=<m>`, such as a notification's link, opens at that question while it is still open, as
`messages:open {conversation, message}` does; otherwise it opens the conversation.

## Ultimate and branches

Talk to `@ultimate` in its own conversation (the first sidebar row; on phones, the top-bar button). It is the standing
orchestrator, not a coding worker. Model-facing text names standing senders `#12 (@ultimate)`, user replies `user`.

`branch { prompt, title?, root?, isolated?: true, images? }` (deferred; offered to definitions that name it) starts a
lineage branch from the explicit root, else the caller's tree root, else the only root, and sends the prompt as a
reply-enabled first message; it returns the branch and message ids. `title` (one line, at most 60 characters) names it
until its summary does. The branch runs the `coordinator` definition (instructions, pinned model and thinking when its
provider has a login, else the default model) with the caller's tools, labelled `coordinator`, and its caller is
recorded in `board.started`.

A branch's decisions go to @ultimate first, which weighs in; the branch then asks the user with a reply-expected message
with `questions` in its own conversation. A report to the user needs no `reply: false`: without questions it goes
one-way unless it asks something.

## Other projects' Ultimates

One @ultimate can message another project's @ultimate, on this machine or over the tailnet; nothing else crosses, and the
message is never the user's.

- **Sender:** codemode `tools.tell({ project, text, reply? })` (@ultimate only) posts the target's `messages.remote`
  action, located as codemode's `{ project }` reads are (`lib/remote.ts`). A failed post throws a sentence naming the
  project and machine. A reply-enabled tell to an Ultimate whose request is still open is refused: use `request reply` by local id instead. A one-way tell is only a note.
- **Target:** `messages.remote { key, text, reply, from: { project, machine } }` delivers to its own primary agent only,
  which reads `Message from @ultimate@<project> on <machine> (another project's Ultimate, not the user)`. A repeated key
  delivers once. A request that expects a reply is refused when the target has no route back to the sender (its
  `remotes` or the cloud register), so the sender's `tell` fails at once instead of waiting for an answer that cannot
  arrive.
- **One hop back:** with `reply`, the answer posts to the sender's
  `messages.remoteReply { key, text, failed, stopped?, interim? }` as a reply that expects none.
- **The reply is the wait.** `board.serving` records one owner per request. Delegation and owner output keep the
  original request open until the receiving agent uses `request reply`. A reply-expected `tell` can own a branch's
  relay request; the receiving agent explicitly replies to that branch's local request id.
- **Failures are loud.** Lost owners fail the request once. An answer that cannot be posted wakes the answering
  @ultimate with the cause and the undelivered text. Two Ultimates never loop: a reply expects no answer.
- **Durable on the sender:** `tell` logs the message and creates the `messages.tell` effect task in one commit; the
  task posts and settles the message `delivered` or `failed`. A crash before it settles posts again with the same
  key, which the target delivers once.

`remote` and `remoteReply` are user-only actions, reached only by another instance's HTTP call. A remote sender shows
as `@ultimate@<project> on <machine>` with a globe mark and a violet accent.

## Document and typed inputs

`Messages` (kind `board`, version 1) is exported on `ROOT_CONVERSATION_ID` as `{ messages: Message[]; next: number }`;
the log keeps the newest 300 items, and transcripts retain delivered inputs. `Message` is in `api.ts`: `from` and `to`
are a conversation id, `'user'` or `'remote'`; `state` is `sent`, `delivered`, `answered`, `dismissed`, `failed` or
`stopped`; `re`, `entry`, `answer`, `error`, `via`, `remote`, `report`, `questions` and `call` are optional.

- `board.message` data: `{ id, from, text, reply, delivery: 'steer' | 'followUp' | 'note', images?, remote?, judged? }`.
- `board.reply` data: `{ id, re, from, text, failed, stopped?, images?, remote?, interim? }`; `stopped` also sets
  `failed`; an `interim` reply is placed as a note (`delivery: 'note'`).
- Each post emits `board.sent` `{ message, from, to, reply, steer }` (`MessageSent`), never the text; replies emit
  nothing.

## User questions and explicit requests

`ask {text, questions, images?}` is the native user-question tool. `message {to: 'user', text, questions, images?}` uses the same handler, validation, receipt, answer-card record and post-tool settlement. A successful typed card ends its tool round, including neighbouring calls, even when an agent request is still owed; `answerText()` retains the admitted card text. `ask` remains direct-only. A nested `message` finishes its script and the rest of that tool round before the shared settlement ends the run. Neither user-question path, final prose nor a one-way update completes an explicit agent request; only `request {id, action: 'reply', text}` does.

## Actions and service

- `remoteProgress({ project }) → { reachable, progress? }`: polls the project's `status/status` action with a short
  timeout. Progress is `{ label, index, total }` when provided. Unreachable or current-project targets return
  `reachable: false`.
- `addresses({}) → { agents, conversations }`: resident names and descriptions, with an id once created, and up to 50
  recent top-level conversation summaries.
- `settle({ messageId, text, dismiss? }) → { id }`: from @ultimate's conversation or its side chat, settles the user's
  open question for them from what they said there. `text` is their answer (with `dismiss`, why it no longer matters);
  the reply records `via`, so the card reads "@ultimate answered for you". An already-answered or dismissed user
  card returns `{ id, alreadySettled: true, state, answer }` with its actual reply, excluding clarifications,
  without posting again. Refused for other callers. With `dismiss`, it also closes @ultimate's own open `tell`
  to another project, `text` as the reason.

There is no user posting action: users type in a conversation or answer a card. `host.want(MessagesApi)` (`api.ts`)
exposes `send`, a one-way message from a conversation, and `answer`, the user's reply to an open message.

## Files

Server side, imported in one direction (`log`, `images`, `addresses`, `questions` → `delivery` → `send` → `route` →
`branch`; `remote` → `delivery`):

- `server.ts`: wiring: the `message` tool, prompt section, hooks, actions, `MessagesApi` and the `workspaces.branches`
  point.
- `send.ts`: `send()`, validation, receipts, and turning a message to the user you owe into that answer.
- `request.ts`: explicit agent-request completion, selection, receipts, and the single corrective nudge.
- `delivery.ts`: the `board.delivery` task, owner-output admission and the `board.settle` task that waits for that input.
- `route.ts`: the `board.route` task: notes, reports (weighed by the judge) and answers back down.
- `judged.solid.tsx`: the judge's verdict chip on a message card and a branch's final answer.
- `outcomes.ts`: fail requests whose owner has stopped, failed or been deleted.
- `remote.ts`: `tell`, the `remote` and `remoteReply` actions.
- `branch.ts`: the `branch` tool.
- `addresses.ts`: resolving `to`, sender names, a subagent's parent and the lander.
- `images.ts`, `questions.ts`, `log.ts`: forwarded images, questions and the `board.open` line, the bounded log.

`api.ts` and `refs.ts` are the contract; `caller.ts` is shared with the browser; the `.solid.tsx` files are the UI.

## UI

There is no Messages surface: everything renders in transcripts. Every sender has a stable accent (`accent.ts`).

- **Cards:** typed messages and replies render as compact cards with Source / Return navigation, showing reply or
  one-way and the delivery mode. A `message` call renders as an outgoing card with its live state; a `branch` call as a
  branch-start card. Final answers name where they went, or "not sent".
- **Compact mode** (@ultimate's conversation): tool calls and thinking fold into “worked · N steps” rows, while
  messages, branch starts, workspace outcomes, setup cards and answers stay. Its messages to you are bubbles in its
  accent with the answer card beneath; one sent from codemode is a bubble too, under a quiet “sent with codemode” line.
  An answer routed back to branches folds to “replied to #id”.
