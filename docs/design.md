# How it works

Slack gives each message to **any one** of an app's open connections. If two programs connect to one app, each gets part
of the messages. So on one computer one plugin holds the app, and the others ask it. This plugin is that one.

```
Slack ── Socket Mode ──▶ slack-socket ─▶ service ─▶ inbox (saved, then acked) ─▶ the chosen plugin's RPC,
                                            │                                    or agent-chat ─▶ the chosen agent
                                            └─▶ menu (live, within 3 s) ───────▶ the chosen plugin's RPC
Slack ◀── Web API ─────── out / files / views ◀──────────────────────────────── slack.send, slack.file, ...
```

Until somebody sets it up there is no file, timer or connection. Only `slack_setup` is there, so an agent can do it too.

## One owner

`plugin-data/slack-line/<app>.json` says which plugin has the app (`server/line-owner`). Every plugin that could connect
reads it before each connect and each ack. If it can't be read, nobody connects.

Changing hands is a trial of two minutes. `<app>.<trial>.decided` ends it, and that file can be created only once:

- by the new owner, once Slack said hello and everything missed was read back;
- by the old owner, once the time is up or the new one gave up.

Whoever is first wins. A process that was frozen and wakes late finds the file and stays away. A new owner that crashed,
was switched off or removed changes nothing: the time runs out and the old one connects again. After a confirmed move
the old one never takes over by itself, because "off" can just as well be a reload.

An app behind a relay has a record too, though nobody connects to it from here: other plugins learn from it that its messages
come through this one. It is written when this computer has its person there, again at each start and message if it is missing,
and never while another plugin has the app or can't be asked. Disconnecting removes it, unless the app was moved here from
another plugin, which then goes on waiting to get it back.

`server/worker-lock.ts` is about this plugin alone: a reload can start the new worker before the old one has stopped.

## Nothing lost, nothing twice

- A message is on disk before Slack gets its ack, and stays until the taker says it saved it.
- It is known by its chat and `ts`, however it came: live, sent again by Slack, or read back.
- After **every** new connection the chat's history is read from the last handled message on, at most a day back, with
  the replies of the 20 newest threads of the last week. New messages wait for that (20 s at most), so the order stays.
- The place to read on from moves only while connected with nothing left to read back.
- A message older than that place that isn't known is the one unclear case. If the app wrote after it in its thread, it
  was handled and stays out. After that place this rule isn't used: a later answer there can belong to an older question.
- A taker that is away or doesn't answer holds everything that is for it, so the order stays. One that is there and refuses a message
  five times only holds that one: the ones behind it go on, the person is told once in its thread, and it is tried again
  after 1 minute, then ever more rarely up to once an hour, and whenever the taker starts again. Nothing is dropped until
  the person says so.
- A taker can get a message twice (its answer got lost). It drops the second by chat and `ts`.

- Messages are taken in the order they came, one after the other. Only a menu or a button doesn't wait for the others.

What can't be read back: a button press or a message menu press while nobody was connected. It has to be pressed again.

Slack's lower limits for reading history (May 2025) are for apps sold outside its marketplace. An app a workspace makes
for itself keeps the normal ones.

## An agent gets the messages

`server/agent-chat.ts` stands where another plugin's RPC would. The person picks the agent in Settings, or an agent does
it with `slack_setup` (`do: chat, agent: me`).

**In.** What is written in one go is one prompt: 3 s after the last message, 30 s after the first at the latest. Each
thread is a prompt of its own. It waits behind a running turn and never interrupts one. Text and message id are written
down before sending and stay the same at every try; Paseo takes one id only once. The text (`shared/message.ts`) is the
person's words first, then what was with them, then one line with the link to the message: titles, search and other
plugins see the words by themselves. A message that starts like a command gets a line before it. Forwarded words are
marked as somebody else's. How answers get posted (`RULES`) stands once in the session's instructions; only a provider
that takes no instructions gets it with each message. Pictures and voice clips
are files on this computer; a clip is turned into text by the Dictation plugin and ffmpeg when both are there
(`server/voice.ts`, two minutes at most).

**The card** (`client/chat.tsx`). The chat draws such a prompt as the person's own message: words with Slack's formatting,
pictures, voice message, forwarded message, pressed button, and one quiet line with the time and Open in Slack. It is read
back from the text alone, so it needs no call and is there after a restart. Only a picture is asked for (`slack.picture`,
the smaller copy Slack made). Any other message costs a look at its last characters.

**The answer** is what a turn says first after its last work (`turnsOf` in `server/paseo.ts`). What comes after that was
written because a hook spoke to the agent, like a reminder of Follow-up's at the end of a turn, and is not for the person.
Paseo's timeline has no mark for a hook, so calls that only keep a plugin's books are known by name (`BOOKS`), and Claude
ends a message without a call only when it is done.

**Said in Paseo.** Under the turn a row says "Posted in Slack" with the link, or in red why not. It repeats the words only
where the chat doesn't show which ones they were. Paseo keeps such rows until its daemon restarts.

