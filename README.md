# Anany Pratap Gupta — personal website

Live at https://ananypratapgupta.github.io — plain HTML/CSS/JS, no build step, hosted on GitHub Pages.

## Files

```
index.html        all the text and structure
styles.css        colors (top of file, :root), layout, motion
script.js         nav, scroll reveals, figure tabs + zoom, demo switcher
assets/
  js/darpan-core.js               the DARPAN demo simulation (no DOM)
  js/darpan-demo.js               the DARPAN demo interface
  js/solarsys-core.js             the SolarSys demo simulation (no DOM)
  js/solarsys-demo.js             the SolarSys demo interface
  Anany_Pratap_Gupta_Resume.pdf
  profile.webp / profile.jpg      hero photo
  favicon.svg
  figures/*.webp                  paper figures (from the camera-ready Overleaf projects)
```

## Updating

- **Résumé:** replace `assets/Anany_Pratap_Gupta_Resume.pdf` with the new PDF (keep the same file name).
- **New paper:** copy one `<article class="paper">` block in `index.html`, change the text, links and figures.
  Put figures in `assets/figures/` (WebP or PNG, about 1500px wide).
- **Hide the "In the pipeline" (under review) card:** delete the block marked
  `<!-- PIPELINE: delete this whole ... -->` in `index.html`.
- **News:** add an `<li>` at the top of the `news-list` (tag classes: `ntag-paper`, `ntag-talk`, `ntag-mile`, `ntag-lab`),
  and update the "2026 so far" card next to it.
- **Open a demo from a link:** `#demo-darpan` or `#demo-solarsys`.
- **Colors:** change the variables at the top of `styles.css`.

## Motion

All animation turns off automatically for visitors whose system has "reduce motion" enabled.
Both demos pause when they are off-screen, in the hidden tab, or when the browser tab is hidden.
DARPAN's settings (H = 12, tau = 0.91, K_create = 24, alpha = 0.8) are at the top of assets/js/darpan-core.js.
SolarSys's settings (prices, battery efficiencies, Market Maker budget, the 12 homes) are at the top of
assets/js/solarsys-core.js; the training times are Table 1 of the paper.
