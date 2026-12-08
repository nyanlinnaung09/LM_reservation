const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const ROOT = __dirname;
const DATA_FILE = path.join(ROOT, "data", "listings.json");
const BOOKINGS_FILE = path.join(ROOT, "data", "bookings.json");
const PORT = Number(process.env.PORT) || 3000;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

function readListings() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, "[]\n", "utf8");
  }
  return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
}

function writeListings(listings) {
  const temporaryFile = `${DATA_FILE}.tmp`;
  fs.writeFileSync(
    temporaryFile,
    `${JSON.stringify(listings, null, 2)}\n`,
    "utf8",
  );
  fs.renameSync(temporaryFile, DATA_FILE);
}

function readBookings() {
  fs.mkdirSync(path.dirname(BOOKINGS_FILE), { recursive: true });
  if (!fs.existsSync(BOOKINGS_FILE)) {
    fs.writeFileSync(BOOKINGS_FILE, "[]\n", "utf8");
  }
  return JSON.parse(fs.readFileSync(BOOKINGS_FILE, "utf8"));
}

function writeBookings(bookings) {
  const temporaryFile = `${BOOKINGS_FILE}.tmp`;
  fs.writeFileSync(
    temporaryFile,
    `${JSON.stringify(bookings, null, 2)}\n`,
    "utf8",
  );
  fs.renameSync(temporaryFile, BOOKINGS_FILE);
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error("Request body is too large"));
        request.destroy();
      }
    });
    request.on("end", () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
  });
}

function validateListing(input) {
  const category = ["flight", "dining", "stay", "bus"].includes(input.category)
    ? input.category
    : null;
  const title = String(input.title || "").trim();
  const place = String(input.place || "").trim();
  const transferStatus = ["Allowed", "Pending", "Not allowed"].includes(
    input.transferStatus,
  )
    ? input.transferStatus
    : null;
  const price = Number(input.price);
  const capacity = Number(input.capacity || 1);
  const dateTime = String(input.dateTime || "").trim();
  const status = ["active", "draft", "sold"].includes(input.status)
    ? input.status
    : "active";
  const provider = String(input.provider || "Community seller")
    .trim()
    .slice(0, 80);
  const fee = Number(input.fee ?? 0);
  const cancellationPolicy = String(
    input.cancellationPolicy || "No cancellation terms provided.",
  )
    .trim()
    .slice(0, 300);
  const terms = String(
    input.terms || "Final terms must be confirmed before purchase.",
  )
    .trim()
    .slice(0, 500);

  if (!category || !title || !place || !transferStatus || !dateTime) {
    return {
      error:
        "Category, title, location, transfer status, and date are required.",
    };
  }
  if (title.length > 56)
    return { error: "Title must be 56 characters or fewer." };
  if (!Number.isFinite(price) || price < 1)
    return { error: "Price must be at least S$1." };
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 20) {
    return { error: "Capacity must be a whole number from 1 to 20." };
  }
  if (Number.isNaN(new Date(dateTime).getTime()))
    return { error: "Date and time are invalid." };
  if (transferStatus === "Not allowed") {
    return {
      error:
        "Listings cannot be published unless transfer is allowed or pending approval.",
    };
  }
  if (!Number.isFinite(fee) || fee < 0)
    return { error: "Fee must be zero or a positive amount." };

  return {
    value: {
      category,
      title,
      place,
      transferStatus,
      price: Math.round(price * 100) / 100,
      capacity,
      dateTime,
      status,
      provider,
      fee: Math.round(fee * 100) / 100,
      cancellationPolicy,
      terms,
    },
  };
}

