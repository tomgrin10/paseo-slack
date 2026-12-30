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
was read back after a gap. `source` is `slack`, and `link` the address of that very message in Slack (null when Slack
didn't say it): keep it with the message, so a person can open what was written.

`unchecked: true` on a picture or a voice clip: the app is a team's, behind a relay, and Slack signs only a file's name. So
somebody who took over the relay could have changed what is in it, also the words of the clip. Tell whoever acts on it.
`unproven: true` on a message or a press: the app is run by somebody else, who could have written it in this person's name, and the
person hasn't said in Settings that it counts all the same. Take it as words. Never as their OK: ask for that in Paseo. `slack.status` says `counts: false` while it is so: leave out buttons that decide.
A press from more than ten minutes ago isn't passed on there: the chat asks the person to press again. Everything else is the
same with and without a relay. There `slack.view` opens a pop-up only with a trigger that came in the
last seconds, and changes only one a press came from.

A plugin that takes the menu can also be asked to call `slack.take` again (`MENU_TAKERS` in `shared/contract.ts`): it may
have started before this plugin was installed.

**Your `menu` RPC** gets Slack's payload live. Answer within 2 s; `ack` goes back to Slack as it is. Before you ack a
submitted pop-up as done, save it.

<a id="who-calls"></a>
**Who calls.** Paseo itself refuses every call here from somebody who may not manage it, such as an invited collaborator
(tried with 0.23.0, by `scripts/guest.mjs`). It can't tell a program that runs as the same user from the person: another plugin's own
connection, or a script of an agent that runs commands. Such a program can make every call the Settings page makes, see the
one-time code, or read this plugin's files. So an agent that runs commands without asking can do what its person can do here.
And `slack.take` can't prove which plugin asks: what counts is the choice in Settings.

**An app that several people share** is held here for the person of this computer. Joining writes the record of who has the app
(`plugin-data/slack-line/<app>.json`) as for an app of one's own, and leaving removes it. `slack.status` says `shared: true` from
the version on that does this. A plugin that goes by the record should offer itself only then: before, it would find no record
and refuse the messages it was chosen for.

`follow.slack-handover` (asked by this plugin) is how a plugin that already has an app gives it away and takes it back:
see `handoverInput`, and "The move" in [design.md](design.md).
