# Brand, franchise and outlet

The first foundation for running more than one outlet under one brand.

## Shape

- **Brand** = the merchant (`merchant_id`). One server runs one brand today.
- **Franchise** (optional) groups outlets. **Outlet** is one trading place. The original outlet (`config.outletName`) is created automatically at start, so existing data and devices keep working.
- Events, devices, printers and print jobs already carried an `outlet_id`; it now means something.

## Who sees what

A login has an optional **franchise** or **outlet** (never both):

| Login scope | Sees |
|---|---|
| neither (brand-wide) | every outlet: orders, reports, devices, printers, print jobs |
| a franchise | only that franchise's outlets |
| an outlet | only that outlet |

This is enforced on the server for: reports (`/api/reports/orders`, `/sales`, `/outlets`, with `?outlet=`), devices, printers, print jobs, reprint and retry, and staff creation (you can only hand out access inside your own scope). A scope that points at something that no longer exists sees nothing.

- The **menu, prices and categories belong to the brand**: scoped logins can read them but not change them (`brand_only`).
- Only a brand-wide owner adds franchises or outlets, moves an outlet between franchises, or switches one off. A manager of an outlet (or franchise) can update that outlet's name, address, phone and opening hours.
- A device syncs only its own outlet's events, and an order prints only at the outlet that took it.

## Endpoints

- `GET /api/outlets` the franchises and outlets this login may see, and its scope.
- `PUT /api/franchises/:id`, `PUT /api/outlets/:id`.
- `POST /api/staff` takes `franchiseId` or `outletId`.
- `POST /api/devices/enrollment` takes `outletId` (default: the login's own outlet, else the original one).
- `GET /api/reports/outlets` one row per visible outlet plus a total: the brand owner's roll-up.

Manager → **Outlets** shows the same in the app.

## Opening hours, phone and address

Customers see them under Help & support, from the outlet's own setup. `OUTLET_HOURS`, `OUTLET_PHONE` and `OUTLET_ADDRESS` are only a fallback until the outlet is filled in, and can be deleted.

## Not built yet

- **Per-outlet** tax and service rate, table list, queue numbers and Telegram reports, and which parts of the menu or prices an outlet overrides.
- **Members and credit** are brand-level; whether they work across franchises is a rule for the handover.
- Fine-grained permissions (to be discussed).

## Service mode and charges

- **Service mode, per outlet** (Manager → Outlets → the outlet): **Quick service (QSR)** takes orders with **no table** and offers Dine in and Take away. **Table service (TSR)** is **Dine in only and a table is required** (from the `SHOP_TABLES` list when the server has one, any table name otherwise). An outlet that has not chosen follows the old rule: a `SHOP_TABLES` list means table service. For kiosk testing, set the outlet to Quick service.
- **Charges** (Manager → Outlets → Charges, brand owner only): the **service charge** (dine-in only) is **off by default** and can be switched on, like tax (GST). Setting `SERVICE_CHARGE=on` on the server only sets the starting value; once the owner has set it in Manager, that is what applies. The per-channel service charge tick under Prices still decides which channels carry it when it is on.

## Adding a store (outlet) and putting its hub in

1. **Manager → Outlets → Add outlet.** Give it a short code (for example `AMK-01`), a name, address, phone and hours. Pick a franchise if it belongs to one.
2. **A login for the store** (optional): create staff with that outlet (`POST /api/staff` with `outletId`) so its manager sees only that store.
3. **Link the tablet:** Manager → Devices, choose the outlet, press **Add a device**, and type the code into the Rezein app on that tablet. From a computer: `npx tsx apps/server/src/cli.ts enrollment-code AMK-01`.
4. **Printers:** Printers → Add a printer, and choose the outlet. Orders print only at printers of the outlet that took them.
5. **Customer QR codes** carry the outlet: `https://YOUR-SHOP-ADDRESS/shop?table=5&outlet=AMK-01`. A link without `outlet` is the original outlet. The page then shows that store's name, address and hours, prices it with that outlet's pricebook, records the order at that store, and counts only that store's orders in the queue.

Still shared by every store: the table list (`SHOP_TABLES`), the menu, members and credit.

## Several merchants on one server (1 Dec 2026)

Each merchant is a complete shop of its own (menu, staff, devices, outlets, members, money, settings). The web address decides the merchant, and nothing the client sends can choose another (`apps/server/src/tenants.ts`; tested in `apps/server/test/multiTenant.test.ts`, as Production Contract Addendum 8.7 requires).

- The server's **first merchant** (the one in its configuration) answers every address that belongs to no other merchant, so an existing shop is unchanged.
- Other merchants are rows in `merchants`, each with its own address. Each runs as its own instance of the application inside the one server.
- Server-wide fallback settings in the environment (GST number, address, tables, the PayNow simulator, sign-in and payment providers, the Telegram bot) are the **first merchant's only**. Another merchant sets its details in its own back office; its sign-in and payment providers and its Telegram are not set up yet.

Adding a merchant (in the server's shell, from `apps/server`):

```
npx tsx src/cli.ts add-merchant soi19 "Soi19" MBER soi19.rezein.com        # id, name, first outlet's code, address, [mode]
MERCHANT=soi19 npx tsx src/cli.ts create-staff OWN "Owner Name" owner <pin>
MERCHANT=soi19 npx tsx src/cli.ts enrollment-code                          # for its first device
npx tsx src/cli.ts list-merchants
```

Then point the address at the server (a custom domain on the host, and its DNS record). The first merchant ever added needs one restart of the server; later ones are picked up within a minute. A new merchant starts with the usual dining options and **no items**.

### From the back office (3 Dec 2026)

The same can be done on screen, by Rezein's own people only. Set `PLATFORM_ADMIN_CODES` on the server to the staff codes of the owners of the first merchant who may do it (for example `OWN,TS`). Those people then see **Merchants (Rezein)** at the foot of the Devices page in the first merchant's back office: add a merchant, add its first owner (the PIN is typed there and kept only as a hash), get a one-time code for its first device, switch a merchant off. Nobody else sees it, it does not exist in any other merchant's shop, and it shows nothing of a merchant's orders, sales or menu. Everything done there is in the first merchant's audit log (`platform.*`). Without `PLATFORM_ADMIN_CODES` there is no such screen.

