// Link to an outside site (news article, company website). Opens in a new tab,
// shares nothing about this site, and falls back to plain text if the address is unsafe.
import { safeUrl } from "./format";

export default function ExtLink({ href, children }) {
  const url = safeUrl(href);
  if (!url) return <span>{children}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer nofollow">
      {children}
    </a>
  );
}
