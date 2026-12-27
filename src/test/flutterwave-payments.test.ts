import { afterEach, describe, expect, it, vi } from "vitest";
import type { Db, MongoClient } from "mongodb";

import {
  PaymentProviderError,
  assertFlutterwaveTransactionMatchesOrder,
  classifyFlutterwaveFailure,
  createFlutterwaveCheckout,
  flutterwaveCredentialMode,
  flutterwavePaymentOptions,
  flutterwaveWebhookEventId,
  initializeFlutterwavePayment,
  initializeFlutterwavePaymentSchema,
  paymentOutcome,
  paymentFailureSource,
  PaymentRequestError,
  validateFlutterwaveCheckoutUrl,
  validatePublicSiteUrl,
  verifyFlutterwaveWebhookHash,
} from "@/lib/payments.server";
import { PaymentConfigurationError, PaymentVerificationError } from "@/lib/payment-types";
import type { OrderDocument } from "@/lib/mongodb.server";
import * as mongodb from "@/lib/mongodb.server";
import { handleInitializePaymentRequest } from "@/routes/api.payments.initialize";
import { callbackPaymentStatus } from "@/routes/api.payments.verify";

const uuid = "00000000-0000-4000-8000-000000000001";

const paymentOrder: OrderDocument = {
  id: "00000000-0000-4000-8000-000000000010",
  order_number: 1010,
  guest_id: "00000000-0000-4000-8000-000000000011",
  status: "received",
  status_history: [{ status: "received", updated_at: "2026-11-25T00:00:00.000Z" }],
  fulfillment: "pickup",
  store_id: "00000000-0000-4000-8000-000000000012",
  address: null,
  items: [
    {
      itemId: uuid,
      name: "Test burger",
      imageKey: "test-burger",
      quantity: 1,
      unitPriceCents: 4250,
      summary: [],
      selections: {},
      removed: [],
      note: "",
    },
  ],
  currency: "USD",
  subtotal_cents: 4250,
  discount_cents: 0,
  promo_code: null,
  points_redeemed: 0,
  delivery_fee_cents: 0,
  tax_cents: 0,
  total_cents: 4250,
  points_earned: 42,
  payment_provider: "flutterwave",
  payment_status: "processing",
  payment_reference: "gsw-00000000-0000-4000-8000-000000000013",
  customer_name: "Pat Guest",
  customer_email: "pat@example.com",
  customer_phone: "+1 512 555 0100",
  created_at: "2026-11-25T00:00:00.000Z",
  updated_at: "2026-11-25T00:00:00.000Z",
};

const validPayment = {
  guestId: uuid,
  requestId: "00000000-0000-4000-8000-000000000002",
  attemptRequestId: "00000000-0000-4000-8000-000000000003",
  lines: [
    {
      itemId: uuid,
      quantity: 1,
      selections: {},
      removed: [],
      note: "",
    },
  ],
  fulfillment: "delivery" as const,
  storeId: uuid,
  address: {
    name: "Pat Guest",
    street: "123 Main Street",
    unit: "",
    city: "Austin",
    state: "tx",
    zip: "78701",
    phone: "5125550100",
    instructions: "",
  },
  promoCode: null,
  pointsToRedeem: 0,
  email: "PAT@example.com",
  name: "Pat Guest",
  phone_number: "+1 512 555 0100",
  amount: 42.5,
  currency: "USD" as const,
};

