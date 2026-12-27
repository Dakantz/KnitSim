import type { WorkspaceJson } from "@/blocks/workspaceJson";
import type { Locale } from "@/i18n";
import type { GraphSnapshot } from "@/knitgraph/snapshot";
import { STITCH_TYPES, readPattern, type KnitModeValue, type PatternChip, type PatternRow } from "@/knitting/pattern";

const DE_STITCH_NAMES: Record<string, string> = {
  knit_knit_color: "Rechts",
  knit_purl_color: "Links",
  knit_yo: "Umschlag",
  knit_k2tog: "2 re zus",
  knit_ssk: "2 überzogen zus",
  knit_m1: "1 zunehmen",
  knit_slip: "Abheben",
  knit_bind_off: "Abketten",
};

const GUIDE_COPY: Record<
  Locale,
  {
    noCastOn: string;
    flat: string;
    round: string;
    yarn: string;
    custom: string;
    sts: string;
    docSuffix: string;
    preview3d: string;
    uvChart: string;
    instructions: string;
  }
> = {
  en: {
    noCastOn: "No cast-on block found.",
    flat: "flat",
    round: "in the round",
    yarn: "yarn",
    custom: "custom",
    sts: "sts",
    docSuffix: "KnitSim Guide",
    preview3d: "3D Preview",
    uvChart: "UV Stitch Chart",
    instructions: "Knit-by-Knit Instructions",
  },
  de: {
    noCastOn: "Kein Anschlag-Block gefunden.",
    flat: "flach",
    round: "in Runden",
    yarn: "Garn",
    custom: "Benutzerdefiniert",
    sts: "M",
    docSuffix: "KnitSim Anleitung",
    preview3d: "3D-Vorschau",
    uvChart: "UV-Strickdiagramm",
    instructions: "Masche-für-Masche-Anleitung",
  },
};

const formatChip = (chip: PatternChip, locale: Locale): string => {
  if (chip.chips) {
    const inner = chip.chips.map((c) => formatChip(c, locale)).join(", ");
    return `*${inner}* ×${chip.times ?? 1}`;
  }
  const meta = STITCH_TYPES[chip.block.type];
  const count = Number(chip.block.fields?.STITCHES ?? 0);
  if (!meta) return GUIDE_COPY[locale].custom;
  const label = locale === "de" ? (DE_STITCH_NAMES[chip.block.type] ?? meta.plain) : meta.plain;
  const color = chip.block.fields?.COLOR ? ` (${chip.block.fields.COLOR})` : "";
  return `${label} ${count}${color}`;
};

const rowLabel = (row: PatternRow, index: number, mode: KnitModeValue, locale: Locale) => {
  const singular = locale === "de" ? (mode === "ROUND" ? "Runde" : "Reihe") : "Row";
  const plural = locale === "de" ? (mode === "ROUND" ? "Runden" : "Reihen") : "Rows";
  if (!row.rowNumbers.length) return `${singular} ${index + 1}`;
  const first = row.rowNumbers[0];
  const last = row.rowNumbers[row.rowNumbers.length - 1];
  return first === last ? `${singular} ${first}` : `${plural} ${first}–${last}`;
};

