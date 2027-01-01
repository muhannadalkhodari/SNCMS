import type { Database, DbRow, DbValue, Statement } from '../../core/db/port.ts';
export interface D1Statement {
  bind(...values: DbValue[]): D1Statement;
  all<T extends DbRow>(): Promise<{success:boolean;results:T[]}>;
}
export interface D1Binding {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<{success:boolean}[]>;
}
export class D1DatabaseAdapter implements Database {
  private readonly binding: D1Binding;
  constructor(binding: D1Binding) {this.binding=binding;}
  private prepare(s: Statement){return this.binding.prepare(s.sql).bind(...(s.args ?? []));}
  async query<T extends DbRow>(s: Statement): Promise<T[]> {
    const result=await this.prepare(s).all<T>();
    if(!result.success) throw new Error('D1_QUERY_FAILED');
    return result.results;
  }
  async batch(statements: readonly Statement[]) {
    if(!statements.length) return;
    const results=await this.binding.batch(statements.map(s=>this.prepare(s)));
    if(results.length!==statements.length || results.some(r=>!r.success)) throw new Error('D1_BATCH_FAILED');
  }
}
