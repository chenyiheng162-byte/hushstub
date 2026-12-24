// circomlibjs imports Node's "assert"; Vite would otherwise leave an empty stub in the browser.
export default function assert(condition: unknown, message?: string): void {
  if (!condition) throw new Error(message ?? "assertion failed");
}
