/**
 * PHOTO → TASK CARDS. A device sends a photo of a handwritten list; the
 * server asks a model running on the SAME machine (Ollama: nothing leaves
 * it) to read it and answers with draft cards. The photo is never stored.
 *
 *   device ──POST /api/photos/read { image }──► server ──► local model
 *          ◄── { cards: [{ title, description, mode }] } ──
 *
 * The cards are only DRAFTS: the user edits and confirms them on the device.
 */
import { z } from "zod";
import { LIMITS, TaskModeSchema } from "./entities.ts";

/** Biggest photo (base64 characters) one request may carry: devices shrink photos first. */
export const PHOTO_MAX_BASE64 = 3_500_000;
/** The most cards one photo can give. */
export const PHOTO_MAX_CARDS = 100;

export const PhotoReadRequestSchema = z.strictObject({
  /** The image bytes, base64 (no "data:" prefix). */
  image: z.string().min(1).max(PHOTO_MAX_BASE64).regex(/^[A-Za-z0-9+/=]+$/, "image must be base64"),
});
export type PhotoReadRequest = z.infer<typeof PhotoReadRequestSchema>;

/** One draft card read from a photo. */
export const PhotoCardSchema = z.strictObject({
  title: z.string().trim().min(1).max(LIMITS.titleMax),
  description: z.string().max(LIMITS.descriptionMax).nullable(),
  mode: TaskModeSchema,
});
export type PhotoCard = z.infer<typeof PhotoCardSchema>;

export const PhotoReadResponseSchema = z.strictObject({
  cards: z.array(PhotoCardSchema).max(PHOTO_MAX_CARDS),
});
export type PhotoReadResponse = z.infer<typeof PhotoReadResponseSchema>;
