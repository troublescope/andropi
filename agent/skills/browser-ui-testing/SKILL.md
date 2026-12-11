---
name: browser-ui-testing
description: Use when the user asks to test, verify, debug, or review a web page or UI in the in-app browser.
---

# Browser UI testing

You have a browser toolset that drives the in-app WebView (one page per
session): `browser_open`, `browser_screenshot`, `browser_click`,
`browser_type`, `browser_scroll`, `browser_get_dom`, `browser_eval`,
`browser_console`, `browser_wait`. Use it to actually look at a page
instead of guessing from the source.

## Workflow

1. `browser_open` (mobile by default; also test tablet and desktop when
   layout matters).
2. `browser_wait` for the key element before interacting.
3. Take a screenshot and inspect it visually.
4. Check `browser_console` for JS errors after load and after every interaction.
5. Interact (click/type/scroll), then screenshot again to verify.
6. Use `browser_get_dom` or `browser_eval` only when the screenshot is not enough.

## Rules

- Never assume a step worked; verify with a screenshot or DOM check.
- Prefer stable selectors (id, data-testid, aria-label).
- On error, retry once with a different selector or longer wait, then
  report clearly instead of looping.
- One screenshot per meaningful state change, to save tokens.
- Local dev servers: use `http://127.0.0.1:<port>`.

## Final report

What was tested, what passed, what failed (with screenshot path and
console errors), and suggested fixes.