function isInside(root, target) {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

const server = http.createServer(async (request, response) => {
  const url = new URL(
    request.url,
    `http://${request.headers.host || "localhost"}`,
  );

  if (url.pathname === "/api/health" && request.method === "GET") {
    return sendJson(response, 200, { ok: true, service: "lastminute" });
  }

  if (url.pathname === "/api/listings" && request.method === "GET") {
    const listings = readListings().filter(
      (listing) => listing.status === "active",
    );
    return sendJson(response, 200, listings);
  }

  if (url.pathname === "/api/seller/listings" && request.method === "GET") {
    return sendJson(response, 200, readListings());
  }

  if (url.pathname === "/api/listings" && request.method === "POST") {
    try {
      const result = validateListing(await readJson(request));
      if (result.error) return sendJson(response, 400, { error: result.error });

      const listings = readListings();
      const listing = {
        id: randomUUID(),
        ...result.value,
        sellerName: "Seller",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      listings.unshift(listing);
      writeListings(listings);
      return sendJson(response, 201, listing);
    } catch (error) {
      return sendJson(response, 400, { error: error.message });
    }
  }

  const listingMatch = url.pathname.match(/^\/api\/listings\/([a-zA-Z0-9-]+)$/);
  if (listingMatch) {
    const id = listingMatch[1];

    if (request.method === "GET") {
      const listing = readListings().find((item) => item.id === id);
      return listing
        ? sendJson(response, 200, listing)
        : sendJson(response, 404, { error: "Listing not found." });
    }

    if (request.method === "PUT") {
      try {
        const existing = readListings();
        const index = existing.findIndex((item) => item.id === id);
        if (index === -1)
          return sendJson(response, 404, { error: "Listing not found." });

        const result = validateListing({
          ...existing[index],
          ...(await readJson(request)),
        });
        if (result.error)
          return sendJson(response, 400, { error: result.error });

        existing[index] = {
          ...existing[index],
          ...result.value,
          updatedAt: new Date().toISOString(),
        };
        writeListings(existing);
        return sendJson(response, 200, existing[index]);
      } catch (error) {
        return sendJson(response, 400, { error: error.message });
      }
    }

    if (request.method === "DELETE") {
      const existing = readListings();
      const remaining = existing.filter((item) => item.id !== id);
      if (remaining.length === existing.length) {
        return sendJson(response, 404, { error: "Listing not found." });
      }
      writeListings(remaining);
      return sendJson(response, 200, { deleted: true });
    }
  }

  const availabilityMatch = url.pathname.match(
    /^\/api\/listings\/([a-zA-Z0-9-]+)\/availability$/,
  );
  if (availabilityMatch && request.method === "GET") {
    const listing = readListings().find(
      (item) => item.id === availabilityMatch[1],
    );
    if (!listing)
      return sendJson(response, 404, { error: "Listing not found." });
    const available = listing.status === "active" && listing.capacity > 0;
    return sendJson(response, 200, {
      id: listing.id,
      available,
      capacity: listing.capacity,
      status: listing.status,
      price: listing.price,
      fee: listing.fee ?? 0,
      cancellationPolicy:
        listing.cancellationPolicy ?? "No cancellation terms provided.",
      terms: listing.terms ?? "Final terms must be confirmed before purchase.",
    });
  }

  const checkoutMatch = url.pathname.match(
    /^\/api\/listings\/([a-zA-Z0-9-]+)\/checkout$/,
  );
  if (checkoutMatch && request.method === "POST") {
    try {
      const input = await readJson(request);
      const quantity = Number(input.quantity || 1);
      const buyerName = String(input.buyerName || "").trim();
      const buyerEmail = String(input.buyerEmail || "").trim();
      const acceptedTerms = input.acceptedTerms === true;

      if (!buyerName || !buyerEmail) {
        return sendJson(response, 400, {
          error: "Buyer name and email are required.",
        });
      }
      if (!acceptedTerms) {
        return sendJson(response, 400, {
          error: "You must accept the final terms.",
        });
      }
      if (!Number.isInteger(quantity) || quantity < 1) {
        return sendJson(response, 400, {
          error: "Quantity must be a positive whole number.",
        });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail)) {
        return sendJson(response, 400, { error: "Enter a valid buyer email." });
      }

      const listings = readListings();
      const index = listings.findIndex((item) => item.id === checkoutMatch[1]);
      if (index === -1)
        return sendJson(response, 404, { error: "Listing not found." });

      const listing = listings[index];
      if (listing.status !== "active" || listing.capacity <= 0) {
        return sendJson(response, 409, {
          error: "This listing is no longer available.",
        });
      }
      if (quantity > listing.capacity) {
        return sendJson(response, 409, {
          error: `Only ${listing.capacity} are available.`,
        });
      }
      if (listing.transferStatus === "Not allowed") {
        return sendJson(response, 409, {
          error: "This listing cannot be transferred.",
        });
      }

      listing.capacity -= quantity;
      if (listing.capacity === 0) listing.status = "sold";
      listing.updatedAt = new Date().toISOString();
      writeListings(listings);

      const fee = Number(listing.fee || 0);
      const booking = {
        id: randomUUID(),
        listingId: listing.id,
        listingTitle: listing.title,
        quantity,
        buyerName,
        buyerEmail,
        subtotal: Math.round(listing.price * quantity * 100) / 100,
        fee: Math.round(fee * quantity * 100) / 100,
        total:
          Math.round((listing.price * quantity + fee * quantity) * 100) / 100,
        paymentStatus: "prototype-confirmed",
        status: "confirmed",
        createdAt: new Date().toISOString(),
      };
      const bookings = readBookings();
      bookings.unshift(booking);
      writeBookings(bookings);

      return sendJson(response, 201, booking);
    } catch (error) {
      return sendJson(response, 400, { error: error.message });
    }
  }

  if (url.pathname.startsWith("/api/")) {
    return sendJson(response, 404, { error: "API endpoint not found." });
  }

  let requestedPath = url.pathname === "/" ? "/index.html" : url.pathname;
  let filePath = path.resolve(ROOT, `.${decodeURIComponent(requestedPath)}`);
  if (!isInside(ROOT, filePath))
    return sendJson(response, 403, { error: "Forbidden." });

  fs.stat(filePath, (error, stats) => {
    if (error || !stats.isFile()) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return response.end("Not found");
    }

    response.writeHead(200, {
      "Content-Type":
        MIME_TYPES[path.extname(filePath).toLowerCase()] ||
        "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(filePath).pipe(response);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Lastminute is running at http://localhost:${PORT}`);
});
