"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  createServer,
  readListings,
  readBookings,
  writeListings,
  validateListing,
  singaporeIso,
} = require("../server");

async function harness(t, configure = () => ({})) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lastminute-test-"));
  const publicDir = path.join(directory, "public");
  const dataDir = path.join(directory, "data");
  fs.mkdirSync(publicDir, { recursive: true });
  fs.writeFileSync(path.join(publicDir, "index.html"), "<h1>Public only</h1>");
  fs.writeFileSync(path.join(publicDir, "seller.html"), "<h1>Seller</h1>");
  const errors = [];
  const extra = configure({ directory, dataDir }) || {};
  const server = createServer({
    publicDir,
    dataDir,
    sellerToken: "test-seller-token",
    sellerId: "seller-a",
    logger: { error: (...args) => errors.push(args), info: () => {} },
    ...extra,
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const base = "http://127.0.0.1:" + address.port;
  t.after(async () => {
    if (typeof server.closeAllConnections === "function") server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { base, directory, dataDir, errors, server };
}

function futureDate(hours = 24) {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

function listing(overrides = {}) {
  return {
    category: "flight",
    title: "Last minute seat",
    place: "Singapore to Bali",
    transferStatus: "Allowed",
    provider: "Test Travel",
    price: "12.35",
    fee: "1.25",
    capacity: 2,
    dateTime: futureDate(),
    status: "active",
    cancellationPolicy: "No cancellation.",
    terms: "Confirm transfer.",
    ...overrides,
  };
}

async function request(base, pathname, options = {}) {
  const response = await fetch(base + pathname, options);
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { response, body };
}

async function login(base, token = "test-seller-token") {
  return request(base, "/api/seller/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
}

async function createListing(base, payload = listing(), token = "test-seller-token") {
  return request(base, "/api/listings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    },
    body: JSON.stringify(payload),
  });
}

async function checkout(base, id, quantity = 1) {
  return request(base, "/api/listings/" + id + "/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      quantity,
      buyerName: "Test Buyer",
      buyerEmail: "buyer@example.test",
      acceptedTerms: true,
    }),
  });
}

test("static server only exposes public pages and adds security headers", async (t) => {
  const { base } = await harness(t);
  const home = await request(base, "/");
  assert.equal(home.response.status, 200);
  assert.match(home.response.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal(home.response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(home.response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  for (const url of ["/data/bookings.json", "/server.js", "/package.json"]) {
    const result = await request(base, url);
    assert.equal(result.response.status, 404, url);
  }
  assert.equal((await request(base, "/seller.html")).response.status, 200);
});

test("seller APIs require a token and only return or mutate the authenticated owner's listings", async (t) => {
  const { base, dataDir } = await harness(t);
  const listingFile = path.join(dataDir, "listings.json");
  const own = { ...listing({ title: "Owned offer" }), id: "owned-1", sellerId: "seller-a", priceCents: 1235, feeCents: 125 };
  const other = { ...listing({ title: "Private other offer", status: "draft" }), id: "other-1", sellerId: "seller-b", priceCents: 500, feeCents: 50 };
  writeListings([own, other], listingFile);
  assert.equal((await request(base, "/api/seller/listings")).response.status, 401);
  assert.equal((await request(base, "/api/listings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(listing()),
  })).response.status, 401);
  assert.equal((await login(base)).response.status, 200);
  const owned = await request(base, "/api/seller/listings", { headers: { Authorization: "Bearer test-seller-token" } });
  assert.deepEqual(owned.body.map((item) => item.id), ["owned-1"]);
  assert.equal(owned.body[0].bookings.length, 0);
  assert.equal(owned.body[0].sellerId, "seller-a");
  assert.equal((await request(base, "/api/listings/other-1")).response.status, 404);
  const ownerRead = await request(base, "/api/listings/other-1", { headers: { Authorization: "Bearer test-seller-token" } });
  assert.equal(ownerRead.response.status, 404);
  const crossUpdate = await request(base, "/api/listings/other-1", {
    method: "PUT",
    headers: { Authorization: "Bearer test-seller-token", "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Hijack" }),
  });
  assert.equal(crossUpdate.response.status, 404);
  const crossDelete = await request(base, "/api/listings/other-1", {
    method: "DELETE",
    headers: { Authorization: "Bearer test-seller-token" },
  });
  assert.equal(crossDelete.response.status, 404);
});

test("seller can edit sold listings without restoring stock", async (t) => {
  const { base } = await harness(t);
  const created = await createListing(base, listing({ status: "sold", capacity: 0 }));
  assert.equal(created.response.status, 201);
  const updated = await request(base, "/api/listings/" + created.body.id, {
    method: "PUT",
    headers: { Authorization: "Bearer test-seller-token", "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Updated sold listing" }),
  });
  assert.equal(updated.response.status, 200);
  const seller = await request(base, "/api/seller/listings", { headers: { Authorization: "Bearer test-seller-token" } });
  assert.equal(seller.body[0].capacity, 0);
  assert.equal(seller.body[0].status, "sold");
  assert.equal(seller.body[0].title, "Updated sold listing");
});

test("checkout uses integer cents, stores booking details, and serializes concurrent sales", async (t) => {
  const { base } = await harness(t);
  const created = await createListing(base, listing({ capacity: 1, price: "12.35", fee: "1.25" }));
  assert.equal(created.response.status, 201);
  const id = created.body.id;
  const results = await Promise.all([checkout(base, id), checkout(base, id)]);
  assert.deepEqual(results.map((item) => item.response.status).sort(), [201, 409]);
  const booking = results.find((item) => item.response.status === 201).body;
  assert.equal(booking.subtotalCents, 1235);
  assert.equal(booking.feeCents, 125);
  assert.equal(booking.totalCents, 1360);
  assert.equal(booking.total, 13.6);
  assert.equal(booking.place, "Singapore to Bali");
  assert.ok(booking.dateTime.endsWith("+08:00"));
  assert.equal(booking.paymentStatus, "prototype-confirmed");
  const seller = await request(base, "/api/seller/listings", { headers: { Authorization: "Bearer test-seller-token" } });
  assert.equal(seller.body[0].capacity, 0);
  assert.equal(seller.body[0].status, "sold");
  assert.equal(seller.body[0].bookings.length, 1);
});

test("checkout rolls back its booking when the stock write fails", async (t) => {
  let failNextStockWrite = false;
  const { base, dataDir } = await harness(t, ({ dataDir }) => ({
    persistListings(value) {
      if (failNextStockWrite && value.some((item) => item.capacity === 0)) {
        failNextStockWrite = false;
        throw new Error("simulated stock write failure");
      }
      writeListings(value, path.join(dataDir, "listings.json"));
    },
  }));
  const created = await createListing(base, listing({ capacity: 1 }));
  assert.equal(created.response.status, 201);
  failNextStockWrite = true;
  const failed = await checkout(base, created.body.id);
  assert.equal(failed.response.status, 500);
  const seller = await request(base, "/api/seller/listings", { headers: { Authorization: "Bearer test-seller-token" } });
  assert.equal(seller.body[0].capacity, 1);
  assert.equal(seller.body[0].bookings.length, 0);
});

test("Singapore wall times are stored with +08:00 and past create requests are rejected", async (t) => {
  assert.equal(singaporeIso("2027-01-02T09:30"), "2027-01-02T09:30:00+08:00");
  const { base, dataDir } = await harness(t);
  const past = await createListing(base, listing({ dateTime: "2020-01-01T10:00" }));
  assert.equal(past.response.status, 400);
  const oldItem = { ...listing({ dateTime: "2020-01-01T10:00", status: "active" }), id: "expired", sellerId: "seller-a", priceCents: 1235, feeCents: 125 };
  writeListings([oldItem], path.join(dataDir, "listings.json"));
  const publicListings = await request(base, "/api/listings");
  assert.deepEqual(publicListings.body, []);
});

test("corrupt JSON falls back safely, unsupported methods return 405, and malformed paths return 400", async (t) => {
  const { base, dataDir, errors } = await harness(t);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "listings.json"), "{ broken");
  const publicListings = await request(base, "/api/listings");
  assert.equal(publicListings.response.status, 200);
  assert.deepEqual(publicListings.body, []);
  assert.ok(errors.length > 0);
  assert.equal((await request(base, "/api/health", { method: "DELETE" })).response.status, 405);
  assert.equal((await request(base, "/api/listings", { method: "PUT" })).response.status, 405);
  const malformed = await request(base, "/api/%E0%A4%A");
  assert.equal(malformed.response.status, 400);
});