export const buildPatternGuide = (
  workspace: WorkspaceJson,
  graph?: GraphSnapshot,
  locale: Locale = "en",
): string => {
  const copy = GUIDE_COPY[locale];
  const pattern = readPattern(workspace, graph);
  if (!pattern.castOn) return copy.noCastOn;
  const castOn = Number(pattern.castOn.fields?.STITCHES ?? 0);
  const colour = String(pattern.castOn.fields?.COLOR ?? "");
  const modeLabel = pattern.mode === "ROUND" ? copy.round : copy.flat;
  const castOnLine =
    locale === "de"
      ? `${castOn} Maschen anschlagen (${modeLabel}${colour ? `, ${copy.yarn} ${colour}` : ""}).`
      : `Cast on ${castOn} stitches (${modeLabel}${colour ? `, ${copy.yarn} ${colour}` : ""}).`;
  const lines: string[] = [castOnLine, ""];
  pattern.rows.forEach((row, index) => {
    if (row.markerOffset) {
      lines.push(locale === "de"
        ? `Rundenbeginn um ${row.markerOffset} M nach vorne versetzen.`
        : `Move the round marker forward by ${row.markerOffset} sts.`);
    }
    const label = rowLabel(row, index, pattern.mode, locale);
    const body = row.chips.map((c) => formatChip(c, locale)).join(", ") || "—";
    const count = row.counts[row.counts.length - 1]?.count;
    const suffix = count !== undefined ? ` [${count} ${copy.sts}]` : "";
    lines.push(`${label}: ${body}.${suffix}`);
  });
  if (pattern.closure === "gather") {
    lines.push(locale === "de" ? "Faden durch die restlichen Maschen ziehen und festziehen." : "Thread yarn through the remaining stitches and pull tight.");
  } else if (pattern.closure === "graft") {
    lines.push(locale === "de" ? "Restliche Maschen im Maschenstich verbinden." : "Graft the remaining stitches together.");
  }
  return lines.join("\n");
};

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const formatInline = (text: string) => {
  let out = escapeHtml(text);
  out = out.replace(
    /\*\*(.+?)\*\*/g,
    "<strong>$1</strong>",
  );
  out = out.replace(
    /\*([^*]+?)\*\s*(×\d+|x\d+)/g,
    '<span class="guide-repeat">$1</span> <span class="guide-times">$2</span>',
  );
  out = out.replace(/(^|[\s(])\*([^*\n]+?)\*(?=[\s).,;:]|$)/g, "$1<em>$2</em>");
  out = out.replace(/`([^`]+)`/g, '<code class="guide-code">$1</code>');
  out = out.replace(
    /(#[0-9a-fA-F]{6})\b/g,
    '<span class="guide-swatch"><span class="guide-dot" style="background:$1"></span>$1</span>',
  );
  out = out.replace(
    /\[(\d+\s*(?:sts|M))\]/g,
    '<span class="guide-count">$1</span>',
  );
  return out;
};

export const renderGuideHtml = (guideText: string): string => {
  const lines = guideText.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let listTag: "ul" | "ol" | null = null;

  const closeList = () => {
    if (!listTag) return;
    blocks.push(`</${listTag}>`);
    listTag = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }

    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      closeList();
      const level = Math.min(4, heading[1].length + 2);
      blocks.push(`<h${level} class="guide-h${heading[1].length}">${formatInline(heading[2])}</h${level}>`);
      continue;
    }

    const bullet = line.match(/^[-•*]\s+(.+)$/);
    if (bullet) {
      if (listTag !== "ul") {
        closeList();
        listTag = "ul";
        blocks.push('<ul class="guide-list">');
      }
      blocks.push(`<li>${formatInline(bullet[1])}</li>`);
      continue;
    }

    const ordered = line.match(/^\d+[.)]\s+(.+)$/);
    if (ordered) {
      if (listTag !== "ol") {
        closeList();
        listTag = "ol";
        blocks.push('<ol class="guide-list guide-ol">');
      }
      blocks.push(`<li>${formatInline(ordered[1])}</li>`);
      continue;
    }

    closeList();
    const rowMatch = line.match(
      /^((?:Rows?|Rounds?|Reihen?|Runden?)\s+\d+(?:[–-]\d+)?(?:\s*\([^)]+\))?)\s*:\s*(.+)$/i,
    );
    if (rowMatch) {
      blocks.push(
        `<div class="guide-row"><span class="guide-row-label">${escapeHtml(rowMatch[1])}</span><span class="guide-row-body">${formatInline(rowMatch[2])}</span></div>`,
      );
      continue;
    }

    blocks.push(`<p class="guide-p">${formatInline(line)}</p>`);
  }

  closeList();
  return blocks.join("\n");
};

export const GUIDE_CONTENT_CSS = `
  .guide-content { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #0f172a; line-height: 1.6; }
  .guide-content .guide-h1 { font-size: 1.05em; font-weight: 700; margin: 14px 0 6px; color: #0f172a; }
  .guide-content .guide-h2 { font-size: 0.95em; font-weight: 700; margin: 12px 0 4px; color: #1e293b; border-bottom: 1px solid #e2e8f0; padding-bottom: 3px; }
  .guide-content .guide-h3 { font-size: 0.88em; font-weight: 600; margin: 10px 0 4px; color: #334155; }
  .guide-content .guide-p { margin: 0 0 8px; }
  .guide-content .guide-list { margin: 4px 0 10px; padding-left: 20px; list-style: disc; }
  .guide-content .guide-ol { list-style: decimal; }
  .guide-content .guide-list li { margin: 3px 0; }
  .guide-content .guide-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; padding: 6px 10px; margin: 4px 0; border-radius: 6px; background: #f8fafc; border: 1px solid #e2e8f0; }
  .guide-content .guide-row-label { font-weight: 600; font-size: 0.85em; color: #1e293b; background: #e2e8f0; padding: 1px 7px; border-radius: 999px; white-space: nowrap; }
  .guide-content .guide-row-body { flex: 1; min-width: 180px; }
  .guide-content .guide-repeat { background: #fef3c7; color: #92400e; padding: 1px 6px; border-radius: 4px; font-weight: 500; }
  .guide-content .guide-times { font-weight: 700; color: #b45309; }
  .guide-content .guide-count { display: inline-block; margin-left: 6px; font-size: 0.8em; font-weight: 600; color: #475569; background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 4px; padding: 0 5px; }
  .guide-content .guide-swatch { display: inline-flex; align-items: center; gap: 4px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 0.85em; color: #475569; }
  .guide-content .guide-dot { display: inline-block; width: 10px; height: 10px; border-radius: 999px; border: 1px solid rgb(0 0 0 / 0.25); vertical-align: middle; }
  .guide-content .guide-code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 0.88em; background: #f1f5f9; padding: 1px 4px; border-radius: 4px; }
`;

export const buildPrintableGuideHtml = (options: {
  title: string;
  guideText: string;
  previewDataUrl: string | null;
  uvSvgMarkup: string | null;
  locale?: Locale;
}) => {
  const locale = options.locale ?? "en";
  const copy = GUIDE_COPY[locale];
  const renderedGuide = renderGuideHtml(options.guideText);
  return `<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(options.title)} — ${copy.docSuffix}</title>
  <style>
    @page { margin: 14mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #0f172a; max-width: 860px; margin: 24px auto; padding: 0 20px; line-height: 1.55; }
    h1 { font-size: 22px; font-weight: 700; margin: 0 0 14px; border-bottom: 2px solid #e2e8f0; padding-bottom: 8px; }
    h2 { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: #475569; margin: 20px 0 8px; }
    .visuals { display: flex; flex-direction: column; gap: 16px; margin-bottom: 18px; }
    .card { border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px; text-align: center; background: #ffffff; break-inside: avoid; }
    .card h2 { margin-top: 0; text-align: left; }
    .card-3d img { width: 100%; max-height: 440px; object-fit: contain; border-radius: 6px; background: #f8fafc; }
    .card-uv svg { max-width: 100%; max-height: 360px; height: auto; display: inline-block; }
    .card svg rect { stroke: rgb(0 0 0 / 0.22); stroke-width: 0.6; }
    .card svg text.symbol { text-anchor: middle; dominant-baseline: central; font-family: system-ui, -apple-system, sans-serif; }
    .card svg text.axis-label { font-size: 10px; fill: #64748b; dominant-baseline: central; font-family: system-ui, -apple-system, sans-serif; }
    .guide-sheet { border: 1px solid #e2e8f0; border-radius: 10px; padding: 16px; background: #ffffff; font-size: 13px; }
    ${GUIDE_CONTENT_CSS}
    @media print { body { margin: 0; padding: 0; } }
  </style>
</head>
<body>
  <h1>${escapeHtml(options.title)}</h1>
  ${
    options.previewDataUrl || options.uvSvgMarkup
      ? `<div class="visuals">
          ${options.previewDataUrl ? `<div class="card card-3d"><h2>${copy.preview3d}</h2><img src="${escapeHtml(options.previewDataUrl)}" alt="${copy.preview3d}" /></div>` : ""}
          ${options.uvSvgMarkup ? `<div class="card card-uv"><h2>${copy.uvChart}</h2>${options.uvSvgMarkup}</div>` : ""}
        </div>`
      : ""
  }
  <h2>${copy.instructions}</h2>
  <div class="guide-sheet guide-content">${renderedGuide}</div>
</body>
</html>`;
};

export const openPrintableGuide = (options: {
  title: string;
  guideText: string;
  previewDataUrl: string | null;
  uvSvgMarkup: string | null;
  locale?: Locale;
}) => {
  if (typeof document === "undefined") return false;
  const html = buildPrintableGuideHtml(options);
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.setAttribute("aria-hidden", "true");
  iframe.setAttribute("sandbox", "allow-modals allow-same-origin");

  const previousTitle = document.title;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    document.title = previousTitle;
    iframe.remove();
  };

  iframe.onload = () => {
    const win = iframe.contentWindow;
    if (!win) {
      cleanup();
      return;
    }
    document.title = options.title;
    win.addEventListener("afterprint", cleanup, { once: true });
    window.setTimeout(() => {
      win.focus();
      win.print();
    }, 60);
    window.setTimeout(cleanup, 60000);
  };

  iframe.srcdoc = html;
  document.body.appendChild(iframe);
  return true;
};
