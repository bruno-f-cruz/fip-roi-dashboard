// ROI colours (same as the acquisition software); ROI i uses COLORS[i % 8].
export const COLORS = [
  "#FF3232", // ROI 0: red
  "#3264FF", // ROI 1: blue
  "#9632FF", // ROI 2: purple
  "#FFD700", // ROI 3: yellow
  "#FF8C00", // ROI 4: orange
  "#00D2FF", // ROI 5: cyan
  "#FF50B4", // ROI 6: pink
  "#A0522D", // ROI 7: brown
];

export const roiColor = (i: number): string => COLORS[i % COLORS.length];
