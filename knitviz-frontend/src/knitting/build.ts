import * as Blockly from "blockly";
import { javascriptGenerator } from "blockly/javascript";
import { KnitGraph, KnitNode } from "@/knitgraph";
import { graphToSnapshot, type GraphSnapshot } from "@/knitgraph/snapshot";
import { registerBlocks } from "@/blocks";
import { eachBlock, type WorkspaceJson } from "@/blocks/workspaceJson";
import { applyChart, readChart } from "@/knitting/chart";
import { createStitchIndex } from "@/knitting/stitchIndex";

export type BuildError = { message: string; blockId: string | null };
export type CodeRegion = { blockId: string; from: number; to: number; indent: string };
export type DisplayCode = { text: string; regions: CodeRegion[]; spans?: CodeRegion[] };
export type BuildResult = { code: string; displayCode: DisplayCode; graph: GraphSnapshot; error: BuildError | null };

const AT_LINE = /^(\s*)this\.at\((.*)\);$/;
const END_LINE = "//@end";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const generateCode = (workspace: WorkspaceJson) => {
  const headless = new Blockly.Workspace();
  try {
    Blockly.serialization.workspaces.load(workspace, headless);
    return javascriptGenerator.workspaceToCode(headless);
  } finally {
    headless.dispose();
  }
};

const findSyntaxError = (workspace: WorkspaceJson) => {
  let error: BuildError | null = null;
  eachBlock(workspace, (block) => {
    if (error || block.type !== "knit_custom") return;
    try {
      new Function(String(block.fields?.CODE ?? ""));
    } catch (syntaxError) {
      error = { message: messageOf(syntaxError), blockId: block.id ?? null };
    }
  });
  return error;
};

export const toDisplayCode = (code: string): DisplayCode => {
  const lines: string[] = [];
  const lineStarts: number[] = [];
  const regions: CodeRegion[] = [];
  const spans: CodeRegion[] = [];
  let position = 0;
  let lastAt = { blockId: "", indent: "", line: 0 };
  const pendingSpans: { blockId: string; indent: string; line: number }[] = [];

  const flushSpans = () => {
    const last = lines.length - 1;
    if (last < 0) return;
    while (pendingSpans.length > 0) {
      const entry = pendingSpans.shift()!;
      const startLine = Math.min(entry.line, last);
      spans.push({
        blockId: entry.blockId,
        indent: entry.indent,
        from: lineStarts[startLine],
        to: lineStarts[last] + lines[last].length,
      });
    }
  };

  for (const line of code.split("\n")) {
    const at = line.match(AT_LINE);
    if (at) {
      if (pendingSpans.length > 0 && pendingSpans[pendingSpans.length - 1].line < lines.length) {
        flushSpans();
      }
      lastAt = { blockId: JSON.parse(at[2]), indent: at[1], line: lines.length };
      pendingSpans.push({ ...lastAt });
    } else if (line.trim() === END_LINE) {
      const last = lines.length - 1;
      regions.push({ blockId: lastAt.blockId, indent: lastAt.indent, from: lineStarts[lastAt.line], to: lineStarts[last] + lines[last].length });
    } else {
      lines.push(line);
      lineStarts.push(position);
      position += line.length + 1;
    }
  }
  flushSpans();
  return { text: lines.join("\n"), regions, spans };
};

export const readRegions = (text: string, regions: CodeRegion[]) =>
  Object.fromEntries(
    regions.map(({ blockId, from, to, indent }) => [
      blockId,
      text
        .slice(from, to)
        .split("\n")
        .map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line))
        .join("\n"),
    ]),
  );

export const buildKnitting =(workspace: WorkspaceJson): BuildResult => {
  registerBlocks();
  const graph = new KnitGraph();
  let code = "";
  const failed = (error: BuildError): BuildResult => ({ code, displayCode: toDisplayCode(code), graph: { nodes: [], edges: [] }, error });
  try {
    code = generateCode(workspace);
    KnitNode.idCounter = 0;
    graph.execute(code);
    const snapshot = graphToSnapshot(graph);
    const coloured = applyChart(snapshot, readChart(workspace), createStitchIndex(snapshot));
    return { code, displayCode: toDisplayCode(code), graph: coloured, error: null };
  } catch (error) {
    // graph.execute compiles once; only a SyntaxError needs the per-block check to name the block
    const syntaxError = error instanceof SyntaxError ? findSyntaxError(workspace) : null;
    if (syntaxError) return failed(syntaxError);
    return failed({ message: messageOf(error), blockId: graph.state.blockId });
  }
};

export const buildFromCode = (code: string, workspace?: WorkspaceJson): BuildResult => {
  const graph = new KnitGraph();
  const displayCode: DisplayCode = { text: code, regions: [] };
  const failed = (error: BuildError): BuildResult => ({ code, displayCode, graph: { nodes: [], edges: [] }, error });
  try {
    KnitNode.idCounter = 0;
    graph.execute(code);
    const snapshot = graphToSnapshot(graph);
    const coloured = workspace ? applyChart(snapshot, readChart(workspace), createStitchIndex(snapshot)) : snapshot;
    return { code, displayCode, graph: coloured, error: null };
  } catch (error) {
    return failed({ message: messageOf(error), blockId: null });
  }
};
