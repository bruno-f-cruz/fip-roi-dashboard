import { describe, expect, it } from "vitest";
import { circleRuns, roiMeans, runsPixelCount } from "./roi";
import { windowFrames } from "./fip";

describe("windowFrames", () => {
  const t = Array.from({ length: 20 * 60 * 30 + 1 }, (_, i) => 1000 + i / 20); // 30 min at 20 Hz
  it("takes minutes 10–15", () => {
    expect(windowFrames(t, 600, 900)).toEqual([12000, 18000]);
  });
  it("slides the window back when the recording is short", () => {
    const short = t.slice(0, 20 * 60 * 12 + 1); // 12 min
    expect(windowFrames(short, 600, 900)).toEqual([20 * 60 * 7, short.length]);
  });
  it("clips to the whole recording when it is shorter than the window", () => {
    const tiny = t.slice(0, 20 * 60 * 3 + 1);
    expect(windowFrames(tiny, 600, 900)).toEqual([0, tiny.length]);
  });
});

describe("circleRuns", () => {
  it("covers roughly pi r^2 pixels", () => {
    const n = runsPixelCount(circleRuns({ x: 100, y: 100, r: 20 }, 200, 200));
    expect(Math.abs(n - Math.PI * 400)).toBeLessThan(40);
  });
  it("clips at edges", () => {
    const runs = circleRuns({ x: 0, y: 0, r: 5 }, 10, 10);
    for (let i = 0; i < runs.length; i += 2) expect(runs[i] % 10).toBe(0);
    expect(runsPixelCount(runs)).toBeGreaterThan(0);
  });
});

describe("roiMeans", () => {
  it("averages ROI pixels per frame", () => {
    const W = 4;
    const H = 4;
    const data = new Uint16Array(W * H * 2);
    data.fill(10, 0, 16);
    data.fill(30, 16, 32);
    const runs = [circleRuns({ x: 1.5, y: 1.5, r: 1 }, W, H)];
    const out = new Float32Array(2);
    roiMeans(data, 16, 2, runs, [runsPixelCount(runs[0])], out);
    expect(Array.from(out)).toEqual([10, 30]);
  });
});
