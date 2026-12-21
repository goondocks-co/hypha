// The hub is embedded as text when the operator CLI is compiled.
declare module "*.bundle" {
  const text: string;
  export default text;
}
