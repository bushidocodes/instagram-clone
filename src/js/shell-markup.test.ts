import { describe, expect, it } from "vitest";
import indexHtml from "../../index.html?raw";
import fallbackHtml from "../../public/fallback.html?raw";

describe("capture markup", () => {
  it("gives the capture canvas integer 320 by 240 dimensions", () => {
    const canvas = indexHtml.match(/<canvas id="canvas"([^>]*)>/)?.[1] ?? "";
    expect(canvas).toContain('width="320"');
    expect(canvas).toContain('height="240"');
    expect(canvas).not.toMatch(/width="\d+px"|height="\d+px"/);
  });

  it("lets the camera preview play inline and muted", () => {
    const video = indexHtml.match(/<video id="player"([^>]*)>/)?.[1] ?? "";
    expect(video).toContain("autoplay");
    expect(video).toContain("playsinline");
    expect(video).toContain("muted");
  });
});

describe("offline fallback page", () => {
  it("is a static offline page that links home and does not lock scaling", () => {
    expect(fallbackHtml).toContain("You're offline");
    expect(fallbackHtml).toContain('href="/"');
    expect(fallbackHtml).not.toMatch(/user-scalable\s*=\s*no/i);
    expect(fallbackHtml).not.toMatch(
      /cdnjs|material-design-lite|\/src\/css\/app\.css|material\.min\.js|\/src\/js\/app\.js/,
    );
  });
});
