declare module 'better-sqlite3' {
  export interface RunResult {
    changes: number;
    lastInsertRowid: number | bigint;
  }

  export interface Statement<BindParameters = unknown, Result = unknown> {
    run(...args: unknown[]): RunResult;
    all(...args: unknown[]): Result[];
  }

  export default class Database {
    constructor(path: string);
    prepare<BindParameters = unknown, Result = unknown>(sql: string): Statement<BindParameters, Result>;
    pragma(query: string): void;
    exec(sql: string): void;
    close(): void;
  }
}
