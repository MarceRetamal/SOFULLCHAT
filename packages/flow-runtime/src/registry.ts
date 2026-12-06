import { FlowSchema, type FlowDefinition } from "./schema.ts";

/** Conjunto de flujos publicados. Valida también los saltos entre flujos (goto). */
export class FlowRegistry {
  private readonly flows = new Map<string, FlowDefinition>();

  constructor(defs: readonly unknown[]) {
    for (const raw of defs) {
      const flow = FlowSchema.parse(raw);
      if (this.flows.has(flow.id)) throw new Error(`Flujo duplicado: ${flow.id}`);
      this.flows.set(flow.id, flow);
    }
    for (const flow of this.flows.values()) {
      for (const [id, node] of Object.entries(flow.nodes)) {
        if (node.type !== "goto") continue;
        const target = this.flows.get(node.flow);
        if (!target) throw new Error(`${flow.id}.${id}: goto a flujo inexistente ${node.flow}`);
        if (node.node && !(node.node in target.nodes)) {
          throw new Error(`${flow.id}.${id}: goto a nodo inexistente ${node.flow}.${node.node}`);
        }
      }
    }
  }

  get(id: string): FlowDefinition | undefined {
    return this.flows.get(id);
  }

  all(): FlowDefinition[] {
    return [...this.flows.values()];
  }
}