**Out.** When a turn ends, its answer goes into the thread by itself only if:

- every prompt in that turn came from Slack and from one person (Paseo's timeline says which prompts a turn had), and
- the agent didn't write to Slack with a tool in that turn.

Never silence: whatever was asked in Slack and ends without anything in its thread gets one fixed line there (`LINES`),
without a word of the agent's. That is a turn that got anything else in the middle, one without words at its end, one that
failed or was stopped, one that can't be read, an answer Slack refuses for good, an agent that was archived, and a thread
whose answer went into a newer one. When the agent has waited a minute for a permission in Paseo, each thread that waits
for it hears that too, once. A turn that nothing from Slack is part of says nothing, whatever happens in it.

What ended while this plugin was away is looked up at the start, and so is a prompt that an idle agent has had for 30 s
without any turn that shows it. Paseo's timeline doesn't say how a turn ended, so without words at its end such a turn gets
"I can't tell how it ended". Answers are Slack `markdown` blocks, cut at 12,000 characters.

**Tools.** `slack_send` and `slack_ask` (buttons) are there only for the chosen agent, and for one that is in a thread, which
can write only there. Every call checks that again. The result of each says that nothing else of this turn is posted by itself, so the answer has to go out the same
way. A session that was open before gets them once it is idle: it is opened again, never while it works. The first
press on a question counts, and goes to the agent that asked.

**Not there any more.** An archived agent gets nothing. New messages for it wait in the inbox, also those that were being
collected, and go to whoever is chosen next. Its threads go to the chosen one.

**Who gets them.** They are a person's private messages, and any agent has `slack_setup`. So it first says what would change
and asks for `confirm` when somebody else is chosen already, and every change, from Settings too, is said in the chat:
"From now on <name> gets your new messages. A thread stays with whoever is in it."

## A thread stays with whoever is in it

Choosing somebody else is about new messages. A reply in a thread goes to the agent or plugin that is in that thread
(`server/threads.ts`, the newest 500), also while nobody is chosen.

- Whoever got a message is in its thread. So is an agent that began one with a tool, and the chosen plugin when a message was
  sent with `slack.send`: Paseo doesn't say which plugin called.
- A thread nobody is known for, like one from before this was kept, goes to the chosen one, who is in it from then on.
- The chosen one takes a thread over when its agent is archived, or its plugin refuses the message or has been away for ten
  minutes, counted from when this run found it away (an update takes seconds, and so does a start). The thread says so once.
- Somebody who is away holds up only what is for them. Everything else goes on, each in its order.
- A message that was refused and set aside goes to the next one that is chosen, whoever is in its thread.

## The move

Follow-up had a Slack app before this plugin. One press in Settings moves it:

1. This plugin asks for the app. Follow-up closes its connection, starts the trial, and answers with the **folder** of its
   keys and the last handled messages. No key goes through a call.
2. This plugin copies the keys (0600), checks them with Slack, connects, reads back, confirms.
3. Follow-up sees the record and puts its keys aside (`*.moved`), so an older version of it finds none and can't connect.

During the trial messages already go to Follow-up's inbox through its RPC, so one that came before a failed move isn't
lost. The way back is the same with the sides changed. Plugins without the handover are only asked whether they are
connected; then Settings says to update them first. "It didn't answer" is never read as "it has none".

## A new app beside the one that runs

Somebody who has an app can set up another one, for example with a newer relay, and go on using theirs meanwhile
(`server/apps.ts`). Each app has a folder with everything it keeps, and a `SlackService` of its own. The first app's is
`plugin-data/slack` itself, the others' are in `apps/<id>` under it. `apps.json` says which one is in use, which one is being
set up, and which one is kept. Writing that file is the whole switch, so there is no moment without an app to use.

1. The new one is set up like any first app, and touches nothing of the one in use.
2. Once its person is in, it takes over by itself, with the same agent, the same choice for the message menu and the same name.
   The old one says in its chat that it isn't used now, clears its Home tab, stops, and then the file is written. If Paseo is stopped in between, the
   next start uses the old one until the file is written, and tries again.
3. Before the switch the other people in the old app are counted. The page and `slack_setup` say how many are still in it. Their
   computers use its relay themselves, so it goes on working for them. They aren't told by themselves: invite them to the new one first,
   because once the old one is forgotten here nobody can let anybody in or put anybody out there.
4. The old one is kept as it was, and doesn't run. "Go back to it" is the same switch the other way. What was written to it
   meanwhile waits at its relay for up to a day, or in the chat's history, and is read then.
5. "Forget it" is there once a message has come to the new one. It forgets the old app here, which can't be undone. Where that app and its
   relay are deleted stays on the page until the person says that it is done (`removed.json`).

An answer the agent still owed in the old chat isn't posted there after the switch. It is in Paseo. Somebody who is in another
person's team app leaves that one first.

`key-left.json`, the reminder to delete a key at Slack, is in `plugin-data/slack` for all apps: the key is the person's, not an
app's, and the reminder outlives the app it was used for. `removed.json` beside it has the links of apps that were removed here: the page at
Slack, the relay's name and its page at Cloudflare, and no key.

**Removing the app in use** (`remove` in `server/apps.ts`) needs no token. While its relay answers, the other people are taken out first. When
one of them can't be, it stops and says who is still in, and a second press removes it anyway. Then a new app that is being set up, or the old
one, is there by itself, or nothing is. **A setup can be stopped at any step**, also while the relay is being made: what is at Cloudflare
of it is deleted while the plugin still has the token it was made with, and later only its links are left.

`apps.lock` is held by one worker, like `worker.lock` of each app: during a reload the second one waits, and reads the file only then.

## The page in Settings

The first page is short: how it is, with the one thing to do when something is wrong, what is still to do once, and a row for everything else.
A row opens its place instead of the page, with a way back (`client/places.tsx`). In a browser the keyboard goes to the way back, and afterwards to
the row it came from; when a step or a question takes a pressed button away, it goes on in what came instead. `scripts/shots.mjs --keys` goes
through all of it without a mouse. There is one main button at most.

While something is being set up, only the step they are at is shown. An app of one's own has four: make the app, the app-level token, install it and the bot token, say hello.
Pressing Create opens Slack and step 2 at once; nothing here can know whether the app was made, so step 1 gets its tick
with the first token. The app-level token comes first because it carries the app's id: from then on every button opens that
app's own page. The bot token is copied from Install App, where Slack shows it after installing. A token pasted in the other
step's box is still taken for what it is.

The app's picture is optional and comes after all that. Slack has a call for it (`apps.icon.set`), but only for an app
configuration token, which is copied by hand and lives 12 hours. So the page saves the picture and opens the app's page.

## An agent in Slack's eyes

Slack knows apps that are agents: it marks them and lists them together. The apps made here are such from the start (`slackManifest` in
`shared/slack.ts`): `features.agent_view`, the permission `assistant:write`, and Slack's Tasks tab switched off, because nothing here fills it.
Two events come with it. `agent_session_stopped` is Slack's Stop button. `app_home_opened` is there because Slack's own check of the text asks
for it; it is answered and dropped.
`app_context_changed`, which tells what the person is looking at in Slack, isn't asked for.

- **When Slack refuses it**, the app is made without the agent part, and one sentence says so. "Set it up for me" does that by itself, once
  (`server/relay/make-app.ts`); when it refuses only the permission at Allow, the next link asks without it. By hand a press on "Make it without the agent part" changes the text.
- **An app from before** stays as it is. "Make it an agent" in Settings has the steps and says first that Slack doesn't let you take it back, and that it
  needs one new permission, so a new install. An app of one's own gets its whole new text to paste, and what its token may do says when it is done.
  For a team's app the text isn't offered: the relay's address in it isn't kept once the owner is in, and a text without it would cut everybody off.
  The steps use Slack's own switch instead, and the person says when it is done (`agent-done`), because its new token doesn't come here. The page then says whose word that is, and shows the steps again on a press (`agent-not-done`).

- **Slack shows that the agent works** (`agents.sessions.setStatus`; `showDue` in `server/agent-chat.ts`) from when the agent has a message until its
  answer is in the thread. While it waits for an OK in Paseo, Slack is told that too. What Slack was told is on disk before, so it is also ended
  after a restart. Slack forgets it after an hour, so it is told again before that. An app that is no agent asks for nothing, and after a refusal
  it is quiet for an hour. An answer never waits for any of this.
- **Stop in Slack** stops the turn that a message of this thread is in (`halt`), all of it, and the thread says so. What the agent doesn't have yet it
  never gets. If the agent is on something else, that goes on: the thread says so, and the message is stopped as soon as its turn runs. What was written after the press goes on.
  If that has joined the same turn, the turn goes on too.

Known limits: all of it was tried only with the stand-in for Slack. Paseo stops whatever runs, without a way to name the turn: one that ends between
the look and the stop can cost the next one. When a plugin answers instead of an agent, Slack doesn't show that it works, and Stop does nothing. A team's
app needs a relay from this version or later. The names on Slack's page for a team's app are from Slack's documentation.

## Keys and people

Two files, 0600, read by `server/line.ts` alone. A key is never returned, logged, or put in an error, and is cut out of
every text on its way to Slack. Files are downloaded with it only from `files.slack.com`.

Every message, file and choice is stored with its person's id, though there is one person today, so sharing the app needs
no other format. A person is connected by sending a one-time code to the app: five tries per sender, ten minutes.

## Its own connection to Paseo

A plugin can call another one, or an agent, outside a request of its own only as a client of Paseo (`server/paseo.ts`). The
kit's `daemonAccess` gets it in, also when Paseo has a password: Paseo's own socket for the user it runs as (0.22 and
newer), else `PASEO_PASSWORD` or `PASEO_PASSWORD_FILE`, else the credential older versions leave in Paseo's folder. It is
asked again for every connect.
