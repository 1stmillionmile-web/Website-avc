// /robots.txt: asks every crawler (Google, Bing, AI bots) to stay out of the whole site.
export default function robots() {
  return { rules: [{ userAgent: "*", disallow: "/" }] };
}
