import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MenuCard } from "@/components/site/menu-card";
import type { MenuItem } from "@/lib/menu-types";

const item: MenuItem = {
  id: "00000000-0000-4000-8000-000000000001",
  slug: "pepperoni-blaze",
  category: "pizza",
  name: "Pepperoni Blaze",
  description: "A classic pizza.",
  price_cents: 1399,
  calories: 0,
  image_key: "pizza",
  tags: [],
  ingredients: [],
  options: [],
  is_available: true,
  is_featured: false,
  sort_order: 1,
};

afterEach(cleanup);

describe("menu card image loading", () => {
  it("shows a placeholder until the lazy-loaded image is ready", () => {
    render(<MenuCard item={item} onSelect={() => {}} />);

    const image = screen.getByRole("img", { name: item.name });
    expect(image).toHaveAttribute("loading", "lazy");
    expect(image).toHaveClass("opacity-0");
    expect(screen.getByTestId("menu-image-placeholder")).toBeInTheDocument();

    fireEvent.load(image);

    expect(screen.queryByTestId("menu-image-placeholder")).not.toBeInTheDocument();
    expect(image).not.toHaveClass("opacity-0");
  });

  it("stops showing the loading placeholder if the image fails", () => {
    render(<MenuCard item={item} onSelect={() => {}} />);

    fireEvent.error(screen.getByRole("img", { name: item.name }));

    expect(screen.queryByTestId("menu-image-placeholder")).not.toBeInTheDocument();
  });
});