function mockPaymentReconciliationDatabase(order: OrderDocument, attempt: Record<string, unknown>) {
  type Update = { $set?: Record<string, unknown>; $unset?: Record<string, unknown> };
  const collections = new Map<
    string,
    { findOne: ReturnType<typeof vi.fn>; updateOne: ReturnType<typeof vi.fn> }
  >();
  const db = {
    collection: (name: string) => {
      let collection = collections.get(name);
      if (!collection) {
        collection = {
          findOne: vi.fn(async () => (name === "orders" ? order : attempt)),
          updateOne: vi.fn(async (_filter: unknown, update: Update) => {
            if (name === "orders") Object.assign(order, update.$set);
            if (name === "payment_attempts") Object.assign(attempt, update.$set);
            for (const key of Object.keys(update.$unset ?? {})) {
              Reflect.deleteProperty(name === "orders" ? order : attempt, key);
            }
            return { modifiedCount: 1 };
          }),
        };
        collections.set(name, collection);
      }
      return collection;
    },
  } as unknown as Db;
  const session = {
    withTransaction: async (callback: () => Promise<unknown>) => callback(),
    endSession: async () => undefined,
  };
  const client = { startSession: () => session } as unknown as MongoClient;
  vi.spyOn(mongodb, "getMongoDatabase").mockResolvedValue({ client, db });
  return { db, client };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Flutterwave payment request validation", () => {
  it("accepts delivery without a store and requires a store for pickup", () => {
    expect(
      initializeFlutterwavePaymentSchema.safeParse({ ...validPayment, storeId: null }).success,
    ).toBe(true);
    expect(
      initializeFlutterwavePaymentSchema.safeParse({
        ...validPayment,
        storeId: null,
        address: null,
      }).success,
    ).toBe(false);
    expect(
      initializeFlutterwavePaymentSchema.safeParse({
        ...validPayment,
        fulfillment: "pickup",
        storeId: null,
        address: null,
      }).success,
    ).toBe(false);
  });
  it("accepts checkout details and normalizes email and state", () => {
    const result = initializeFlutterwavePaymentSchema.parse(validPayment);

    expect(result.email).toBe("pat@example.com");
    expect(result.address?.state).toBe("TX");
    expect(result.amount).toBe(42.5);
  });

  it("rejects invalid customer data and sub-cent amounts", () => {
    expect(
      initializeFlutterwavePaymentSchema.safeParse({
        ...validPayment,
        email: "not-an-email",
        amount: 42.501,
      }).success,
    ).toBe(false);
  });

  it("requires a distinct idempotency key for each submitted payment attempt", () => {
    expect(
      initializeFlutterwavePaymentSchema.safeParse({
        ...validPayment,
        attemptRequestId: undefined,
      }).success,
    ).toBe(false);
  });
});

