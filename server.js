"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = path.join(ROOT, "data");
const LISTINGS_FILE = path.join(DATA_DIR, "listings.json");
const BOOKINGS_FILE = path.join(DATA_DIR, "bookings.json");
const PORT = Number(process.env.PORT) || 3000;
const SINGAPORE_OFFSET = "+08:00";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

function logError(logger, message, error) {
  if (logger && typeof logger.error === "function") {
    logger.error(message, error && (error.stack || error.message || error));
  }
}

function readArray(file, logger = console) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, "[]\n", "utf8");
    return [];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(parsed)) throw new Error("Expected a JSON array");
    return parsed;
  } catch (error) {
    logError(logger, "Could not read JSON data; using an empty in-memory list.", error);
    return [];
  }
}

function readListings(file = LISTINGS_FILE, logger = console) {
  return readArray(file, logger);
}

function readBookings(file = BOOKINGS_FILE, logger = console) {
  return readArray(file, logger);
}

function atomicWriteArray(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + "." + process.pid + "." + crypto.randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    fs.renameSync(temporary, file);
  } catch (error) {
    try { fs.rmSync(temporary, { force: true }); } catch {}
    throw error;
  }
}

function writeListings(listings, file = LISTINGS_FILE) {
  atomicWriteArray(file, listings);
}

function writeBookings(bookings, file = BOOKINGS_FILE) {
  atomicWriteArray(file, bookings);
}

function amountToCents(value, label, minimum = 0) {
  const raw = String(value);
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) {
    return { error: label + " must be a non-negative amount with at most two decimal places." };
  }
  const parts = raw.split(".");
  const cents = Number(parts[0]) * 100 + Number((parts[1] || "").padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents < minimum) {
    return { error: label + " is outside the allowed range." };
  }
  return { value: cents };
}

function centsToAmount(cents) {
  return Number((cents / 100).toFixed(2));
}

function singaporeIso(input) {
  if (typeof input !== "string" || !input.trim()) return null;
  const value = input.trim();
  let date;
  const hasZone = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value);
  if (hasZone) {
    date = new Date(value);
  } else {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
    if (!match) return null;
    const [, year, month, day, hour, minute, second = "0"] = match;
    const utcMillis = Date.UTC(
      Number(year), Number(month) - 1, Number(day),
      Number(hour) - 8, Number(minute), Number(second),
    );
    date = new Date(utcMillis);
    if (date.getUTCFullYear() !== Number(year) ||
        date.getUTCMonth() !== Number(month) - 1 ||
        date.getUTCDate() !== Number(day)) return null;
  }
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Singapore",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return values.year + "-" + values.month + "-" + values.day + "T" +
    values.hour + ":" + values.minute + ":" + values.second + SINGAPORE_OFFSET;
}

function validateListing(input, options = {}) {
  input = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const status = ["active", "draft", "sold"].includes(input.status)
    ? input.status : "active";
  const category = ["flight", "dining", "stay", "bus"].includes(input.category)
    ? input.category : null;
  const title = String(input.title || "").trim();
  const place = String(input.place || "").trim();
  const transferStatus = ["Allowed", "Pending", "Not allowed"].includes(input.transferStatus)
    ? input.transferStatus : null;
  const provider = String(input.provider || "").trim().slice(0, 80);
  const cancellationPolicy = String(input.cancellationPolicy || "No cancellation terms provided.").trim().slice(0, 300);
  const terms = String(input.terms || "Final terms must be confirmed before purchase.").trim().slice(0, 500);
  const priceInput = input.price !== undefined ? input.price : input.priceCents != null ? input.priceCents / 100 : undefined;
  const feeInput = input.fee !== undefined ? input.fee : input.feeCents != null ? input.feeCents / 100 : "0";
  const price = amountToCents(priceInput, "Price", 100);
  const fee = amountToCents(feeInput, "Fee", 0);
  const capacityValue = input.capacity === undefined ? 1 : Number(input.capacity);
  const dateTime = singaporeIso(input.dateTime);

  if (!category || !title || !place || !provider || !transferStatus || !dateTime) {
    return { error: "Category, title, location, provider, transfer status, and date are required." };
  }
  if (title.length > 56) return { error: "Title must be 56 characters or fewer." };
  if (place.length > 120) return { error: "Location must be 120 characters or fewer." };
  if (price.error) return { error: price.error };
  if (fee.error) return { error: fee.error };
  if (!Number.isInteger(capacityValue) || capacityValue < 0 || capacityValue > 20) {
    return { error: "Capacity must be a whole number from 0 to 20." };
  }
  if (status === "sold" && capacityValue !== 0) {
    return { error: "Sold listings must have zero remaining capacity." };
  }
  if (status !== "sold" && capacityValue === 0) {
    return { error: "Only sold listings can have zero remaining capacity." };
  }
  if (transferStatus === "Not allowed") {
    return { error: "Listings cannot be published unless transfer is allowed or pending approval." };
  }
  if (!options.allowPast && Date.parse(dateTime) <= (options.now || new Date()).getTime()) {
    return { error: "Date and time must be in the future." };
  }
  return {
    value: {
      category, title, place, transferStatus, provider,
      priceCents: price.value, feeCents: fee.value,
      capacity: capacityValue, dateTime, status,
      cancellationPolicy, terms,
    },
  };
}

