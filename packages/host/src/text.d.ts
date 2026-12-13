// A file brought in as its text (`with { type: "text" }`), which is how the host carries the helper's source.
declare module "*.c" {
  const text: string;
  export default text;
}
