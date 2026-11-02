import { createFileRoute, Link } from "@tanstack/react-router";
import { meta } from "@/lib/meta";

export const Route = createFileRoute("/")({
  head: () => meta("Your bar assistant", "Recipes, inventory, menus and party planning for your bar — shared with your team."),
  component: Landing,
});

function Landing() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-5 text-center">
      <p className="label text-primary">Bar assistant</p>
      <h1 className="mt-2 font-display text-6xl md:text-7xl">Back Bar</h1>
      <p className="mt-4 max-w-md text-muted-foreground">Your cocktail library, shelf, menus and party planner — kept in sync on every device.</p>
      <Link to="/cocktails" className="btn mt-8">Open the bar</Link>
    </main>
  );
}
