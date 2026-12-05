/**
 * PHOTO READER on top of OLLAMA running on this same machine: the photo goes
 * to localhost only, never to the internet. One vision model reads the
 * handwriting AND decides each card's title, description and sync/async,
 * answering in a fixed JSON shape (Ollama's structured outputs).
 *
 * The machine is small (a MacBook Air): photos are read ONE AT A TIME, in
 * arrival order; the others wait their turn.
 */
import { LIMITS, PHOTO_MAX_CARDS, type PhotoCard } from "@pm/shared";
import { ReaderUnavailableError } from "../../domain/errors.ts";
import type { PhotoReader } from "../../ports/services.ts";

export interface OllamaConfig {
  /** e.g. http://127.0.0.1:11434 */
  url: string;
  /** A vision model, e.g. qwen2.5vl:3b */
  model: string;
  /** Longest one photo may take (ms). */
  timeoutMs: number;
}

/** What the model must answer: exactly this JSON shape. */
const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    tasks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          description: { type: "string" },
          mode: { type: "string", enum: ["sync", "async"] },
        },
        required: ["title", "description", "mode"],
      },
    },
  },
  required: ["tasks"],
} as const;

export const READER_PROMPT = `You read photos of handwritten to-do lists written in English.
Find every task written on the paper and return it as JSON.
For each task:
- "title": a short name for the task (at most 10 words), using the writer's own words.
- "description": any extra detail written with it (sub-points, notes, times, people); "" if none.
- "mode": "async" if the task mostly runs or waits in the background (waiting for a reply, a download, laundry, something cooking, a delivery), otherwise "sync" (needs full attention).
Rules:
- Skip items that are crossed out or already ticked as done.
- Skip headings, dates and doodles that are not tasks.
- Keep the order of the paper, top to bottom.
- Do not invent tasks. If you cannot read anything, return {"tasks": []}.`;

export class OllamaPhotoReader implements PhotoReader {
  private readonly config: OllamaConfig;
  private readonly fetchFn: typeof fetch;
  private turn: Promise<unknown> = Promise.resolve();

  constructor(config: OllamaConfig, fetchFn: typeof fetch = fetch) {
    this.config = config;
    this.fetchFn = fetchFn;
  }

  read(imageBase64: string): Promise<PhotoCard[]> {
    const run = this.turn.then(() => this.readNow(imageBase64));
    this.turn = run.catch(() => undefined);
    return run;
  }

  private async readNow(image: string): Promise<PhotoCard[]> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.config.url.replace(/\/$/, "")}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(this.config.timeoutMs),
        body: JSON.stringify({
          model: this.config.model,
          stream: false,
          format: ANSWER_SCHEMA,
          options: { temperature: 0 },
          messages: [
            { role: "system", content: READER_PROMPT },
            { role: "user", content: "Read the tasks on this paper.", images: [image] },
          ],
        }),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new ReaderUnavailableError(timedOut ? "The photo reader took too long" : "The photo reader (Ollama) is not running on the server");
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      if (res.status === 404) throw new ReaderUnavailableError(`The model "${this.config.model}" is not installed: run ollama pull ${this.config.model}`);
      throw new ReaderUnavailableError(`The photo reader failed (${res.status})${text ? `: ${text.slice(0, 200)}` : ""}`);
    }
    const body = (await res.json().catch(() => null)) as { message?: { content?: unknown } } | null;
    return parseAnswer(body?.message?.content);
  }
}

/**
 * The model's answer, made safe: bad JSON or bad items are dropped, never
 * trusted. Titles lose ";" (it ends an activity in a log) and are cut to the
 * limits; exact repeats are dropped.
 */
export function parseAnswer(content: unknown): PhotoCard[] {
  if (typeof content !== "string") return [];
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return [];
  }
  const items = (raw as { tasks?: unknown })?.tasks;
  if (!Array.isArray(items)) return [];
  const out: PhotoCard[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const o = it as Record<string, unknown>;
    const title = typeof o.title === "string" ? o.title.replace(/;/g, ",").replace(/\s+/g, " ").trim().slice(0, LIMITS.titleMax).trim() : "";
    if (!title) continue;
    const desc = typeof o.description === "string" ? o.description.trim().slice(0, LIMITS.descriptionMax) : "";
    const card: PhotoCard = { title, description: desc || null, mode: o.mode === "async" ? "async" : "sync" };
    const key = JSON.stringify(card);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(card);
    if (out.length >= PHOTO_MAX_CARDS) break;
  }
  return out;
}
