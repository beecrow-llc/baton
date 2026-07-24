# Baton landing

Static single-page landing for `baton.beecrow.llc`. No build step.

## Deploy (Cloudflare Pages, BeeCrow account)

```sh
cd baton/landing
bunx wrangler pages deploy . --project-name baton
```

Then add a DNS record on the `beecrow.llc` zone: `baton` → CNAME → the Pages
project (`baton.pages.dev`), and add `baton.beecrow.llc` as a custom domain on
the Pages project.

`icon.png` is the 1024×1024 app icon, copied from
`ios/Baton/Assets.xcassets/AppIcon.appiconset/AppIcon.png`.
