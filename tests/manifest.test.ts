import test from "node:test";
import assert from "node:assert/strict";
import { createLink, manifestText, withoutAgent } from "../shared/slack.ts";

/** Slack's rules for every field the manifest uses (docs.slack.dev/reference/app-manifest, read 2026-12-28). A field that isn't here fails. */
const text = (max: number) => (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= max, bool = (v: unknown) => typeof v === "boolean";
const list = (max: number, shape: RegExp) => (v: unknown) => Array.isArray(v) && v.length <= max && v.every(x => typeof x === "string" && shape.test(x));
/** Slack makes a username out of the bot's name and refused "Paseo \u00b7 name" for it. Letters, digits, space and brackets work. */
const bot = (v: unknown) => text(80)(v) && /^[A-Za-z0-9 ._()-]+$/.test(v as string) && /[a-z0-9]/i.test(v as string);
const RULES: Record<string, (v: unknown) => boolean> = {
  "display_information.name": v => text(35)(v) && bot(v), "display_information.description": text(140),
  "features.app_home.home_tab_enabled": bool, "features.app_home.messages_tab_enabled": bool, "features.app_home.messages_tab_read_only_enabled": bool, "features.app_home.agent_tasks_enabled": v => v === false, "features.agent_view.agent_description": text(300),
  "features.bot_user.display_name": bot, "features.bot_user.always_online": bool,
  "features.shortcuts[].name": text(24), "features.shortcuts[].type": v => v === "message", "features.shortcuts[].callback_id": text(255), "features.shortcuts[].description": text(150),
  "oauth_config.scopes.bot": list(255, /^[a-z]+(:[a-z]+)?$/), "settings.event_subscriptions.bot_events": list(100, /^[a-z_]+(\.[a-z]+)?$/),
  "settings.interactivity.is_enabled": bool, "settings.org_deploy_enabled": bool, "settings.socket_mode_enabled": bool, "settings.token_rotation_enabled": bool,
};
const fields = (v: unknown, at = ""): [string, unknown][] => at in RULES || v === null || typeof v !== "object" ? [[at, v]]
  : Array.isArray(v) ? v.flatMap(x => fields(x, `${at}[]`)) : Object.entries(v).flatMap(([k, x]) => fields(x, at ? `${at}.${k}` : k));

test("the create link holds a manifest Slack takes, whatever the name is", () => {
  for (const [name, app, asBot = app] of [
    ["Tom", "Paseo (Tom)"], ["", "Paseo"], [null, "Paseo"], ["\u05e0\u05d5\u05e2\u05d4", "Paseo"], ["Tom \u00b7 \ud83e\udd8a", "Paseo (Tom)"], ["Jos\u00e9 O'Neil", "Paseo (Jose ONeil)"],
    ["Wilhelmina ".repeat(20), "Paseo (Wilhelmina Wilhelmina Wilhe)", `Paseo (${"Wilhelmina ".repeat(6)}Wilhel)`],
  ] as [string | null, string, string?][]) for (const menu of [false, true]) {
    const link = createLink(name, menu), u = new URL(link);
    assert.equal(u.origin + u.pathname, "https://api.slack.com/apps"); assert.deepEqual([...u.searchParams.keys()], ["new_app", "manifest_json"]); assert.equal(u.hash, "");
    const m = JSON.parse(u.searchParams.get("manifest_json")!), seen = fields(m);
    assert.deepEqual(m, JSON.parse(manifestText(name, menu)), "the text to paste is the same app");
    for (const [at, v] of seen) { assert.ok(RULES[at], `${at} is a field Slack has`); assert.ok(RULES[at]!(v), `${at}: ${JSON.stringify(v)}`); }
    assert.deepEqual([m.display_information.name, m.features.bot_user.display_name], [app, asBot]);
    assert.deepEqual(Object.keys(RULES).filter(at => !seen.some(([s]) => s === at) && (menu || !at.includes("shortcuts"))), [], "every field is there");
  }
});

test("a new app is an agent, and asks Slack for nothing it doesn't use; without the agent part it is the app from before", () => {
  for (const address of [null, "https://relay.acme-example.workers.dev/slack/x"]) {
    const m = JSON.parse(manifestText("Dana", true, address)), plain = withoutAgent(manifestText("Dana", true, address));
    assert.deepEqual([m.oauth_config.scopes.bot, m.settings.event_subscriptions.bot_events], [["chat:write", "im:history", "files:read", "commands", "assistant:write"], ["message.im", "app_home_opened", "agent_session_stopped"]]);
    assert.equal(m.features.app_home.home_tab_enabled, true); assert.equal(m.features.shortcuts.length, 1);
    assert.deepEqual(JSON.parse(plain.text), JSON.parse(manifestText("Dana", true, address, false))); assert.equal(/agent|assistant|app_home_opened/.test(plain.text.replace("Paseo agent", "")), false);
    assert.deepEqual(JSON.parse(new URL(plain.link).searchParams.get("manifest_json")!), JSON.parse(plain.text));
  }
});
