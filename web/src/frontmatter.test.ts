import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  buildAddPropertyChange,
  buildRemoveFieldChange,
  buildRenameKeyChange,
  buildUpdateFieldChange,
  defaultBooleanForKey,
  findFrontmatterRange,
  formatYamlKey,
  formatYamlScalar,
  inferNewPropertyType,
} from "./frontmatter";

function applyDocChange(doc: string, change: { from: number; to: number; insert: string } | null): string {
  if (!change) return doc;
  return doc.slice(0, change.from) + change.insert + doc.slice(change.to);
}

describe("frontmatter YAML formatting and surgical mutations", () => {
  it("quotes YAML keys and scalars only when required for lossless round-tripping", () => {
    expect(formatYamlKey("status")).toBe("status");
    expect(formatYamlKey("excalidraw-plugin")).toBe("excalidraw-plugin");
    expect(formatYamlKey("my key")).toBe('"my key"');
    expect(formatYamlKey("true")).toBe('"true"');

    expect(formatYamlScalar("active")).toBe("active");
    expect(formatYamlScalar("42")).toBe("42");
    expect(formatYamlScalar("-3.5")).toBe("-3.5");
    expect(formatYamlScalar("2026-12-31")).toBe("2026-12-31");
    expect(formatYamlScalar("https://github.com/rudyorre/glowink")).toBe(
      "https://github.com/rudyorre/glowink",
    );
    expect(formatYamlScalar("[[Projects/Index|Index]]")).toBe('"[[Projects/Index|Index]]"');
    expect(formatYamlScalar("Quoted: true")).toBe('"Quoted: true"');
    expect(formatYamlScalar("true")).toBe('"true"');
    expect(formatYamlScalar("a, b", { flow: true })).toBe('"a, b"');
    expect(formatYamlScalar("a, b")).toBe("a, b");
  });

  it("surgically updates values while preserving comments, key order, list styles, and plugin keys", () => {
    const doc = [
      "---",
      "# top comment",
      "kanban-plugin: board",
      "tags: [work, glowink]",
      "aliases:",
      '  - "Glowink App"',
      "  - Notes",
      "published: true",
      "summary: |",
      "  Line one",
      "  Line two",
      "---",
      "",
      "Body",
    ].join("\n");

    const state = EditorState.create({ doc });
    const fm = findFrontmatterRange(state)!;
    expect(fm).not.toBeNull();

    // Flow list stays flow list
    const tagsField = fm.fields.find((f) => f.key === "tags")!;
    const afterTagAdd = applyDocChange(
      doc,
      buildUpdateFieldChange(tagsField, { kind: "list", items: ["work", "glowink", "urgent"] }),
    );
    expect(afterTagAdd).toContain("tags: [work, glowink, urgent]");
    expect(afterTagAdd).toContain("# top comment\nkanban-plugin: board");
    expect(afterTagAdd).toContain("summary: |\n  Line one\n  Line two");

    // Block list stays block list
    const aliasField = fm.fields.find((f) => f.key === "aliases")!;
    const afterAliasEdit = applyDocChange(
      doc,
      buildUpdateFieldChange(aliasField, { kind: "list", items: ["Glowink App", "Wiki"] }),
    );
    expect(afterAliasEdit).toContain("aliases:\n  - Glowink App\n  - Wiki\npublished: true");

    // Boolean toggle
    const pubField = fm.fields.find((f) => f.key === "published")!;
    const afterBool = applyDocChange(
      doc,
      buildUpdateFieldChange(pubField, { kind: "boolean", value: false }),
    );
    expect(afterBool).toContain("published: false");

    // Key rename leaves multi-line block scalar body untouched
    const summaryField = fm.fields.find((f) => f.key === "summary")!;
    const afterRename = applyDocChange(doc, buildRenameKeyChange(summaryField, "notes", fm.fields));
    expect(afterRename).toContain("notes: |\n  Line one\n  Line two");

    // Duplicate key rename is rejected
    expect(buildRenameKeyChange(pubField, "TAGS", fm.fields)).toBeNull();

    // Removing a multi-line block-list removes all its lines and preserves surrounding comments/keys
    const afterRemove = applyDocChange(doc, buildRemoveFieldChange(fm, aliasField));
    expect(afterRemove).not.toContain("aliases:");
    expect(afterRemove).not.toContain("Glowink App");
    expect(afterRemove).toContain("tags: [work, glowink]\npublished: true");
  });

  it("adds typed properties before the closing delimiter and infers Obsidian conventions", () => {
    expect(inferNewPropertyType("tags")).toBe("list");
    expect(inferNewPropertyType("aliases")).toBe("list");
    expect(inferNewPropertyType("private")).toBe("boolean");
    expect(inferNewPropertyType("agent")).toBe("boolean");
    expect(inferNewPropertyType("date")).toBe("date");
    expect(inferNewPropertyType("owner")).toBe("text");
    expect(defaultBooleanForKey("private")).toBe(true);
    expect(defaultBooleanForKey("agent")).toBe(false);

    const doc = "---\nexcalidraw-plugin: parsed\n---\n\nBody";
    const fm = findFrontmatterRange(EditorState.create({ doc }))!;

    const withPrivate = applyDocChange(doc, buildAddPropertyChange(fm, "private", "boolean", "", true));
    expect(withPrivate).toBe("---\nexcalidraw-plugin: parsed\nprivate: true\n---\n\nBody");

    const withTags = applyDocChange(
      doc,
      buildAddPropertyChange(fm, "tags", "list", "#alpha, beta, ALPHA"),
    );
    expect(withTags).toBe("---\nexcalidraw-plugin: parsed\ntags:\n  - alpha\n  - beta\n---\n\nBody");

    // Rejects duplicate keys case-insensitively
    expect(buildAddPropertyChange(fm, "EXCALIDRAW-PLUGIN", "text", "raw")).toBeNull();
  });
});
