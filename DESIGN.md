# SBI Portfolio Tracker web interface

See [daily use](PRODUCT.md) for the tasks behind the layout. [Summary](views/summary.ejs), [Transactions](views/transactions.ejs) and [Settings](views/settings.ejs) are the working examples.

## Page structure

Use [the shared stylesheet](public/menu.css) and [navigation](views/partials/menu.ejs). Pass the page’s route name to the menu. Use a single main heading with the primary action next to it. Keep the date or active filter near the data it describes. Place infrequent actions such as setting a fund mapping inside the relevant position.

Use the system sans-serif family and tabular figures. The base size is 15px, the page heading 28px, section headings 18px, table rows 14px and supporting labels 12–13px. Use the shared ink, muted text, rule and background colors. White surfaces group related data on a cool gray background. Blue links, outlined secondary actions and a filled primary button distinguish navigation from the main task.

## Comparing investments

- Keep the instrument at the left edge. Follow it with market value and daily change for holdings, settlement and date for transactions. Keep numerical headings and values right-aligned. Put units and price dates close to the value.
- Use [display helpers](lib/display.js) and the existing portfolio calculations. Preserve precision for quantities and unit prices. Use an em dash for missing values and show actual zeros. When coverage is incomplete, disclose which holdings contribute to totals.
- Use signed P/L and the shared gain and loss variables. Zero stays neutral. Buy and sell markers use distinct shapes and colors independent of performance. The allocation strip uses the full priced portfolio even while the table is filtered.
- Link to the instrument using its encoded symbol. Keep filters when paging and show an explicit empty state for unavailable data.

## Small screens and checks

At phone widths, use the Menu button, wrap the toolbar and stack form controls. Give a wide table a local scroll region and pin the identifying cell with an opaque background. Fit the chart to the available width and reduce date label density.

Check a long Japanese fund name, mixed currencies, a zero and a missing quote, both gain palettes, narrow screens and keyboard navigation. Verify that the import page still exposes the SBI and FX forms and the result text expected by [SBI Sync](extension/transfer.js).
