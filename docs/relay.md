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
the secret, and the address (a long random part) is in no answer, log or error.

Both halves are with everybody who may manage the Slack app, because its page shows them, and with everybody on the
Cloudflare account who also has the line. So the join page says: "The admin of this app, the person who set it up, can read what you write to it, and can
write to your agents in your name. Join only if you would let them use your computer."

Set up without a token (below), the owner's Paseo also keeps the app's client secret, in `relay-place.json`. With it, Slack's answer
to an Allow can be read, and nothing else. So the owner's two files together hold everything about the app but its request address:
whoever can read them can pose as the owner.

**The line for the team** goes from the owner to the people directly: the relay's address for Paseos, the relay's public
key, the app's and the workspace's id, the signing secret. It is not Slack's request address.

Somebody may paste the line, or the key, into the app's own chat. Then the relay has seen it. The computer doesn't pass such a
message on, and says in the chat that the key has to be changed. To somebody who isn't in yet, the relay says it itself.

## Changing the key

Whoever was removed still has the line. So the owner can change the key: they make a new signing secret on the app's page and
paste it in Settings ("Change the key", or `do: share-key`). The owner's computer makes a new door too and tells the relay,
which from then on lets only lines with that door ask to join, and drops everybody who was still asking. The relay's address,
its key and the list of who is in stay. Everybody else pastes the new line once and stays in: a line for the same app only
changes the key. Until then their computer throws away what Slack signs with the new key, and says so in the chat once.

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
Slack writes a message back a little differently: `emoji` and `verbatim` of its own, emoji as names
(`server/relay/emoji.ts` has them all), `&` as `&amp;`, a bare link in `<` `>`. Only that is evened out (`shown` in
`server/relay/check.ts`). Everything else counts as it is, and a field nobody here knows makes the press not count, and so does
a file added to the message. The chat then says to write the answer instead. A block's id counts too, because what a person types
comes back under it: the computer gives every block one before it is sent (`named`).

A press from more than ten minutes ago isn't passed on either: "Yes" may not be the answer any more. The chat says so, and the
buttons are still there. **A message from before the code** that made this computer theirs never counts, so nothing
comes a second time after leaving and joining again.

Slack's Stop button (`agent_session_stopped`) comes in the same way, signed and sealed, but it is for now: the relay keeps nothing of it and
passes it on only if the person's own computer is connected and the press was in their own chat with the app. Slack gets the same answer either way.
The computer checks it like a message, refuses one that was pressed more than five minutes ago or came before, and takes nothing else that way. A relay that was
taken over can hold a Stop back. It can't make one up, and one it brings late stops nothing that was written after the press.

## From a Paseo to Slack

A joined computer can ask for its messages, a file of one of its messages, post, change what it posted, open and change a
pop-up, say whether its agent works on something in a thread of the person's own chat (`status`), "I have it", and "I leave". For a file the relay first asks Slack (`files.info`) what it has on it. It serves the file only
when **Slack's own record** says that this person sent it, or that it is in this person's chat with the app, and loads it from the
address in that record. What the message says about a file doesn't count. Everything else is refused, also when Slack can't be
asked. So a forwarded picture that somebody else sent may not arrive: then the agent is told "A picture that somebody else sent
isn't passed on." A computer never names a channel or a person: the relay takes both from its list. Each post has a key, so asking twice posts once.

## The message menu of an app from before

New apps have no entry in Slack's message menu: a message is forwarded to the app. An app made before 0.1.0-beta.12 keeps its entry
until somebody takes it out at Slack. A press there still goes this way, and the person's computer answers with a small window that says to
forward the message instead. The relay has no part in that, so one that wasn't updated does the same. A computer that wasn't updated answers as before.

Slack waits three seconds for an answer here, so nothing of it is kept. The relay seals Slack's request for the person's
computer, asks it at once and gives its answer back to Slack as it is. The computer does the same checks as for a message, and three more:

- a menu request only comes this way, and a message or a button under one never does
- Slack signed it in the last five minutes
- **a pop-up is one this computer sent**: title, buttons, words, and the unseen ids and `private_metadata`. The
  relay can open pop-ups as the app, so it could show other words over the same Send button

