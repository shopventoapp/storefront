// Same guard as the back office (frontend/backoffice/src/lib/translation-guard.ts
// in the platform repo); there is no shared package. Keep both in step.
//
// Browser page translation (Google Translate, Chrome/Edge "Translate page")
// swaps React-owned text nodes for <font> wrappers. On the next commit React
// calls removeChild/insertBefore with nodes that are no longer where it left
// them, the DOM throws NotFoundError and the whole tree unmounts.
// See https://github.com/facebook/react/issues/11538.
//
// This guard makes both calls tolerate such foreign mutations instead of
// crashing. Without translation the guarded branches are never taken.
//
// Not crashing is not enough: the app would keep writing to the detached
// original while the old translation stays visible (a month title, an amount).
// So each original remembers its translation and takes its place back as soon
// as the app changes it; the translator then translates the new text.
//
// Google translates a sentence as a whole: "Total: <b>49 €</b>" becomes one
// <font> holding text and a copy of <b>, and the real <b> keeps an empty <font>.
// The parts are therefore only ever restored together.

let installed = false;

/** Original text nodes of one sentence, each with the <font> in its place. */
type Sentence = Map<Node, ChildNode>;

// Found by original and by <font>.
const sentences = new WeakMap<Node, Sentence>();

/** Puts the originals of the sentence `node` belongs to back on the page. */
function restoreSentence(node: Node) {
  const sentence = sentences.get(node);
  sentence?.forEach((font, original) => {
    sentences.delete(original);
    sentences.delete(font);
    if (original.isConnected) font.remove();
    else if (font.parentNode) font.replaceWith(original);
  });
}

// The translator inserts <font> right before the original, then removes the
// original. It runs in an isolated world, so only an observer can see it.
function watchTranslations() {
  let current: Sentence = new Map();
  const observer = new MutationObserver((records) => {
    for (const {
      type,
      target,
      addedNodes,
      removedNodes,
      previousSibling,
    } of records) {
      if (type === "characterData") {
        restoreSentence(target);
        continue;
      }
      // The app or "show original" put the original back itself.
      for (const node of addedNodes) restoreSentence(node);
      for (const node of removedNodes) {
        if (node.isConnected) continue;
        // The app replaced the text of an element, or removed the element.
        // shortcut: text changed to "" is missed, it looks like Google's own
        // cleanup; tell them apart if an app text ever becomes empty in place.
        if (node.nodeName === "FONT") {
          if (addedNodes.length) restoreSentence(node);
        } else if (node instanceof Element) {
          for (const font of node.querySelectorAll("font"))
            restoreSentence(font);
        }
      }
      if (
        previousSibling?.nodeName !== "FONT" ||
        sentences.has(previousSibling)
      )
        continue;
      const original = removedNodes[0];
      if (!(original instanceof Text) || original.isConnected) continue;
      if (previousSibling.textContent) current = new Map();
      current.set(original, previousSibling as ChildNode);
      sentences.set(original, current).set(previousSibling, current);
      observer.observe(original, { characterData: true });
    }
  });
  observer.observe(document, { childList: true, subtree: true });
}

/** Returns the ancestor of `node` (or `node` itself) that is a direct child of `parent`. */
function directChildOf(parent: Node, node: Node): Node | null {
  let current: Node | null = node;
  while (current && current.parentNode !== parent) current = current.parentNode;
  return current;
}

export function installTranslationGuard() {
  if (installed || typeof Node !== "function") return;
  installed = true;
  watchTranslations();

  const removeChild = Node.prototype.removeChild;
  Node.prototype.removeChild = function <T extends Node>(this: Node, child: T) {
    if (child.parentNode === this) return removeChild.call(this, child) as T;
    // Detached or re-parented by the translator: drop it from wherever it is.
    restoreSentence(child);
    child.parentNode?.removeChild(child);
    return child;
  };

  const insertBefore = Node.prototype.insertBefore;
  Node.prototype.insertBefore = function <T extends Node>(
    this: Node,
    node: T,
    reference: Node | null,
  ) {
    if (!reference || reference.parentNode === this)
      return insertBefore.call(this, node, reference) as T;
    // Reference was translated or wrapped: insert before what stands in for it.
    const standIn = sentences.get(reference)?.get(reference) ?? reference;
    return insertBefore.call(this, node, directChildOf(this, standIn)) as T;
  };
}
