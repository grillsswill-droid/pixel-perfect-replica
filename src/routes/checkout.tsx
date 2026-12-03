import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  ArrowLeft,
  Bike,
  Check,
  ChevronRight,
  CreditCard,
  Gift,
  Lock,
  MapPin,
  Pencil,
  ShoppingBag,
  Store as StoreIcon,
  Tag,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from "react";
import { z } from "zod";

import { Field } from "@/components/site/field";
import { Button } from "@/components/ui/button";
import { useCart } from "@/hooks/use-cart";
import { useGuestId } from "@/hooks/use-guest";
import { useStorefrontLocations } from "@/hooks/use-storefront-locations";
import { getCheckoutConfiguration } from "@/lib/admin.functions";
import { foodImage } from "@/lib/food-images";
import { guestRewardsQuery } from "@/lib/order-queries";
import { deliveryAddressSchema, type DeliveryAddress } from "@/lib/orders.functions";
import {
  DELIVERY_FEE_CENTS,
  FREE_DELIVERY_THRESHOLD_CENTS,
  PROMOS,
  PricingError,
  REDEEM_STEP,
  computeTotals,
  formatMoney,
  type Totals,
} from "@/lib/pricing";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/checkout")({
  validateSearch: z.object({
    payment: z.enum(["pending", "cancelled", "failed", "verification_error"]).optional(),
  }),
  head: () => ({
    meta: [
      { title: "Checkout | Grill & Swill" },
      {
        name: "description",
        content: "Finish your Grill & Swill order. Guest checkout, no account needed.",
      },
      { property: "og:title", content: "Checkout | Grill & Swill" },
      { property: "og:description", content: "Guest checkout for your Grill & Swill order." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: CheckoutPage,
});

const ADDRESS_KEY = "grill-swill-address-v1";
const CONTACT_KEY = "grill-swill-contact-v1";
const CHECKOUT_REQUEST_KEY = "grill-swill-checkout-request-v1";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_PATTERN = /^[\d\s()+.-]{10,20}$/;
const STEPS = ["Where", "Details", "Pay"] as const;

type CheckoutIssue = {
  id: string;
  label: string;
  message: string;
  step: 0 | 1;
  targetId: string;
};

const ADDRESS_FIELD_LABELS: Record<keyof DeliveryAddress, string> = {
  name: "Full name",
  street: "Street address",
  unit: "Apartment or unit",
  city: "City",
  state: "State",
  zip: "ZIP code",
  phone: "Phone number",
  instructions: "Delivery notes",
};

const ADDRESS_ERROR_MESSAGES: Record<keyof DeliveryAddress, string> = {
  name: "Enter the recipient's full name (2–80 characters).",
  street: "Enter a street address with a building number (4–120 characters).",
  unit: "Keep the apartment or unit to 40 characters or fewer.",
  city: "Enter a city name (2–60 characters).",
  state: "Use the 2-letter state code, for example TX.",
  zip: "Enter a 5-digit ZIP code, or use the 9-digit format.",
  phone: "Enter a valid phone number, for example +1 512 555 0100.",
  instructions: "Keep delivery notes to 200 characters or fewer.",
};

function paymentIssueFromServerMessage(message: string): CheckoutIssue | null {
  const normalized = message.toLowerCase();
  if (normalized.includes("email")) {
    return {
      id: "email",
      label: "Email address",
      message: "Enter a complete email address, like name@example.com.",
      step: 1,
      targetId: "checkout-email",
    };
  }
  if (normalized.includes("phone")) {
    return {
      id: "phone",
      label: "Phone number",
      message: ADDRESS_ERROR_MESSAGES.phone,
      step: 1,
      targetId: "checkout-phone",
    };
  }
  if (normalized.includes("name")) {
    return {
      id: "name",
      label: "Name",
      message: "Enter the name for this order (2–80 characters).",
      step: 1,
      targetId: "checkout-name",
    };
  }
  if (normalized.includes("zip") || normalized.includes("postal")) {
    return {
      id: "zip",
      label: "ZIP code",
      message: ADDRESS_ERROR_MESSAGES.zip,
      step: 1,
      targetId: "checkout-zip",
    };
  }
  if (normalized.includes("state")) {
    return {
      id: "state",
      label: "State",
      message: ADDRESS_ERROR_MESSAGES.state,
      step: 1,
      targetId: "checkout-state",
    };
  }
  if (normalized.includes("city")) {
    return {
      id: "city",
      label: "City",
      message: ADDRESS_ERROR_MESSAGES.city,
      step: 1,
      targetId: "checkout-city",
    };
  }
  if (normalized.includes("address") || normalized.includes("street")) {
    return {
      id: "street",
      label: "Street address",
      message: ADDRESS_ERROR_MESSAGES.street,
      step: 1,
      targetId: "checkout-street",
    };
  }
  if (normalized.includes("pickup location") || normalized.includes("store")) {
    return {
      id: "store",
      label: "Restaurant",
      message: "Choose the restaurant you want to collect from.",
      step: 0,
      targetId: "checkout-pickup",
    };
  }
  return null;
}

const EMPTY_ADDRESS: DeliveryAddress = {
  name: "",
  street: "",
  unit: "",
  city: "",
  state: "",
  zip: "",
  phone: "",
  instructions: "",
};

function CheckoutPage() {
  const cart = useCart();
  const guestId = useGuestId();
  const { payment } = Route.useSearch();
  const { stores, hasLocations, isPending: locationsPending } = useStorefrontLocations();
  const { data: rewards } = useQuery(guestRewardsQuery(guestId));
  const { data: checkoutConfiguration } = useQuery({
    queryKey: ["checkout-configuration"],
    queryFn: () => getCheckoutConfiguration(),
    staleTime: 60_000,
  });
  const requestId = useRef<string | null>(null);
  const serverErrorRef = useRef<HTMLParagraphElement | null>(null);
  const paymentIssuesRef = useRef<HTMLDivElement | null>(null);
  const checkoutRef = useRef<HTMLDivElement | null>(null);

  const [step, setStep] = useState(0);
  const [address, setAddress] = useState<DeliveryAddress>(EMPTY_ADDRESS);
  const [addressErrors, setAddressErrors] = useState<
    Partial<Record<keyof DeliveryAddress, string>>
  >({});
  const [pickupName, setPickupName] = useState("");
  const [pickupError, setPickupError] = useState<string>();
  const [pickupPhone, setPickupPhone] = useState("");
  const [pickupPhoneError, setPickupPhoneError] = useState<string>();
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string>();
  const [promoInput, setPromoInput] = useState("");
  const [promoCode, setPromoCode] = useState<string | null>(null);
  const [points, setPoints] = useState(0);
  const [placing, setPlacing] = useState(false);
  const [paymentIssues, setPaymentIssues] = useState<CheckoutIssue[]>([]);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(ADDRESS_KEY);
      if (saved) {
        const parsed = { ...EMPTY_ADDRESS, ...(JSON.parse(saved) as Partial<DeliveryAddress>) };
        setAddress(parsed);
        setPickupName(parsed.name);
        setPickupPhone(parsed.phone);
      }
      const savedContact = window.localStorage.getItem(CONTACT_KEY);
      if (savedContact) {
        const parsed = JSON.parse(savedContact) as { email?: unknown; phone?: unknown };
        if (typeof parsed.email === "string") setEmail(parsed.email);
        if (typeof parsed.phone === "string") setPickupPhone(parsed.phone);
      }
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (!payment) return;
    if (payment !== "pending") {
      requestId.current = null;
      window.sessionStorage.removeItem(CHECKOUT_REQUEST_KEY);
    }
    setStep(2);
    setServerError(
      payment === "pending"
        ? "Payment is still pending. Don’t retry yet—we’ll confirm it automatically when Flutterwave completes it."
        : payment === "cancelled"
          ? "Payment was cancelled. Your bag is still here when you're ready to try again."
          : payment === "failed"
            ? "Flutterwave did not complete the payment. Check your details and try again."
            : "We couldn't confirm the payment yet. If you were charged, don't retry immediately—contact support with your Flutterwave receipt.",
    );
  }, [payment]);

  useEffect(() => {
    if (serverError) serverErrorRef.current?.focus();
  }, [serverError]);

  useEffect(() => {
    if (paymentIssues.length > 0) paymentIssuesRef.current?.focus();
  }, [paymentIssues]);

  const availablePoints = rewards?.points ?? 0;
  const pricedLines = useMemo(
    () =>
      cart.lines.map((line) => ({
        category: line.category,
        lineTotalCents: line.unitPriceCents * line.quantity,
      })),
    [cart.lines],
  );

  const { totals, promoError } = useMemo((): {
    totals: Totals | null;
    promoError: string | null;
  } => {
    if (pricedLines.length === 0) return { totals: null, promoError: null };
    const base = {
      lines: pricedLines,
      fulfillment: cart.fulfillment,
      pointsToRedeem: points,
      availablePoints,
      promotions: checkoutConfiguration?.promotions ?? PROMOS,
      deliveryFeeCents: checkoutConfiguration?.deliveryFeeCents ?? DELIVERY_FEE_CENTS,
      freeDeliveryThresholdCents:
        checkoutConfiguration?.freeDeliveryThresholdCents ?? FREE_DELIVERY_THRESHOLD_CENTS,
      pointsPerDollar: checkoutConfiguration?.pointsPerDollar,
      pointsPerDollarRedeemed: checkoutConfiguration?.pointsPerDollarRedeemed,
    };
    try {
      return { totals: computeTotals({ ...base, promoCode }), promoError: null };
    } catch (e) {
      const msg = e instanceof PricingError ? e.message : "Couldn't apply that";
      try {
        return {
          totals: computeTotals({ ...base, promoCode: null }),
          promoError: promoCode ? msg : null,
        };
      } catch {
        return {
          totals: computeTotals({ ...base, promoCode: null, pointsToRedeem: 0 }),
          promoError: msg,
        };
      }
    }
  }, [pricedLines, cart.fulfillment, points, availablePoints, promoCode, checkoutConfiguration]);

  if (cart.hydrated && cart.lines.length === 0) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center px-4 py-24 text-center">
        <div className="grid h-20 w-20 place-items-center rounded-full bg-muted">
          <ShoppingBag className="h-8 w-8 text-primary" />
        </div>
        <h1 className="mt-6 text-3xl font-black uppercase">Your bag is empty</h1>
        <p className="mt-2 text-muted-foreground">
          Add something hot off the grill, then come back here to check out.
        </p>
        <Button asChild variant="hero" size="lg" className="mt-6">
          <Link to="/menu">Browse the menu</Link>
        </Button>
      </div>
    );
  }

  const store = stores.find((s) => s.id === cart.storeId);
  const maxPoints = totals
    ? Math.min(
        availablePoints,
        Math.floor((totals.subtotalCents - totals.promoDiscountCents) / 100) * 100,
      )
    : 0;
  const maxRedeem = maxPoints - (maxPoints % REDEEM_STEP);

  function validateDetails(): CheckoutIssue[] {
    const issues: CheckoutIssue[] = [];
    const normalizedEmail = email.trim().toLowerCase();
    const validEmail = EMAIL_PATTERN.test(normalizedEmail) && normalizedEmail.length <= 254;
    const emailMessage = normalizedEmail
      ? "Enter a complete email address, like name@example.com."
      : "Enter your email address so Flutterwave can send your receipt.";
    setEmailError(validEmail ? undefined : emailMessage);
    if (!validEmail) {
      issues.push({
        id: "email",
        label: "Email address",
        message: emailMessage,
        step: 1,
        targetId: "checkout-email",
      });
    }

    if (cart.fulfillment === "pickup") {
      const validName = pickupName.trim().length >= 2 && pickupName.trim().length <= 80;
      const validPhone = PHONE_PATTERN.test(pickupPhone.trim());
      const nameMessage = pickupName.trim()
        ? "Enter the pickup name using 2–80 characters."
        : "Enter the name we should call at the counter.";
      const phoneMessage = pickupPhone.trim()
        ? ADDRESS_ERROR_MESSAGES.phone
        : "Enter a phone number so the restaurant can reach you.";
      setPickupError(validName ? undefined : nameMessage);
      setPickupPhoneError(validPhone ? undefined : phoneMessage);
      if (!validName) {
        issues.push({
          id: "name",
          label: "Pickup name",
          message: nameMessage,
          step: 1,
          targetId: "checkout-name",
        });
      }
      if (!validPhone) {
        issues.push({
          id: "phone",
          label: "Phone number",
          message: phoneMessage,
          step: 1,
          targetId: "checkout-phone",
        });
      }
      if (issues.length > 0) return issues;
      setEmail(normalizedEmail);
      window.localStorage.setItem(
        CONTACT_KEY,
        JSON.stringify({ email: normalizedEmail, phone: pickupPhone.trim() }),
      );
      return [];
    }

    const res = deliveryAddressSchema.safeParse(address);
    const nextAddressErrors: Partial<Record<keyof DeliveryAddress, string>> = {};
    if (!res.success) {
      for (const error of res.error.issues) {
        const key = error.path[0] as keyof DeliveryAddress;
        if (nextAddressErrors[key]) continue;
        const message = ADDRESS_ERROR_MESSAGES[key] ?? error.message;
        nextAddressErrors[key] = message;
        issues.push({
          id: key,
          label: ADDRESS_FIELD_LABELS[key] ?? "Order details",
          message,
          step: 1,
          targetId: `checkout-${key}`,
        });
      }
    }
    setAddressErrors(nextAddressErrors);
    if (issues.length > 0 || !res.success) return issues;
    setAddress(res.data);
    setEmail(normalizedEmail);
    window.localStorage.setItem(ADDRESS_KEY, JSON.stringify(res.data));
    window.localStorage.setItem(
      CONTACT_KEY,
      JSON.stringify({ email: normalizedEmail, phone: res.data.phone }),
    );
    return [];
  }

  function clearPaymentIssue(targetId: string) {
    setPaymentIssues((current) => current.filter((issue) => issue.targetId !== targetId));
  }

  function clearAddressError(key: keyof DeliveryAddress) {
    setAddressErrors((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    clearPaymentIssue(`checkout-${key}`);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);
    const issues = validateDetails();
    if (hasLocations && !cart.storeId) {
      issues.unshift({
        id: "store",
        label: "Restaurant",
        message: cart.fulfillment === "pickup"
          ? "Choose the restaurant you want to collect from."
          : "Choose the restaurant that should prepare your delivery.",
        step: 0,
        targetId: cart.fulfillment === "pickup" ? "checkout-pickup" : "checkout-delivery",
      });
    }
    setPaymentIssues(issues);
    if (issues.length > 0) return;
    if (!guestId) {
      setServerError(
        "We couldn't prepare this browser for secure checkout. Refresh the page and try again—your bag will stay saved.",
      );
      return;
    }
    if (locationsPending) {
      setServerError("We're still checking restaurant availability. Please wait a moment, then try again.");
      return;
    }
    if (!totals) {
      setServerError("We couldn't calculate your order total. Review your bag, then try again.");
      return;
    }
    const savedRequestId = window.sessionStorage.getItem(CHECKOUT_REQUEST_KEY);
    const checkoutRequestId =
      requestId.current ??
      (savedRequestId && UUID_PATTERN.test(savedRequestId)
        ? savedRequestId
        : window.crypto.randomUUID());
    requestId.current = checkoutRequestId;
    window.sessionStorage.setItem(CHECKOUT_REQUEST_KEY, checkoutRequestId);
    setPlacing(true);
    try {
      const customerName =
        cart.fulfillment === "delivery" ? address.name.trim() : pickupName.trim();
      const customerPhone =
        cart.fulfillment === "delivery" ? address.phone.trim() : pickupPhone.trim();
      const response = await fetch("/api/payments/initialize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          guestId,
          requestId: checkoutRequestId,
          lines: cart.lines.map((l) => ({
            itemId: l.itemId,
            quantity: l.quantity,
            selections: l.selections,
            removed: l.removed,
            note: l.note,
          })),
          fulfillment: cart.fulfillment,
          storeId: cart.storeId,
          address: cart.fulfillment === "delivery" ? address : null,
          promoCode: promoError ? null : promoCode,
          pointsToRedeem: totals.pointsRedeemed,
          email: email.trim().toLowerCase(),
          name: customerName,
          phone_number: customerPhone,
          amount: totals.totalCents / 100,
          currency: "USD",
        }),
      });
      const payload = (await response.json().catch(() => null)) as
        { ok: true; link: string } | { ok: false; error?: string } | null;
      if (!response.ok || !payload?.ok || !payload.link) {
        const message =
          payload && "error" in payload && payload.error
            ? payload.error
            : "We couldn't start Flutterwave checkout. Your bag and details are saved—please try again.";
        const issue = paymentIssueFromServerMessage(message);
        if (issue) setPaymentIssues([issue]);
        else setServerError(message);
        return;
      }
      window.location.assign(payload.link);
    } catch (e) {
      console.error(e);
      setServerError("We couldn't start payment. You weren't charged—please try again.");
    } finally {
      setPlacing(false);
    }
  }

  function goToStep(nextStep: number) {
    setStep(nextStep);
    window.requestAnimationFrame(() => {
      checkoutRef.current?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start",
      });
    });
  }

  function focusCheckoutControl(targetId: string): boolean {
    const control = document.getElementById(targetId);
    if (!(control instanceof HTMLElement)) return false;
    control.focus();
    control.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      block: "center",
    });
    return true;
  }

  function focusCheckoutControlWhenReady(targetId: string) {
    let attempts = 0;
    const attempt = () => {
      if (focusCheckoutControl(targetId)) return;
      attempts += 1;
      if (attempts < 20) window.setTimeout(attempt, 50);
    };
    attempt();
  }

  function continueToPayment() {
    const issues = validateDetails();
    setPaymentIssues([]);
    if (issues.length === 0) {
      goToStep(2);
      return;
    }
    window.requestAnimationFrame(() => focusCheckoutControl(issues[0]!.targetId));
  }

  function editPaymentIssue(issue: CheckoutIssue) {
    setPaymentIssues([]);
    setServerError(null);
    goToStep(issue.step);
    focusCheckoutControlWhenReady(issue.targetId);
  }

  return (
    <div ref={checkoutRef} className="mx-auto max-w-7xl scroll-mt-28 px-4 pt-5 pb-24 sm:px-6 sm:pt-8">
      <Link
        to="/menu"
        className="inline-flex items-center gap-1 text-sm font-semibold text-muted-foreground hover:text-charcoal"
      >
        <ArrowLeft className="h-4 w-4" /> Keep shopping
      </Link>
      <h1 className="mt-3 text-3xl font-black uppercase sm:text-5xl">Checkout</h1>
      <div className="mt-4 flex items-center justify-between rounded-2xl bg-card px-4 py-3 text-sm lg:hidden">
        <span className="font-semibold text-muted-foreground">Your bag · {cart.count} item{cart.count === 1 ? "" : "s"}</span>
        <span className="font-display font-black tabular-nums">{formatMoney(cart.subtotalCents)}</span>
      </div>

      <ol className="mt-4 flex items-center gap-1 sm:mt-6 sm:gap-2" aria-label="Checkout steps">
        {STEPS.map((s, i) => (
          <li key={s} className="flex flex-1 items-center gap-2">
            <button
              type="button"
              disabled={i > step}
              onClick={() => goToStep(i)}
              aria-current={i === step ? "step" : undefined}
              className={cn(
                "flex min-h-11 items-center gap-1.5 text-xs font-bold uppercase transition sm:gap-2 sm:text-sm",
                i <= step ? "text-charcoal" : "text-muted-foreground",
              )}
            >
              <span
                className={cn(
                  "grid h-8 w-8 shrink-0 place-items-center rounded-full font-display text-sm font-black transition",
                  i < step
                    ? "bg-success text-primary-foreground"
                    : i === step
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted",
                )}
              >
                {i < step ? <Check className="h-4 w-4" /> : i + 1}
              </span>
              {s}
            </button>
            {i < STEPS.length - 1 && (
              <span className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
                <motion.span
                  className="block h-full bg-primary"
                  animate={{ width: i < step ? "100%" : "0%" }}
                />
              </span>
            )}
          </li>
        ))}
      </ol>

      <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_400px]">
        <div>
          <AnimatePresence mode="wait">
            <motion.div
              key={step}
              initial={{ opacity: 0, x: 24 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -24 }}
              transition={{ duration: 0.25 }}
            >
              {step === 0 && (
                <Panel title="How do you want it?">
                  <div className={cn("grid gap-3", hasLocations && "sm:grid-cols-2")}>
                    {(hasLocations
                      ? (["delivery", "pickup"] as const)
                      : (["delivery"] as const)
                    ).map((f) => (
                      <button
                        key={f}
                        id={`checkout-${f}`}
                        type="button"
                        aria-pressed={cart.fulfillment === f}
                        onClick={() => cart.setFulfillment(f)}
                        className={cn(
                          "flex items-center gap-4 rounded-2xl border-2 bg-card p-5 text-left transition active:scale-[0.98]",
                          cart.fulfillment === f
                            ? "border-primary shadow-chunky"
                            : "border-transparent hover:border-border",
                        )}
                      >
                        <span className="grid h-12 w-12 place-items-center rounded-full bg-muted text-primary">
                          {f === "delivery" ? (
                            <Bike className="h-6 w-6" />
                          ) : (
                            <StoreIcon className="h-6 w-6" />
                          )}
                        </span>
                        <span>
                          <span className="block font-display text-lg font-black uppercase">
                            {f}
                          </span>
                          <span className="text-sm text-muted-foreground">
                            {f === "delivery"
                              ? `~30 min · free over ${formatMoney(checkoutConfiguration?.freeDeliveryThresholdCents ?? FREE_DELIVERY_THRESHOLD_CENTS)}`
                              : "~15 min · always free"}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                  {hasLocations ? (
                    <>
                      <h3 className="mt-8 font-display text-sm font-black tracking-wider uppercase">
                        {cart.fulfillment === "delivery" ? "Delivering from" : "Pick up at"}
                      </h3>
                      <div className="mt-3 grid gap-2 sm:grid-cols-2">
                        {stores.map((s) => (
                          <button
                            key={s.id}
                            id={`checkout-store-${s.id}`}
                            type="button"
                            aria-pressed={cart.storeId === s.id}
                            onClick={() => cart.setStoreId(s.id)}
                            className={cn(
                              "rounded-2xl border-2 bg-card p-4 text-left transition",
                              cart.storeId === s.id
                                ? "border-primary"
                                : "border-transparent hover:border-border",
                            )}
                          >
                            <span className="flex items-center gap-2 font-bold">
                              <MapPin className="h-4 w-4 text-primary" /> {s.name}
                            </span>
                            <span className="mt-1 block text-sm text-muted-foreground">
                              {s.address}, {s.city}
                            </span>
                            <span className="mt-0.5 block text-xs text-muted-foreground">
                              {s.hours}
                            </span>
                          </button>
                        ))}
                      </div>
                    </>
                  ) : null}
                  <NextButton
                    disabled={locationsPending || (hasLocations && !cart.storeId)}
                    onClick={() => goToStep(1)}
                  >
                    Continue
                  </NextButton>
                </Panel>
              )}

              {step === 1 && (
                <Panel
                  title={
                    cart.fulfillment === "delivery"
                      ? "Where should we bring it?"
                      : "Who's picking up?"
                  }
                >
                  {cart.fulfillment === "delivery" ? (
                    <div className="grid gap-4 sm:grid-cols-6">
                      <AddrField
                        k="name"
                        label="Full name"
                        autoComplete="name"
                        className="sm:col-span-3"
                        {...{ address, setAddress, addressErrors, clearAddressError }}
                      />
                      <AddrField
                        k="phone"
                        label="Phone"
                        type="tel"
                        autoComplete="tel"
                        className="sm:col-span-3"
                        {...{ address, setAddress, addressErrors, clearAddressError }}
                      />
                      <Field
                        id="checkout-email"
                        label="Email"
                        type="email"
                        autoComplete="email"
                        inputMode="email"
                        className="sm:col-span-6"
                        value={email}
                        onChange={(event) => {
                          setEmail(event.target.value);
                          setEmailError(undefined);
                          clearPaymentIssue("checkout-email");
                        }}
                        error={emailError}
                        hint="Flutterwave sends the payment receipt to this address."
                      />
                      <AddrField
                        k="street"
                        label="Street address"
                        autoComplete="address-line1"
                        className="sm:col-span-4"
                        {...{ address, setAddress, addressErrors, clearAddressError }}
                      />
                      <AddrField
                        k="unit"
                        label="Apt / unit"
                        autoComplete="address-line2"
                        className="sm:col-span-2"
                        {...{ address, setAddress, addressErrors, clearAddressError }}
                      />
                      <AddrField
                        k="city"
                        label="City"
                        autoComplete="address-level2"
                        className="sm:col-span-3"
                        {...{ address, setAddress, addressErrors, clearAddressError }}
                      />
                      <AddrField
                        k="state"
                        label="State"
                        autoComplete="address-level1"
                        maxLength={2}
                        placeholder="TX"
                        className="sm:col-span-1"
                        {...{ address, setAddress, addressErrors, clearAddressError }}
                      />
                      <AddrField
                        k="zip"
                        label="ZIP"
                        autoComplete="postal-code"
                        inputMode="numeric"
                        className="sm:col-span-2"
                        {...{ address, setAddress, addressErrors, clearAddressError }}
                      />
                      <AddrField
                        k="instructions"
                        label="Delivery notes (optional)"
                        placeholder="Gate code, leave at door…"
                        className="sm:col-span-6"
                        {...{ address, setAddress, addressErrors, clearAddressError }}
                      />
                    </div>
                  ) : (
                    <div className="max-w-sm space-y-4">
                      <Field
                        id="checkout-name"
                        label="Name for the order"
                        autoComplete="name"
                        value={pickupName}
                        onChange={(event) => {
                          setPickupName(event.target.value);
                          setPickupError(undefined);
                          clearPaymentIssue("checkout-name");
                        }}
                        error={pickupError}
                        hint="We'll call this name at the counter."
                      />
                      <Field
                        id="checkout-phone"
                        label="Phone"
                        type="tel"
                        autoComplete="tel"
                        inputMode="tel"
                        value={pickupPhone}
                        onChange={(event) => {
                          setPickupPhone(event.target.value);
                          setPickupPhoneError(undefined);
                          clearPaymentIssue("checkout-phone");
                        }}
                        error={pickupPhoneError}
                      />
                      <Field
                        id="checkout-email"
                        label="Email"
                        type="email"
                        inputMode="email"
                        autoComplete="email"
                        value={email}
                        onChange={(event) => {
                          setEmail(event.target.value);
                          setEmailError(undefined);
                          clearPaymentIssue("checkout-email");
                        }}
                        error={emailError}
                        hint="Flutterwave sends the payment receipt to this address."
                      />
                      {store && (
                        <p className="flex items-start gap-2 rounded-2xl bg-card p-4 text-sm">
                          <StoreIcon className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                          <span>
                            <b>{store.name}</b>
                            <br />
                            {store.address}, {store.city}, {store.state} · {store.phone}
                          </span>
                        </p>
                      )}
                    </div>
                  )}
                  <NextButton onClick={continueToPayment}>Continue to payment</NextButton>
                </Panel>
              )}

              {step === 2 && (
                <Panel title="Payment">
                  <form onSubmit={submit} noValidate>
                    <div className="rounded-2xl border-2 border-border bg-card p-4 sm:p-5">
                      <div className="flex items-center justify-between gap-3">
                        <h3 className="font-display text-sm font-black tracking-wider uppercase">
                          Review your details
                        </h3>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="shrink-0 text-primary"
                          onClick={() => goToStep(1)}
                        >
                          <Pencil aria-hidden="true" /> Edit
                        </Button>
                      </div>
                      <dl className="mt-3 space-y-3 text-sm">
                        <div className="grid grid-cols-[4.5rem_1fr] gap-3">
                          <dt className="font-semibold text-muted-foreground">Contact</dt>
                          <dd className="min-w-0 break-words font-semibold">
                            {cart.fulfillment === "delivery" ? address.name : pickupName}
                            <br />
                            <span className="font-normal text-muted-foreground">
                              {cart.fulfillment === "delivery" ? address.phone : pickupPhone}
                            </span>
                            <br />
                            <span className="font-normal text-muted-foreground">{email}</span>
                          </dd>
                        </div>
                        <div className="grid grid-cols-[4.5rem_1fr] gap-3">
                          <dt className="font-semibold text-muted-foreground">
                            {cart.fulfillment === "delivery" ? "Deliver to" : "Pick up"}
                          </dt>
                          <dd className="min-w-0 break-words font-semibold">
                            {cart.fulfillment === "delivery" ? (
                              <>
                                {address.street}{address.unit ? `, ${address.unit}` : ""}
                                <br />
                                <span className="font-normal text-muted-foreground">
                                  {address.city}, {address.state} {address.zip}
                                </span>
                              </>
                            ) : (
                              store?.name ?? "Choose a pickup restaurant"
                            )}
                          </dd>
                        </div>
                      </dl>
                    </div>

                    <div className="mt-4 rounded-2xl bg-card p-4 sm:p-5">
                      <h3 className="flex items-center gap-2 font-display text-sm font-black tracking-wider uppercase">
                        <Tag className="h-4 w-4 text-primary" /> Promo code
                      </h3>
                      <div className="mt-3 flex flex-col gap-2 min-[420px]:flex-row">
                        <input
                          id="checkout-promo"
                          value={promoInput}
                          onChange={(event) => {
                            setPromoInput(event.target.value);
                            if (promoCode) setPromoCode(null);
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter") return;
                            event.preventDefault();
                            setPromoCode(
                              promoInput.trim() ? promoInput.trim().toUpperCase() : null,
                            );
                          }}
                          placeholder="e.g. SWILL5"
                          aria-label="Promo code"
                          aria-invalid={Boolean(promoError) || undefined}
                          aria-describedby={promoError ? "checkout-promo-error" : undefined}
                          autoCapitalize="characters"
                          autoComplete="off"
                          spellCheck={false}
                          maxLength={20}
                          className={cn(
                            "h-12 min-w-0 flex-1 rounded-xl border-2 bg-background px-4 text-base font-semibold uppercase outline-none focus:border-primary",
                            promoError ? "border-destructive" : "border-input",
                          )}
                        />
                        <Button
                          type="button"
                          variant="charcoal"
                          className="h-12 shrink-0"
                          onClick={() =>
                            setPromoCode(promoInput.trim() ? promoInput.trim().toUpperCase() : null)
                          }
                        >
                          Apply
                        </Button>
                      </div>
                      {promoCode && !promoError && (
                        <p className="mt-2 flex items-center justify-between text-sm font-semibold text-success">
                          <span>
                            <Check className="mr-1 inline h-4 w-4" />
                            {promoCode} applied
                          </span>
                          <button
                            type="button"
                            className="text-muted-foreground underline"
                            onClick={() => {
                              setPromoCode(null);
                              setPromoInput("");
                            }}
                          >
                            Remove
                          </button>
                        </p>
                      )}
                      {promoError && (
                        <p
                          id="checkout-promo-error"
                          role="alert"
                          className="mt-2 flex items-start gap-2 text-sm font-semibold text-destructive"
                        >
                          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                          <span>{promoError}. Check the code or remove it to continue without it.</span>
                        </p>
                      )}
                    </div>

                    <div className="mt-4 rounded-2xl bg-card p-5">
                      <h3 className="flex items-center gap-2 font-display text-sm font-black tracking-wider uppercase">
                        <Gift className="h-4 w-4 text-primary" /> Swill points
                      </h3>
                      <p className="mt-1 text-sm text-muted-foreground">
                        You have <b className="text-charcoal">{availablePoints}</b> points. 100
                        points = $1 off.
                      </p>
                      {maxRedeem >= REDEEM_STEP ? (
                        <div className="mt-3 flex items-center gap-3">
                          <input
                            type="range"
                            min={0}
                            max={maxRedeem}
                            step={REDEEM_STEP}
                            value={Math.min(points, maxRedeem)}
                            onChange={(e) => setPoints(Number(e.target.value))}
                            aria-label="Points to redeem"
                            className="h-11 min-w-0 flex-1 accent-primary"
                          />
                          <span className="w-28 text-right text-sm font-bold tabular-nums">
                            {Math.min(points, maxRedeem)} pts ·{" "}
                            {formatMoney(Math.min(points, maxRedeem))}
                          </span>
                        </div>
                      ) : (
                        <p className="mt-2 text-xs text-muted-foreground">
                          Earn 100 points to start redeeming.
                        </p>
                      )}
                    </div>

                    <div className="mt-4 rounded-2xl border-2 border-primary/20 bg-card p-5">
                      <h3 className="flex items-center gap-2 font-display text-sm font-black tracking-wider uppercase">
                        <CreditCard className="h-4 w-4 text-primary" aria-hidden="true" /> Secure
                        Flutterwave checkout
                      </h3>
                      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                        Continue to Flutterwave to choose a supported payment method. Card and bank
                        details are entered on Flutterwave's hosted checkout and never pass through
                        this website.
                      </p>
                    </div>

                    {paymentIssues.length > 0 && (
                      <div
                        ref={paymentIssuesRef}
                        role="alert"
                        tabIndex={-1}
                        aria-labelledby="payment-issues-title"
                        className="mt-4 rounded-2xl border-2 border-destructive/30 bg-destructive/10 p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <h3
                          id="payment-issues-title"
                          className="flex items-center gap-2 font-display text-base font-black uppercase text-destructive"
                        >
                          <AlertCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
                          Check your details
                        </h3>
                        <p className="mt-1 text-sm text-charcoal">
                          Fix {paymentIssues.length === 1 ? "this item" : "these items"} before continuing to payment.
                        </p>
                        <ul className="mt-3 space-y-2">
                          {paymentIssues.map((issue) => (
                            <li key={issue.id}>
                              <button
                                type="button"
                                onClick={() => editPaymentIssue(issue)}
                                className="flex min-h-14 w-full touch-manipulation items-center gap-3 rounded-xl bg-card p-3 text-left shadow-card transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.99]"
                                aria-label={`Fix ${issue.label}`}
                              >
                                <span className="min-w-0 flex-1">
                                  <span className="block text-sm font-bold text-charcoal">{issue.label}</span>
                                  <span className="mt-0.5 block text-xs leading-5 text-destructive">
                                    {issue.message}
                                  </span>
                                </span>
                                <ChevronRight className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {serverError && (
                      <p
                        ref={serverErrorRef}
                        role="alert"
                        tabIndex={-1}
                        className="mt-4 flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm font-semibold leading-6 text-destructive outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <AlertCircle className="mt-1 h-5 w-5 shrink-0" aria-hidden="true" />
                        <span>{serverError}</span>
                      </p>
                    )}
                    <Button
                      type="submit"
                      variant="hero"
                      size="xl"
                      className="mt-6 h-auto min-h-14 w-full whitespace-normal px-4 py-3 leading-5"
                      loading={placing}
                    >
                      <Lock className="h-4 w-4" aria-hidden="true" /> Continue to Flutterwave{" "}
                      {totals ? `· ${formatMoney(totals.totalCents)}` : ""}
                    </Button>
                    <p className="mt-4 text-sm leading-6 text-muted-foreground">
                      Please review our{" "}
                      <Link to="/terms" className="font-semibold underline underline-offset-4">
                        terms
                      </Link>
                      ,{" "}
                      <Link
                        to="/refund-policy"
                        className="font-semibold underline underline-offset-4"
                      >
                        cancellation and refund policy
                      </Link>{" "}
                      and{" "}
                      <Link to="/allergens" className="font-semibold underline underline-offset-4">
                        allergen guidance
                      </Link>{" "}
                      before paying. Read our{" "}
                      <Link to="/privacy" className="font-semibold underline underline-offset-4">
                        privacy notice
                      </Link>{" "}
                      or{" "}
                      <Link to="/support" className="font-semibold underline underline-offset-4">
                        contact support
                      </Link>{" "}
                      if you need help.
                    </p>
                  </form>
                </Panel>
              )}
            </motion.div>
          </AnimatePresence>
        </div>

        <aside className="h-fit rounded-3xl bg-card p-4 shadow-card sm:p-6 lg:sticky lg:top-28">
          <h2 className="font-display text-lg font-black uppercase">Your order</h2>
          <ul className="mt-4 space-y-3">
            {cart.lines.map((l) => (
              <li key={l.key} className="flex gap-3">
                {foodImage(l.imageKey, l.slug) ? (
                  <img
                    src={foodImage(l.imageKey, l.slug)}
                    alt=""
                    width={56}
                    height={56}
                    className="h-14 w-14 rounded-xl object-cover"
                  />
                ) : null}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold">
                    {l.quantity} × {l.name}
                  </p>
                  {l.bundleComponents && l.bundleComponents.length > 0 ? (
                    <ul className="text-xs text-muted-foreground">
                      {l.bundleComponents.map((component, index) => (
                        <li key={`${component.label}-${index}`}>
                          {component.quantity} × {component.label}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {l.summary.length > 0 && (
                    <p className="text-xs text-muted-foreground">{l.summary.join(" · ")}</p>
                  )}
                </div>
                <span className="text-sm font-semibold tabular-nums">
                  {formatMoney(l.unitPriceCents * l.quantity)}
                </span>
              </li>
            ))}
          </ul>
          {totals && (
            <dl className="mt-5 space-y-2 border-t pt-4 text-sm">
              <Row label="Subtotal" value={formatMoney(totals.subtotalCents)} />
              {totals.promoDiscountCents > 0 && (
                <Row
                  label={`Promo ${totals.promoCode}`}
                  value={`−${formatMoney(totals.promoDiscountCents)}`}
                  accent
                />
              )}
              {totals.pointsDiscountCents > 0 && (
                <Row
                  label={`${totals.pointsRedeemed} points`}
                  value={`−${formatMoney(totals.pointsDiscountCents)}`}
                  accent
                />
              )}
              {cart.fulfillment === "delivery" && (
                <Row
                  label="Delivery"
                  value={
                    totals.deliveryFeeCents === 0 ? "Free" : formatMoney(totals.deliveryFeeCents)
                  }
                />
              )}
              <Row label="Tax (8.25%)" value={formatMoney(totals.taxCents)} />
              <div className="flex items-baseline justify-between border-t pt-3">
                <dt className="font-display font-black uppercase">Total</dt>
                <dd className="font-display text-2xl font-black tabular-nums">
                  {formatMoney(totals.totalCents)}
                </dd>
              </div>
              <p className="pt-1 text-xs font-semibold text-primary">
                You'll earn {totals.pointsEarned} points with this order
              </p>
            </dl>
          )}
        </aside>
      </div>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="text-2xl font-black uppercase">{title}</h2>
      <div className="mt-5">{children}</div>
    </section>
  );
}

function NextButton({
  children,
  onClick,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      variant="hero"
      size="xl"
      className="mt-8 w-full sm:w-auto"
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </Button>
  );
}

function Row({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className={cn("flex justify-between", accent && "font-semibold text-success")}>
      <dt className={accent ? undefined : "text-muted-foreground"}>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function AddrField({
  k,
  label,
  address,
  setAddress,
  addressErrors,
  clearAddressError,
  ...props
}: {
  k: keyof DeliveryAddress;
  label: string;
  address: DeliveryAddress;
  setAddress: (fn: (a: DeliveryAddress) => DeliveryAddress) => void;
  addressErrors: Partial<Record<keyof DeliveryAddress, string>>;
  clearAddressError: (key: keyof DeliveryAddress) => void;
} & Omit<ComponentProps<typeof Field>, "label">) {
  return (
    <Field
      id={`checkout-${k}`}
      label={label}
      value={address[k] ?? ""}
      onChange={(event) => {
        setAddress((current) => ({ ...current, [k]: event.target.value }));
        clearAddressError(k);
      }}
      error={addressErrors[k]}
      {...props}
    />
  );
}
