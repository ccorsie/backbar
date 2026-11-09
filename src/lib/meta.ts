// Link previews (iMessage, WhatsApp, Safari) need absolute image URLs.
export const SITE = "https://backbar.uk";
const OG_IMAGE = `${SITE}/og-image.png?v=4`;

// Title, description and the Back Bar logo preview for a shared link; every page uses these so none falls back to a stale title or a cropped card.
export const shareTags = (title: string, description: string) => [
  { property: "og:title", content: title },
  { property: "og:description", content: description },
  { property: "og:type", content: "website" },
  { property: "og:site_name", content: "Back Bar" },
  { property: "og:image", content: OG_IMAGE },
  { property: "og:image:secure_url", content: OG_IMAGE },
  { property: "og:image:type", content: "image/png" },
  { property: "og:image:width", content: "1200" },
  { property: "og:image:height", content: "630" },
  { property: "og:image:alt", content: "Back Bar logo" },
  { name: "twitter:card", content: "summary_large_image" },
  { name: "twitter:title", content: title },
  { name: "twitter:description", content: description },
  { name: "twitter:image", content: OG_IMAGE },
  { name: "twitter:image:alt", content: "Back Bar logo" },
];

export const meta = (title: string, description: string) => ({
  meta: [
    { title: `${title} — Back Bar` },
    { name: "description", content: description },
    ...shareTags(`${title} — Back Bar`, description),
  ],
});