function isExpired(listing, now = new Date()) {
  return !listing.dateTime || Date.parse(listing.dateTime) <= now.getTime();
}

function publicListing(listing) {
  const { sellerId, priceCents, feeCents, ...safe } = listing;
  return {
    ...safe,
    price: centsToAmount(Number(priceCents || 0)),
    fee: centsToAmount(Number(feeCents || 0)),
  };
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function securityHeaders(response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
}

function sendJson(response, status, payload, headers = {}) {
  if (response.writableEnded) return;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(payload));
}

function createRateLimiter(options = {}) {
  const hits = new Map();
  const max = options.max || 30;
  const windowMs = options.windowMs || 60_000;
  const now = options.now || Date.now;
  return function rateLimit(key) {
    const time = now();
    let bucket = hits.get(key);
    if (!bucket || bucket.resetAt <= time) bucket = { count: 0, resetAt: time + windowMs };
    bucket.count += 1;
    hits.set(key, bucket);
    if (hits.size > 2000) {
      for (const [entry, value] of hits) if (value.resetAt <= time) hits.delete(entry);
    }
    return bucket.count <= max
      ? { allowed: true }
      : { allowed: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - time) / 1000)) };
  };
}

function readJson(request, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let body = "";
    let finished = false;
    request.on("data", (chunk) => {
      if (finished) return;
      body += chunk.toString("utf8");
      if (Buffer.byteLength(body, "utf8") > limit) {
        finished = true;
        const error = new Error("Request body is too large.");
        error.statusCode = 413;
        reject(error);
        request.resume();
      }
    });
    request.on("end", () => {
      if (finished) return;
      if (!body.trim()) return resolve({});
      try { resolve(JSON.parse(body)); }
      catch {
        const error = new Error("Request body must be valid JSON.");
        error.statusCode = 400;
        reject(error);
      }
    });
    request.on("error", (error) => {
      if (!finished) reject(error);
    });
  });
}

