interface NodeProcess {
  env: Record<string, string | undefined>;
  argv: string[];
  exit(code?: number): never;
}

declare const process: NodeProcess;

declare const console: {
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
};

declare function setTimeout(handler: () => void, timeout?: number, ...args: unknown[]): number;

interface ImportMeta {
  url: string;
}