A computer opens a pop-up only with a trigger the relay just brought it, and changes only one its own person has open. Is the
computer away, the relay opens a small pop-up that says so, and a pop-up that was sent off stays open with what was typed.
Without an answer Slack says itself that it didn't work. Whoever runs the relay can still read a message that such an entry is pressed on.

## The connection

A WebSocket, opened by the Paseo. TLS protects it. Then both prove who they are, over the same words: both nonces, the
computer's id and the relay's key. The computer checks the relay against the key in the line. A different program at the
same address learns the computer's name, the door and half a code, and no more. Of what a relay says when it closes, only five
fixed words are taken over, and of its list of people only ids and short names. Signatures: ECDSA P-256. Seal: an ECDH P-256 key made for this one message, HKDF-SHA256,
AES-256-GCM, bound to the computer and the message's number. All of it is WebCrypto, the same code in Node and Cloudflare.

Every half minute without a word the computer sends `ping` and hears `pong`; without it, it connects again. A closed laptop
doesn't say that it is gone, so a message nobody confirmed for a minute counts as waiting, also when that computer looks
connected. A file comes in parts of 256 KB, at most sixteen before the computer says it has room for more, and at most four
files at once for one computer.

A computer that is in says its id as soon as it is connected, and keeps its place while it proves itself. Of the others only so
many may be in the middle of that, or wait with a code: then the one that has waited longest goes, from wherever most of them
come. So many connections from one place don't keep anybody else out. A place is an IPv4 address, or the first four groups of an
IPv6 one: one line at home has endless addresses that begin the same.

## Joining

1. Paste the line. Paseo makes its keys and shows a code, `K7M2-QX4T`, good once and for ten minutes. The relay is told only
   the first half, to know which computer the code is for. Each half has two digits and a letter at least, so it never looks like
   a word. When a code comes, the app says in that person's chat which computer it connects, and a computer they already have
   there gets the message too.
2. The person sends the code to the app. The relay passes on the signed message; Paseo checks it as above and compares both
   halves (five tries). Now it knows an account.
3. **Paseo asks "Is this you?"** and shows that account, with a link to its page in Slack. The relay sees the code when it
   is sent. It could hold it back and let somebody else send the same one. Until the person says yes, nothing reaches an agent.
4. The owner approves in their own Paseo, which also shows the computer that this one would replace. The relay takes an approval
   only from the owner's computer.

The owner's computer joins the same way, so Slack's signed message says who the owner is too. The relay knows that computer by
its id from the start: it needs nobody's OK, and it alone brings the key the app posts with. That key comes over this
connection because the Slack app is made after the relay, whose address it needs.

## A link instead of the line

When the app was made with "Set it up for me", the owner's computer can ask Slack who somebody is. Then the owner sends a link, the
same one to everybody (`shared/relay/invite.ts`, `server/relay/door.ts` at the owner's, `joiner.ts` at the other one's).

The link holds the relay's address and key, the owner's public keys, the app, the workspace, their names, and a random word. **No key
that opens anything**: whoever has the link may ask to join, and nothing more. The relay never sees the word. The page it opens
(`pages/join`) is one static file. It gets nothing sent of what is behind the `#`, shows nothing of it and names nobody, because a
false link could name anybody. **A pasted link does nothing before the person presses "Join with Slack"**, also when an agent brought it.
An agent can't put another link in the place of one that waits, and the press says which link was on the screen.

What the two computers say to each other goes through the relay as letters, sealed for the one and signed by the other:

1. The new computer asks, with its keys, the hash of a random part, and a proof made with the word. Without a right proof the owner's
   computer drops it before anybody sees it.
2. The owner's computer answers once with a random part of its own. Only then the new one shows its part, so neither can choose the code.
3. The person presses Allow at Slack. Slack's answer carries a number made of the app, the workspace, the relay's key and both
   computers' keys. Slack's code comes back through the relay (`/back`) to the owner's computer, which trades it, since the client secret
   never leaves it. It finds the request by that number, never by what the address says.
4. The new computer gets Slack's signed answer and checks it itself: the signature with keys from slack.com, the app, the workspace, the
   number, and that it is new.
5. **Both show the same code of eight characters.** The owner sees who it is by Slack's word, and compares the code in person, by phone or in
   their own chat with them. Not in the chat with the app: the relay reads that and writes there.