function createServer(options = {}) {
  const publicDir = path.resolve(options.publicDir || PUBLIC_DIR);
  const listingsFile = path.resolve(options.listingsFile || path.join(options.dataDir || DATA_DIR, "listings.json"));
  const bookingsFile = path.resolve(options.bookingsFile || path.join(options.dataDir || DATA_DIR, "bookings.json"));
  const sellerToken = options.sellerToken === undefined ? process.env.SELLER_TOKEN : options.sellerToken;
  const sellerId = options.sellerId || process.env.SELLER_ID || "seller";
  const logger = options.logger || console;
  const now = options.now || (() => new Date());
  const limit = createRateLimiter({
    max: options.rateLimitMax || Number(process.env.RATE_LIMIT_MAX) || 30,
    windowMs: options.rateLimitWindowMs || 60_000,
    now: options.rateLimitNow || Date.now,
  });
  let writeQueue = Promise.resolve();
  const persistListings = options.persistListings || ((value) => writeListings(value, listingsFile));
  const persistBookings = options.persistBookings || ((value) => writeBookings(value, bookingsFile));
  const demoMode = options.demoMode === undefined
    ? process.env.DEMO_MODE === "true"
    : Boolean(options.demoMode);

  if (demoMode) {
    const existing = readCurrentListings();
    const hasBookableDemo = existing.some((listing) =>
      listing.demo === true && listing.status === "active" && !isExpired(listing, now()));
    if (!hasBookableDemo) {
      const createdAt = now().toISOString();
      const demoOffers = [
        {
          id: "demo-dining-" + crypto.randomUUID(),
          category: "dining",
          title: "Table for two at Juniper",
          place: "Tiong Bahru, Singapore",
          transferStatus: "Allowed",
          provider: "Demo host",
          priceCents: 4800,
          feeCents: 240,
          capacity: 4,
          dateTime: singaporeIso(new Date(now().getTime() + 4 * 60 * 60 * 1000).toISOString()),
          status: "active",
          sellerId,
          demo: true,
          cancellationPolicy: "Demo offer. Cancel any time before the reservation.",
          terms: "Demo booking only. No payment will be collected.",
          createdAt,
          updatedAt: createdAt,
        },
        {
          id: "demo-stay-" + crypto.randomUUID(),
          category: "stay",
          title: "Late check-in at The Linden",
          place: "Bugis, Singapore",
          transferStatus: "Allowed",
          provider: "Demo host",
          priceCents: 8900,
          feeCents: 445,
          capacity: 2,
          dateTime: singaporeIso(new Date(now().getTime() + 9 * 60 * 60 * 1000).toISOString()),
          status: "active",
          sellerId,
          demo: true,
          cancellationPolicy: "Demo offer. Cancel any time before check-in.",
          terms: "Demo booking only. No payment will be collected.",
          createdAt,
          updatedAt: createdAt,
        },
      ];
      persistListings([...existing, ...demoOffers]);
    }
  }

  function withWriteLock(action) {
    const current = writeQueue.then(action, action);
    writeQueue = current.catch(() => {});
    return current;
  }

  function readCurrentListings() {
    return readListings(listingsFile, logger);
  }

  function readCurrentBookings() {
    return readBookings(bookingsFile, logger);
  }

  function authenticate(request, response, suppliedToken) {
    if (!sellerToken) {
      sendJson(response, 503, { error: "Seller access is not configured. Set SELLER_TOKEN." });
      return null;
    }
    const header = request.headers.authorization || "";
    const token = suppliedToken === undefined
      ? (header.startsWith("Bearer ") ? header.slice(7) : "")
      : suppliedToken;
    if (!safeEqual(token, sellerToken)) {
      sendJson(response, 401, { error: "Seller authentication required." });
      return null;
    }
    return sellerId;
  }

  function rateLimited(request, response, pathname) {
    const address = request.socket && request.socket.remoteAddress || "unknown";
    const result = limit(address + ":" + pathname);
    if (result.allowed) return false;
    sendJson(response, 429, { error: "Too many requests. Please try again shortly." }, {
      "Retry-After": String(result.retryAfter),
    });
    return true;
  }

  async function route(request, response) {
    securityHeaders(response);
    const method = request.method || "GET";
    let url;
    let pathname;
    try {
      url = new URL(request.url || "/", "http://" + (request.headers.host || "localhost"));
      pathname = decodeURIComponent(url.pathname);
    } catch (error) {
      if (error instanceof URIError) {
        sendJson(response, 400, { error: "Request path contains invalid encoding." });
        return;
      }
      throw error;
    }

    if (pathname === "/api/health") {
      if (method !== "GET") return sendJson(response, 405, { error: "Method not allowed." }, { Allow: "GET" });
      return sendJson(response, 200, { ok: true, service: "lastminute" });
    }

    if (pathname === "/api/seller/login") {
      if (method !== "POST") return sendJson(response, 405, { error: "Method not allowed." }, { Allow: "POST" });
      if (rateLimited(request, response, pathname)) return;
      const input = await readJson(request);
      const owner = authenticate(request, response, input.token);
      if (!owner) return;
      return sendJson(response, 200, { ok: true, sellerId: owner });
    }

    if (pathname === "/api/seller/listings") {
      if (method !== "GET") return sendJson(response, 405, { error: "Method not allowed." }, { Allow: "GET" });
      const owner = authenticate(request, response);
      if (!owner) return;
      const listings = readCurrentListings().filter((listing) => listing.sellerId === owner);
      const bookings = readCurrentBookings();
      return sendJson(response, 200, listings.map((listing) => ({
        ...publicListing(listing),
        sellerId: listing.sellerId,
        bookings: bookings.filter((booking) => booking.listingId === listing.id && booking.sellerId === owner),
      })));
    }

    if (pathname === "/api/listings") {
      if (method === "GET") {
        const current = now();
        const listings = readCurrentListings()
          .filter((listing) => listing.status === "active" && listing.capacity > 0 && !isExpired(listing, current))
          .map(publicListing);
        return sendJson(response, 200, listings);
      }
      if (method !== "POST") return sendJson(response, 405, { error: "Method not allowed." }, { Allow: "GET, POST" });
      if (rateLimited(request, response, pathname)) return;
      const owner = authenticate(request, response);
      if (!owner) return;
      const input = await readJson(request);
      const result = validateListing(input, { now: now() });
      if (result.error) return sendJson(response, 400, { error: result.error });
      const saved = await withWriteLock(() => {
        const listings = readCurrentListings();
        const listing = {
          id: crypto.randomUUID(),
          ...result.value,
          sellerId: owner,
          createdAt: now().toISOString(),
          updatedAt: now().toISOString(),
        };
        listings.unshift(listing);
        persistListings(listings);
        return listing;
      });
      return sendJson(response, 201, publicListing(saved));
    }

    const availabilityMatch = pathname.match(/^\/api\/listings\/([a-zA-Z0-9-]+)\/availability$/);
    if (availabilityMatch) {
      if (method !== "GET") return sendJson(response, 405, { error: "Method not allowed." }, { Allow: "GET" });
      const listing = readCurrentListings().find((item) => item.id === availabilityMatch[1]);
      if (!listing || listing.status !== "active" || listing.capacity <= 0 || isExpired(listing, now())) {
        return sendJson(response, 404, { error: "Listing not found." });
      }
      return sendJson(response, 200, {
        id: listing.id,
        available: true,
        capacity: listing.capacity,
        price: centsToAmount(listing.priceCents),
        fee: centsToAmount(listing.feeCents),
        cancellationPolicy: listing.cancellationPolicy,
        terms: listing.terms,
      });
    }

    const checkoutMatch = pathname.match(/^\/api\/listings\/([a-zA-Z0-9-]+)\/checkout$/);
    if (checkoutMatch) {
      if (method !== "POST") return sendJson(response, 405, { error: "Method not allowed." }, { Allow: "POST" });
      if (rateLimited(request, response, pathname)) return;
      const input = await readJson(request);
      const quantity = Number(input.quantity || 1);
      const buyerName = String(input.buyerName || "").trim().slice(0, 120);
      const buyerEmail = String(input.buyerEmail || "").trim().slice(0, 254);
      if (!buyerName || !buyerEmail) return sendJson(response, 400, { error: "Buyer name and email are required." });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail)) return sendJson(response, 400, { error: "Enter a valid buyer email." });
      if (input.acceptedTerms !== true) return sendJson(response, 400, { error: "You must accept the final terms." });
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) return sendJson(response, 400, { error: "Quantity must be a positive whole number from 1 to 20." });

      const booking = await withWriteLock(() => {
        const listings = readCurrentListings();
        const index = listings.findIndex((item) => item.id === checkoutMatch[1]);
        if (index < 0) return { error: "Listing not found.", status: 404 };
        const listing = listings[index];
        if (listing.status !== "active" || listing.capacity <= 0 || isExpired(listing, now())) {
          return { error: "This listing is no longer available.", status: 409 };
        }
        if (quantity > listing.capacity) return { error: "Not enough remaining capacity.", status: 409 };
        if (listing.transferStatus !== "Allowed") return { error: "Transfer eligibility must be confirmed before booking.", status: 409 };

        const bookings = readCurrentBookings();
        const updatedListing = { ...listing, capacity: listing.capacity - quantity, updatedAt: now().toISOString() };
        if (updatedListing.capacity === 0) updatedListing.status = "sold";
        listings[index] = updatedListing;
        const createdAt = now().toISOString();
        const subtotalCents = listing.priceCents * quantity;
        const feeCents = listing.feeCents * quantity;
        const result = {
          id: crypto.randomUUID(),
          listingId: listing.id,
          listingTitle: listing.title,
          place: listing.place,
          dateTime: listing.dateTime,
          sellerId: listing.sellerId,
          quantity,
          buyerName,
          buyerEmail,
          subtotalCents,
          feeCents,
          totalCents: subtotalCents + feeCents,
          subtotal: centsToAmount(subtotalCents),
          fee: centsToAmount(feeCents),
          total: centsToAmount(subtotalCents + feeCents),
          paymentStatus: "prototype-confirmed",
          status: "confirmed",
          createdAt,
        };
        bookings.unshift(result);
        const previousBookings = readCurrentBookings();
        persistBookings(bookings);
        try {
          persistListings(listings);
        } catch (error) {
          try { persistBookings(previousBookings); }
          catch (rollbackError) {
            logError(logger, "Checkout rollback failed; bookings and listing stock may require repair.", rollbackError);
          }
          throw error;
        }
        return result;
      });
      if (booking.error) return sendJson(response, booking.status, { error: booking.error });
      logBookingConfirmation(booking, logger);
      return sendJson(response, 201, booking);
    }

    const listingMatch = pathname.match(/^\/api\/listings\/([a-zA-Z0-9-]+)$/);
    if (listingMatch) {
      const id = listingMatch[1];
      if (method === "GET") {
        const supplied = (request.headers.authorization || "").startsWith("Bearer ");
        let owner = null;
        if (supplied) {
          owner = authenticate(request, response);
          if (!owner) return;
        }
        const listing = readCurrentListings().find((item) => item.id === id);
        if (!listing) return sendJson(response, 404, { error: "Listing not found." });
        if (owner && listing.sellerId === owner) {
          const bookings = readCurrentBookings().filter((item) => item.listingId === id && item.sellerId === owner);
          return sendJson(response, 200, { ...publicListing(listing), sellerId: listing.sellerId, bookings });
        }
        if (listing.status !== "active" || listing.capacity <= 0 || isExpired(listing, now())) {
          return sendJson(response, 404, { error: "Listing not found." });
        }
        return sendJson(response, 200, publicListing(listing));
      }
      if (method === "PUT" || method === "DELETE") {
        if (rateLimited(request, response, pathname + ":" + method)) return;
        const owner = authenticate(request, response);
        if (!owner) return;
        if (method === "DELETE") {
          const deleted = await withWriteLock(() => {
            const listings = readCurrentListings();
            const index = listings.findIndex((item) => item.id === id && item.sellerId === owner);
            if (index < 0) return false;
            listings.splice(index, 1);
            persistListings(listings);
            return true;
          });
          return deleted
            ? sendJson(response, 200, { deleted: true })
            : sendJson(response, 404, { error: "Listing not found." });
        }
        const input = await readJson(request);
        const result = await withWriteLock(() => {
          const listings = readCurrentListings();
          const index = listings.findIndex((item) => item.id === id && item.sellerId === owner);
          if (index < 0) return { error: "Listing not found.", status: 404 };
          const merged = { ...listings[index], ...input };
          const allowPast = merged.status === "sold" || merged.status === "draft";
          const validated = validateListing(merged, { now: now(), allowPast });
          if (validated.error) return { error: validated.error, status: 400 };
          listings[index] = { ...listings[index], ...validated.value, sellerId: owner, updatedAt: now().toISOString() };
          persistListings(listings);
          return { listing: listings[index] };
        });
        if (result.error) return sendJson(response, result.status, { error: result.error });
        return sendJson(response, 200, publicListing(result.listing));
      }
      return sendJson(response, 405, { error: "Method not allowed." }, { Allow: "GET, PUT, DELETE" });
    }

    if (pathname.startsWith("/api/")) return sendJson(response, 404, { error: "API endpoint not found." });

    if (method !== "GET" && method !== "HEAD") {
      return sendJson(response, 405, { error: "Method not allowed." }, { Allow: "GET, HEAD" });
    }

    let relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    if (relative === "seller" || relative === "seller/") relative = "seller.html";
    const target = path.resolve(publicDir, relative);
    const relativeTarget = path.relative(publicDir, target);
    if (relativeTarget.startsWith("..") || path.isAbsolute(relativeTarget)) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return response.end("Not found");
    }
    try {
      const stat = await fs.promises.stat(target);
      if (!stat.isFile()) throw Object.assign(new Error("Not found"), { code: "ENOENT" });
      const content = await fs.promises.readFile(target);
      response.writeHead(200, {
        "Content-Type": MIME_TYPES[path.extname(target).toLowerCase()] || "application/octet-stream",
        "Cache-Control": "no-cache",
        "Content-Length": content.length,
      });
      return response.end(method === "HEAD" ? undefined : content);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        return response.end("Not found");
      }
      throw error;
    }
  }

  return http.createServer((request, response) => {
    Promise.resolve(route(request, response)).catch((error) => {
      logError(logger, "Unhandled request error.", error);
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const status = error instanceof URIError ? 400 : error.statusCode || 500;
      sendJson(response, status, {
        error: status === 400 ? "Invalid request." :
          status === 413 ? "Request body is too large." :
          "Internal server error.",
      });
    });
  });
}

function logBookingConfirmation(booking, logger = console) {
  if (logger && typeof logger.info === "function") {
    logger.info("Booking confirmation email stub invoked for booking " + booking.id + ". No email provider is configured.");
  }
}

process.on("unhandledRejection", (reason) => {
  logError(console, "Unhandled promise rejection.", reason);
});

if (require.main === module) {
  if (!process.env.SELLER_TOKEN) {
    console.error("SELLER_TOKEN is required before starting the seller API.");
    process.exitCode = 1;
  } else {
    const server = createServer();
    server.listen(PORT, "0.0.0.0", () => {
      console.log("Lastminute is running on port " + PORT);
    });
  }
}

module.exports = {
  createServer, readListings, readBookings, writeListings, writeBookings,
  validateListing, singaporeIso, isExpired, amountToCents, centsToAmount,
  publicListing, createRateLimiter,
};
