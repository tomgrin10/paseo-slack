# The relay: one Slack app for a team (draft)

A small program holds the one Slack app. Every teammate's Paseo calls out to it; nobody opens a port. This text is the
protocol between the two. Nothing of it is switched on yet.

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

A joined computer can ask for five things: its messages, a file of one of its messages, post, change what it posted, "I have
it". It never names a channel or a person: the relay takes both from its list. Each post has a key, so asking twice posts once.

## The connection

A WebSocket, opened by the Paseo. TLS protects it. Then both prove who they are, over the same words: both nonces, the
computer's id and the relay's key. The computer checks the relay against the key in the line, so a different program at the
same address gets nothing. Signatures: ECDSA P-256. Seal: an ECDH P-256 key made for this one message, HKDF-SHA256,
AES-256-GCM, bound to the computer and the message's number. All of it is WebCrypto, the same code in Node and Cloudflare.

## Joining

1. Paste the line. Paseo makes its keys and shows a code, `K7M2-QX4T`, good once and for ten minutes. The relay is told only
   the first half, to know which computer the code is for.
2. The person sends the code to the app. The relay passes on the signed message; Paseo checks it as above and compares both
   halves (five tries). Now it knows an account.
3. **Paseo asks "Is this you?"** and shows that account, with a link to its page in Slack. The relay sees the code when it
   is sent. It could hold it back and let somebody else send the same one. Until the person says yes, nothing reaches an agent.
4. The owner approves in their own Paseo, or with a button in Slack that their own Paseo checks. The relay takes an approval
   only from the owner's computer: it can't check a signature, so a press alone proves nothing to it.

## What a relay that was taken over can still do

- read what is written to the app, and the answers
- hold messages back, or bring them up to a day late and in another order. A late one is marked
- write to people **as the app**. If it asks a made-up question and the person answers "yes" in words, that "yes" is real
  and signed. So words from Slack never approve a command; that is done in Paseo
- change pictures, files and voice clips: Slack signs only their name and size. They arrive marked as not checked, and so do
  the words of a voice clip

## Missed messages

Slack's "Delayed Events" (every hour, for a day) brings what the relay missed, signed. The history is not read back.

## Not in this draft

The message menu and its pop-ups, Cloudflare itself, moving to another address, two computers for one person, the settings
pages.
