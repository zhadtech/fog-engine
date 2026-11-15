// The few Node.js APIs that the tests and scripts/check.ts use, typed by hand, so that TypeScript
// stays the one development dependency. The engine in src/fog/ uses none of them.

declare module 'node:assert/strict' {
  type ErrorClass = new (...args: never[]) => Error;
  interface Assert {
    equal<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
    notEqual(actual: unknown, expected: unknown, message?: string): void;
    deepEqual<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
    notDeepEqual(actual: unknown, expected: unknown, message?: string): void;
    ok(value: unknown, message?: string): asserts value;
    throws(block: () => unknown, error: ErrorClass | ((error: unknown) => boolean), message?: string): void;
  }
  const assert: Assert;
  export default assert;
}

declare module 'node:test' {
  interface TestContext {
    diagnostic(message: string): void;
  }
  export function test(name: string, fn: (t: TestContext) => void | Promise<void>): Promise<void>;
}

declare module 'node:net' {
  interface Socket {
    on(event: 'connect', listener: () => void): this;
    on(event: 'error', listener: (error: Error) => void): this;
    setTimeout(ms: number, listener: () => void): this;
    destroy(): this;
  }
  export function connect(options: { host: string; port: number }): Socket;
}

declare module 'node:fs' {
  interface Dirent {
    readonly name: string;
    isFile(): boolean;
    isDirectory(): boolean;
  }
  export function readdirSync(path: string, options: { withFileTypes: true }): Dirent[];
  export function readFileSync(path: string, encoding: 'utf8'): string;
}

interface ImportMeta {
  readonly dirname: string;
}

declare const process: {
  readonly argv: readonly string[];
  exitCode: number | undefined;
  readonly stdout: { write(text: string): boolean };
};
