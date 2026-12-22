import type { RenderPass, RenderPassContext } from "./RenderPass";

/**
 * Lightweight FrameGraph-style pass scheduler.
 * It orders passes by soft `after` / `before` constraints and executes them sequentially.
 * Transient resource allocation / aliasing is intentionally left to individual passes for now.
 */
export class RenderPassGraph<C extends RenderPassContext = RenderPassContext> {
  private readonly passes = new Map<string, RenderPass<C>>();
  private orderedPasses: RenderPass<C>[] | null = null;

  public register(pass: RenderPass<C>): this {
    if (!pass.id) throw new Error("RenderPass.id 不能为空");
    if (this.passes.has(pass.id)) {
      throw new Error(`RenderPass id 重复: ${pass.id}`);
    }
    this.passes.set(pass.id, pass);
    this.orderedPasses = null;
    return this;
  }

  public unregister(id: string): boolean {
    const removed = this.passes.delete(id);
    if (removed) this.orderedPasses = null;
    return removed;
  }

  public get(id: string): RenderPass<C> | undefined {
    return this.passes.get(id);
  }

  public getOrderedPasses(): readonly RenderPass<C>[] {
    if (!this.orderedPasses) this.orderedPasses = this.buildOrder();
    return this.orderedPasses;
  }

  /**
   * Execute active passes in dependency order.
   * Returns the ids of passes that actually ran (inactive passes are skipped).
   */
  public execute(context: C): string[] {
    const executed: string[] = [];
    for (const pass of this.getOrderedPasses()) {
      if (pass.isActive && !pass.isActive(context)) continue;
      const timingLabel = pass.gpuTimingLabel;
      if (timingLabel) context.timing?.start(timingLabel);
      try {
        pass.execute(context);
      } finally {
        if (timingLabel) context.timing?.end(timingLabel);
      }
      executed.push(pass.id);
    }
    return executed;
  }

  public dispose(): void {
    for (const pass of this.passes.values()) pass.dispose?.();
    this.passes.clear();
    this.orderedPasses = null;
  }

  private buildOrder(): RenderPass<C>[] {
    const ids = [...this.passes.keys()];
    const orderIndex = new Map(ids.map((id, index) => [id, index]));
    const outgoing = new Map<string, string[]>();
    const indegree = new Map<string, number>();
    for (const id of ids) {
      outgoing.set(id, []);
      indegree.set(id, 0);
    }
    const addEdge = (from: string, to: string): void => {
      const list = outgoing.get(from);
      if (!list || list.includes(to)) return;
      list.push(to);
      indegree.set(to, (indegree.get(to) ?? 0) + 1);
    };

    for (const [id, pass] of this.passes) {
      for (const dependency of pass.after ?? []) {
        if (this.passes.has(dependency)) addEdge(dependency, id);
      }
      for (const target of pass.before ?? []) {
        if (this.passes.has(target)) addEdge(id, target);
      }
    }

    const ready = ids
      .filter((id) => (indegree.get(id) ?? 0) === 0)
      .sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
    const result: RenderPass<C>[] = [];
    while (ready.length > 0) {
      const id = ready.shift()!;
      const pass = this.passes.get(id);
      if (pass) result.push(pass);
      for (const next of outgoing.get(id) ?? []) {
        const remaining = (indegree.get(next) ?? 0) - 1;
        indegree.set(next, remaining);
        if (remaining === 0) {
          ready.push(next);
          ready.sort(
            (a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0),
          );
        }
      }
    }
    if (result.length !== ids.length) {
      const remaining = ids.filter((id) => (indegree.get(id) ?? 0) > 0);
      throw new Error(`RenderPassGraph 检测到循环依赖: ${remaining.join(", ")}`);
    }
    return result;
  }
}
