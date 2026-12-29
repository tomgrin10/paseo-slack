# Paseo for Slack

Write to your Paseo agents from Slack. You send a message to an app of your own, the agent you chose gets it as a prompt,
and its answer comes back in the thread.

![A question with a chart, sent from Slack, in the agent's chat in Paseo, with the agent's answer and a line that says it was posted in Slack](docs/media/chat.png)

All pictures come from a test Paseo with a stand-in for Slack. Names, messages and numbers are invented.

## Install

```sh
paseo plugin install npm:paseo-slack
```

Then open **Settings, Plugins, Paseo for Slack**. It needs Paseo 0.21 or newer and a Slack workspace where you may make an app.

## Set it up

Four steps, one open at a time:

1. **Make the app.** Slack opens with everything filled in. You pick the workspace and press Create.
2. **Get the app-level token** and paste it.
3. **Install it and get the bot token**, and paste that too.
4. **Say hello.** You send the app a short code, so it knows which person it answers.

Then choose who gets your messages. An agent can walk you through it as well, with the `slack_setup` tool.

![The setup in Settings: four steps, the second one open, with a drawing of Slack's page beside the box for the token](docs/media/setup.png)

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
- **Shown in the chat.** A message from Slack looks like one of yours, with a link to it, and a line says what was posted.
- **Nothing is lost** while Paseo restarts or your computer sleeps. What you wrote in the last day is read when it is back.
  A button pressed in that time has to be pressed again.

![A voice message as text, and a forwarded message with its sender and link, each with the agent's answer and a line that says it was posted in Slack](docs/media/messages.png)

Two programs can't share one Slack app: each would get only a part of the messages. So other plugins can use this one's
instead of each asking you for an app of its own. How: [docs/contract.md](docs/contract.md). If Follow-up has a Slack app
already, it can move here with one press, and back, once your Follow-up can hand it over. Settings says when it can't yet.

## Your data

- **It answers one person**: you. Messages from anybody else are ignored and not kept.
- The app asks for `chat:write`, `im:history` and `files:read`: your own chat with it. It can't read your channels or your
  other chats. `commands` is added only when a plugin puts something into Slack's message menu.
- It connects out to Slack. Nothing on your computer is opened to the internet, and nothing goes to any other service.
- The two tokens are files that only your user can read, in Paseo's folder (`plugin-data/slack`). They are never shown
  again, logged or given to an agent. Messages that wait, and files for a day, are kept there too.
- "Open in Paseo" goes through a small page of ours that opens the app. Your computer's and the agent's id are behind the `#` of
  that link, so the page's server never gets them. Slack has the link and the agent's name. Nobody can open anything with it
  whose Paseo isn't connected to your computer.
- What you write goes to the agent you chose, and so to the provider it runs on, like anything you type in Paseo.
- **Disconnect** in Settings deletes the tokens. The app itself you delete on Slack's page.

## More

How it works: [docs/design.md](docs/design.md). For other plugins: [docs/contract.md](docs/contract.md).
Working on it: [AGENTS.md](AGENTS.md).

Not created by, affiliated with, or supported by Slack Technologies, LLC. Slack is a trademark and service mark of Slack
Technologies, Inc., registered in the U.S. and in other countries. MIT license.
