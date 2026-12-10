import * as Blockly from "blockly";
import { registerFieldColour } from "@blockly/field-colour";
import { registerFieldMultilineInput } from "@blockly/field-multilineinput";
import { blockDefinitions } from "@/blocks/definitions";
import { chartBlock } from "@/blocks/chartBlock";
import { registerGenerators } from "@/blocks/generators";
import { CHART_BLOCK } from "@/knitting/chart";

export const registerBlocks = () => {
  if (Blockly.Blocks[CHART_BLOCK]) return;
  registerFieldColour();
  registerFieldMultilineInput();
  Blockly.common.defineBlocks(Blockly.common.createBlockDefinitionsFromJsonArray(blockDefinitions));
  Blockly.Blocks[CHART_BLOCK] = chartBlock;
  registerGenerators();
};
