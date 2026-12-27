import { createFileRoute } from "@tanstack/react-router";
import { ZodError } from "zod";

import { PaymentConfigurationError } from "../lib/payment-types";
import {
  PaymentProviderError,
  PaymentRequestError,
  flutterwaveCredentialMode,
  initializeFlutterwavePayment,
  initializeFlutterwavePaymentSchema,
  validatePublicSiteUrl,
} from "../lib/payments.server";

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin || origin === new URL(request.url).origin) return true;
  const publicOrigin =
    process.env["PUBLIC_SITE_URL"]?.trim() || process.env["APP_URL"]?.trim() || "";
  if (!publicOrigin) return false;
  try {
    return origin === validatePublicSiteUrl(publicOrigin);
  } catch {
    return false;
  }
}

function providerErrorMessage(error: PaymentProviderError): string {
  switch (error.code) {
    case "network_error":
    case "timeout":
      return "We couldn't confirm whether Flutterwave started this payment. Don't try again yet; wait for confirmation or contact store support.";
    case "provider_rejected": {
      return "Flutterwave couldn't start this payment. If your account shows a charge, don't retry; contact store support.";
    }
    case "invalid_response":
      return "We couldn't confirm whether Flutterwave started this payment. Don't try again yet; wait for confirmation or contact store support.";
    case "missing_checkout_url":
    case "invalid_checkout_url":
    case "unexpected_checkout_url":
      return "We couldn't confirm the payment checkout. Don't start another payment yet; contact store support.";
    default:
      return "Flutterwave couldn't start checkout. Please try again.";
  }
}

function flutterwaveRuntimeDiagnostics() {
  const deploymentEnvironment = process.env["VERCEL_ENV"] ?? "local";
  const credentialMode = flutterwaveCredentialMode();
  const expectedMode =
    deploymentEnvironment === "production"
      ? "live"
      : deploymentEnvironment === "preview"
        ? "test"
        : null;
  return {
    credentialMode,
    deploymentEnvironment,
    credentialModeMismatch: expectedMode !== null && credentialMode !== expectedMode,
  };
}

export async function handleInitializePaymentRequest(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return json({ ok: false, error: "Invalid origin." }, 403);
  if (!request.headers.get("content-type")?.includes("application/json")) {
    return json({ ok: false, error: "Send a JSON request body." }, 415);
  }
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > 128_000) {
    return json({ ok: false, error: "The checkout request is too large." }, 413);
  }

  let requestId: string | undefined;
  let attemptRequestId: string | undefined;
  try {
    const rawBody = await request.text();
    if (rawBody.length > 128_000) {
      return json({ ok: false, error: "The checkout request is too large." }, 413);
    }
    let body: unknown;
    try {
      body = JSON.parse(rawBody) as unknown;
    } catch {
      return json({ ok: false, error: "The request body is not valid JSON." }, 400);
    }
    const input = initializeFlutterwavePaymentSchema.parse(body);
    requestId = input.requestId;
    attemptRequestId = input.attemptRequestId;
    const checkout = await initializeFlutterwavePayment(input);
    return json({ ok: true, ...checkout }, checkout.reused ? 200 : 201);
  } catch (error) {
    if (error instanceof ZodError) {
      console.warn("Flutterwave checkout request validation failed", {
        invalidFields: [
          ...new Set(error.issues.map((issue) => issue.path.map(String).join(".") || "request")),
        ],
      });
      return json(
        { ok: false, error: error.issues[0]?.message ?? "Check your payment details." },
        400,
      );
    }
    if (error instanceof PaymentRequestError) {
      return json(
        { ok: false, error: error.message, ...(error.code ? { code: error.code } : {}) },
        409,
      );
    }
    if (error instanceof PaymentConfigurationError) {
      console.error("Flutterwave checkout configuration error", {
        code: error.code,
        invalidFields: error.invalidFields,
        ...flutterwaveRuntimeDiagnostics(),
      });
      if (error.code === "invalid_checkout_data") {
        return json(
          {
            ok: false,
            error: "We couldn't validate the saved order details. Please refresh and try again.",
            code: error.code,
            fields: error.invalidFields,
          },
          500,
        );
      }
      return json(
        { ok: false, error: "Flutterwave checkout is not configured yet.", code: error.code },
        503,
      );
    }
    if (error instanceof PaymentProviderError) {
      console.error("Flutterwave checkout provider error", {
        code: error.code,
        providerStatus: error.providerStatus,
        message: error.message,
        ...flutterwaveRuntimeDiagnostics(),
        outboundFields: [
          "tx_ref",
          "amount",
          "currency",
          "redirect_url",
          "payment_options",
          "customer.email",
          "customer.name",
          "customer.phonenumber",
          "meta",
        ],
      });
      return json({ ok: false, error: providerErrorMessage(error), code: error.code }, 502);
    }
    const diagnosticId = crypto.randomUUID();
    console.error("Flutterwave initialization failed", {
      diagnosticId,
      requestId,
      attemptRequestId,
      error,
    });
    return json(
      {
        ok: false,
        error: `We couldn't confirm whether payment started. Don't retry yet; contact store support and share reference ${diagnosticId}.`,
        code: "initialization_unknown",
      },
      500,
    );
  }
}

export const Route = createFileRoute("/api/payments/initialize")({
  server: {
    handlers: {
      POST: ({ request }) => handleInitializePaymentRequest(request),
    },
  },
});
