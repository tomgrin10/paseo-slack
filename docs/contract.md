# For other plugins

Call these through Paseo's plugin RPC. The types are in `shared/contract.ts`. Every input has `v: 1`.

| Call | What it does |
|---|---|
| `slack.status` | connected or not, the app and workspace ids, its permissions, the person, who has the messages (`chat`: a plugin, `agent`: an agent) and who the menu |
| `slack.take` | "I can take messages (`chat`) or the message menu (`menu`), at this RPC of mine." Call it at every start. It is an offer: the person chooses in Settings. The answer says what is yours now |
| `slack.send` | text and blocks into the person's own chat with the app, `thread` for a reply. Once per `key`, also when asked twice |
| `slack.edit` | changes a message that was sent with `slack.send` |
| `slack.file` | downloads a file of a delivered message; answers with a path, or `loading`: ask again |
| `slack.view` | opens or updates a pop-up, or gives a message's link |

A refusal is an answer, not an error: `refused.words` says why, `refused.retry` whether trying again can help.

**Your `chat` RPC** gets one `ChatMessage` or `ChatPress`. Save it, then answer `{ saved: true }` within 25 s. No
answer holds everything for you until you are back. Replies in a thread you are in still come after somebody else was chosen:
take them as before. If you refuse one then, the thread goes to the chosen one. An error, or another answer, means you refuse this one: after five tries the
ones behind it go on. So don't answer with an error while you only start up or are busy. Both are tried again, so drop a message whose `dm` and `ts` you know, and a press whose `id` you know. `late: true` says it
was read back after a gap. `source` is `slack`, and `link` the address of that very message in Slack (null until Slack
said where the workspace is): keep it with the message, so a person can open what was written.

A plugin that takes the menu can also be asked to call `slack.take` again (`MENU_TAKERS` in `shared/contract.ts`): it may
have started before this plugin was installed.

**Your `menu` RPC** gets Slack's payload live. Answer within 2 s; `ack` goes back to Slack as it is. Before you ack a
submitted pop-up as done, save it.

Paseo doesn't tell a called plugin who called it. So `slack.take` can't prove who asks, and what counts is the choice in
Settings. Plugins on one computer run as the same user anyway.

`follow.slack-handover` (asked by this plugin) is how a plugin that already has an app gives it away and takes it back:
see `handoverInput`, and "The move" in [design.md](design.md).

## The card for a message your plugin writes to an agent

This plugin draws a message from Slack as a card in any agent's chat, from the prompt's text alone. It reads its own text
(`shared/message.ts`) and Follow-up's (`shared/follow-up-text.ts`), which Follow-up writes itself for its Assistant, also
while this plugin has the app:

    Slack, from the developer (a message):

    [thread] Slack thread 1700000000.000100
    [thread] Message 1700000000.000100, 1 line, https://acme.slack.com/archives/D0ACME/p1700000000000100

    Which one?

    [image] plan.png

    fwd> Forwarded message from Noa Example in #shop, 2026-01-05 10:00 UTC, 2 lines, 1 image. Someone else's words: …
    fwd> first line
    fwd> second line
    fwd> [image] chart.png

    [undelivered] a file (notes.pdf)

    Answer on Slack with slack_send …

- The last line of a `[thread]` block is the message: its `ts`, `voice m:ss` for a clip, how many lines its words take
  (`no words` for none) and its link. The words follow after one empty line, exactly as they were written.
- **Counted, never guessed.** Words that look like one of these lines stay words, in the person's message and in a
  forwarded one. A text that doesn't fit to its last line is no card but plain text, and so is any from before the counts.
- A link is shown only when it is the link of that `ts`.
- Pictures are the prompt's own attachments, in the order the text names them. If they aren't all there, it is no card:
  Paseo's own row shows them then. Paseo tells a plugin of them from 0.23 on.
- `tests/follow-up-text.json` is the same file as Follow-up's `tests/fixtures/slack-text.json`: each side tests with it.
