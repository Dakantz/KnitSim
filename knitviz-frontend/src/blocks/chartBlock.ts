import type * as Blockly from "blockly";
import type { ChartCells } from "@/knitting/chart";

type ChartBlock = Blockly.Block & { cells: ChartCells };

export const chartBlock = {
  init(this: ChartBlock) {
    this.cells = {};
    this.suppressPrefixSuffix = true;
    this.appendDummyInput().appendField("Colour chart").appendField("0 painted", "COUNT");
    this.setColour(20);
    this.setTooltip("Painted stitch colours. Edit them in the chart grid or by painting in 3D.");
  },
  saveExtraState(this: ChartBlock) {
    return { cells: this.cells };
  },
  loadExtraState(this: ChartBlock, state: { cells?: ChartCells }) {
    this.cells = { ...state.cells };
    this.setFieldValue(`${Object.keys(this.cells).length} painted`, "COUNT");
  },
};
