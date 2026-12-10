import { defineStore } from "pinia";

const codeSampleMap: Record<string, string> = {
  "Simple Flat": `this.cast_on(24)
for (let row = 0; row < 16; row++) {
  this.color(row % 2 === 0 ? '#3366ff' : '#ff7a59')
  this.knit(24, row % 2 === 0 ? 'knit' : 'purl')
  this.end_row()
}`,
  Beanie: `this.cast_on(16, 'round')
this.color('#6b8afd')
for (let row = 0; row < 2; row++) {
  for (let repeat = 0; repeat < 8; repeat++) {
    this.knit(1, 'knit')
    this.knit(1, 'purl')
  }
  this.end_row()
}
for (const stitches of [16, 15, 12, 7, 3]) {
  this.knit(stitches, 'knit')
  this.end_row()
}`,
  "Ribbed Panel": `this.cast_on(28, 'flat')
for (let row = 0; row < 14; row++) {
  this.color(row % 2 === 0 ? '#3f6fcf' : '#6ea9ff')
  for (let section = 0; section < 7; section++) {
    const stitch = section % 2 === 0 ? 'knit' : 'purl'
    this.knit(4, stitch)
  }
  this.end_row()
}`
};

const sampleNames = Object.keys(codeSampleMap);

export const useCodeSamplesStore = defineStore("codeSamples", () => {
  const getSample = (name: string) => {
    return codeSampleMap[name] ?? "";
  };

  return {
    samples: codeSampleMap,
    names: sampleNames,
    getSample,
  };
});
