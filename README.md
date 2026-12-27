# Slack for Paseo

One Slack app for your Paseo. Write to it from any device, and the plugin you choose gets the message and answers in the
thread. Plugins share the one app, so you set it up once.

- **Set up in Settings, Slack**: Slack opens with the app filled in, you paste its two tokens, and send it a short code.
- **It answers only you.** Everyone else who writes to it is ignored.
- **Nothing is lost** while Paseo restarts or your computer sleeps: what you wrote in the last day is read when it is back.
- **Already use Slack in Follow-up?** Move the app here with one press, and back.
- **No public address.** It connects out to Slack; nothing on your computer is opened to the internet.
- **Agents** can check and change the setup too (`slack_status`, `slack_setup`), once it is set up.

Needs Paseo 0.21 or newer. How it works: [docs/design.md](docs/design.md). Using it from your plugin:
[docs/contract.md](docs/contract.md).

The app asks Slack for `chat:write`, `im:history` and `files:read`: your chat with it, nothing in your channels or other
chats. `commands` is added only when a plugin puts something in the message menu.
