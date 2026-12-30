# Paseo for Slack

Paseo 0.21.0 or newer. One plugin holds the Slack app; others use it (`docs/design.md`, `docs/contract.md`: read both first).

- **Never connect a test or a dev run to the real Slack.** A second connection swallows somebody's messages. Tests use
  `tests/support/fake-slack.ts`; `PASEO_SLACK_API` accepts only this computer's own addresses.
- **Off means nothing**: no file, timer, connection or call until it is set up (`tests/service.test.ts`). Only the
  `slack_setup` tool is there, so an agent can set it up.
- **A relay may be anybody's.** Only what Slack signed counts, and nothing the relay says reaches a person or an agent as this
  plugin's words (`docs/relay.md`, `tests/relay-safety.test.ts`). A change in `relay/` or `shared/relay/`: run
  `node scripts/relay-modules.mjs`, which writes `server/relay/code.ts` anew.
- **One owner**: nothing connects or acks without `LineOwner.mayConnect` (a team's app behind a relay is the relay's: `docs/relay.md`). Any change to the move or the record runs
  `tests/move.test.ts`: each side in a process of its own, killed or frozen at every step, ending with one connection and
  each message once.
- **One app is in use**, and at most one is kept or set up beside it (`server/apps.ts`). A change there runs `tests/apps.test.ts`: stopped at
  every step of the switch, one app is used afterwards. What a service keeps belongs in its own folder, never in `slack/` by name;
  only `key-left.json` is there, since that key is the person's, not the app's, and `removed.json`, the links of apps that were removed.
- **A link does nothing by itself**: joining waits for the person's press, the signing secret goes only to a computer the owner let in with the
  code that was on their screen, and only the owner's own list says who that is, never the relay's (`tests/invite.test.ts`, `tests/invite-service.test.ts`).
- **Couldn't ask is never "no"**: when another plugin doesn't answer, don't connect, and say why.
- **An agent's words go to Slack only when it is sure whose they are**: every prompt of the turn came from Slack, from one
  person, and the agent didn't write there itself. Otherwise one of the fixed `LINES`, never silence and never a word of the
  agent's (`tests/agent-chat.test.ts`).
- **The text an agent gets has one format** (`shared/message.ts`): written and read there, words first. A change to it
  keeps reading what older versions wrote: chats hold those (`tests/message.test.ts`).
- `slack_send` and `slack_ask` only for the chosen agent, checked at every call. A change of who gets the messages asks an
  agent for `confirm` and is said in the chat.
- A key never leaves its file: not in an answer, error, log or tool result.
- A kept file is read with `readJson`: its error never quotes the file, because errors end up in the log (`tests/kept.test.ts`).
- Every message, file and setting carries its person's id.
- Everything a person can do in Settings, an agent can do with `slack_setup`; what can't simply be undone asks for `confirm`.
  Two things are only a person's. Setting the team's app up without a token (`quick-*`): the first press accepts Cloudflare's terms, and
  the key from Slack can change every app they have, so it is in memory only and never in a file, tool, log, error or answer,
  and is ended at Slack whenever it is dropped (`tests/quick.test.ts`, `tests/quick-safety.test.ts`). And **who the app answers is set in Settings (person-set-by-a-person).** No answer to an agent
  has the one-time code, and an agent opens a new one only while nobody is connected (`tests/service.test.ts`).
- UI text: plain words, no names of our own for things. Colours from the theme only. Phone and desktop.
- `shared/slack-setup`, `server/call-plugin` and `server/daemon-endpoint` come from paseo-plugin-kit: change them there.
  `server/line-owner` with `server/files-atomic.ts` is made to be copied into the other plugins.

`npm run verify` checks types and runs all tests. `scripts/shots.mjs` runs everything in a real Paseo of its own and takes
a picture of every state of the page, or with `--chat` of messages in a chat; with `--password` that Paseo asks for one.

## Releases

`v<version>` on a commit of main publishes to npm (`.github/workflows/publish-npm.yml`, the steps are the kit's): a version
with `-beta.N` goes to npm's `latest` until the first stable, then to `beta`, a stable one needs `release-notes/<version>.md`. The pictures in `docs/media` ship in
the package and are the ones of the plugin's page, so take them again when what they show changes: `scripts/shots.mjs --readme --sharp`, then
`scripts/readme-scene.mjs` for the first picture and the GIF; the team's is `invite-people` of `--invite --sharp`, cut to its cards.

## No real identifiers

Never write an employer, colleague, customer, real Slack id, host name, work email or home path in code, tests, docs,
pictures, commits or PRs. Invented names only (`Acme Example`, `Dana`).
