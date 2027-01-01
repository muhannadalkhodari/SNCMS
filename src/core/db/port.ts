export type DbValue = string | number | null;
export type DbRow = Record<string, DbValue>;
export interface Statement { readonly sql: string; readonly args?: readonly DbValue[] }
export interface Database {
  query<T extends DbRow = DbRow>(statement: Statement): Promise<T[]>;
  /** All statements commit or none do. Only trusted, parameterized SQL. */
  batch(statements: readonly Statement[]): Promise<void>;
}
export const stmt = (sql: string, ...args: DbValue[]): Statement => ({sql,args});
