const category = (name: string, colour: string, types: string[]) => ({
  kind: "category",
  name,
  colour,
  contents: types.map((type) => ({ kind: "block", type })),
});

export const knitToolbox = {
  kind: "categoryToolbox",
  contents: [
    category("Setup", "230", ["knit_cast_on"]),
    category("Rows", "210", ["knit_row", "knit_repeat", "knit_end_row"]),
    category("Stitches", "185", ["knit_knit_color", "knit_purl_color", "knit_yo", "knit_k2tog", "knit_ssk", "knit_m1", "knit_slip", "knit_bind_off"]),
    category("Custom", "290", ["knit_custom"]),
  ],
};
