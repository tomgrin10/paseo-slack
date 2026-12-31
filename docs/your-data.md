# Your data

What Paseo for Slack may read, what it keeps and who else can see it. The short version is in the [README](../README.md#who-can-read-it).

- **It answers one person**: you. Messages from anybody else are ignored and not kept. With a team's app, your Paseo gets only what you write.
- The app asks for `chat:write`, `im:history` and `files:read`: your own chat with it. It can't read your channels or your
  other chats. `assistant:write` is what Slack asks of an app that is an agent. An app made before
  0.1.0-beta.12 may also have `commands`, for an entry in Slack's message menu that isn't used any more.
- With an app of your own it connects out to Slack, and nothing goes to any other service. Nothing on your computer is opened to the
  internet, with a team's app neither.
- **With a team's app** the messages, answers and files go through the relay, on the Cloudflare account of the admin of the app. They
  can read what you write to the app, the answers, the files, and what you forward to it, and can write to your agents
  in your name. If the app was made before 0.1.0-beta.12, they can also read a message that you press its old menu entry on. Join only if you would let them use your computer. Your Paseo
  checks itself that a message is really from Slack ([docs/relay.md](relay.md)).
- The two tokens are files that only your user can read, in Paseo's folder (`plugin-data/slack`). They are never shown
  again, logged or given to an agent. Messages that wait, and files for a day, are kept there too.
- "Open in Paseo" goes through a small page of ours that opens the app. Your computer's and the agent's id are behind the `#` of
  that link, so the page's server never gets them. Slack has the link and the agent's name. Nobody can open anything with it
  whose Paseo isn't connected to your computer.
- What you write goes to the agent you chose, and so to the provider it runs on, like anything you type in Paseo.
- **Remove or start over** in Settings has everything that can be dropped: a setup you began, the app you use, your old app. Each asks
  first, and says what goes here and what stays. With somebody else's app it is **Leave this app**, which takes your computer out of it.
  The app at Slack and its relay at Cloudflare you delete there: Settings keeps both links until you say that it is done.
