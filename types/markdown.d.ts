// Session drivers carry their guides as text. Plugin tests load the same guides with the drivers.
declare module "*.md" {
  const text: string;
  export default text;
}
