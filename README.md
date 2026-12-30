# Paseo for Slack

Write to your Paseo agents from Slack. You send a message to an app of your own, the agent you chose gets it as a prompt,
and its answer comes back in the thread.

![A question with a chart, sent from Slack, in the agent's chat in Paseo, with the agent's answer and a line that says it was posted in Slack](docs/media/chat.png)

All pictures come from a test Paseo with a stand-in for Slack. Names, messages and numbers are invented.

## Install

```sh
paseo plugin install tomgrin10/slack
```

Then open **Settings, Plugins, Paseo for Slack**. It needs Paseo 0.21 or newer and a Slack workspace where you may make an app.

## Set it up

Choose **Just for me**. The page then shows one step at a time:

1. **Make the app.** Slack opens with everything filled in. You pick the workspace and press Create.
2. **Get the app-level token** and paste it.
3. **Install it and get the bot token**, and paste that too.
4. **Say hello.** You send the app a short code, so it knows which person it answers.

Then choose who gets your messages. An agent can walk you through the setup as well, with the `slack_setup` tool.

![The setup in Settings: step 2 of 4, with a drawing of Slack's page and the box for the token](docs/media/setup.png)

## One app for your team

Instead of an app each, a team can share one. Each message goes to the Paseo of whoever wrote it.

**One person sets it up**, under "For my team" in the same place:

1. Press "Set it up". It puts a small program, the relay, on Cloudflare, where it runs for free. Then sign in there, or make an account, and claim it.
2. Get a key from Slack and paste it. Paseo makes the app with it, keeps it only in memory, and ends it afterwards.
   Settings then asks you to delete it at Slack, because the refresh key beside it goes on working.
3. Press Allow in Slack.

**Everybody else joins with a link.** The one who set it up copies it and sends it, also to a channel: there is no key in it. You paste
it under "My team has an app already", press "Join with Slack" and then Allow. Both of you see the same short code, and they let you in.

![Settings: the first of three steps for one app for a team](docs/media/team.png)

This part is new. Its known limits:

- Most of it was tried only with stand-ins for Slack and Cloudflare. A workspace may ask an admin before somebody can sign in or an app is installed.
- The computer of the admin of the app has to be on while somebody joins. After that it doesn't.
- Nobody can check for you who runs an app. Make sure who sent you the link.
- Cloudflare's free plan ends a day at 100,000 requests. Slack brings the messages again later.

## What it does

- **Answers in the thread.** The agent's answer is posted by itself when your message started its work. What it does for
  others stays in Paseo. When there is no answer to post, the thread says why.
- **One prompt for what you write in one go.** A few short messages in a row reach the agent together, and wait while it works.
- **Pictures, forwarded messages and voice messages** go along. A voice message becomes text on your computer when the
  Dictation plugin and ffmpeg are there. Without them the agent gets the recording.
- **Buttons.** The agent can ask you something in Slack, and you answer with a press.
- **A thread stays with whoever is in it.** Choose another agent for new messages, and the old threads go on as they were.
- **The Home tab says who answers.** At the top of the chat in Slack: the agent's name, and "Open in Paseo". An app that you
  made before has it switched off, and Settings says what to switch on.
- **An agent in Slack too.** Slack marks the app as an agent and lists it with your other agents. An app that you made before
  can become one: Settings has the steps, and Slack doesn't let you take that back.
- **Slack shows that the agent works** on your message, if the app is an agent there, and Slack's Stop button stops it. It stops
  the work your message is in, not what the agent does for others. When another plugin gets your messages, Slack shows neither.
- **Shown in the chat.** A message from Slack looks like one of yours, with a link to it, and a line says what was posted.
- **Nothing is lost** while Paseo restarts or your computer sleeps. What you wrote in the last day is read when it is back.
  A button pressed in that time has to be pressed again.

![A voice message as text, and a forwarded message with its sender and link, each with the agent's answer and a line that says it was posted in Slack](docs/media/messages.png)

Two programs can't share one Slack app: each would get only a part of the messages. So other plugins can use this one's
instead of each asking you for an app of its own. How: [docs/contract.md](docs/contract.md). If Follow-up has a Slack app
already, it can move here with one press, and back, once your Follow-up can hand it over. Settings says when it can't yet.

## Your data

- **It answers one person**: you. Messages from anybody else are ignored and not kept. With a team's app, your Paseo gets only what you write.
- The app asks for `chat:write`, `im:history` and `files:read`: your own chat with it. It can't read your channels or your
  other chats. `assistant:write` is what Slack asks of an app that is an agent. `commands` is added only when a plugin puts
  something into Slack's message menu; a team's app always asks for it.
- With an app of your own it connects out to Slack, and nothing goes to any other service. Nothing on your computer is opened to the
  internet, with a team's app neither.
- **With a team's app** the messages, answers and files go through the relay, on the Cloudflare account of the admin of the app. They
  can read what you write to the app, the answers, the files, and any message you use the app's menu on, and can write to your agents
  in your name. Join only if you would let them use your computer. Your Paseo
  checks itself that a message is really from Slack ([docs/relay.md](docs/relay.md)).
- The two tokens are files that only your user can read, in Paseo's folder (`plugin-data/slack`). They are never shown
  again, logged or given to an agent. Messages that wait, and files for a day, are kept there too.
- "Open in Paseo" goes through a small page of ours that opens the app. Your computer's and the agent's id are behind the `#` of
  that link, so the page's server never gets them. Slack has the link and the agent's name. Nobody can open anything with it
  whose Paseo isn't connected to your computer.
- What you write goes to the agent you chose, and so to the provider it runs on, like anything you type in Paseo.
- **Remove or start over** in Settings has everything that can be dropped: a setup you began, the app you use, your old app. Each asks
  first, and says what goes here and what stays. With somebody else's app it is **Leave this app**, which takes your computer out of it.
  The app at Slack and its relay at Cloudflare you delete there: Settings keeps both links until you say that it is done.

## More

How it works: [docs/design.md](docs/design.md). For other plugins: [docs/contract.md](docs/contract.md).
Working on it: [AGENTS.md](AGENTS.md).

Not created by, affiliated with, or supported by Slack Technologies, LLC. Slack is a trademark and service mark of Slack
Technologies, Inc., registered in the U.S. and in other countries. MIT license.
