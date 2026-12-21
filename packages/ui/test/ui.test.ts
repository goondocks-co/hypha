import { expect, test } from "bun:test";
import { esc, frame, header, menu } from "@hypha/ui";

test("text and quoted attributes escape the same characters", () => {
  expect(esc(`<&>"'`)).toBe("&#60;&#38;&#62;&#34;&#39;");
});
test("the current page and a zero count are shown, and labels and addresses are escaped", () => {
  const links = menu([
    { label: "<One>", href: '/?a="&b', current: true, count: 0 },
    { label: "Two", href: "#two" },
  ]);
  expect(links).toContain('<a href="/?a=&#34;&#38;b" aria-current="page">&#60;One&#62; <b>0</b></a>');
  expect(links).toContain('<a href="#two">Two</a>');
});
test("the frame keeps the right slot and content as markup and the machine name as text", () => {
  const page = frame(
    header("This host", "<Mac>", "<span>Ready</span>"),
    menu([{ label: "Overview", href: "#overview" }]),
    "<h1>Overview</h1>",
  );
  expect(page).toContain("This host</span>&#60;Mac&#62;</div><span>Ready</span></header>");
  expect(page).toContain("Overview</a></nav></aside><main><h1>Overview</h1></main>");
});
