# lastminute

A dependency-free last-minute booking marketplace prototype with a plain Node.js HTTP server and JSON-file storage.

## Requirements

- Node.js 18 or newer
- No npm dependencies

## Run locally

Set a seller token before starting the server:

```sh
export SELLER_TOKEN='local-test-token'
export SELLER_ID='primary-seller'
export DEMO_MODE=true
npm start
```

Open http://localhost:3000. The home page will include two bookable test offers dated a few hours from startup. Select an offer, enter any test name and valid email address, accept the terms, and complete the prototype booking; it records a booking and reduces stock without charging money. The cards say **TEST OFFER** so they are easy to recognize. The seller dashboard is at http://localhost:3000/seller.html; sign in with the same local token above to see test bookings.\n\nSet `DEMO_MODE=false` or omit it when you do not want test offers. Keep demo mode off in production. Use a long, private seller token for any shared or deployed environment and keep it out of source control.

Optional environment variables:

- `PORT` — HTTP port (default `3000`)
- `SELLER_ID` — owner id assigned to the configured token (default `seller`)
- `RATE_LIMIT_MAX` — writes allowed per client and endpoint per minute (default `30`)\n- `DEMO_MODE=true` — seeds two clearly labeled, bookable test offers into the ignored data folder when no active test offer exists.

Seller access is a single shared bearer token for this prototype, not a production identity system. Checkout creates a prototype booking record and does not charge a payment method. A confirmation email stub logs the booking reference; no email provider is configured.

## Data

On first request, the server creates `data/listings.json` and `data/bookings.json`. The `data/` directory is ignored by Git because booking records can contain buyer names and email addresses. Back up runtime data securely outside the public repository.

## Tests

Run the dependency-free test suite:

```sh
npm test
```

GitHub Actions runs the test suite and HTTP smoke checks on pushes to `main`.

## HTTP routes

- `GET /api/listings` — active, unexpired public listings
- `GET /api/listings/:id` — active public listing; authenticated owner may read their own full listing and bookings
- `GET /api/seller/listings` — authenticated seller's own listings and bookings
- `POST /api/seller/login` — checks the configured bearer token
- `POST /api/listings`, `PUT /api/listings/:id`, `DELETE /api/listings/:id` — authenticated seller listing management
- `POST /api/listings/:id/checkout` — prototype booking and stock update

All listing times are interpreted and stored in the `Asia/Singapore` timezone.
