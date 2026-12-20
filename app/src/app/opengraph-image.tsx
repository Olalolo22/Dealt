import { ImageResponse } from "next/og";
import { HomeCard, loadOgFonts, OG_SIZE } from "@/lib/ogCard";

export const alt = "Dealt: rip a pack of trades, play the market, take the pot.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default async function Image() {
  return new ImageResponse(<HomeCard />, { ...OG_SIZE, fonts: await loadOgFonts() });
}
