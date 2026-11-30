import path from "path";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  devIndicators: false, // hide the "N" badge on localhost
  // The site reads JSON from ../data and ../pipeline/config. On Vercel, these
  // lines make sure those files are packed into the server functions.
  outputFileTracingRoot: path.join(here, ".."),
  outputFileTracingIncludes: {
    "/**": ["../data/*.json", "../pipeline/config/*.json"],
  },
};

export default nextConfig;
