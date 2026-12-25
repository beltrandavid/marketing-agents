import { capUnits, chargeUnits, type CostCategory } from "@marketing-agents/db";

/**
 * A billable tool: one call to a model, a data vendor, or a sending provider. Workflows refer to
 * tools by name, because workflow arguments are stored and replayed. Each call gets an
 * idempotency key that stays the same if the step is retried, so a tool that supports keys can
 * pass it to its provider and avoid paying twice.
 */
export interface BillableTool<Input = unknown, Output = unknown> {
  name: string;
  category: CostCategory;
  /**
   * The most one call can cost; reserved before the call. The tool must hold its provider to it (a
   * token limit, a result limit, a spend limit on the request), using `context.maxUsd`. A call that
   * still costs more halts its run and stops the tool for every tenant until an admin clears it.
   */
  maxUsd: number;
  /**
   * True only when the provider itself drops a repeated request with the same idempotency key.
   * Otherwise a call interrupted mid-flight (a worker crash) is not retried, because the provider
   * may already have charged for it.
   */
  providerDeduplicates?: boolean;
  call: (input: Input, context: { idempotencyKey: string; maxUsd: number }) => Promise<{ output: Output; costUsd: number }>;
}

const registry = new Map<string, BillableTool>();

export function registerBillableTool<Input, Output>(tool: BillableTool<Input, Output>): void {
  if (!/^[a-z][a-z0-9_.-]*$/.test(tool.name)) throw new Error(`Invalid tool name: ${tool.name}`);
  if (!(tool.maxUsd >= 0)) throw new Error(`Tool ${tool.name} needs a non-negative maximum cost`);
  // The ledger counts in ten-thousandths of a dollar and rounds a reservation up. A maximum finer than that
  // would be reserved as more than was declared, and a call costing up to the rounded amount would not read
  // as an overrun.
  if (chargeUnits(tool.maxUsd) !== capUnits(tool.maxUsd)) {
    throw new Error(`Tool ${tool.name} needs a maximum cost in whole steps of $0.0001, the finest amount the ledger records`);
  }
  // A second registration would silently replace the maximum cost that calls reserve.
  if (registry.has(tool.name)) throw new Error(`A billable tool named ${tool.name} is already registered`);
  registry.set(tool.name, tool as BillableTool);
}

export function billableTool(name: string): BillableTool {
  const tool = registry.get(name);
  if (!tool) throw new Error(`No billable tool named ${name}`);
  return tool;
}
