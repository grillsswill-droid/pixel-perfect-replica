import { z } from "zod";

export const paymentProviderSchema = z.enum([
  "stripe",
  "paypal",
  "flutterwave",
  "paystack",
  "squad",
]);
export type PaymentProvider = z.infer<typeof paymentProviderSchema>;
export const MINIMUM_FLUTTERWAVE_PAYMENT_CENTS = 100;

export const paymentFailureCategorySchema = z.enum([
  "card_velocity",
  "restricted_card",
  "suspected_fraud",
  "security_violation",
  "stolen_card",
  "expired_card",
  "invalid_card",
  "insufficient_funds",
  "authentication_failed",
  "issuer_declined",
  "processor_declined",
  "flutterwave_risk",
  "customer_cancelled",
  "network_error",
  "initialization_error",
  "verification_mismatch",
  "unknown",
]);
export type PaymentFailureCategory = z.infer<typeof paymentFailureCategorySchema>;
export type PaymentFailureSource = "issuer" | "processor" | "flutterwave_risk" | "unknown";

export function customerPaymentFailureMessage(category: PaymentFailureCategory): string {
  switch (category) {
    case "card_velocity":
    case "restricted_card":
    case "suspected_fraud":
    case "security_violation":
    case "stolen_card":
    case "flutterwave_risk":
      return "Your card or payment provider has temporarily restricted this payment after repeated or unusual activity. Do not retry this card right now. Contact your card issuer and retry only after they confirm the restriction is lifted, or choose another eligible payment method.";
    case "expired_card":
    case "invalid_card":
      return "Your card issuer couldn't validate this card. Check the card details with your issuer or choose another eligible payment method.";
    case "insufficient_funds":
      return "Your bank declined this payment because the available balance may be insufficient. Check with your bank or choose another eligible payment method.";
    case "authentication_failed":
      return "Your bank's card authentication wasn't completed. Complete the bank's verification step or choose another eligible payment method.";
    case "customer_cancelled":
      return "This payment was cancelled. You can resume the same order or choose another eligible payment method.";
    case "issuer_declined":
      return "Your bank was unable to approve this payment. International online purchases may be restricted by your card issuer. Contact your bank or try another eligible payment method. Repeated attempts with this card may be temporarily restricted.";
    case "processor_declined":
      return "The payment processor couldn't complete this payment. Don't retry if your account shows a charge; contact your bank or store support first.";
    case "initialization_error":
      return "We couldn't start the payment securely. No card details were entered here. Please wait a moment or contact store support before trying again.";
    case "verification_mismatch":
    case "network_error":
    case "unknown":
      return "We couldn't confirm this payment yet. Don't retry yet—your payment may still be processing. Wait for confirmation or contact store support.";
  }
}

export const paymentStatusSchema = z.enum([
  "not_charged",
  "pending",
  "processing",
  "paid",
  "failed",
  "cancelled",
  "partially_refunded",
  "refunded",
]);
export type PaymentStatus = z.infer<typeof paymentStatusSchema>;

export interface PublicPaymentProvider {
  id: PaymentProvider;
  label: string;
  description: string;
  available: boolean;
  testMode: boolean;
}

export interface ProviderCheckout {
  provider: PaymentProvider;
  reference: string;
  checkoutUrl: string;
  expiresAt?: string;
}

export interface ProviderPaymentOutcome {
  provider: PaymentProvider;
  providerReference: string;
  status: Extract<PaymentStatus, "pending" | "processing" | "paid" | "failed" | "cancelled">;
  amountCents?: number;
  currency?: string;
  transactionId?: string;
  paymentMethod?: string;
  last4?: string;
  failureCode?: string;
  cardIssuerCountry?: string;
  cardNetwork?: string;
  providerStatus?: string;
  processorResponseCode?: string;
  processorResponseMessage?: string;
}

export interface PaymentGatewayAdapter<TCheckoutInput, TVerification> {
  readonly provider: PaymentProvider;
  createCheckout(input: TCheckoutInput): Promise<ProviderCheckout>;
  verify(transactionId: string): Promise<TVerification>;
  normalize(verification: TVerification): ProviderPaymentOutcome;
}

export interface PaymentAttemptDiagnostic {
  id: string;
  provider: PaymentProvider;
  order_id: string;
  reference: string;
  request_ids?: string[];
  transaction_id?: string;
  amount_cents: number;
  currency: string;
  expected_amount_cents: number;
  expected_currency: string;
  payment_method: string;
  status: "initializing" | "pending" | "processing" | "paid" | "failed" | "cancelled" | "unknown";
  provider_status?: string;
  processor_response_code?: string;
  processor_response_message?: string;
  card_issuer_country?: string;
  card_network?: string;
  failure_category?: PaymentFailureCategory;
  failure_source?: PaymentFailureSource;
  created_at: string;
  updated_at: string;
}

export interface PaymentTransactionDiagnostic extends Omit<
  PaymentAttemptDiagnostic,
  "request_ids" | "transaction_id"
> {
  transaction_id: string;
}

export interface ProviderRefundOutcome {
  provider: PaymentProvider;
  refundId: string;
  amountCents: number;
  status: "pending" | "succeeded" | "failed";
}

export type PaymentConfigurationErrorCode =
  | "missing_secret_key"
  | "invalid_secret_key"
  | "missing_secret_hash"
  | "invalid_payment_options"
  | "invalid_checkout_data"
  | "missing_public_site_url"
  | "invalid_public_site_url"
  | "payment_configuration_error";

export class PaymentConfigurationError extends Error {
  override name = "PaymentConfigurationError";

  constructor(
    message: string,
    readonly code: PaymentConfigurationErrorCode = "payment_configuration_error",
    readonly invalidFields: readonly string[] = [],
  ) {
    super(message);
  }
}

export class PaymentVerificationError extends Error {
  override name = "PaymentVerificationError";
}

export function decimalToCents(value: string | number): number {
  const normalized = typeof value === "number" ? value.toFixed(2) : value.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
    throw new PaymentVerificationError("The provider returned an invalid payment amount.");
  }
  const [whole = "0", fraction = ""] = normalized.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

export function centsToDecimal(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new PaymentVerificationError("Payment amounts must be non-negative integer cents.");
  }
  return (cents / 100).toFixed(2);
}

export function normalizedCurrency(value: string | null | undefined): string {
  return value?.trim().toUpperCase() ?? "";
}
