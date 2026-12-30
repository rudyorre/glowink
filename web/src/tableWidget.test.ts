import { describe, expect, it } from "vitest";
import {
  findMarkdownTables,
  parseMarkdownTable,
  serializeMarkdownTable,
  splitTableRow,
} from "./tableWidget";

describe("GFM Table parser & serializer", () => {
  it("splits table rows while preserving escaped pipes and inline code pipes", () => {
    expect(splitTableRow("| Name | Notes | Link |")).toEqual(["Name", "Notes", "Link"]);
    expect(splitTableRow("| `a | b` | [[Note\\|Alias]] | Plain |")).toEqual([
      "`a | b`",
      "[[Note|Alias]]",
      "Plain",
    ]);
  });

  it("parses headers, alignments, and body rows and serializes back cleanly", () => {
    const md = [
      "| Item | Count | Notes |",
      "| :--- | :---: | ---: |",
      "| Apples | 3 | Fresh |",
      "| Pears | 12 | `x|y` |",
    ].join("\n");

    const parsed = parseMarkdownTable(md);
    expect(parsed).toEqual({
      headers: ["Item", "Count", "Notes"],
      alignments: ["left", "center", "right"],
      rows: [
        ["Apples", "3", "Fresh"],
        ["Pears", "12", "`x|y`"],
      ],
    });

    const serialized = serializeMarkdownTable(parsed!);
    expect(parseMarkdownTable(serialized)).toEqual(parsed);
    expect(serialized).toContain(":-----");
    expect(serialized).toContain(":---:");
    expect(serialized).toContain("----:");
  });

  it("escapes literal pipes outside inline code when serializing", () => {
    const serialized = serializeMarkdownTable({
      headers: ["A", "B"],
      alignments: [null, null],
      rows: [["[[Target|Alias]]", "`a|b`"]],
    });
    expect(serialized).toContain("[[Target\\|Alias]]");
    expect(serialized).toContain("`a|b`");
    expect(parseMarkdownTable(serialized)?.rows[0]).toEqual(["[[Target|Alias]]", "`a|b`"]);
  });

  it("finds tables in markdown documents while skipping frontmatter and fenced code blocks", () => {
    const doc = [
      "---",
      "title: Test",
      "---",
      "# Intro",
      "",
      "```markdown",
      "| Not | A Table |",
      "| --- | --- |",
      "| inside | fence |",
      "```",
      "",
      "| Col A | Col B |",
      "| --- | ---: |",
      "| 1 | 2 |",
      "",
      "Trailing text.",
    ].join("\n");

    const tables = findMarkdownTables(doc);
    expect(tables).toHaveLength(1);
    expect(tables[0].startLine).toBe(12);
    expect(tables[0].endLine).toBe(14);
    expect(tables[0].table.headers).toEqual(["Col A", "Col B"]);
    expect(tables[0].table.alignments).toEqual([null, "right"]);
    expect(tables[0].table.rows).toEqual([["1", "2"]]);
  });
});
