# The relay: one Slack app for a team (draft)

A small program holds the one Slack app. Every teammate's Paseo calls out to it; nobody opens a port. This text is the
protocol between the two. The plugin's side is in `server/relay` and `tests/relay-service.test.ts`, its
Settings pages in `client/team.tsx`.

## Who has what

| | Slack's bot token | Slack's signing secret | Slack's request address | The computer's own keys |
|---|---|---|---|---|
| The relay | yes | **never** | yes | public halves |
| The owner's Paseo | no, after the setup | yes | no, after the setup | its own |
| A teammate's Paseo | no | yes | **never** | its own |

Whoever has both the secret and the address can write as anybody. So the relay refuses every message in which it would get
the secret, and the address (a long random part) is in no answer, log or error. The person who made the Slack app has both
halves, and the join page says so.

**The line for the team** goes from the owner to the people directly: the relay's address for Paseos, the relay's public
key, the app's and the workspace's id, the signing secret. It is not Slack's request address.

## From Slack to a Paseo

1. Slack posts to the request address. The relay reads who it is from, seals `{ body, timestamp, signature }`, byte for
   byte, for that person's computer, saves it, and only then answers Slack with 200. If it couldn't save: 500, and Slack
   tries again.
2. The computer opens the seal and checks, in this order. The first "no" ends it:
   - the signature: HMAC-SHA256 over `v0:<timestamp>:<body>` with the signing secret, compared in constant time
   - the signed time: at most a day old, at most five minutes ahead
   - **the kind, from the bytes alone**: a body that starts with `{` is an event. One that is exactly one field, `payload`,
     is a press or pop-up. Anything else is nothing. What the relay calls it doesn't count: a colleague can write
     `&payload=…` in a message, and Slack signs that too
   - the app and the workspace are the ones in the line
   - the person is this computer's own person
   - what happened is at most two days old, and its number (`event_id`, or the hash of a press's body) is new. Numbers are
     kept for three days, longer than anything old can still pass
3. It saves the message and says "I have it". The relay deletes its copy. Without that word the relay sends it again on the
   next connection.

What fails a check is thrown away and counted, and the person is told in Paseo. The reason never quotes the message.

**A press** counts only if the message it is under is one this computer sent, and the question and buttons in Slack's signed
copy are the ones it sent. The relay can post as the app, so it could put a harmless question over a dangerous button.

## From a Paseo to Slack

A joined computer can ask for its messages, a file of one of its messages, post, change what it posted, open and change a
pop-up, "I have it", and "I leave". It never names a channel or a person: the relay takes both from its list. Each post has a key, so asking twice posts once.

## The message menu

Slack waits three seconds for an answer here, so nothing of it is kept. The relay seals Slack's request for the person's
computer, asks it at once and gives its answer back to Slack as it is. The computer does the same checks as for a message, and three more:

- a menu request only comes this way, and a message or a button under one never does
- Slack signed it in the last five minutes
- **a pop-up is one this computer sent**: title, buttons, words, and the unseen `callback_id` and `private_metadata`. The
  relay can open pop-ups as the app, so it could show other words over the same Send button

A computer opens a pop-up only with a trigger the relay just brought it, and changes only one its own person has open. Is the
computer away, the relay opens a small pop-up that says so, and a pop-up that was sent off stays open with what was typed.
Without an answer Slack says itself that it didn't work. Whoever runs the relay can read the messages the menu is used on.

## The connection

A WebSocket, opened by the Paseo. TLS protects it. Then both prove who they are, over the same words: both nonces, the
computer's id and the relay's key. The computer checks the relay against the key in the line, so a different program at the
same address gets nothing. Signatures: ECDSA P-256. Seal: an ECDH P-256 key made for this one message, HKDF-SHA256,
AES-256-GCM, bound to the computer and the message's number. All of it is WebCrypto, the same code in Node and Cloudflare.

Every half minute without a word the computer sends `ping` and hears `pong`; without it, it connects again. A closed laptop
doesn't say that it is gone, so a message nobody confirmed for a minute counts as waiting, also when that computer looks
connected. A file comes in parts of 256 KB, at most sixteen before the computer says it has room for more.

## Joining

1. Paste the line. Paseo makes its keys and shows a code, `K7M2-QX4T`, good once and for ten minutes. The relay is told only
   the first half, to know which computer the code is for.
2. The person sends the code to the app. The relay passes on the signed message; Paseo checks it as above and compares both
   halves (five tries). Now it knows an account.
3. **Paseo asks "Is this you?"** and shows that account, with a link to its page in Slack. The relay sees the code when it
   is sent. It could hold it back and let somebody else send the same one. Until the person says yes, nothing reaches an agent.
4. The owner approves in their own Paseo, or with a button in Slack that their own Paseo checks. The relay takes an approval
   only from the owner's computer: it can't check a signature, so a press alone proves nothing to it.

The owner's computer joins the same way, so Slack's signed message says who the owner is too. The relay knows that computer by
its id from the start: it needs nobody's OK, and it alone brings the key the app posts with. That key comes over this
connection because the Slack app is made after the relay, whose address it needs.

## In the plugin

An app is either one's own (two keys, Socket Mode) or a team's (`relay.json`). `RelayLink` then stands in for the socket and,
through `server/relay/api.ts`, for Slack's Web API. Everything behind it, the inbox, threads, agents and other plugins, is the
same. What differs:

- nothing is read back from the history
- a relay's app has nothing to do with `LineOwner`: that is about two plugins on one Socket Mode app
- pictures and voice clips are marked `unchecked`, and an agent is told so in the message
- text on its way out loses the signing secret and any line for a team, as it loses the keys of an own app
- on the Settings page a computer that isn't the owner's is warned when the chosen agent runs commands without asking first.
  Paseo marks such modes for some agents only, so they are known by name too (`runsFree` in `server/paseo.ts`)
- an agent can join (the line comes from an attached secret), open a new code while nobody is connected, remove a computer
  and leave. **Only a person** sees the code, says "that's me" and lets somebody in

## On Cloudflare

A Worker at the door and one Durable Object behind it (`relay/cloudflare.ts`). The door answers two addresses,
`/slack/<address>` and `/paseo/<door>`; everything else is the same empty 404 and wakes nothing. The object sleeps after a few
quiet seconds while every computer stays connected, and an alarm wakes it when something is due, so an idle relay costs
nothing. Whose a connection is stays with the connection; everything else is in the object's storage.

**Putting it there** (`server/relay/share.ts`, `cloudflare-api.ts`). The person opens Cloudflare's page for a new token with two
permissions filled in (Workers Scripts, and reading the account's name), and pastes the token once. The plugin uploads the
relay, switches its address on, and forgets the token. If a step fails, what was made is deleted again. The relay comes first,
because the Slack app's settings hold its address. Then the person makes the app, and pastes its signing secret, which stays
here, and its bot token, which goes to the relay. The app's id isn't asked: the first message with the right signature says
it. Once the owner has joined, the request address is deleted here. Taking it down needs a token again.

What it is given when it is put there: the address, the door, its own private key, the id of the owner's computer and which
version it is.

**A newer version.** The plugin brings the relay's code with a number that only goes up. The relay tells the owner's computer
which one it is. When the plugin's is newer, the owner sees it in Settings and is told once in Slack; a newer relay is never
replaced by an older one. With a token pasted again, the new code is uploaded over the old:

- Storage stays: who is in, what waits, the bot token. Nobody joins again.
- The request address and the relay's key are known to nobody here any more. So the upload says "as before" for them
  (`inherit`, with `bindings_inherit=strict`): Cloudflare takes them over or refuses the upload, and never leaves one out.
- It is looked up first. An upload to a relay that somebody deleted would make a new, empty one.
- Nothing is ever deleted when it fails: the old one goes on.
- It takes over at once (`code_update_strategy: immediate`); else Cloudflare lets the old one go on for up to five minutes.
  Every connection closes and comes back by itself. "Up to date" is said only when the relay itself says the new version.

A newer relay has to go on understanding older Paseos: the team doesn't update on the same day. And what it stores has to be
readable by the version after it, so a changed shape needs its own step.

It has 128 MB of memory. So for one computer at most 500 messages or 16 MB wait, sealed bytes lie apart from the list of what
waits, and nothing large is read before its turn.

`scripts/relay-modules.mjs` makes the files that go there: the ones in this repository with only the types blanked out, no
bundle. Paseo bundles a plugin, so it can't read its own files later: `server/relay/code.ts` holds them, written by the same
script, and a test fails while it is old. `tests/cloudflare.test.ts` runs them in Cloudflare's own engine (`workerd`) on this computer, without an account. `tests/share.test.ts` goes the whole way, from the token to a teammate's first message.

## What a relay that was taken over can still do

- read what is written to the app, the answers, and the messages the menu is used on
- hold messages back, or bring them up to a day late and in another order. A late one is marked
- write to people **as the app**. If it asks a made-up question and the person answers "yes" in words, that "yes" is real
  and signed. So words from Slack never approve a command; that is done in Paseo
- change pictures, files and voice clips: Slack signs only their name and size. They arrive marked as not checked, and so do
  the words of a voice clip

## Missed messages

Slack's "Delayed Events" (every hour, for a day; a switch on the app's page, not in its manifest) brings what the relay missed, signed. The history is not read back.

## Not in this draft

Later: moving to another address, two computers for one person. Not tried yet: a real Cloudflare account, and Slack's real
servers: whether they send questions and pop-ups back just as `shown` in `server/relay/check.ts` compares them.
