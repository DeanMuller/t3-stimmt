import DOMPurify from "dompurify";

function sanitizeAsanaHtml(html: string): string | null {
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      "p",
      "br",
      "strong",
      "b",
      "em",
      "i",
      "u",
      "s",
      "del",
      "a",
      "pre",
      "code",
      "ul",
      "ol",
      "li",
      "blockquote",
      "h1",
      "h2",
      "h3",
      "hr",
    ],
    ALLOWED_ATTR: ["href"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  if (!fragment.textContent?.trim()) return null;
  for (const link of fragment.querySelectorAll("a")) {
    const url = URL.parse(link.getAttribute("href") ?? "");
    if (url?.protocol !== "https:" && url?.protocol !== "http:") {
      link.replaceWith(...link.childNodes);
      continue;
    }
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  const container = document.createElement("div");
  container.append(fragment);
  return container.innerHTML.trim();
}

export function AsanaRichText({
  html,
  text,
}: {
  readonly html?: string | undefined;
  readonly text: string;
}) {
  const safe = html ? sanitizeAsanaHtml(html) : null;
  const className =
    "text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere [&_a]:text-info [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:text-xs [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_p+p]:mt-2 [&_pre]:whitespace-pre-wrap [&_ul]:list-disc [&_ul]:pl-5";
  return safe ? (
    <div className={className} dangerouslySetInnerHTML={{ __html: safe }} />
  ) : (
    <p className={className}>{text.trim()}</p>
  );
}