describe("Flutterwave initialization API route", () => {
  it("rejects cross-origin, non-JSON and malformed requests before payment processing", async () => {
    vi.stubEnv("PUBLIC_SITE_URL", "https://grill-swill.vercel.app");

    const crossOrigin = await handleInitializePaymentRequest(
      new Request("https://grill-swill.vercel.app/api/payments/initialize", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://evil.example" },
        body: "{}",
      }),
    );
    expect(crossOrigin.status).toBe(403);

    const wrongContentType = await handleInitializePaymentRequest(
      new Request("https://grill-swill.vercel.app/api/payments/initialize", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "{}",
      }),
    );
    expect(wrongContentType.status).toBe(415);

    const malformedJson = await handleInitializePaymentRequest(
      new Request("https://grill-swill.vercel.app/api/payments/initialize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
    );
    expect(malformedJson.status).toBe(400);
    await expect(malformedJson.json()).resolves.toMatchObject({ ok: false });
    expect(malformedJson.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects structurally invalid checkout data without contacting Flutterwave", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const response = await handleInitializePaymentRequest(
      new Request("https://grill-swill.vercel.app/api/payments/initialize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...validPayment, email: "not-an-email" }),
      }),
    );

    expect(response.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects payment amounts below $1 before contacting Flutterwave", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await handleInitializePaymentRequest(
      new Request("https://grill-swill.vercel.app/api/payments/initialize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...validPayment, amount: 0.54 }),
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      error: "Flutterwave checkout requires a minimum total of $1.00.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a support reference and correlates unexpected initialization errors", async () => {
    vi.stubEnv("FLW_SECRET_KEY", "FLWSECK-live-unit-test-X");
    vi.stubEnv("PUBLIC_SITE_URL", "https://grill-swill.vercel.app");
    const databaseMock = vi
      .spyOn(mongodb, "getMongoDatabase")
      .mockRejectedValue(new Error("Database unavailable"));
    const logMock = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await handleInitializePaymentRequest(
      new Request("https://grill-swill.vercel.app/api/payments/initialize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validPayment),
      }),
    );
    const payload = await response.json();

    expect(response.status).toBe(500);
    expect(payload).toMatchObject({
      ok: false,
      code: "initialization_unknown",
    });
    expect(payload.error).toContain("Don't retry yet");
    const diagnosticId = payload.error.match(/[0-9a-f-]{36}/)?.[0];
    expect(diagnosticId).toMatch(/^[0-9a-f-]{36}$/);
    expect(logMock).toHaveBeenCalledWith(
      "Flutterwave initialization failed",
      expect.objectContaining({
        diagnosticId,
        requestId: validPayment.requestId,
        attemptRequestId: validPayment.attemptRequestId,
        error: expect.any(Error),
      }),
    );
    expect(databaseMock).toHaveBeenCalledOnce();
  });

  it.each([
    { label: "missing", secretKey: undefined, code: "missing_secret_key" },
    { label: "public", secretKey: "FLWPUBK-live-unit-test-X", code: "invalid_secret_key" },
  ])("reports a $label secret key before creating an order", async ({ secretKey, code }) => {
    vi.stubEnv("FLW_SECRET_KEY", secretKey);
    vi.stubEnv("PUBLIC_SITE_URL", "https://grill-swill.vercel.app");
    vi.stubGlobal("fetch", vi.fn());
    const databaseMock = vi
      .spyOn(mongodb, "getMongoDatabase")
      .mockRejectedValue(
        new Error("Checkout must validate configuration before accessing orders."),
      );
    const logMock = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await handleInitializePaymentRequest(
      new Request("https://grill-swill.vercel.app/api/payments/initialize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validPayment),
      }),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: "Flutterwave checkout is not configured yet.",
      code,
    });
    expect(databaseMock).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(logMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        code,
        credentialMode: secretKey ? "invalid" : "unconfigured",
        deploymentEnvironment: "local",
      }),
    );
    if (secretKey) expect(JSON.stringify(logMock.mock.calls)).not.toContain(secretKey);
  });

  it.each([
    { label: "missing", publicSiteUrl: undefined, code: "missing_public_site_url" },
    {
      label: "malformed",
      publicSiteUrl: "grill-swill.vercel.app",
      code: "invalid_public_site_url",
    },
    {
      label: "insecure",
      publicSiteUrl: "http://grill-swill.vercel.app",
      code: "invalid_public_site_url",
    },
  ])(
    "reports a $label redirect origin before creating an order",
    async ({ publicSiteUrl, code }) => {
      vi.stubEnv("FLW_SECRET_KEY", "FLWSECK-live-unit-test-X");
      vi.stubEnv("PUBLIC_SITE_URL", publicSiteUrl);
      vi.stubEnv("APP_URL", undefined);
      vi.stubEnv("VERCEL", "1");
      vi.stubGlobal("fetch", vi.fn());
      const databaseMock = vi
        .spyOn(mongodb, "getMongoDatabase")
        .mockRejectedValue(
          new Error("Checkout must validate redirect configuration before accessing orders."),
        );
      vi.spyOn(console, "error").mockImplementation(() => undefined);

      const response = await handleInitializePaymentRequest(
        new Request("https://grill-swill.vercel.app/api/payments/initialize", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://grill-swill.vercel.app",
          },
          body: JSON.stringify(validPayment),
        }),
      );

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({ ok: false, code });
      expect(databaseMock).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});

