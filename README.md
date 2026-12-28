# Slack for Paseo

One Slack app for your Paseo. Write to it from any device, and the agent or plugin you choose gets the message and
answers in the thread. Plugins share the one app, so you set it up once.

- **Set up in Settings, Slack**: Slack opens with the app filled in, you copy two tokens with one step open at a time, and send it a short code. It can have a picture too.
- **It answers only you.** Everyone else who writes to it is ignored.
- **Nothing is lost** while Paseo restarts or your computer sleeps: what you wrote in the last day is read when it is back.
- **Already use Slack in Follow-up?** Move the app here with one press, and back.
- **A thread stays with whoever is in it.** Choose another agent for new messages, and the old threads go on as they were.
- **Your Assistant can write for another agent.** The message says which one, and your reply goes straight to it.
- **Any agent can have your messages.** It gets pictures, forwarded messages and voice clips too, and can ask you
  something with buttons. Voice clips become text with the Dictation plugin and ffmpeg.
- **Only what's for you.** The agent's answer is posted when your message started its work. What it does for others stays
  in Paseo.
- **No public address.** It connects out to Slack; nothing on your computer is opened to the internet.
- **Agents** can set it up, check it and change it too, with one tool: `slack_setup`. Who the app answers, only you set, in Settings.

Needs Paseo 0.21 or newer. How it works: [docs/design.md](docs/design.md). Using it from your plugin:
[docs/contract.md](docs/contract.md).

The app asks Slack for `chat:write`, `im:history` and `files:read`: your chat with it, nothing in your channels or other
chats. `commands` is added only when a plugin puts something in the message menu.
