import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

import { foodImage } from "@/lib/food-images";
import type { MenuItem } from "@/lib/menu-types";
import { formatMoney } from "@/lib/pricing";
import { cn } from "@/lib/utils";

export function MenuCard({
  item,
  onSelect,
}: {
  item: MenuItem;
  onSelect: (item: MenuItem) => void;
}) {
  const imageSrc = foodImage(item.image_key, item.slug);
  return (
    <Button
      variant="ghost"
      type="button"
      onClick={() => onSelect(item)}
      data-testid="menu-card"
      className={cn(
        "menu-product-card group flex h-full w-full flex-col items-stretch justify-start gap-0 overflow-hidden whitespace-normal rounded-2xl bg-card p-0 text-left shadow-card transition duration-300 hover:-translate-y-1.5 hover:bg-card hover:shadow-lift active:scale-[0.98]",
        !item.is_available && "opacity-70",
      )}
    >
      <div className="relative aspect-[4/3] overflow-hidden bg-muted sm:aspect-square">
        {imageSrc && <MenuCardImage key={imageSrc} src={imageSrc} alt={item.name} />}
        {item.tags[0] && (
          <span className="absolute top-3 left-3 rounded-full bg-charcoal px-2.5 py-1 text-[10px] font-bold tracking-[0.14em] text-cream uppercase">
            {item.tags[0]}
          </span>
        )}
        {!item.is_available && (
          <span className="absolute inset-0 grid place-items-center bg-charcoal/55">
            <span className="font-display -rotate-6 rounded-lg bg-cream px-4 py-2 text-lg font-black text-charcoal uppercase">
              Sold out
            </span>
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col p-3 sm:p-5">
        <h3 className="font-display min-h-9 text-sm leading-tight font-black uppercase sm:min-h-0 sm:text-lg">
          {item.name}
        </h3>
        <p className="mt-1.5 line-clamp-2 flex-1 text-xs text-muted-foreground sm:text-sm">
          {item.description}
        </p>
        <div className="mt-3 flex items-center justify-between gap-2 sm:mt-4">
          <div className="min-w-0">
            <span className="font-display text-base font-black tabular-nums sm:text-xl">
              {formatMoney(item.price_cents)}
            </span>
            {item.calories > 0 ? (
              <span className="ml-2 hidden text-xs font-semibold text-muted-foreground sm:inline">
                {item.calories} cal
              </span>
            ) : null}
          </div>
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground transition group-hover:rotate-90 group-hover:bg-ember">
            <Plus className="h-5 w-5" />
          </span>
        </div>
      </div>
    </Button>
  );
}

function MenuCardImage({ src, alt }: { src: string; alt: string }) {
  const [status, setStatus] = useState<"loading" | "loaded" | "error">("loading");

  return (
    <>
      {status === "loading" && (
        <Skeleton
          aria-hidden="true"
          data-testid="menu-image-placeholder"
          className="absolute inset-0 rounded-none"
        />
      )}
      <img
        src={src}
        alt={alt}
        width={1024}
        height={1024}
        loading="lazy"
        decoding="async"
        onLoad={() => setStatus("loaded")}
        onError={() => setStatus("error")}
        className={cn(
          "h-full w-full object-cover transition duration-700 group-hover:scale-110",
          status !== "loaded" && "opacity-0",
        )}
      />
    </>
  );
}
