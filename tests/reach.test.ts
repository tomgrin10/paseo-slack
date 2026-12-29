import assert from "node:assert/strict";
import { test } from "node:test";
import { relayFront } from "../server/relay/cloudflare-api.ts";
import { whyNot } from "../server/relay/reach.ts";

const HOST = "slack-relay-abcd.acme-example.workers.dev", said = (status: number, body = "") => whyNot("https://x/", async () => ({ status, text: async () => body }));
const broke = (code: string) => whyNot("https://x/", async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code } }); });

test("why a new relay's address doesn't answer is said in words, with what to do", async () => {
  assert.match((await broke("ENOTFOUND")).problem, /can't find/);
  for (const c of ["EPROTO", "ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE"]) assert.match((await broke(c)).problem, /no certificate yet/);
  for (const c of ["SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "CERT_HAS_EXPIRED"]) assert.match((await broke(c)).problem, /doesn't trust/);
  for (const c of ["EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]) assert.match((await broke(c)).fix, /internet connection/);
  assert.match((await whyNot("https://x/", async () => { throw new DOMException("late", "TimeoutError"); })).fix, /internet connection/);
  assert.match((await said(404)).fix, /WebSockets/);
  assert.match((await said(404, "<html>There is nothing here yet</html>")).problem, /doesn't answer behind it yet/);
  assert.match((await said(429, "error code: 1027")).problem, /too many requests/);
});
test("the relay's own page is asked, and nothing else", () => {
  assert.equal(relayFront(HOST, "https://api.cloudflare.com/client/v4"), `https://${HOST}/`);
  assert.equal(relayFront(HOST, "http://127.0.0.1:7000"), "http://127.0.0.1:7000/");
});
