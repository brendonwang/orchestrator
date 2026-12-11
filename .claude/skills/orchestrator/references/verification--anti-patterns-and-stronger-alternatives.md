## 5. Anti-patterns and stronger alternatives

- Mock has no forbidden method -> spy records calls; assert zero calls. A mock accepting everything cannot prove actual API acceptance.
- Source regex for feature flag or security setting -> enforce structural rule separately; exercise runtime behavior and negative paths before claiming protection.
- Proxy mock returns fixed expected route -> assert configuration at E2, then observe real routing using controlled fixture if authorized and required; label boundaries accurately.
- Check one field of transferred/persisted synthetic record -> assert all contract-relevant fields and exclusions, handling of failures, no unrelated data changes, no secrets in output.
- PNG header-only fixture -> fine for framing only; use valid image and actual decoder/render path for rendering claims.
- Many layout combinations but weak assertions -> verify nonnegative dimensions, bounds, non-overlap and actual interaction/rendering as needed. Test invalid and extreme dimensions.
- Two profiles sequentially set same fixture -> use distinct values, simultaneous access and cross-profile negative checks when proving isolation.
- Fixed sleeps -> wait on observable completion with bounded timeout; verify failed assertions fail the test runner and cleanup occurs on failure.

