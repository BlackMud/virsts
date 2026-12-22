import type { Material } from "./Material";

/** Context-driven material factory contract (e.g. GLTFMaterialFactory is MaterialFactory<GLTFMaterialContext>). */
export type MaterialFactory<TContext = unknown> = (context: TContext) => Material;

/**
 * Name-addressed registry for material factories.
 * Assets / importers can opt into a named factory without the renderer knowing concrete material classes.
 */
export class MaterialFactoryRegistry<TContext = unknown> {
  private readonly factories = new Map<string, MaterialFactory<TContext>>();

  public register(id: string, factory: MaterialFactory<TContext>): this {
    if (!id) throw new Error("MaterialFactory id 不能为空");
    if (this.factories.has(id)) {
      throw new Error(`MaterialFactory id 重复: ${id}`);
    }
    this.factories.set(id, factory);
    return this;
  }

  public unregister(id: string): boolean {
    return this.factories.delete(id);
  }

  public has(id: string): boolean {
    return this.factories.has(id);
  }

  public get(id: string): MaterialFactory<TContext> | undefined {
    return this.factories.get(id);
  }

  public get ids(): readonly string[] {
    return [...this.factories.keys()];
  }

  public create(id: string, context: TContext): Material {
    const factory = this.factories.get(id);
    if (!factory) throw new Error(`未注册 MaterialFactory: ${id}`);
    return factory(context);
  }
}
