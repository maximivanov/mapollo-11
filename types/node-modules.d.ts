declare module 'fs' {
  interface FsModule {
    existsSync(path: string): boolean;
    mkdirSync(path: string, options?: { recursive?: boolean }): string | undefined;
  }
  const fs: FsModule;
  export default fs;
}

declare module 'node:fs' {
  interface NodeFsModule {
    mkdtempSync(prefix: string): string;
    rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  }
  const fs: NodeFsModule;
  export default fs;
}

declare module 'path' {
  interface PathModule {
    dirname(path: string): string;
    resolve(...paths: string[]): string;
    join(...paths: string[]): string;
  }
  const path: PathModule;
  export default path;
}

declare module 'node:path' {
  import path from 'path';
  export default path;
}

declare module 'node:os' {
  interface OsModule {
    tmpdir(): string;
  }
  const os: OsModule;
  export default os;
}

declare module 'url' {
  export function fileURLToPath(url: string | URL): string;
}

declare module 'node:url' {
  export { fileURLToPath } from 'url';
}

declare module 'node:test' {
  export type TestFn = (name: string, fn: () => unknown | Promise<unknown>) => void;
  export const test: TestFn;
  export const beforeEach: (fn: () => unknown | Promise<unknown>) => void;
  export const after: (fn: () => unknown | Promise<unknown>) => void;
}

declare module 'node:assert/strict' {
  interface Assert {
    strictEqual<T>(actual: T, expected: T, message?: string): void;
    ok(value: unknown, message?: string): void;
  }
  const assert: Assert;
  export default assert;
}
