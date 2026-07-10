// sql.js 未附带类型声明，补一份覆盖本项目用到的子集（消除隐式 any）。
declare module 'sql.js' {
  export type BindParams = Array<string | number | null | Uint8Array | Buffer>

  export interface QueryExecResult {
    columns: string[]
    values: unknown[][]
  }

  export interface Statement {
    bind(params?: BindParams | Record<string, unknown>): boolean
    step(): boolean
    getAsObject(params?: BindParams): Record<string, unknown>
    free(): void
  }

  export class Database {
    constructor(data?: Uint8Array | number[] | Buffer)
    run(sql: string, params?: BindParams | Record<string, unknown>): this
    exec(sql: string): QueryExecResult[]
    prepare(sql: string): Statement
    export(): Uint8Array
    close(): void
  }

  export interface SqlJsStatic {
    Database: typeof Database
  }

  export interface InitSqlJsOptions {
    locateFile?: (file: string) => string
  }

  const initSqlJs: (options?: InitSqlJsOptions) => Promise<SqlJsStatic>
  export default initSqlJs
}
