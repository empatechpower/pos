import { describe, expect, it } from "vitest";
import { shopPageHtml } from "../src/shopPage.js";

const SHELL = `<!doctype html><html><head><meta name="theme-color" content="#EA7016" /><title>Rezein</title></head><body></body></html>`;

describe("the page shell carries the shop's own name and logo, for link previews", () => {
  it("writes the shop's title, preview tags, icons and colour", () => {
    const html = shopPageHtml(SHELL, { name: "Tianwang Desserts", imageUrl: "https://demo.rezein.com/sgd/tianwang/api/brand/icon/512?v=2", iconUrl: "/sgd/tianwang/api/brand/icon/192?v=2", appleIconUrl: "/sgd/tianwang/api/brand/icon/180?v=2", description: "Order and pay online", themeColor: "#5a1e04" });
    expect(html).toContain("<title>Tianwang Desserts</title>");
    expect(html).toContain('<meta property="og:title" content="Tianwang Desserts" />');
    expect(html).toContain('<meta property="og:image" content="https://demo.rezein.com/sgd/tianwang/api/brand/icon/512?v=2" />');
    expect(html).toContain('<link rel="icon" type="image/png" href="/sgd/tianwang/api/brand/icon/192?v=2" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/sgd/tianwang/api/brand/icon/180?v=2" />');
    expect(html).toContain('<meta name="theme-color" content="#5a1e04" />');
    expect(html).not.toContain("Rezein</title>");
  });

  it("a shop with no logo gets no picture, and a name is never read as page markup", () => {
    const html = shopPageHtml(SHELL, { name: `Kopi <b>"&"</b>`, imageUrl: null, iconUrl: null, appleIconUrl: null, description: "Order and pay online", themeColor: "not-a-colour" });
    expect(html).toContain("<title>Kopi &lt;b&gt;&quot;&amp;&quot;&lt;/b&gt;</title>");
    expect(html).not.toContain("og:image");
    expect(html).not.toContain('rel="icon"');
    expect(html).toContain('content="#EA7016"');
  });

  it("serving it twice does not stack the tags", () => {
    const look = { name: "A", imageUrl: "https://x/i.png", iconUrl: "/i.png", appleIconUrl: "/a.png", description: "d", themeColor: null };
    const twice = shopPageHtml(shopPageHtml(SHELL, look), look);
    expect(twice.match(/og:title/g)).toHaveLength(1);
    expect(twice.match(/rel="icon"/g)).toHaveLength(1);
  });
});
