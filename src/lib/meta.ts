export const meta = (title: string, description: string) => ({
  meta: [
    { title: `${title} — Back Bar` },
    { name: "description", content: description },
    { property: "og:title", content: `${title} — Back Bar` },
    { property: "og:description", content: description },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ],
});
