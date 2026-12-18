# Static HTML Example

Zero-build HTML page using DataFest tracker attributes, pre-load `window.datafest(...)` queueing, `data-fest-goal*`, and `data-fest-scroll*`.

## Usage

1. Start DataFest locally on port `3000`:

```bash
bun packages/cli/src/bin.ts dev --port 3000
```

2. Replace `data-website-id="dfid_example000000000001"` in `index.html` with your website ID from onboarding.

3. Serve `examples/static-html` over HTTP (for example on port `8080`):

```bash
python3 -m http.server 8080 --directory examples/static-html
```

4. Open `http://localhost:8080`, click the goal and identify buttons, scroll to the pricing section, and inspect live events in DataFest.