6. The owner lets them in. **That yes carries the code that was on the screen**: the relay can name a computer before Slack said who it is, and
   without the right code nothing goes there. Only now the signing secret goes to that one computer, sealed and signed. The owner's computer keeps a list of its
   own of who is in (`door.json`), so the relay can't add anybody to it. Whoever
   is on it and isn't named by the relay is shown too, since every new key goes there.

**The link always says whose it is.** The name is the one the owner wrote, else the one Slack signed when they pressed Allow, else what git
on their computer calls them, which the page shows in a box to be looked at first. Without any there is no link, and the page (or `do: invite`)
asks for it. A link from before that has no name: the page says "whoever sent you the link".

**The owner hears of it in Slack** (`Door.tellOwner`): the app writes in the owner's own chat who wants to join and from which computer, with a button
that opens the plugin's page in Paseo. It has no code and no way to say yes: that chat goes through the relay, and the code is there to notice a relay
that is in between. The owner's computer writes it, so the relay needs nothing new, and what didn't get there goes out with the next connection.
Whoever asks chose the computer's name and their own in Slack, so both stand in quotes, with 30 characters at most and without anything like an address (`tame`).
It is one message for each Slack account in a day, changed to what came of it, so asking again and again brings no new one. Somebody who comes
with the line isn't announced: the owner's computer only sees them when the page is open.

A changed signing secret goes the same way to everybody on that list, and the number on it only goes up. One that
can't be reached doesn't stop the others. Removing somebody makes a new word, however they came: the old link is dead, and so are the
requests that Slack said nothing about yet. A "no" to somebody who asks doesn't, and the page offers a new link then. When a yes broke off after
the key went out, the owner's page says that they may have the key already; a "no" then ends the link too, and says to change the key.

The page and the app's Home tab call whoever runs the app "the admin of this app". It is only a word: Slack's own admins are somebody else, and nobody gets more rights by it. In Slack the app would
seem to vouch for a name itself, so there it says who said so: "The link you joined with says that Dana is the admin of this app.", or, when Slack
signed whose account it is, "Signed in as its admin: Dana."

**Nobody can check who runs an app.** The page says that only the link says so. When the owner signed in to the app once, it shows that Slack
account too, with a link to it, and that names can be chosen freely. It proves no more than that this account signed in: somebody else's
sign-in to a false app looks the same.

The word is the same for everybody, so somebody with the link can ask again and again. The relay says from which place a request comes (a
hash), and one place gets 20 in ten minutes, all together 100. The owner's page says when that is reached. A new link begins anew.

The owner's computer has to be on while somebody joins, since Slack's code ends after ten minutes. The page says when it is off. The line and the code
stay for an app made by hand, for a relay from before, and where an admin has to approve signing in.

**What a false link can do:** lead to somebody else's app, whose owner then writes to the person's agents. The code doesn't help there,
because the false owner says yes. So the page says what the person who runs the app can do, and to make sure where the link came from, before anything happens.

## Set it up for me

The same relay and the same app without a token to make and without keys to copy, but one (`server/relay/quick.ts`). In this order:

1. **Set it up.** The press accepts Cloudflare's terms, which the page links. Cloudflare makes an account that nobody has to sign in for,
   after this computer has solved its puzzle (`temporary.ts`; `puzzle.ts` counts in a thread of its own). The relay is put there.
