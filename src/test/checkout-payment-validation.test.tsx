import { QueryClient, QueryClientProvider, queryOptions } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AnchorHTMLAttributes, ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const search = vi.hoisted(() => ({
  payment: undefined as string | undefined,
  reason: undefined as string | undefined,
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  createFileRoute: () => (options: { component: ComponentType }) => ({
    options,
    useSearch: () => search,
  }),
}));
vi.mock("@/lib/admin.functions", () => ({
  getCheckoutConfiguration: async () => ({ tickerMessages: [] }),
}));
vi.mock("@/lib/cart.functions", () => ({
  getCart: async () => null,
  saveCart: async () => ({ ok: true }),
}));
vi.mock("@/hooks/use-guest", () => ({
  useGuestId: () => "00000000-0000-4000-8000-000000000001",
}));
vi.mock("@/lib/order-queries", () => ({
  guestRewardsQuery: () =>
    queryOptions({ queryKey: ["guest-rewards"], queryFn: async () => ({ points: 0 }) }),
}));

import { CartProvider } from "@/hooks/use-cart";
import type { CartLine } from "@/lib/menu-types";
import { Route as checkoutRoute } from "@/routes/checkout";

const CheckoutPage = checkoutRoute.options.component as ComponentType;
const line: CartLine = {
  key: "test-burger",
  itemId: "00000000-0000-4000-8000-000000000002",
  slug: "test-burger",
  category: "burgers",
  name: "Test burger",
  imageKey: "burger",
  quantity: 1,
  selections: {},
  removed: [],
  note: "",
  unitPriceCents: 1000,
  summary: [],
};
let client: QueryClient;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  search.payment = undefined;
  search.reason = undefined;
  const domWindow = (globalThis as typeof globalThis & { jsdom: { window: Window } }).jsdom.window;
  vi.stubGlobal("localStorage", domWindow.localStorage);
  vi.stubGlobal("sessionStorage", domWindow.sessionStorage);
  vi.stubGlobal("crypto", { randomUUID: () => "00000000-0000-4000-8000-000000000003" });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => callback(0));
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem(
    "grill-swill-cart-v1",
    JSON.stringify({ lines: [line], fulfillment: "delivery", storeId: null }),
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["stores"], []);
  fetchMock = vi.fn(async () =>
    Response.json({ ok: false, error: "Payment failed" }, { status: 502 }),
  );
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  client.clear();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function showCheckout() {
  return render(
    <QueryClientProvider client={client}>
      <CartProvider>
        <CheckoutPage />
      </CartProvider>
    </QueryClientProvider>,
  );
}

async function openDetails() {
  showCheckout();
  const next = await screen.findByRole("button", { name: "Continue" });
  await waitFor(() => expect(next).toBeEnabled());
  fireEvent.click(next);
  await screen.findByRole("heading", { name: "Where should we bring it?" });
}

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function fillValidDetails() {
  change("Full name", "Pat Customer");
  change("Phone", "+1 512 555 0100");
  change("Email", "pat@example.com");
  change("Street address", "123 Main Street");
  change("City", "Austin");
  change("State", "TX");
  change("ZIP", "78701");
}

async function openValidPayment() {
  await openDetails();
  fillValidDetails();
  fireEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
  await screen.findByRole("heading", { name: "Payment" });
}

