import { defaultCocktails, defaultIngredients } from "./cocktails";
import type { State } from "./store";

/** Starting bar for a brand-new backend: the classic library only.
 *  Venue menus (e.g. Six by Nico) are loaded into the database from supabase/seed,
 *  never bundled here, because this file ships to every browser. */
export const initialState: State = {
  cocktails: defaultCocktails.map((c) => ({ ...c, section: "Classics" })),
  wines: [],
  ingredients: defaultIngredients,
  stock: [],
  venueStock: null,
  shelf: ["Gin", "Campari", "Sweet Vermouth", "Lime Juice", "Simple Syrup", "Bourbon"],
  shopping: [],
  favs: [],
  ratings: {},
  notes: {},
  collections: [{ id: "party", name: "Party favourites", cocktailIds: ["margarita", "mojito", "aperol-spritz"] }],
  menu: [],
  menuName: "House Menu",
  currency: "£",
  sections: ["Classics"],
};
