import { slackName } from "../shared/slack-setup/index.mjs";
import { PASEO_MARK } from "./paseo-mark";

/**
 * The app's picture, drawn by the browser: a full square, as Slack rounds the corners itself. Only where there is a
 * browser: Paseo's phone app has no canvas.
 */
export type Choice = "blue" | "green" | "orange" | "paseo" | "chat" | "own";
export const LETTERS = ["blue", "green", "orange"] as const;
const FILL: Record<Exclude<Choice, "own">, string> = { blue: "#2f62d9", green: "#157a57", orange: "#c04f15", paseo: "#111111", chat: "#6a45c9" };
/** Slack takes a square from 512 to 2000 pixels wide. */
export const SIDE = 1024, SMALLEST = 512;

type Bitmap = { width: number; height: number };
type Pen = { fillStyle: string; font: string; textAlign: string; textBaseline: string; scale(x: number, y: number): void; translate(x: number, y: number): void; fillRect(x: number, y: number, w: number, h: number): void; fill(path?: unknown, rule?: string): void; fillText(t: string, x: number, y: number): void;
  measureText(t: string): { actualBoundingBoxAscent: number; actualBoundingBoxDescent: number; actualBoundingBoxLeft: number; actualBoundingBoxRight: number }; beginPath(): void; roundRect(x: number, y: number, w: number, h: number, r: number): void; moveTo(x: number, y: number): void; lineTo(x: number, y: number): void; closePath(): void; arc(x: number, y: number, r: number, a: number, b: number): void; drawImage(i: Bitmap, sx: number, sy: number, sw: number, sh: number, x: number, y: number, w: number, h: number): void };
type El = { width: number; height: number; type: string; accept: string; href: string; download: string; files: ArrayLike<{ name: string; type: string }> | null; onchange: (() => void) | null; getContext(kind: "2d"): Pen; toDataURL(type: string): string; click(): void; remove(): void };
type Web = { document?: { createElement(tag: string): El; body: { appendChild(e: El): void } }; Path2D: new (d: string) => unknown; createImageBitmap(file: unknown): Promise<Bitmap> };
const web = globalThis as unknown as Web;
export const canDraw = (): boolean => typeof web.document?.createElement === "function";

export const letterOf = (name: string): string => (/[A-Za-z0-9]/.exec(slackName(name))?.[0] ?? "P").toUpperCase();

/** As a PNG, in an address of its own. */
export function draw(choice: Choice, name: string, own: Bitmap | null, side = SIDE): string {
  const canvas = web.document!.createElement("canvas"); canvas.width = canvas.height = side;
  const pen = canvas.getContext("2d"); pen.scale(side / 100, side / 100);
  if (choice === "own") {
    // The middle of it, as large a square as it has.
    if (own) { const s = Math.min(own.width, own.height); pen.drawImage(own, (own.width - s) / 2, (own.height - s) / 2, s, s, 0, 0, 100, 100); }
    return canvas.toDataURL("image/png");
  }
  pen.fillStyle = FILL[choice]; pen.fillRect(0, 0, 100, 100); pen.fillStyle = "#ffffff";
  if (choice === "paseo") { pen.translate(12, 12); pen.scale(76 / 700, 76 / 700); pen.fill(new web.Path2D(PASEO_MARK), "evenodd"); }
  else if (choice === "chat") {
    pen.beginPath(); pen.roundRect(19, 23, 62, 45, 13); pen.fill();
    pen.beginPath(); pen.moveTo(31, 62); pen.lineTo(31, 82); pen.lineTo(51, 66); pen.closePath(); pen.fill();
    pen.fillStyle = FILL.chat; for (const x of [36, 50, 64]) { pen.beginPath(); pen.arc(x, 45.5, 4.2, 0, 7); pen.fill(); }
  } else {
    const letter = letterOf(name); pen.font = "700 62px system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif"; pen.textAlign = "left"; pen.textBaseline = "alphabetic";
    const m = pen.measureText(letter);
    pen.fillText(letter, 50 - (m.actualBoundingBoxRight - m.actualBoundingBoxLeft) / 2, 50 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
  }
  return canvas.toDataURL("image/png");
}
/** Asks for a picture file. Throws when it can't be read as one. */
export const pick = (): Promise<Bitmap> => new Promise((done, failed) => {
  const input = web.document!.createElement("input"); input.type = "file"; input.accept = "image/*";
  input.onchange = () => { const file = input.files?.[0]; if (file) web.createImageBitmap(file).then(done, failed); };
  input.click();
});
export function save(uri: string, name: string): void {
  const a = web.document!.createElement("a"); a.href = uri; a.download = name; web.document!.body.appendChild(a); a.click(); a.remove();
}
