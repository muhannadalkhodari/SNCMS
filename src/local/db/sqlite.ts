import { DatabaseSync, backup } from 'node:sqlite';
import type { Database, DbRow, Statement } from '../../core/db/port.ts';
export class SqliteDatabase implements Database {
  private readonly db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  }
  async query<T extends DbRow>(s: Statement): Promise<T[]> {
    return this.db.prepare(s.sql).all(...(s.args ?? [])).map(r=>({...r})) as T[];
  }
  async batch(statements: readonly Statement[]) {
    if(!statements.length) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for(const s of statements) this.db.prepare(s.sql).run(...(s.args ?? []));
      this.db.exec('COMMIT');
    } catch(e) { this.db.exec('ROLLBACK'); throw e; }
  }
  async backupTo(destination:string){await backup(this.db,destination);}
  close(){ this.db.close(); }
}
