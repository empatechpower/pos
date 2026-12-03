import { describe, expect, it } from "vitest";
import { outletCodeProblem, readShopAddress } from "../src/index.js";

describe("shop addresses: /<currency>/<brand>/<outlet>", () => {
  it("reads the currency, the brand, the outlet and the page after them", () => {
    expect(readShopAddress("/sgd/soi19/mber")).toEqual({ currency: "sgd", brand: "soi19", outlet: "mber", base: "/sgd/soi19/mber", merchantBase: "/sgd/soi19", rest: "/" });
    expect(readShopAddress("/SGD/Soi19/MBER/pos?x=1")).toMatchObject({ outlet: "mber", base: "/sgd/soi19/mber", rest: "/pos" });
    expect(readShopAddress("/sgd/soi19/mber/shop/order/ab12")).toMatchObject({ rest: "/shop/order/ab12" });
    // No outlet: the brand's own address, and a page straight after the brand is a page, not an outlet.
    expect(readShopAddress("/sgd/soi19")).toEqual({ currency: "sgd", brand: "soi19", base: "/sgd/soi19", merchantBase: "/sgd/soi19", rest: "/" });
    expect(readShopAddress("/sgd/soi19/api/catalog")).toMatchObject({ base: "/sgd/soi19", rest: "/api/catalog" });
    expect(readShopAddress("/sgd/soi19/mber/api/catalog")).toMatchObject({ base: "/sgd/soi19/mber", merchantBase: "/sgd/soi19", rest: "/api/catalog" });
    expect(readShopAddress("/myr/bailey-patch/kiosk")).toMatchObject({ currency: "myr", brand: "bailey-patch", rest: "/kiosk" });
  });
  it("anything else is not a shop address, so old addresses keep working as they are", () => {
    for (const p of ["/", "/pos", "/shop?table=3", "/api/catalog", "/assets/index.js", "/abc/soi19/mber", "/sgd", "/sgd/x"]) expect(readShopAddress(p)).toBeNull();
  });
  it("an outlet code cannot be the name of one of the app's pages", () => {
    expect(outletCodeProblem("MBER")).toBeNull();
    expect(outletCodeProblem("pos")).toMatch(/app's pages/);
    expect(outletCodeProblem("Shop")).toMatch(/app's pages/);
    expect(outletCodeProblem("a b")).toMatch(/letters, digits/);
  });
});