describe("Flutterwave webhook verification", () => {
  it("compares verif-hash using the configured secret", () => {
    vi.stubEnv("FLW_SECRET_HASH", "test-webhook-secret");

    expect(verifyFlutterwaveWebhookHash("test-webhook-secret")).toBe(true);
    expect(verifyFlutterwaveWebhookHash("wrong-secret")).toBe(false);
    expect(verifyFlutterwaveWebhookHash(null)).toBe(false);
  });

  it("deduplicates retries without suppressing later status transitions", () => {
    const failed = flutterwaveWebhookEventId({
      eventType: "charge.completed",
      transactionId: "12345",
      transactionStatus: "failed",
    });
    const successful = flutterwaveWebhookEventId({
      eventType: "charge.completed",
      transactionId: "12345",
      transactionStatus: "successful",
    });

    expect(failed).toBe("charge.completed:12345:failed");
    expect(successful).not.toBe(failed);
  });
});

describe("Flutterwave credential mode diagnostics", () => {
  it.each([
    ["test", "FLWSECK_TEST-unit-test-X"],
    ["live", "FLWSECK-live-unit-test-X"],
    ["invalid", "FLWPUBK_TEST-unit-test-X"],
    ["unconfigured", undefined],
  ] as const)("reports %s without exposing the configured key", (mode, secretKey) => {
    vi.stubEnv("FLW_SECRET_KEY", secretKey);

    expect(flutterwaveCredentialMode()).toBe(mode);
  });
});

describe("Flutterwave decline classification", () => {
  it.each([
    ["You've exceeded the failed attempt limit on this card", "card_velocity"],
    ["Restricted card", "restricted_card"],
    ["Suspected fraud", "suspected_fraud"],
    ["Security violation", "security_violation"],
    ["Stolen card", "stolen_card"],
    ["Expired card", "expired_card"],
    ["Invalid card number", "invalid_card"],
    ["Insufficient funds", "insufficient_funds"],
    ["3-D Secure authentication failed", "authentication_failed"],
    ["Declined by issuer", "issuer_declined"],
  ] as const)("classifies %s without retrying it", (response, expectedCategory) => {
    const category = classifyFlutterwaveFailure({
      status: "failed",
      processor_response: response,
    });

    expect(category).toBe(expectedCategory);
    expect(paymentFailureSource(category)).toBe(
      [
        "card_velocity",
        "restricted_card",
        "suspected_fraud",
        "security_violation",
        "stolen_card",
      ].includes(category)
        ? "flutterwave_risk"
        : ["expired_card", "invalid_card", "insufficient_funds", "issuer_declined"].includes(
              category,
            )
          ? "issuer"
          : "processor",
    );
  });

  it("captures only safe card metadata and redacts processor response secrets", () => {
    const outcome = paymentOutcome({
      id: 12345,
      tx_ref: paymentOrder.payment_reference,
      amount: 42.5,
      currency: "USD",
      status: "failed",
      payment_type: "card",
      processor_response: "Attempt 4111111111111111 CVV: 123",
      card: {
        last_4digits: "4242",
        issuer_country: "US",
        type: "visa",
      },
    });

    expect(outcome).toMatchObject({
      cardIssuerCountry: "US",
      cardNetwork: "visa",
      processorResponseMessage: "Attempt [redacted] [redacted]",
    });
    expect(outcome).not.toHaveProperty("cardNumber");
    expect(outcome).not.toHaveProperty("cvv");
  });
});

