import * as Blockly from "blockly";

export type BlockJson = Blockly.serialization.blocks.State;
export type WorkspaceJson = { blocks?: { languageVersion: number; blocks: BlockJson[] } };

const visitBlock = (block: BlockJson | undefined, visit: (block: BlockJson) => void) => {
  if (!block) return;
  visit(block);
  Object.values(block.inputs ?? {}).forEach((input) => visitBlock(input.block, visit));
  visitBlock(block.next?.block, visit);
};

export const eachBlock = (workspace: WorkspaceJson, visit: (block: BlockJson) => void) => {
  workspace.blocks?.blocks.forEach((block) => visitBlock(block, visit));
};

export const setBlockField = (workspace: WorkspaceJson, blockId: string, field: string, value: string): WorkspaceJson => {
  const copy = structuredClone(workspace);
  eachBlock(copy, (block) => {
    if (block.id === blockId) block.fields = { ...block.fields, [field]: value };
  });
  return copy;
};

export const loadWorkspaceJson = (json: WorkspaceJson, workspace: Blockly.Workspace, group: string, recordUndo: boolean) => {
  Blockly.Events.setGroup(group);
  try {
    Blockly.serialization.workspaces.load(json, workspace, { recordUndo });
  } finally {
    Blockly.Events.setGroup(false);
  }
};
