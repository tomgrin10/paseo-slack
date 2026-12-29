Write to your Paseo agents from Slack. You send a message to an app of your own, the agent you chose gets it as a prompt, and its answer comes back in the thread.

A few messages in a row reach the agent together, and wait while it works. Pictures, forwarded messages and voice messages go along. The agent can ask you something with buttons. When you choose another agent for new messages, the old threads stay with the one that is in them. In Paseo, a message from Slack looks like one of yours, with a link to it, and a line says what was posted.

You need a Slack workspace where you may make an app. Setup is four steps in Settings: Slack opens with the app filled in, you paste two tokens and send the app a short code, so it knows which person it answers. Then you choose who gets your messages: an agent, or another plugin that takes them. Agents can set it up and change it too, with the `slack_setup` tool, but only you can say in Settings which person the app answers.

It answers only that one person and ignores everybody else. The app may write to you, read your own chat with it, and open the files you send it. It can't read your channels or other chats. It connects out to Slack, so nothing on your computer is opened to the internet, and it sends nothing to any other service. The two tokens are kept in files that only your user can read.

What you wrote in the last day is read when Paseo comes back after a restart or a sleeping computer. A button pressed in that time has to be pressed again. Voice messages become text only when the Dictation plugin and ffmpeg are on the computer. Without them the agent gets the recording.

Not created by, affiliated with, or supported by Slack Technologies, LLC.