2. **Keep it at Cloudflare.** Cloudflare deletes the account after an hour unless the person claims it. Whoever opens the claim link
   gets the relay, so it goes only to this page (`slack.claim-link`), never into a view, a log or the answer of an
   agent tool. This call and the one for the team's line refuse a caller that Paseo names as an agent, a schedule, another plugin or
   a service account, and that is no wall: see [who calls](contract.md#who-calls). It is
   deleted here with the hour. After a yes only the link stays, without the token of that account, for somebody who said yes too early:
   "Still to do" offers it until the hour is over or they say that it is in their account. A no throws nothing away yet: the page says to
   press Claim once more, and offers an account they have, which needs no claim. Cloudflare doesn't tell Paseo whether it was claimed, so the page asks. **Before that yes
   there is no Slack app**, not by hand either: none may point at an address that somebody else could take. After the hour nothing is
   taken for granted: the page asks the same question, since the person may have claimed it and come back late.
   **A yes is proven, not believed**: the relay has to answer anew and prove its key before Slack is asked for anything. If the yes
   came within the hour, it has to answer once more after the hour. If it doesn't, the page says that the relay is gone and what to do.

   **Go back** is on every step until the relay is theirs and answers, also with a token of their own (`back` in `server/apps.ts`). It leads
   to the choice between a new free account and one they have, with nothing to agree to. It stops the puzzle, and takes down
   what is there already, as long as this computer still has the token: while the relay is made, and until the yes. A relay in an account of
   their own stays there, because no token is kept. The page says so before the press, and "Still to do" shows where it is until they deleted it.
3. **A key from Slack.** With it Slack makes the app (`apps.manifest.create`) and answers with its secrets. The key can change and
   delete every app the person has in that workspace. So (`make-app.ts`):
   - only the one that lasts 12 hours is taken. The refresh key beside it, which makes new ones for ever, is refused
   - only pasted on the page by the person. No agent tool takes it, and an attached secret would be a file
   - it has to be the person's own: the app answers whoever the key belongs to. The page says so, and Allow names that account, with
     "That's not me" beside it, which ends the key and starts this step again
   - it is in memory only, until the app is made. If Slack didn't find the relay yet, it stays for another try, ten minutes at most
   - it goes to Slack only. Of Slack's answers nothing is shown or logged but the name of an error
   - **however it is dropped, it is ended at Slack** (`auth.revoke`): after the app is made, after a refusal, Stop or ten minutes, and when
     the plugin stops. It is said to be ended only when Slack refuses it afterwards
   - the page asks the person to delete it at Slack until they say they did, because the refresh key goes on working there. That it has
     to ask is kept in `key-left.json`, without the key. If Slack may have made an app that isn't used here, it asks to delete that too
   - Slack may refuse the part that makes the app an agent. Then it is asked once more without it, and the page says so
4. **Allow.** Slack sends the browser back to the relay, `/back`, with a code. The code is worth nothing without the client secret, so
   the relay hands it to the owner's computer, which trades it with Slack itself.
   - The address the browser comes back with ends in a random word and an HMAC of it made with the door. Anything else gets the same
     empty 404 and wakes nothing. Behind it the relay takes only what the owner's computer said it waits for, once, for ten minutes
   - the page there is the same for everybody, has no script, shows nothing from the address and isn't kept
   - **Slack's answer counts only if the account that pressed Allow is the one the key belongs to**, in the same workspace, for this
     app. A relay that was taken over could press Allow with another account and hand that code over
   - the bot token goes on to the relay and isn't kept here

Then the app writes to that account, which opens the chat, and the relay lets the owner's computer in (`own`): no code to send. When
Slack doesn't say whose key it is, or the app can't write to them, the code comes as in "Joining".

It goes on after a restart at every step, but for the key, which is pasted again. "Do it by hand" is there at every
step: with a Cloudflare token instead of the first press, with the app's own page instead of the key, and at Allow with the app's Install
page. From there only the bot token is pasted, since the rest is known, and a code says who the owner is.

Whoever got in without a code hasn't seen yet that Slack's messages arrive. So the page asks them to write to the app once, until the
first message came, and says what to look at in Slack if nothing comes.

With the key only three of Slack's methods are called: `auth.test`, `apps.manifest.create` and `auth.revoke`. `tests/quick.test.ts` checks
that in every test, and that no call which lists, changes or deletes an app is in the code.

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
- an agent can join (a link as it is, a line from an attached secret; with a link the person presses in Settings first), copy the link
  for somebody and make a new one (it asks first), open a new code while nobody is connected, remove a computer
  and leave, and change the key (it asks first). No agent tool shows the code, says "that's me" or lets somebody in. That is a
  rule for agents that keep to their tools, not a wall: see [who calls](contract.md#who-calls)

## On Cloudflare

A Worker at the door and one Durable Object behind it (`relay/cloudflare.ts`). The door answers three addresses,
`/slack/<address>`, `/paseo/<door>` and `/back` with a proof (above); everything else is the same empty 404 and wakes nothing. The object sleeps after a few
quiet seconds while every computer stays connected, and an alarm wakes it when something is due, so an idle relay costs
nothing. Whose a connection is stays with the connection; everything else is in the object's storage.

**A new address isn't asked for before its name is there.** workers.dev says that a missing name may be remembered for 30 minutes, and the
computer, the router or the provider do that. Somebody who asks a second too early then can't reach an address that works for everybody
else. So the plugin first asks the servers of workers.dev themselves (`server/relay/names.ts`): by UDP, with "don't look it up for me" on the
question, and only an answer that they mark as their own counts. It is there once every one that answers says so, twice in a row. Where
nobody outside can be asked, it asks cloudflare-dns.com by HTTPS, but only after a minute, because that one remembers a no as well.
After three minutes it is tried all the same. A no that is marked as theirs is believed longer, but not for good, because something in the
network can say it in their name: after 4 minutes HTTPS is asked too, and after 30 it is tried. Why an address doesn't answer is looked
for only after the name is there.

If this computer still can't find it, the page says so at once, with the 30 minutes. A relay under a new name may help sooner, but not for
sure: some servers ask for the account's part of the name first and remember that. The waiting goes on while nobody looks at the page and
after a restart: every 3 seconds for 40 minutes, then every minute, and after 6 hours every 10 minutes. Without a relay, or once it answered,
there is no timer. Slack asks its own servers, so the address still has to answer for a minute before the app is made.

A sign-in page or a 401 or 403 in front of the relay has its own words: an account can protect all Workers, new ones too, and WebSockets
don't get through that (Cloudflare's docs, Workers, "Cloudflare Access"). A 401 or 403 counts as Cloudflare's only with its `cf-ray` header;
else something in the network blocks the address, and nothing is to be loosened at Cloudflare. That this 403 has the header is from the
docs, not tried. That workers.dev is on for the relay is read back after it was switched on.

**Putting it there with a token** (`server/relay/share.ts`, `cloudflare-api.ts`). The person opens Cloudflare's page for a new token with two
permissions filled in (Workers Scripts, and reading the account's name), and pastes the token once. The plugin uploads the
relay, switches its address on, and forgets the token. If a step fails, what was made is deleted again. The relay comes first,
because the Slack app's settings hold its address. Then the person makes the app, and pastes its signing secret, which stays
here, and its bot token, which goes to the relay. The app's id isn't asked: the first message with the right signature says
it. Once the owner has joined, the request address is deleted here, also at the next start if Paseo stopped in between. Taking
it down is done at Cloudflare, where the page has a link to, or with a token again by `do: share-stop`. A token doesn't end by itself, so the page says to delete it at Cloudflare, with a link.

A new address took one to two minutes to answer on the real Cloudflare. The page says so while it waits. After four minutes it
asks the relay's own page why (`reach.ts`): no name yet, no certificate yet, blocked by the network, too many requests, or only
slow; and says what to do.

**Which account.** A new free one (above), or one the person has (`client/where.tsx`). With a token, the steps after it are the
same short ones, and nothing has to be kept. The page says first that whoever manages that account can change the relay, so can
read and write as its owner could; that the free requests are shared both ways; and that the account's name is in the address.
A token that sees several accounts is said to be wider than needed, and the person chooses. An account without a workers.dev
name never gets one by itself, because it names everything there, now and later: the page shows the one it would take, and
nothing is sent before the yes. The account's name is kept, and the page says "Runs in
<name>". From a relay made without a token Cloudflare never said it, so then the page only links there.
That there is no name counts only when Cloudflare says so (its number 10007, or a good answer without a name): after anything
else nothing is done, because a new name breaks every address in the account. Only the name that was just proposed, for its
account, can be agreed to, and once; it is in memory only.

**Slack has to find it too.** Slack asks a new address once, when the app is made, and may not know it yet although this
computer does. Then Event Subscriptions says that the URL didn't respond, and no event ever comes. So Paseo waits until the
address has answered for a minute, step 3 begins with Verified and Retry, and the relay keeps when Slack last asked for the
address, when a message came that was no code, and when a code came that nobody waits for: three times, never what or from
whom, and only until the owner has joined. It says them in its hello, and step 4 tells what is missing. Slack's question is
answered before its signature headers are looked at, because Slack's pages don't say that it has them. The address is long and
random, and the answer repeats only what was sent.

Cloudflare's logs are switched off in the upload: a request's address would be in them.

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

A newer relay has to go on understanding older Paseos: the team doesn't update on the same day. **And a newer plugin has to
understand an older relay**: plugins update first, and the relay only when the owner says so. So a computer that is refused after
saying its id first asks once more without that. From the first release on, a copy of the last released relay stays in the
tests, and the plugin has to join, get a message and answer through it. And what it stores has to be
readable by the version after it, so a changed shape needs its own step.

It has 128 MB of memory. So for one computer at most 500 messages or 16 MB wait, sealed bytes lie apart from the list of what
waits, and nothing large is read before its turn.

`scripts/relay-modules.mjs` makes the files that go there: the ones in this repository with only the types blanked out, no
bundle. Paseo bundles a plugin, so it can't read its own files later: `server/relay/code.ts` holds them, written by the same
script, and a test fails while it is old. `tests/cloudflare.test.ts` runs them in Cloudflare's own engine (`workerd`) on this computer, without an account. `tests/share.test.ts` goes the whole way, from the token to a teammate's first message.

## What a relay that was taken over can still do

- read what is written to the app, what is forwarded to it, and the answers. With an app from before also a message its menu entry is pressed on
- hold messages back or drop them, or bring them up to a day late and in another order. A late one is marked, a late press isn't
  passed on
- let computers in, put them out, and show the owner any list of who is in
- show anything on the page after Allow, for example ask for a password
- use the bot token for everything the app may do in Slack
- write as anybody, as soon as it also learns the signing secret. Everybody who is in has it, and everybody with the line, also somebody
  who was removed, until the key is changed
- write to people **as the app**, also misleading words or pictures right around a real question. If it
  asks a made-up question and the person answers "yes" in words, that "yes" is real
  and signed. So words from Slack never approve a command; that is done in Paseo. A plugin that takes words or presses as
  the person's OK, as Follow-up does for decisions and merges, is told that these prove nothing (`unproven` in
  [contract.md](contract.md)), until the person switches on "My answers in Slack count" in Settings. It is off at first, only a person
  can switch it, and it goes off when somebody else is chosen or the computer joins anew. On the owner's computer it isn't asked
- change pictures, files and voice clips: Slack signs only their name and size. They arrive marked as not checked, and so do
  the words of a voice clip

## The Home tab

Each computer hands the relay what its person's Home tab should say (`home`): the name of whoever answers, and a link that opens
it. The relay knows whose computer asks, and writes that person's Home and nobody else's; a name beside it doesn't count. It
keeps nothing of it. When the owner puts somebody out, the relay itself says so in that person's Home.

The link gives away an id of the computer, one of the agent, and the agent's name: to Slack, to the relay and so to its owner.
No access comes with them. What a person sees after the press comes from their own Paseo, if it is connected to that computer.
The page in between (`pages/open`) has the ids only in the browser, behind the `#`.

A press in the Home tab opens the link by itself. Slack tells the app about it all the same, and the relay drops that.

## Missed messages

Slack's "Delayed Events" (every hour, for a day; a switch on the app's page, not in its manifest) brings what the relay missed, signed. The history is not read back.

## Known limits

- **A forwarded picture of somebody else usually stays out**, see "From a Paseo to Slack". Whether Slack adds the person's chat to
  a file's record when they forward it wasn't tried on a real app.
- **Cloudflare's free plan ends a day at 100,000 requests**, until midnight UTC. Then Slack gets an error instead of the relay,
  and nobody's messages arrive. With "Delayed Events" on, Slack brings them again later. This is from Cloudflare's and Slack's
  pages; nobody has used the plan up to see it.
- **"Set it up for me" was only tested with stand-ins** for Slack and Cloudflare. Not known yet: whether Slack says whose key it is,
  and whether `auth.revoke` ends it. Both answers are handled.
- **Joining with a link was only tested with stand-ins** for Slack. Not known yet: whether a workspace asks an admin before somebody may sign in.
- **Changing the key was only tested with stand-ins** for Slack and Cloudflare, not yet on a real app.

## Not in this draft

Later: moving to another address, two computers for one person. Tried on a real Cloudflare account so far: putting the
relay there. Not tried yet: updating and deleting it there, and whether Slack's real servers send questions and pop-ups back
just as `shown` in `server/relay/check.ts` compares them.
