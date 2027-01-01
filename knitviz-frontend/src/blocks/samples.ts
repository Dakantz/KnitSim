import { eachBlock, type BlockJson, type WorkspaceJson } from "@/blocks/workspaceJson";
import type { KnitClosure } from "@/knitgraph";
import { sockFootCourses } from "@/knitgraph/3d/foot";

type StitchRun = [type: string, stitches: number, colour: string];

const K = "knit_knit_color";
const P = "knit_purl_color";
const YO = "knit_yo";
const K2TOG = "knit_k2tog";
const SSK = "knit_ssk";
const SLIP = "knit_slip";
const BO = "knit_bind_off";

const chain = (blocks: BlockJson[]): BlockJson =>
  blocks.reduceRight((next, block) => ({ ...block, next: { block: next } }));

const castOn = (STITCHES: number, MODE: "FLAT" | "ROUND", COLOR?: string, CLOSURE?: KnitClosure): BlockJson => ({
  type: "knit_cast_on",
  fields: { STITCHES, MODE, ...(COLOR && { COLOR }), ...(CLOSURE && { CLOSURE }) },
});

const run = (part: StitchRun | BlockJson): BlockJson =>
  Array.isArray(part) ? { type: part[0], fields: { STITCHES: part[1], COLOR: part[2] } } : part;

const row = (...parts: (StitchRun | BlockJson)[]): BlockJson => ({
  type: "knit_row",
  inputs: { DO: { block: chain(parts.map(run)) } },
});

const repeat = (TIMES: number, ...body: (StitchRun | BlockJson)[]): BlockJson => ({
  type: "knit_repeat",
  fields: { TIMES },
  inputs: { DO: { block: chain(body.map(run)) } },
});

const LACE = "#7a5ce0";
const HAT = "#796f63";
const DK = "#ae7659";
const OCHRE = "#d97706";
const SAGE = "#059669";
const CRANBERRY = "#b91c1c";
const TEAL = "#0f766e";
const ROSE = "#db2777";
const NAVY = "#1e3a5f";
const CREAM = "#cbd5e1";
const CRIMSON = "#dc2626";
const PLUM = "#7c3aed";

// Two by Two (Anne G.): move the marker one stitch into K2, then shape four equal sections.
const ribRuns = (stitches: string[]): StitchRun[] => {
  const runs: StitchRun[] = [];
  for (const stitch of stitches) {
    const last = runs[runs.length - 1];
    if (last?.[0] === stitch) last[1]++;
    else runs.push([stitch, 1, HAT]);
  }
  return runs;
};

const beanieCrown = (): BlockJson[] => {
  const rounds: BlockJson[] = [];
  let section = Array.from({ length: 28 }, (_, i) => [K, P, P, K][i % 4]);
  while (section.length > 4) {
    const middle = section.slice(2, -2);
    const decrease = row(repeat(4, [SSK, 1, HAT], ...ribRuns(middle), [K2TOG, 1, HAT]));
    if (!rounds.length) decrease.fields = { OFFSET: 1 };
    rounds.push(decrease);
    section = [K, ...middle, K];
    if (section.length >= 12) rounds.push(row(repeat(4, ...ribRuns(section))));
  }
  return rounds;
};

const wedgeToeDecrease = (knits: number, color = CRIMSON): BlockJson =>
  row(
    repeat(
      2,
      [K, 1, color],
      [SSK, 1, color],
      ...(knits ? [[K, knits, color] as StitchRun] : []),
      [K2TOG, 1, color],
      [K, 1, color],
    ),
  );

const shawlIncreaseRow = (wingKnits: number): BlockJson =>
  row(
    [K, 1, PLUM],
    [YO, 1, PLUM],
    [K, wingKnits, PLUM],
    [YO, 1, PLUM],
    [K, 2, PLUM],
    [YO, 1, PLUM],
    [K, wingKnits, PLUM],
    [YO, 1, PLUM],
    [K, 1, PLUM],
  );

const sample = (name: string, ...blocks: BlockJson[]): WorkspaceJson => {
  const workspace = { blocks: { languageVersion: 0, blocks: [{ ...chain(blocks), x: 22, y: 24 }] } };
  let count = 0;
  eachBlock(workspace, (block) => {
    block.id = `${name}-${count++}`;
  });
  return workspace;
};

