<img src="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/assets/icon.png" width="80" height="80" alt="Paseo for Slack icon">

# Paseo for Slack

[![npm version](https://img.shields.io/npm/v/paseo-slack?style=for-the-badge&color=cb3837)](https://www.npmjs.com/package/paseo-slack)
[![npm downloads](https://img.shields.io/npm/dm/paseo-slack?style=for-the-badge&color=cb3837)](https://www.npmjs.com/package/paseo-slack)
[![Paseo](https://img.shields.io/badge/Paseo-%E2%89%A5%200.21.0-8A63D2?style=for-the-badge)](https://paseo.sh/plugins/tomgrin10/slack)
[![License](https://img.shields.io/github/license/tomgrin10/paseo-slack?style=for-the-badge&color=2563eb)](LICENSE)

**Write to your Paseo agents from Slack.**

You write to an app of your own in Slack. The agent you picked gets the message, and its answer comes back in the thread. Your computer stays closed to the internet.

**Forward any message to the app**, from a channel or a chat, and your agent gets it with its pictures.

<p>
<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/docs/media/slack-hero-light.png">
  <img alt="Left, a drawing of a phone: a short question and answer about new shoes, then a question about a chart, sent in Slack, and the answer of the agent Shop site in its thread. Right, the same question with its chart in the chat in Paseo, marked From Slack, the answer, and a line that says Posted in Slack" src="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/docs/media/slack-hero.png">
</picture>
</p>

<sub>The phone is a drawing. The pictures come from a test Paseo with a stand-in for Slack. All names, messages and numbers are invented.</sub>

## Install

```sh
paseo plugin install npm:paseo-slack
```

Or press Install on its [plugin page](https://paseo.sh/plugins/tomgrin10/slack).

You need Paseo 0.21 or later, and a Slack workspace where you may make an app.

## Ask, answer, go on

<p>
<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/docs/media/slack-talk-light.gif">
  <img alt="A question from Slack arrives in the Paseo chat, and the answer comes back in the thread. Then the agent asks where the new price page should go first. A press on Staging in Slack reaches it, and it goes on" src="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/docs/media/slack-talk.gif">
</picture>
</p>

- **The answer comes by itself**, in the thread of your message. When there is none to post, the thread says why.
- **Slack shows that the agent works** on your message, if the app is an agent in Slack. Slack's Stop button stops the work your message is in, not what the agent does for others. When another plugin gets your messages, both depend on that plugin. Tried only with a stand-in for Slack so far.
- **Buttons.** The agent can ask you something in Slack, and you answer with a press.
- **A few messages in a row** reach the agent together, and wait while it works.
- **A thread stays with its agent.** Pick another one for new messages, and the old threads go on as they were.
- **Nothing is lost** while Paseo restarts or your computer sleeps. It reads what you wrote in the last day once it is back. Only a button has to be pressed again.

## Send more than text

<p>
<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/docs/media/slack-messages-light.png">
  <img alt="A chat in Paseo with two messages from Slack: a voice message as text, and a forwarded message with its sender and channel. Under each is the answer of the agent, and a line that says Posted in Slack" src="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/docs/media/slack-messages.png">
</picture>
</p>

**Forward a message** to the app, and add what you want done with it. The agent gets its words and pictures, who wrote it and where. Pictures and voice messages of your own go along too. Of any other file the agent gets only the name.

A voice message becomes text on your own computer when [Dictation](https://github.com/tomgrin10/paseo-dictation) and ffmpeg are there. Without them the agent gets the recording.

## Set it up

In **Settings → Plugins → Paseo for Slack**, choose **Just for me**. The page shows one step at a time:

1. **Make the app.** Slack opens with everything filled in. You pick the workspace and press Create.
2. **Paste the app-level token.**
3. **Install the app and paste the bot token.**
4. **Say hello.** You send the app a short code, so it knows which person it answers.

<p>
<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/docs/media/slack-setup-light.png">
  <img alt="Step 2 of 4 in Settings: Get the app-level token, with three short instructions, a drawing of where to press in Slack, and the box to paste it" src="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/docs/media/slack-setup.png">
</picture>
</p>

Then pick who gets your messages. That and everything else is on one page:

<p>
<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/docs/media/slack-page-light.png">
  <img alt="The page in Settings: It works. Shop site answers. Below it the rows Who answers, How it looks in Slack, Something doesn't work, and Remove or start over" src="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/docs/media/slack-page.png">
</picture>
</p>

Slack lists the app with your other agents. Its Home tab says which agent answers and opens it in Paseo. Both were tried only with a stand-in for Slack so far. If you made your app with an older version, Settings shows how to switch both on.

## One app for your team

A team can share one app. Each message goes to the Paseo of whoever wrote it.

<p>
<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/docs/media/slack-team-light.png">
  <img alt="The page of the one who set it up: Invite somebody, and under Who is in, You as Admin and Sam Example, connected, with a button to remove them" src="https://raw.githubusercontent.com/tomgrin10/paseo-slack/main/docs/media/slack-team.png">
</picture>
</p>

- **One person sets it up**, under **For my team**, in three steps: put a small program, the relay, on Cloudflare, where it is free; paste a key from Slack; press Allow.
- **Everybody else joins with a link.** You both see the same short code, and the one who set it up lets you in.

Before you share or join one:

- **Whoever runs the app can read** what you write and forward to it, the answers and the files, and can write to your agents in your name. Join only if you would let them use your computer, and make sure who sent you the link.
- **It is new.** Most of it was tried only with stand-ins for Slack and Cloudflare. Your workspace may want an admin's OK first.
- While somebody joins, the computer of the person who runs it has to be on.
- Cloudflare's free plan ends a day at 100,000 requests. Slack brings the messages again later.

## For agents

- `slack_setup`: set the app up and change its settings. Only you can say in Settings which person the app answers.
- `slack_send`: write to you in the thread while it still works.
- `slack_ask`: ask you something with buttons.

The last two work only for the agent you picked, and for one that still has a thread with you.

## Who can read it

- **It answers one person: you.** Messages from anybody else are ignored and not kept.
- **It sees only your own chat with it**, not your channels or other chats, unless you forward something.
- **With an app of your own**, Paseo talks to Slack directly and to nobody else. What you write goes to your agent, and so to the provider it runs on.
- **The two tokens** stay in files that only your user can read. They are never shown again, logged or given to an agent.
- **Remove or start over** in Settings drops all of it, and says what you still have to delete at Slack.

Every permission, file and link: [your data](docs/your-data.md).

## With other plugins

Two programs can't share one Slack app: each would get only some of the messages. So other plugins can use this one's app instead of asking you for their own: [how](docs/contract.md). If [Follow-up](https://github.com/tomgrin10/paseo-follow-up) has a Slack app already, it can move here with one press, and back.

## Development

```sh
npm ci
npm run verify
paseo plugin install .
```

`scripts/shots.mjs` runs everything in a Paseo of its own, with stand-ins for Slack and Cloudflare, and takes a picture of every state of the settings page. How it is built: [the design](docs/design.md), [the relay](docs/relay.md).

<!-- other-plugins:start (generated from paseo-plugin-kit's other-plugins/plugins.mjs; refresh with `npm run readme:other-plugins`) -->

<!-- prettier-ignore-start -->

## Other plugins

| | Plugin | What it does |
| --- | --- | --- |
| <a href="https://paseo.sh/plugins/tomgrin10/attach-secrets"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-attach-secrets/main/assets/icon.png" width="32" height="32" alt=""></a> | [Attach Secrets](https://paseo.sh/plugins/tomgrin10/attach-secrets) | Give an agent a key or password without pasting it into the chat. |
| <a href="https://paseo.sh/plugins/tomgrin10/edit-messages"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-edit-messages/main/assets/icon.png" width="32" height="32" alt=""></a> | [Changed my mind](https://paseo.sh/plugins/tomgrin10/edit-messages) | Edit and delete messages you already sent; the agent gets a short correction. |
| <a href="https://paseo.sh/plugins/tomgrin10/defer"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-defer/main/assets/icon.png" width="32" height="32" alt=""></a> | [Defer](https://paseo.sh/plugins/tomgrin10/defer) | Send a message to an agent later: after a delay, at a set time, or when your usage resets. |
| <a href="https://paseo.sh/plugins/tomgrin10/dictation"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-dictation/main/assets/icon.png" width="32" height="32" alt=""></a> | [Dictation](https://paseo.sh/plugins/tomgrin10/dictation) | Dictate with a local model, and never lose a recording. |
| <a href="https://paseo.sh/plugins/tomgrin10/follow-up"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/main/assets/icon.png" width="32" height="32" alt=""></a> | [Follow-up](https://paseo.sh/plugins/tomgrin10/follow-up) | Every agent, one inbox: what all your agents need from you, ranked. |
| <a href="https://paseo.sh/plugins/tomgrin10/switcher"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-switcher/main/assets/icon.png" width="32" height="32" alt=""></a> | [Navigator](https://paseo.sh/plugins/tomgrin10/switcher) | Back and forward through the workspaces, sessions and pages you visited. |
| <a href="https://paseo.sh/plugins/tomgrin10/voice"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-by-voice/main/assets/icon.png" width="32" height="32" alt=""></a> | [Paseo by voice](https://paseo.sh/plugins/tomgrin10/voice) | Talk with one of your agents in the ChatGPT or Claude app, when your hands are busy. |
| <a href="https://paseo.sh/plugins/tomgrin10/send-to-paseo"><img src="https://raw.githubusercontent.com/tomgrin10/send-to-paseo/main/plugin/assets/icon.png" width="32" height="32" alt=""></a> | [Send to Paseo](https://paseo.sh/plugins/tomgrin10/send-to-paseo) | Start an agent on the GitHub or Graphite pull request you're looking at. |
| <a href="https://paseo.sh/plugins/tomgrin10/smart-session"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-smart-session/main/assets/icon.png" width="32" height="32" alt=""></a> | [Smart Session](https://paseo.sh/plugins/tomgrin10/smart-session) | See when your plan runs out, and let agents compact themselves at a safe point. |
| <a href="https://paseo.sh/plugins/tomgrin10/transcript-search"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-transcript-search/main/assets/icon.png" width="32" height="32" alt=""></a> | [Transcript Search](https://paseo.sh/plugins/tomgrin10/transcript-search) | Find what was said in any past session, on every connected host. |
| <a href="https://paseo.sh/plugins/tomgrin10/transfer"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-transfer/main/assets/icon.png" width="32" height="32" alt=""></a> | [Transfer](https://paseo.sh/plugins/tomgrin10/transfer) | Copy or move a workspace to another host, with its history and conversations. |
| <a href="https://paseo.sh/plugins/tomgrin10/vitals"><img src="https://raw.githubusercontent.com/tomgrin10/paseo-vitals/main/assets/icon.png" width="32" height="32" alt=""></a> | [Vitals](https://paseo.sh/plugins/tomgrin10/vitals) | CPU, RAM and disk meters, and how much memory each agent uses. |

<!-- prettier-ignore-end -->

<!-- other-plugins:end -->

## License

[MIT](LICENSE) © 2026 Tom Gringauz.

Not created by, affiliated with, or supported by Slack Technologies, LLC. Slack is a trademark and service mark of Slack Technologies, Inc., registered in the U.S. and in other countries.