describe("Checkout payment validation", () => {
  it("blocks checkout totals below Flutterwave's $1 minimum", async () => {
    window.localStorage.setItem(
      "grill-swill-cart-v1",
      JSON.stringify({
        lines: [{ ...line, unitPriceCents: 50 }],
        fulfillment: "delivery",
        storeId: null,
      }),
    );
    client.setQueryData(["checkout-configuration"], {
      tickerMessages: [],
      deliveryFeeCents: 0,
      freeDeliveryThresholdCents: 3500,
    });

    await openDetails();
    fillValidDetails();
    fireEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
    await screen.findByRole("heading", { name: "Payment" });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Flutterwave checkout requires a minimum total of $1.00.",
    );
    const submit = screen.getByRole("button", { name: /Continue to Flutterwave/ });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows specific inline guidance and focuses the first invalid detail", async () => {
    await openDetails();
    fireEvent.click(screen.getByRole("button", { name: "Continue to payment" }));

    const email = screen.getByLabelText("Email");
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(email).toHaveAccessibleDescription(
      "Enter your email address so Flutterwave can send your receipt.",
    );
    await waitFor(() => expect(email).toHaveFocus());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("summarizes missing details on payment and takes the customer to the field to fix", async () => {
    search.payment = "failed";
    showCheckout();
    const submit = await screen.findByRole("button", { name: /Choose another payment option/ });
    fireEvent.click(submit);

    const summary = await screen.findByRole("alert", { name: "Check your details" });
    expect(summary).toHaveTextContent("Fix these items before continuing to payment.");
    fireEvent.click(screen.getByRole("button", { name: "Fix Email address" }));

    const email = await screen.findByLabelText("Email");
    await waitFor(() => expect(email).toHaveFocus(), { timeout: 1000 });
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps a rejected email to an actionable payment error without clearing other details", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ ok: false, error: "Invalid email" }, { status: 400 }),
    );
    await openValidPayment();
    fireEvent.click(screen.getByRole("button", { name: /Continue to Flutterwave/ }));

    const summary = await screen.findByRole("alert", { name: "Check your details" });
    expect(summary).toHaveTextContent("Enter a complete email address, like name@example.com.");
    fireEvent.click(screen.getByRole("button", { name: "Fix Email address" }));
    expect(await screen.findByLabelText("Full name")).toHaveValue("Pat Customer");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("clears an invalid saved checkout request and shows the server field diagnostics", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        {
          ok: false,
          error: "We couldn't validate the saved order details. Please refresh and try again.",
          code: "invalid_checkout_data",
          fields: ["customer.phonenumber"],
        },
        { status: 500 },
      ),
    );
    await openValidPayment();
    window.sessionStorage.setItem(
      "grill-swill-checkout-request-v1",
      "00000000-0000-4000-8000-000000000004",
    );
    fireEvent.click(screen.getByRole("button", { name: /Continue to Flutterwave/ }));

    const summary = await screen.findByRole("alert", { name: "Check your details" });
    expect(summary).toHaveTextContent("Phone number");
    expect(summary).toHaveTextContent("Enter a valid phone number");
    expect(window.sessionStorage.getItem("grill-swill-checkout-request-v1")).toBeNull();
    expect(window.sessionStorage.getItem("grill-swill-checkout-attempt-v1")).toBeNull();
  });

  it("rotates the attempt key only after the server confirms the prior attempt is terminal", async () => {
    const checkoutRequestId = "00000000-0000-4000-8000-000000000004";
    const previousAttemptId = "00000000-0000-4000-8000-000000000005";
    window.sessionStorage.setItem("grill-swill-checkout-request-v1", checkoutRequestId);
    window.sessionStorage.setItem("grill-swill-checkout-attempt-v1", previousAttemptId);
    vi.spyOn(window.crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000006");
    fetchMock.mockResolvedValueOnce(
      Response.json(
        {
          ok: false,
          error: "This payment attempt has finished. Submit again to start a new payment attempt.",
          code: "new_attempt_required",
        },
        { status: 409 },
      ),
    );
    await openValidPayment();
    fireEvent.click(screen.getByRole("button", { name: /Continue to Flutterwave/ }));

    await screen.findByText(/This payment attempt has finished/);
    const requestBody = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as {
      attemptRequestId: string;
    };
    expect(requestBody.attemptRequestId).toBe(previousAttemptId);
    expect(window.sessionStorage.getItem("grill-swill-checkout-attempt-v1")).toBe(
      "00000000-0000-4000-8000-000000000006",
    );
    expect(window.sessionStorage.getItem("grill-swill-checkout-request-v1")).toBeTruthy();
  });

  it("shows the previous-attempt verification warning for verification errors", async () => {
    search.payment = "verification_error";
    showCheckout();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't confirm the previous payment attempt.",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Don't retry yet; wait for confirmation or contact support.",
    );
    expect(screen.getByRole("button", { name: /Check previous payment/ })).toBeEnabled();
  });

  it("shows restricted-card guidance without discarding the unpaid-order reference", async () => {
    const requestId = "00000000-0000-4000-8000-000000000004";
    window.sessionStorage.setItem("grill-swill-checkout-request-v1", requestId);
    search.payment = "failed";
    search.reason = "card_velocity";
    showCheckout();

    expect(await screen.findByRole("alert")).toHaveTextContent("Do not retry this card right now.");
    expect(screen.getByRole("link", { name: "Contact store support" })).toHaveAttribute(
      "href",
      "/support",
    );
    expect(window.sessionStorage.getItem("grill-swill-checkout-request-v1")).toBe(requestId);
    expect(
      await screen.findByRole("button", { name: /Choose another payment option/ }),
    ).toBeEnabled();
  });

  it("blocks duplicate Pay clicks while checkout initialization is in flight", async () => {
    fetchMock.mockReturnValueOnce(new Promise<Response>(() => undefined));
    await openValidPayment();
    const submit = screen.getByRole("button", { name: /Continue to Flutterwave/ });

    fireEvent.click(submit);
    fireEvent.click(submit);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(submit).toBeDisabled();
  });

  it("does not claim no charge after a checkout network failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    fetchMock.mockRejectedValueOnce(new TypeError("network failure"));
    await openValidPayment();
    fireEvent.click(screen.getByRole("button", { name: /Continue to Flutterwave/ }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Don't submit again yet");
    expect(alert).not.toHaveTextContent("You weren't charged");
  });

  it("connects promo guidance to the promo input", async () => {
    await openValidPayment();
    const promo = screen.getByLabelText("Promo code");
    fireEvent.change(promo, { target: { value: "NOTREAL" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That promo code isn't valid. Check the code or remove it to continue without it.",
    );
    expect(promo).toHaveAttribute("aria-invalid", "true");
    expect(promo).toHaveAttribute("aria-describedby", "checkout-promo-error");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
