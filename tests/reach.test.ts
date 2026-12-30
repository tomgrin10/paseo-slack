import assert from "node:assert/strict";
import { test } from "node:test";
import { relayFront } from "../server/relay/cloudflare-api.ts";
import { whyNot } from "../server/relay/reach.ts";

const HOST = "slack-relay-abcd.acme-example.workers.dev", said = (status: number, body = "") => whyNot("https://x/", async () => ({ status, headers: { get: () => null }, text: async () => body }));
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
test("a sign-in page or a no in front of the relay has its own words, at once", async () => {
  let ray: string | null = "0123456789abcdef-XXX"; const at = (status: number, body = "", to: string | null = null) => whyNot("https://x.example/", async () => ({ status, headers: { get: n => n === "location" ? to : n === "cf-ray" ? ray : null }, text: async () => body }));
  for (const w of [await at(302, "", "https://acme-example.cloudflareaccess.com/cdn-cgi/access/login/x"), await at(403, "Forbidden"), await at(401, "x")]) { assert.equal(w.sure, true); assert.match(w.problem, /sign-in page|lets nobody through/); assert.match(w.fix, /then Access, and make it public.*by itself/); }
  // A proxy's own page: nothing is to be loosened at Cloudflare for that.
  ray = null; for (const w of [await at(403, "Blocked: new domains"), await at(401, "x")]) { assert.equal(w.sure, true); assert.match(w.problem, /your network/); assert.doesNotMatch(w.fix, /Cloudflare|public/); } ray = "0123456789abcdef-XXX";
  for (const w of [await at(403, "error code: 1010"), await at(404, "<html>nothing here</html>"), await at(302, "", "https://x.example/other")]) { assert.ok(!w.sure); assert.match(w.fix, /Domains & Routes/); assert.doesNotMatch(w.fix, /public/); }
  const no = await broke("ENOTFOUND"); assert.deepEqual([no.sure, no.missing], [true, true]); assert.ok(!(await broke("ECONNRESET")).missing); assert.ok(!(await at(404)).sure);
});
test("the relay's own page is asked, and nothing else", () => {
  assert.equal(relayFront(HOST, "https://api.cloudflare.com/client/v4"), `https://${HOST}/`);
  assert.equal(relayFront(HOST, "http://127.0.0.1:7000"), "http://127.0.0.1:7000/");
});
