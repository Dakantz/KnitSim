import type * as Blockly from "blockly";
import { javascriptGenerator } from "blockly/javascript";
import { CHART_BLOCK } from "@/knitting/chart";

const stitches = (method: string, type?: string) => (block: Blockly.Block) =>
  `this.color(${JSON.stringify(block.getFieldValue("COLOR"))});\nthis.${method}(${Number(block.getFieldValue("STITCHES"))}${type ? `, "${type}"` : ""});\n`;

export const registerGenerators = () => {
  javascriptGenerator.STATEMENT_PREFIX = "this.at(%1);\n";
  javascriptGenerator.injectId = (message: string, block: Blockly.Block) =>
    message.replace(/%1/g, () => JSON.stringify(block.id));

  Object.assign(javascriptGenerator.forBlock, {
    knit_cast_on: (block: Blockly.Block) => {
      const closure = block.getFieldValue("CLOSURE");
      const finish = closure === "open" ? "" : `, ${JSON.stringify(closure)}`;
      return `this.color(${JSON.stringify(block.getFieldValue("COLOR"))});
this.cast_on(${Number(block.getFieldValue("STITCHES"))}, "${block.getFieldValue("MODE") === "ROUND" ? "round" : "flat"}"${finish});\n`;
    },
    knit_row: (block: Blockly.Block) => {
      const offset = Number(block.getFieldValue("OFFSET"));
      const shift = offset ? `this.shift_marker(${offset});\n` : "";
      return `${shift}${javascriptGenerator.statementToCode(block, "DO")}this.end_row();\n`;
    },
    knit_repeat: (block: Blockly.Block) =>
      `this.repeat(${Number(block.getFieldValue("TIMES"))}, () => {\n${javascriptGenerator.statementToCode(block, "DO")}});\n`,
    knit_end_row: () => "this.end_row();\n",
    knit_knit_color: stitches("knit"),
    knit_purl_color: stitches("purl"),
    knit_yo: stitches("yo"),
    knit_k2tog: stitches("k2tog"),
    knit_ssk: stitches("ssk"),
    knit_m1: stitches("m1"),
    knit_slip: stitches("knit", "SLIP"),
    knit_bind_off: stitches("knit", "BIND_OFF"),
    knit_custom: (block: Blockly.Block) => `${block.getFieldValue("CODE")}\n//@end\n`,
    [CHART_BLOCK]: () => "",
  });
};
