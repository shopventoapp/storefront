import type { Page } from "@playwright/test";

// Mimics browser translation as recorded with Google Translate in Chromium:
// <font><font>text</font></font> goes in, the original text node is removed.
// A <strong> after a text is translated with it: the copy goes into the first
// <font>, the real <strong> keeps an empty one.
export const translatePage = (page: Page) =>
  page.evaluate(() => {
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);
    for (const text of texts) {
      if (!text.data.trim() || text.parentElement?.closest("script,style"))
        continue;
      const outer = document.createElement("font");
      const inner = document.createElement("font");
      inner.textContent = text.data;
      const strong = text.parentElement?.closest("strong");
      const sentence = strong?.previousElementSibling;
      if (strong && sentence?.nodeName === "FONT") {
        const copy = document.createElement("strong");
        copy.appendChild(inner);
        sentence.appendChild(copy);
      } else outer.appendChild(inner);
      text.parentNode?.insertBefore(outer, text);
      text.remove();
    }
  });