test("invalid listing input returns 400 and login is rate limited", async (t) => {
  const { base } = await harness(t, () => ({ rateLimitMax: 1 }));
  const invalid = await createListing(base, {});
  assert.equal(invalid.response.status, 400);
  assert.equal((await login(base)).response.status, 200);
  assert.equal((await login(base)).response.status, 429);
  assert.equal((await request(base, "/api/health")).response.status, 200);
});

test("zero capacity is valid only for sold listings and money is limited to cents", () => {
  assert.equal(validateListing(listing({ status: "sold", capacity: 0 })).error, undefined);
  assert.match(validateListing(listing({ status: "active", capacity: 0 })).error, /sold listings/);
  assert.match(validateListing(listing({ price: "1.999" })).error, /two decimal/);
});


test("demo mode seeds offers that can be booked immediately without payment", async (t) => {
  const { base } = await harness(t, () => ({ demoMode: true }));
  const offers = await request(base, "/api/listings");
  assert.equal(offers.response.status, 200);
  const demoOffer = offers.body.find((item) => item.demo === true);
  assert.ok(demoOffer, "a clearly marked test offer is available");
  assert.ok(Date.parse(demoOffer.dateTime) > Date.now());

  const booking = await request(base, "/api/listings/" + encodeURIComponent(demoOffer.id) + "/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      quantity: 1,
      buyerName: "Demo Buyer",
      buyerEmail: "demo@example.com",
      acceptedTerms: true,
    }),
  });
  assert.equal(booking.response.status, 201);
  assert.equal(booking.body.paymentStatus, "prototype-confirmed");
  assert.equal(booking.body.total, 50.4);
  const remaining = await request(base, "/api/listings/" + encodeURIComponent(demoOffer.id) + "/availability");
  assert.equal(remaining.body.capacity, demoOffer.capacity - 1);
});
