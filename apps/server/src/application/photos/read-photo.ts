import type { PhotoReadResponse } from "@pm/shared";
import type { PhotoReader } from "../../ports/services.ts";

/**
 * Read one photo into DRAFT task cards. Nothing is saved: the photo lives
 * only in memory for this request, and the cards go back to the device,
 * where the user edits and confirms them.
 */
export class ReadPhoto {
  private readonly deps: { reader: PhotoReader };
  constructor(deps: { reader: PhotoReader }) {
    this.deps = deps;
  }

  async execute(imageBase64: string): Promise<PhotoReadResponse> {
    return { cards: await this.deps.reader.read(imageBase64) };
  }
}
