/** Build a print page without interpreting any venue text as HTML. */
export function printVenueQr(name: string, png: string, url: string, open = () => window.open("", "_blank")) {
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(png)) return false;
  const target = new URL(url);
  if (target.protocol !== "https:" && target.protocol !== "http:") return false;
  const popup = open();
  if (!popup) return false;
  popup.opener = null;
  const doc = popup.document;
  doc.title = `${name} menu QR`;
  doc.body.replaceChildren();
  Object.assign(doc.body.style, { fontFamily: "sans-serif", textAlign: "center", padding: "40px" });
  const heading = doc.createElement("h1");
  heading.textContent = name;
  const prompt = doc.createElement("p");
  prompt.textContent = "Scan to see our cocktail menu";
  const image = doc.createElement("img");
  image.style.width = "360px";
  image.alt = `QR code for ${name}`;
  const address = doc.createElement("p");
  Object.assign(address.style, { fontSize: "12px", color: "#666" });
  address.textContent = url;
  image.onload = () => { popup.focus(); popup.print(); };
  doc.body.append(heading, prompt, image, address);
  image.src = png;
  return true;
}