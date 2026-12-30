import { describe, expect, it } from "vitest";
import type { GraphResponse } from "../types";
import {
  buildAdjacency,
  filterGraph,
  hitTestNode,
  initSimNodes,
  stepForceSimulation,
} from "./graph";

const SAMPLE_GRAPH: GraphResponse = {
  nodes: [
    { id: "README.md", path: "README.md", name: "README", folder: "", tags: ["docs"], linkCount: 2 },
    { id: "Guide.md", path: "Guide.md", name: "Guide", folder: "", tags: ["docs", "guide"], linkCount: 1 },
    { id: "Orphan.md", path: "Orphan.md", name: "Orphan", folder: "", tags: ["misc"], linkCount: 0 },
    { id: "Work/Spec.md", path: "Work/Spec.md", name: "Spec", folder: "Work", tags: ["work/plan"], linkCount: 1 },
    { id: "Work/Notes.md", path: "Work/Notes.md", name: "Notes", folder: "Work", tags: ["work"], linkCount: 1 },
  ],
  edges: [
    { source: "README.md", target: "Guide.md" },
    { source: "README.md", target: "Work/Spec.md" },
    { source: "Work/Spec.md", target: "Work/Notes.md" },
  ],
};

describe("graph engine", () => {
  it("scopes graph nodes and edges to active sub-vault and hides orphans when toggled off", () => {
    const workOnly = filterGraph(SAMPLE_GRAPH, { vaultPrefix: "Work" });
    expect(workOnly.nodes.map((n) => n.id)).toEqual(["Work/Spec.md", "Work/Notes.md"]);
    expect(workOnly.edges).toEqual([{ source: "Work/Spec.md", target: "Work/Notes.md" }]);
    // Link counts recomputed for subgraph (Work/Spec lost its edge from root README.md)
    expect(workOnly.nodes.find((n) => n.id === "Work/Spec.md")?.linkCount).toBe(1);

    const noOrphans = filterGraph(SAMPLE_GRAPH, { showOrphans: false });
    expect(noOrphans.nodes.some((n) => n.id === "Orphan.md")).toBe(false);
    expect(noOrphans.nodes).toHaveLength(4);
  });

  it("filters by text query and #tag prefix", () => {
    const byTag = filterGraph(SAMPLE_GRAPH, { query: "#docs" });
    expect(byTag.nodes.map((n) => n.id)).toEqual(["README.md", "Guide.md"]);
    expect(byTag.edges).toEqual([{ source: "README.md", target: "Guide.md" }]);

    const byNestedTag = filterGraph(SAMPLE_GRAPH, { query: "#work" });
    expect(byNestedTag.nodes.map((n) => n.id)).toEqual(["Work/Spec.md", "Work/Notes.md"]);
  });

  it("computes bidirectional adjacency and converges simulation without NaN", () => {
    const adj = buildAdjacency(SAMPLE_GRAPH.edges);
    expect(adj.get("README.md")?.has("Guide.md")).toBe(true);
    expect(adj.get("Guide.md")?.has("README.md")).toBe(true);

    const simNodes = initSimNodes(SAMPLE_GRAPH.nodes);
    for (let i = 0; i < 30; i++) {
      stepForceSimulation(simNodes, SAMPLE_GRAPH.edges, 0.8 * Math.pow(0.95, i));
    }
    for (const node of simNodes) {
      expect(Number.isFinite(node.x)).toBe(true);
      expect(Number.isFinite(node.y)).toBe(true);
    }

    const first = simNodes[0];
    expect(hitTestNode(simNodes, first.x, first.y, 1)?.id).toBe(first.id);
    expect(hitTestNode(simNodes, 99999, 99999, 1)).toBeNull();
  });
});
