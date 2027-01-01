// A file brought in as its text (`with { type: "text" }`).
declare module "*.md" {
  const text: string;
  export default text;
}
