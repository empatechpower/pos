/**
 * The browser tab shows the shop's own name and logo. The page shell (index.html) is the same file for every merchant, so its
 * title cannot be a merchant's name: it says "Rezein" until the shop's details arrive. Found 18 Dec 2026: Tianwang's tab said
 * "Bailey & Patch". A shop with no logo keeps the browser's own tab icon.
 */
function setLink(rel: string, href: string): void {
  const link = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`) ?? document.head.appendChild(Object.assign(document.createElement("link"), { rel }));
  link.href = href;
}

/** Puts the shop's own name and logo on the browser tab and on the home-screen icon. */
export function showShopInTab(): void {
  void fetch("/api/shop/info")
    .then((r) => (r.ok ? r.json() : null))
    .then((i: { name?: string; brand?: { logoUrl?: string | null } } | null) => {
      if (!i) return;
      if (i.name) document.title = i.name;
      const logo = i.brand?.logoUrl;
      // The saved copy of the page may carry another shop's icon (the server writes each shop's own into the page): a shop with
      // no logo shows none rather than someone else's.
      if (!logo) { document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]').forEach((l) => l.remove()); return; }
      // The logo made square by the server (/api/brand/icon/:size), at the shop's own address like the logo itself.
      const icon = (size: number) => logo.replace("/api/brand/logo?", `/api/brand/icon/${size}?`);
      setLink("icon", icon(192));
      // iPhone and iPad take the home-screen icon from this link, not from the install manifest.
      setLink("apple-touch-icon", icon(180));
    })
    .catch(() => undefined);
}
