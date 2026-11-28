import { afterEach, describe, expect, it, vi } from "vitest";
import { squarePhoto } from "./avatar";

describe("preparing a profile photo", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("refuses files that aren't images", async () => {
    await expect(squarePhoto(new File(["hello"], "notes.txt", { type: "text/plain" }))).rejects.toThrow("Choose an image file");
  });

  it("explains when the browser can't open the photo (for example HEIC)", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => { throw new DOMException("unsupported", "InvalidStateError"); }));
    await expect(squarePhoto(new File([new Uint8Array(4)], "IMG_0001.heic", { type: "image/heic" })))
      .rejects.toThrow("This browser can't open that photo. Try a JPEG or PNG.");
  });
});
