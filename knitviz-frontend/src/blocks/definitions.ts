const statement = { previousStatement: null, nextStatement: null };

const stitchBlock = (type: string, label: string, count: number, colour: string) => ({
  type,
  message0: `${label} %1 stitches in %2`,
  args0: [
    { type: "field_number", name: "STITCHES", value: count, min: 1 },
    { type: "field_colour", name: "COLOR", colour },
  ],
  ...statement,
  colour: 185,
});

export const blockDefinitions = [
  {
    type: "knit_cast_on",
    message0: "Cast on %1 stitches (%2) in %3; finish %4",
    args0: [
      { type: "field_number", name: "STITCHES", value: 24, min: 1 },
      { type: "field_dropdown", name: "MODE", options: [["Flat", "FLAT"], ["Round", "ROUND"]] },
      { type: "field_colour", name: "COLOR", colour: "#0011ff" },
      { type: "field_dropdown", name: "CLOSURE", options: [["Open", "open"], ["Gather", "gather"], ["Graft", "graft"]] },
    ],
    nextStatement: null,
    colour: 230,
  },
  {
    type: "knit_row",
    message0: "Row (shift marker by %1)",
    args0: [{ type: "field_number", name: "OFFSET", value: 0, min: 0, precision: 1 }],
    message1: "do %1",
    message2: "then end row",
    args1: [{ type: "input_statement", name: "DO" }],
    ...statement,
    colour: 210,
  },
  {
    type: "knit_repeat",
    message0: "Repeat %1 times",
    message1: "do %1",
    args0: [{ type: "field_number", name: "TIMES", value: 3, min: 1 }],
    args1: [{ type: "input_statement", name: "DO" }],
    ...statement,
    colour: 120,
  },
  { type: "knit_end_row", message0: "End row", ...statement, colour: 160 },
  stitchBlock("knit_knit_color", "Knit", 4, "#3366ff"),
  stitchBlock("knit_purl_color", "Purl", 4, "#7ca9ff"),
  stitchBlock("knit_yo", "Yarn over", 1, "#3366ff"),
  stitchBlock("knit_k2tog", "K2tog", 1, "#3366ff"),
  stitchBlock("knit_ssk", "SSK", 1, "#3366ff"),
  stitchBlock("knit_m1", "M1", 1, "#3366ff"),
  stitchBlock("knit_slip", "Slip", 1, "#3366ff"),
  stitchBlock("knit_bind_off", "Bind off", 4, "#3366ff"),
  {
    type: "knit_custom",
    message0: "Custom code %1",
    args0: [{ type: "field_multilinetext", name: "CODE", text: "this.knit(4);", spellcheck: false }],
    ...statement,
    colour: 290,
    tooltip: "this.knit, purl, yo, k2tog, ssk, m1, end_row, color",
  },
];
