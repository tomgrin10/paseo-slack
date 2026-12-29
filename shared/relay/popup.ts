/** The pop-ups both the plugin and the relay show themselves, when there is nobody to ask. */
export const popup = (title: string, text: string): Record<string, unknown> => ({ type: "modal", title: { type: "plain_text", text: title }, close: { type: "plain_text", text: "Close" }, blocks: [{ type: "section", text: { type: "plain_text", text } }] });
/** The answer to a pop-up that was sent off and reached nobody: it stays open, with what was typed. Null: it has no field to put the words at. */
export function notSent(payload: Record<string, any>, words: string): Record<string, unknown> | null {
  const first = (Array.isArray(payload.view?.blocks) ? payload.view.blocks : []).find((b: any) => b?.type === "input" && typeof b.block_id === "string");
  return first ? { response_action: "errors", errors: { [first.block_id]: words } } : null;
}