describe("Flutterwave hosted payment options", () => {
  it("defaults to card and offers only configured hosted checkout options", async () => {
    vi.stubEnv("FLW_SECRET_KEY", "FLWSECK_TEST-unit-test-X");
    vi.stubEnv("PUBLIC_SITE_URL", "https://grill-swill.vercel.app");
    expect(flutterwavePaymentOptions()).toBe("card");
    vi.stubEnv("FLW_PAYMENT_OPTIONS", "card,banktransfer");
    expect(flutterwavePaymentOptions()).toBe("card,banktransfer");
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        status: "success",
        data: { link: "https://checkout.flutterwave.com/v3/hosted/pay/flwlnk-options" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await createFlutterwaveCheckout(paymentOrder);

    const [, requestInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(requestInit.body))).toMatchObject({
      payment_options: "card,banktransfer",
      configurations: {
        session_duration: 30,
        max_retry_attempt: 1,
      },
    });
  });

  it("rejects malformed hosted option configuration before contacting Flutterwave", async () => {
    vi.stubEnv("FLW_SECRET_KEY", "FLWSECK_TEST-unit-test-X");
    vi.stubEnv("PUBLIC_SITE_URL", "https://grill-swill.vercel.app");
    vi.stubEnv("FLW_PAYMENT_OPTIONS", "card,https://attacker.example");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(createFlutterwaveCheckout(paymentOrder)).rejects.toMatchObject({
      code: "invalid_payment_options",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Flutterwave Standard checkout", () => {
  it.each([
    { mode: "test", secretKey: "FLWSECK_TEST-unit-test-X" },
    { mode: "live", secretKey: "FLWSECK-live-unit-test-X" },
    { mode: "live with surrounding whitespace", secretKey: "  FLWSECK-live-unit-test-X\n" },
  ])("creates an official hosted checkout with $mode credentials", async ({ secretKey }) => {
    vi.stubEnv("FLW_SECRET_KEY", secretKey);
    vi.stubEnv("PUBLIC_SITE_URL", "https://grill-swill.vercel.app");
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        status: "success",
        message: "Hosted Link",
        data: {
          link: "https://checkout.flutterwave.com/v3/hosted/pay/flwlnk-test-123",
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const checkout = await createFlutterwaveCheckout(paymentOrder);

    expect(checkout.checkoutUrl).toBe(
      "https://checkout.flutterwave.com/v3/hosted/pay/flwlnk-test-123",
    );
    expect(fetchMock).toHaveBeenCalledOnce();
    const [requestUrl, requestInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(requestUrl).toBe("https://api.flutterwave.com/v3/payments");
    expect(new Headers(requestInit.headers).get("authorization")).toBe(
      `Bearer ${secretKey.trim()}`,
    );
    const body = JSON.parse(String(requestInit.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      tx_ref: paymentOrder.payment_reference,
      amount: "42.50",
      currency: "USD",
      redirect_url: `https://grill-swill.vercel.app/api/payments/verify?order_id=${paymentOrder.id}`,
      payment_options: "card",
      configurations: {
        session_duration: 30,
        max_retry_attempt: 1,
      },
      customer: {
        email: "pat@example.com",
        name: "Pat Guest",
        phonenumber: "+1 512 555 0100",
      },
    });
    expect(body.configurations).toEqual({
      session_duration: 30,
      max_retry_attempt: 1,
    });
  });

  it.each([
    {
      label: "phone number",
      order: { ...paymentOrder, customer_phone: "" },
      invalidField: "customer.phonenumber",
    },
    {
      label: "email",
      order: { ...paymentOrder, customer_email: "" },
      invalidField: "customer.email",
    },
    {
      label: "transaction reference",
      order: { ...paymentOrder, payment_reference: "" },
      invalidField: "tx_ref",
    },
    {
      label: "sub-minimum amount",
      order: { ...paymentOrder, total_cents: 54 },
      invalidField: "amount",
    },
  ])(
    "rejects a missing or invalid $label before contacting Flutterwave",
    async ({ order, invalidField }) => {
      vi.stubEnv("FLW_SECRET_KEY", "FLWSECK_TEST-unit-test-X");
      vi.stubEnv("PUBLIC_SITE_URL", "https://grillandswill.vercel.app");
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      await expect(createFlutterwaveCheckout(order)).rejects.toMatchObject({
        name: "PaymentConfigurationError",
        code: "invalid_checkout_data",
        invalidFields: [invalidField],
      });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("rejects provider failures and unexpected development checkout domains", async () => {
    vi.stubEnv("FLW_SECRET_KEY", "FLWSECK_TEST-unit-test-X");
    vi.stubEnv("PUBLIC_SITE_URL", "https://grill-swill.vercel.app");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        Response.json(
          { status: "error", message: "Invalid authorization", data: null },
          {
            status: 401,
          },
        ),
      ),
    );
    await expect(createFlutterwaveCheckout(paymentOrder)).rejects.toMatchObject({
      code: "provider_rejected",
      providerStatus: 401,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        Response.json({
          status: "success",
          data: { link: "https://dev-flutterwave.com/pay/test" },
        }),
      ),
    );
    await expect(createFlutterwaveCheckout(paymentOrder)).rejects.toMatchObject({
      code: "unexpected_checkout_url",
    });
  });

  it.each([
    { label: "missing", secretKey: undefined, code: "missing_secret_key" },
    { label: "blank", secretKey: "  ", code: "missing_secret_key" },
    { label: "public", secretKey: "FLWPUBK_TEST-unit-test-X", code: "invalid_secret_key" },
    { label: "unrecognized", secretKey: "not-a-flutterwave-key", code: "invalid_secret_key" },
    { label: "quoted", secretKey: '"FLWSECK-live-unit-test-X"', code: "invalid_secret_key" },
    {
      label: "trailing-quote",
      secretKey: 'FLWSECK-live-unit-test-X"',
      code: "invalid_secret_key",
    },
    { label: "empty", secretKey: "FLWSECK-", code: "invalid_secret_key" },
    { label: "internal-whitespace", secretKey: "FLWSECK-live key-X", code: "invalid_secret_key" },
    {
      label: "Bearer-prefixed",
      secretKey: "Bearer FLWSECK-live-unit-test-X",
      code: "invalid_secret_key",
    },
  ])("rejects $label credentials before contacting Flutterwave", async ({ secretKey, code }) => {
    vi.stubEnv("FLW_SECRET_KEY", secretKey);
    vi.stubEnv("PUBLIC_SITE_URL", "https://grill-swill.vercel.app");
    vi.stubGlobal("fetch", vi.fn());

    await expect(createFlutterwaveCheckout(paymentOrder)).rejects.toMatchObject({
      name: "PaymentConfigurationError",
      code,
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Flutterwave URL validation", () => {
  it("accepts the documented checkout host and secure production origins", () => {
    expect(
      validateFlutterwaveCheckoutUrl(
        "https://checkout.flutterwave.com/v3/hosted/pay/flwlnk-test-123",
      ),
    ).toBe("https://checkout.flutterwave.com/v3/hosted/pay/flwlnk-test-123");
    expect(validatePublicSiteUrl("https://grill-swill.vercel.app/checkout")).toBe(
      "https://grill-swill.vercel.app",
    );
    expect(validatePublicSiteUrl("http://localhost:3000")).toBe("http://localhost:3000");
  });

  it("rejects insecure origins and lookalike checkout hosts", () => {
    expect(() => validatePublicSiteUrl("http://grill-swill.vercel.app")).toThrow(
      PaymentConfigurationError,
    );
    expect(() =>
      validateFlutterwaveCheckoutUrl(
        "https://checkout.flutterwave.com.evil.example/v3/hosted/pay/test",
      ),
    ).toThrow(PaymentProviderError);
  });
});

describe("Flutterwave transaction verification", () => {
  const successfulTransaction = {
    id: 12345,
    tx_ref: paymentOrder.payment_reference,
    amount: 42.5,
    currency: "usd",
    status: "successful",
    payment_type: "card",
    customer: { email: "PAT@example.com" },
    meta: { order_id: paymentOrder.id, order_number: paymentOrder.order_number },
    card: { last_4digits: "4242" },
  };

  it("matches ID, reference, exact amount, currency, customer and order metadata", () => {
    expect(
      assertFlutterwaveTransactionMatchesOrder(successfulTransaction, paymentOrder, "12345"),
    ).toMatchObject({
      status: "paid",
      providerReference: paymentOrder.payment_reference,
      amountCents: 4250,
      currency: "USD",
      transactionId: "12345",
      last4: "4242",
    });
  });

  it("rejects amount and customer mismatches", () => {
    expect(() =>
      assertFlutterwaveTransactionMatchesOrder(
        { ...successfulTransaction, amount: 41.5 },
        paymentOrder,
        "12345",
      ),
    ).toThrow(PaymentVerificationError);
    expect(() =>
      assertFlutterwaveTransactionMatchesOrder(
        { ...successfulTransaction, customer: { email: "someone@example.com" } },
        paymentOrder,
        "12345",
      ),
    ).toThrow("customer did not match");
  });

  it("preserves pending and treats abandoned payments as cancelled", () => {
    expect(paymentOutcome({ ...successfulTransaction, status: "pending" }).status).toBe("pending");
    expect(paymentOutcome({ ...successfulTransaction, status: "abandoned" }).status).toBe(
      "cancelled",
    );
    expect(callbackPaymentStatus("processing")).toBe("pending");
    expect(callbackPaymentStatus("abandoned")).toBe("cancelled");
    expect(callbackPaymentStatus("failed")).toBe("failed");
    expect(callbackPaymentStatus("successful")).toBeNull();
  });

  it("rechecks a known transaction before blocking a processing checkout", async () => {
    vi.stubEnv("FLW_SECRET_KEY", "FLWSECK-live-unit-test-X");
    vi.stubEnv("PUBLIC_SITE_URL", "https://grill-swill.vercel.app");
    const order: OrderDocument = {
      ...paymentOrder,
      guest_id: validPayment.guestId,
      checkout_request_id: validPayment.requestId,
      payment_status: "processing",
      payment_checkout_url: "https://checkout.flutterwave.com/v3/hosted/pay/test",
      payment_expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    const attempt = {
      id: "attempt",
      provider: "flutterwave",
      order_id: order.id,
      reference: order.payment_reference,
      request_ids: [validPayment.attemptRequestId],
      transaction_id: "12345",
      amount_cents: order.total_cents,
      currency: "USD",
      expected_amount_cents: order.total_cents,
      expected_currency: "USD",
      payment_method: "Flutterwave hosted checkout",
      status: "unknown",
      created_at: order.created_at,
      updated_at: order.updated_at,
    };
    mockPaymentReconciliationDatabase(order, attempt);
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      Response.json({
        status: "success",
        data: {
          id: "12345",
          tx_ref: order.payment_reference,
          status: "pending",
          amount: 42.5,
          currency: "USD",
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(initializeFlutterwavePayment(validPayment)).resolves.toMatchObject({
      link: order.payment_checkout_url,
      reused: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/transactions/12345/verify");
    expect(order.payment_status).toBe("pending");
  });

  it("discovers a transaction by tx_ref when the initialization response was lost", async () => {
    vi.stubEnv("FLW_SECRET_KEY", "FLWSECK-live-unit-test-X");
    vi.stubEnv("PUBLIC_SITE_URL", "https://grill-swill.vercel.app");
    const order: OrderDocument = {
      ...paymentOrder,
      guest_id: validPayment.guestId,
      checkout_request_id: validPayment.requestId,
      payment_status: "processing",
      payment_updated_at: new Date().toISOString(),
      payment_checkout_url: "https://checkout.flutterwave.com/v3/hosted/pay/test",
      payment_expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    const attempt = {
      id: "attempt",
      provider: "flutterwave",
      order_id: order.id,
      reference: order.payment_reference,
      request_ids: [validPayment.attemptRequestId],
      amount_cents: order.total_cents,
      currency: "USD",
      expected_amount_cents: order.total_cents,
      expected_currency: "USD",
      payment_method: "Flutterwave hosted checkout",
      status: "unknown",
      created_at: order.created_at,
      updated_at: order.updated_at,
    };
    mockPaymentReconciliationDatabase(order, attempt);
    const fetchMock = vi
      .fn(async (_input: RequestInfo | URL) => Response.json({ status: "success", data: [] }))
      .mockResolvedValueOnce(
        Response.json({
          status: "success",
          data: [{ id: "12345", tx_ref: order.payment_reference }],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          status: "success",
          data: {
            id: "12345",
            tx_ref: order.payment_reference,
            status: "pending",
            amount: 42.5,
            currency: "USD",
          },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(initializeFlutterwavePayment(validPayment)).resolves.toMatchObject({
      link: order.payment_checkout_url,
      reused: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const lookupFrom = new Date(Date.parse(order.payment_updated_at ?? "") - 24 * 60 * 60_000)
      .toISOString()
      .slice(0, 10);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(`/transactions?from=${lookupFrom}`);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(`tx_ref=${order.payment_reference}`);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/transactions/12345/verify");
    expect(order.payment_status).toBe("pending");
  });

  it("releases an expired processing attempt only after Flutterwave confirms no transaction", async () => {
    vi.stubEnv("FLW_SECRET_KEY", "FLWSECK-live-unit-test-X");
    vi.stubEnv("PUBLIC_SITE_URL", "https://grill-swill.vercel.app");
    const oldTimestamp = new Date(Date.now() - 61 * 60_000).toISOString();
    const order: OrderDocument = {
      ...paymentOrder,
      guest_id: validPayment.guestId,
      checkout_request_id: validPayment.requestId,
      payment_status: "processing",
      payment_updated_at: oldTimestamp,
      updated_at: oldTimestamp,
    };
    const attempt = {
      id: "attempt",
      provider: "flutterwave",
      order_id: order.id,
      reference: order.payment_reference,
      request_ids: [validPayment.attemptRequestId],
      amount_cents: order.total_cents,
      currency: "USD",
      expected_amount_cents: order.total_cents,
      expected_currency: "USD",
      payment_method: "Flutterwave hosted checkout",
      status: "unknown",
      created_at: oldTimestamp,
      updated_at: oldTimestamp,
    };
    mockPaymentReconciliationDatabase(order, attempt);
    const fetchMock = vi.fn(async () => Response.json({ status: "success", data: [] }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(initializeFlutterwavePayment(validPayment)).rejects.toMatchObject({
      code: "new_attempt_required",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(order.payment_status).toBe("failed");
    expect(order.payment_failure_code).toBe("initialization_transaction_not_found");
    expect(attempt.status).toBe("failed");
  });

  it("keeps a recent processing attempt blocked when the provider has not listed a transaction yet", async () => {
    vi.stubEnv("FLW_SECRET_KEY", "FLWSECK-live-unit-test-X");
    vi.stubEnv("PUBLIC_SITE_URL", "https://grill-swill.vercel.app");
    const recentTimestamp = new Date(Date.now() - 59 * 60_000).toISOString();
    const order: OrderDocument = {
      ...paymentOrder,
      guest_id: validPayment.guestId,
      checkout_request_id: validPayment.requestId,
      payment_status: "processing",
      payment_updated_at: recentTimestamp,
      updated_at: recentTimestamp,
    };
    const attempt = {
      id: "attempt",
      provider: "flutterwave",
      order_id: order.id,
      reference: order.payment_reference,
      request_ids: [validPayment.attemptRequestId],
      amount_cents: order.total_cents,
      currency: "USD",
      expected_amount_cents: order.total_cents,
      expected_currency: "USD",
      payment_method: "Flutterwave hosted checkout",
      status: "unknown",
      created_at: recentTimestamp,
      updated_at: recentTimestamp,
    };
    mockPaymentReconciliationDatabase(order, attempt);
    const fetchMock = vi.fn(async () => Response.json({ status: "success", data: [] }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(initializeFlutterwavePayment(validPayment)).rejects.toMatchObject({
      message:
        "We couldn't confirm the previous payment attempt. Don't retry yet; wait for confirmation or contact support.",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(order.payment_status).toBe("processing");
    expect(attempt.status).toBe("unknown");
  });
});
