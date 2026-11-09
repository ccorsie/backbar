import { useEffect, useState, type ReactNode } from "react";
import QRCode from "qrcode";
import { printVenueQr } from "@/lib/qr-print";

/** QR code for a venue's customer menu, with download and print. afterPrint: an extra action shown right after Print (the Venues page's Edit). */
export function VenueQr({ name, token, afterPrint }: { name: string; token: string; afterPrint?: ReactNode }) {
  const url = `${typeof window === "undefined" ? "" : window.location.origin}/m/${token}`;
  const [png, setPng] = useState("");
  useEffect(() => { QRCode.toDataURL(url, { width: 800, margin: 2 }).then(setPng); }, [url]);
  const file = `${name.replace(/[^\w]+/g, "-").toLowerCase()}-menu-qr.png`;
  const print = () => {
    printVenueQr(name, png, url);
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-4">
      {png && <img src={png} alt={`QR code for ${name}`} className="h-28 w-28 rounded bg-card" />}
      <div className="flex flex-wrap gap-2">
        <a className="btn-ghost" href={png} download={file}>Download</a>
        <button className="btn-ghost" onClick={print}>Print</button>
        {afterPrint}
        <a className="btn-ghost" href={url} target="_blank" rel="noreferrer">Open menu</a>
        <button className="btn-ghost" onClick={() => navigator.clipboard.writeText(url)}>Copy link</button>
      </div>
    </div>
  );
}
