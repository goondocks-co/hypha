// A file brought in as its text (`with { type: "text" }`), which is how the host carries the helper's source.
declare module "*.c" {
  const text: string;
  export default text;
}
// And what a session is told of Hypha, which the program carries so that it is never older than the program.
declare module "*.md" {
  const text: string;
  export default text;
}
// The hub's built code, which the program carries so that it can install and update a hub (hubtool.ts), and the
// hub's own configuration, which it deploys from.
declare module "*.bundle" {
  const text: string;
  export default text;
}
declare module "*.jsonc" {
  const value: Record<string, unknown>;
  export default value;
}
