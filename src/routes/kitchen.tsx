import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowRight,
  ChefHat,
  ChevronLeft,
  ChevronRight,
  LogOut,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  getKitchenClosedOrders,
  getKitchenBoard,
  lockKitchen,
  setItemAvailability,
  setOrderStatus,
  unlockKitchen,
} from "@/lib/staff.functions";
import { nextStatus, statusLabel, type OrderStatus } from "@/lib/order-status";
import { formatMoney } from "@/lib/pricing";
import type { Fulfillment, OrderLineSnapshot } from "@/lib/menu-types";

type Board = Awaited<ReturnType<typeof getKitchenBoard>>;
type UnlockedBoard = Extract<Board, { unlocked: true }>;
type ClosedOrderSort = "recent" | "oldest" | "total_asc" | "total_desc";
type ClosedOrderFilters = {
  search: string;
  dateStart?: string;
  dateEnd?: string;
  minTotalCents?: number;
  maxTotalCents?: number;
  sort: ClosedOrderSort;
};

function isClosedOrderSort(value: string): value is ClosedOrderSort {
  return ["recent", "oldest", "total_asc", "total_desc"].includes(value);
}

export const Route = createFileRoute("/kitchen")({
  head: () => ({
    meta: [
      { title: "Kitchen | Grill & Swill" },
      { name: "description", content: "Grill & Swill kitchen order queue." },
      { property: "og:title", content: "Kitchen | Grill & Swill" },
      { property: "og:description", content: "Grill & Swill kitchen order queue." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: KitchenPage,
});

function KitchenPage() {
  const [board, setBoard] = useState<Board | null>(null);
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [closedSearch, setClosedSearch] = useState("");
  const [closedDate, setClosedDate] = useState("");
  const [minimumTotal, setMinimumTotal] = useState("");
  const [maximumTotal, setMaximumTotal] = useState("");
  const [closedSort, setClosedSort] = useState<ClosedOrderSort>("recent");
  const [appliedClosedFilters, setAppliedClosedFilters] = useState<ClosedOrderFilters>({
    search: "",
    sort: "recent",
  });
  const [closedPage, setClosedPage] = useState(1);
  const [closedOrdersResult, setClosedOrdersResult] = useState<Awaited<
    ReturnType<typeof getKitchenClosedOrders>
  > | null>(null);
  const [closedOrdersLoading, setClosedOrdersLoading] = useState(true);
  const [closedOrdersError, setClosedOrdersError] = useState<string | null>(null);
  const [closedRefreshKey, setClosedRefreshKey] = useState(0);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const nextBoard = await getKitchenBoard();
      setBoard(nextBoard);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The kitchen board couldn't be loaded.");
    }
  }, []);

  const loadClosedOrders = useCallback(async () => {
    if (!board?.unlocked) return;
    setClosedOrdersLoading(true);
    setClosedOrdersError(null);
    try {
      setClosedOrdersResult(
        await getKitchenClosedOrders({
          data: { ...appliedClosedFilters, page: closedPage },
        }),
      );
    } catch (e) {
      setClosedOrdersResult(null);
      setClosedOrdersError(
        e instanceof Error ? e.message : "Completed order history couldn't be loaded.",
      );
    } finally {
      setClosedOrdersLoading(false);
    }
  }, [appliedClosedFilters, board?.unlocked, closedPage]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    void loadClosedOrders();
  }, [closedRefreshKey, loadClosedOrders]);

  useEffect(() => {
    if (!board?.unlocked) return;
    const timer = window.setInterval(() => void refresh(), 5_000);
    return () => window.clearInterval(timer);
  }, [board?.unlocked, refresh]);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await unlockKitchen({ data: { passcode } });
      if (!result.ok) {
        setError("That passcode didn't match. Try again.");
        return;
      }
      setPasscode("");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The kitchen screen couldn't be unlocked.");
    } finally {
      setBusy(false);
    }
  }

  async function updateOrder(id: string, status: OrderStatus) {
    setBusy(true);
    try {
      await setOrderStatus({
        data: {
          id,
          status: status as "received" | "kitchen" | "handoff" | "completed" | "cancelled",
        },
      });
      await refresh();
      setClosedRefreshKey((key) => key + 1);
      toast.success("Order status updated");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't update the order.");
    } finally {
      setBusy(false);
    }
  }

  async function updateAvailability(id: string, available: boolean) {
    setBusy(true);
    try {
      await setItemAvailability({ data: { id, available } });
      await refresh();
      toast.success(available ? "Item is back on the menu" : "Item marked sold out");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't update inventory.");
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    setBusy(true);
    try {
      await lockKitchen();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't lock the kitchen screen.");
    } finally {
      setBusy(false);
    }
  }

  function applyClosedOrderFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const minCents = minimumTotal ? Math.round(Number(minimumTotal) * 100) : undefined;
    const maxCents = maximumTotal ? Math.round(Number(maximumTotal) * 100) : undefined;
    if (minCents !== undefined && maxCents !== undefined && minCents > maxCents) {
      setClosedOrdersError("Minimum total must be less than or equal to maximum total.");
      return;
    }
    const dateStart = closedDate ? new Date(`${closedDate}T00:00:00`) : null;
    const dateEnd = dateStart ? new Date(dateStart) : null;
    dateEnd?.setDate(dateEnd.getDate() + 1);
    setClosedOrdersError(null);
    setClosedPage(1);
    setAppliedClosedFilters({
      search: closedSearch.trim(),
      dateStart: dateStart?.toISOString(),
      dateEnd: dateEnd?.toISOString(),
      minTotalCents: minCents,
      maxTotalCents: maxCents,
      sort: closedSort,
    });
  }

  if (!board || !board.unlocked) {
    return (
      <div className="grid min-h-[65vh] place-items-center bg-background px-5 py-12">
        <form
          onSubmit={login}
          className="w-full max-w-md rounded-3xl bg-card p-5 shadow-card sm:p-9"
        >
          <span className="grid h-12 w-12 place-items-center rounded-2xl bg-accent text-primary">
            <ShieldCheck />
          </span>
          <p className="mt-6 text-xs font-black tracking-[0.17em] text-primary uppercase">
            Staff only
          </p>
          <h1 className="font-display mt-2 text-3xl font-black uppercase">Kitchen access</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Enter your team passcode to manage the live order queue.
          </p>
          <label htmlFor="staff-passcode" className="mt-6 block text-sm font-bold">
            Staff passcode
          </label>
          <input
            id="staff-passcode"
            type="password"
            autoComplete="current-password"
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            required
            className="mt-2 h-12 w-full rounded-xl border border-input bg-background px-3"
          />
          {error && (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" variant="hero" size="lg" loading={busy} className="mt-5 w-full">
            Unlock kitchen
          </Button>
          <Link
            to="/"
            className="mt-5 block text-center text-sm font-semibold text-muted-foreground hover:text-primary"
          >
            Back to storefront
          </Link>
        </form>
      </div>
    );
  }

  const activeBoard = board as UnlockedBoard;
  const openOrders = activeBoard.orders.filter(
    (order) => order.status !== "completed" && order.status !== "cancelled",
  );

  return (
    <div className="min-h-[65vh] bg-background">
      <section className="bg-charcoal px-5 py-10 text-cream sm:px-8">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="grid h-12 w-12 place-items-center rounded-2xl bg-primary">
              <ChefHat />
            </span>
            <div>
              <p className="text-xs font-black tracking-widest text-primary uppercase">
                Staff dashboard
              </p>
              <h1 className="font-display text-3xl font-black uppercase">Kitchen board</h1>
            </div>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline-light"
              onClick={() => {
                void refresh();
                setClosedRefreshKey((key) => key + 1);
              }}
              disabled={busy}
            >
              <RefreshCw className="h-4 w-4" /> Refresh
            </Button>
            <Button variant="outline-light" onClick={() => void logout()} disabled={busy}>
              <LogOut className="h-4 w-4" /> Lock screen
            </Button>
          </div>
        </div>
      </section>
      <section className="mx-auto max-w-7xl px-5 py-8 sm:px-8 sm:py-10">
        {error && (
          <p
            role="alert"
            className="mb-5 rounded-xl bg-destructive/10 p-3 text-sm text-destructive"
          >
            {error}
          </p>
        )}
        <div className="grid gap-8 xl:grid-cols-[1.4fr_0.8fr]">
          <div>
            <div className="mb-4 flex items-end justify-between">
              <div>
                <p className="text-xs font-black tracking-widest text-primary uppercase">
                  Incoming
                </p>
                <h2 className="font-display text-2xl font-black uppercase">
                  Active orders <span className="text-primary">({openOrders.length})</span>
                </h2>
              </div>
            </div>
            {openOrders.length === 0 ? (
              <div className="rounded-3xl bg-card p-8 text-center shadow-card">
                <p className="font-display text-xl font-black uppercase">All caught up</p>
                <p className="mt-2 text-sm text-muted-foreground">New orders will show up here.</p>
              </div>
            ) : (
              <div className="space-y-4">
                <AnimatePresence initial={false} mode="popLayout">
                  {openOrders.map((order) => {
                    const status = order.status;
                    const next = nextStatus(status);
                    const items = order.items as OrderLineSnapshot[];
                    return (
                      <motion.article
                        key={order.id}
                        layout
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.98 }}
                        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                        className="rounded-3xl bg-card p-5 shadow-card sm:p-6"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <p className="font-display text-2xl font-black">
                              #{order.order_number}
                            </p>
                            <p className="mt-1 text-sm text-muted-foreground">
                              {order.customer_name} · {order.fulfillment}
                            </p>
                            {order.customer_phone ? (
                              <p className="mt-1 text-xs text-muted-foreground">
                                {order.customer_phone}
                              </p>
                            ) : null}
                            {order.address ? (
                              <p className="mt-1 text-xs text-muted-foreground">
                                {order.address.street}, {order.address.city}, {order.address.state}{" "}
                                {order.address.zip}
                              </p>
                            ) : null}
                          </div>
                          <span className="rounded-full bg-accent px-3 py-1.5 text-xs font-bold text-primary">
                            <AnimatePresence mode="wait" initial={false}>
                              <motion.span
                                key={status}
                                initial={{ opacity: 0, y: -3 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: 3 }}
                                transition={{ duration: 0.14 }}
                                className="block"
                              >
                                {statusLabel(status, order.fulfillment as Fulfillment)}
                              </motion.span>
                            </AnimatePresence>
                          </span>
                        </div>
                        <ul className="mt-4 space-y-2 border-y border-border py-4 text-sm">
                          {items.map((item, index) => (
                            <li key={`${item.itemId}-${index}`}>
                              <span className="font-bold">{item.quantity} ×</span> {item.name}
                              {item.bundleComponents?.length ? (
                                <span className="block pl-8 text-xs text-muted-foreground">
                                  Includes:{" "}
                                  {item.bundleComponents
                                    .map(
                                      (component) => `${component.quantity} × ${component.label}`,
                                    )
                                    .join(" · ")}
                                </span>
                              ) : null}
                              {item.summary.length > 0 && (
                                <span className="block pl-8 text-xs text-muted-foreground">
                                  {item.summary.join(" · ")}
                                </span>
                              )}
                              {item.note ? (
                                <span className="block pl-8 text-xs font-semibold text-primary">
                                  Note: {item.note}
                                </span>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                          <span className="font-bold">{formatMoney(order.total_cents)}</span>
                          {next && (
                            <Button
                              variant="hero"
                              size="sm"
                              onClick={() => void updateOrder(order.id, next)}
                              disabled={busy}
                            >
                              Move to {statusLabel(next, order.fulfillment as Fulfillment)}{" "}
                              <ArrowRight />
                            </Button>
                          )}
                          {status !== "cancelled" && status !== "completed" ? (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => void updateOrder(order.id, "cancelled")}
                              disabled={busy}
                            >
                              Cancel order
                            </Button>
                          ) : null}
                        </div>
                      </motion.article>
                    );
                  })}
                </AnimatePresence>
              </div>
            )}
          </div>
          <aside>
            <p className="text-xs font-black tracking-widest text-primary uppercase">86 board</p>
            <h2 className="font-display mb-4 text-2xl font-black uppercase">Menu availability</h2>
            <div className="divide-y divide-border rounded-3xl bg-card px-5 shadow-card">
              {activeBoard.menu.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-3 py-4">
                  <div>
                    <p className="text-sm font-bold">{item.name}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {formatMoney(item.price_cents)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void updateAvailability(item.id, !item.is_available)}
                    disabled={busy}
                    aria-pressed={item.is_available}
                    className={`rounded-full px-3 py-2 text-xs font-bold transition ${item.is_available ? "bg-success/10 text-success hover:bg-destructive/10 hover:text-destructive" : "bg-destructive/10 text-destructive hover:bg-success/10 hover:text-success"}`}
                  >
                    {item.is_available ? "Available" : "Sold out"}
                  </button>
                </div>
              ))}
            </div>
          </aside>
        </div>
        <section
          className="mt-10 border-t border-border pt-8"
          aria-labelledby="closed-orders-title"
        >
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="closed-orders-title" className="font-display text-2xl font-black uppercase">
                Completed &amp; closed orders
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Search the full order history, including orders from previous days.
              </p>
            </div>
            {closedOrdersResult ? (
              <p className="text-sm font-semibold text-muted-foreground" aria-live="polite">
                {closedOrdersResult.totalCount}{" "}
                {closedOrdersResult.totalCount === 1 ? "order" : "orders"}
              </p>
            ) : null}
          </div>

          <form
            onSubmit={applyClosedOrderFilters}
            className="mt-5 grid gap-3 rounded-2xl bg-card p-4 shadow-card sm:grid-cols-2 lg:grid-cols-6"
          >
            <label className="sm:col-span-2 lg:col-span-2">
              <span className="mb-1.5 block text-xs font-bold">Find an order</span>
              <input
                type="search"
                maxLength={100}
                value={closedSearch}
                onChange={(event) => setClosedSearch(event.target.value)}
                placeholder="Order number, customer, or phone"
                className="h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
              />
            </label>
            <label>
              <span className="mb-1.5 block text-xs font-bold">Order date</span>
              <input
                type="date"
                value={closedDate}
                onChange={(event) => setClosedDate(event.target.value)}
                className="h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
              />
            </label>
            <label>
              <span className="mb-1.5 block text-xs font-bold">Minimum total</span>
              <input
                type="number"
                min="0"
                max="1000000"
                step="0.01"
                inputMode="decimal"
                value={minimumTotal}
                onChange={(event) => setMinimumTotal(event.target.value)}
                placeholder="$0.00"
                className="h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
              />
            </label>
            <label>
              <span className="mb-1.5 block text-xs font-bold">Maximum total</span>
              <input
                type="number"
                min="0"
                max="1000000"
                step="0.01"
                inputMode="decimal"
                value={maximumTotal}
                onChange={(event) => setMaximumTotal(event.target.value)}
                placeholder="No limit"
                className="h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
              />
            </label>
            <label>
              <span className="mb-1.5 block text-xs font-bold">Sort by</span>
              <select
                value={closedSort}
                onChange={(event) => {
                  if (isClosedOrderSort(event.target.value)) setClosedSort(event.target.value);
                }}
                className="h-11 w-full rounded-xl border border-input bg-background px-3 text-sm"
              >
                <option value="recent">Most recent</option>
                <option value="oldest">Oldest first</option>
                <option value="total_asc">Total: low to high</option>
                <option value="total_desc">Total: high to low</option>
              </select>
            </label>
            <div className="flex items-end sm:col-span-2 lg:col-span-6">
              <Button type="submit" variant="hero" disabled={closedOrdersLoading}>
                <Search className="h-4 w-4" />
                Search orders
              </Button>
            </div>
          </form>

          {closedOrdersError ? (
            <p
              role="alert"
              className="mt-4 rounded-xl bg-destructive/10 p-3 text-sm text-destructive"
            >
              {closedOrdersError}
            </p>
          ) : null}
          {closedOrdersLoading ? (
            <p className="mt-5 rounded-2xl bg-card p-6 text-sm text-muted-foreground" role="status">
              Loading order history…
            </p>
          ) : closedOrdersResult?.orders.length ? (
            <ul className="mt-5 divide-y divide-border rounded-2xl bg-card px-4 shadow-card">
              {closedOrdersResult.orders.map((order) => {
                const itemCount = order.items.reduce(
                  (quantity, item) => quantity + item.quantity,
                  0,
                );
                return (
                  <li
                    key={order.id}
                    className="flex flex-wrap items-center justify-between gap-4 py-4"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-display text-lg font-black">#{order.order_number}</p>
                        <span
                          className={`rounded-full px-2.5 py-1 text-xs font-bold ${
                            order.status === "completed"
                              ? "bg-success/10 text-success"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {order.status === "completed"
                            ? statusLabel(order.status, order.fulfillment as Fulfillment)
                            : "Cancelled"}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-sm font-semibold">{order.customer_name}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {new Intl.DateTimeFormat("en-US", {
                          dateStyle: "medium",
                          timeStyle: "short",
                        }).format(new Date(order.created_at))}
                        {" · "}
                        {itemCount} {itemCount === 1 ? "item" : "items"}
                      </p>
                    </div>
                    <p className="font-bold tabular-nums">{formatMoney(order.total_cents)}</p>
                  </li>
                );
              })}
            </ul>
          ) : closedOrdersResult ? (
            <div className="mt-5 rounded-2xl bg-card p-8 text-center shadow-card">
              <p className="font-display text-lg font-black uppercase">No matching orders</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Try another order number, date, or total range.
              </p>
            </div>
          ) : null}

          {closedOrdersResult && closedOrdersResult.totalCount > closedOrdersResult.pageSize ? (
            <div className="mt-4 flex items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">
                Page {closedOrdersResult.page} of{" "}
                {Math.ceil(closedOrdersResult.totalCount / closedOrdersResult.pageSize)}
              </p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setClosedPage((page) => page - 1)}
                  disabled={closedOrdersLoading || closedOrdersResult.page <= 1}
                  aria-label="Previous page of closed orders"
                >
                  <ChevronLeft />
                  Previous
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setClosedPage((page) => page + 1)}
                  disabled={
                    closedOrdersLoading ||
                    closedOrdersResult.page >=
                      Math.ceil(closedOrdersResult.totalCount / closedOrdersResult.pageSize)
                  }
                  aria-label="Next page of closed orders"
                >
                  Next
                  <ChevronRight />
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      </section>
    </div>
  );
}
