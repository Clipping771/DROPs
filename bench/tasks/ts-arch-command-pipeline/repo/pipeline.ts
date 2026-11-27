import type { CmdContext } from './context.ts';
export type Middleware = (ctx: CmdContext, next: () => Promise<void>) => Promise<void>;
export class Pipeline {
  private mws: Middleware[] = [];
  use(mw: Middleware): this { this.mws.push(mw); return this; }
  async run(ctx: CmdContext): Promise<CmdContext> {
    for (const mw of this.mws) await mw(ctx, async () => {});
    return ctx;
  }
}