export const samples: Record<string, WorkspaceJson> = {
  "Striped Pattern": sample(
    "striped",
    castOn(24, "FLAT"),
    row([K, 24, "#ffff00"]),
    repeat(10, row([K, 6, "#0000ff"], [P, 4, "#ff0000"], [K, 4, "#0000ff"], [P, 4, "#ff0000"], [K, 6, "#0000ff"])),
    row([K, 24, "#ffff00"]),
  ),
  "Garter Stitch Swatch": sample(
    "garter",
    castOn(16, "FLAT", OCHRE),
    repeat(12, row([K, 16, OCHRE])),
    row([BO, 16, OCHRE]),
  ),
  "Seed Stitch Swatch": sample(
    "seed",
    castOn(17, "FLAT", SAGE),
    repeat(10, row(repeat(8, [K, 1, SAGE], [P, 1, SAGE]), [K, 1, SAGE])),
  ),
  "2x2 Ribbed Scarf": sample(
    "ribscarf",
    castOn(22, "FLAT", CRANBERRY),
    repeat(
      108,
      row([SLIP, 1, CRANBERRY], repeat(5, [K, 2, CRANBERRY], [P, 2, CRANBERRY]), [K, 1, CRANBERRY]),
      row([SLIP, 1, CRANBERRY], repeat(5, [K, 2, CRANBERRY], [P, 2, CRANBERRY]), [P, 1, CRANBERRY]),
    ),
  ),
  Basketweave: sample(
    "basket",
    castOn(20, "FLAT", TEAL),
    repeat(
      2,
      repeat(2, row(repeat(2, [K, 4, TEAL], [P, 4, TEAL]), [K, 4, TEAL]), row(repeat(2, [P, 4, TEAL], [K, 4, TEAL]), [P, 4, TEAL])),
      repeat(2, row(repeat(2, [P, 4, TEAL], [K, 4, TEAL]), [P, 4, TEAL]), row(repeat(2, [K, 4, TEAL], [P, 4, TEAL]), [K, 4, TEAL])),
    ),
  ),
  "Lace Band": sample(
    "lace",
    castOn(20, "FLAT", LACE),
    row([K, 20, LACE]),
    repeat(
      3,
      row([K, 1, LACE], repeat(3, [YO, 1, LACE], [SSK, 1, LACE], [K, 1, LACE], [K2TOG, 1, LACE], [YO, 1, LACE], [K, 1, LACE]), [K, 1, LACE]),
      row([K, 1, LACE], [P, 18, LACE], [K, 1, LACE]),
    ),
  ),
  "Feather and Fan Lace": sample(
    "featherfan",
    castOn(20, "FLAT", ROSE),
    repeat(
      3,
      row([K, 20, ROSE]),
      row([K, 1, ROSE], [P, 18, ROSE], [K, 1, ROSE]),
      row([K, 1, ROSE], [K2TOG, 3, ROSE], repeat(6, [YO, 1, ROSE], [K, 1, ROSE]), [K2TOG, 3, ROSE], [K, 1, ROSE]),
      row([K, 20, ROSE]),
    ),
  ),
  Beanie: sample(
    "beanie",
    castOn(112, "ROUND", HAT, "gather"),
    // Cropped variant; use 60–68 rounds for the printed length at 28 rounds/10 cm.
    repeat(44, row(repeat(28, [K, 2, HAT], [P, 2, HAT]))),
    ...beanieCrown(),
  ),
  "Slow Morning DK Sock (fitted heel)": sample(
    "dk-sock",
    castOn(52, "ROUND", DK, "graft"),
    repeat(80, row(repeat(13, [K, 2, DK], [P, 2, DK]))),
    // The heel turn is geometric; these courses keep a ribbed instep and plain sole.
    repeat(sockFootCourses(40), row(repeat(6, [K, 2, DK], [P, 2, DK]), [K, 28, DK])),
    ...Array.from({ length: 7 }, (_, i) => [
      row([K, 52 - 4 * i, DK]),
      wedgeToeDecrease(20 - 2 * i, DK),
    ]).flat(),
    wedgeToeDecrease(6, DK),
  ),
  "Top-Down Sock (Wedge Toe)": sample(
    "sock",
    castOn(24, "ROUND", NAVY, "graft"),
    repeat(4, row(repeat(6, [K, 2, NAVY], [P, 2, NAVY]))),
    repeat(3, row([K, 24, CREAM]), row([K, 24, NAVY])),
    repeat(3, row([K, 24, CRIMSON])),
    repeat(4, row([K, 24, CREAM])),
    wedgeToeDecrease(6),
    row([K, 20, CRIMSON]),
    wedgeToeDecrease(4),
    row([K, 16, CRIMSON]),
    wedgeToeDecrease(2),
    wedgeToeDecrease(0),
  ),
  "Triangle Shawl": sample(
    "shawl",
    castOn(6, "FLAT", PLUM),
    shawlIncreaseRow(1),
    row([K, 1, PLUM], [P, 8, PLUM], [K, 1, PLUM]),
    shawlIncreaseRow(3),
    row([K, 1, PLUM], [P, 12, PLUM], [K, 1, PLUM]),
    shawlIncreaseRow(5),
    row([K, 1, PLUM], [P, 16, PLUM], [K, 1, PLUM]),
    shawlIncreaseRow(7),
    row([K, 1, PLUM], [P, 20, PLUM], [K, 1, PLUM]),
    shawlIncreaseRow(9),
    row([K, 26, PLUM]),
    row([BO, 26, PLUM]),
  ),
};
