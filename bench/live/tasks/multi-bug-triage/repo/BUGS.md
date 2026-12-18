# Open bug reports

1. **Invoices don't add up.** Splitting $100.00 three ways gives shares that sum to $99.99. Also, refunds show up as `$-1.50`, we want `-$1.50`.
2. **Week numbers wrong around New Year.** The report for 2027-01-01 says "week 1 of 2027"; our calendar says it belongs to the last week of 2026. Separately, "one month after Jan 31" returns early March.
3. **Last page is missing.** A list of 25 things with page size 10 only has two pages. Asking for a page past the end should give the last page rather than an empty one.
4. **Retries give up too early and back off wrongly.** `retries: 3` should mean one initial attempt plus three retries. The delays between attempts should double each time (base, 2x base, 4x base...), but they grow too slowly after the third attempt.
5. **URL de-duplication misses duplicates.** `HTTP://Example.com:80/a/?b=2&a=1#top` and `http://example.com/a?a=1&b=2` should normalize identically. Non-default ports must be kept (`:8080`).
6. **Event handlers misbehave.** A handler registered with `once` sometimes runs twice if its own handler triggers the same event, and removing a handler while an event is being emitted makes the next handler get skipped.
